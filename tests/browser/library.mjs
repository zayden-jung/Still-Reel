import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"

let browser
let page
before(async () => {
  const bundle = await build({
    stdin: {
      contents: 'export * from "./extension/library"; export * as resume from "./extension/resume"',
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: "iife", globalName: "library",
  })
  browser = await chromium.launch({ channel: "chrome" })
  page = await browser.newPage()
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }))
  await page.goto("https://fixture.test/")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
after(async () => browser?.close())
beforeEach(async () => page.evaluate(async () => {
  for (const { name } of await indexedDB.databases()) {
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = resolve
      request.onerror = request.onblocked = () => reject(new Error("Test database still open"))
    })
  }
}))

test("a video checkpoint survives reopening, ignores holes and only clears the confirmed revision", async () => {
  const result = await page.evaluate(async () => {
    const { openCheckpoints, progress, keyFor } = library.resume
    const tracks = [{ kind: "video", mime: "video/mp4" }, { kind: "audio", mime: "audio/webm" }]
    const clip = { id: "local", tracks, duration: 60, width: 1920, height: 1080 }
    const key = keyFor(clip)
    const part = (i, start, end) => ({ ...tracks[i], ranges: [[start, end]], data: new Blob(["abc"]) })
    const first = await openCheckpoints()
    const before = await first.append(clip, "a", undefined, [part(0, 0, 30), part(1, 0, 15)])
    first.close()
    const db = await openCheckpoints()
    try {
      const recovered = await db.find(key)
      const gap = await db.append(clip, "b", recovered.revision, [part(0, 30, 60), part(1, 40, 60)])
      const incomplete = await db.snapshot(key, gap.revision).then(() => false, () => true)
      const complete = await db.append(clip, "b", gap.revision, [part(1, 14, 60)])
      const stale = await db.remove(key, before.revision)
      const saved = await db.snapshot(key, complete.revision)
      const separate = await db.find(keyFor({ ...clip, height: 720 }))
      const removed = await db.remove(key, complete.revision)
      return [progress(recovered).end, progress(gap).end, incomplete, stale, progress(complete).complete,
        saved.map(track => track.runs.map(run => run.size)), !separate, removed, !await db.find(key)]
    } finally {
      db.close()
    }
  })
  assert.deepEqual(result, [15, 15, true, false, true, [[3, 3], [3, 6]], true, true, true])
})

test("upgrading an old database exposes even a checkpoint with bytes but no time-zero coverage", async () => {
  const result = await page.evaluate(async () => {
    const legacy = await new Promise(resolve => {
      const r = indexedDB.open("still-reel-incomplete", 1)
      r.onupgradeneeded = () => {
        r.result.createObjectStore("heads", { keyPath: "key" })
        r.result.createObjectStore("chunks")
      }
      r.onsuccess = () => resolve(r.result)
    })
    const clip = { id: "old", duration: 300, width: 640, height: 360, tracks: [{ kind: "video", mime: "video/mp4" }] }
    const key = library.resume.keyFor(clip)
    const head = { clip, key, count: 1, bytes: 3, ends: { video: 0 }, revision: "old", updated: 50 }
    await new Promise(resolve => {
      const tx = legacy.transaction(["heads", "chunks"], "readwrite")
      tx.oncomplete = resolve
      tx.objectStore("heads").put(head)
      tx.objectStore("chunks").put({ run: "initial", parts: [{ kind: "video", data: new Blob(["abc"]) }] }, [key, 1])
    })
    legacy.close()
    const db = await library.resume.openCheckpoints()
    try {
      const [old] = await db.heads()
      const info = library.resume.progress(old)
      await db.write({ ...old, ...info, title: clip.id, stage: "paused" })
      const [task] = await db.tasks()
      await db.write(task, "remove")
      return [task.title, task.bytes, task.end, (await db.heads()).length, (await db.tasks()).length]
    } finally {
      db.close()
    }
  })
  assert.deepEqual(result, ["old", 3, 0, 0, 0])
})

test("zero-byte tasks, partial downloads and legacy checkpoints survive reopen and delete independently", async () => {
  const result = await page.evaluate(async () => {
    const { openCheckpoints } = library.resume
    const clip = { id: "task-test", tracks: [{ kind: "video", mime: "video/mp4" }], duration: 60, width: 640, height: 360 }
    const fragment = { ...clip.tracks[0], ranges: [[0, 3]], data: new Blob(["abcdef"]) }
    const empty = { key: "zero", clip, end: 0, duration: 60, stage: "paused", bytes: 0 }
    const db = await openCheckpoints()
    await db.write(empty)
    const legacy = await db.append(clip, "legacy", undefined, [fragment])
    const state = await db.append(clip, "a", undefined, [fragment], { ...empty, key: "active" })
    db.close()
    const next = await openCheckpoints()
    try {
      const active = (await next.tasks()).find(t => t.key === "active")
      const before = [active.bytes, active.end, active.revision === state.revision, (await next.heads()).length]
      const stale = await next.write({ ...active, revision: "wrong" }, "remove").then(() => false, () => true)
      await next.write(empty, "remove")
      await next.write(active, "remove")
      const after = [(await next.tasks()).length, (await next.heads()).length, !await next.find("active")]
      await next.remove(legacy.key, legacy.revision)
      return [before, stale, after]
    } finally {
      next.close()
    }
  })
  assert.deepEqual(result, [[6, 3, true, 2], true, [0, 1, true]])
})

test("a codec change can replace a seed only after recovering the full committed prefix", async () => {
  const result = await page.evaluate(async () => {
    const db = await library.resume.openCheckpoints()
    try {
      const key = "replace"
      const clip = { id: "local", duration: 20, tracks: [{ kind: "video", mime: "video/mp4" }] }
      const next = { ...clip, tracks: [{ kind: "video", mime: "video/webm" }] }
      const fragment = (clip, end, text) => [{ ...clip.tracks[0], data: new Blob([text]), ranges: [[0, end]] }]
      const first = await db.append(clip, "a", undefined, fragment(clip, 16, "old"), { key, clip, end: 0, duration: 20 })
      const task = (await db.tasks())[0]
      const reject = await db.append(next, "b", first.revision, fragment(next, 9, "too short"),
        { ...task, clip: next }, true).then(() => false, () => true)
      const unchanged = (await db.find(key)).revision === first.revision
      const good = await db.append(next, "c", first.revision, fragment(next, 20, "complete"),
        { ...task, clip: next }, true)
      const [saved] = await db.snapshot(key, good.revision)
      return [reject, unchanged, saved.runs.length, await saved.runs[0].text()]
    } finally {
      db.close()
    }
  })
  assert.deepEqual(result, [true, true, 1, "complete"])
})

test("repeated folder imports keep existing records even when path normalization differs", async () => {
  const result = await page.evaluate(async () => {
    const db = await library.openLibrary()
    try {
      const path = "Still Reel/x/café.png"
      await db.save({ path, account: "owner", bytes: 7 })
      const old = { path: "Still Reel/video.mp4", bytes: 5, account: null }
      const files = [old, old, { path: path.normalize("NFD"), account: null, bytes: 2 }, { path: null }]
      const counts = await Promise.all([db.addMissing(files), db.addMissing(files)])
      const revision = await db.revision()
      const added = await db.addMissing(files)
      const same = revision === await db.revision()
      const matched = (await db.resources()).find(r => r.account === "owner")
      return [counts, added, same, matched?.bytes]
    } finally {
      db.close()
    }
  })
  assert.deepEqual(result, [[1, 0], 0, true, 7])
})

test("the library keeps canonical links and actual relative filenames without local machine paths", async () => {
  const result = await page.evaluate(async () => {
    const { sourceUrl, completedResource, managedIndex, indexBlob } = library
    const job = { id: 23, url: "blob:local", folder: "Still Reel/x",
      origin: { site: "x", type: "image", account: "one", sourceUrl: sourceUrl("x", "12", "one"), publishedDate: null } }
    const file = { filename: "C:\\Private\\Still Reel\\x\\Photo (1).png", fileSize: 72, bytesReceived: 70,
      endTime: "2025-02-02T01:00:00.000Z" }
    const resource = completedResource(job, file)
    const other = completedResource(job, { ...file, filename: "/tmp/Private/renamed.png" })
    const json = await indexBlob([resource, other]).text()
    return {
      json, links: [sourceUrl("youtube", "video-id"), sourceUrl("twitter", "45"), sourceUrl("x", "12?token=abc")],
      names: ["/tmp/Still Reel/index.json", "Still Reel/index (2).json", "/tmp/index.json",
        "Still Reel/image.png", "Still Reel/../index.json"].map(name => managedIndex(name) ?? null),
    }
  })
  assert.doesNotMatch(result.json, /Private|blob:local/)
  assert.deepEqual(result.links, ["https://www.youtube.com/watch?v=video-id", "https://x.com/i/web/status/45", null])
  assert.deepEqual(result.names, ["Still Reel/index.json", "Still Reel/index (2).json", null, null, null])
  const { resources } = JSON.parse(result.json)
  assert.equal(resources[0].sourceUrl, "https://x.com/one/status/12")
  assert.equal(resources[0].path, "Still Reel/x/Photo (1).png")
  assert.equal(resources[0].bytes, 72)
  assert.equal(resources[1].path, null)
  assert.equal(resources[1].name, "renamed.png")
})

test("pending transfers survive a restart, completion is atomic, concurrent saves cannot drop older entries", async () => {
  const result = await page.evaluate(async () => {
    const db = await library.openLibrary()
    await Promise.all([1, 2].map(id => db.track({ id, url: "blob:" + id })))
    db.close()
    const next = await library.openLibrary()
    const jobs = await next.transfers()
    await next.discard(2)
    await next.save({ path: "Still Reel/x/first.jpg" }, 1)
    const revision = await next.revision()
    await next.publish({ path: library.indexPath, count: 1, revision })
    await Promise.all(Array.from({ length: 40 }, (_, i) => next.save({ path: "clip-" + i + ".mp4" })))
    await next.save({ path: "Still Reel/x/first.jpg", bytes: 123 })
    const snapshot = await next.resources()
    const summary = [jobs.map(job => job.id), await next.transfers(), snapshot.length, snapshot[0].bytes,
      (await next.published()).revision !== await next.revision()]
    next.close()
    return summary
  })
  assert.deepEqual(result, [[1, 2], [], 41, 123, true])
})
