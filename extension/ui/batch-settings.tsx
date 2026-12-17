import { ArrowDownToLine, Film, Image, Play } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import type { PostItem, PostOptions } from "../post"
import { AudioToggle, ImageChoices } from "./fields"
import { VideoControls } from "./video-controls"
import { useLanguage } from "./language"

function Thumbnail({ item }: { item: PostItem }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    // Use only the element already in the post. Never load a URL or start a player for a preview.
    const source = item.kind === "video" ? item.source : undefined
    const media = item.kind === "image" ? item.photo.image : source?.video
    if (!media) return
    const target = canvas.current!
    const ready = item.kind === "image" ? "load" : "loadeddata"
    const draw = () => {
      if (item.kind === "image" ? !item.photo.isCurrent() : source?.isCurrent?.() === false) return
      const image = media instanceof HTMLImageElement
      const width = image ? media.naturalWidth : media.videoWidth
      const height = image ? media.naturalHeight : media.videoHeight
      if (!width || !height || (!image && media.readyState < 2)) return
      const scale = Math.min(1, 480 / Math.max(width, height))
      target.width = Math.max(1, Math.round(width * scale))
      target.height = Math.max(1, Math.round(height * scale))
      target.getContext("2d")?.drawImage(media, 0, 0, target.width, target.height)
    }
    draw()
    media.addEventListener(ready, draw)
    return () => media.removeEventListener(ready, draw)
  }, [item])

  return (
    <div className="batch-thumbnail">
      <canvas ref={canvas} />
      {item.kind === "image" ? <Image size={20} /> : <Film size={20} />}
      {item.kind === "video" && <Play className="absolute bottom-2 left-2 text-white drop-shadow" size={14} fill="currentColor" />}
    </div>
  )
}

export function BatchSettings({ items, preferences, update, start }: {
  items: PostItem[]
  preferences: PostOptions
  update: (change: Partial<PostOptions>) => void
  start: () => void
}) {
  const { t } = useLanguage()
  const videos = items.filter(item => item.kind === "video").length
  const photos = items.length - videos
  const preview = items.slice(0, 8)
  const columns = Math.max(2, Math.ceil(preview.length / 2))
  return (
    <div className="grid gap-4">
      <div className="batch-preview" data-preview aria-hidden="true"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {preview.map(item => <Thumbnail key={item.kind + item.index} item={item} />)}
        {items.length > preview.length && <span>+{items.length - preview.length}</span>}
      </div>
      {videos > 0 && (
        <fieldset className="grid gap-3">
          <legend className="mb-3 font-semibold">{t.batch.videos.replace("{count}", String(videos))}</legend>
          <VideoControls value={preferences} update={update} />
          <AudioToggle sound audio={preferences.audio !== false} setAudio={audio => update({ audio })} />
        </fieldset>
      )}
      {photos > 0 && (
        <fieldset>
          <legend className="mb-4 font-semibold">{t.batch.photos.replace("{count}", String(photos))}</legend>
          <ImageChoices value={preferences} update={update} />
        </fieldset>
      )}
      <button className="primary" onClick={event => { if (event.isTrusted) start() }}>
        <ArrowDownToLine size={18} />{t.download}
      </button>
    </div>
  )
}
