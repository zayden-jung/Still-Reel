import { header, sameBytes, type Layout, type Piece } from "./fragments"

// EBML identifiers retain their leading length bit. Element sizes do not.
function element(view: DataView, offset: number) {
  if (offset >= view.byteLength) return
  const idWidth = Math.clz32(view.getUint8(offset)) - 23
  if (idWidth > 4 || offset + idWidth >= view.byteLength) return
  let id = 0
  for (let i = 0; i < idWidth; i++) id = id * 256 + view.getUint8(offset++)
  const first = view.getUint8(offset++)
  const width = Math.clz32(first) - 23
  if (width > 8 || offset + width - 1 > view.byteLength) return
  const mask = 0xff >> width
  let size = first & mask
  let unknown = size === mask
  for (let i = 1; i < width; i++) {
    const byte = view.getUint8(offset++)
    if (byte !== 0xff) unknown = false
    size = size * 256 + byte
  }
  if (!unknown && !Number.isSafeInteger(size)) return
  return { id, data: offset, end: unknown ? Infinity : offset + size }
}

function clusterTime(view: DataView, offset: number, limit: number) {
  while (offset < limit) {
    const block = element(view, offset)
    if (!block || block.end > Math.min(limit, view.byteLength)) return
    if (block.id === 0xe7) {
      if (block.end === block.data || block.end - block.data > 8) return
      let time = 0
      for (let i = block.data; i < block.end; i++) time = time * 256 + view.getUint8(i)
      return Number.isSafeInteger(time) ? time : undefined
    }
    offset = block.end
  }
}

/** Read the initialization and cluster boundaries used when joining buffered WebM runs. */
export async function webmLayout(blob: Blob, signal: AbortSignal, interrupted = false): Promise<Layout | undefined> {
  const pieces: Piece[] = []
  let init: Blob | undefined
  let info: Blob | undefined
  let tracks: Blob | undefined
  let changed = false
  for (let pos = 0, count = 0; pos < blob.size; count++) {
    signal.throwIfAborted()
    if (count >= 131072) return
    const view = await header(blob, pos)
    const box = element(view, 0)
    if (interrupted && !box && view.byteLength < 12) break
    if (!box) return
    if (box.id === 0x18538067) { // Segment can have unknown size.
      pos += box.data
      continue
    }
    const end = pos + box.end
    if (interrupted && end > blob.size) break
    if (end > blob.size) return
    const bytes = blob.slice(pos, end)
    if (box.id === 0x1a45dfa3) {
      if (init) changed = true
      init ??= bytes
    } else if (box.id === 0x1549a966) {
      if (info && !await sameBytes(info, bytes, signal)) throw new RangeError()
      info = bytes
    } else if (box.id === 0x1654ae6b) {
      if (tracks && !await sameBytes(tracks, bytes, signal)) throw new RangeError()
      tracks = bytes
    } else if (box.id === 0x1f43b675) {
      const time = clusterTime(view, box.data, box.end)
      if (time === undefined) return
      pieces.push({ start: pos, end, time })
    } else if (![0x114d9b74, 0x1c53bb6b, 0x1254c367, 0xec].includes(box.id)) {
      return
    }
    pos = end
  }
  if (!init || !info || !tracks || (!interrupted && !pieces.length)) return
  // Indices refer to the pre-seek order. Use a streamable Segment without them.
  const segment = Uint8Array.of(0x18, 0x53, 0x80, 0x67, 0xff)
  return { header: [init, segment, info, tracks], pieces, changed }
}
