import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"
import { adaptiveParts, mp4Pieces, probe, sample, separateTracks } from "./fixture.mjs"

async function packetHash(t, data, kind = "v") {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-packets-"))
  t.after(() => rm(directory, { recursive: true }))
  const path = join(directory, "clip.mp4")
  await writeFile(path, data)
  return execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-i", path, "-map", "0:" + kind, "-c", "copy", "-f", "hash", "-",
  ], { encoding: "utf8" }).trim()
}

async function remuxPage(t) {
  const bundle = await build({
    stdin: {
      contents: 'export * from "./extension/remux"; export { blobTarget } from "./extension/files"; export { BufferTarget } from "mediabunny"',
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: "iife", globalName: "api",
  })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  // WebCodecs requires a secure context. Serve a blank fixture locally.
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }))
  await page.goto("https://remux.test/")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  return page
}

test("a resumed MP4 replaces an interrupted fragment, removes overlap and streams both tracks", async t => {
  const page = await remuxPage(t)
  const src = await sample(t, { fragmented: true })
  const result = await page.evaluate(async data => {
    const original = Uint8Array.from(atob(data.split(",")[1]), c => c.charCodeAt(0))
    const view = new DataView(original.buffer)
    const fragments = []
    for (let i = 0; i < original.length; i += view.getUint32(i)) {
      if (view.getUint32(i + 4) === 0x6d6f6f66) fragments.push(i)
    }
    const before = new Blob([original.slice(0, fragments[1] + 3)])
    const complete = new Blob([original])
    const signal = new AbortController().signal
    const combined = await api.joinRuns([before, complete], signal)
    const output = api.blobTarget("mp4")
    await api.remux([combined], { format: "mp4", duration: 3, audio: true }, output.target, signal)
    original[fragments[1] - 5] ^= 1
    let reason
    try {
      await api.joinRuns([before, new Blob([original])], signal)
    } catch (error) { reason = error.key }
    const uri = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(output.finish())
    })
    return { uri, reason }
  }, src)
  assert.equal(result.reason, "resumeMismatch")
  const output = Buffer.from(result.uri.split(",")[1], "base64")
  const { streams } = await probe(t, output)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  for (const stream of streams) assert.ok(Math.abs(Number(stream.duration) - 3) < 0.15)
})

test("repeated MP4 headers can change dates and sequence numbers but never media bytes", async t => {
  const page = await remuxPage(t)
  const data = Buffer.from((await sample(t, { fragmented: true })).split(",")[1], "base64")
  const [init, first, ...rest] = mp4Pieces(data)
  const updated = Buffer.from(init)
  for (const box of ["mvhd", "tkhd", "mdhd"]) {
    const index = updated.indexOf(box)
    assert.ok(index > 0)
    updated.writeUInt32BE(1234, index + 8)
  }
  const repeat = Buffer.from(first)
  const counter = repeat.indexOf("mfhd")
  assert.ok(counter > 0)
  repeat.writeUInt32BE(18, counter + 8)
  const result = await page.evaluate(async encoded => {
    const parts = encoded.map(b => Uint8Array.from(atob(b), c => c.charCodeAt(0)))
    const save = async () => {
      const target = new api.BufferTarget()
      try {
        await api.remux([new Blob(parts)], { format: "mp4", duration: 3, audio: true },
          target, new AbortController().signal)
        const reader = new FileReader()
        const ready = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
        reader.readAsDataURL(new Blob([target.buffer]))
        return await ready
      } catch (error) { return error.key }
    }
    const valid = await save()
    parts[3][parts[3].length - 1] ^= 1
    return { valid, conflict: await save() }
  }, [init, first, updated, repeat, ...rest].map(chunk => chunk.toString("base64")))
  assert.equal(result.conflict, "remuxFailed")
  assert.match(result.valid, /^data:/)
  const output = Buffer.from(result.valid.split(",")[1], "base64")
  await probe(t, output)
  for (const kind of ["v", "a"]) assert.equal(await packetHash(t, output, kind), await packetHash(t, data, kind))
})

test("adaptive export keeps separate audio, validates both timelines and honors cancellation", async t => {
  const page = await remuxPage(t)
  const { parts, duration } = adaptiveParts()
  const audio = execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=sample_rate=48000",
    "-t", String(duration), "-c:a", "libopus", "-f", "webm", "pipe:1",
  ])
  const result = await page.evaluate(async ({ chunks, duration }) => {
    const [sound, a, first, b, second, ...rest] = chunks.map(p => Uint8Array.from(atob(p), c => c.charCodeAt(0)))
    const video = [a, first, b, second, ...rest]
    async function save(picture, mode) {
      const controller = new AbortController()
      const { signal } = controller
      const tracks = [new Blob(picture)]
      if (mode !== "missing") tracks.push(new Blob([sound]))
      const prepared = await api.prepareTracks(tracks, signal)
      const target = new api.BufferTarget()
      try {
        if (mode === "checkpoint") await api.remux(prepared, { duration, format: "mp4", audio: false }, target, signal)
        await api.convertSections(prepared, {
          format: "webm", duration, videoRate: 500000, audioRate: 128000, resolution: { width: 480, height: 360 },
        }, target, signal, () => { if (mode === "cancel") controller.abort() })
        const reader = new FileReader()
        const ready = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
        reader.readAsDataURL(new Blob([target.buffer]))
        return await ready
      } catch (error) { return error.key ?? error.name }
    }
    return {
      replay: await save([...video, a, first]),
      gap: await save([a, first, b, ...rest]),
      cancel: await save(video, "cancel"),
      missing: await save(video, "missing"),
      checkpoint: await save(video, "checkpoint"),
    }
  }, { chunks: [audio, ...parts].map(part => part.toString("base64")), duration })
  assert.equal(result.cancel, "AbortError")
  assert.equal(result.gap, "videoGap")
  assert.equal(result.missing, "missingTrack")
  assert.equal(result.checkpoint, "resumeMismatch")
  assert.match(result.replay, /^data:/)
  const { streams, format } = await probe(t, Buffer.from(result.replay.split(",")[1], "base64"))
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["opus", "vp9"])
  assert.ok(Math.abs(Number(format.duration) - duration) < 0.1)
})

test("remux strips sound without changing compressed video and rejects incomplete inputs", async t => {
  const page = await remuxPage(t)
  const src = await sample(t)
  const result = await page.evaluate(async data => {
    const blob = new Blob([Uint8Array.from(atob(data.split(",")[1]), c => c.charCodeAt(0))])
    const options = { format: "mp4", duration: 3, audio: false }
    const target = new api.BufferTarget()
    const signal = new AbortController().signal
    const size = await api.remux([blob], options, target, signal)
    const errors = []
    for (const [request, active] of [
      [{ ...options, duration: 5 }, signal],
      [{ ...options, format: "webm" }, signal],
      [options, AbortSignal.abort()],
    ]) {
      try {
        await api.remux([blob], request, new api.BufferTarget(), active)
      } catch (error) {
        errors.push(error.key ?? error.name)
      }
    }
    const uri = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(new Blob([target.buffer]))
    })
    return { uri, errors, size }
  }, src)
  const output = Buffer.from(result.uri.split(",")[1], "base64")
  const original = Buffer.from(src.split(",")[1], "base64")
  assert.deepEqual(result.errors, ["videoGap", "fastFormat", "AbortError"])
  assert.deepEqual(result.size, { width: 640, height: 360 })
  assert.equal(await packetHash(t, output), await packetHash(t, original))
  const { streams, format } = await probe(t, output)
  assert.deepEqual(streams.map(s => s.codec_name), ["h264"])
  assert.ok(Math.abs(Number(format.duration) - 3) < 0.1)
})

test("separate AV1 and Opus tracks tolerate duplicate appends and out-of-order delivery", async t => {
  const page = await remuxPage(t)
  const fixture = await separateTracks(t)
  const results = await page.evaluate(async ({ video, audio }) => {
    const blob = (pieces, type) => new Blob(pieces.map(part =>
      Uint8Array.from(atob(part), c => c.charCodeAt(0))), { type })
    async function save(v, a) {
      const target = new api.BufferTarget()
      try {
        await api.remux([blob(v, "video/mp4"), blob(a, "audio/webm")],
          { format: "webm", duration: 4, audio: true }, target, new AbortController().signal)
        return await new Promise(resolve => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.readAsDataURL(new Blob([target.buffer]))
        })
      } catch (error) { return error.key ?? error.name }
    }
    const replay = parts => [parts[0], parts[1], parts[3], parts[1], parts[2], ...parts.slice(4)]
    const gap = parts => [parts[0], parts[1], ...parts.slice(3)]
    const conflict = parts => {
      const data = atob(parts[1])
      return [...parts, btoa(data.slice(0, -1) + String.fromCharCode(data.charCodeAt(data.length - 1) ^ 1))]
    }
    return {
      ordered: await save(video, audio),
      replayVideo: await save(replay(video), audio),
      replayAudio: await save(video, replay(audio)),
      repeatedInit: await save([...video.slice(0, 2), ...video], [...audio.slice(0, 2), ...audio]),
      shortVideo: await save(gap(video), audio),
      shortAudio: await save(video, gap(audio)),
      malformed: await save(["AA=="], audio),
      conflict: await save(conflict(video), audio),
      conflictAudio: await save(video, conflict(audio)),
    }
  }, fixture)
  for (const key of ["ordered", "replayVideo", "replayAudio", "repeatedInit"]) {
    const value = results[key]
    assert.ok(value.startsWith("data:"), key + " failed with " + value.slice(0, 40))
    const bytes = Buffer.from(value.split(",")[1], "base64")
    const { streams, format } = await probe(t, bytes)
    assert.deepEqual(streams.map(track => track.codec_name).sort(), ["av1", "opus"])
    assert.ok(Math.abs(Number(format.duration) - 4) < 0.1)
    for (const [track, kind] of [["video", "v"], ["audio", "a"]]) {
      const original = Buffer.concat(fixture[track].map(data => Buffer.from(data, "base64")))
      assert.equal(await packetHash(t, bytes, kind), await packetHash(t, original, kind), key + " " + track)
    }
  }
  assert.equal(results.shortVideo, "videoGap")
  assert.equal(results.shortAudio, "audioGap")
  assert.equal(results.malformed, "remuxFailed")
  assert.equal(results.conflict, "remuxFailed")
  assert.equal(results.conflictAudio, "remuxFailed")
})
