import { ArrowDownToLine, CircleAlert } from "lucide-react"
import { useEffect, useState } from "react"
import { readBuffer } from "../buffer"
import { downloadPlan, type Background, type Media, type Selection } from "../exporter"
import { memoryLimit } from "../files"
import type { Failure } from "../i18n"
import { shortEdge, supported, type Dimensions, type Format } from "../media"
import { videoOptions, type PostOptions } from "../post"
import { videoQualities } from "../preferences"
import type { Placement } from "../sites"
import { AudioToggle } from "./fields"
import { VideoControls } from "./video-controls"
import { useLanguage } from "./language"
import { ProgressMeter } from "./task-progress"
import { VideoSummary } from "./video-summary"

const formats: Format[] = ["mp4", "webm"]

// A watch page can be open mid-video. Its buffered intervals count toward
// the on-page estimate, never toward the exporter's gap-free prefix.
function bufferedSeconds(video: HTMLVideoElement) {
  const ranges = video.buffered
  let seconds = 0
  for (let i = 0; i < ranges.length; i++) seconds += ranges.end(i) - ranges.start(i)
  return seconds
}

type SettingsProps = {
  info: Media
  site: Placement["site"]
  preferences: PostOptions
  update: (change: Partial<PostOptions>) => void
  start: (options: Selection) => void
  error?: Failure
  background?: Background
}

export function Settings({ info, site, preferences, update, start, error, background }: SettingsProps) {
  const { t } = useLanguage()
  const { source, sizes, sound, duration } = info
  const [buffer, setBuffer] = useState(info.buffer)
  const [selected, select] = useState<Dimensions>()
  const preferred = videoOptions(info, preferences)
  const options = { ...preferred, resolution: selected ?? preferred.resolution }
  const { audio, resolution, format, preset } = options
  const [encoders, setEncoders] = useState<Format[]>()
  const [active, setActive] = useState<Awaited<ReturnType<Background["status"]>>>()
  useEffect(() => {
    let current = true
    const query = { audio, resolution, format, preset }
    function refresh() {
      setBuffer(readBuffer(source.video))
      if (background) void background.status(query, source).then(value => {
        if (current) setActive(value)
      }).catch(() => {})
    }
    setActive(undefined)
    refresh()
    const timer = setInterval(refresh, 1250)
    return () => { current = false; clearInterval(timer) }
  }, [source, background, audio, resolution, format, preset])
  useEffect(() => {
    let current = true
    setEncoders(undefined)
    Promise.all(formats.map(f => supported(f, audio).catch(() => false))).then(results => {
      if (current) setEncoders(formats.filter((_, i) => results[i]))
    })
    return () => { current = false }
  }, [audio])

  const plan = buffer && downloadPlan(buffer, duration, info.resolution, options)
  const allowed = formats.filter(candidate => {
    if (!buffer) return !!background || (!!source.mp4For?.(resolution) &&
      ((candidate === "mp4" && !preset) || !!encoders?.includes(candidate)))
    const { convert } = downloadPlan(buffer, duration, info.resolution, { ...options, format: candidate })
    return !convert || Boolean(encoders?.includes(candidate))
  })
  const unavailable = encoders && plan && !allowed.includes(format)
  // Before submission we can estimate a page's cache. Once a task exists,
  // both views report its committed prefix, even if the page seeks ahead.
  const complete = active?.complete ?? plan?.complete
  const playerSeconds = site === "Bilibili" ? 0 : bufferedSeconds(source.video)
  const seconds = complete ? duration : active?.end ?? Math.max(plan?.end ?? 0, playerSeconds)
  const ratio = complete ? 1 : Math.min(0.999, seconds / duration)
  const bytes = active?.bytes ?? plan?.bytes ?? 0
  const estimate = active ? active.estimate : plan?.convert ? plan.estimate : ratio > 0 ? bytes / ratio : plan?.estimate
  return (
    <div className="grid gap-4">
      <VideoSummary video={source.video} title={source.title} site={site} duration={duration} />
      {error && <p className="notice" role="alert"><CircleAlert size={16} />{t.errors[error]}</p>}
      <VideoControls value={preferences} update={update} source={{
        sizes, resolution, format, allowed,
        select(size) {
          select(size)
          const quality = videoQualities.find(q => Number(q) === shortEdge(size))
          update({ videoQuality: size === sizes[0] ? "source" : quality ?? "source" })
        },
      }} />
      <AudioToggle sound={sound} audio={audio} setAudio={value => update({ audio: value })} />
      {plan || background || source.mp4For?.(resolution) ? (
        <ProgressMeter ratio={ratio} bytes={bytes} estimate={estimate} label={t.buffered} embedded />
      ) : <p className="text-[13px] text-muted">{t.cacheUnavailable}</p>}
      {unavailable && <p className="notice" role="alert"><CircleAlert size={16} />{t.errors.encode}</p>}
      {plan && !background && (plan.estimate ?? 0) > memoryLimit && (
        <p className="text-[12px] text-muted">{t.largeOutput}</p>
      )}
      <button className="primary" disabled={!allowed.includes(format)}
        onClick={event => { if (event.isTrusted) start(options) }}>
        <ArrowDownToLine size={18} strokeWidth={2.3} />
        {t.videoDownload}
      </button>
    </div>
  )
}
