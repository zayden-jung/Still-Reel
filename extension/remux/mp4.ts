import { header, sameBytes, type Layout, type Piece } from "./fragments"

// Read one MSE track only. Fragments using absolute offsets cannot be moved.
function decodeTime(view: DataView, size: number) {
  let time: number | undefined
  let sequence: number | undefined
  let relative = false
  let found = false
  for (let pos = 8; pos + 8 <= size;) {
    if (pos + 8 > view.byteLength) return
    const bytes = view.getUint32(pos)
    if (bytes < 8 || pos + bytes > size) return
    const box = view.getUint32(pos + 4)
    if (box === 0x6d666864 && bytes === 16 && pos + 16 <= view.byteLength &&
        view.getUint32(pos + 8) === 0) sequence = pos + 12 // mfhd
    if (box === 0x74726166) { // traf
      // A multiplexed fragment has a traf per track. Use the first decode
      // clock for ordering and require relative offsets on every track.
      const first = !found
      found = true
      for (let i = pos + 8; i + 8 <= pos + bytes;) {
        if (i + 8 > view.byteLength) return
        const length = view.getUint32(i)
        if (length < 8 || i + length > pos + bytes) return
        const type = view.getUint32(i + 4)
        if (type === 0x74666864 && length >= 16) { // tfhd
          if (i + 12 > view.byteLength) return
          if ((view.getUint32(i + 8) & 1) !== 0) return
          relative = true
        } else if (type === 0x74666474 && length >= 16 && first) { // tfdt
          if (i + 16 > view.byteLength) return
          const version = view.getUint8(i + 8)
          if (version === 0) time = view.getUint32(i + 12)
          else if (version === 1 && length >= 20 && i + 20 <= view.byteLength) {
            time = Number(view.getBigUint64(i + 12))
          }
        }
        i += length
      }
    }
    pos += bytes
  }
  return relative && time !== undefined && Number.isSafeInteger(time) ? { time, sequence } : undefined
}

// A player may receive a fresh init section for the same rendition. Compare
// the whole movie box except creation and modification times, never duration,
// track IDs, timescales, sample descriptions, edit lists or decoder settings.
async function movieIdentity(movie: Blob) {
  const bytes = new Uint8Array(await movie.arrayBuffer())
  const view = new DataView(bytes.buffer)
  function visit(start: number, end: number, depth: number) {
    for (let p = start; p + 8 <= end;) {
      const size = view.getUint32(p)
      if (size < 8 || p + size > end) return
      const type = view.getUint32(p + 4)
      if ((depth === 0 && type === 0x7472616b) || (depth === 1 && type === 0x6d646961)) { // trak, mdia
        visit(p + 8, p + size, depth + 1)
      } else if (type === [0x6d766864, 0x746b6864, 0x6d646864][depth] && size >= 32) { // mvhd, tkhd, mdhd
        const version = view.getUint8(p + 8)
        if (version === 0 || (version === 1 && size >= 44)) bytes.fill(0, p + 12, p + (version ? 28 : 20))
      }
      p += size
    }
  }
  visit(8, bytes.length, 0)
  return new Blob([bytes])
}

async function sameMovie(a: Blob, b: Blob, signal: AbortSignal) {
  if (a.size !== b.size) return false
  if (await sameBytes(a, b, signal)) return true
  if (a.size > 1024 * 1024) return false
  return sameBytes(await movieIdentity(a), await movieIdentity(b), signal)
}

// An MSE SourceBuffer can switch renditions in place. Every media fragment
// belongs to the most recent initialization, including after a seek.
export async function mp4Sections(blob: Blob, signal: AbortSignal, interrupted = false): Promise<Layout[] | undefined> {
  const sections: Layout[] = []
  let pieces: Piece[] = []
  let brand: Blob | undefined
  let init: Blob[] = []
  let movie: Blob | undefined
  let changed = false
  for (let pos = 0, count = 0; pos < blob.size; count++) {
    signal.throwIfAborted()
    if (count >= 131072) return
    const view = await header(blob, pos)
    if (interrupted && view.byteLength < 8) break
    if (view.byteLength < 8) return
    const size = view.getUint32(0)
    if (interrupted && pos + size > blob.size) break
    if (size < 8 || pos + size > blob.size) return
    const type = view.getUint32(4)
    if (type === 0x66747970) { // ftyp
      if (brand) changed = true
      brand = blob.slice(pos, pos + size)
    } else if (type === 0x6d6f6f76) { // moov
      const current = blob.slice(pos, pos + size)
      if (movie) changed = true
      if (!movie || !await sameMovie(movie, current, signal)) {
        if (pieces.length) {
          sections.push({ header: init, pieces, changed: true })
          pieces = []
        }
        init = brand ? [brand, current] : [current]
        movie = current
      }
    } else if (type === 0x6d6f6f66) { // moof
      const fragment = decodeTime(view, size)
      if (!movie || !fragment) return
      const data = size + 8 <= view.byteLength ? new DataView(view.buffer, size) : await header(blob, pos + size)
      if (interrupted && data.byteLength < 8) break
      if (data.byteLength < 8 || data.getUint32(4) !== 0x6d646174) return // mdat
      const length = data.getUint32(0)
      const end = pos + size + length
      if (interrupted && end > blob.size) break
      if (length < 8 || end > blob.size) return
      pieces.push({ start: pos, end, ...fragment })
      pos = end
      continue
    } else if (![0x73696478, 0x73747970, 0x6d667261, 0x66726565].includes(type)) {
      // Only discard stale indices and segment branding when rebuilding.
      return
    }
    pos += size
  }
  if (pieces.length || (interrupted && movie)) sections.push({ header: init, pieces, changed })
  if (sections.length) return sections
}

// Resume checkpoints must always refer to one encoding.
export async function mp4Layout(blob: Blob, signal: AbortSignal, interrupted: boolean) {
  const sections = await mp4Sections(blob, signal, interrupted)
  if (sections && sections.length > 1) throw new RangeError()
  return sections?.[0]
}
