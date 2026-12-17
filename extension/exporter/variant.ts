import { blobTarget } from "../files"
import { convert, type Dimensions, type ReadMp4 } from "../media"
import { remux } from "../remux"
import type { ExportStage, Selection } from "./types"

// A slow transfer is still making progress. Only stop for inactivity, with a
// shorter wait when the entire clip is already available for local conversion.
async function receive(read: ReadMp4, signal: AbortSignal, cached: boolean, progress: (ratio: number) => void) {
  const idle = new AbortController()
  const start = () => setTimeout(() => idle.abort(), cached ? 10_000 : 60_000)
  let timer = start()
  let reported = 0
  try {
    return await read(AbortSignal.any([signal, idle.signal]), (bytes, total) => {
      clearTimeout(timer)
      timer = start()
      if (total > 0 && bytes / total >= reported + 0.01) {
        reported = Math.min(0.99, bytes / total)
        progress(reported)
      }
    })
  } finally {
    clearTimeout(timer)
  }
}

// A rendition URL is only a hint. Validate its packets, timeline, dimensions
// and requested audio before committing anything to Chrome Downloads.
export async function readVariant(
  read: ReadMp4, options: Selection & { resolution: Dimensions },
  duration: number, signal: AbortSignal, update: ((stage: ExportStage, seconds: number) => void) | undefined,
  cached: boolean,
) {
  const output = blobTarget("mp4")
  let file: Blob
  try {
    update?.("receiving", 0)
    const input = await receive(read, signal, cached, ratio => update?.("receiving", ratio * duration))
    signal.throwIfAborted()
    const size = await remux([input], { format: "mp4", duration, audio: options.audio },
      output.target, signal, seconds => update?.("packaging", seconds))
    if (size.width !== options.resolution.width || size.height !== options.resolution.height) return
    file = output.finish()
  } catch {
    signal.throwIfAborted()
    return
  } finally {
    output.clear()
  }
  if (options.format === "mp4" && !options.preset) return file
  const converted = blobTarget(options.format)
  try {
    await convert(file, { ...options, preset: options.preset ?? "standard" }, converted.target, signal,
      seconds => update?.("converting", seconds))
    return converted.finish()
  } finally {
    converted.clear()
  }
}
