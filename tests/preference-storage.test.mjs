import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"
import { defaults, edits } from "../extension/preferences/index.ts"

const compiled = await build({ entryPoints: ["extension/preferences/chrome.ts"],
  bundle: true, platform: "browser", format: "esm", write: false })
const { loadPreferences, migratePreferences, readPreferences } =
  await import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64"))

function area(values) {
  const listeners = new Set()
  return {
    values,
    onChanged: { addListener: listener => listeners.add(listener) },
    async get(keys) {
      return Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]]))
    },
    async set(patch) {
      Object.assign(values, patch)
      listeners.forEach(fn => fn(patch))
    },
  }
}
function storage(t, local, sync) {
  const storage = { local: area(local), sync: area(sync) }
  const original = Object.getOwnPropertyDescriptor(navigator, "locks")
  globalThis.chrome = { storage }
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (_name, action) => action() } })
  t.after(() => {
    delete globalThis.chrome
    if (original) Object.defineProperty(navigator, "locks", original)
    else delete navigator.locks
  })
  return storage
}

test("migration uses only explicit legacy preferences and respects settings already synced", async t => {
  const { local, sync } = storage(t, { indexCount: 27, folder: "Media/{site}", videoFormat: "mp4", language: "zh" },
    { videoFormat: "webm" })
  assert.deepEqual(await readPreferences(), { ...defaults, language: "zh", folder: "Media/{site}", videoFormat: "webm" })
  await migratePreferences()
  assert.deepEqual(sync.values, { videoFormat: "webm", folder: "Media/{site}", language: "zh" })
  await local.set({ folder: "Stale" })
  await migratePreferences()
  assert.equal((await readPreferences()).folder, "Media/{site}")
  delete sync.values.folder
  assert.equal((await readPreferences()).folder, defaults.folder)
  assert.equal(local.values.indexCount, 27)
})

test("two windows save only their own edits and propagating updates never touch the index", async t => {
  const { sync } = storage(t, {}, {})
  await migratePreferences()
  assert.deepEqual(sync.values, {})
  const first = await loadPreferences()
  const second = await loadPreferences()
  const change = edits(first.read(), { ...defaults, videoQuality: "720" })
  assert.deepEqual(change, { videoQuality: "720" })
  await second.save({ folder: "Files/{time}", language: "zh" })
  await first.save({ ...change, indexCount: 1, sourceUrl: "forbidden" })
  assert.deepEqual(sync.values, { folder: "Files/{time}", language: "zh", videoQuality: "720" })
  assert.deepEqual(first.read(), second.read())
  assert.equal((await readPreferences()).folder, "Files/{time}")
  const saved = second.read()
  await first.save({ imageQuality: "720" })
  assert.equal(saved.imageQuality, "source")
  assert.equal(second.read().imageQuality, "720")
})

test("failed sync writes keep the editor's last committed snapshot", async t => {
  const { sync } = storage(t, {}, { folder: "Media" })
  const editor = await loadPreferences()
  sync.set = async () => { throw new Error("quota") }
  await assert.rejects(editor.save({ folder: "New" }), /quota/)
  assert.equal(editor.read().folder, "Media")
})
