import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { VideoPlaybackAbrRequest } from "googlevideo/protos"
import { ump } from "./ump.mjs"

const { outputFiles: [module] } = await build({
  entryPoints: ["extension/transfer/index.ts"], write: false, bundle: true, format: "esm", platform: "browser",
})
const { downloadSabr, downloadRanges, playerResponse, playerAddresses, replaced, expired } = await import("data:text/javascript;base64," +
  Buffer.from(module.contents).toString("base64"))

const url = "https://local.googlevideo.com/videoplayback?id=only"
const video = { itag: 313, mime: 'video/webm; codecs="vp9"', modified: "123", width: 3840, height: 2160,
  bytes: 2_200_000_000, bitrate: 10_000_000 }
const audio = { itag: 251, mime: 'audio/webm; codecs="opus"', modified: "123", audio: true, bytes: 24_000_000,
  bitrate: 145_000, width: 0, height: 0 }
const plan = { mode: "sabr", video, audio, session: { url: url + "&sabr=1&cver=1.2.3", config: "AQID",
  clientName: 1, clientVersion: "1.2.3" } }
const media = (track, num = 0, count = 1) => ({
  ...track, num, count, start: Math.max(0, num - 1) * 3000, data: Buffer.from("media" + track.itag + "-" + num),
})
const response = (parts, status) => new Response(ump("local", parts, status),
  { headers: { "Content-Type": "application/vnd.yt-ump; charset=binary" } })
const deadline = () => AbortSignal.timeout(5000)
const ranges = (bytes = 10) => ({ mode: "ranges", video: { ...video, bytes, url } })

test("only a successful top-level watch response can replace the matching active SABR address", () => {
  const page = playerAddresses()
  const full = plan.session.url + "&case=final"
  const event = { initiator: "https://www.youtube.com", tabId: 7, frameId: 0, documentId: "top",
    method: "POST", statusCode: 200, url: full }
  assert.deepEqual(playerResponse(event), { tab: 7, documentId: "top", address: full })
  for (const changes of [
    { initiator: "https://attacker.youtube.com" }, { initiator: undefined }, { tabId: -1 }, { frameId: 1 },
    { documentId: undefined }, { statusCode: 403 }, { method: "GET" }, { url: "https://example.org/videoplayback" },
    ...["&expire=1", "&range=1-2", "&id=other", "&sq=2", "&s=pending", "&itag=313"].map(query => ({ url: full + query })),
  ]) assert.equal(playerResponse({ ...event, ...changes }), undefined)
  page.remember(full.replace("only", "ad"))
  assert.equal(page.select(plan), plan)
  page.remember(full)
  page.remember(full + "&expire=1")
  assert.equal(page.select(ranges()).mode, "ranges")
  assert.equal(page.select(plan).session.url, full)
  assert.equal(page.select(plan).session.source, "player")
  assert.equal(replaced(plan, page.select(plan)), true)
  assert.equal(replaced(plan, { ...plan, session: { ...plan.session, url: plan.session.url + "&rn=2&rbuf=4" } }), false)
  for (let i = 0; i < 4; i++) page.remember(full.replace("only", "other" + i))
  assert.equal(page.select(plan), plan)
  page.remember(full)
  page.clear()
  assert.equal(page.select(plan), plan)
})

test("a SABR refusal needs time evidence for expiry, and a known expired URL is never requested", async () => {
  let requests = 0
  for (const [query, status, key] of [
    ["&expire=4102444800", 403, "accessDenied"], ["", 403, "accessDenied"], ["&expire=oops", 401, "accessDenied"],
    ["", 404, "sourceUnavailable"], ["", 410, "sourceUnavailable"], ["&expire=1", 403, "linkExpired"],
  ]) {
    const fresh = { ...plan, session: { ...plan.session, url: plan.session.url + query } }
    await assert.rejects(downloadSabr(fresh, "local", 3, 0, true, assert.fail, deadline(), {}, async () => {
      requests++
      return new Response(null, { status })
    }), { key, status: key === "linkExpired" ? undefined : status })
  }
  assert.equal(requests, 5)
  assert.equal(expired(new URL(url + "&expire=1&expire=2")), false)
  assert.equal(expired(new URL(url + "&expire=10"), 9999), false)
  assert.equal(expired(new URL(url + "&expire=10"), 10000), true)
})

test("an init-only SABR response at 2160p is written before the track update on the next request", async () => {
  const writes = []
  let count = 0
  await downloadSabr(plan, "local", 3, 0, true, async p => { writes.push(p) }, deadline(), {}, async (_, init) => {
    assert.equal(init.method, "POST")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    if (count === 1) assert.deepEqual(writes.map(p => p.range), [undefined, undefined])
    return response([media(video, count), media(audio, count++)])
  })
  assert.equal(count, 2)
  for (const [kind, track] of Object.entries({ video, audio })) {
    const chunks = writes.filter(p => p.kind === kind)
    assert.deepEqual(chunks.map(p => p.range), [undefined, [0, 3]])
    assert.equal(await chunks[0].data.text(), media(track).data.toString())
  }
})

test("a SABR reconnect advertises only committed ranges and restores the lagging audio exactly once", async () => {
  const saved = {}
  const writes = []
  const save = async p => {
    saved[p.kind] = structuredClone(p.segment)
    writes.push(await p.data.text())
  }
  let count = 0
  await assert.rejects(downloadSabr(plan, "local", 9, 0, true, save, deadline(), {}, async () => {
    if (count++) return new Response(null, { status: 503 })
    return response([media(video, 0, 3), media(audio, 0, 3), media(video, 1), media(audio, 1), media(video, 2)])
  }), { key: "transferInterrupted", status: 503 })
  assert.equal(writes.length, 5)
  await downloadSabr(plan, "local", 9, 3, true, save, deadline(), saved, async (_, init) => {
    const req = VideoPlaybackAbrRequest.decode(init.body)
    assert.equal(Number(req.clientAbrState.playerTimeMs), 3000)
    assert.deepEqual(req.bufferedRanges.map(r => [r.formatId.itag, r.endSegmentIndex, Number(r.durationMs)]),
      [[313, 2, 6000], [251, 1, 3000]])
    return response([media(video, 2), media(audio, 2), media(video, 3), media(audio, 3)])
  })
  assert.equal(writes.length, 8)
  assert.equal(new Set(writes).size, 8)
  assert.equal(saved.audio.bufferedRangeSummary.endSegmentIndex, 3)
})

test("SABR skips muted audio, refuses a missing segment and stops when the server declines access", async () => {
  const pieces = []
  const save = async p => pieces.push(p.kind)
  const run = reply => downloadSabr(plan, "local", 3, 0, false, save, deadline(), {}, reply)
  await run(async () => response([media(video), media(audio), media(video, 1), media(audio, 1)]))
  assert.deepEqual(pieces, ["video", "video"])
  await assert.rejects(run(async () => response([media(video, 0, 2), media(video, 2)])), { key: "transferInterrupted" })
  await assert.rejects(run(async () => response([], 3)), { key: "protected" })
  await assert.rejects(run(async () => new Response("<html>")), { key: "unexpectedStream", status: 200 })
  await assert.rejects(run(async () => new Response(null, { status: 400 })), { key: "sourceRejected", status: 400 })
})

test("a resumed file requests the next byte and never appends a whole file, wrong range or HTML", async () => {
  const state = { video: { offset: 4, total: 10, etag: '"v1"' } }
  const writes = []
  const run = reply => downloadRanges(ranges(), state, async p => writes.push(p), deadline(), async (_, req) => {
    assert.equal(req.headers.get("range"), "bytes=4-9")
    assert.equal(req.headers.get("if-range"), '"v1"')
    return reply
  }, 0)
  const partial = (range, etag = '"v1"', body = "456789") =>
    new Response(Buffer.from(body), { status: 206, headers: { "content-range": range, etag } })
  await assert.rejects(run(new Response(Buffer.alloc(10))), { key: "missingRange" })
  await assert.rejects(run(new Response("<html>")), { key: "notMedia" })
  await assert.rejects(run(partial("bytes 3-9/10")), { key: "wrongRange" })
  await assert.rejects(run(partial("bytes 4-9/11")), { key: "changedFile" })
  await assert.rejects(run(partial("bytes 4-9/10", '"v2"')), { key: "changedFile" })
  await assert.rejects(run(partial("bytes 4-9/10", undefined, "456")), { key: "transferInterrupted" })
  await assert.rejects(run(new Response(null, { status: 403 })), { key: "accessDenied", status: 403 })
  const before = Date.now()
  await assert.rejects(run(new Response(null, { status: 429, headers: { "Retry-After": "120" } })),
    error => error.key === "transferInterrupted" && error.retryAfter >= before + 120_000)
  assert.equal(writes.length, 0)
  await run(partial("bytes 4-9/10"))
  assert.equal(await writes[0].data.text(), "456789")
  assert.equal(writes[0].state.done, true)
})

test("unknown-size files checkpoint bounded blocks, and large offsets stay exact past 2 GiB", async () => {
  const pieces = []
  const body = new ReadableStream({
    start(controller) {
      for (const n of [1048576, 1048576, 52]) controller.enqueue(new Uint8Array(n))
      controller.close()
    },
  })
  const save = async p => pieces.push(p)
  await downloadRanges(ranges(0), {}, save, deadline(), async () => new Response(body))
  assert.deepEqual(pieces.map(p => p.data.size), [1048576, 1048576, 52])
  assert.equal(pieces.at(-1).state.total, 2097204)
  const offset = 2 ** 31 + 321
  await downloadRanges(ranges(offset + 1), { video: { offset } }, save, deadline(), async (_, req) => {
    assert.equal(req.headers.get("range"), "bytes=" + offset + "-" + offset)
    return new Response(Uint8Array.of(0), { status: 206, headers: {
      "Content-Range": "bytes " + offset + "-" + offset + "/" + (offset + 1),
    } })
  })
  assert.equal(pieces.at(-1).state.offset, offset + 1)
})
