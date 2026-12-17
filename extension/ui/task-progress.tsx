import { CircleAlert, HardDrive } from "lucide-react"
import { fraction, type TaskInfo } from "../resume"
import { fileSize, timeLabel, useLanguage } from "./language"

function Detail({ task }: { task: TaskInfo }) {
  const { t } = useLanguage()
  const words = t.downloads
  if (task.stage === "failed" && task.error) {
    const reason = Object.hasOwn(words.errors, task.error)
      ? words.errors[task.error as keyof typeof words.errors] : t.errors[task.error]
    const details = [task.mode && words.methods[task.mode], task.sourceKind && words.sources[task.sourceKind],
      task.httpStatus && "HTTP " + task.httpStatus].filter(Boolean)
    return <p className="mt-2 flex gap-1.5 text-[13px] text-accent">
      <CircleAlert className="shrink-0" size={16} />
      <span>{reason}{details.length > 0 && <span className="ml-2 text-muted">{details.join(" · ")}</span>}</span>
    </p>
  }
  let hint
  if (task.stage === "retrying") {
    const remaining = Math.ceil(((task.retryAt ?? 0) - Date.now()) / 1000)
    hint = !navigator.onLine ? words.retryOffline : remaining > 0
      ? words.reconnect.replace("{seconds}", String(remaining)) : words.retryPending
  }
  if (task.stage === "reading" && !task.bytes) hint = words.readerWaiting
  if (task.stage === "queued" && !navigator.onLine) hint = words.retryOffline
  if ((task.stage === "converting" || task.stage === "packaging") && task.duration && task.processed) {
    hint = timeLabel(Math.min(task.processed, task.duration)) + " / " + timeLabel(task.duration)
  }
  return hint && <p className="mt-1 text-[13px] text-muted">{hint}</p>
}

export function percentage(ratio: number) {
  return ratio > 0 && ratio < 0.01 ? "<1" : String(Math.floor(ratio * 100))
}

// The preview and the active job use the same read-only meter. Only the
// caller knows whether the bytes represent a page cache or a saved task.
export function ProgressMeter({ ratio, bytes, estimate, label, state, embedded, complete }: {
  ratio: number
  bytes: number
  estimate?: number
  label: string
  state?: string
  embedded?: boolean
  complete?: boolean
}) {
  const { t } = useLanguage()
  return (
    <div className={state ? "buffer-state mt-3" : "buffer-state mt-1"}>
      <div className="buffer-values flex flex-wrap items-center justify-between gap-2 tabular-nums">
        <span className="download-state flex items-center gap-1.5">
          {embedded && <HardDrive size={15} aria-hidden="true" />}
          {state}{!complete && (state ? " · " : "") + percentage(ratio) + "%"}
        </span>
        <span className="text-right" title={complete ? undefined : t.size}>
          {fileSize(bytes, t.units)}
          {!complete && (embedded || !!estimate) && (
            <span className="text-muted"> / {estimate ? fileSize(estimate, t.units) : "—"}</span>
          )}
        </span>
      </div>
      {!complete && <progress className="block w-full" max={1} value={ratio} aria-label={label} />}
    </div>
  )
}

// One representation of acknowledged bytes, state and failure details for
// the watch page and the manager. Neither reads the player's buffered time.
export function TaskProgress({ task, embedded }: { task: TaskInfo; embedded?: boolean }) {
  const { t } = useLanguage()
  const words = t.downloads
  const { stage, bytes, estimate } = task
  const complete = stage === "completed"
  return (
    <>
      <ProgressMeter ratio={fraction(task)} bytes={bytes} estimate={estimate} embedded={embedded} complete={complete}
        state={words.states[stage]} label={task.title + " · " + words.states[stage]} />
      <Detail task={task} />
    </>
  )
}
