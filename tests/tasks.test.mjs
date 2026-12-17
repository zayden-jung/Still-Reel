import assert from "node:assert/strict"
import { test } from "node:test"
import { compatible, disconnected, publicInfo, received, running, fraction } from "../extension/resume/tasks.ts"

const task = { key: "a", title: "Test", duration: 4254, bytes: 50, end: 185, advanced: 1234, stage: "reading",
  token: "old", attempts: 0, url: "blob:private", folder: "archive" }

test("a stalled task retries with backoff from the last continuous position without replaying from zero", () => {
  let current = task
  for (const wait of [10, 30, 90]) {
    current = disconnected(current, "loadStalled", 5000)
    assert.equal(current.retryAt, 5000 + wait * 1000)
    assert.equal(current.stage, "retrying")
    assert.equal(current.token, undefined)
    assert.equal(current.end, 185)
    assert.equal(running(current.stage), true)
    current = received(current, { bytes: current.bytes + 100, end: 185 }, "more", 30_000)
    assert.equal(current.advanced, 1234)
  }
  assert.equal(disconnected(current, "transferInterrupted", 0).stage, "failed")
  const recovered = received(current, { bytes: 400, end: 192 }, "valid", 50_000)
  assert.equal(recovered.advanced, 50_000)
  assert.equal(disconnected(recovered, "transferInterrupted", 50_000).retryAt, 60_000)
})

test("permanent errors do not retry and manager records do not expose internal job credentials or URLs", () => {
  for (const reason of ["checkpointFull", "protected", "resumeMismatch", "quality", "wrongRange", "notMedia", "missingRange"]) {
    assert.equal(disconnected(task, reason, 1).stage, "failed")
  }
  for (const stage of ["completed", "failed", "paused"]) assert.equal(running(stage), false)
  const view = publicInfo({ ...task, selection: { preset: "high" },
    input: { mode: "sabr", identity: "private", segments: {} } })
  assert.equal(view.mode, "sabr")
  assert.equal(view.preset, "high")
  assert.equal("selection" in view, false)
  const oldRefusal = publicInfo({ ...task, stage: "failed", error: "linkExpired", httpStatus: 403 })
  assert.equal(oldRefusal.error, "accessDenied")
  assert.equal(publicInfo({ ...task, stage: "failed", error: "linkExpired" }).error, "linkExpired")
  assert.equal("input" in view, false)
  assert.equal(view.title, "Test")
  for (const field of ["url", "token", "folder"]) assert.equal(field in view, false)
})

test("byte progress survives a long first track and backoff respects Retry-After", () => {
  const file = { ...task, end: 0, estimate: 200, attempts: 2, input: { mode: "ranges" } }
  const updated = received(file, { end: 0, bytes: 100 }, "revision", 1000)
  assert.equal(fraction(updated), 0.5)
  assert.equal(updated.advanced, 1000)
  assert.equal(updated.attempts, 0)
  assert.equal(disconnected(updated, "transferInterrupted", 2000, 120000).retryAt, 120000)
  assert.equal(disconnected(updated, "transferInterrupted", 2000, 1000).retryAt, 12000)
})

test("Bilibili resets the retry budget on stored bytes, retains partial progress and completes at Chrome handoff", () => {
  const start = { ...task, site: "bilibili", end: 0, attempts: 2, estimate: 400, input: { mode: "bilibili" } }
  const next = received(start, { end: 0, bytes: 240 }, "rev", 8000)
  assert.equal(next.advanced, 8000)
  assert.equal(next.attempts, 0)
  assert.equal(fraction(publicInfo(next)), 0.6)
  assert.equal(fraction(publicInfo({ ...next, stage: "paused" })), 0.6)
  assert.equal(fraction(publicInfo({ ...next, stage: "saving" })), 1)
})

test("the progress bar never resets to zero on remux and reaches 100 only at handoff", () => {
  const download = { ...task, site: "youtube", duration: 60, end: 60, mode: "sabr" }
  for (const stage of ["reading", "packaging", "converting"]) {
    assert.equal(Math.floor(100 * fraction({ ...download, stage, processed: 0 })), 99)
  }
  assert.equal(fraction({ ...download, stage: "saving" }), 1)
  assert.equal(fraction({ ...download, stage: "saving", mode: "file", estimate: 100 }), 0.5)
  assert.equal(fraction({ ...download, stage: "completed" }), 1)
})

test("a source can reorder tracks or change MIME spacing but cannot append another video or encoding", () => {
  const tracks = [{ kind: "video", mime: 'video/mp4; codecs="avc1"' }, { kind: "audio", mime: "audio/webm" }]
  const clip = { id: "abc", duration: 7, width: 640, height: 360, tracks }
  assert.ok(compatible(clip, { ...clip, tracks: [tracks[1], { ...tracks[0], mime: 'video/mp4;codecs="avc1"' }] }))
  for (const change of [{ id: "other" }, { height: 720 }, { duration: 20 }, { tracks: [tracks[0]] },
    { tracks: [tracks[0], { kind: "audio", mime: "audio/mp4" }] }]) {
    assert.equal(compatible(clip, { ...clip, ...change }), false)
  }
})
