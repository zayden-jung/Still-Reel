import { StreamTarget, type StreamTargetChunk } from "mediabunny"

// Keep the muxer's output in browser-managed Blob parts. MP4 and WebM can
// backpatch a header; slice the original parts without flattening the movie.
export function blobTarget(format: string) {
  const parts: Blob[] = []
  let length = 0
  const stream = new WritableStream<StreamTargetChunk>({
    write({ position, data }) {
      if (!Number.isSafeInteger(position) || position < 0) throw new RangeError()
      const part = new Blob([data])
      if (position === length) {
        parts.push(part)
      } else if (position < length) {
        const old = new Blob(parts)
        parts.length = 0
        parts.push(old.slice(0, position), part, old.slice(position + part.size))
      } else {
        // Muxers can reserve header space before writing the payload.
        const gap = position - length
        if (gap > 8 * 1024 * 1024) throw new RangeError()
        parts.push(new Blob([new Uint8Array(gap)]), part)
      }
      length = Math.max(length, position + part.size)
    },
  })
  return {
    target: new StreamTarget(stream, { chunked: true, chunkSize: 2 ** 20 }),
    finish() {
      const result = new Blob(parts, { type: "video/" + format })
      parts.length = 0
      return result
    },
    clear() { parts.length = 0 },
  }
}
