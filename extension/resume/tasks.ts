import type { Offsets, TransferPlan, Segments, SourceKind, XCursor } from "../transfer"
import type { Selection } from "../exporter"
import type { Failure } from "../i18n"
import type { Origin } from "../library"
import type { Clip, Progress } from "./checkpoint"

export type Stage = "queued" | "reading" | "retrying" | "packaging" | "converting" | "saving" |
  "paused" | "failed" | "completed"

export type TaskInfo = {
  key: string
  title: string
  created: number
  stage: Stage
  error?: Failure
  httpStatus?: number
  mode?: TransferPlan["mode"]
  sourceKind?: SourceKind
  end: number
  bytes: number
  estimate?: number
  processed?: number
  retryAt?: number
  duration: number
  format: string
  quality?: number
  preset?: Selection["preset"]
  audio?: boolean
  site: string
  sourceUrl: string | null
  name?: string
}

export type Task = TaskInfo & {
  clip: Clip
  selection: Selection
  origin: Origin
  folder: string
  attempts: number
  advanced: number
  revision?: string
  // A new attempt gets a new token. Late replies from an old tab or encoder
  // must never append to a newer attempt, including after pause and resume.
  token?: string
  downloadId?: number
  url?: string
  input?: { mode: TransferPlan["mode"]; identity: string; offsets: Offsets; segments?: Segments; x?: XCursor; pinterest?: XCursor }
  refreshed?: boolean
}

export type Action = "pause" | "resume" | "remove" | "restart"

export function running(stage: Stage) {
  return stage !== "paused" && stage !== "failed" && stage !== "completed"
}

/** Return the presentation fields that a watch panel or the download manager may display. */
export function publicInfo(task: Task): TaskInfo {
  const { key, title, created, stage, error, end, bytes, estimate, processed, retryAt,
    duration, format, quality, audio, site, sourceUrl, name } = task
  // Older tasks labeled every HTTP refusal as an expired address.
  const refused = error === "linkExpired" && !task.sourceKind && (task.httpStatus === 401 || task.httpStatus === 403)
  return { key, title, created, stage, error: refused ? "accessDenied" : error, mode: task.input?.mode,
    httpStatus: task.httpStatus, sourceKind: task.sourceKind, preset: task.selection?.preset,
    end, bytes, estimate, processed, retryAt,
    duration, format, quality, audio, site, sourceUrl, name }
}

// Ignore duplicate bytes, playhead motion and isolated buffered islands. Only
// new continuous media on all selected tracks resets the reconnect budget.
export function received(task: Task, status: Progress, revision: string, now: number): Task {
  const { end, bytes } = status
  const mode = task.input?.mode
  const advances = end > task.end ||
    ((mode === "ranges" || mode === "x" || mode === "bilibili" || mode === "pinterest") && bytes > task.bytes)
  return {
    ...task, revision, end, bytes,
    advanced: advances ? now : task.advanced,
    attempts: advances ? 0 : task.attempts,
    refreshed: advances ? false : task.refreshed,
    estimate: status.complete ? bytes : task.estimate ?? (end > 0 ? Math.round(bytes * task.duration / end) : undefined),
  }
}

export const stallTimeout = 45_000
const delays = [10_000, 30_000, 90_000]

/** Schedule a bounded retry for transient failures and honor the server's earliest retry time. */
export function disconnected(task: Task, reason: Failure, now: number, retryAfter?: number): Task {
  const delay = delays[task.attempts]
  const retry = delay !== undefined &&
    (reason === "backgroundStopped" || reason === "transferInterrupted" || reason === "loadStalled")
  return {
    ...task, token: undefined, stage: retry ? "retrying" : "failed", error: reason,
    retryAt: retry ? Math.max(now + delay, retryAfter ?? 0) : undefined, attempts: task.attempts + Number(retry),
  }
}

// The panel and manager share the durable input progress. Hold the final
// percent until packaging has produced a file for Chrome. A transfer that
// Chrome owns from the outset reports its actual native byte count.
export function fraction(task: TaskInfo) {
  if (task.stage === "completed") return 1
  if (task.stage === "saving" && (task.site === "youtube" || task.mode === "x" || task.mode === "bilibili" || task.mode === "pinterest") &&
      task.mode !== "file") return 1
  if ((task.mode === "x" || task.mode === "pinterest") && task.end && task.duration) return Math.min(0.999, task.end / task.duration)
  const loaded = task.estimate && (task.mode || !task.end)
    ? task.bytes / task.estimate : task.duration ? task.end / task.duration : 0
  return Math.max(0, Math.min(0.999, loaded))
}

/** Compare clip identity and track formats before a stored checkpoint can be reused. */
export function compatible(first: Clip, next: Clip) {
  return first.id === next.id && Math.abs(first.duration - next.duration) < 0.25 &&
    first.width === next.width && first.height === next.height && first.tracks.length === next.tracks.length &&
    first.tracks.every(a => next.tracks.some(b => a.kind === b.kind &&
      a.mime.toLowerCase().replaceAll(/\s+/g, "") === b.mime.toLowerCase().replaceAll(/\s+/g, "")))
}
