import assert from "node:assert/strict"
import { test } from "node:test"
import { opusDuration, Timeline } from "../extension/remux/timeline.ts"

test("the output covers presentation time even when video frames arrive out of order", () => {
  const timeline = new Timeline()
  for (const frame of [0, 3, 1, 2, 6, 4, 5]) timeline.add(frame / 10, 0.1)
  assert.ok(timeline.complete(0.7))
  assert.ok(!timeline.complete(1.2))
})

test("missing beginnings, holes, overlong sources and invalid timing fail validation", () => {
  const timeline = new Timeline()
  assert.equal(timeline.complete(2), false)
  timeline.add(0.25, 0.5)
  timeline.add(1.25, 0.75)
  assert.equal(timeline.complete(2), false)
  timeline.add(0, 0.25)
  assert.equal(timeline.complete(2), false)
  timeline.add(0.75, 0.5)
  assert.ok(timeline.complete(2))
  assert.equal(timeline.complete(1), false)
  assert.throws(() => timeline.add(NaN, 1), RangeError)
})

test("audio encoder delay does not truncate an otherwise complete track", () => {
  const timeline = new Timeline()
  timeline.add(-0.007, 0.021)
  timeline.add(0.014, 19)
  assert.ok(timeline.complete(19.021))
})

test("Opus coverage uses the encoded frame count, including multi-frame packets", () => {
  const duration = (...data) => opusDuration(Uint8Array.from(data))
  assert.equal(duration(0xf8), 0.02)
  assert.equal(duration(0x18), 0.06)
  assert.equal(duration(0x61), 0.02)
  assert.equal(duration(0x82), 0.005)
  assert.equal(duration(0xfb, 0x83), 0.06)
  assert.throws(() => duration(0xfb, 7), RangeError)
  assert.throws(() => duration(0xfb), RangeError)
  assert.throws(() => duration(), RangeError)
  const audio = new Timeline(0.002)
  audio.add(0, duration(0xf8))
  audio.add(0.04, duration(0xf8))
  assert.equal(audio.complete(0.06), false)
})
