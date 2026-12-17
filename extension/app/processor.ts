import { exportTracks, failureKey } from "../exporter"
import { downloadBilibili, downloadPinterest, downloadRanges, downloadSabr, downloadX, TransferError, type Commit, type TransferPlan } from "../transfer"
import type { Failure } from "../i18n"
import { openCheckpoints, type Task } from "../resume"
import { splitX } from "../xmedia"
import { shortEdge, type Dimensions } from "../media"

export type ProcessReport = {
  started?: boolean
  downloaded?: boolean
  status?: number
  retryAfter?: number
  stage?: "packaging" | "converting"
  seconds?: number
  url?: string
  bytes?: number
  silent?: boolean
  quality?: number
  error?: Failure
}

type Work = { token: string; controller: AbortController; result: ProcessReport }
let current: Work | undefined
let timer: ReturnType<typeof setInterval> | undefined
let pulsing = false

function pulse() {
  if (pulsing) return
  pulsing = true
  void chrome.runtime.sendMessage({ type: "still-reel:pulse" }).catch(() => {}).finally(() => { pulsing = false })
}

/** Package the committed checkpoint revision and expose its output URL for the worker to save. */
async function processTask(task: Task, work: Work) {
  const { signal } = work.controller
  try {
    const db = await openCheckpoints()
    const tracks = await db.snapshot(task.key, task.revision!).finally(() => db.close())
    signal.throwIfAborted()
    const media = task.input?.x ?? task.input?.pinterest
    const size = media?.file ?? task.clip
    let resolution: Dimensions | undefined
    const actualOutput = task.input?.mode === "pinterest" ? (value: Dimensions) => { resolution = value } : undefined
    const encode = (audio: boolean) => exportTracks(tracks, task.duration, size, { ...task.selection, audio }, signal, (stage, seconds) => {
      if (stage === "packaging" || stage === "converting") work.result = { stage, seconds }
    }, actualOutput)
    // A poster cannot tell us if the file has sound. Only a single, fully
    // downloaded muxed source can be silent. Never discard a partial audio
    // track, a promised separate rendition, or any other packaging error.
    let silent = false
    const blob = await encode(task.selection.audio).catch(error => {
      signal.throwIfAborted()
      if (!task.selection.audioIfPresent || !task.selection.audio || !media ||
          media.video?.separate || tracks.length !== 1 || failureKey(error) !== "missingTrack") throw error
      silent = true
      return encode(false)
    })
    signal.throwIfAborted()
    work.result = { url: URL.createObjectURL(blob), bytes: blob.size, silent,
      quality: resolution && shortEdge(resolution) }
  } catch (error) {
    if (!signal.aborted) work.result = { error: failureKey(error) }
  } finally {
    if (!signal.aborted) pulse()
  }
}

/** Dispatch the selected transport and pass each piece through the worker's persistence boundary. */
async function downloadTask(task: Task, plan: TransferPlan, work: Work) {
  const signal = work.controller.signal
  const save: Commit = async piece => {
    signal.throwIfAborted()
    const reply = await chrome.runtime.sendMessage({
      type: "still-reel:piece", key: task.key, token: work.token, piece,
    })
    // Backpressure comes from the worker's durable write acknowledgment.
    if (!reply?.saved) {
      work.result = { error: reply?.error ?? "backgroundStopped" }
      throw new Error()
    }
  }
  try {
    if (plan.mode === "x") await downloadX(plan, {
      post: splitX(task.clip.id)?.post,
      duration: task.duration, size: task.selection.resolution ?? task.clip,
      audio: task.audio === true, saved: task.input!.offsets, cursor: task.input!.x,
    }, save, signal)
    else if (plan.mode === "bilibili") await downloadBilibili(plan, task.input!.offsets, save, signal)
    else if (plan.mode === "pinterest") await downloadPinterest(plan, task.selection.audio,
      task.selection.resolution ?? task.clip, task.input!.offsets, task.input!.pinterest, save, signal)
    else if (plan.mode === "sabr") await downloadSabr(plan, task.clip.id, task.duration, task.end,
      task.selection.audio, save, signal, task.input!.segments)
    else await downloadRanges(plan, task.input!.offsets, save, signal)
    // The worker checks the persisted track boundaries first on the next
    // pulse. A finished stream that left a gap must not sit idle forever.
    work.result = { downloaded: true }
  } catch (error) {
    if (!signal.aborted && !work.result.error) {
      work.result = error instanceof TransferError
        ? { error: error.key, status: error.status, retryAfter: error.retryAfter } : { error: "transferInterrupted" }
    }
  } finally {
    if (!signal.aborted) pulse()
  }
}

/** Stop work on the previous attempt and revoke its completed output URL if present. */
function reset() {
  current?.controller.abort()
  if (current?.result.url) URL.revokeObjectURL(current.result.url)
  current = undefined
}

// The service worker may disappear while an encode runs. Polling with the same
// token reattaches to this work and never starts a second encode or download.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "still-reel:processor" || sender.id !== chrome.runtime.id || sender.tab) return
  const task: Task | undefined = message.task
  const started = timer === undefined
  if (message.stop) {
    clearInterval(timer)
    timer = undefined
    reset()
  } else {
    timer ??= setInterval(pulse, 1000)
    if (current?.token !== task?.token) reset()
    if (!current && task?.token && task.stage === "reading" && message.plan) {
      current = { token: task.token, controller: new AbortController(), result: {} }
      void downloadTask(task, message.plan, current)
    } else if (!current && task?.token && task.revision) {
      current = { token: task.token, controller: new AbortController(), result: { stage: "packaging", seconds: 0 } }
      void processTask(task, current)
    }
  }
  respond(current?.result ?? { started })
})
