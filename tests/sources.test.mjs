import assert from "node:assert/strict"
import { test } from "node:test"
import { catalog, dimensions, identity, mediaURL, selectSource, validPlan } from "../extension/transfer/sources.ts"

const base = "https://example.googlevideo.com/videoplayback?"
const address = id => base + "id=one&itag=" + id
const video = { itag: 248, width: 1920, height: 1080, contentLength: "210123", lastModified: "709",
  mimeType: 'video/webm; codecs="vp9"', url: address(248) }
const audio = { itag: 251, contentLength: "88010", lastModified: "710", audioQuality: "medium",
  mimeType: 'audio/webm; codecs="opus"', url: address(251) }
const single = { ...video, itag: 18, mimeType: 'video/mp4; codecs="avc1, mp4a.40.2"', url: address(18),
  width: 640, height: 360 }
const response = {
  videoDetails: { videoId: "watch", lengthSeconds: "1273" },
  streamingData: { formats: [single], adaptiveFormats: [video, audio] },
}
const choice = { format: "webm", audio: true }
const plan = (list, options = choice, size = video) => selectSource(list, options, size)

test("select an exact muxed file for Chrome or collect two full tracks without playing", () => {
  const sources = catalog("watch", response)
  assert.deepEqual(dimensions(sources), [{ width: 1920, height: 1080 }, { width: 640, height: 360 }])
  assert.equal(plan(sources).mode, "ranges")
  assert.equal(plan(sources).audio.itag, 251)
  assert.equal(plan(sources, { ...choice, audio: false }).audio, undefined)
  const mp4 = { format: "mp4", audio: true }
  assert.equal(plan(sources, mp4, single).mode, "file")
  assert.equal(plan(sources, { ...mp4, preset: "small" }, single).mode, "ranges")
  assert.equal(plan(sources, { ...mp4, audio: false }, single).mode, "ranges")
  assert.equal(plan(sources, choice, { width: 3840, height: 2160 }), undefined)
})

test("usable final URL takes priority only for the matching media identity and full range", () => {
  const timing = address(248) + "&lmt=709&clen=210123&range=0-64&marker=yes"
  const matched = plan(catalog("watch", response, [timing, timing.replace("one", "two")]))
  assert.equal(new URL(matched.video.url).searchParams.get("marker"), "yes")
  assert.equal(new URL(matched.video.url).searchParams.has("range"), false)
  assert.equal(plan(catalog("watch", response, [timing.replace("709", "0708")])).video.url, video.url)
  assert.equal(plan(catalog("watch", response, [timing + "&ump=1"])).video.url, video.url)
  assert.equal(identity(matched), identity(plan(catalog("watch", response))))
  assert.doesNotMatch(identity(matched), /googlevideo|marker/)
})

test("a page can supply SABR metadata when separate files have no full URLs", () => {
  const session = {
    ...response,
    streamingData: { serverAbrStreamingUrl: base + "id=two&sabr=1&cver=1.2.3",
      adaptiveFormats: [video, audio].map(f => ({ ...f, url: undefined })) },
    playerConfig: { mediaCommonConfig: { mediaUstreamerRequestConfig: { videoPlaybackUstreamerConfig: "AQID" } } },
  }
  const liveURL = session.streamingData.serverAbrStreamingUrl + "&rn=1"
  const selected = plan(catalog("watch", session, [liveURL]))
  assert.equal(selected.mode, "sabr")
  assert.equal(selected.session.url, liveURL)
  assert.ok(validPlan(selected, choice))
  assert.equal(plan(catalog("watch", { ...session, playerConfig: undefined })), undefined)
})

test("parse plain encoded links and reject an unresolved cipher or forbidden destination", () => {
  const link = new URLSearchParams({ url: address(18), sig: "plain", sp: "sig" })
  const encoded = raw => catalog("watch", { ...response, streamingData: { formats: [
    { ...single, url: undefined, signatureCipher: String(raw) },
  ] } })
  assert.equal(new URL(encoded(link).formats[0].url).searchParams.get("sig"), "plain")
  link.set("s", "unresolved")
  assert.equal(encoded(link).formats[0].url, undefined)
  for (const url of ["https://googlevideo.com.example.org/videoplayback", "https://invalidgooglevideo.com/videoplayback",
    "https://user@x.googlevideo.com/videoplayback", "http://x.googlevideo.com/videoplayback",
    "https://r.googlevideo.com:3128/videoplayback", "https://x.googlevideo.com/other", "file:///Users/"]) {
    assert.equal(mediaURL(url), undefined)
    assert.ok(!validPlan({ mode: "ranges", video: { ...video, mime: video.mimeType, url, bytes: 10, modified: "709" } },
      { ...choice, audio: false }))
  }
})

test("do not mix another watch page, protected streams, live feeds or unavailable content", () => {
  assert.equal(catalog("prior", response), undefined)
  assert.equal(catalog("watch", { ...response, playabilityStatus: { status: "LOGIN_REQUIRED" } }), undefined)
  assert.equal(catalog("watch", { ...response, videoDetails: { ...response.videoDetails, isLive: true } }), undefined)
  assert.equal(catalog("watch", { ...response, streamingData: { ...response.streamingData, licenseInfos: [{}] } }), undefined)
})
