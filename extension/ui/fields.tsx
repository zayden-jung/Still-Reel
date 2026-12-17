import { ChevronDown, Volume2, VolumeX } from "lucide-react"
import type { ReactNode } from "react"
import { imageFormats, imageQualities, videoFormats, videoQualities, type Preferences } from "../preferences"
import { useLanguage } from "./language"

export function AudioToggle({ sound, audio, setAudio }: {
  sound: boolean
  audio: boolean
  setAudio: (value: boolean) => void
}) {
  const { t } = useLanguage()
  return (
    <button className="flex items-center justify-between" role="switch" aria-checked={audio}
      disabled={!sound} onClick={() => setAudio(!audio)}>
      <span className="flex items-center gap-2">
        {audio ? <Volume2 size={17} /> : <VolumeX size={17} />}
        {sound ? t.audio : t.noAudio}
      </span>
      <span className="toggle" />
    </button>
  )
}

export function Choice<T extends string>({ name, label, values, value, change, display }: {
  name: string
  label: string
  values: readonly T[]
  value: T
  change: (value: T) => void
  display: (value: T) => ReactNode
}) {
  return (
    <label className="relative block min-w-0">
      <span className="sr-only">{label}</span>
      <select name={name} value={value} onChange={event => change(event.target.value as T)}>
        {values.map(v => <option value={v} key={v}>{display(v)}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-3" size={14} />
    </label>
  )
}

type PreferenceFields = {
  value: Preferences
  update: (change: Partial<Preferences>) => void
}

export function VideoChoices({ value, update }: PreferenceFields) {
  const { t } = useLanguage()
  const words = t.toolbar
  return (
    <div className="grid grid-cols-2 gap-2">
      <Choice name="videoQuality" label={words.quality} value={value.videoQuality} values={videoQualities}
        change={videoQuality => update({ videoQuality })} display={q => q === "source" ? words.originalVideo : q + "p"} />
      <Choice name="videoFormat" label={words.format} value={value.videoFormat} values={videoFormats}
        change={videoFormat => update({ videoFormat })} display={v => v === "auto" ? t.automatic : t.formats[v]} />
    </div>
  )
}

export function ImageChoices({ value, update }: PreferenceFields) {
  const { t } = useLanguage()
  const words = t.toolbar
  return (
    <div className="grid grid-cols-2 gap-2">
      <Choice name="imageQuality" label={words.size} value={value.imageQuality} values={imageQualities}
        change={imageQuality => update({ imageQuality })}
        display={q => q === "source" ? words.originalImage : words.pixels.replace("{size}", q)} />
      <Choice name="imageFormat" label={words.format} value={value.imageFormat} values={imageFormats}
        change={imageFormat => update({ imageFormat })} display={v => v === "source" ? words.originalFormat : words[v]} />
    </div>
  )
}
