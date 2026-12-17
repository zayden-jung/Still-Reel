import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"
import { sample } from "./fixture.mjs"

let browser
let page
before(async () => {
  const bundle = await build({
    entryPoints: ["extension/post/index.ts"],
    bundle: true, write: false, format: "iife", globalName: "post",
  })
  browser = await chromium.launch({ channel: "chrome" })
  page = await browser.newPage()
  await page.setContent("<video muted></video><video muted></video>")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
after(async () => browser?.close())

test("a batch submits one file at a time, isolates failures and retries only failed items", async () => {
  const result = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(64, 32)
    canvas.getContext("2d").fillRect(0, 0, 64, 32)
    const original = await canvas.convertToBlob()
    const reads = []
    const submitted = []
    const photos = [1, 2, 3].map(n => ({
      title: "Photo " + n, isCurrent: () => true,
      read: async () => { reads.push(n); return original },
    }))
    const items = post.postItems({ videos: [], photos })
    let fail = true
    const route = {
      async submit(url, name) {
        if (fail && name.startsWith("Photo 2")) throw new Error()
        if (!url.startsWith("blob:")) throw new Error()
        submitted.push([name, reads.length])
        return name
      },
    }
    const run = list => post.exportPost(list, { imageQuality: "source", imageFormat: "source" },
      { brand: "Local" }, new AbortController().signal, () => {}, route)
    const first = await run(items)
    fail = false
    const retry = await run(first.failures.map(f => f.item))
    return { reads, submitted, counts: [first.count, retry.count], total: first.bytes + retry.bytes,
      expected: original.size * 3, errors: first.failures.map(f => f.reason) }
  })
  assert.deepEqual(result.reads, [1, 2, 3, 2])
  assert.deepEqual(result.submitted, [
    ["Photo 1 - 64x32.png", 1], ["Photo 3 - 64x32.png", 3], ["Photo 2 - 64x32.png", 4],
  ])
  assert.deepEqual(result.counts, [2, 1])
  assert.deepEqual(result.errors, ["permission"])
  assert.equal(result.total, result.expected)
})

test("cancelling the current image does not submit it or read the next image", async () => {
  const result = await page.evaluate(async () => {
    const controller = new AbortController()
    const calls = []
    const photos = [1, 2].map(n => ({
      isCurrent: () => true,
      async read(signal) {
        calls.push(n)
        controller.abort()
        signal.throwIfAborted()
      },
    }))
    try {
      await post.exportPost(post.postItems({ videos: [], photos }), {}, {}, controller.signal, () => {},
        { submit() { calls.push("saved") } })
    } catch (error) { return [error.name, calls] }
  })
  assert.deepEqual(result, ["AbortError", [1]])
})

test("a removed clip cannot shift the next clip into its slot or cause a duplicate download", async t => {
  const result = await page.evaluate(async src => {
    const videos = [...document.querySelectorAll("video")]
    videos[1].src = src
    await videos[1].play()
    videos[1].pause()
    const items = post.postItems({
      videos,
      sourceFor(index) {
        const video = document.querySelectorAll("video")[index]
        return { video, title: "Clip " + (index + 1), isCurrent: () => video.isConnected }
      },
    })
    videos[0].remove()
    const names = []
    const result = await post.exportPost(items, { videoQuality: "source", videoFormat: "auto" },
      { brand: "Local", silent: "Silent" }, new AbortController().signal, () => {},
      { submit: async (url, name) => { names.push(name); return name } })
    return [names, result.count, result.failures.map(f => [f.item.index, f.reason])]
  }, await sample(t))
  assert.deepEqual(result, [["Clip 2 - 360p.mp4"], 1, [[0, "changed"]]])
})
