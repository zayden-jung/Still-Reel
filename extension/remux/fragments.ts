// MSE accepts seek-driven appends in arbitrary order. File demuxers expect
// complete fragments in decode order. Never scan compressed bytes for markers.
export interface Piece {
  start: number
  end: number
  time: number
  /** Offset of the optional MP4 mfhd sequence counter within this piece. */
  sequence?: number
}

export interface Layout {
  header: BlobPart[]
  pieces: Piece[]
  changed?: boolean
}

// Read only the structural headers, even for a large track.
export async function header(blob: Blob, start: number) {
  return new DataView(await blob.slice(start, start + 4096).arrayBuffer())
}

export async function sameBytes(a: Blob, b: Blob, signal: AbortSignal) {
  if (a.size !== b.size) return false
  const step = 65536
  for (let i = 0; i < a.size; i += step) {
    signal.throwIfAborted()
    const x = new Uint8Array(await a.slice(i, i + step).arrayBuffer())
    const y = new Uint8Array(await b.slice(i, i + step).arrayBuffer())
    if (x.some((byte, j) => byte !== y[j])) return false
  }
  return true
}

async function samePiece(blob: Blob, a: Piece, b: Piece, signal: AbortSignal) {
  // Reappending an MP4 fragment can give it a new sequence number. The
  // track headers, decode time, sample table and payload must still match.
  const skip = a.sequence === b.sequence ? a.sequence : undefined
  const data = (p: Piece) => skip === undefined ? blob.slice(p.start, p.end) :
    new Blob([blob.slice(p.start, p.start + skip), blob.slice(p.start + skip + 4, p.end)])
  return sameBytes(data(a), data(b), signal)
}

export async function assemble(blob: Blob, layout: Layout | undefined, signal: AbortSignal) {
  if (!layout || (!layout.changed && layout.pieces.every((p, i, all) => !i || p.time > all[i - 1].time))) {
    return blob
  }
  const parts = [...layout.header]
  let previous: Piece | undefined
  for (const piece of layout.pieces.sort((a, b) => a.time - b.time)) {
    const slice = blob.slice(piece.start, piece.end)
    if (previous && previous.time === piece.time) {
      // Never silently choose between different renditions of the same fragment.
      if (!await samePiece(blob, previous, piece, signal)) throw new RangeError()
      continue
    }
    parts.push(slice)
    previous = piece
  }
  return new Blob(parts, { type: blob.type })
}
