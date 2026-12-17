import assert from "node:assert/strict"
import { test } from "node:test"
import { fixture, holdResponse } from "./download-fixture.mjs"
import { sample, mp4Pieces, probe } from "./fixture.mjs"
import { interceptMedia, waitForTask } from "./queue.mjs"
import en from "../../extension/i18n/en.json" with { type: "json" }

const pin = "457467274675062082"
const pinURL = "https://www.pinterest.com/pin/" + pin + "/"
const cdn = "https://v1.pinimg.com/videos/mc/"

for (const mode of ["MP4", "Relay HLS", "HLS fallback", "smaller than advertised"]) test("Pinterest exports " + mode +
  " in Chrome after closing the Pin without playing it", async t => {
  const fallback = mode === "HLS fallback"
  const smaller = mode === "smaller than advertised"
  const hls = mode !== "MP4"
  const gate = holdResponse(t)
  const setup = await fixture(t)
  const { page, index, settings, downloaded } = setup
  await settings.goto(setup.origin + "/popup.html?downloads")
  const video = Buffer.from((await sample(t, { fragmented: hls, audio: !hls })).split(",")[1], "base64")
  const url = cdn + (hls ? "hls/movie.m3u8" : "720p/movie.mp4")
  const files = new Map([[url, video]])
  const fragmentURL = cdn + "hls/movie.cmfv"
  const refused = cdn + "720p/refused.mp4"
  const expected = fallback ? [refused, url] : [url]
  const ranges = []
  if (hls) {
    const [init, ...parts] = mp4Pieces(video)
    let offset = init.length
    ranges.push("bytes=0-" + (offset - 1))
    files.set(url, Buffer.from([
      "#EXTM3U", '#EXT-X-MAP:URI="movie.cmfv",BYTERANGE="' + offset + '@0"',
      ...parts.flatMap(part => {
        const from = offset
        offset += part.length
        ranges.push("bytes=" + from + "-" + (offset - 1))
        return ["#EXTINF:1,", "#EXT-X-BYTERANGE:" + part.length + "@" + from, "movie.cmfv"]
      }), "#EXT-X-ENDLIST",
    ].join("\n")))
    files.set(fragmentURL, Buffer.concat([init, ...parts]))
    expected.push(...ranges.map(() => fragmentURL))
  }
  const requests = []
  await interceptMedia(t, setup, async request => {
    requests.push(request)
    await gate.pending
    const body = files.get(request.url)
    if (request.url === refused) return { status: 403, body: Buffer.alloc(0), headers: {} }
    if (request.url === fragmentURL) {
      const range = request.headers.Range ?? request.headers.range
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range)
      return { status: 206, body: body.subarray(+start, +end + 1), headers: {
        "Content-Type": "video/mp4", "Content-Range": "bytes " + start + "-" + end + "/" + body.length,
      } }
    }
    return { status: body ? 200 : 404, body: body ?? Buffer.alloc(0),
      headers: { "Content-Type": request.url.endsWith(".m3u8") ? "application/x-mpegURL" : "video/mp4" } }
  }, "https://v1.pinimg.com/*")
  const rendition = { url, width: smaller ? 1280 : 640, height: smaller ? 720 : 360, duration: 3000 }
  const wrong = { id: "222", videos: { video_list: { MP4: { ...rendition, url: cdn + "other.mp4" } } } }
  const correct = hls
    ? { entityId: pin, gridTitle: "Local pin", videos: { videoList: {
      HLS: rendition, ...(fallback ? { MP4: { ...rendition, url: refused } } : {}),
    } } }
    : { id: pin, title: "Local pin", videos: { video_list: { MP4: rendition } } }
  const data = JSON.stringify({ recommendations: [wrong], detail: correct })
  const script = hls ? `<script>window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__=()=>{};
    window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("Pin", ${data});</script>`
    : `<script id="__PWS_INITIAL_PROPS__" type="application/json">${data}</script>`
  await page.route(pinURL, route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><main id="pin-app"><h1>Local pin</h1></main>${script}`,
  }))
  await page.goto(pinURL)
  const action = page.locator("[data-still-reel=action] button")
  const panel = page.locator("[data-still-reel=panel]")
  await action.click()
  await panel.getByText("Local pin", { exact: true }).waitFor()
  assert.equal(await page.locator("video, #pin-app [data-still-reel]").count(), 0)
  assert.deepEqual(requests, [])
  await panel.locator("button.primary").click()
  const started = await waitForTask(settings, item => item.site === "pinterest")
  assert.equal(started.sourceUrl, pinURL)
  await page.close()
  gate.release()
  const done = await waitForTask(settings, item => item.key === started.key && ["failed", "completed"].includes(item.stage))
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(done.quality, 360)
  assert.deepEqual(requests.map(request => request.url), expected)
  assert.deepEqual(requests.filter(request => request.url === fragmentURL).map(request => request.headers.Range ?? request.headers.range), ranges)
  for (const { headers } of requests) assert.ok(!Object.keys(headers).some(name => /^(?:cookie|referer|authorization)$/i.test(name)))
  const [resource] = (await index(1)).resources
  assert.equal(resource.sourceUrl, pinURL)
  assert.equal(resource.site, "pinterest")
  assert.match(resource.path, /^Archive\/pinterest\/video\//)
  assert.match(resource.name, / - 360p(?: - [^.]+)?\.mp4$/)
  const { streams } = await probe(t, await downloaded(resource.path))
  assert.deepEqual(streams.map(stream => stream.codec_name).sort(), hls ? ["h264"] : ["aac", "h264"])
  assert.equal(streams.find(stream => stream.codec_name === "h264").nb_frames, "90")
  assert.equal(streams.find(stream => stream.codec_name === "h264").height, 360)
})

test("Pinterest retries a completed 720p checkpoint at its real size without requesting the Pin again", async t => {
  const { settings, origin, downloaded, index } = await fixture(t)
  await settings.goto(origin + "/popup.html?downloads")
  await settings.getByText(en.downloads.empty, { exact: true }).waitFor()
  await settings.evaluate(async ({ encoded, pin, pinURL }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("still-reel-incomplete")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const key = "previous-pinterest-export"
    const revision = "saved"
    const duration = 3
    const now = Date.now()
    const data = new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], { type: "video/mp4" })
    const clip = { id: "pinterest:" + pin, width: 1280, height: 720, duration,
      tracks: [{ kind: "video", mime: "video/mp4" }] }
    const source = { site: "pinterest", sourceUrl: pinURL, type: "video", account: null, publishedDate: null }
    await new Promise((resolve, reject) => {
      const tx = database.transaction(["heads", "chunks", "tasks"], "readwrite")
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
      tx.objectStore("heads").put({ key, clip, bytes: data.size, count: 1, updated: now, revision, ends: { video: duration } })
      tx.objectStore("chunks").put({ run: "hls:0:1", parts: [{ kind: "video", data }] }, [key, 1])
      tx.objectStore("tasks").put({
        ...source, key, revision, duration, clip, origin: source, format: "mp4", audio: true, quality: 720,
        created: now, advanced: now, end: duration, bytes: data.size, estimate: data.size, attempts: 0,
        title: "Old Pin", name: "Old Pin - 720p.mp4", stage: "failed", error: "lowSource",
        folder: "Archive/pinterest/video", selection: { format: "mp4", audio: true, audioIfPresent: true,
          resolution: { width: 1280, height: 720 } },
        input: { mode: "pinterest", identity: clip.id, offsets: {}, pinterest: {
          video: { separate: false, group: 1, run: 0, end: duration, done: true, transport: false },
        } },
      })
    })
    database.close()
  }, { encoded: (await sample(t, { fragmented: true })).split(",")[1], pin, pinURL })
  const row = settings.locator(".download-entry").filter({ hasText: "Old Pin" })
  await row.getByRole("button", { name: en.downloads.retry, exact: true }).click()
  const done = await waitForTask(settings, item => item.key === "previous-pinterest-export" && item.stage === "completed")
  assert.equal(done.quality, 360)
  const [resource] = (await index(1)).resources
  assert.equal(resource.name, "Old Pin - 360p.mp4")
  const { streams } = await probe(t, await downloaded(resource.path))
  assert.deepEqual(streams.map(stream => stream.codec_name).sort(), ["aac", "h264"])
  assert.equal(streams.find(stream => stream.codec_name === "h264").nb_frames, "90")
})

test("Pinterest does not show export on an image Pin with a recommended video", async t => {
  const { page } = await fixture(t)
  await page.route(pinURL, route => route.fulfill({
    contentType: "text/html",
    body: `<script type="application/json">${JSON.stringify({
      pin: { id: pin, images: { orig: { url: "https://i.pinimg.com/originals/still.jpg" } } },
      recommendation: { id: "222", videos: { video_list: { HD: {
        url: cdn + "recommended.mp4", width: 640, height: 360, duration: 3000,
      } } } },
    })}</script>`,
  }))
  await page.goto(pinURL)
  await page.waitForTimeout(350)
  assert.equal(await page.locator("[data-still-reel=action]").count(), 0)
})
