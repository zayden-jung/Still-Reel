import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const compiled = await build({ stdin: {
  contents: 'export * from "./extension/transfer/x-catalog"; export * from "./extension/xmedia"',
  resolveDir: process.cwd(),
}, write: false, bundle: true, format: "esm" })
const { coverSources, lookupVideos, publicVideos, videoAddress } = await import("data:text/javascript;base64," +
  Buffer.from(compiled.outputFiles[0].text).toString("base64"))

const post = "1234567890123456789"
const cover = "https://pbs.twimg.com/amplify_video_thumb/819/img/poster.jpg"
const base = "https://video-s.twimg.com/amplify_video/819/"
const file = base + "vid/avc1/960x720/movie.mp4?tag=29"
const hls = base.replace("video-s.", "video.") + "pl/main.m3u8"
const detail = { type: "video", media_url_https: cover, video_info: { variants: [
  { content_type: "video/mp4", url: file }, { content_type: "application/x-mpegURL", url: hls },
] } }
const player = { durationMs: 27200, poster: cover, variants: [{ type: "video/mp4", src: file }] }
const payload = { __typename: "Tweet", id_str: post, mediaDetails: [detail], video: player }

test("unloaded X covers reuse HLS manifests for size and duration without touching media or public metadata", async () => {
  const media = { id: "819", files: [], playlists: [hls] }
  const seen = []
  const send = async (url, init) => {
    seen.push(url)
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.referrerPolicy, "no-referrer")
    return new Response(url === hls
      ? "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200,RESOLUTION=960x720\nchild.m3u8"
      : "#EXTM3U\n#EXTINF:2.5,\n../vid/0.m4s\n#EXTINF:1,\n../vid/1.m4s\n#EXT-X-ENDLIST")
  }
  const result = await coverSources(post, "819", media, AbortSignal.timeout(2000), send)
  assert.deepEqual(result, { media, duration: 3.5, sizes: [{ width: 960, height: 720 }] })
  assert.deepEqual(seen, [hls, hls.replace("main", "child")])
  seen.length = 0
  await coverSources(post, "819", { ...media, duration: 3.5 }, AbortSignal.timeout(2000), send)
  assert.deepEqual(seen, [hls])
  const direct = { ...media, duration: 3.5, files: [file] }
  assert.equal((await coverSources(post, "819", direct, AbortSignal.timeout(2000), () => assert.fail())).duration, 3.5)
})

test("unloaded X covers reject untrusted, protected or unfinished playlists before queuing", async () => {
  const media = { id: "819", files: [], playlists: [hls] }
  await assert.rejects(coverSources(post, "820", media, AbortSignal.timeout(2000), () => assert.fail()),
    { key: "sourceRejected" })
  for (const [text, key] of [
    ['#EXTM3U\n#EXT-X-KEY:METHOD=AES-128\n', "protected"],
    ["#EXTM3U\n#EXTINF:2,\n../vid/seg.m4s", "missingSegment"],
    ["#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200\nhttps://invalid.test/file.m3u8", "sourceRejected"],
    ["x".repeat(4_000_001), "notMedia"],
  ]) {
    let calls = 0
    await assert.rejects(coverSources(post, "819", media, AbortSignal.timeout(2000), async url => {
      assert.equal(url, hls)
      calls++
      return new Response(text)
    }), { key })
    assert.equal(calls, 1)
  }
})

test("public X metadata keeps only this post's MP4s, playlists and matching duration", async () => {
  const seen = []
  const result = await lookupVideos(post, new AbortController().signal, async (address, init) => {
    const target = new URL(address)
    assert.equal(target.origin + target.pathname, "https://cdn.syndication.twimg.com/tweet-result")
    assert.equal(target.searchParams.get("id"), post)
    assert.match(target.searchParams.get("token"), /^[a-z1-9]+$/)
    assert.equal(init.redirect, "error")
    assert.equal(init.credentials, "omit")
    assert.equal(init.referrerPolicy, "no-referrer")
    assert.equal(init.headers, undefined)
    seen.push(address)
    return Response.json({ ...payload, text: "do not keep", user: { name: "do not keep" } })
  })
  assert.equal(seen.length, 1)
  assert.deepEqual(result, [{ id: "819", duration: 27.2, files: [file], playlists: [hls] }])
  assert.deepEqual(publicVideos({ id_str: post, video: player }, post), [
    { id: "819", duration: 27.2, files: [file], playlists: [] },
  ])
})

test("X lookup ignores other posts, unavailable media, foreign hosts and conflicting IDs", () => {
  for (const data of [
    { ...payload, __typename: "TweetTombstone" }, { ...payload, id_str: "1" },
    { id_str: post, quoted_tweet: payload }, { id_str: post, parent: payload },
    { id_str: post, video: { ...player, mediaAvailability: { status: "unavailable" } } },
    { id_str: post, mediaDetails: [{ ...detail, id_str: "899" }] },
    { id_str: post, mediaDetails: [{ ...detail, media_url_https: cover.replace("819", "899") }] },
  ]) assert.deepEqual(publicVideos(data, post), [])
  for (const url of [file.replace("video-s.", "video-x."), file.replace(".com/", ".com.test/"),
    file.replace(".com/", ".com@outside.test/"), file.replace("819/", "819/%2e%2e/"),
    file.replace("819/", "819/../"), file.replace("https:", "http:"), file + "#hash"]) {
    assert.equal(videoAddress(url), undefined)
    assert.deepEqual(publicVideos({ id_str: post, video: { ...player, variants: [{ src: url, type: "video/mp4" }] } }, post), [])
  }
})

test("X metadata rejects invalid inputs locally and bounds malformed or empty replies", async () => {
  const signal = new AbortController().signal
  for (const id of [1, "1&other=2", "1".repeat(23)]) {
    await assert.rejects(lookupVideos(id, signal, () => assert.fail()), { key: "sourceRejected" })
  }
  for (const response of [
    new Response("", { status: 404 }), new Response("<html>"), Response.json({}),
    new Response("not json", { headers: { "Content-Type": "application/json" } }),
    Response.json({ ...payload, text: "x".repeat(1_048_576) }),
    Response.json(payload, { headers: { "Content-Length": "4000000" } }),
  ]) await assert.rejects(lookupVideos(post, signal, async () => response), { key: "xLookupEmpty" })
  await assert.rejects(lookupVideos(post, signal, async () => new Response(null, { status: 403 })),
    { key: "accessDenied", status: 403 })
  await assert.rejects(lookupVideos(post, signal, async () => new Response(null, { status: 429 })),
    { key: "transferInterrupted", status: 429 })
  await assert.rejects(lookupVideos(post, AbortSignal.abort(), () => assert.fail()), { name: "AbortError" })
})
