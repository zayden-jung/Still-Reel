import { coverage, readBuffer } from "../buffer"
import { checkVideo, MediaError, type Source } from "../media"

export class BufferError extends Error {
  constructor(readonly key: "bufferLost" | "loadStalled" | "needsLoad" | "backgroundStopped" |
    "checkpointFull" | "resumeMismatch" | "backgroundUnsupported" | "collectionBusy" | "sourceUnavailable" |
    "xSourceMissing" | "xResolutionMissing" | "xLookupEmpty" | "accessDenied" | "transferInterrupted" |
    "notMedia" | "missingSegment" | "sourceRejected" | "wrongRange") {
    super(key)
  }
}

export function assertCurrent(source: Source, url: string) {
  const { video } = source
  if (source.isCurrent?.() === false) throw new MediaError("changed")
  if (video.mediaKeys) throw new MediaError("protected")
  if (source.isAd?.()) throw new MediaError("ad")
  if (!video.currentSrc || video.error || video.readyState < 1 || !Number.isFinite(video.duration)) {
    throw new MediaError("playback")
  }
  if (video.currentSrc !== url) throw new MediaError("changed")
}

// Some players prefetch near the end of the current range. Others wait until
// the playhead reaches the next segment. Make at most one attempt per position.
const seekDelay = 4_000
const showWaiting = 12_000
const giveUp = 60_000

export async function prepare(
  source: Source,
  audio: boolean,
  allowLoading: boolean,
  signal: AbortSignal,
  onLoad: (seconds: number, waiting: boolean) => void,
) {
  checkVideo(source)
  const { video } = source
  const url = video.currentSrc
  const position = video.currentTime
  const paused = video.paused
  let moved = false
  let frontier = -1
  let lastChange = performance.now()
  let approached = false
  let requestedNext = false
  let waiting = false
  try {
    while (true) {
      signal.throwIfAborted()
      assertCurrent(source, url)
      const current = readBuffer(video)
      if (!current) throw new BufferError("bufferLost")
      const { end, complete, settling } = coverage(current, video.duration, audio)
      if (complete) {
        const snapshot = readBuffer(video, true)
        if (!snapshot || !coverage(snapshot, video.duration, audio).complete) throw new BufferError("bufferLost")
        return snapshot.tracks.filter(track => audio || track.kind === "video").map(track => track.data!)
      }
      if (!allowLoading && !settling) throw new BufferError("needsLoad")
      if (end > frontier + 0.1) {
        frontier = end
        lastChange = performance.now()
        approached = false
        requestedNext = false
        waiting = false
        onLoad(end, false)
      }
      const idle = performance.now() - lastChange
      if (idle >= giveUp) throw new BufferError("loadStalled")
      if (!waiting && idle >= showWaiting) {
        waiting = true
        onLoad(end, true)
      }
      if (!settling && !video.seeking && (!approached || (!requestedNext && idle >= seekDelay))) {
        requestedNext = approached
        approached = true
        // Revisit the start if the user first opened the video in the middle.
        const target = requestedNext && end > 0 ? end + 0.05 : Math.max(0, end - 0.35)
        if (Math.abs(target - video.currentTime) > 0.02) {
          moved = true
          video.pause()
          video.currentTime = target
        }
      }
      await new Promise(resolve => setTimeout(resolve, 180))
    }
  } finally {
    if (moved && video.currentSrc === url && video.readyState >= 1 && !video.error && !video.mediaKeys &&
        source.isCurrent?.() !== false && !source.isAd?.()) {
      video.currentTime = position
      if (paused) video.pause()
      else void video.play().catch(() => {})
    }
  }
}
