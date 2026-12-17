import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const bundle = await build({ entryPoints: ["extension/bilibili/index.ts"], bundle: true, write: false, format: "esm" })
const { videoPage, pageDetails, catalog, select, estimate, fingerprint, splitItem, validPlan, mediaPath, samePage, viewMetadata } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"))

const root = "https://www.bilibili.com/video/BV1ab411c7dE/"
const page = videoPage(root + "?p=2&from=discard")
const initial = { videoData: { bvid: page.video, aid: 1234, title: "Example", owner: { name: "Author" },
  pubdate: 1609459200, cid: 7, pages: [{ page: 1, cid: 7 }, { page: 2, cid: 12345, part: "Second" }] } }
const details = pageDetails(page, initial)
const size = { width: 1280, height: 720 }
const url = track => "https://example.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/45/23/12345/12345_nb3-1-" +
  track + ".m4s?deadline=9999999999&token=private"
const backup = track => url(track).replace("example.mcdn.bilivideo.cn:8082/v1/resource", "mirror.bilivideo.com")
const video = { ...size, baseUrl: url(30064), backup_url: [backup(30064), backup(30080)], bandwidth: 800000,
  codecs: "avc1.64001F", mime_type: "video/mp4" }
const audio = { base_url: url(30280), backupUrl: [backup(30280)], codecs: "mp4a.40.2", bandwidth: 128000 }
const dash = { video: [video], audio: [audio], duration: 10 }
const info = { data: { timelength: 9500, dash } }

test("Bilibili binds BV and av URLs to the selected page, ignoring tracking and stale initial CID", () => {
  assert.deepEqual(page, { video: "BV1ab411c7dE", part: 2 })
  assert.equal(details.id, "bili:BV1ab411c7dE:2:12345")
  assert.equal(details.title, "Example - P2 Second")
  assert.equal(details.account, "Author")
  assert.equal(details.publishedAt, "2021-01-01T00:00:00.000Z")
  assert.ok(samePage(page, splitItem(details.id)))
  assert.equal(pageDetails(videoPage("https://www.bilibili.com/video/av1234"), initial).id, "bili:av1234:1:7")
  assert.equal(pageDetails({ ...page, part: 3 }, initial), undefined)
  assert.equal(pageDetails({ video: "av4321", part: 1 }, initial), undefined)
  for (const raw of [root + "?p=0", root + "?p=-2", root + "?p=1&p=2", root.replace(".com", ".com.invalid"),
    root.replace("video", "bangumi/play"), root + "other", root.replace("https", "http")]) assert.equal(videoPage(raw), undefined)
})

test("DASH uses precise duration, a matching AVC track, the best AAC track and only backups for that file", () => {
  const hd = { ...video, width: 1920, height: 1080, baseUrl: url(30080) }
  const data = catalog(details, { data: { timelength: 9500, dash: { video: [hd,
    { ...video, codecs: "av01.0.04M.08", baseUrl: url(100064) }, video],
    audio: [{ ...audio, base_url: url(30216), bandwidth: 60000 }, audio] } } })
  assert.equal(data.duration, 9.5)
  assert.equal(data.video[0].height, 1080)
  const plan = select(data, size, true)
  assert.deepEqual(plan.video.urls, [url(30064), backup(30064)])
  assert.deepEqual(plan.audio.urls, [url(30280), backup(30280)])
  assert.equal(estimate(plan), 1102000)
  assert.equal(select(data, size, false).audio, undefined)
  assert.equal(select(data, { width: 3840, height: 2160 }, false), undefined)
  assert.equal(select(data, { width: 960, height: 540 }, true).video.height, 720)
})

test("retained view metadata can resolve another part without keeping viewer information", () => {
  const data = viewMetadata({ View: { ...initial.videoData, user: "unrelated", owner: { name: "Author", mid: 555 } },
    user: { session: "private" } })
  assert.deepEqual(pageDetails(page, data), details)
  assert.equal(pageDetails({ ...page, part: 1 }, data).id, "bili:BV1ab411c7dE:1:7")
  assert.doesNotMatch(JSON.stringify(data), /555|unrelated|private/)
})

test("Bilibili progress follows a file across URL rotation, never across tracks, pages or codecs", () => {
  const plan = select(catalog(details, info), size, true)
  const key = fingerprint(plan, details.id, true)
  assert.ok(key && !/private|token|https/.test(key))
  const changed = structuredClone(plan)
  changed.video.urls = [backup(30064).replace("private", "signed-again")]
  assert.equal(fingerprint(changed, details.id, true), key)
  changed.video.urls = [backup(30065)]
  assert.notEqual(fingerprint(changed, details.id, true), key)
  changed.video.urls = plan.video.urls
  changed.video.codec = "av01.0.04M.08"
  assert.notEqual(fingerprint(changed, details.id, true), key)
  assert.equal(fingerprint(plan, details.id.replace(":2:", ":1:"), true), undefined)
  assert.equal(fingerprint(plan, details.id, false), undefined)
})

test("cross-P responses, DRM, previews, errors and unusable audio cannot become a successful download", () => {
  const first = pageDetails(videoPage(root), initial)
  assert.equal(catalog(first, info), undefined)
  assert.equal(catalog(details, info, "7"), undefined)
  for (const bad of [{ code: -403, ...info }, { dash, cid: 7 }, { dash, is_preview: true },
    { dash, drm_tech_type: 2 }, { dash: { ...dash, audio: [{ ...audio, is_drm: true }] } },
    { dash: { ...dash, video: [{ ...video, contentProtection: ["protected"] }] } }]) {
    assert.equal(catalog(details, bad), undefined)
  }
  const silent = catalog(details, { dash: { video: [video], duration: 3 } })
  assert.equal(select(silent, size, true), undefined)
  assert.ok(select(silent, size, false))
})

test("Bilibili rejects foreign hosts, ports, mixed media or untrusted backup entries at the worker boundary", () => {
  const plan = select(catalog(details, info), size, true)
  const file = backup(30064)
  assert.ok(mediaPath(url(30064).replace(":8082/v1/resource", ":4483"), "12345"))
  assert.ok(mediaPath(file.replace("mirror.bilivideo.com", "upos-hz-mirrorakam.akamaized.net"), "12345"))
  for (const raw of [file.replace(".com", ".com.example"), file.replace(".com", ".com:9090"),
    file.replace("mirror", "user@mirror"), file.replace("https", "http"), file.replace("upgcxcode", "api"),
    file.replace("/12345/", "/7/"), file.replace("12345_", "7_"), file.replace("/45/", "/../45/"),
    file + "#x", "blob:local", null, backup(30080)]) {
    const invalid = structuredClone(plan)
    invalid.video.urls.push(raw)
    assert.equal(validPlan(invalid, details.id, true), false)
  }
})

test("legacy durl accepts a single complete MP4, never the first file of a longer playlist", () => {
  const part = { url: backup(30064).replace(".m4s", ".mp4"), size: 123456, ...size }
  const plan = select(catalog(details, { durl: [part], timelength: 10000 }), size, true)
  assert.ok(plan.video.combined && !plan.audio)
  assert.equal(estimate(plan), 123456)
  assert.equal(catalog(details, { durl: [part, part], timelength: 10000 }), undefined)
})
