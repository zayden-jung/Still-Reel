import { exportVideo, failureKey, inspect, type Background, type ExportStage } from "../exporter"
import { download, filename, type DownloadRoute } from "../files"
import type { Failure } from "../i18n"
import { convertImage, type ImageChoice } from "../images"
import type { Photo } from "../sites"
import { videoOptions, type PostItem, type PostOptions } from "./items"

export type PostProgress = { item: PostItem; stage: ExportStage; position: number; total: number; percent: number }
export type PostResult = { count: number; bytes: number; failures: { item: PostItem; reason: Failure }[] }
type Labels = { brand: string; silent: string }

/** Check that a photo still belongs to the same post before reading it and again before saving. */
export async function exportPhoto(photo: Photo, choice: ImageChoice, labels: Labels,
  signal: AbortSignal, route?: DownloadRoute) {
  signal.throwIfAborted()
  if (!photo.isCurrent()) throw new Error()
  const data = await photo.read(signal)
  const result = await convertImage(data, choice, signal)
  signal.throwIfAborted()
  if (!photo.isCurrent()) throw new Error()
  const name = filename(photo.title, result.width + "x" + result.height, result.extension, labels.brand)
  return download(result.blob, name, route)
}

// Only one conversion or queue submission at a time. Each failed item can be
// submitted again without reading or exporting any successful item.
export async function exportPost(items: PostItem[], choice: PostOptions, labels: Labels, signal: AbortSignal,
  update: (progress: PostProgress) => void, route?: DownloadRoute, background?: Background): Promise<PostResult> {
  const result: PostResult = { count: 0, bytes: 0, failures: [] }
  for (const [position, item] of items.entries()) {
    signal.throwIfAborted()
    let completed = 0
    function report(stage: ExportStage, fraction = 0) {
      completed = Math.max(completed, Math.min(0.99, fraction))
      const percent = Math.floor(100 * (position + completed) / items.length)
      update({ item, position, total: items.length, stage, percent })
    }
    report("preparing")
    try {
      let saved
      if (item.kind === "image") {
        saved = await exportPhoto(item.photo, choice, labels, signal, route)
      } else {
        const source = item.source
        const info = inspect(source, background?.metadata(source))
        if (!info.source) {
          const poster = info.error === "notReady" && item.cover ? background?.cover?.(item.index) : undefined
          if (poster && poster.media === item.cover) {
            await poster.start(choice)
            result.count++
            continue
          }
          result.failures.push({ item, reason: info.error })
          continue
        }
        const options = videoOptions(info, choice)
        if (await background?.start(info.source, options)) {
          result.count++
          continue
        }
        saved = await exportVideo(info.source, options, labels, signal,
          (stage, seconds) => report(stage, seconds / info.duration), route)
      }
      result.count++
      result.bytes += saved.bytes
    } catch (reason) {
      signal.throwIfAborted()
      result.failures.push({ item, reason: failureKey(reason) })
    }
  }
  return result
}
