import { Check, Film, Folder, Image, RotateCcw } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { dateSources, defaults, directory, edits, folderTokens, validFolder, type Preferences, type PreferenceStore } from "../preferences"
import { Choice, ImageChoices, VideoChoices } from "./fields"
import { useLanguage } from "./language"

export function ToolbarSettings({ settings, quick }: { settings: PreferenceStore; quick: boolean }) {
  const { t } = useLanguage()
  const words = t.toolbar
  const saved = useSyncExternalStore(settings.subscribe, settings.read)
  const [changes, setChanges] = useState<Partial<Preferences>>({})
  const draft = { ...saved, ...changes }
  const [state, setState] = useState<"editing" | "saving" | "saved" | "error">("editing")
  const folder = useRef<HTMLInputElement>(null)
  const valid = validFolder(draft.folder)
  const showDate = draft.folder.includes("{time}")
  useEffect(() => {
    document.title = t.brand + " · " + words.title
    document.documentElement.lang = t.locale
  }, [t, words])

  function update(change: Partial<Preferences>) {
    setChanges(previous => edits(saved, { ...previous, ...change }))
    setState("editing")
  }

  function insert(token: string) {
    const input = folder.current!
    input.setRangeText(token, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, "end")
    input.focus()
    update({ folder: input.value })
  }

  async function submit() {
    if (!valid || state === "saving") return
    setState("saving")
    try {
      await settings.save(changes)
      setChanges({})
      setState("saved")
    } catch {
      setState("error")
    }
  }

  return (
    <form className="toolbar" onSubmit={event => { event.preventDefault(); void submit() }}>
      {!quick && <h1>{words.title}</h1>}
      <fieldset className="settings-grid" disabled={state === "saving"}>
        <div className="folder">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 font-semibold" htmlFor="folder">
              <Folder size={16} className="text-accent" />{words.destination}
            </label>
            {!quick && <div className="flex flex-wrap gap-1">
              {folderTokens.map(token => (
                <button type="button" key={token} className="token" onClick={() => insert(token)}
                  title={words.tokens[token]} aria-label={words.insert.replace("{token}", token)}>{token}</button>
              ))}
            </div>}
          </div>
          <input id="folder" ref={folder} value={draft.folder} autoComplete="off" spellCheck={false}
            aria-invalid={!valid} aria-describedby="folder-hint" onChange={event => update({ folder: event.target.value })} />
          {showDate && (
            <div className="date-source mt-2 flex items-center justify-between">
              <span className="text-[13px]">{words.dateSource}</span>
              <Choice name="dateSource" label={words.dateSource} values={dateSources} value={draft.dateSource}
                change={dateSource => update({ dateSource })} display={value => words.dates[value]} />
            </div>
          )}
          <p className="mt-1.5 text-[12px] text-muted" id="folder-hint">
            {showDate && draft.dateSource === "published" ? words.dateFallback : words.relative}
          </p>
          {valid ? !quick && (
            <div className="folder-preview" role="group" aria-label={words.preview}>
              {([["YouTube", "youtube.com", "video"], ["X", "x.com", "image"],
                ["Bilibili", "bilibili.com", "video"]] as const).map(([site, host, kind]) => {
                const path = directory(draft.folder, host, kind, {
                  account: words.sampleAccount, dateSource: draft.dateSource, publishedAt: "2025-03-08",
                }) || words.root
                return (
                  <div className="flex items-center gap-2" key={site}>
                    <span className="w-16 shrink-0 text-muted">{t.sites[site]}</span>
                    <output title={path} className="truncate">{path}</output>
                  </div>
                )
              })}
            </div>
          ) : <p className="mt-2 text-[12px] text-accent" role="alert">{words.invalidFolder}</p>}
        </div>
        <div className="media-defaults" role="group" aria-label={words.video}>
          <h2><Film size={16} />{words.video}</h2>
          <VideoChoices value={draft} update={update} />
        </div>
        <div className="media-defaults" role="group" aria-label={words.photo}>
          <h2><Image size={16} />{words.photo}</h2>
          <ImageChoices value={draft} update={update} />
        </div>
        {state === "error" && <p className="text-accent col-span-full" role="alert">{words.error}</p>}
        <footer className="flex items-center justify-between gap-4">
          <button type="button" className="reset"
            onClick={() => update({ ...defaults, language: saved.language, autoIndex: saved.autoIndex })}>
            <RotateCcw size={14} />{words.restore}
          </button>
          <button className="primary" type="submit" disabled={!valid} aria-live="polite">
            {state === "saved" && <Check size={16} />}
            {state === "saved" ? words.saved : state === "saving" ? words.saving : words.save}
          </button>
        </footer>
      </fieldset>
    </form>
  )
}
