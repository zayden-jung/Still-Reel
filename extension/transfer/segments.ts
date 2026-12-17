import type { CompletedSegment, SabrSnapshot, TrackState } from "googlevideo/sabr-stream"
import type { Track } from "googlevideo/utils"
import type { Kind } from "./sources"
import { TransferError } from "./ranges"

export type Segments = Partial<Record<Kind, TrackState>>

// A server response can contain more data than we've durably stored. Only
// checkpoint the exact chunk about to be committed, never the whole parser.
export function checkpoint(track: Track, part: CompletedSegment, previous?: TrackState): TrackState | undefined {
  const { segmentNumber: index, startTimeMs: start, endTimeMs: end, mediaHeader } = part
  const { formatId, mimeType, endTimeTicks, endTimescale, endSegmentNum, targetDurationSec } = track
  const base = { formatId, mimeType, endTimeTicks, endTimescale, endSegmentNum, targetDurationSec }
  if (mediaHeader.isInitializationSegment) {
    if (previous) return
    return { ...base, trackedSegments: [[0, part]] }
  }
  const first = previous?.trackedSegments?.[0]
  if (!first || first[0] !== 0 || !Number.isSafeInteger(index) || index < 1 ||
      !Number.isFinite(start + end) || start < 0 || end <= start) throw new TransferError("missingSegment")
  const prior = previous?.bufferedRangeSummary
  if (prior && index <= prior.endSegmentIndex) return
  const until = prior ? prior.startTimeMs + prior.durationMs : 0
  if (start > until + 120 || (prior && index !== prior.endSegmentIndex + 1)) {
    throw new TransferError("transferInterrupted")
  }
  const from = prior?.startTimeMs ?? start
  return {
    ...base, trackedSegments: [first, [index, part]],
    bufferedRangeSummary: {
      startTimeMs: from, durationMs: end - from,
      startSegmentIndex: prior?.startSegmentIndex ?? index, endSegmentIndex: index,
    },
  }
}

// The protocol needs both selected formats, including a muted export. In
// the absence of a saved track, let it send the initialization again.
export function resumeSegments(saved: Segments, seen: WeakSet<CompletedSegment>): SabrSnapshot | undefined {
  if (!saved.video || !saved.audio) return
  const tracks = [saved.video, saved.audio]
  const ends = tracks.map(t => {
    for (const [, part] of t.trackedSegments ?? []) seen.add(part)
    const range = t.bufferedRangeSummary
    return range ? range.startTimeMs + range.durationMs : 0
  })
  return { tracks, playerTimeMs: Math.min(...ends) }
}
