import assert from "node:assert/strict"
import { test } from "node:test"
import { estimateBytes, resolutions, shortEdge } from "../extension/media/options.ts"
import { filename } from "../extension/files/filename.ts"

test("preserves portrait orientation, even dimensions and the source ceiling", () => {
  const sizes = resolutions({ width: 720, height: 1280 })
  assert.deepEqual(sizes.map(shortEdge), [720, 480, 360, 240])
  assert.deepEqual(sizes[1], { width: 480, height: 854 })
  assert.deepEqual(resolutions({ width: 0, height: 0 }), [])
})

test("deduplicates player resolutions and corrects rounded 16:9 sources", () => {
  const sizes = resolutions({ width: 854, height: 480 }, [480, 720, 1080, 720, 144])
  assert.deepEqual(sizes.map(shortEdge), [1080, 720, 480, 360, 240, 144])
  assert.deepEqual(sizes[0], { width: 1920, height: 1080 })
})

test("audio and size presets change estimated bytes", () => {
  const base = { resolution: { width: 1280, height: 720 }, preset: "standard", format: "mp4", audio: false }
  const standard = estimateBytes(base, 60)
  assert.equal(estimateBytes({ ...base, audio: true }, 60) - standard, 960_000)
  assert.ok(estimateBytes({ ...base, preset: "small" }, 60) < standard)
  assert.ok(estimateBytes({ ...base, preset: "high" }, 60) > standard)
})

test("export filenames are single components, including for unknown or long titles", () => {
  assert.equal(filename("../ A / B", "240p", "mp4", "Fallback"), "A B - 240p.mp4")
  assert.equal(filename("...", "240p", "webm", "Fallback"), "Fallback - 240p.webm")
  assert.ok(Buffer.byteLength(filename("🌅".repeat(100), "1080p - Silent", "mp4", "Clip")) < 255)
})
