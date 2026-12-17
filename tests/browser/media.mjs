import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"
import { probe, sample } from "./fixture.mjs"

let browser
let api
before(async () => {
  const bundle = await build({
    stdin: {
      contents: 'export * from "./extension/media"; export * from "./extension/files"; export { BufferTarget } from "mediabunny"',
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: "iife", globalName: "media",
  })
  api = bundle.outputFiles[0].text
  browser = await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] })
})
after(async () => browser?.close())

// No extension, real sites, app UI, browser storage preferences or platform globals.
async function player(t, duration = 3) {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<video muted controls loop></video>" }))
  await page.goto("https://fixture.test/")
  await page.addScriptTag({ content: api })
  await page.evaluate(async src => {
    const video = document.querySelector("video")
    video.src = src
    await video.play()
    video.pause()
    video.playbackRate = 1.25
    window.options = { resolution: { width: 426, height: 240 }, format: "mp4", audio: true, preset: "standard" }
  }, await sample(t, { duration }))
  return page
}

test("plain video → seekable audio/video file, including pause and resume", { timeout: 20000 }, async t => {
  const page = await player(t)
  const result = await page.evaluate(async () => {
    const video = document.querySelector("video")
    const target = new media.BufferTarget()
    let paused = false
    await media.record({ video }, options, target, new AbortController().signal, (_, seconds) => {
      if (!paused && seconds > 0.5) {
        paused = true
        video.pause()
        setTimeout(() => video.play(), 650)
      }
    })
    const data = await new Promise(resolve => {
      const file = new FileReader()
      file.onload = () => resolve(file.result)
      file.readAsDataURL(new Blob([target.buffer]))
    })
    return { data, paused, loop: video.loop, rate: video.playbackRate }
  })
  const { format, streams } = await probe(t, Buffer.from(result.data.split(",")[1], "base64"))
  assert.ok(result.paused && result.loop)
  assert.equal(result.rate, 1.25)
  assert.ok(Math.abs(Number(format.duration) - 3) < 0.35, format.duration)
  const picture = streams.find(s => s.codec_name === "h264")
  const audio = streams.find(s => s.codec_name === "aac")
  assert.deepEqual([picture.width, picture.height], [426, 240])
  assert.ok(Math.abs(Number(picture.duration) - Number(audio.duration)) < 0.3)
})

test("cancellation restores playback and aborts a streamed write without replacing an existing file",
  { timeout: 15000 }, async t => {
    const page = await player(t)
    const result = await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory()
      const file = await directory.getFileHandle("previous.mp4", { create: true })
      const previous = await file.createWritable()
      await previous.write("keep")
      await previous.close()
      window.showSaveFilePicker = async () => file
      const indexed = []
      const route = { direct: async name => indexed.push(name) }
      const sink = await media.destination("previous.mp4", "mp4", media.memoryLimit + 1, route)
      const video = document.querySelector("video")
      const stop = new AbortController()
      try {
        await media.record({ video }, options, sink.target, stop.signal, (_, time) => {
          if (time >= 0.5) stop.abort()
        })
        throw Error("Expected cancellation")
      } catch (error) {
        if (error.name !== "AbortError") throw error
        await sink.discard()
      }
      const text = await (await file.getFile()).text()
      return [text, video.paused, video.loop, video.playbackRate, indexed]
    })
    assert.deepEqual(result, ["keep", true, true, 1.25, []])
  })

test("stream destination commits a complete playable file only after finalization", async t => {
  const duration = process.env.STILL_REEL_LONG_TEST === "1" ? 75 : 3
  const page = await player(t, duration)
  const result = await page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory()
    const file = await directory.getFileHandle("streamed.mp4", { create: true })
    window.showSaveFilePicker = async () => file
    const indexed = []
    const route = { async direct(name, bytes) {
      indexed.push([name, bytes, (await file.getFile()).size])
      throw new Error("Index unavailable")
    } }
    const sink = await media.destination("original.mp4", "mp4", media.memoryLimit + 1, route)
    const video = document.querySelector("video")
    await media.record({ video }, options, sink.target, new AbortController().signal)
    const before = (await file.getFile()).size
    const result = await sink.save()
    const saved = await file.getFile()
    const data = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(saved)
    })
    return { before, bytes: result.bytes, data, indexed }
  })
  const bytes = Buffer.from(result.data.split(",")[1], "base64")
  assert.equal(result.before, 0)
  assert.equal(result.bytes, bytes.length)
  assert.deepEqual(result.indexed, [["streamed.mp4", bytes.length, bytes.length]])
  const { streams } = await probe(t, bytes)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  for (const stream of streams) {
    assert.ok(Math.abs(Number(stream.duration) - duration) < 0.35, stream.duration)
    assert.ok(Number(stream.start_time) < 0.25)
  }
})

test("local conversion resizes a buffered clip with sound without using the player clock", async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }))
  await page.goto("https://fixture.test/")
  await page.addScriptTag({ content: api })
  const result = await page.evaluate(async uri => {
    const original = Uint8Array.from(atob(uri.split(",")[1]), ch => ch.charCodeAt(0)).buffer
    const choice = { format: "webm", preset: "standard", resolution: { width: 426, height: 240 }, audio: true }
    const target = new media.BufferTarget()
    const signal = new AbortController().signal
    const steps = []
    await media.convert(original, choice, target, signal, time => steps.push(time))
    const failures = []
    for (const [options, active] of [
      [choice, AbortSignal.abort()],
      [{ ...choice, resolution: { width: 1280, height: 720 } }, signal],
    ]) {
      try {
        await media.convert(original, options, new media.BufferTarget(), active, () => {})
      } catch (error) { failures.push(error.key ?? error.name) }
    }
    const url = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsDataURL(new Blob([target.buffer]))
    })
    return { steps, url, failures }
  }, await sample(t))
  assert.ok(result.steps.at(-1) > 2.8)
  assert.deepEqual(result.failures, ["AbortError", "lowSource"])
  const { streams, format } = await probe(t, Buffer.from(result.url.split(",")[1], "base64"))
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["opus", "vp9"])
  const video = streams.find(s => s.codec_type === "video" || s.width)
  assert.deepEqual([video.width, video.height], [426, 240])
  assert.ok(Math.abs(Number(format.duration) - 3) < 0.1)
})
