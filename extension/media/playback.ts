import { shortEdge, type Dimensions, type ExportOptions } from "./options"

export type Stage = "preparing" | "switching" | "recording" | "waiting" | "saving"
export type Progress = (stage: Stage, seconds: number) => void
export type ReadMp4 = (signal: AbortSignal, received: (bytes: number, total: number) => void) => Promise<Blob>

export interface Source {
  video: HTMLVideoElement
  mp4For?: (size: Dimensions) => ReadMp4 | undefined
  xMedia?: () => import("../xmedia").XMedia | undefined
  isCurrent?: () => boolean
  isAd?: () => boolean
  available?: number[]
  selectQuality?: (shortEdge: number) => void
}

export type Failure = "encode" | "protected" | "unsupported" | "capture" | "ad" | "notReady" | "live"
  | "quality" | "rewind" | "startMissing" | "lowSource" | "missingTrack"
  | "playback" | "changed" | "seek" | "rate" | "incomplete"

export class MediaError extends Error {
  constructor(readonly key: Failure) {
    super(key)
  }
}

export function streamOf(video: HTMLVideoElement) {
  if (video.mediaKeys) throw new MediaError("protected")
  const media = video as HTMLVideoElement & { captureStream?: () => MediaStream }
  if (!media.captureStream) throw new MediaError("unsupported")
  try {
    return media.captureStream()
  } catch {
    throw new MediaError("capture")
  }
}

export function hasAudio(video: HTMLVideoElement) {
  const stream = streamOf(video)
  const available = stream.getAudioTracks().length > 0
  stream.getTracks().forEach(track => track.stop())
  return available
}

/** Reject a stale, protected or incomplete player source before page-based export begins. */
export function checkVideo(source: Source) {
  const { video } = source
  if (source.isCurrent && !source.isCurrent()) throw new MediaError("changed")
  if (source.isAd?.()) throw new MediaError("ad")
  if (video.mediaKeys) throw new MediaError("protected")
  if (video.error) throw new MediaError("playback")
  if (!video.videoWidth || !video.duration || video.readyState < 1) {
    throw new MediaError("notReady")
  }
  if (!Number.isFinite(video.duration)) throw new MediaError("live")
}

function waitFor(ready: () => boolean, signal: AbortSignal, error: Failure) {
  return new Promise<void>((resolve, reject) => {
    const start = performance.now()
    function check() {
      if (signal.aborted) reject(signal.reason)
      else if (ready()) resolve()
      else if (performance.now() - start > 15_000) reject(new MediaError(error))
      else setTimeout(check, 80)
    }
    check()
  })
}

export async function rewind(source: Source, options: ExportOptions, signal: AbortSignal, update: Progress) {
  const { video, selectQuality } = source
  const edge = shortEdge(options.resolution)
  const sourceEdge = () => Math.min(video.videoWidth, video.videoHeight)
  if (selectQuality && sourceEdge() < edge) {
    update("switching", 0)
    selectQuality(edge)
    void video.play().catch(() => {})
    await waitFor(() => sourceEdge() === edge, signal, "quality")
  }
  video.pause()
  video.currentTime = 0
  await waitFor(() => !video.seeking && video.readyState >= 2, signal, "rewind")
  if (video.currentTime > 0.25) throw new MediaError("startMissing")
  if (sourceEdge() + 1 < edge) throw new MediaError("lowSource")
}
