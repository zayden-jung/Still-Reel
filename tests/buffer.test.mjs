import assert from "node:assert/strict"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { build } from "esbuild"

// Drive update events manually. In Chrome a player may append more data before
// the previous asynchronous update has reached the listener.
class BufferEvents extends EventTarget {
  timestampOffset = 0
  buffered = { length: 1, start: () => 0, end: () => 3 }
  appendBuffer(data) {
    if (!data) throw new Error("rejected by player")
  }
  remove() {}
}
class Media extends EventTarget {
  sourceBuffers = new EventTarget()
  addSourceBuffer() { return new BufferEvents() }
}
class Video extends EventTarget {}

const code = await Promise.all(["main", "index"].map(async name => {
  const result = await build({
    entryPoints: ["extension/buffer/" + name + ".ts"], format: "iife",
    bundle: true, write: false, globalName: name,
  })
  return result.outputFiles[0].text
}))

function fixture(BlobClass = Blob) {
  const video = new Video()
  let next = 0
  const url = { revokeObjectURL() {}, createObjectURL: () => "blob:local-" + next++ }
  const api = runInNewContext(code.join("\n") + "\nindex", {
    MediaSource: Media, URL: url, document: video, HTMLVideoElement: Video, CustomEvent, Blob: BlobClass,
  })
  const source = new Media()
  video.currentSrc = url.createObjectURL(source)
  const buffer = source.addSourceBuffer("video/mp4")
  return { api, video, buffer, source, url }
}

test("queued appends keep byte order, view boundaries and original values through removal", async () => {
  const { api, video, buffer, source } = fixture()
  const bytes = Uint8Array.of(0, 1, 2, 3, 4)
  assert.throws(() => buffer.appendBuffer(null), /rejected by player/)
  buffer.appendBuffer(bytes.subarray(1, 3))
  buffer.remove(0, 1)
  buffer.appendBuffer(new DataView(bytes.buffer, 3, 2))
  bytes.fill(9)
  assert.equal(api.readBuffer(video), undefined)
  buffer.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video).tracks[0].bytes, 2)
  buffer.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video).tracks[0].bytes, 2)
  buffer.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video).tracks[0].data, undefined)
  const snapshot = api.readBuffer(video, true)
  assert.deepEqual([...new Uint8Array(await snapshot.tracks[0].data.arrayBuffer())], [1, 2, 3, 4])
  source.dispatchEvent(new Event("sourceclose"))
  assert.equal(api.readBuffer(video), undefined)
})

test("local Blob files are available until revoked and never resolved over HTTP", async () => {
  const { api, video, url } = fixture()
  video.duration = 4
  const file = new Blob(["abc"], { type: "video/mp4" })
  video.currentSrc = url.createObjectURL(file)
  assert.equal(api.coverage(api.readBuffer(video), video.duration, true).complete, true)
  assert.equal(await api.readBuffer(video, true).tracks[0].data.text(), "abc")
  url.revokeObjectURL(video.currentSrc)
  assert.equal(api.readBuffer(video), undefined)
  video.currentSrc = "https://fixture.test/file.mp4"
  assert.equal(api.readBuffer(video, true), undefined)
})

test("incomplete audio only limits exports with sound and holes never count as buffered", () => {
  const { api, video, buffer, source } = fixture()
  const audio = source.addSourceBuffer("audio/webm")
  audio.buffered = { length: 2, start: i => i ? 2 : 0, end: i => i ? 3 : 1 }
  for (const track of [audio, buffer]) {
    track.appendBuffer(Uint8Array.of(1))
    track.dispatchEvent(new Event("update"))
  }
  const snapshot = api.readBuffer(video)
  assert.equal(api.coverage(snapshot, 3, false).complete, true)
  assert.equal(api.coverage(snapshot, 3, true).end, 1)
  assert.equal(api.coverage(snapshot, 3, true).complete, false)
  video.dispatchEvent(new Event("encrypted"))
  assert.equal(api.readBuffer(video, true), undefined)
})

test("invalidated buffers never serve a partial file", () => {
  for (const type of ["error", "abort"]) {
    const { api, video, buffer } = fixture()
    buffer.appendBuffer(Uint8Array.of(1))
    buffer.dispatchEvent(new Event("update"))
    buffer.appendBuffer(Uint8Array.of(2))
    buffer.dispatchEvent(new Event(type))
    assert.equal(api.readBuffer(video, true), undefined)
  }
})

test("a complete snapshot survives the player's normal re-fetch after seeking back", async () => {
  const { api, video, buffer } = fixture()
  video.duration = 3
  buffer.appendBuffer(Uint8Array.of(4, 5))
  buffer.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video, true).tracks[0].bytes, 2)
  buffer.appendBuffer(Uint8Array.of(4, 5))
  buffer.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video, true).tracks[0].bytes, 2)
})

test("a receipt releases only committed bytes and leaves later appends intact", async () => {
  const { api, video, buffer } = fixture()
  for (const n of [1, 2]) {
    buffer.appendBuffer(Uint8Array.of(n))
    buffer.dispatchEvent(new Event("update"))
  }
  const first = api.collectBatch(video, {})
  assert.equal(first.tracks[0].through, 2)
  buffer.appendBuffer(Uint8Array.of(3))
  buffer.dispatchEvent(new Event("update"))
  const more = api.collectBatch(video, { video: 2 })
  assert.equal(more.tracks[0].through, 3)
  assert.deepEqual([...new Uint8Array(await more.tracks[0].data.arrayBuffer())], [3])
  assert.equal(api.collectBatch(video, { video: 2 }).tracks[0].bytes, 1)
  assert.equal(api.collectBatch(video, { video: 3 }).tracks[0].bytes, 0)
  assert.equal(api.collectBatch(video, { video: 9 }), undefined)
})

test("a passive cache keeps its prefix and active collection can exceed the same window", () => {
  class SizedBlob extends Blob {
    constructor(parts, options) {
      super(parts, options)
      // A nested Blob already has the simulated size of its component parts.
      this.simulated = parts.reduce((n, part) => n + (part instanceof Blob ? part.size : part.byteLength * 64_000_000), 0)
    }
    get size() { return this.simulated }
  }
  for (const reading of [false, true]) {
    const { api, video, buffer } = fixture(SizedBlob)
    let receipt = {}
    for (let i = 1; i <= 6; i++) {
      buffer.buffered.end = () => i
      buffer.appendBuffer(Uint8Array.of(i))
      buffer.dispatchEvent(new Event("update"))
      if (reading) {
        const batch = api.collectBatch(video, receipt)
        assert.equal(batch.limited, false)
        assert.equal(batch.tracks[0].through, i * 64_000_000)
        receipt = { video: i * 64_000_000 }
      }
    }
    if (!reading) {
      const prefix = api.readBuffer(video, true)
      assert.equal(prefix.limited, true)
      assert.equal(prefix.tracks[0].bytes, 128_000_000)
      assert.equal(api.coverage(prefix, 6, false).end, 2)
    }
  }
})

test("oversized segments and old feed players are discarded without affecting playback", () => {
  const { video, buffer, api, url } = fixture()
  buffer.appendBuffer(Uint8Array.of(1))
  buffer.dispatchEvent(new Event("update"))
  for (let i = 0; i < 31; i++) url.createObjectURL(new Media())
  assert.equal(api.readBuffer(video).tracks[0].bytes, 1)
  const another = new Media()
  const next = url.createObjectURL(another)
  assert.equal(api.readBuffer(video), undefined)
  video.currentSrc = next
  const fresh = another.addSourceBuffer("video/mp4")
  fresh.appendBuffer(Uint8Array.of(2))
  fresh.dispatchEvent(new Event("update"))
  assert.equal(api.readBuffer(video).tracks[0].bytes, 1)
  // The fixture's append accepts a length-only input so no large allocation is needed.
  fresh.appendBuffer({ byteLength: 128_000_001 })
  assert.equal(api.readBuffer(video), undefined)
})

test("a complete time range does not seal a track before its queued bytes arrive", async () => {
  const { api, video, buffer, source } = fixture()
  video.duration = 3
  const audio = source.addSourceBuffer("audio/webm")
  buffer.appendBuffer(Uint8Array.of(1))
  buffer.dispatchEvent(new Event("update"))
  audio.appendBuffer(Uint8Array.of(2))
  audio.appendBuffer(Uint8Array.of(3))
  // buffered already exposes the final time range at the first update.
  audio.dispatchEvent(new Event("update"))
  const early = api.readBuffer(video, true)
  assert.equal(api.coverage(early, 3, false).complete, true)
  assert.equal(api.coverage(early, 3, true).complete, false)
  audio.dispatchEvent(new Event("update"))
  const complete = api.readBuffer(video, true)
  assert.equal(api.coverage(complete, 3, true).complete, true)
  assert.deepEqual([...new Uint8Array(await complete.tracks[1].data.arrayBuffer())], [2, 3])
})
