import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"

test("images retain original bytes, preserve orientation and never upscale", async t => {
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const bundle = await build({ entryPoints: ["extension/images/index.ts"], bundle: true,
    write: false, format: "iife", globalName: "images" })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(600, 1200)
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#ef4020"
    ctx.fillRect(10, 20, 350, 640)
    const file = await canvas.convertToBlob()
    const signal = new AbortController().signal
    const source = { imageQuality: "source", imageFormat: "source" }
    const original = await images.convertImage(file, source, signal)
    const output = [original.blob === file]
    for (const [imageQuality, imageFormat] of [["720", "webp"], ["2048", "jpeg"], ["720", "png"]]) {
      const result = await images.convertImage(file, { imageQuality, imageFormat }, signal)
      const image = await createImageBitmap(result.blob)
      output.push([image.width, image.height, result.blob.type, result.extension])
      image.close()
    }
    for (const [data, active] of [[file, AbortSignal.abort()], [new Blob(["abc"]), signal]]) {
      try { await images.convertImage(data, source, active) } catch (error) { output.push(error.name) }
    }
    return output
  })
  assert.deepEqual(result, [true, [360, 720, "image/webp", "webp"], [600, 1200, "image/jpeg", "jpg"],
    [360, 720, "image/png", "png"], "AbortError", "TypeError"])
})
