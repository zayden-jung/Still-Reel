import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const { outputFiles } = await build({ entryPoints: ["extension/transfer/bilibili.ts"], write: false, bundle: true, format: "esm" })
const { downloadBilibili } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"))
const file = (id, host) => "https://" + host + ".bilivideo.com/upgcxcode/90/12/1290/1290-1-" + id + ".m4s"
const urls = id => [file(id, "first"), file(id, "spare")]
const plan = {
  mode: "bilibili", id: "bili:av123456:1:1290", duration: 10,
  video: { urls: urls(30080), width: 1920, height: 1080, combined: false, codec: "avc1", mime: "video/mp4", rate: 0, bytes: 0 },
  audio: { urls: urls(30216), codec: "mp4a", mime: "audio/mp4", rate: 0, bytes: 0 },
}
const part = (from, count, tag = '"same"') => new Response(new Uint8Array(count), { status: 206, headers: {
  "Content-Range": "bytes " + from + "-" + (from + count - 1) + "/" + (from + count),
  "Content-Type": "application/octet-stream", ETag: tag,
} })
const run = (input, saved, write, send, signal = AbortSignal.timeout(3000)) =>
  downloadBilibili(input, saved, write, signal, send, 0)

test("a broken response continues at the last durable byte on a backup and then reads separate audio", async () => {
  const mb = 1 << 20
  const requests = [], written = []
  await run(plan, {}, async piece => written.push([piece.kind, piece.start, piece.state.offset, !!piece.state.done]), (url, init) => {
    requests.push([url, init.headers.get("Range"), init.headers.get("If-Range")])
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    if (url === plan.video.urls[0]) {
      let sent = false
      return new Response(new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new TypeError("connection closed"))
          sent = true
          controller.enqueue(new Uint8Array(mb))
        },
      }), { status: 206, headers: { "Content-Range": "bytes 0-" + (mb + 3) + "/" + (mb + 4), ETag: '"same"' } })
    }
    return url === plan.video.urls[1] ? part(mb, 4) : part(0, 80)
  })
  assert.deepEqual(requests, [[plan.video.urls[0], "bytes=0-4194303", null],
    [plan.video.urls[1], "bytes=1048576-1048579", '"same"'], [plan.audio.urls[0], "bytes=0-4194303", null]])
  assert.deepEqual(written, [["video", 0, mb, false], ["video", mb, mb + 4, true], ["audio", 0, 80, true]])
})

test("a completed video track is not requested when resuming audio on another address", async () => {
  const requests = []
  await run(plan, { video: { offset: 60, total: 60, done: true }, audio: { offset: 123, total: 127 } },
    async piece => assert.equal(piece.kind, "audio"), (url, init) => {
      requests.push(url)
      assert.equal(init.headers.get("Range"), "bytes=123-126")
      if (url === plan.audio.urls[0]) return new Response(null, { status: 403 })
      return part(123, 4)
    })
  assert.deepEqual(requests, plan.audio.urls)
})

test("an expired primary is skipped and a 403 without expiry is reported accurately", async () => {
  const input = structuredClone(plan)
  input.video.urls[0] += "?deadline=1000000000"
  const requests = []
  await assert.rejects(run(input, {}, assert.fail, url => {
    requests.push(url)
    return new Response(null, { status: 403 })
  }), { key: "accessDenied", status: 403 })
  assert.deepEqual(requests, [plan.video.urls[1]])
})

test("never retry a local write failure, rate limit, invalid response or cancellation against a mirror", async () => {
  for (const [key, response] of [
    ["changedFile", () => part(5, 5, '"new"')], ["wrongRange", () => part(3, 7)],
    ["transferInterrupted", () => new Response(null, { status: 429 })],
    ["transferInterrupted", () => new Response(null, { status: 503, headers: { "Retry-After": "100" } })],
    ["missingRange", () => new Response(new Uint8Array(10))],
    ["notMedia", () => new Response("<html/>", { headers: { "Content-Type": "text/html" } })],
  ]) {
    let count = 0
    await assert.rejects(run(plan, { video: { offset: 5, total: 10, etag: '"same"' } },
      assert.fail, () => { count++; return response() }), { key })
    assert.equal(count, 1)
  }
  let count = 0
  await assert.rejects(run(plan, {}, async () => { throw Error("full") }, () => { count++; return part(0, 6) }), /full/)
  assert.equal(count, 1)
  await assert.rejects(run(plan, {}, assert.fail, assert.fail, AbortSignal.abort()), { name: "AbortError" })
})

test("untrusted backups and changed CIDs are rejected before the first network call", async () => {
  const invalid = structuredClone(plan)
  invalid.audio.urls.push("https://example.net/other")
  await assert.rejects(run(invalid, {}, assert.fail, assert.fail), { key: "sourceUnavailable" })
  await assert.rejects(run({ ...plan, id: "bili:av123456:1:987" }, {}, assert.fail, assert.fail), { key: "sourceUnavailable" })
})
