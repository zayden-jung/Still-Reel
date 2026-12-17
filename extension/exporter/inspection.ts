import { coverage, readBuffer, type BufferSnapshot } from "../buffer"
import { checkVideo, estimateBytes, hasAudio, MediaError, resolutions, shortEdge,
  type Dimensions, type ExportOptions } from "../media"
import { failureKey } from "./errors"
import type { Metadata, NamedSource, Selection } from "./types"

/** Describe the available prefix and whether its selected tracks can be copied into WebM. */
export function fastStatus(snapshot: BufferSnapshot, duration: number, audio: boolean) {
  const state = coverage(snapshot, duration, audio)
  const tracks = snapshot.tracks.filter(track => audio || track.kind === "video")
  const webm = tracks.every(track => track.kind === "video"
    ? /vp0?8|vp0?9|av01|video\/webm/i.test(track.mime) && !(audio && /mp4a/i.test(track.mime))
    : /opus|vorbis|audio\/webm/i.test(track.mime))
  return { ...state, webm }
}

// The UI and the actual export use the same decision and size estimate.
export function downloadPlan(buffer: BufferSnapshot, duration: number, current: Dimensions, choice: Selection) {
  const status = fastStatus(buffer, duration, choice.audio)
  const resolution = choice.resolution ?? current
  const resize = Math.abs(resolution.width - current.width) > 1 || Math.abs(resolution.height - current.height) > 1
  const convert = resize || Boolean(choice.preset) || (choice.format === "webm" && !status.webm)
  const options: ExportOptions = { ...choice, resolution, preset: choice.preset ?? "standard" }
  const estimate = convert ? estimateBytes(options, duration)
    : status.complete ? status.bytes : status.end > 0 ? Math.round(status.bytes * duration / status.end) : undefined
  return { ...status, convert, estimate, options }
}

/** Prefer site-supplied options when they still describe the same video as the player. */
export function inspect(source: NamedSource | undefined, metadata?: Metadata) {
  try {
    if (!source) throw new MediaError("notReady")
    const { video } = source
    if (metadata?.sizes.length && !video.mediaKeys && !source.isAd?.() && source.isCurrent?.() !== false) {
      const resolution = metadata.sizes[0]
      const sizes = resolutions(resolution, metadata.sizes.map(shortEdge))
      return { source, sizes, resolution, sound: metadata.sound, duration: metadata.duration, buffer: readBuffer(video) }
    }
    checkVideo(source)
    const current = { width: video.videoWidth, height: video.videoHeight }
    const sizes = resolutions(current)
    const resolution = sizes.find(size => shortEdge(size) === shortEdge(current)) ?? sizes[0]
    const buffer = readBuffer(video)
    const sound = buffer?.tracks.some(track => track.kind === "audio") || hasAudio(video)
    return { source, sizes, resolution, sound, duration: video.duration, buffer }
  } catch (error) {
    return { error: failureKey(error) }
  }
}

export type Media = Extract<ReturnType<typeof inspect>, { source: object }>
