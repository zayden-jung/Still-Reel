import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const bundle = await build({ stdin: { contents:
  'export * from "./extension/transfer/x-download"; export * from "./extension/xmedia"', resolveDir: process.cwd() },
  write: false, bundle: true, format: "esm", platform: "browser" })
const { downloadX, selectX } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"))

const root = "https://video.twimg.com/ext_tw_video/123/pu/"
const master = root + "pl/top.m3u8"
const plan = { mode: "x", id: "123", files: [], playlists: [master] }
const size = { width: 960, height: 720 }
const job = { size, duration: 4, audio: true, saved: {} }
const box = type => new Blob([new Uint8Array([0, 0, 0, 8]), type])
const playlist = (name, num, map = "init") => [
  "#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:" + num, '#EXT-X-MAP:URI="../vid/' + map + '.mp4"',
  "#EXTINF:2,", "../vid/" + name + "-a.m4s", "#EXTINF:2,", "../vid/" + name + "-b.m4s", "#EXT-X-ENDLIST",
].join("\n")

function fixture(files, task = job, source = plan) {
  const requested = []
  const pieces = []
  const run = () => downloadX(source, task, async part => pieces.push(part), AbortSignal.timeout(2000), async (url, init) => {
    assert.equal(init.redirect, "error")
    assert.equal(init.credentials, "omit")
    const file = url.slice(root.length)
    requested.push(file)
    const data = files[file]
    if (data instanceof Response) return data
    if (data !== undefined) return new Response(data)
    return new Response(null, { status: 404 })
  }, 0)
  return { run, requested, pieces }
}

test("X switches rendition at the committed media time across unrelated sequence numbers", async () => {
  const { run, requested, pieces } = fixture({
    "pl/top.m3u8": "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=50,RESOLUTION=960x720\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=90,RESOLUTION=1440x1080\nhigh.m3u8",
    "pl/low.m3u8": playlist("low", 109), "pl/high.m3u8": playlist("high", 8, "other"),
    "vid/init.mp4": box("ftyp"), "vid/other.mp4": box("ftyp"),
    "vid/low-a.m4s": box("moof"), "vid/low-b.m4s": new Response(null, { status: 403 }), "vid/high-b.m4s": box("moof"),
  })
  await run()
  assert.equal(requested.includes("vid/high-a.m4s"), false)
  assert.deepEqual(pieces.map(p => [p.range, p.x.section.run, p.x.section.done]), [[[0, 2], 0, false], [[2, 4], 2, true]])
})

test("X restores separate audio and video frontiers and loads changed initialization", async () => {
  const { run, requested, pieces } = fixture({
    "pl/top.m3u8": '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nimage.m3u8',
    "pl/sound.m3u8": playlist("audio", 58), "pl/image.m3u8": playlist("video", 91),
    "vid/init.mp4": box("ftyp"), "vid/video-b.m4s": box("moof"), "vid/audio-a.m4s": box("moof"), "vid/audio-b.m4s": box("moof"),
  }, { ...job, cursor: { video: { separate: true, end: 2, run: 0, done: false } } })
  await run()
  assert.ok(!requested.includes("vid/video-a.m4s"))
  assert.deepEqual(pieces.map(p => [p.kind, p.start]), [["audio", 0], ["video", 2], ["audio", 2]])
})

test("X uses only same-media quality candidates and will not mix progressive files", async () => {
  const larger = root + "vid/avc1/1440x1080/larger.mp4"
  const small = root + "vid/avc1/480x360/small.mp4"
  const chosen = selectX({ id: "123", files: [small, larger, larger.replace("123", "456")], playlists: [master] }, size)
  assert.deepEqual(chosen.files, [larger])
  const { run, requested } = fixture({}, { ...job, cursor: { file: { path: "/old.mp4" } } }, chosen)
  await assert.rejects(run, { key: "changedFile" })
  assert.deepEqual(requested, [])
})

test("X rejects gaps, protected and unfinished lists or foreign destinations before requesting media", async () => {
  for (const [data, key] of [
    [playlist("a", 0).replace("../vid/a-b.m4s", "https://outside.test/b.m4s"), "sourceRejected"],
    [playlist("a", 0).replace("../vid/a-a.m4s", root.replace("123", "456") + "vid/a.m4s"), "sourceRejected"],
    [playlist("a", 0).replace("#EXT-X-ENDLIST", ""), "missingSegment"],
    [playlist("a", 0).replace("#EXTINF:2,", "#EXT-X-GAP\n#EXTINF:2,"), "missingSegment"],
    [playlist("a", 0).replace("#EXTINF:2,", "#EXT-X-KEY:METHOD=AES-128\n#EXTINF:2,"), "protected"],
  ]) {
    const { run, requested } = fixture({ "pl/top.m3u8": data })
    await assert.rejects(run, { key })
    assert.deepEqual(requested, ["pl/top.m3u8"])
  }
})

test("X renews an MP4 URL at the stored byte offset without crossing into another file", async () => {
  const url = root + "vid/960x720/a.mp4"
  const cursor = { file: { ...size, path: new URL(url).pathname } }
  const saved = { video: { offset: 7, total: 10, etag: "original" } }
  const urls = [url + "?old", url.replace("a.mp4", "b.mp4"), url + "?new"]
  const requested = []
  const writes = []
  await downloadX({ ...plan, files: urls }, { ...job, cursor, saved }, async piece => writes.push(piece),
    AbortSignal.timeout(2000), async (url, init) => {
      requested.push(url)
      assert.equal(init.headers.get("Range"), "bytes=7-9")
      assert.equal(init.headers.get("If-Range"), "original")
      if (url.endsWith("?old")) return new Response(null, { status: 403 })
      return new Response(new Uint8Array(3), { status: 206, headers: {
        "content-type": "video/mp4", etag: "original", "content-range": "bytes 7-9/10",
      } })
    }, 0)
  assert.deepEqual(requested, [urls[0], urls[2]])
  assert.deepEqual(writes.map(w => [w.start, w.state.offset, w.state.done]), [[7, 10, true]])
})

test("X looks up only the selected media and resumes a rejected MP4 without the source tab", async () => {
  const url = root + "vid/avc1/960x720/asset.mp4"
  const cursor = { file: { ...size, path: new URL(url).pathname } }
  const saved = { video: { offset: 9, total: 20, etag: "original" } }
  const requests = []
  const writes = []
  const renewed = url.replace("video.", "video-s.") + "?new"
  const post = { id_str: "567", mediaDetails: ["786", "123"].map(id => ({
    type: "video", id_str: id, video_info: { variants: [
      { url: renewed.replace("123/", id + "/"), content_type: "video/mp4" },
    ] },
  })) }
  await downloadX({ ...plan, files: [url], playlists: [] }, { ...job, post: "567", cursor, saved },
    async piece => writes.push(piece), AbortSignal.timeout(2000), async (address, init) => {
      requests.push(address)
      if (address === url) return new Response(null, { status: 403 })
      if (address.startsWith("https://cdn.syndication.twimg.com/")) return Response.json(post)
      assert.equal(address, renewed)
      assert.equal(init.headers.get("Range"), "bytes=9-19")
      assert.equal(init.headers.get("If-Range"), "original")
      return new Response(new Uint8Array(11), { status: 206, headers: {
        "content-type": "video/mp4", etag: "original", "content-range": "bytes 9-19/20",
      } })
    }, 0)
  assert.equal(requests.length, 3)
  assert.deepEqual(writes.map(w => [w.start, w.state.offset, w.state.done]), [[9, 20, true]])
})

for (const lookup of [false, true]) test("X renews an expired " + (lookup ? "public" : "page") +
  " playlist at the confirmed timestamp", async () => {
  const requests = []
  const pieces = []
  const fresh = root + "pl/new.m3u8"
  const initial = lookup ? { ...plan, lookup: true, playlists: [] } : plan
  await downloadX(initial, { ...job, post: "567" }, async piece => pieces.push(piece), AbortSignal.timeout(2000),
    async url => {
      requests.push(url)
      if (url === master) return new Response(playlist("old", 200))
      if (url.endsWith("old-b.m4s")) return new Response(null, { status: 404 })
      if (url.startsWith("https://cdn.syndication.twimg.com/")) return Response.json({
        id_str: "567", video: { variants: [{ type: "application/x-mpegURL", src: pieces.length ? fresh : master }] },
      })
      if (url === fresh) return new Response(playlist("fresh", 34))
      return new Response(box(url.endsWith("init.mp4") ? "ftyp" : "moof"))
    }, 0)
  assert.deepEqual(pieces.map(p => p.range), [[0, 2], [2, 4]])
  assert.equal(requests.filter(url => url.startsWith("https://cdn.syndication.twimg.com/")).length, lookup ? 2 : 1)
  assert.equal(requests.some(url => url.endsWith("fresh-a.m4s")), false)
  assert.equal(requests.at(-1), root + "vid/fresh-b.m4s")
})

test("a rejected public X URL with no progress does not trigger another lookup", async () => {
  const seen = []
  await assert.rejects(downloadX({ ...plan, lookup: true, playlists: [] }, { ...job, post: "567" },
    () => assert.fail(), AbortSignal.timeout(2000), async url => {
      seen.push(url)
      if (url === master) return new Response(null, { status: 403 })
      return Response.json({ id_str: "567", video: { variants: [{ type: "application/x-mpegURL", src: master }] } })
    }, 0), { key: "accessDenied", status: 403 })
  assert.equal(seen.length, 2)
})

test("X stops before writing if a public post has no matching clip, quality or duration", async () => {
  const unresolved = { ...plan, lookup: true, playlists: [] }
  const url = root + "vid/960x720/main.mp4"
  for (const [src, durationMs, key] of [
    [url.replace("/123/", "/789/"), 4000, "xLookupEmpty"],
    [url.replace("960x720", "320x240"), 4000, "xResolutionMissing"],
    [url, 54000, "changedFile"],
  ]) {
    let calls = 0
    await assert.rejects(downloadX(unresolved, { ...job, post: "567" }, () => assert.fail(),
      AbortSignal.timeout(2000), async () => {
        calls++
        return Response.json({ id_str: "567", video: { variants: [{ type: "video/mp4", src }], durationMs } })
      }, 0), { key })
    assert.equal(calls, 1)
  }
  for (const bad of [{ ...plan, lookup: true }, { ...plan, playlists: [] }, { ...unresolved, id: "oops" }]) {
    await assert.rejects(downloadX(bad, job, () => assert.fail(), AbortSignal.timeout(1000), () => assert.fail()),
      { key: "sourceUnavailable" })
  }
})

test("X keeps a second initialization when a replacement GOP overlaps the original run", async () => {
  const { run, pieces } = fixture({
    "pl/top.m3u8": '#EXTM3U\n#EXT-X-MAP:URI="../vid/init.mp4"\n#EXTINF:4,\n../vid/b.m4s\n#EXT-X-ENDLIST',
    "vid/init.mp4": box("ftyp"), "vid/b.m4s": box("moof"),
  }, { ...job, cursor: { video: { end: 2, run: 0, group: 1, done: false, separate: false } } })
  await run()
  assert.deepEqual(pieces.map(piece => [piece.x.section.run, piece.x.section.group]), [[0, 2]])
})
