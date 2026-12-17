import { BufferTarget, StreamTarget, type StreamTargetChunk } from "mediabunny"
import type { Format } from "../media"
import { download, SaveError, type DownloadRoute } from "./download"
import { blobTarget } from "./parts"

export const memoryLimit = 128_000_000

type Picker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileSystemFileHandle>

/** Select a writable output before allocating the encoded video. */
export async function destination(name: string, format: Format, estimate: number, route?: DownloadRoute, chunked = false) {
  const mime = "video/" + format
  // Chunked output preserves blob parts for muxers that backpatch headers.
  if (chunked) {
    const parts = blobTarget(format)
    return {
      target: parts.target,
      save: () => download(parts.finish(), name, route),
      async discard() { parts.clear() },
    }
  }
  if (estimate <= memoryLimit) {
    const target = new BufferTarget()
    return {
      target,
      async save() {
        if (!target.buffer?.byteLength) throw new SaveError("empty")
        return download(new Blob([target.buffer], { type: mime }), name, route)
      },
      async discard() {},
    }
  }

  // Keep long recordings off the JS heap. Only commit the writable after finalization.
  const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker
  if (!picker) throw new SaveError("large")
  const handle = await picker.call(window, {
    suggestedName: name,
    types: [{ description: format.toUpperCase(), accept: { [mime]: ["." + format] } }],
  })
  const file = await handle.createWritable()
  let bytes = 0
  const stream = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      await file.write(chunk)
      bytes = Math.max(bytes, chunk.position + chunk.data.byteLength)
    },
  })
  return {
    target: new StreamTarget(stream, { chunked: true, chunkSize: 2 ** 20 }),
    async save() {
      await file.close()
      try {
        await route?.direct?.(handle.name, bytes)
      } catch {
        // A failed index update must not undo a committed file.
      }
      return { name: handle.name, bytes, direct: true }
    },
    async discard() {
      await file.abort().catch(() => {})
    },
  }
}
