import { CircleAlert } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { failureKey, type Background } from "../exporter"
import type { DownloadRoute } from "../files"
import { exportPost, type PostItem, type PostOptions, type PostProgress, type PostResult } from "../post"
import { useLanguage } from "./language"

export function useBatch(items: PostItem[], options: PostOptions, close: () => void, route?: DownloadRoute, background?: Background) {
  const { t } = useLanguage()
  const controller = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<PostProgress>()
  const [result, setResult] = useState<PostResult>()
  useEffect(() => () => controller.current?.abort(), [])

  async function start() {
    if (controller.current) return
    const current = new AbortController()
    controller.current = current
    const pending = result ? result.failures.map(failure => failure.item) : items
    try {
      const next = await exportPost(pending, options, t, current.signal, setProgress, route, background)
      if (current.signal.aborted) return close()
      setResult({
        count: (result?.count ?? 0) + next.count,
        bytes: (result?.bytes ?? 0) + next.bytes,
        failures: next.failures,
      })
    } catch (reason) {
      if (current.signal.aborted) return close()
      setResult({ count: result?.count ?? 0, bytes: result?.bytes ?? 0,
        failures: pending.map(item => ({ item, reason: failureKey(reason) })) })
    } finally {
      controller.current = null
      setProgress(undefined)
    }
  }

  function cancel() {
    controller.current?.abort()
  }
  return { progress, result, start, cancel }
}

export function BatchStatus({ batch }: { batch: ReturnType<typeof useBatch> }) {
  const { t } = useLanguage()
  const { progress, result } = batch
  function label(item: PostItem) {
    return (item.kind === "image" ? t.photoNumber : t.videoNumber).replace("{number}", String(item.index + 1))
  }
  if (progress) {
    return (
      <>
        <div role="status" className="flex justify-between font-semibold">
          <span>{label(progress.item)} · {t.stages[progress.stage]}</span>
          <span className="tabular-nums">{progress.position + 1} / {progress.total}</span>
        </div>
        <progress className="my-3 block w-full" max={100} value={progress.percent} aria-label={t.progress} />
        <button className="trigger" onClick={batch.cancel}>{t.batch.stop}</button>
      </>
    )
  }
  if (!result) return null
  const total = result.count + result.failures.length
  return (
    <div className="grid gap-3">
      <p role="alert" className="flex items-center gap-2 font-semibold">
        <CircleAlert size={16} className="text-accent" />
        {t.batch.partial.replace("{saved}", String(result.count)).replace("{total}", String(total))}
      </p>
      <ul className="grid max-h-44 gap-2 overflow-y-auto text-[13px]">
        {result.failures.map(({ item, reason }) => (
          <li key={item.kind + item.index}>
            <strong>{label(item)}</strong> · {item.kind === "image" && reason === "generic" ? t.photoError : t.errors[reason]}
          </li>
        ))}
      </ul>
      <button className="primary" onClick={event => { if (event.isTrusted) void batch.start() }}>
        {t.batch.retry.replace("{count}", String(result.failures.length))}
      </button>
    </div>
  )
}
