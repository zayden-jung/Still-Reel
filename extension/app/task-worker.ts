import type { Failure } from "../i18n"
import { disconnected, progress, running, stallTimeout, type Action, type Task } from "../resume"
import { expired, mediaURL, type Piece } from "../transfer"
import { processor, release } from "./offscreen"
import { setBiliReferrer } from "./bilibili-referrer"
import { binding, fingerprint, forget, refresh, store, withOutputQuality } from "./task-store"

export type Handoff = (task: Task, url: string) => Promise<number>

export const alarm = "still-reel:check-queue"
let armed: boolean | undefined
async function watchQueue(active: boolean) {
  if (armed === active) return
  if (!active) await chrome.alarms.clear(alarm)
  else if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm, { periodInMinutes: 1 })
  armed = active
}

export function fault(error: unknown): Failure {
  return error instanceof DOMException && (error.name === "QuotaExceededError" || error.name === "UnknownError")
    ? "checkpointFull" : "backgroundStopped"
}

/** Try a matching replacement address before applying the task's retry or failure policy. */
async function interrupted(task: Task, reason: Failure, httpStatus?: number, retryAfter?: number) {
  const db = await store()
  if ((reason === "linkExpired" || reason === "accessDenied" || reason === "sourceRefresh" ||
      reason === "sourceUnavailable") && await refresh(task)) {
    return db.write({ ...task, stage: "queued", refreshed: true, token: undefined, error: undefined })
  }
  await db.write(disconnected({ ...task, httpStatus }, reason, Date.now(), retryAfter))
}

// The offscreen transfer cannot advance a superseded attempt. Acknowledge
// a byte offset only after the segment and its cursor commit together.
export async function append(key: string, token: string, piece: Piece) {
  const db = await store()
  const task = (await db.tasks()).find(t => t.key === key && t.token === token && t.stage === "reading")
  const track = task?.clip.tracks.find(t => t.kind === piece.kind)
  if (!task?.input || !track || !(piece.data instanceof Blob) || !piece.data.size) return { error: "backgroundStopped" }
  const { kind, state, data } = piece
  const { mode, offsets } = task.input
  const old = offsets[kind]
  let run: string = mode
  if (mode === "x" || mode === "pinterest") {
    const cursor = task.input[mode] ??= {}
    if (!piece.x) return { error: "invalidResponse" }
    if ("file" in piece.x) {
      if (cursor.video || cursor.audio || kind !== "video" || !state ||
          (cursor.file && cursor.file.path !== piece.x.file.path)) return { error: "changedFile" }
      cursor.file = piece.x.file
    } else {
      const { section } = piece.x
      const previous = cursor[kind]
      if (state || cursor.file || !piece.range || previous?.done || section.end <= (previous?.end ?? 0) ||
          piece.start > (previous?.end ?? 0) + 0.04 || section.run > piece.start ||
          (cursor.video && cursor.video.separate !== section.separate)) return { error: "missingSegment" }
      if (!cursor.video && section.separate && !task.clip.tracks.some(t => t.kind === "audio")) {
        task.clip.tracks.push({ kind: "audio", mime: "audio/mp4" })
      }
      cursor[kind] = section
      run = (section.transport ? "ts:" : "hls:") + section.run + ":" + section.group
    }
  }
  // Byte-based transports must continue at the exact stored offset.
  const ranged = mode === "ranges" || mode === "bilibili" || ((mode === "x" || mode === "pinterest") && state)
  if (ranged && (!state || old?.done || piece.start !== (old?.offset ?? 0) ||
      state.offset !== piece.start + data.size || (state.done && state.offset !== state.total) ||
      (old?.total && old.total !== state.total))) return { error: "invalidResponse" }
  if (mode === "sabr") {
    if (!piece.segment || state) return { error: "missingSegment" }
    task.input.segments = { ...task.input.segments, [kind]: piece.segment }
  }
  if (state) offsets[kind] = state
  const totals = task.clip.tracks.map(t => offsets[t.kind]?.total)
  if (totals.every(Boolean)) task.estimate = totals.reduce<number>((sum, n) => sum + n!, 0)
  const until: [number, number][] = state?.done ? [[0, task.duration]] : piece.range ? [piece.range] : []
  await db.append(task.clip, run, task.revision,
    [{ kind, data, mime: track.mime, ranges: until }], task)
  return { saved: true }
}

/** Record the saving stage and hand a validated source or packaged blob to Chrome Downloads. */
async function startFile(task: Task, url: string, handoff: Handoff) {
  const db = await store()
  const saving: Task = { ...task, stage: "saving", url: task.input?.mode === "file" ? undefined : url }
  await db.write(saving)
  try {
    const downloadId = await handoff(saving, url)
    await db.write({ ...saving, downloadId })
  } catch { await interrupted(saving, "permission") }
}

/** Start packaging once and poll the same processor token until the output is available. */
async function packageTracks(task: Task, handoff: Handoff) {
  const db = await store()
  if (task.stage !== "packaging" && task.stage !== "converting") {
    task = { ...task, token: crypto.randomUUID(), stage: "packaging", processed: 0, error: undefined, retryAt: undefined }
    await db.write(task)
  }
  const result = await processor(task)
  if (result.error) return interrupted(task, result.error)
  if (result.url) {
    if (!result.url.startsWith("blob:" + chrome.runtime.getURL("")) || !result.bytes) return interrupted(task, "empty")
    const output = await withOutputQuality({ ...task, audio: result.silent ? false : task.audio,
      bytes: result.bytes, estimate: result.bytes }, result.quality)
    return startFile(output, result.url, handoff)
  }
  if (result.stage && (result.stage !== task.stage || result.seconds !== task.processed)) {
    await db.write({ ...task, stage: result.stage, processed: result.seconds })
  }
}

async function transfer(task: Task) {
  if (task.downloadId === undefined) return
  const [file] = await chrome.downloads.search({ id: task.downloadId })
  if (!file || file.incognito) return
  if (task.input?.mode === "file" ? file.byExtensionId === chrome.runtime.id : file.url === task.url) return file
}

/** Reconcile the Chrome download with its task and discard checkpoints after confirmed completion. */
async function finish(task: Task) {
  const file = await transfer(task)
  const db = await store()
  if (task.input?.mode === "file" && file?.state === "interrupted" && file.canResume &&
      file.error?.startsWith("NETWORK_")) {
    return interrupted({ ...task, bytes: file.bytesReceived }, "transferInterrupted")
  }
  if (file?.state === "in_progress") {
    if (task.input?.mode === "file" && file.paused) {
      return db.write({ ...task, stage: "paused", token: undefined, bytes: file.bytesReceived })
    }
    if (task.input?.mode === "file" && task.bytes !== file.bytesReceived) {
      await db.write({ ...task, bytes: file.bytesReceived, attempts: 0, estimate: file.totalBytes > 0 ? file.totalBytes : task.estimate })
    }
    return
  }
  if (!file || file.state !== "complete") return interrupted(task, "permission")
  const bytes = file.fileSize > 0 ? file.fileSize : task.bytes
  await db.write({
    ...task, stage: "completed", token: undefined, url: undefined, downloadId: undefined, input: undefined,
    name: file.filename.split(/[\\/]/).at(-1), end: task.duration, bytes, estimate: bytes,
  }, "discard")
  await forget(task.key)
}

/** Advance the active task, or start the oldest eligible queued task if the processor is idle. */
export async function pump(handoff: Handoff) {
  const db = await store()
  const active = (await db.tasks()).filter(t => running(t.stage)).sort((a, b) => a.created - b.created)
  await watchQueue(active.length > 0).catch(() => { armed = undefined })
  let task = active.find(t => t.stage !== "queued" && t.stage !== "retrying") ??
    active.find(t => t.stage === "queued" || (t.retryAt ?? 0) <= Date.now())
  if (task?.input?.mode !== "bilibili" || (task.stage !== "queued" && task.stage !== "reading" && task.stage !== "retrying")) {
    await setBiliReferrer(false).catch(() => {})
  }
  if (!active.length) return release("queue")
  if (!task) { await processor(); return }
  try {
    if (task.stage === "saving") return await finish(task)
    if (task.stage === "retrying" && task.input?.mode === "file" && task.downloadId !== undefined) {
      const file = await transfer(task)
      if (file?.state === "complete") return await finish(task)
      if (!file?.canResume) return await interrupted(task, "permission")
      if (navigator.onLine === false) return
      await chrome.downloads.resume(file.id)
      return await db.write({ ...task, stage: "saving", error: undefined, retryAt: undefined })
    }
    // A complete checkpoint can be packaged even after its source address disappears.
    const head = task.revision && await db.find(task.key)
    const segments = task.input?.x ?? task.input?.pinterest
    const allSegments = !segments?.video || (segments.video.done && (!segments.video.separate || segments.audio?.done))
    if (head && allSegments && progress(head).complete) return await packageTracks(task, handoff)
    const entry = await binding(task.key)
    if (!task.input || !entry || fingerprint(entry.plan, task.selection, task.clip.id) !== task.input.identity) {
      return await interrupted(task, "sourceRefresh")
    }
    // A fresh attempt token fences off late chunks from earlier attempts.
    if (task.stage !== "reading") {
      await processor()
      if (navigator.onLine === false) return
      task = { ...task, stage: "reading", token: crypto.randomUUID(), advanced: Date.now(), httpStatus: undefined,
        sourceKind: "session" in entry.plan ? entry.plan.session?.source : undefined,
        error: undefined, retryAt: undefined }
      await db.write(task)
    }
    if (entry.plan.mode === "file") {
      if (expired(mediaURL(entry.plan.video.url)!)) return await interrupted(task, "linkExpired")
      return await startFile(task, entry.plan.video.url!, handoff)
    }
    if (entry.plan.mode === "bilibili") await setBiliReferrer(true)
    const result = await processor(task, entry.plan)
    if (result.error) return await interrupted(task, result.error, result.status, result.retryAfter)
    if (result.downloaded) return await interrupted(task, "transferInterrupted")
    if (Date.now() - task.advanced > stallTimeout) await interrupted(task, "loadStalled")
  } catch (error) { await interrupted(task, fault(error)) }
}

/** Apply a user action to the task, its checkpoints and any associated Chrome download. */
export async function changeTask(task: Task, op: Action) {
  const db = await store()
  if (op === "remove" || op === "pause") {
    if (op === "pause" && !running(task.stage)) return
    if (task.downloadId !== undefined) {
      const file = await transfer(task)
      if (file?.state === "complete" && op === "pause") return finish(task)
      if (file?.state === "in_progress") {
        if (op === "pause" && task.input?.mode === "file") {
          if (!file.paused) await chrome.downloads.pause(file.id)
          return db.write({ ...task, stage: "paused", token: undefined, bytes: file.bytesReceived })
        }
        await chrome.downloads.cancel(file.id)
      }
    }
    await db.write({ ...task, stage: "paused", token: undefined, retryAt: undefined, url: undefined,
      downloadId: undefined, error: undefined }, op === "remove" ? "remove" : "keep")
    if (op === "remove") await forget(task.key)
  } else if (task.stage === "paused" || task.stage === "failed") {
    if (op === "resume" && task.input?.mode === "file" && task.downloadId !== undefined) {
      const file = await transfer(task)
      if (file?.canResume || file?.paused) {
        await chrome.downloads.resume(file.id)
        return db.write({ ...task, stage: "saving", error: undefined })
      }
    }
    const next: Task = { ...task, stage: "queued", processed: undefined, error: undefined, httpStatus: undefined, attempts: 0,
      refreshed: false, url: undefined, downloadId: undefined, retryAt: undefined, token: undefined }
    if (task.input && (task.stage === "failed" || op === "restart")) await refresh(next)
    if (op === "restart") {
      if (next.input) next.input = { ...next.input, offsets: {}, segments: undefined, x: undefined, pinterest: undefined }
      if (next.input?.mode === "x" || next.input?.mode === "pinterest") {
        next.clip = { ...next.clip, tracks: [{ kind: "video", mime: "video/mp4" }] }
        next.estimate = undefined
      }
      await db.write({ ...next, end: 0, bytes: 0 }, "discard")
    } else await db.write(next)
  }
}
