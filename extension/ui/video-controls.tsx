import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { shortEdge, videoRate, type Dimensions, type Format, type Preset } from "../media"
import type { PostOptions } from "../post"
import { videoFormats, videoQualities } from "../preferences"
import { useLanguage } from "./language"
import { OptionDialog, type Option } from "./option-dialog"

type Field = "resolution" | "format" | "bitrate"
type Source = {
  sizes: Dimensions[]
  resolution: Dimensions
  format: Format
  allowed: Format[]
  select: (size: Dimensions) => void
}
const presets: Preset[] = ["small", "standard", "high"]

// A batch shares preferences, while a single clip has exact dimensions
// and a list of formats that can be produced from its tracks.
export function VideoControls({ value, update, source }: {
  value: PostOptions
  update: (change: Partial<PostOptions>) => void
  source?: Source
}) {
  const { t } = useLanguage()
  const [editing, edit] = useState<Field>()
  const quality: Option[] = source ? source.sizes.map(size => ({
    name: shortEdge(size) + "p",
    detail: size.width + " × " + size.height,
    selected: size === source.resolution,
    choose: () => source.select(size),
  })) : videoQualities.map(videoQuality => ({
    name: videoQuality === "source" ? t.toolbar.originalVideo : videoQuality + "p",
    selected: videoQuality === value.videoQuality,
    choose: () => update({ videoQuality }),
  }))
  const format: Option[] = videoFormats.filter(key => !source || key !== "auto").map(videoFormat => ({
    name: videoFormat === "auto" ? t.automatic : t.formats[videoFormat],
    disabled: source && videoFormat !== "auto" && !source.allowed.includes(videoFormat),
    selected: videoFormat === (source?.format ?? value.videoFormat),
    choose: () => update({ videoFormat }),
  }))
  const bitrate: Option[] = [
    { name: t.automatic, selected: !value.preset, choose: () => update({ preset: undefined }) },
    ...presets.map(preset => ({
      name: t.presets[preset],
      detail: source ? (videoRate({ resolution: source.resolution, preset }) / 1e6).toFixed(2) + " " + t.units.mbps : undefined,
      selected: preset === value.preset,
      choose: () => update({ preset }),
    })),
  ]
  const fields = { resolution: quality, format, bitrate }
  return (
    <div className="video-controls">
      {(["resolution", "format", "bitrate"] as const).map(key => {
        const current = fields[key].find(item => item.selected)
        return (
          <button key={key} type="button" data-choice={key} aria-haspopup="dialog" aria-expanded={editing === key}
            onClick={() => edit(key)}>
            <span className="caption">{t[key]}</span>
            <span className="video-selection">
              <span>{current?.name}</span>
              <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-muted" />
            </span>
          </button>
        )
      })}
      {editing && <OptionDialog label={t[editing]} options={fields[editing]} close={() => edit(undefined)}
        hint={editing === "bitrate" ? source ? t.bitrateHint : t.batchBitrateHint : undefined} />}
    </div>
  )
}
