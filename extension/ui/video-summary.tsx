import { useLayoutEffect, useRef } from "react"
import type { Placement } from "../sites"
import { timeLabel, useLanguage } from "./language"

function Preview({ video }: { video: HTMLVideoElement }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const width = video.videoWidth
    const height = video.videoHeight
    const scale = Math.max(192 / width, 120 / height)
    const context = canvas.current?.getContext("2d")
    context?.drawImage(video, (192 - width * scale) / 2, (120 - height * scale) / 2,
      width * scale, height * scale)
  }, [video])
  return <canvas ref={canvas} width={192} height={120} className="thumb" aria-hidden="true" data-preview />
}

export function VideoSummary({ video, title, site, duration }: {
  video?: HTMLVideoElement
  title: string
  site: Placement["site"]
  duration: number
}) {
  const { t } = useLanguage()
  return (
    <div className="flex items-center gap-3">
      {video && video.readyState >= 2 && video.videoWidth > 0 && <Preview video={video} />}
      <div className="min-w-0">
        <p className="line-clamp-2 font-semibold" title={title}>{title}</p>
        <p className="mt-1 text-[12px] text-muted">{t.sites[site]} · {timeLabel(duration)}</p>
      </div>
    </div>
  )
}
