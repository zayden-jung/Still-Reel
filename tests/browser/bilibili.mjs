import assert from "node:assert/strict"
import { test } from "node:test"
import en from "../../extension/i18n/en.json" with { type: "json" }
import { fixture, holdResponse } from "./download-fixture.mjs"
import { sample, probe, mp4Tracks } from "./fixture.mjs"
import { interceptMedia, tasks, waitForTask } from "./queue.mjs"
import { choose } from "./choices.mjs"

const bvid = "BV1ab411c7dE"
const pageURL = "https://www.bilibili.com/video/" + bvid + "/"
const initial = { bvid, cid: 123, videoData: { title: "Example", owner: { name: "Author" },
  pubdate: 1609459200, pages: [{ cid: 123, page: 1, part: "First" }, { cid: 456, page: 2, part: "Second" }] } }
const link = (cid, id, host = "main") =>
  "https://" + host + ".bilivideo.com/upgcxcode/56/04/" + cid + "/" + cid + "-1-" + id + ".m4s?sign=temporary"
const playback = cid => ({ code: 0, data: { timelength: 3000, dash: {
  video: [{ baseUrl: link(cid, 30032), backupUrl: [link(cid, 30032, "spare")], mimeType: "video/mp4",
    width: 640, height: 360, codecs: "avc1.64001F", bandwidth: 800000 }],
  audio: [{ base_url: link(cid, 30280), mime_type: "audio/mp4", codecs: "mp4a.40.2", bandwidth: 128000 }],
} } })

async function open(setup, info, pageNumber = 1, player = "<video muted></video>") {
  const { page, settings, origin } = setup
  await settings.goto(origin + "/popup.html?downloads")
  await page.route("https://www.bilibili.com/video/**", route => route.fulfill({ contentType: "text/html", body:
    '<div id="playerWrap"><div class="bpx-player-video-wrap">' + player +
    '</div></div><div id="arc_toolbar_report">Toolbar</div><script>window.__INITIAL_STATE__=' + JSON.stringify(initial) +
    ';window.__playinfo__=' + JSON.stringify(info) +
    ';window.motion=[];for(const name of ["play","seeking"])document.addEventListener(name,()=>motion.push(name),true)</script>',
  }))
  await page.goto(pageURL + "?p=" + pageNumber + "&unused=private")
  const action = page.locator("[data-still-reel=action] button")
  await action.waitFor()
  const panel = page.locator("[data-still-reel=panel]")
  return { action, panel }
}

function partial(request, bytes, count = Infinity) {
  const [, from, to] = (request.headers.Range ?? request.headers.range).match(/^bytes=(\d+)-(\d+)$/)
  const end = Math.min(+to + 1, bytes.length, +from + count)
  return { status: 206, body: bytes.subarray(+from, end), headers: {
    "Content-Type": "application/octet-stream", "Content-Length": end - from,
    "Content-Range": "bytes " + from + "-" + (end - 1) + "/" + bytes.length, ETag: '"track"',
  } }
}

test("Bilibili can bind its server-rendered toolbar and episode selector after Still Reel is mounted", async t => {
  const setup = await fixture(t)
  const { page } = setup
  await page.route("https://www.bilibili.com/video/**", route => {
    const second = new URL(route.request().url()).searchParams.get("p") === "2"
    return route.fulfill({ contentType: "text/html",
    body: `<!doctype html>
      <main id="app">
        <header id="account" hidden>Account and search</header>
        <div id="watch">
          <div id="playerWrap"><video muted></video></div>
          <div id="arc_toolbar_report">${second ? "Episode 2" : "Toolbar"}</div>
          <aside><button id="second">Second episode</button></aside>
        </div>
      </main>
      <script>
        window.__INITIAL_STATE__ = ${JSON.stringify(initial)};
        window.__playinfo__ = ${JSON.stringify(playback(second ? 456 : 123))};
        window.activatePage = () => {
          // Bind the server-rendered layout only after the client bundle arrives.
          const children = Array.from(document.querySelector("#watch").children);
          if (children.length !== 3 || children[1].id !== "arc_toolbar_report") {
            throw Error("Video page has unexpected server-rendered children");
          }
          document.querySelector("#account").hidden = false;
          document.querySelector("#second").addEventListener("click", () => location.assign("?p=2"));
        };
      </script>`,
    })
  })
  await page.goto(pageURL)
  const action = page.locator("[data-still-reel=action] button")
  const panel = page.locator("[data-still-reel=panel]")
  await action.waitFor()
  await page.evaluate(() => window.activatePage())
  assert.equal(await page.locator("#account").isVisible(), true)
  await page.getByRole("button", { name: "Second episode" }).click()
  await page.waitForURL(pageURL + "?p=2")
  assert.equal(await page.locator("#arc_toolbar_report").innerText(), "Episode 2")
  await action.click()
  await panel.getByText("Example - P2 Second", { exact: true }).waitFor()
  assert.equal(await panel.locator("button.primary").isEnabled(), true)
})

test("Bilibili keeps a P2 job after tab close, switches hosts at the checkpoint and saves both tracks in Chrome", async t => {
  const gate = holdResponse(t)
  const setup = await fixture(t)
  const { page, settings, context, downloaded, index } = setup
  const [picture, sound] = await mp4Tracks(t)
  const requests = []
  await interceptMedia(t, setup, async req => {
    requests.push([req.url, req.headers.Range ?? req.headers.range])
    if (requests.length === 1) return partial(req, picture, 4096)
    if (requests.length === 2) {
      await gate.pending
      return { status: 403, body: Buffer.alloc(0), headers: {} }
    }
    return partial(req, req.url.includes("30280") ? sound : picture)
  }, "https://*.bilivideo.com/*")
  let opened = 0
  context.on("page", () => opened++)
  const { action, panel } = await open(setup, playback(456), 2)
  await action.click()
  await panel.getByText("Example - P2 Second", { exact: true }).waitFor()
  assert.equal(await panel.getByRole("switch").getAttribute("aria-checked"), "true")
  assert.equal(requests.length, 0)
  await panel.locator("dialog button.primary").click()
  const started = await waitForTask(settings, item => item.bytes === 4096 || item.stage === "failed")
  assert.equal(started.stage, "reading", JSON.stringify(started))
  assert.equal(started.site, "bilibili")
  assert.equal(started.sourceUrl, pageURL + "?p=2")
  assert.deepEqual(await page.evaluate(() => window.motion), [])
  const rule = await settings.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules())[0])
  assert.deepEqual(rule.condition.initiatorDomains, [setup.origin.split("//")[1]])
  assert.deepEqual(rule.condition.tabIds, [-1])
  assert.equal(rule.action.requestHeaders[0].value, "https://www.bilibili.com/")
  const matches = await settings.evaluate(async url => {
    const input = { url, initiator: chrome.runtime.getURL("index-blob.html"), type: "xmlhttprequest" }
    const senders = [{}, { tabId: 1 }, { initiator: "https://www.bilibili.com/" },
      { url: "https://main.bilivideo.com/api" }, { url: "https://other.example/upgcxcode/123" }]
    return Promise.all(senders.map(async extra =>
      (await chrome.declarativeNetRequest.testMatchOutcome({ ...input, ...extra })).matchedRules.length))
  }, link(456, 30032))
  assert.deepEqual(matches, [1, 0, 0, 0, 0])
  await page.close()
  gate.release()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed", 15_000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(opened, 0)
  assert.deepEqual(requests.map(([url]) => url), [link(456, 30032), link(456, 30032), link(456, 30032, "spare"), link(456, 30280)])
  assert.equal(requests[1][1], requests[2][1])
  assert.match(requests[2][1], /^bytes=4096-/)
  const bytes = await downloaded("Archive/bilibili/video/Example - P2 Second - 360p.mp4")
  const { streams } = await probe(t, bytes)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  assert.equal(streams.find(s => s.codec_name === "h264").nb_frames, "90")
  const native = await settings.evaluate(async () => (await chrome.downloads.search({ state: "complete" }))
    .filter(f => f.filename.endsWith(".mp4")).map(f => [f.byExtensionId === chrome.runtime.id, f.fileSize]))
  assert.deepEqual(native, [[true, bytes.length]])
  const record = (await index(1)).resources[0]
  assert.equal(record.account, "Author")
  assert.equal(record.sourceUrl, done.sourceUrl)
  assert.doesNotMatch(JSON.stringify([record, done]), /temporary|bilivideo|private/)
  await settings.waitForFunction(async () => !(await chrome.declarativeNetRequest.getSessionRules()).length)
})

async function deliver(page, cid, data, xhr = false) {
  const url = "https://api.bilibili.com/x/player/wbi/playurl?bvid=" + bvid + "&cid=" + cid
  await page.route(url, route => route.fulfill({
    json: data, headers: { "Access-Control-Allow-Origin": "https://www.bilibili.com" },
  }), { times: 1 })
  const response = await page.evaluate(async ({ url, xhr }) => {
    const updated = new Promise(resolve => document.addEventListener("still-reel:bili-updated", () => resolve(true), { once: true }))
    const body = xhr ? await new Promise(resolve => {
      const req = new XMLHttpRequest()
      req.open("GET", url)
      req.responseType = "json"
      req.onload = () => resolve(req.response)
      req.send()
    }) : await (await fetch(url)).json()
    await Promise.race([updated, new Promise(resolve => setTimeout(resolve, 1500))])
    return body
  }, { url, xhr })
  assert.deepEqual(response, data)
}

test("Bilibili page navigation ignores P1 replays, reads P2 via XHR, and exports only selected silent WebM", async t => {
  const setup = await fixture(t)
  const { page, settings, index, downloaded } = setup
  const [picture] = await mp4Tracks(t)
  const calls = []
  await interceptMedia(t, setup, request => {
    calls.push(request.url)
    return partial(request, picture)
  }, "https://*.bilivideo.com/*")
  const { action, panel } = await open(setup, playback(123))
  await action.click()
  await panel.getByText("Example - P1 First").waitFor()
  await page.evaluate(() => history.pushState({}, "", "?p=2"))
  await panel.locator("dialog").waitFor({ state: "detached" })
  await action.click()
  await panel.getByText(en.errors.sourceUnavailable).waitFor()
  await deliver(page, 456, playback(456), true)
  await deliver(page, 123, playback(123))
  await panel.getByRole("button", { name: en.retry }).click()
  await panel.getByText("Example - P2 Second").waitFor()
  await choose(panel, "resolution", "240p")
  await choose(panel, "format", "WebM")
  await choose(panel, "bitrate", en.presets.small)
  await panel.getByRole("switch").click()
  await panel.locator("button.primary").click()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed", 15000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.deepEqual(calls, [link(456, 30032)])
  const [record] = (await index(1)).resources
  assert.equal(record.sourceUrl, pageURL + "?p=2")
  const file = await probe(t, await downloaded(record.path))
  assert.deepEqual(file.streams.map(s => [s.codec_name, s.height]), [["vp9", 240]])
  assert.deepEqual(await page.evaluate(() => motion), [])
})

test("Bilibili observes a refreshed address and continues the same job without replaying committed bytes", async t => {
  const gate = holdResponse(t)
  const setup = await fixture(t)
  const { page, settings, downloaded, index } = setup
  const [picture, sound] = await mp4Tracks(t)
  const initialData = playback(123)
  initialData.data.dash.video[0].backupUrl = []
  const calls = []
  await interceptMedia(t, setup, async req => {
    calls.push([req.url, req.headers.Range ?? req.headers.range])
    if (calls.length === 1) return partial(req, picture, 8192)
    if (calls.length === 2) {
      await gate.pending
      return { status: 403, headers: {}, body: Buffer.alloc(0) }
    }
    return partial(req, req.url.includes("30280") ? sound : picture)
  }, "https://*.bilivideo.com/*")
  const { action, panel } = await open(setup, initialData)
  await action.click()
  await panel.locator("button.primary").click()
  const first = await waitForTask(settings, item => item.bytes === 8192)
  await panel.locator("section[data-stage=reading]").waitFor()
  await panel.getByRole("button", { name: en.close, exact: true }).click()
  await action.filter({ hasText: "%" }).waitFor()
  await action.click()
  await panel.locator("section[data-stage=reading]").waitFor()
  assert.equal((await tasks(settings)).length, 1)
  const renewed = playback(123)
  const url = renewed.data.dash.video[0].baseUrl.replace("temporary", "renewed")
  renewed.data.dash.video[0].baseUrl = url
  await deliver(page, 123, renewed)
  gate.release()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed", 15000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(done.key, first.key)
  assert.equal(calls.length, 4)
  assert.equal(calls[2][0], url)
  assert.equal(calls[2][1], calls[1][1])
  assert.match(calls[2][1], /^bytes=8192-/)
  const [record] = (await index(1)).resources
  assert.equal(record.sourceUrl, pageURL)
  assert.equal((await probe(t, await downloaded(record.path))).streams.length, 2)
})

test("a single Bilibili MP4 is available before the player mounts a video", async t => {
  const setup = await fixture(t)
  const { page, settings, index, downloaded } = setup
  const bytes = Buffer.from((await sample(t)).split(",")[1], "base64")
  const url = link(123, 1).replace(".m4s", ".mp4")
  const calls = []
  await interceptMedia(t, setup, req => {
    calls.push(req.url)
    return partial(req, bytes)
  }, "https://*.bilivideo.com/*")
  const { action, panel } = await open(setup, { data: { timelength: 3000,
    durl: [{ url, size: bytes.length, width: 640, height: 360 }] } }, 1, "")
  await action.click()
  await panel.locator("button.primary").click()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed")
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.deepEqual(calls, [url])
  assert.equal(await page.locator("video").count(), 0)
  const [record] = (await index(1)).resources
  const file = await probe(t, await downloaded(record.path))
  assert.deepEqual(file.streams.map(t => t.codec_name).sort(), ["aac", "h264"])
})

test("an active Bilibili job survives part navigation, pause and resume after the source tab closes", async t => {
  const gate = holdResponse(t)
  const setup = await fixture(t)
  const { page, settings, downloaded, index } = setup
  const [picture, sound] = await mp4Tracks(t)
  const calls = []
  await interceptMedia(t, setup, async req => {
    calls.push([req.url, req.headers.Range ?? req.headers.range])
    if (calls.length === 1) return partial(req, picture, 4096)
    await gate.pending
    return partial(req, picture)
  }, "https://*.bilivideo.com/*")
  const { action, panel } = await open(setup, playback(123))
  await page.evaluate(() => { delete window.__playinfo__; delete window.__INITIAL_STATE__ })
  await action.click()
  await panel.locator("button.primary").click()
  const first = await waitForTask(settings, item => item.bytes === 4096)
  await panel.locator("section[data-stage=reading]").waitFor()
  await deliver(page, 456, playback(456))
  await page.evaluate(() => history.pushState({}, "", "?p=2"))
  await panel.locator("dialog").waitFor({ state: "detached" })
  await action.click()
  await panel.getByText("Example - P2 Second").waitFor()
  assert.equal(await action.filter({ hasText: "%" }).count(), 0)
  assert.equal((await tasks(settings)).length, 1)
  await page.close()
  const row = settings.locator(".download-entry")
  await row.getByRole("button", { name: en.downloads.pause, exact: true }).click()
  const paused = await waitForTask(settings, item => item.stage === "paused")
  assert.equal(paused.bytes, 4096)
  assert.equal(paused.key, first.key)
  await settings.waitForFunction(async () => !(await chrome.offscreen.hasDocument()))
  gate.release()
  const resumed = []
  await interceptMedia(t, setup, req => {
    resumed.push([req.url, req.headers.Range ?? req.headers.range])
    return partial(req, req.url.includes("30280") ? sound : picture)
  }, "https://*.bilivideo.com/*")
  await row.getByRole("button", { name: en.downloads.resume, exact: true }).click()
  const done = await waitForTask(settings, item => item.stage === "completed" || item.stage === "failed", 15000)
  assert.equal(done.stage, "completed", JSON.stringify(done))
  assert.equal(done.key, first.key)
  assert.equal(resumed[0][0], link(123, 30032))
  assert.match(resumed[0][1], /^bytes=4096-/)
  assert.equal(resumed[1][0], link(123, 30280))
  const [record] = (await index(1)).resources
  assert.equal(record.sourceUrl, pageURL)
  assert.equal((await probe(t, await downloaded(record.path))).streams.length, 2)
})

test("prefetched metadata and media for a second Bilibili video only become selectable on its own part", async t => {
  const setup = await fixture(t)
  const { page, settings } = setup
  const { action, panel } = await open(setup, playback(123))
  const next = "BV1de411f7gH"
  const viewURL = "https://api.bilibili.com/x/web-interface/wbi/view/detail?bvid=" + next
  const playURL = "https://api.bilibili.com/x/player/wbi/playurl?bvid=" + next + "&cid=789"
  const view = { bvid: next, title: "Another video", pages: [
    { page: 1, part: "New one", cid: 678 }, { page: 2, part: "New two", cid: 789 },
  ] }
  for (const [url, json] of [[viewURL, { code: 0, data: { View: view } }], [playURL, playback(789)]]) {
    await page.route(url, route => route.fulfill({ json, headers: { "Access-Control-Allow-Origin": "https://www.bilibili.com" } }))
    await page.evaluate(async url => {
      const updated = new Promise(resolve => document.addEventListener("still-reel:bili-updated", () => resolve(true), { once: true }))
      await (await fetch(url)).json()
      return Promise.race([updated, new Promise(resolve => setTimeout(resolve, 1500))])
    }, url)
  }
  await action.click()
  await panel.getByText("Example - P1 First").waitFor()
  await page.evaluate(id => history.pushState({}, "", "/video/" + id + "/?p=2"), next)
  await panel.locator("dialog").waitFor({ state: "detached" })
  await action.click()
  await panel.getByText("Another video - P2 New two").waitFor()
  assert.equal(await page.locator("[data-still-reel=action]").count(), 1)
  assert.deepEqual(await page.evaluate(() => motion), [])
  assert.equal((await tasks(settings)).length, 0)
})

test("Bilibili declines a protected response and never offers the wrong part's media or opens a job", async t => {
  const setup = await fixture(t)
  const { page, settings } = setup
  const data = playback(123)
  data.data.is_drm = true
  const { action, panel } = await open(setup, data)
  await action.click()
  await panel.getByText(en.errors.sourceUnavailable).waitFor()
  await deliver(page, 123, playback(456))
  await panel.getByRole("button", { name: en.retry }).click()
  await panel.getByText(en.errors.sourceUnavailable).waitFor()
  assert.equal(await panel.getByRole("button", { name: en.videoDownload, exact: true }).count(), 0)
  assert.equal((await tasks(settings)).length, 0)
  assert.deepEqual(await page.evaluate(() => motion), [])
})
