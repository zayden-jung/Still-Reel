import type { BufferSnapshot } from "./protocol"

/** Count only the continuous duration shared by every track selected for export. */
export function coverage(buffer: BufferSnapshot, duration: number, audio: boolean) {
  const tracks = buffer.tracks.filter(track => audio || track.kind === "video")
  const end = Math.min(duration, ...tracks.map(track => track.end))
  const bytes = tracks.reduce((total, track) => total + track.bytes, 0)
  const atEnd = !buffer.limited && end > 0 && duration - end < 0.12
  const settling = atEnd && tracks.some(track => track.pending)
  return { end, bytes, settling, complete: atEnd && !settling }
}
