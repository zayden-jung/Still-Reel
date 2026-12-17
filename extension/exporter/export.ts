import type { Target } from "mediabunny"
import { coverage, readBuffer } from "../buffer"
import { blobTarget, destination, download, filename, SaveError, type DownloadRoute } from "../files"
import { audioRate, checkVideo, convert, MediaError, resolutions, shortEdge, videoRate, type Dimensions } from "../media"
import { canCopyPlaylist, convertSections, joinRuns, prepareTracks, remux, RemuxError, storedVideoSize, type Prepared } from "../remux"
import type { SavedTrack } from "../resume"
import { downloadPlan } from "./inspection"
import { assertCurrent, BufferError, prepare } from "./prepare"
import type { NamedSource, Progress, Selection } from "./types"
import { readVariant } from "./variant"

// Shared by the ordinary page export and the extension's offscreen processor.
// No player state is needed once the original tracks are safely stored.
async function writeVideo(
  prepared: Prepared, plan: ReturnType<typeof downloadPlan>, duration: number, current: Dimensions,
  target: Target, signal: AbortSignal, update?: Progress, check?: () => void,
) {
  const { options } = plan
  // Independent presentation origins require decoding and rebuilding the timeline.
  if (prepared.starts || (check && prepared.tracks.some(group => group.length > 1))) {
    check?.()
    update?.("converting", 0)
    await convertSections(prepared, {
      duration, format: options.format, resolution: options.resolution,
      videoRate: videoRate(options), audioRate: options.audio ? audioRate : undefined,
    }, target, signal, seconds => update?.("converting", seconds))
    check?.()
    signal.throwIfAborted()
    return
  }
  const format = plan.convert ? (plan.webm ? "webm" : "mp4") : options.format
  const intermediate = plan.convert ? blobTarget(format) : undefined
  const size = await remux(prepared, { format, duration, audio: options.audio },
    intermediate?.target ?? target, signal, seconds => update?.("packaging", seconds))
  check?.()
  if (Math.abs(shortEdge(size) - shortEdge(current)) > 1) throw new MediaError("changed")
  if (intermediate) {
    const input = intermediate.finish()
    if (!input.size) throw new SaveError("empty")
    update?.("converting", 0)
    await convert(input, options, target, signal, seconds => update?.("converting", seconds))
    check?.()
  }
  signal.throwIfAborted()
}

/** Assemble tracks already persisted by a background job and report the actual output dimensions. */
export async function exportTracks(
  tracks: SavedTrack[], duration: number, current: Dimensions,
  selection: Selection, signal: AbortSignal, update?: Progress,
  actualOutput?: (resolution: Dimensions) => void,
) {
  const output = blobTarget(selection.format)
  try {
    const buffer = { tracks: tracks.map(({ kind, runs }) => ({
      mime: runs[0]?.type ?? "", kind, end: duration, bytes: runs.reduce((sum, run) => sum + run.size, 0),
    })) }
    let prepared: Prepared
    // Timeline-based runs need a start time for every track run before conversion.
    if (tracks.some(t => t.starts)) {
      if (!tracks.every(t => t.starts && t.starts.length === t.runs.length)) throw new RemuxError("resumeMismatch")
      prepared = { tracks: tracks.map(t => t.runs), starts: tracks.map(t => t.starts!) }
    } else {
      const blobs = await Promise.all(tracks.map(track => joinRuns(track.runs, signal)))
      prepared = await prepareTracks(blobs, signal)
    }
    if (actualOutput) {
      // Preserve the requested short edge as a ceiling and use the
      // track's own aspect ratio even when the page reports a different one.
      const requested = shortEdge(selection.resolution ?? current)
      current = await storedVideoSize(prepared, signal)
      const source = shortEdge(current)
      const resolution = requested >= source ? current
        : resolutions(current, [requested]).find(size => shortEdge(size) === requested)!
      selection = { ...selection, resolution }
      actualOutput(resolution)
    }
    const plan = downloadPlan(buffer, duration, current, selection)
    // A continuous fragmented MP4 playlist can use the direct-copy path after validation.
    if (prepared.starts && !plan.convert && !tracks.some(t => t.transport) && await canCopyPlaylist(prepared, current, signal)) {
      prepared = { tracks: prepared.tracks }
    }
    await writeVideo(prepared, plan, duration, current, output.target, signal, update)
    const file = output.finish()
    if (!file.size) throw new SaveError("empty")
    return file
  } finally {
    output.clear()
  }
}

/** Save media from a page after checking that the source still matches the user's selection. */
export async function exportVideo(
  source: NamedSource,
  options: Selection,
  labels: { brand: string; silent: string },
  signal: AbortSignal,
  update?: Progress,
  route?: DownloadRoute,
) {
  signal.throwIfAborted()
  checkVideo(source)
  const { video } = source
  const url = video.currentSrc
  const buffer = readBuffer(video)
  const current = { width: video.videoWidth, height: video.videoHeight }
  const duration = video.duration
  let plan = buffer && downloadPlan(buffer, duration, current, options)
  const resolution = options.resolution ?? current
  const edge = shortEdge(resolution)
  const suffix = edge + "p" + (options.audio ? "" : " - " + labels.silent)
  const name = filename(source.title, suffix, options.format, labels.brand)
  const read = options.allowLoading === false ? undefined : source.mp4For?.(resolution)
  const check = () => assertCurrent(source, url)
  const snapshot = async () => {
    const blobs = await prepare(source, options.audio, false, signal, () => {})
    return prepareTracks(blobs, signal)
  }
  let prepared: Prepared | undefined
  if (read) {
    // A complete, single-configuration cache already has everything needed.
    // Prefer an exact MP4 to re-encoding a mixed stream or seeking for gaps.
    if (plan?.complete) {
      try {
        prepared = await snapshot()
      } catch (error) {
        if (!(error instanceof RemuxError)) throw error
      }
    }
    if (!prepared || prepared.tracks.some(group => group.length > 1)) {
      check()
      const result = await readVariant(read, { ...options, resolution }, duration, signal, update, !!prepared)
      check()
      signal.throwIfAborted()
      if (result) {
        update?.("saving", duration)
        return download(result, name, route)
      }
      if (!prepared) {
        // The player might have finished buffering during the request. Never
        // seek behind the user's back after an unsuccessful file request.
        const latest = readBuffer(video)
        if (!latest || !coverage(latest, duration, options.audio).complete) throw new BufferError("sourceUnavailable")
        plan = downloadPlan(latest, duration, current, options)
        prepared = await snapshot()
      }
    }
  }
  if (!plan) throw new BufferError("bufferLost")
  const file = await destination(name, options.format, plan.estimate ?? plan.bytes, route, !!read)
  try {
    assertCurrent(source, url)
    const report = (seconds: number, waiting: boolean) => update?.(waiting ? "stalled" : "loading", seconds)
    if (!prepared) {
      const blobs = await prepare(source, options.audio, !source.xMedia && (options.allowLoading ?? true), signal, report)
      prepared = await prepareTracks(blobs, signal)
    }
    if (edge > shortEdge(current) + 1 && !prepared.tracks.some(group => group.length > 1)) {
      throw new MediaError("lowSource")
    }
    assertCurrent(source, url)
    update?.("packaging", 0)
    await writeVideo(prepared, plan, duration, current, file.target, signal, update, check)
    update?.("saving", duration)
    signal.throwIfAborted()
    return await file.save()
  } catch (error) {
    await file.discard()
    throw error
  }
}
