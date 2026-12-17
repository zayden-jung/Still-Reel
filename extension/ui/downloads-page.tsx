import {
  ArrowDownToLine, Check, ExternalLink, Film, Image, Pause, Play, RotateCcw, Trash2,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { Action, Stage, TaskInfo } from "../resume"
import { siteLabel, timeLabel, useLanguage } from "./language"
import { TaskProgress } from "./task-progress"

type Request = (message: { op: "open" | "list" } | { op: Action; key: string }) => Promise<TaskInfo[]>
const filters = ["all", "active", "stopped", "finished"] as const
type Filter = typeof filters[number]

function group(stage: Stage) {
  if (stage === "completed") return "finished"
  if (stage === "paused" || stage === "failed") return "stopped"
  return "active"
}

function Entry({ task, pending, change }: {
  task: TaskInfo
  pending: boolean
  change: (op: Action, key: string) => void
}) {
  const { t } = useLanguage()
  const words = t.downloads
  const [confirmation, confirm] = useState<"remove" | "restart">()
  const { stage, key, duration, format, quality, sourceUrl } = task
  const complete = stage === "completed"
  const failed = stage === "failed"
  const resumable = task.site === "youtube" || task.mode === "x" || task.mode === "bilibili" || task.mode === "pinterest"
  const paused = stage === "paused"
  const site = t.sites[siteLabel(task.site)]
  const metadata = [site, quality && quality + "p", format.toUpperCase(), task.audio === false && words.noSound,
    duration > 0 && timeLabel(duration)].filter(Boolean).join(" · ")
  const safe = sourceUrl && (task.site === "bilibili"
    ? /^https:\/\/www\.bilibili\.com\/video\/(?:BV[a-zA-Z0-9]{10}|av\d+)\/(?:\?p=\d+)?$/.test(sourceUrl)
    : /^https:\/\/(?:www\.youtube\.com\/watch\?v=[\w-]+|x\.com\/[\w/]+\/status\/\d+|www\.pinterest\.com\/pin\/\d{1,25}\/)$/.test(sourceUrl))
  const name = task.name ?? task.title
  const Icon = complete ? Check : /^(mp4|webm)$/.test(format) ? Film : Image

  function act(op: Action) {
    confirm(undefined)
    change(op, key)
  }

  return (
    <li className="download-entry" data-stage={stage}>
      <div className="download-kind"><Icon size={20} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-4">
          <h2 className="truncate font-semibold" title={name}>{task.title}</h2>
          {safe && <a href={sourceUrl} target="_blank" rel="noreferrer" className="text-muted hover:text-accent"
            title={words.reopen} aria-label={words.reopen}><ExternalLink size={15} /></a>}
        </div>
        <p className="mt-1 text-[13px] text-muted">{metadata}</p>
        <TaskProgress task={task} />
        {confirmation && (
          <div className="download-confirm" role="group" aria-label={words[confirmation]}>
            <p>{confirmation === "restart" ? words.restartHint : complete ? words.deleteRecord : words.deleteProgress}</p>
            <div className="mt-2 flex items-center justify-end gap-3">
              <button disabled={pending} onClick={() => confirm(undefined)}>{words.dismiss}</button>
              <button className="font-semibold text-accent" disabled={pending}
                onClick={() => act(confirmation)}>{confirmation === "restart" ? words.startOver : words.confirm}</button>
            </div>
          </div>
        )}
      </div>
      <div className="download-controls">
        {!complete && (!failed || resumable) && (
          <button disabled={pending} className="download-command" onClick={() => act(paused || failed ? "resume" : "pause")}>
            {failed ? <RotateCcw size={15} /> : paused ? <Play size={15} /> : <Pause size={15} />}
            {failed ? words.retry : paused ? words.resume : words.pause}
          </button>
        )}
        {failed && resumable &&
          <button disabled={pending} className="text-accent" onClick={() => confirm("restart")}>{words.restart}</button>}
        <button className="icon" title={words.remove} aria-label={words.remove} disabled={pending}
          onClick={() => confirm("remove")}><Trash2 size={17} /></button>
      </div>
    </li>
  )
}

/** Render worker-reported tasks and send manager actions for the selected key. */
export function DownloadsPage({ request }: { request: Request }) {
  const { t } = useLanguage()
  const words = t.downloads
  const [items, setItems] = useState<TaskInfo[]>()
  const [filter, setFilter] = useState<Filter>("all")
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<"unavailable" | "actionError">()
  const version = useRef(0)
  useEffect(() => {
    document.title = words.title + " · " + t.brand
    document.documentElement.lang = t.locale
  }, [words, t])

  useEffect(() => {
    let alive = true
    let initial = true
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      const seq = version.current
      try {
        const list = await request({ op: initial ? "open" : "list" })
        initial = false
        if (alive && seq === version.current) {
          setItems(list)
          setError(old => old === "unavailable" ? undefined : old)
        }
      } catch {
        if (alive) setError("unavailable")
      }
      if (alive) timer = setTimeout(read, document.hidden ? 5000 : 1000)
    }
    void read()
    return () => { alive = false; clearTimeout(timer) }
  }, [request])

  async function change(op: Action, key: string) {
    if (pending) return
    setPending(key)
    setError(undefined)
    version.current++
    try {
      setItems(await request({ op, key }))
    } catch {
      setError("actionError")
    } finally {
      version.current++
      setPending(undefined)
    }
  }

  const list = (items ?? []).filter(item => filter === "all" || group(item.stage) === filter)
    .sort((a, b) => filters.indexOf(group(a.stage)) - filters.indexOf(group(b.stage)) || b.created - a.created)
  return (
    <main className="downloads-page">
      <div className="download-heading">
        <h1>{words.title}</h1>
        <nav className="segments" aria-label={words.title}>
          {filters.map(value => (
            <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
              {words[value]}
              {value === "active" && !!items?.some(item => group(item.stage) === "active") &&
                <span className="ml-1 tabular-nums text-accent">{items.filter(item => group(item.stage) === "active").length}</span>}
            </button>
          ))}
        </nav>
      </div>
      {error && <p role="alert" className="notice">{words[error]}</p>}
      {list.length > 0 ? <ul className="download-list">
        {list.map(task => <Entry key={task.key} task={task} pending={!!pending} change={change} />)}
      </ul> : items && !error && (
        <div className="download-empty">
          <ArrowDownToLine size={28} className="mx-auto mb-4 text-accent" />
          <h2 className="font-semibold">{items.length ? words.emptyFilter : words.empty}</h2>
          {!items.length && <p className="mt-2 text-[14px] text-muted">{words.emptyHint}</p>}
        </div>
      )}
    </main>
  )
}
