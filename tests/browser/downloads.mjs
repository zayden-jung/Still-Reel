import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { ump } from "../ump.mjs"
import en from "../../extension/i18n/en.json" with { type: "json" }
import { longVideo, probe, sample, mp4Tracks, segmented } from "./fixture.mjs"
import { choose } from "./choices.mjs"
import { interceptMedia, tasks, waitForTask } from "./queue.mjs"
import { fixture, holdResponse, photos, post, watch } from "./download-fixture.mjs"

test("the manager recovers a legacy zero-percent checkpoint and deletes it without the source tab", async t => {
  const { settings, origin, context } = await fixture(t)
  await settings.evaluate(async () => {
    const db = await new Promise(resolve => {
      const request = indexedDB.open("still-reel-incomplete")
      request.onsuccess = () => resolve(request.result)
    })
    const id = "legacy-id"
    const clip = { id, duration: 4254, width: 1920, height: 1080,
      tracks: [{ kind: "audio", mime: "audio/webm" }, { kind: "video", mime: "video/webm" }] }
    const key = JSON.stringify([id, 1920, 1080, 425400, clip.tracks.map(track => [track.kind, track.mime])])
    await new Promise(resolve => {
      const tx = db.transaction(["heads", "chunks"], "readwrite")
      tx.oncomplete = resolve
      tx.objectStore("heads").put({ key, clip, bytes: 3, count: 1, updated: Date.now(),
        revision: "legacy", ends: { video: 60, audio: 0 } })
      tx.objectStore("chunks").put({ run: "old", parts: [{ kind: "video", data: new Blob(["abc"]) }] }, [key, 1])
    })
    db.close()
  })
  const manager = await context.newPage()
  await manager.goto(origin + "/popup.html?downloads")
  const row = manager.locator(".download-entry").filter({ hasText: "legacy-id" })
  await row.getByRole("button", { name: en.downloads.resume }).waitFor()
  assert.match(await row.innerText(), /0%/)
  assert.equal((await tasks(manager))[0].bytes, 3)
  await row.getByRole("button", { name: en.downloads.remove, exact: true }).click()
  await row.getByText(en.downloads.confirm, { exact: true }).click()
  await manager.getByText(en.downloads.empty, { exact: true }).waitFor()
  await manager.reload()
  await manager.getByText(en.downloads.empty, { exact: true }).waitFor()
  assert.ok(context.pages().every(p => !p.url().startsWith(watch)))
})

async function startDirect(setup, formats, { sabr, duration = 3, silent, id = 'local', beforeClick } = {}) {
  const { page, settings, origin } = setup
  await settings.goto(origin + "/popup.html?downloads")
  await page.goto(watch.replace("local", id))
  await page.evaluate(({ formats, sabr, duration, id }) => {
    const video = document.querySelector("video")
    video.events = { plays: 0, seeks: 0 }
    video.addEventListener("play", () => video.events.plays++)
    video.addEventListener("seeking", () => video.events.seeks++)
    window.localFormats = formats
    document.querySelector("#movie_player").getPlayerResponse = () => ({
      videoDetails: { videoId: id, lengthSeconds: String(duration) },
      playabilityStatus: { status: "OK" },
      streamingData: { adaptiveFormats: window.localFormats, serverAbrStreamingUrl: sabr },
      playerConfig: { mediaCommonConfig: { mediaUstreamerRequestConfig: { videoPlaybackUstreamerConfig: "AQID" } } },
    })
  }, { formats, sabr, duration, id })
  await beforeClick?.()
  await page.locator("[data-still-reel=action] button").click()
  const panel = page.locator("[data-still-reel=panel]")
  if (sabr) await choose(panel, "format", en.formats.webm)
  if (silent) await panel.getByRole("switch").click()
  await panel.locator("dialog button.primary").click()
  await panel.locator("dialog section[data-stage]").waitFor()
  assert.equal(await panel.locator("aside, .floating").count(), 0)
}

function directFormats(data) {
  return data.map((file, i) => ({
    itag: i ? 140 : 134, mimeType: i ? 'audio/mp4; codecs="mp4a.40.2"' : 'video/mp4; codecs="avc1.64001e"',
    width: i ? undefined : 640, height: i ? undefined : 360, contentLength: String(file.length),
    lastModified: "123", url: "https://local.googlevideo.com/videoplayback?itag=" + (i ? 140 : 134),
  }))
}

function part(request, data) {
  const i = new URL(request.url).searchParams.get("itag") === "134" ? 0 : 1
  const bytes = data[i]
  const [, start, end] = (request.headers.Range ?? request.headers.range).match(/^bytes=(\d+)-(\d+)$/)
  const body = bytes.subarray(+start, +end + 1)
  return { status: 206, body, headers: {
    "Content-Range": "bytes " + start + "-" + end + "/" + bytes.length,
    "Content-Type": i ? "audio/mp4" : "video/mp4", "Content-Length": body.length,
  } }
}

test("separate direct tracks download and remux with no player, seek or new tab", async t => {
  const setup = await fixture(t)
  const { page, settings, context, downloaded, index } = setup
  const data = await mp4Tracks(t)
  const requests = []
  await interceptMedia(t, setup, request => {
    requests.push(request.url)
    return part(request, data)
  })
  let pages = 0
  context.on("page", () => pages++)
  await startDirect(setup, directFormats(data))
  const done = await waitForTask(settings, item => item.stage === "completed", 14_000)
  assert.equal(done.title, "Example")
  assert.equal(pages, 0)
  assert.equal(requests.length, 2)
  assert.deepEqual(await page.locator("video").evaluate(v => [v.paused, v.events]), [true, { plays: 0, seeks: 0 }])
  const bytes = await downloaded("Archive/youtube/video/Example - 360p.mp4")
  const { streams } = await probe(t, bytes)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  assert.equal((await index(1)).resources[0].bytes, bytes.length)
})

function webmTracks(width = 640, height = 360) {
  return ["video", "audio"].map((kind, i) => {
    const source = i ? "sine=frequency=440:sample_rate=48000" : "testsrc2=size=" + width + "x" + height + ":rate=" + (height > 1080 ? 3 : 15)
    const output = i ? ["-c:a", "libopus"] : ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8"]
    const bytes = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", source,
      "-t", "3", ...output, "-f", "webm", "pipe:1"], { maxBuffer: 8_000_000 })
    const pos = bytes.indexOf(Buffer.from("1f43b675", "hex"))
    assert.ok(pos > 0)
    const meta = { itag: i ? 251 : 243, mime: kind + '/webm; codecs="' + (i ? "opus" : "vp9") + '"' }
    const format = { itag: meta.itag, mimeType: meta.mime, contentLength: String(bytes.length),
      lastModified: "123", width: i ? undefined : width, height: i ? undefined : height }
    return { format, init: { ...meta, data: bytes.subarray(0, pos) }, body: { ...meta, num: 1, data: bytes.subarray(pos) } }
  })
}

test("the matching successful player response survives cleared timings and is used without a probe", async t => {
  const setup = await fixture(t)
  const { page, settings } = setup
  const tracks = webmTracks()
  const base = "https://local.googlevideo.com/videoplayback?sabr=1&cver=1.2.3&id=a"
  const seen = []
  await page.route("https://local.googlevideo.com/**", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, contentType: "application/vnd.yt-ump",
    status: route.request().url().includes("declined") ? 403 : 200, body: "local",
  }))
  await interceptMedia(t, setup, req => {
    seen.push(new URL(req.url).searchParams.get("case"))
    if (seen.at(-1) !== "player") return { status: 403, headers: {}, body: Buffer.alloc(0) }
    return { body: ump("local", tracks.flatMap(track => [track.init, track.body])),
      headers: { "Content-Type": "application/vnd.yt-ump" } }
  })
  await startDirect(setup, tracks.map(t => t.format), {
    sabr: base + "&case=metadata",
    beforeClick: () => page.evaluate(async base => {
      for (const url of [base + "&case=player", base + "&case=declined", base.replace("id=a", "id=other")]) {
        await (await fetch(url, { method: "POST" })).arrayBuffer()
      }
      performance.clearResourceTimings()
    }, base),
  })
  const done = await waitForTask(settings, task => ["failed", "completed"].includes(task.stage))
  assert.deepEqual(seen, ["player"])
  assert.equal(done.sourceKind, "player")
  assert.equal(done.stage, "completed")
  assert.deepEqual(await page.locator("video").evaluate(v => v.events), { plays: 0, seeks: 0 })
  assert.doesNotMatch(JSON.stringify(done), /googlevideo|videoplayback/)
})

test("a SABR 403 before expiry is a single refusal, with a safe source label instead of an expiry claim", async t => {
  const setup = await fixture(t)
  const { page, settings } = setup
  const tracks = webmTracks()
  let calls = 0
  await interceptMedia(t, setup, async () => {
    calls++
    await page.evaluate(() => {
      const player = document.querySelector("#movie_player")
      const previous = player.getPlayerResponse()
      previous.streamingData.serverAbrStreamingUrl += "&rn=4&rbuf=5"
      player.getPlayerResponse = () => previous
    })
    return { status: 403, headers: {}, body: Buffer.alloc(0) }
  })
  await startDirect(setup, tracks.map(t => t.format), {
    sabr: "https://local.googlevideo.com/videoplayback?sabr=1&cver=1.2.3&id=a&expire=4102444800",
  })
  const job = await waitForTask(settings, task => task.stage === "failed")
  assert.equal(job.httpStatus, 403)
  assert.equal(job.error, "accessDenied")
  await page.locator("[data-still-reel=panel] dialog section[data-stage=failed]").getByText(/HTTP 403/).waitFor()
  assert.equal(job.sourceKind, "metadata")
  assert.equal(job.bytes, 0)
  const row = settings.locator(".download-entry")
  await row.getByText(/YouTube SABR · Page metadata · HTTP 403/).waitFor()
  assert.doesNotMatch(await row.innerText(), /expired|googlevideo|4102444800/i)
  assert.equal(calls, 1)
})

test("a refused SABR continuation uses a new confirmed address and keeps the saved video and visible progress", async t => {
  const { pending, release } = holdResponse(t)
  const setup = await fixture(t)
  const { page, settings, downloaded } = setup
  const [video, audio] = webmTracks()
  const base = "https://local.googlevideo.com/videoplayback?sabr=1&cver=1.2.3&id=a"
  const player = name => page.evaluate(async url => {
    await (await fetch(url, { method: "POST" })).arrayBuffer()
    performance.clearResourceTimings()
  }, base + "&case=" + name)
  await page.route("https://local.googlevideo.com/**", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, contentType: "application/vnd.yt-ump", body: "local",
  }))
  const seen = []
  const headers = { "Content-Type": "application/vnd.yt-ump" }
  await interceptMedia(t, setup, async req => {
    seen.push(new URL(req.url).searchParams.get("case"))
    if (seen.length === 1) return { headers, body: ump("local", [video.init, audio.init, video.body]) }
    if (seen.length === 2) {
      await player("updated")
      return { status: 403, headers: {}, body: Buffer.alloc(0) }
    }
    await pending
    return { headers, body: ump("local", [audio.body]) }
  })
  await startDirect(setup, [video.format, audio.format], { sabr: base, beforeClick: () => player("original") })
  const count = video.init.data.length + audio.init.data.length + video.body.data.length
  const partial = await waitForTask(settings, task => task.bytes === count)
  const card = page.locator("[data-still-reel=panel] dialog")
  await card.locator("progress").waitFor()
  const ratio = count / (count + audio.body.data.length)
  await page.waitForFunction(ratio => {
    const bar = document.querySelector("[data-still-reel=panel]")?.shadowRoot?.querySelector("progress")
    return bar && Math.abs(bar.value - ratio) < 0.00001
  }, ratio)
  await card.getByRole("button", { name: en.close }).click()
  await card.waitFor({ state: "hidden" })
  const action = page.locator("[data-still-reel=action] button")
  assert.match(await action.innerText(), new RegExp(Math.floor(ratio * 100) + "%"))
  await action.click()
  await card.locator("progress").waitFor()
  assert.equal(await card.locator("progress").evaluate(bar => bar.value), ratio)
  assert.equal(await card.locator("button.primary").count(), 0)
  await page.keyboard.press("Escape")
  await card.waitFor({ state: "hidden" })
  release()
  const done = await waitForTask(settings, task => ["completed", "failed"].includes(task.stage))
  assert.equal(done.key, partial.key)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.deepEqual(seen, ["original", "original", "updated"])
  const result = await probe(t, await downloaded("Archive/youtube/video/Example - 360p.webm"))
  assert.deepEqual(result.streams.map(track => track.codec_name).sort(), ["opus", "vp9"])
  assert.deepEqual(await page.locator("video").evaluate(v => v.events), { plays: 0, seeks: 0 })
})

test("SABR accepts a standalone first packet and Chrome saves the assembled WebM after the page closes", async t => {
  const setup = await fixture(t)
  const { page, settings, context, downloaded, index } = setup
  const tracks = webmTracks()
  const chunks = ["init", "body"].map(key => ump("local", tracks.map(track => track[key])))
  let calls = 0
  await interceptMedia(t, setup, req => {
    assert.equal(req.method, "POST")
    return { body: chunks[calls++], headers: { "Content-Type": "application/vnd.yt-ump" } }
  })
  let pages = 0
  context.on("page", () => pages++)
  await startDirect(setup, tracks.map(t => t.format), {
    sabr: "https://local.googlevideo.com/videoplayback?sabr=1&cver=1.2.3&id=a",
  })
  assert.deepEqual(await page.locator("video").evaluate(v => [v.paused, v.events]), [true, { plays: 0, seeks: 0 }])
  await page.close()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed", 15_000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(calls, 2)
  assert.equal(pages, 0)
  const file = await downloaded("Archive/youtube/video/Example - 360p.webm")
  const { streams } = await probe(t, file)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["opus", "vp9"])
  const chromeFiles = await settings.evaluate(async () => (await chrome.downloads.search({ state: "complete" }))
    .filter(f => f.filename.endsWith(".webm")).map(f => [f.byExtensionId === chrome.runtime.id, f.fileSize]))
  assert.deepEqual(chromeFiles, [[true, file.length]])
  assert.equal((await index(1)).resources[0].bytes, file.length)
})

test("a 2160p WebM finishes after an interrupted SABR audio track without a new init or duplicate video", async t => {
  const setup = await fixture(t)
  const { page, settings, downloaded } = setup
  const [video, audio] = webmTracks(3840, 2160)
  const chunks = [ump("local", [video.init, audio.init, video.body]), undefined, ump("local", [audio.body])]
  let calls = 0
  await interceptMedia(t, setup, () => {
    const body = chunks[calls++]
    return body ? { body, headers: { "Content-Type": "application/vnd.yt-ump" } }
      : { status: 503, body: Buffer.alloc(0), headers: {} }
  })
  await startDirect(setup, [video.format, audio.format], {
    sabr: "https://local.googlevideo.com/videoplayback?sabr=1&cver=1.2.3&id=a",
  })
  const job = await waitForTask(settings, item => item.stage === "retrying")
  assert.equal(job.bytes, video.init.data.length + video.body.data.length + audio.init.data.length)
  assert.equal(job.quality, 2160)
  await page.close()
  const done = await waitForTask(settings, item => ["completed", "failed"].includes(item.stage), 20_000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(done.key, job.key)
  assert.equal(calls, 3)
  const result = await probe(t, await downloaded("Archive/youtube/video/Example - 2160p.webm"))
  const picture = result.streams.find(track => track.codec_name === "vp9")
  assert.deepEqual([picture.width, picture.height], [3840, 2160])
  assert.ok(result.streams.some(track => track.codec_name === "opus"))
})

test("a temporary outage retries the exact offset without waiting for playback or the original page", async t => {
  const setup = await fixture(t)
  const { page, settings, downloaded } = setup
  const data = await mp4Tracks(t)
  const starts = []
  await interceptMedia(t, setup, req => {
    const start = Number((req.headers.Range ?? req.headers.range).match(/bytes=(\d+)/)[1])
    starts.push(start)
    if (starts.length === 1) return { status: 206, body: data[0].subarray(0, 65536),
      headers: { "content-type": "video/mp4", "content-range": "bytes 0-65535/" + data[0].length } }
    if (starts.length === 2) return { status: 503, headers: {}, body: Buffer.alloc(0) }
    return part(req, data)
  })
  await startDirect(setup, directFormats(data))
  const task = await waitForTask(settings, item => item.stage === "retrying")
  assert.equal(task.bytes, 65536)
  assert.equal(task.httpStatus, 503)
  const row = settings.locator(".download-entry")
  await row.getByText(/Reconnecting in/).waitFor()
  await page.evaluate(() => {
    history.pushState({}, "", "/watch?v=next")
    document.dispatchEvent(new Event("yt-navigate-finish"))
  })
  assert.equal((await tasks(settings))[0].sourceUrl, watch)
  await page.close()
  await settings.reload()
  const saved = await waitForTask(settings, item => item.stage === "completed", 18000)
  assert.equal(saved.key, task.key)
  assert.deepEqual(starts, [0, 65536, 65536, 0])
  const bytes = await downloaded("Archive/youtube/video/Example - 360p.mp4")
  const { streams } = await probe(t, bytes)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
})

test("a replaced media link can recover automatically without a page reload or losing the selected track", async t => {
  const setup = await fixture(t)
  const data = await mp4Tracks(t)
  const calls = []
  await interceptMedia(t, setup, async req => {
    calls.push(req.url)
    if (calls.length === 1) {
      await setup.page.evaluate(() => { window.localFormats[0].url += "&fresh=1" })
      return { status: 403, headers: {}, body: Buffer.alloc(0) }
    }
    return part(req, data)
  })
  await startDirect(setup, directFormats(data))
  const task = await waitForTask(setup.settings, item => item.stage === "completed" || item.stage === "failed")
  assert.equal(task.stage, "completed", JSON.stringify(task))
  assert.equal(calls.length, 3)
  assert.equal(calls[1], calls[0] + "&fresh=1")
  assert.equal((await tasks(setup.settings)).length, 1)
})

test("the toolbar opens the manager and duplicate clicks, pause, resume and removal affect only one job", async t => {
  const { pending, release } = holdResponse(t)
  const setup = await fixture(t)
  const { context, page, settings, origin } = setup
  const data = await mp4Tracks(t)
  const popup = await context.newPage()
  await popup.goto(origin + "/popup.html?quick")
  const created = context.waitForEvent("page")
  await popup.getByText(en.downloads.link, { exact: true }).click()
  const manager = await created
  await manager.waitForURL(origin + "/popup.html?downloads")
  await interceptMedia(t, setup, async req => {
    await pending
    return part(req, data)
  })
  await startDirect(setup, directFormats(data))
  const job = await waitForTask(settings, item => item.stage === "reading")
  const action = page.locator("[data-still-reel=action] button")
  const panel = page.locator("[data-still-reel=panel]")
  const card = panel.locator("dialog")
  await card.locator("progress").waitFor()
  await card.getByRole("button", { name: en.close }).click()
  await card.waitFor({ state: "hidden" })
  await action.filter({ hasText: "0%" }).waitFor()
  await action.click()
  await card.locator("progress").waitFor()
  await card.getByText(en.bitrate + " " + en.automatic, { exact: false }).waitFor()
  assert.equal(await card.locator(".buffer-values svg").count(), 1)
  assert.equal(await card.locator(".video-controls, select, aside").count(), 0)
  assert.equal(await card.locator("button.primary").count(), 0)
  assert.equal((await tasks(manager)).length, 1)
  assert.equal((await tasks(manager))[0].key, job.key)
  await page.reload()
  await action.filter({ hasText: "0%" }).waitFor()
  assert.equal(await panel.locator("dialog, aside").count(), 0)
  await action.click()
  await card.locator("progress").waitFor()
  assert.equal((await tasks(manager))[0].key, job.key)
  await card.getByRole("button", { name: en.downloads.link }).click()
  await manager.bringToFront()
  const row = manager.locator(".download-entry")
  await row.getByRole("button", { name: en.downloads.pause, exact: true }).click()
  await row.getByRole("button", { name: en.downloads.resume, exact: true }).waitFor()
  assert.equal((await tasks(manager))[0].stage, "paused")
  await card.getByText(new RegExp(en.downloads.states.paused)).waitFor()
  await page.close()
  await row.getByRole("button", { name: en.downloads.resume, exact: true }).click()
  await waitForTask(manager, item => item.key === job.key && item.stage === "reading")
  await row.getByRole("button", { name: en.downloads.remove, exact: true }).click()
  await row.getByText(en.downloads.confirm, { exact: true }).click()
  release()
  await manager.getByText(en.downloads.empty, { exact: true }).waitFor()
  assert.deepEqual(await tasks(manager), [])
  assert.deepEqual(await manager.evaluate(() => chrome.storage.session.get()), {})
  assert.equal(await manager.evaluate(async () => (await chrome.downloads.search({})).length), 0)
})

test("first-response errors show the actual protocol and status but no URL, and retry reuses the task", async t => {
  const setup = await fixture(t)
  const { settings } = setup
  const data = await mp4Tracks(t)
  await interceptMedia(t, setup, () => ({ status: 400, body: Buffer.alloc(0), headers: {} }))
  await startDirect(setup, directFormats(data))
  const job = await waitForTask(settings, item => item.stage === "failed")
  assert.equal(job.error, "sourceRejected")
  assert.equal(job.httpStatus, 400)
  const row = settings.locator(".download-entry")
  await row.getByText(/Byte ranges · HTTP 400/).waitFor()
  assert.doesNotMatch(JSON.stringify(job), /googlevideo|videoplayback|blob:/)
  await settings.waitForFunction(async () => !(await chrome.offscreen.hasDocument()))
  await interceptMedia(t, setup, req => part(req, data))
  await row.getByRole("button", { name: en.downloads.retry, exact: true }).click()
  const saved = await waitForTask(settings, item => item.stage === "completed")
  assert.equal(saved.key, job.key)
  assert.equal(saved.httpStatus, undefined)
  assert.equal((await tasks(settings)).length, 1)
})

test("a 1h10m54s transfer larger than the page's 128 MiB cache survives closing both tabs", {
  skip: !process.env.STILL_REEL_LONG_TEST, timeout: 300_000,
}, async t => {
  const { duration, data } = await longVideo(t)
  const size = data[0].length + data[1].length
  assert.ok(size > 128 * 1024 ** 2)
  const setup = await fixture(t)
  const { page, context, origin, settings, downloaded } = setup
  const offsets = [0, 0]
  const formats = directFormats(data)
  Object.assign(formats[0], { width: 320, height: 180 })
  let calls = 0
  await interceptMedia(t, setup, request => {
    calls++
    const i = request.url === formats[0].url ? 0 : 1
    const response = part(request, data)
    assert.equal((request.headers.Range ?? request.headers.range).split("-")[0], "bytes=" + offsets[i])
    offsets[i] += response.body.length
    return response
  })
  await startDirect(setup, formats, { duration })
  await waitForTask(settings, task => task.bytes > 0 && task.stage === "reading")
  await page.close()
  await settings.close()
  await delay(1700)
  const manager = await context.newPage()
  await manager.goto(origin + "/popup.html?downloads")
  const done = await waitForTask(manager, task => ["completed", "failed"].includes(task.stage), 180_000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.deepEqual(offsets, data.map(v => v.length))
  assert.equal(done.duration, duration)
  const file = await downloaded("Archive/youtube/video/Example - 180p.mp4")
  const result = await probe(t, file)
  assert.deepEqual(result.streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  assert.ok(Math.abs(+result.format.duration - duration) < 0.15)
  assert.equal(done.bytes, file.length)
  t.diagnostic(JSON.stringify({ duration, size, calls, saved: file.length, decoded: result.format.duration }))
})

test("native downloads apply the folder template only to this extension's files", async t => {
  const { page, settings, origin, downloaded, requested, index } = await fixture(t)
  for (const [url, expected] of [[watch, "youtube/video/Example"], [post, "x/video/Clip"]]) {
    await page.goto(url)
    await segmented(t, page.locator("video"), "full")
    await page.locator("[data-still-reel=action] button").click()
    assert.equal(await page.locator(".download-all").count(), 0)
    await page.locator("[data-still-reel=panel] button.primary").click()
    const bytes = await downloaded("Archive/" + expected + " - 360p.mp4")
    const { streams } = await probe(t, bytes)
    assert.deepEqual(streams.map(track => track.codec_name).sort(), ["aac", "h264"])
  }
  await page.goto(photos)
  const button = page.locator("[data-still-reel=action] button")
  await button.click()
  const panel = page.locator("[data-still-reel=panel]")
  await panel.getByRole("button", { name: en.photoNumber.replace("{number}", "2") }).click()
  assert.equal(await panel.locator("select[name=imageQuality]").inputValue(), "720")
  assert.equal(await panel.locator("select[name=imageFormat]").inputValue(), "webp")
  assert.deepEqual(requested, [])
  await panel.locator("button.primary").click()
  const photo = await downloaded("Archive/x/image/Photos · 2 - 720x360.webp")
  const { streams } = await probe(t, photo)
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height]), [["webp", 720, 360]])
  assert.deepEqual(requested, ["https://pbs.twimg.com/media/second"])
  await page.evaluate(() => {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob(["other"], { type: "text/plain" }))
    link.download = "unrelated.txt"
    link.click()
  })
  assert.equal((await downloaded("unrelated.txt")).toString(), "other")
  const library = await index(3)
  assert.equal(library.version, 1)
  assert.deepEqual(library.resources.map(r => r.path).sort(), [
    "Archive/x/image/Photos · 2 - 720x360.webp", "Archive/x/video/Clip - 360p.mp4", "Archive/youtube/video/Example - 360p.mp4",
  ])
  const saved = library.resources.find(item => item.type === "image")
  assert.equal(saved.account, "local")
  assert.equal(saved.sourceUrl, "https://x.com/local/status/25")
  assert.equal(saved.bytes, photo.length)
  assert.ok(Date.parse(saved.savedAt))
  assert.equal(library.resources.find(item => item.site === "youtube").sourceUrl, watch)
  assert.doesNotMatch(JSON.stringify(library), /blob:|unrelated|index\.json|test-downloads/)
  await settings.goto(origin + "/popup.html?downloads")
  const rows = await tasks(settings)
  assert.deepEqual(rows.map(row => row.site).sort(), ["x", "x", "youtube"])
  assert.doesNotMatch(JSON.stringify(rows), /blob:|unrelated|index\.json|test-downloads/)
  const photoRow = rows.find(row => row.title.endsWith(".webp"))
  assert.equal((await tasks(settings, "remove", photoRow.key)).length, 2)
  assert.deepEqual(await downloaded("Archive/x/image/Photos · 2 - 720x360.webp"), photo)
  assert.equal((await index(3)).resources.length, 3)
})

async function openGallery(page, urls) {
  const gallery = "https://x.com/local/status/81"
  await page.route(gallery, route => route.fulfill({
    contentType: "text/html",
    body: `<article><div data-testid="tweetText">Gallery</div>
      <div>${urls.map(url => '<div data-testid="tweetPhoto"><img src="' + url + '"></div>').join("")}</div>
      <a href="/local/status/81"><time>Now</time></a></article>`,
  }))
  await page.goto(gallery)
  await page.locator("[data-still-reel=action] button").click()
  return page.locator("[data-still-reel=panel]")
}

test("a local save date and the post publisher route single and batch files", async t => {
  const { page, settings, downloaded, index } = await fixture(t)
  await settings.evaluate(() => chrome.storage.sync.set({ folder: "Still Reel/{site}/{time}/{account}/{type}" }))
  const date = await settings.evaluate(() => {
    const now = new Date()
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-")
  })
  await page.goto(watch)
  await page.evaluate(() => document.body.insertAdjacentHTML("afterbegin",
    '<ytd-watch-metadata><div id="owner"><a href="/@channel">Display name</a></div></ytd-watch-metadata>'))
  await segmented(t, page.locator("video"), "full")
  await page.locator("[data-still-reel=action] button").click()
  await page.locator("[data-still-reel=panel] button.primary").click()
  await downloaded("Still Reel/youtube/" + date + "/channel/video/Example - 360p.mp4")
  await page.goto(photos)
  await page.locator("[data-still-reel=action] button").click()
  await page.locator("[data-still-reel=panel] button.primary").click()
  for (const n of [1, 2]) await downloaded("Still Reel/x/" + date + "/local/image/Photos · " + n + " - 720x360.webp")
  await settings.evaluate(() => chrome.storage.sync.set({ dateSource: "published" }))
  await page.locator("article time").evaluate(time => { time.dateTime = "2021-05-06" })
  await page.locator("[data-still-reel=panel] aside").waitFor()
  await page.locator("[data-still-reel=action] button").click()
  await page.locator("[data-still-reel=panel] button.primary").click()
  for (const n of [1, 2]) await downloaded("Still Reel/x/2021-05-06/local/image/Photos · " + n + " - 720x360.webp")
  const { resources } = await index(5)
  assert.equal(resources.filter(item => item.publishedDate === "2021-05-06").length, 2)
  assert.equal(resources.find(r => r.type === "video").account, "channel")
})

test("every update overwrites the canonical index while media with repeated names keeps real suffixes", async t => {
  const { page, downloads, downloaded, index } = await fixture(t)
  const dir = join(downloads, "Still Reel")
  await mkdir(dir)
  await writeFile(join(dir, "index.json"), "previous index")
  const panel = await openGallery(page, ["https://pbs.twimg.com/media/index-conflict"])
  await panel.locator("button.primary").click()
  await index(1)
  await page.locator("[data-still-reel=action] button").click()
  await panel.locator("button.primary").click()
  const { resources } = await index(2)
  assert.deepEqual((await readdir(dir)).sort(), ["index.json"])
  const names = await readdir(join(downloads, "Archive/x/image"))
  assert.deepEqual(resources.map(item => item.name).sort(), names.sort())
  assert.equal(new Set(resources.map(item => item.path)).size, 2)
})

test("the toolbar and manager share automatic index generation without disabling manual rebuild", async t => {
  const { page, settings, origin, context, downloads, downloaded, index } = await fixture(t)
  const quick = await context.newPage()
  await quick.goto(origin + "/popup.html?quick")
  await settings.goto(origin + "/popup.html?downloads")
  const toolbarSwitch = quick.getByRole("switch", { name: en.library.autoIndex })
  const managerSwitch = settings.getByRole("switch", { name: en.library.autoIndex })
  await toolbarSwitch.and(quick.locator('[aria-checked="true"]')).click()
  await managerSwitch.and(settings.locator('[aria-checked="false"]')).waitFor()
  await quick.reload()
  await toolbarSwitch.and(quick.locator('[aria-checked="false"]')).waitFor()

  const panel = await openGallery(page, ["https://pbs.twimg.com/media/index-off"])
  await panel.locator("button.primary").click()
  await downloaded("Archive/x/image/Gallery - 720x360.webp")
  await waitForTask(settings, task => task.stage === "completed")
  // Cross the automatic writer's debounce after the completed file entered the catalog.
  await delay(800)
  const jsonDownloads = await settings.evaluate(() =>
    chrome.downloads.search({ filenameRegex: "index.*[.]json$" }))
  assert.deepEqual(jsonDownloads, [])

  await managerSwitch.click()
  await toolbarSwitch.and(quick.locator('[aria-checked="true"]')).waitFor()
  await page.locator("[data-still-reel=action] button").click()
  await panel.locator("button.primary").click()
  await index(2)

  await toolbarSwitch.click()
  await managerSwitch.and(settings.locator('[aria-checked="false"]')).waitFor()
  await rm(join(downloads, "Still Reel", "index.json"))
  await settings.getByRole("link", { name: en.library.title }).click()
  await settings.getByRole("button", { name: en.library.rebuild }).click()
  await settings.getByText(en.library.rebuilt).waitFor()
  const rebuilt = await index(2)
  assert.equal(rebuilt.resources.length, 2)
})

test("the index page only adds older media from the chosen folder and can rebuild a missing file", async t => {
  const { page, settings, index, downloads } = await fixture(t)
  await settings.evaluate(() => chrome.storage.sync.set({ folder: "Still Reel/{site}" }))
  const panel = await openGallery(page, ["https://pbs.twimg.com/media/current"])
  await panel.locator("button.primary").click()
  const [current] = (await index(1)).resources
  await settings.getByRole("link", { name: en.library.title }).click()
  await settings.waitForURL("**/popup.html?index")
  const library = settings
  const choose = library.getByRole("button", { name: en.library.choose })
  await choose.waitFor()
  await library.getByText(en.library.count.replace("{count}", "1")).waitFor()
  assert.equal(await library.evaluate(() => typeof window.showDirectoryPicker), "function")
  // Use Chrome's isolated, temporary storage in place of the OS picker.
  await library.evaluate(async name => {
    const base = await navigator.storage.getDirectory()
    const other = await base.getDirectoryHandle("Other", { create: true })
    const root = await base.getDirectoryHandle("Still Reel", { create: true })
    const site = await root.getDirectoryHandle("x", { create: true })
    const hidden = await root.getDirectoryHandle(".hidden", { create: true })
    for (const [folder, filename] of [
      [other, "unrelated.jpg"], [site, name], [root, "old.WEBM"], [site, "older.jpg"], [root, "index.json"],
      [root, "text.txt"], [hidden, "private.png"], [site, ".thumbnail.png"], [site, "empty.png"],
    ]) {
      const file = await folder.getFileHandle(filename, { create: true })
      const writer = await file.createWritable()
      if (filename !== "empty.png") await writer.write("older")
      await writer.close()
    }
    for (const method of ["text", "arrayBuffer", "stream", "slice"]) {
      File.prototype[method] = () => { throw new Error("Media bytes must stay unread") }
    }
    const choices = [other, root, root]
    window.showDirectoryPicker = async options => {
      if (options.mode !== "read" || options.startIn !== "downloads") throw new Error("Expected read-only")
      return choices.shift()
    }
  }, current.name)
  await choose.click()
  await library.getByText(en.library.wrongFolder).waitFor()
  await choose.click()
  await library.getByText(en.library.added.replace("{count}", "2")).waitFor()
  const { resources } = await index(3)
  assert.deepEqual(resources.find(r => r.name === current.name), current)
  assert.deepEqual(resources.filter(r => !r.account).map(r => [r.path, r.bytes, r.type, r.sourceUrl]).sort(), [
    ["Still Reel/old.WEBM", 5, "video", null], ["Still Reel/x/older.jpg", 5, "image", null],
  ])
  await choose.click()
  await library.getByText(en.library.noNew).waitFor()
  await rm(join(downloads, "Still Reel", "index.json"))
  await library.getByRole("button", { name: en.library.rebuild }).click()
  await library.getByText(en.library.rebuilt).waitFor()
  assert.deepEqual((await index(3)).resources, resources)
  assert.deepEqual((await readdir(join(downloads, "Still Reel"))).sort(), ["index.json", "x"])
})

test("a single photo has no batch selection and downloads normally", async t => {
  const { page, downloaded, requested } = await fixture(t)
  const url = "https://pbs.twimg.com/media/only"
  const panel = await openGallery(page, [url])
  const download = panel.getByRole("button", { name: en.download, exact: true })
  await download.waitFor()
  assert.equal(await panel.locator(".media-options, .batch-preview").count(), 0)
  assert.deepEqual(requested, [])
  await download.click()
  await downloaded("Archive/x/image/Gallery - 720x360.webp")
  assert.deepEqual(requested, [url])
})

test("Download now saves even the photos beyond the preview, one swipe selects only the first", async t => {
  const { page, downloads, downloaded, requested, index } = await fixture(t)
  const urls = Array.from({ length: 13 }, (_, i) => "https://pbs.twimg.com/media/full-" + i)
  const panel = await openGallery(page, urls)
  const selected = panel.locator(".media-options [aria-pressed=true]")
  const download = panel.getByRole("button", { name: en.download, exact: true })
  const all = en.batch.download.replace("{count}", "13")
  assert.equal(await selected.innerText(), all)
  assert.equal(await panel.locator(".batch-preview canvas").count(), 8)
  assert.equal(await panel.locator(".batch-preview").innerText(), "+5")
  assert.deepEqual(requested, [])
  await download.click()
  await panel.getByText(en.batch.complete.replace("{count}", "13"), { exact: false }).waitFor()
  const folder = "Archive/x/image/"
  const names = urls.map((_, i) => "Gallery · " + (i + 1) + " - 720x360.webp")
  for (const name of names) await downloaded(folder + name)
  assert.deepEqual(requested, urls)

  await page.locator("[data-still-reel=action] button").click()
  assert.equal(await selected.innerText(), all)
  await panel.locator(".batch-preview").hover()
  await page.mouse.wheel(80, 0)
  await selected.filter({ hasText: en.photoNumber.replace("{number}", "1") }).waitFor()
  assert.equal(await panel.locator(".photo-preview canvas").getAttribute("aria-label"), "Gallery · 1")
  await panel.locator("select[name=imageFormat]").selectOption("png")
  assert.deepEqual(requested, urls)
  await download.click()
  const first = "Gallery · 1 - 720x360.png"
  await downloaded(folder + first)
  await panel.locator("aside").waitFor()
  assert.deepEqual(requested, [...urls, urls[0]])
  assert.deepEqual((await readdir(join(downloads, folder))).sort(), [...names, first].sort())
  assert.deepEqual((await index(14)).resources.map(r => r.name).sort(), [...names, first].sort())
})

test("selecting Download all waits for Download now and retries only failed images", async t => {
  const { page, downloads, downloaded, requested, index } = await fixture(t)
  const urls = Array.from({ length: 8 }, (_, i) => "https://pbs.twimg.com/media/gallery-" + (i + 1))
  let interrupted = false
  await page.route(urls[4], route => {
    if (route.request().resourceType() !== "fetch" || interrupted) return route.fallback()
    interrupted = true
    return route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "" })
  })
  const panel = await openGallery(page, urls)
  const all = panel.getByRole("button", { name: en.batch.download.replace("{count}", "8") })
  await panel.locator("select[name=imageFormat]").selectOption("png")
  await panel.getByRole("button", { name: en.photoNumber.replace("{number}", "4") }).click()
  assert.equal(await panel.locator("select[name=imageFormat]").inputValue(), "png")
  await all.click()
  assert.equal(await all.getAttribute("aria-pressed"), "true")
  assert.equal(await panel.locator("select[name=imageFormat]").inputValue(), "png")
  const download = panel.getByRole("button", { name: en.download, exact: true })
  await download.evaluate(button => button.click())
  assert.deepEqual(requested, [])
  await download.click()
  await panel.getByText(en.batch.partial.replace("{saved}", "7").replace("{total}", "8")).waitFor()
  assert.match(await panel.locator("li").innerText(), /Image 5/)
  assert.deepEqual(requested, urls.filter(url => url !== urls[4]))
  assert.ok((await index(7)).resources.every(item => !item.name.startsWith("Gallery · 5 ")))
  await panel.getByRole("button", { name: en.batch.retry.replace("{count}", "1") }).click()
  await panel.locator("aside").getByText(en.batch.complete.replace("{count}", "8"), { exact: false }).waitFor()
  assert.deepEqual(requested, [...urls.filter(url => url !== urls[4]), urls[4]])
  const names = urls.map((_, i) => "Gallery · " + (i + 1) + " - 720x360.png")
  for (const name of names) {
    const bytes = await downloaded("Archive/x/image/" + name)
    assert.equal(bytes.toString("ascii", 1, 4), "PNG")
    assert.equal(bytes.readUInt32BE(16), 720)
    assert.equal(bytes.readUInt32BE(20), 360)
  }
  assert.deepEqual((await readdir(join(downloads, "Archive/x/image"))).sort(), names)
  assert.deepEqual((await index(8)).resources.map(item => item.name).sort(), names)
})

test("dragging the selected option to the right selects only image 1, dragging back restores all", async t => {
  const { page, downloaded, requested } = await fixture(t)
  const urls = ["first", "second"].map(name => "https://pbs.twimg.com/media/" + name)
  const panel = await openGallery(page, urls)
  const strip = panel.locator(".media-options")
  const active = strip.locator("[aria-pressed=true]")
  const all = strip.locator(".download-all")
  const first = strip.getByRole("button", { name: en.photoNumber.replace("{number}", "1") })
  for (const destination of [first, all, first]) {
    await active.dragTo(destination)
    assert.equal(await destination.getAttribute("aria-pressed"), "true")
    assert.equal(await active.count(), 1)
    assert.deepEqual(requested, [])
  }
  await panel.getByRole("button", { name: en.download, exact: true }).click()
  await downloaded("Archive/x/image/Gallery · 1 - 720x360.webp")
  assert.deepEqual(requested, [urls[0]])
})

test("Download all scrolls with the gallery and dragging it never starts a download", async t => {
  const { page, requested } = await fixture(t)
  const urls = Array.from({ length: 8 }, (_, i) => "https://pbs.twimg.com/media/drag-" + i)
  const panel = await openGallery(page, urls)
  const strip = panel.locator(".media-options")
  const all = strip.locator("button.download-all:first-child")
  const active = strip.locator('[aria-pressed="true"]')
  assert.equal(await all.innerText(), en.batch.download.replace("{count}", "8"))
  assert.equal(await panel.locator(".download-all").count(), 1)
  assert.equal(await active.innerText(), en.batch.download.replace("{count}", "8"))
  assert.ok(await all.evaluate(button => {
    const first = button.nextElementSibling
    return first.getAttribute("aria-pressed") === "false" &&
      getComputedStyle(button).backgroundColor !== getComputedStyle(first).backgroundColor
  }))
  const rect = await all.boundingBox()
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.mouse.move(rect.x - rect.width, rect.y + rect.height / 2, { steps: 8 })
  await page.mouse.up()
  assert.ok(await strip.evaluate(row =>
    row.firstElementChild.getBoundingClientRect().right <= row.getBoundingClientRect().left))
  await active.press("Home")
  assert.equal(await strip.evaluate(row => row.scrollLeft), 0)
  assert.equal(await active.innerText(), en.batch.download.replace("{count}", "8"))
  assert.deepEqual(requested, [])
})

test("gallery scrolling, drag, trackpad inertia and arrow keys work without a visible scrollbar", async t => {
  const { page, requested } = await fixture(t)
  const urls = Array.from({ length: 8 }, (_, i) => "https://pbs.twimg.com/media/slide-" + i)
  const panel = await openGallery(page, urls)
  const strip = panel.locator(".media-options")
  const preview = panel.locator(".photo-preview")
  const active = strip.locator('[aria-pressed="true"]')
  const current = number => active.filter({ hasText: number ? en.photoNumber.replace("{number}", String(number))
    : en.batch.download.replace("{count}", "8") }).waitFor()
  await current(0)
  assert.ok(await strip.evaluate(row => row.scrollWidth > row.clientWidth &&
    (getComputedStyle(row).scrollbarWidth === "none" || getComputedStyle(row, "::-webkit-scrollbar").display === "none")))
  await strip.hover()
  await page.mouse.wheel(0, 115)
  await page.waitForFunction(row => row.scrollLeft > 0, await strip.elementHandle())
  await current(0)
  await page.mouse.wheel(90, 0)
  await current(1)
  await active.press("ArrowLeft")
  await current(0)
  await active.press("ArrowRight")
  await current(1)
  await preview.hover()
  await preview.evaluate(box => box.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaX: -60 })))
  await current(0)
  assert.ok(await active.evaluate(button => button.matches(":focus")))
  await panel.locator(".batch-preview").hover()
  await page.mouse.wheel(90, 0)
  await current(1)
  assert.ok(await active.evaluate(button => button.matches(":focus")))
  await active.press("ArrowRight")
  await current(2)
  await active.press("End")
  await current(8)
  assert.ok(await active.evaluate(button => button.matches(":focus")))
  await page.setViewportSize({ width: 320, height: 680 })
  await page.waitForFunction(button => button.getBoundingClientRect().right <=
    button.parentElement.getBoundingClientRect().right + 1, await active.elementHandle())
  assert.ok(await panel.locator("header").evaluate(header => header.clientHeight <= 34))
  await page.setViewportSize({ width: 620, height: 700 })
  assert.ok(await active.evaluate(button =>
    button.getBoundingClientRect().right <= button.parentElement.getBoundingClientRect().right + 1))
  await preview.evaluate(async box => {
    const root = box.getRootNode()
    for (let i = 0; i < 4; i++) {
      const area = root.querySelector(".photo-preview")
      area.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: -60 }))
      await new Promise(requestAnimationFrame)
    }
  })
  await current(7)
  const box = await preview.boundingBox()
  await page.mouse.move(box.x + 70, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(box.x + 180, box.y + 80, { steps: 5 })
  await page.mouse.up()
  await current(6)
  await active.press("ArrowLeft")
  await current(5)
  await active.press("Home")
  await current(0)
  assert.ok(await active.evaluate(button => button.matches(":focus")))
  await active.press("ArrowLeft")
  await current(0)
  assert.equal(await strip.evaluate(row => row.scrollLeft), 0)
  assert.deepEqual(requested, [])
})

test("a mixed post saves both video orientations and a photo to their own folders", async t => {
  const { page, downloaded, index } = await fixture(t)
  const mixed = "https://x.com/local/status/85"
  await page.route(mixed, route => route.fulfill({
    contentType: "text/html",
    body: `<article><div data-testid="tweetText">Mixed</div>
      <div><video muted></video><video muted></video>
        <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/still"></div></div>
      <a href="/local/status/85"><time>Now</time></a></article>`,
  }))
  await page.goto(mixed)
  await segmented(t, page.locator("video").first(), "full")
  await page.locator("video").last().evaluate(async (video, url) => {
    video.src = url
    await video.play()
    video.pause()
  }, await sample(t, { portrait: true }))
  await page.locator("[data-still-reel=action] button").click()
  const panel = page.locator("[data-still-reel=panel]")
  await choose(panel, "resolution", "240p")
  assert.equal(await panel.locator("select[name=imageFormat]").inputValue(), "webp")
  await panel.getByRole("switch").click()
  await panel.getByRole("button", { name: en.download, exact: true }).click()
  await panel.locator("aside").waitFor()
  for (const [name, codec, width, height] of [
    ["video/Mixed · 1 - 240p - Silent.mp4", "h264", 426, 240],
    ["video/Mixed · 2 - 240p - Silent.mp4", "h264", 240, 426],
    ["image/Mixed - 720x360.webp", "webp", 720, 360],
  ]) {
    const { streams } = await probe(t, await downloaded("Archive/x/" + name))
    assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height]), [[codec, width, height]])
  }
  const { resources } = await index(3)
  assert.deepEqual(resources.map(r => r.type).sort(), ["image", "video", "video"])
  assert.ok(resources.every(r => r.sourceUrl === mixed && r.bytes > 0))
})

test("a video placeholder keeps its number and can join a batch on retry after the player loads", async t => {
  const { page, downloads, downloaded } = await fixture(t)
  const lazy = "https://x.com/local/status/89"
  await page.route(lazy, route => route.fulfill({
    contentType: "text/html",
    body: `<article><div data-testid="tweetText">Delayed</div>
      <div><div data-testid="videoPlayer"><div id="first" data-testid="videoComponent"></div></div>
        <div data-testid="videoPlayer"><div data-testid="videoComponent"><video muted></video></div></div></div>
      <a href="/local/status/89"><time>Now</time></a></article>`,
  }))
  await page.goto(lazy)
  await segmented(t, page.locator("video"), "full")
  await page.locator("[data-still-reel=action] button").click()
  const panel = page.locator("[data-still-reel=panel]")
  await panel.getByRole("button", { name: en.download, exact: true }).click()
  await panel.getByText(en.batch.partial.replace("{saved}", "1").replace("{total}", "2")).waitFor()
  assert.match(await panel.locator("li").innerText(), /Video 1/)
  const folder = "Archive/x/video/"
  const names = ["Delayed · 1 - 360p.mp4", "Delayed · 2 - 360p.mp4"]
  await downloaded(folder + names[1])
  await page.locator("#first").evaluate(slot => { slot.outerHTML = "<video muted></video>" })
  await segmented(t, page.locator("video").first(), "full")
  await panel.getByRole("button", { name: en.batch.retry.replace("{count}", "1") }).click()
  await panel.locator("aside").waitFor()
  await downloaded(folder + names[0])
  assert.deepEqual((await readdir(join(downloads, folder))).sort(), names)
})
