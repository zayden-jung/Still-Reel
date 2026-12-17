import assert from "node:assert/strict"
import { test } from "node:test"
import { pinId, pinMedia, readPin, readPinScript, selectPin } from "../extension/pinterest/index.ts"

const id = "457467274675062082"
const file = "https://v1.pinimg.com/videos/mc/720p/a/b/c/video.mp4"
const video = { url: file, width: 1280, height: 720, duration: 3600 }

test("Pinterest binds the exact Pin id across classic pages and Relay metadata", () => {
  assert.equal(pinId("https://www.pinterest.com/pin/video--" + id + "/?pin=1"), id)
  assert.equal(pinId("https://www.pinterest.com.example/pin/" + id + "/"), undefined)
  assert.equal(readPin({ id: Number(id), videos: { video_list: { MP4: video } } }, id), undefined)
  const payload = { detail: { entityId: id, title: 'Text with { braces } and "quotes"',
    videos: { videoList: { HLS: { ...video, url: file.replace(".mp4", ".m3u8") }, MP4: video } } } }
  const pin = readPinScript('window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("Query", ' + JSON.stringify(payload) + ');', id)
  assert.equal(pin.title, payload.detail.title)
  const selected = selectPin(pin.renditions, { width: 1280, height: 720 })
  assert.equal(selected.video.url, file)
  assert.equal(selected.alternatives[0].kind, "hls")
  assert.equal(readPinScript(JSON.stringify(payload), "123"), undefined)
})

test("Pinterest accepts only explicit CDN paths for the requested media format", () => {
  assert.ok(pinMedia(file + "?signed=true", "mp4"))
  assert.ok(pinMedia(file.replace(".mp4", ".cmfv"), "segment"))
  assert.ok(pinMedia(file.replace(".mp4", ".cmfa"), "segment"))
  assert.equal(pinMedia(file, "hls"), false)
  for (const unsafe of [
    file.replace("v1.pinimg.com", "v1.pinimg.com.other.test"),
    file.replace("https:", "http:"),
    file.replace("/b/", "/%2e%2e/"),
    file.replace("/b/", "/../"),
    file + "#movie",
  ]) assert.equal(readPin({ id, videos: { video_list: { MP4: { ...video, url: unsafe } } } }, id), undefined)
})
