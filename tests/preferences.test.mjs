import assert from "node:assert/strict"
import { test } from "node:test"
import { accountName, defaults, directory, preferences, preferredSize, validFolder } from "../extension/preferences/index.ts"

test("site and media type placeholders expand inside relative folders", () => {
  assert.equal(directory(defaults.folder, "www.youtube.com", "video"), "Still Reel/youtube")
  assert.equal(directory("{site}/{type}", "x.com", "image"), "x/image")
  assert.equal(directory("{site}/{site}-{type}", "WWW.TWITTER.COM", "video"), "twitter/twitter-video")
  assert.equal(directory("", "x.com", "image"), "")
  for (const valid of ["", "{site}", "\u5b58\u6863/{type}/{site}", "Still Reel", "a.b/c"]) assert.ok(validFolder(valid))
  for (const invalid of [null, ".", "..", "/a", "a/", "C:\\Users", "a/../b", "//server", "NUL.jpg",
    "trail.", " folder", "bad//file", "bad\nname", "{unknown}", "a/{site}/.", "\u56fe".repeat(90)]) {
    assert.equal(validFolder(invalid), false, String(invalid))
  }
})

test("time and publisher expand without allowing the page to create path components", () => {
  const date = new Date(2026, 0, 2, 0, 4)
  const template = "Still Reel/{site}/{time}/{account}/{type}"
  assert.ok(validFolder(template))
  assert.equal(directory(template, "www.youtube.com", "video", { account: "@\u5c0f\u6811", time: date }), "Still Reel/youtube/2026-01-02/\u5c0f\u6811/video")
  assert.equal(directory(template, "x.com", "image", { time: date }), "Still Reel/x/2026-01-02/unknown/image")
  assert.equal(directory("{account}-{account}", "x.com", "video", { account: "$&" }), "$&-$&")
  assert.equal(directory("{account}", "x.com", "video", { account: "../../foo/:{site}\\bar" }), "foo site bar")
  for (const value of ["..", "NUL", "COM1.pdf", "/. ", undefined, null, {}, "\u202e"]) {
    assert.equal(accountName(value), "unknown")
  }
  const repeated = directory("{account}{account}", "x.com", "image", { account: "\u6811".repeat(80) })
  assert.ok(Buffer.byteLength(repeated) <= 240)
  assert.ok(!validFolder("{time}/../{account}"))
  assert.ok(!validFolder("{account}/{bad}"))
})

test("the optional publication day uses calendar dates or local timestamps, with a save-day fallback", () => {
  const time = new Date(2026, 4, 4)
  const path = (publishedAt, dateSource = "published") =>
    directory("{time}", "x.com", "image", { time, publishedAt, dateSource })
  assert.equal(path("2020-02-29"), "2020-02-29")
  assert.equal(path("2020-02-29", "saved"), "2026-05-04")
  assert.equal(path(new Date(2025, 10, 2, 23, 52).toISOString()), "2025-11-02")
  for (const missing of [undefined, "Yesterday", "2026-02-30", "../2026-03-03", "", "bad"]) {
    assert.equal(path(missing), "2026-05-04")
  }
  assert.equal(preferences({ dateSource: "published" }).dateSource, "published")
  assert.equal(preferences({ dateSource: "unknown" }).dateSource, "saved")
})

test("English is the default and other supported languages remain available", () => {
  assert.equal(defaults.language, "en")
  assert.equal(preferences({}).language, "en")
  assert.equal(preferences({ language: "unsupported" }).language, "en")
  assert.equal(preferences({ language: "system" }).language, "system")
  assert.deepEqual(preferences({ language: "zh" }), { ...defaults, language: "zh" })
  assert.deepEqual(preferences({ language: "zh-TW" }), { ...defaults, language: "zh-TW" })
  assert.deepEqual(preferences({ language: "pt-BR" }), { ...defaults, language: "pt-BR" })
})

test("index generation defaults to enabled and preserves an explicit opt-out", () => {
  assert.equal(preferences({}).autoIndex, true)
  assert.equal(preferences({ autoIndex: "false" }).autoIndex, true)
  assert.deepEqual(preferences({ autoIndex: false }), { ...defaults, autoIndex: false })
})

test("the four media preferences are independent", () => {
  assert.deepEqual(preferences({ language: "invalid", folder: "../tmp", videoFormat: "png", imageFormat: "mp4" }), defaults)
  const custom = { ...defaults, videoQuality: "720", videoFormat: "webm", imageQuality: "2048", imageFormat: "png" }
  assert.deepEqual(preferences(custom), custom)
  const sizes = [{ width: 1080, height: 1920 }, { width: 480, height: 854 }, { width: 360, height: 640 }]
  assert.equal(preferredSize(sizes, "source"), sizes[0])
  assert.equal(preferredSize(sizes, "720"), sizes[1])
  assert.equal(preferredSize(sizes, "240"), sizes[2])
  assert.equal(preferredSize(sizes, "2160"), sizes[0])
})
