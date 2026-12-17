import type { BatchTrack, BufferSnapshot, BufferedTrack } from "../buffer"

type Kind = BufferedTrack["kind"]
export type Clip = {
  id: string
  width: number
  height: number
  duration: number
  tracks: { kind: Kind; mime: string }[]
}
export type Checkpoint = {
  key: string
  revision: string
  updated: number
  clip: Clip
  count: number
  bytes: number
  ends: Partial<Record<Kind, number>>
}
export type Progress = { end: number; bytes: number; complete: boolean; estimate?: number }
export type Fragment = Pick<BatchTrack, "kind" | "mime" | "data" | "ranges">

/** Capture the selected track identities and dimensions from one player snapshot. */
export function identify(id: string, video: HTMLVideoElement, snapshot: BufferSnapshot, audio: boolean): Clip {
  const tracks = snapshot.tracks.filter(t => audio || t.kind === "video")
    .map(({ kind, mime }) => ({ kind, mime })).sort((a, b) => a.kind.localeCompare(b.kind))
  return { id, width: video.videoWidth, height: video.videoHeight, duration: video.duration, tracks }
}

/** Identify compatible checkpoints by clip identity, duration, dimensions and selected track MIME types. */
export function keyFor(clip: Clip) {
  const { id, width, height, duration, tracks } = clip
  return JSON.stringify([id, width, height, Math.round(duration * 100), tracks.map(t => [t.kind, t.mime])])
}

/** Report the common continuous prefix across every track required by the clip. */
export function progress(state: Checkpoint): Progress {
  const { clip, ends, bytes } = state
  const end = Math.min(clip.duration, ...clip.tracks.map(t => ends[t.kind] ?? 0))
  return { bytes, end, complete: end > 0 && clip.duration - end < 0.12 }
}

// Only advance through ranges that meet the persisted prefix. An unrelated
// range loaded after a jump cannot stand in for the intervening media.
export function advance(state: Checkpoint, pieces: Fragment[]) {
  const ends = { ...state.ends }
  let bytes = state.bytes
  for (const part of pieces) {
    if (!state.clip.tracks.some(t => t.kind === part.kind && t.mime === part.mime)) throw new TypeError()
    const value = part.data
    if (!(value instanceof Blob) || !value.size) throw new TypeError()
    bytes += value.size
    let end = ends[part.kind] ?? 0
    for (const [from, until] of part.ranges) {
      if (!Number.isFinite(from + until) || from < 0 || until < from || until > state.clip.duration + 1) continue
      if (from <= end + 0.12) end = Math.max(end, until)
    }
    ends[part.kind] = end
  }
  return { ...state, ends, bytes, updated: Date.now(), revision: crypto.randomUUID(), count: state.count + 1 }
}
