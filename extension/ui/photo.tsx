import { ArrowDownToLine, CircleAlert } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { DownloadRoute } from "../files"
import { imageSize } from "../images"
import { exportPhoto } from "../post"
import type { Preferences } from "../preferences"
import type { Photo } from "../sites"
import { useLanguage } from "./language"
import { ImageChoices } from "./fields"

export function PhotoSettings({ photo, preferences, update, busy, setBusy, route, done }: {
  photo: Photo
  preferences: Preferences
  update: (change: Partial<Preferences>) => void
  busy: boolean
  setBusy: (busy: boolean) => void
  route?: DownloadRoute
  done: (result: Awaited<ReturnType<typeof exportPhoto>>) => void
}) {
  const { t } = useLanguage()
  const [error, setError] = useState(false)
  const [dimensions, setDimensions] = useState<[number, number]>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const job = useRef<AbortController | null>(null)

  useEffect(() => {
    let current = true
    const { image } = photo
    void image.decode().then(() => {
      if (!current) return
      if (!photo.isCurrent()) return setError(true)
      const { naturalWidth: width, naturalHeight: height } = image
      const scale = Math.min(720 / width, 380 / height)
      const preview = canvas.current!
      preview.width = Math.round(width * scale)
      preview.height = Math.round(height * scale)
      preview.getContext("2d")?.drawImage(image, 0, 0, preview.width, preview.height)
      setDimensions([width, height])
    }).catch(() => { if (current) setError(true) })
    return () => {
      current = false
      job.current?.abort()
    }
  }, [photo])

  async function save() {
    if (job.current) return
    const controller = new AbortController()
    job.current = controller
    setBusy(true)
    setError(false)
    try {
      const saved = await exportPhoto(photo, preferences, t, controller.signal, route)
      if (!controller.signal.aborted) done(saved)
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      job.current = null
      setBusy(false)
    }
  }

  const size = dimensions && imageSize(dimensions[0], dimensions[1], preferences.imageQuality)
  return (
    <div className="grid gap-4">
      <div className="photo-preview" data-preview><canvas ref={canvas} aria-label={photo.title} /></div>
      <div className="flex items-center justify-between gap-3">
        <span className="truncate font-semibold">{photo.title || t.sites.X}</span>
        {size && <span className="shrink-0 text-muted tabular-nums">{size.width} × {size.height}</span>}
      </div>
      <fieldset disabled={busy}>
        <ImageChoices value={preferences} update={update} />
      </fieldset>
      {error && <p className="notice" role="alert"><CircleAlert size={16} />{t.photoError}</p>}
      <button className="primary" disabled={busy || !size} onClick={event => { if (event.isTrusted) void save() }}>
        <ArrowDownToLine size={18} />{busy ? t.stages.saving : t.download}
      </button>
    </div>
  )
}
