import { ArrowDownToLine, Check, CircleAlert, X } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { exportVideo, failureKey, fastStatus, inspect, type Background, type ExportStage, type Selection, type Submission } from "../exporter"
import type { DownloadRoute } from "../files"
import type { Failure } from "../i18n"
import { postItems, type PostOptions } from "../post"
import type { Preferences } from "../preferences"
import type { Placement } from "../sites"
import { BatchStatus, useBatch } from "./batch"
import { BatchSettings } from "./batch-settings"
import { CurrentDownload } from "./current-download"
import { Gallery, type GallerySelection } from "./gallery"
import { fileSize, timeLabel, useLanguage } from "./language"
import { Dialog } from "./dialog"
import { PhotoSettings } from "./photo"
import { Settings } from "./settings"
import { AudioToggle } from "./fields"
import { VideoControls } from "./video-controls"

export type PanelState = "settings" | "done" | { percent: string; reopen: () => void; queued?: boolean }
type Props = {
  place: Placement
  preferences: Preferences
  route?: DownloadRoute
  batchRoute?: DownloadRoute
  background?: Background
  resume?: Submission
  close: () => void
  report: (state: PanelState) => void
}
type Result = Awaited<ReturnType<typeof exportVideo>>

/** Coordinate gallery selection, export settings and the handoff to a durable download task. */
export function ExportPanel({ place, preferences, route, batchRoute, background, resume, close, report }: Props) {
  const { t } = useLanguage()
  const [choice, setChoice] = useState<PostOptions>(preferences)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [items] = useState(() => place.site === "X" ? postItems(place) : [])
  const batch = useBatch(items, choice, close, batchRoute ?? route, background)
  const [selection, select] = useState<GallerySelection>(items.length > 1 ? "all" : 0)
  const item = selection === "all" ? undefined : items[selection]
  const photo = item?.kind === "image" ? item.photo : undefined
  const [progress, setProgress] = useState<{ stage: ExportStage; seconds: number }>()
  const [result, setResult] = useState<Result>()
  const [queued, setQueued] = useState<Submission | undefined>(resume)
  const [submitting, setSubmitting] = useState(false)
  const [hidden, hide] = useState(false)
  const [error, setError] = useState<Failure>()
  const running = useRef<AbortController | null>(null)
  const [info, setInfo] = useState(() => videoInfo(selection))
  const cover = info?.error === "notReady" && item?.kind === "video" && item.cover
    ? background?.cover?.(item.index) : undefined
  const percent = progress && info?.source ? Math.min(100, Math.floor(progress.seconds / info.duration * 100)) : 0
  const done = Boolean(queued || result || batch.result?.failures.length === 0)
  const state = done ? "done" : batch.progress?.percent ?? (progress || submitting ? percent : "settings")
  useLayoutEffect(() => {
    if (!queued) report(typeof state === "number" ? { percent: String(state), reopen: () => hide(false) } : state)
  }, [state, queued, report])
  useEffect(() => {
    if (!done || queued) return
    const timer = setTimeout(close, 6000)
    return () => clearTimeout(timer)
  }, [done, close, queued])

  function update(change: Partial<PostOptions>) {
    if (error === "xResolutionMissing" && change.videoQuality !== undefined) setError(undefined)
    setChoice(previous => ({ ...previous, ...change }))
  }

  function videoInfo(next: GallerySelection): ReturnType<typeof inspect> | undefined {
    if (next === "all" || items[next]?.kind === "image") return
    const source = items[next]?.kind === "video" ? items[next].source : place.sourceFor(next)
    const metadata = background?.metadata(source)
    if ((place.site === "Bilibili" || place.site === "Pinterest") && !metadata && !source?.video.mediaKeys) {
      return { error: "sourceUnavailable" } as const
    }
    return inspect(source, metadata)
  }

  function choose(next: GallerySelection) {
    if (photoBusy) return
    select(next)
    setError(undefined)
    setInfo(videoInfo(next))
  }

  /** Submit a background job when available, or save a compatible local source through the page path. */
  async function start(options?: Selection) {
    if (running.current) return
    const controller = new AbortController()
    running.current = controller
    setError(undefined)
    try {
      if (!options) {
        if (cover && item?.kind === "video" && item.cover === cover.media) {
          setSubmitting(true)
          setQueued(await cover.start(choice))
        }
        return
      }
      if (!info?.source) return
      if (background) {
        try {
          setSubmitting(true)
          const job = await background.start(info.source, options)
          if (job) {
            setQueued(job)
            return
          }
          setSubmitting(false)
        } catch (error) {
          // Older Chrome and private windows can still save complete local
          // media. The fallback must never seek or play the user's video.
          if (failureKey(error) !== "backgroundUnsupported" || !info.buffer ||
              !fastStatus(info.buffer, info.duration, options.audio).complete) throw error
          options = { ...options, allowLoading: false }
        }
      }
      setProgress({ stage: "preparing", seconds: 0 })
      const saved = await exportVideo(info.source, options, t, controller.signal,
        (stage, seconds) => setProgress({ stage, seconds }), route)
      setResult(saved)
    } catch (reason) {
      if (controller.signal.aborted) return close()
      if (reason instanceof DOMException && reason.name === "AbortError") return
      const failure = failureKey(reason)
      if (failure === "changed" || failure === "playback" || failure === "notReady") {
        setInfo({ error: failure })
      } else {
        setError(failure)
      }
    } finally {
      running.current = null
      setSubmitting(false)
      setProgress(undefined)
    }
  }

  if (queued) return <CurrentDownload job={queued} close={close} report={report}
    collapsed={!!resume || hidden} video={info?.source?.video} />
  if (hidden && typeof state === "number") return null
  if (submitting) return <Dialog close={() => hide(true)} label={t.progress}>
    <p role="status">{t.downloads.states.queued}</p>
  </Dialog>
  if (done) {
    const message = result ? result.direct ? t.saved : t.submitted
      : t.batch.complete.replace("{count}", String(batch.result!.count))
    return (
      <aside className="toast" role="status">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 font-semibold">
            <Check size={18} className="text-accent" />
            {message}{!!(result?.bytes ?? batch.result?.bytes) && " · " + fileSize(result?.bytes ?? batch.result!.bytes, t.units)}
          </span>
          <button className="icon" aria-label={t.close} onClick={close}><X size={18} /></button>
        </div>
        {result && <p className="mt-1 truncate text-muted" title={result.name}>{result.name}</p>}
      </aside>
    )
  }
  if (batch.progress || batch.result) {
    return (
      <Dialog close={batch.progress ? () => hide(true) : close} label={t.progress}>
        <BatchStatus batch={batch} />
      </Dialog>
    )
  }
  if (progress && info?.source) {
    const { seconds, stage } = progress
    const cancel = () => { if (stage !== "saving") running.current?.abort() }
    const hint = stage === "stalled"
      ? t.stalledHint.replace("{loaded}", timeLabel(seconds)).replace("{total}", timeLabel(info.duration))
      : stage === "receiving" ? t.receivingHint
      : stage === "loading" ? t.loadingHint
        : stage === "converting" ? t.convertHint : t.packagingHint
    return (
      <Dialog close={() => hide(true)} label={t.progress}>
        <div className="flex justify-between font-semibold" role="status">
          <span>{t.stages[stage]}</span>
          <span className="tabular-nums">{percent}%</span>
        </div>
        <progress className="my-3 block w-full" max={info.duration} value={seconds} aria-label={t.progress} />
        <p className="mb-4 text-[13px] text-muted">{hint}</p>
        <button className="trigger" onClick={cancel} disabled={stage === "saving"}>
          {t.stop}
        </button>
      </Dialog>
    )
  }

  return (
    <Dialog close={close} label={selection === "all" ? t.mediaAction : photo ? t.photoAction : t.action}>
      <Gallery items={items} selection={selection} choose={choose} busy={photoBusy}>
        {selection === "all" ? (
          <BatchSettings items={items} preferences={choice} update={update} start={batch.start} />
        ) : photo ? (
          <PhotoSettings key={selection} photo={photo} preferences={choice} update={update}
            busy={photoBusy} setBusy={setPhotoBusy} route={route} done={setResult} />
        ) : info?.source ? (
          <Settings key={selection} info={info} site={place.site} preferences={choice} update={update} start={start}
            background={background} error={error} />
        ) : cover && item?.kind === "video" && item.cover === cover.media ? (
          <div className="grid gap-4">
            <p className="line-clamp-2 font-semibold">{cover.title}</p>
            {error && <p className="notice" role="alert"><CircleAlert size={16} />{t.errors[error]}</p>}
            <VideoControls value={choice} update={update} />
            <AudioToggle sound audio={choice.audio !== false} setAudio={audio => update({ audio })} />
            <button className="primary" onClick={event => { if (event.isTrusted) void start() }}>
              <ArrowDownToLine size={18} />{t.videoDownload}
            </button>
          </div>
        ) : (
          <>
            <p role="alert" className="notice"><CircleAlert size={18} />{t.errors[info?.error ?? "notReady"]}</p>
            {info?.error === "changed"
              ? <button className="primary" onClick={close}>{t.close}</button>
              : <button className="primary" onClick={() => choose(selection)}>{t.retry}</button>}
          </>
        )}
      </Gallery>
    </Dialog>
  )
}
