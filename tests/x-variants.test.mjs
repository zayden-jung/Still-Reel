import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const result = await build({ stdin: { contents:
  'export * from "./extension/sites/x-variants"; export * from "./extension/sites/x-resources"', resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm" })
const { matchClip, matchMedia, playbackResponse, playerResources, rememberVideos } = await import("data:text/javascript;base64," +
  Buffer.from(result.outputFiles[0].contents).toString("base64"))

const url = (id, size, name = "example") => "https://video.twimg.com/ext_tw_video/" + id + "/pu/vid/avc1/" + size + "/" + name + ".mp4?tag=12"
const variant = (url, bitrate) => ({ url, content_type: "video/mp4", bitrate })
const video = id => ({
  type: "video", id_str: id, video_info: { variants: [
    variant(url(id, "960x720", "small"), 900000),
    variant(url(id, "1440x1080"), 5000000),
    variant(url(id, "960x720"), 2500000),
    { url: url(id, "960x720"), content_type: "application/x-mpegURL", bitrate: 9000000 },
  ] },
})
const post = (id, ...media) => ({ rest_id: id, legacy: { extended_entities: { media } } })
const size = { width: 960, height: 720 }

test("X remembers only video entry points for the exact poster, keeping the newest successful URL for each path", () => {
  const player = playerResources()
  const root = "https://video.twimg.com/amplify_video/11/"
  const master = root + "pl/master.m3u8"
  const child = root + "pl/avc1/960x720/rendition.m3u8"
  const file = url("11", "960x720")
  for (const name of ["pl/mp4a/128k/audio.m3u8", "vid/avc1/960x720/init.mp4", "vid/chunk.m4s",
    "pl/../pl/traversal.m3u8", "pl/bad.m3u8#fragment", "aud/a.mp4"]) player.remember(root + name)
  player.remember(master.replace("twimg.com", "twimg.com.invalid"))
  player.remember(master, 403)
  player.remember(master.replace("/11/", "/23/"))
  assert.deepEqual(player.addresses("11"), [])
  player.remember(file, 206)
  assert.deepEqual(matchMedia(undefined, "11", 0, 1, player.addresses).files, [file])
  player.remember(master + "?old", 200)
  player.remember(master + "?fresh", 200)
  player.remember(master + "?failed", 404)
  player.remember(child)
  assert.deepEqual(player.addresses("11"), [child, master + "?fresh", file])
  const found = matchMedia(undefined, "11", 0, 1, player.addresses)
  assert.deepEqual(found.playlists, [master + "?fresh"])
  assert.deepEqual(found.files, [])
  assert.equal(matchMedia(undefined, "99", 0, 1, player.addresses), undefined)
  assert.equal(matchMedia(undefined, undefined, 0, 1, player.addresses), undefined)
  assert.deepEqual(matchMedia(undefined, "11", 0, 1, () => [child]).playlists, [child])
})

test("only successful X video responses from the initiating top-level document are forwarded", () => {
  const event = { initiator: "https://x.com", tabId: 9, documentId: "doc", frameId: 0, method: "GET",
    statusCode: 206, url: url("11", "960x720").replace("video.", "video-s.") }
  assert.deepEqual(playbackResponse(event), { tab: 9, documentId: "doc", address: event.url })
  for (const invalid of [{ initiator: "https://x.com.invalid" }, { initiator: "chrome-extension://fixture" },
    { tabId: -1 }, { frameId: 2 }, { method: "POST" }, { documentId: "" }, { statusCode: 403 },
    { url: event.url.replace("example.mp4", "init.mp4") }]) {
    assert.equal(playbackResponse({ ...event, ...invalid }), undefined)
  }
})

test("X keeps the media lookup bounded on long timelines", () => {
  const player = playerResources()
  for (let i = 0; i < 129; i++) player.remember(url(String(i), "960x720"))
  assert.deepEqual(player.addresses("0"), [])
  for (let i = 0; i < 24; i++) player.remember(url("1", "960x720", "asset" + i))
  assert.equal(player.addresses("1").length, 16)
  assert.equal(player.addresses("1")[0], url("1", "960x720", "asset23"))
  assert.equal(player.addresses("1").at(-1), url("1", "960x720", "asset8"))
})

test("X retains HLS-only entries and recovers matching player playlists without crossing post media", () => {
  const list = "https://video.twimg.com/ext_tw_video/11/pu/pl/master.m3u8?tag=12"
  const item = video("11")
  item.video_info.variants = [{ content_type: "application/x-mpegURL", url: list }]
  const posts = new Map()
  rememberVideos(post("1", item), posts)
  assert.deepEqual(matchMedia(posts.get("1"), undefined, 0, 1, []).playlists, [list])
  assert.deepEqual(matchMedia(undefined, "11", 0, 1, [list, list.replace("/11/", "/12/")]).playlists, [list])
  assert.equal(matchMedia(undefined, undefined, 0, 1, [list]), undefined)
})

test("X fills missing post versions by media ID even when the second list has a different order", () => {
  const posts = new Map()
  const first = { type: "video", media_key: "13_11" }
  const second = { type: "video", media_url_https: "https://pbs.twimg.com/amplify_video_thumb/12/img/sample.jpg" }
  const entry = post("511", first, second)
  entry.legacy.entities = { media: [video("12"), video("13"), video("11")] }
  rememberVideos(entry, posts)
  const clips = posts.get("511")
  assert.deepEqual(clips.map(c => c.id), ["11", "12"])
  assert.equal(matchClip(clips, undefined, 0, 2)(size), url("11", "960x720"))
  assert.equal(matchClip(clips, undefined, 1, 2)(size), url("12", "960x720"))
  assert.equal(matchClip(clips, "13", 0, 2), undefined)
})

test("X reads entities alone without accepting a mismatched file, incomplete key or foreign poster", () => {
  const posts = new Map()
  const media = { ...video("11"), id_str: undefined, media_key: "13_11" }
  rememberVideos({ id_str: "6", entities: { media: [media] } }, posts)
  assert.equal(matchClip(posts.get("6"), "11", 0, 1)(size), url("11", "960x720"))
  for (const extra of [
    { media_key: "13_12" }, { media_key: "bad_11" },
    { media_key: undefined, media_url_https: "https://not-pbs.twimg.com/amplify_video_thumb/11/img/test.jpg" },
  ]) {
    rememberVideos({ id_str: "7", entities: { media: [{ ...media, ...extra }] } }, posts)
    assert.ok(!posts.has("7"))
  }
})

test("X keeps the selected video and resolution, then picks the higher bitrate MP4", () => {
  const posts = new Map()
  rememberVideos({ data: { thread: [post("1", video("11"), { type: "photo" }, video("12")), post("2", video("21"))] } }, posts)
  const clips = posts.get("1")
  assert.equal(clips.length, 2)
  assert.equal(clips[0].variants.length, 3)
  assert.equal(matchClip(clips, "12", 0, 1)(size), url("12", "960x720"))
  assert.equal(matchClip(clips, undefined, 0, 2)(size), url("11", "960x720"))
  assert.equal(matchClip(clips, undefined, 0, 1), undefined)
  assert.equal(matchClip(clips, "21", 0, 2), undefined)
  assert.equal(matchClip(clips, "11", 0, 1)({ width: 720, height: 960 }), undefined)
})

test("X rejects malformed, cross-post and untrusted addresses on both sides of the bridge", () => {
  const good = url("11", "960x720")
  for (const bad of [
    good.replace("https:", "http:"), good.replace(".com/", ".com.invalid/"), good.replace("11/", "12/"),
    good.replace("/vid/", "/pl/"), good.replace(".mp4", ".m3u8"), good.replace("960x720", "../960x720"),
  ]) {
    const store = new Map()
    const clip = video("11")
    clip.video_info.variants = [variant(bad, 1)]
    rememberVideos(post("1", clip), store)
    assert.equal(store.size, 0)
    assert.equal(matchClip([{ id: "11", variants: [{ url: bad, bitrate: 1, ...size }] }], "11", 0, 1), undefined)
  }
})

test("X keeps a bounded list without tweet text or account records", () => {
  const posts = new Map()
  for (let i = 0; i < 130; i++) {
    const item = post(String(i), video("11"))
    item.legacy.full_text = "private text"
    item.user = { name: "private name" }
    item.user.parent = item
    rememberVideos(item, posts)
  }
  assert.equal(posts.size, 128)
  assert.equal(posts.has("0"), false)
  assert.doesNotMatch(JSON.stringify([...posts]), /private/)
})
