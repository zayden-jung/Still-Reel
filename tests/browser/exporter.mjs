import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"
import { probe, sample, segmented } from "./fixture.mjs"

test("a standalone page can inspect and export a video using only the exporter API", async t => {
  const bundle = await build({
    entryPoints: ["extension/exporter/index.ts"],
    bundle: true, write: false, format: "iife", globalName: "exporter",
  })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route("**/*", route => route.fulfill({
    contentType: "text/html", body: "<title>Standalone</title><video muted></video>",
  }))
  await page.goto("https://fixture.test/")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const state = await page.evaluate(async src => {
    const video = document.querySelector("video")
    const input = { video, title: document.title }
    const initial = exporter.inspect(input).error
    video.src = src
    await video.play()
    video.pause()
    video.play = () => { throw new Error("Unexpected replay") }
    return [
      initial,
      exporter.inspect({ ...input, isAd: () => true }).error,
      exporter.inspect({ ...input, isCurrent: () => false }).error,
      exporter.inspect(input).sound,
    ]
  }, await sample(t))
  assert.deepEqual(state, ["notReady", "ad", "changed", true])
  const [download, result] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.evaluate(() => {
      const clip = exporter.inspect({ video: document.querySelector("video"), title: document.title })
      return exporter.exportVideo(clip.source, {
        format: "webm", preset: "standard", resolution: clip.resolution, audio: clip.sound,
      }, { brand: "Example", silent: "Silent" }, new AbortController().signal)
    }),
  ])
  const bytes = await readFile(await download.path())
  assert.equal(result.name, "Standalone - 360p.webm")
  assert.equal(result.bytes, bytes.length)
  const { streams, format } = await probe(t, bytes)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["opus", "vp9"])
  assert.ok(Math.abs(Number(format.duration) - 3) < 0.35)
})

test("offline processing reads saved fragments without a page video and honors cancellation", async t => {
  const bundle = await build({
    entryPoints: ["extension/exporter/index.ts"], bundle: true, write: false, format: "iife", globalName: "exporter",
  })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async src => {
    const input = new Blob([Uint8Array.from(atob(src.split(",")[1]), c => c.charCodeAt(0))], { type: "video/mp4" })
    const args = [[{ kind: "video", runs: [input] }], 3, { width: 640, height: 360 }, { format: "mp4", audio: true }]
    const stopped = await exporter.exportTracks(...args, AbortSignal.abort()).catch(error => error.name)
    const file = await exporter.exportTracks(...args, new AbortController().signal)
    const reader = new FileReader()
    const encoded = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
    reader.readAsDataURL(file)
    return { stopped, data: await encoded }
  }, await sample(t, { fragmented: true }))
  assert.equal(result.stopped, "AbortError")
  const metadata = await probe(t, Buffer.from(result.data.split(",")[1], "base64"))
  assert.deepEqual(metadata.streams.map(s => s.codec_name).sort(), ["aac", "h264"])
})

test("local-only export rejects a partial track without moving the player or starting a download", async t => {
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent("<video muted></video>")
  for (const entry of ["buffer/main", "exporter/index"]) {
    const bundle = await build({
      entryPoints: ["extension/" + entry + ".ts"], bundle: true, write: false, format: "iife",
      globalName: entry.split("/")[0],
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
  }
  let downloads = 0
  page.on("download", () => downloads++)
  await segmented(t, page.locator("video"), "stall")
  const result = await page.evaluate(async () => {
    const video = document.querySelector("video")
    const clip = exporter.inspect({ video, title: "Local", mp4For() { throw new Error("Unexpected file lookup") } })
    const status = exporter.fastStatus(clip.buffer, clip.duration, clip.sound)
    const options = { mode: "fast", format: "mp4", audio: true, allowLoading: false }
    try {
      await exporter.exportVideo(clip.source, options, { brand: "Local", silent: "Silent" },
        new AbortController().signal)
    } catch (error) {
      return [status.complete, exporter.failureKey(error), video.paused, video.currentTime, video.events]
    }
  })
  assert.deepEqual(result, [false, "needsLoad", true, 0.2, { plays: 0, seeks: 0 }])
  assert.equal(downloads, 0)
})

test("an X file keeps receiving past one minute and only times out on inactivity", async t => {
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent("<video muted></video>")
  for (const entry of ["buffer/main", "exporter/index"]) {
    const bundle = await build({
      entryPoints: ["extension/" + entry + ".ts"], bundle: true, write: false, format: "iife",
      globalName: entry.split("/")[0],
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
  }
  await segmented(t, page.locator("video"), "stall")
  await page.clock.install()
  await page.evaluate(() => {
    const video = document.querySelector("video")
    const mp4For = () => (signal, notify) => new Promise((_, reject) => {
      window.notify = notify
      signal.addEventListener("abort", () => reject(signal.reason))
    })
    window.progress = []
    window.finished = exporter.exportVideo({ video, title: "Slow", mp4For }, { format: "mp4", audio: true },
      { brand: "Example", silent: "Silent" }, new AbortController().signal,
      (stage, time) => window.progress.push([stage, Math.round(time / video.duration * 100)]))
      .catch(error => { window.failure = exporter.failureKey(error) })
  })
  for (const n of [25, 50]) {
    await page.clock.fastForward(40_000)
    await page.evaluate(bytes => window.notify(bytes, 100), n)
  }
  assert.equal(await page.evaluate(() => window.failure), undefined)
  assert.deepEqual(await page.evaluate(() => window.progress), [["receiving", 0], ["receiving", 25], ["receiving", 50]])
  await page.clock.fastForward(61_000)
  assert.deepEqual(await page.evaluate(async () => {
    await window.finished
    return [window.failure, document.querySelector("video").events]
  }), ["sourceUnavailable", { plays: 0, seeks: 0 }])
})

test("a partial buffer is filled before downscaling, without replay or a second download", async t => {
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<video muted></video>" }))
  await page.goto("https://fixture.test/")
  for (const entry of ["buffer/main", "exporter/index"]) {
    const bundle = await build({
      entryPoints: ["extension/" + entry + ".ts"], bundle: true, write: false, format: "iife",
      globalName: entry.split("/")[0],
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
  }
  const video = page.locator("video")
  await segmented(t, video, "load")
  const [download, stages] = await Promise.all([
    page.waitForEvent("download"),
    video.evaluate(async video => {
      const clip = exporter.inspect({ video, title: "Conversion" })
      const stages = new Set()
      await exporter.exportVideo(clip.source, {
        resolution: { width: 426, height: 240 }, format: "webm", audio: true,
      }, { brand: "Example", silent: "Silent" }, new AbortController().signal, stage => stages.add(stage))
      return [...stages]
    }),
  ])
  assert.deepEqual(stages, ["loading", "packaging", "converting", "saving"])
  assert.equal(download.suggestedFilename(), "Conversion - 240p.webm")
  const { streams } = await probe(t, await readFile(await download.path()))
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["opus", "vp9"])
  assert.equal(streams.find(s => s.width).height, 240)
  assert.deepEqual(await video.evaluate(v => [v.paused, v.currentTime, v.events.plays]), [true, 0.2, 0])
})
