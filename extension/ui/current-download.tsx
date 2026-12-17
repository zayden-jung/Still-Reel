import { ExternalLink } from "lucide-react"
import { useEffect, useState } from "react"
import type { Submission } from "../exporter"
import { fraction, type TaskInfo } from "../resume"
import { Dialog } from "./dialog"
import { siteLabel, useLanguage } from "./language"
import { percentage, TaskProgress } from "./task-progress"
import { VideoSummary } from "./video-summary"

type Props = {
  job: Submission
  collapsed: boolean
  video?: HTMLVideoElement
  close: () => void
  report: (status: { percent: string; reopen: () => void; queued: boolean }) => void
}

/** Reflect a queued job in both the export dialog and the page action's progress label. */
export function CurrentDownload({ job, collapsed, video, close, report }: Props) {
  const { t } = useLanguage()
  const [task, setTask] = useState<TaskInfo>()
  const [hidden, hide] = useState(collapsed)
  const [unavailable, setUnavailable] = useState(false)
  const [openingFailed, setOpeningFailed] = useState(false)
  const percent = task ? percentage(fraction(task)) : "0"

  // The button keeps the same job while the dialog is closed. Reopening
  // only changes visibility and never submits a second download.
  useEffect(() => {
    report({ percent, reopen: () => hide(false), queued: true })
  }, [report, percent])
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const current = await job.read()
        // A reply from an unmounted panel cannot update the next placement.
        if (!alive) return
        if (!current) return close()
        setTask(current)
        setUnavailable(false)
        if (current.stage === "completed") return
      } catch {
        if (alive) setUnavailable(true)
      }
      if (alive) timer = setTimeout(read, document.hidden ? 4000 : 900)
    }
    void read()
    return () => { alive = false; clearTimeout(timer) }
  }, [job, close])

  useEffect(() => {
    if (hidden && (unavailable || task?.stage === "completed")) close()
  }, [hidden, task, unavailable, close])
  if (hidden) return null
  const dismiss = () => {
    if (task?.stage === "failed" || task?.stage === "completed" || unavailable) close()
    else hide(true)
  }
  return (
    <Dialog close={dismiss} label={t.progress}>
      <section data-stage={task?.stage ?? "queued"} aria-live="polite">
        {task ? (
          <>
            <VideoSummary video={video} title={task.title} site={siteLabel(task.site)} duration={task.duration} />
            <p className="mt-4 text-[13px] text-muted">{[task.quality && task.quality + "p",
              task.format.toUpperCase(), t.bitrate + " " + (task.preset ? t.presets[task.preset] : t.automatic),
              task.audio ? t.audio : t.downloads.noSound].filter(Boolean).join(" · ")}</p>
            <TaskProgress task={task} embedded />
          </>
        ) : <p>{job.existing ? t.queue.existing : t.queue.added}</p>}
        {unavailable && <p className="mt-2 text-accent">{t.downloads.unavailable}</p>}
        {openingFailed && <p className="mt-2 text-accent">{t.downloads.actionError}</p>}
        <button className="trigger mt-5 w-full" onClick={event => {
          if (!event.isTrusted) return
          setOpeningFailed(false)
          void job.manage().catch(() => setOpeningFailed(true))
        }}>{t.downloads.link}<ExternalLink size={14} /></button>
      </section>
    </Dialog>
  )
}
