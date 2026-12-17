import {
  ArrowDownToLine, ArrowLeft, Check, ChevronRight, FileJson, Globe2, Maximize2, SlidersHorizontal,
} from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { languageName } from "../i18n"
import { languages, type Preferences, type PreferenceStore } from "../preferences"
import { LanguageContext, useLanguage, type LanguageStore } from "./language"
import logo from "./logo.svg"

type Props = {
  language: LanguageStore
  settings: PreferenceStore
  page: "settings" | "downloads" | "index" | "quick"
  privateWindow: boolean
  children: ReactNode
}

function Languages({ settings, back }: { settings: PreferenceStore; back: () => void }) {
  const { t } = useLanguage()
  const selected = useSyncExternalStore(settings.subscribe, settings.read).language
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus() }, [])
  async function change(value: Preferences["language"]) {
    if (saving) return
    if (value === selected) return back()
    setSaving(true)
    try {
      await settings.save({ language: value })
      back()
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }
  return (
    <section className="language-screen" onKeyDown={event => {
      if (event.key === "Escape" && !saving) { event.preventDefault(); back() }
    }}>
      <div className="flex items-center gap-3">
        <button type="button" className="icon" onClick={back} disabled={saving} aria-label={t.toolbar.back}>
          <ArrowLeft size={19} />
        </button>
        <h1 className="text-[17px] font-semibold">{t.toolbar.language}</h1>
      </div>
      <div className="language-list" role="group" aria-label={t.toolbar.language} ref={list}>
        {languages.map(value => (
          <button type="button" key={value} name="language" value={value} disabled={saving}
            aria-pressed={selected === value} onClick={() => void change(value)}>
            <span lang={value === "system" ? t.locale : value}>
              {value === "system" ? t.toolbar.system : languageName(value)}
            </span>
            {selected === value && <Check size={16} aria-hidden="true" />}
          </button>
        ))}
      </div>
      {failed && <p role="alert" className="notice mt-3">{t.toolbar.error}</p>}
    </section>
  )
}

function AutoIndex({ settings }: { settings: PreferenceStore }) {
  const { t } = useLanguage()
  const enabled = useSyncExternalStore(settings.subscribe, settings.read).autoIndex
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  async function change() {
    setSaving(true)
    setFailed(false)
    try {
      await settings.save({ autoIndex: !enabled })
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="auto-index">
      <button type="button" className="flex w-full items-center justify-between gap-3 rounded-md"
        role="switch" aria-checked={enabled} disabled={saving} onClick={() => void change()}>
        <span className="flex items-center gap-2">
          <FileJson size={16} className="shrink-0 text-accent" aria-hidden="true" />{t.library.autoIndex}
        </span>
        <span className="toggle shrink-0" aria-hidden="true" />
      </button>
      {failed && <p role="alert" className="notice mt-2">{t.toolbar.error}</p>}
    </div>
  )
}

function Shell({ settings, page, privateWindow, children }: Props) {
  const { t } = useLanguage()
  const [choosing, choose] = useState(false)
  const globe = useRef<HTMLButtonElement>(null)
  const quick = page === "quick"
  const links = [
    { name: "settings", href: "popup.html", Icon: SlidersHorizontal, title: t.toolbar.title },
    { name: "downloads", href: "popup.html?downloads", Icon: ArrowDownToLine, title: t.downloads.link },
    { name: "index", href: "popup.html?index", Icon: FileJson, title: t.library.title },
  ]
  function back() {
    choose(false)
    requestAnimationFrame(() => globe.current?.focus({ preventScroll: true }))
  }
  return (
    <div className={quick ? "quick" : "center"}>
      {choosing && <Languages settings={settings} back={back} />}
      <div hidden={choosing}>
        <header className="app-header">
          <span className="app-brand"><img src={logo} width={quick ? 25 : 30} alt="" />{t.brand}</span>
          {!privateWindow && (
            <nav aria-label={t.brand}>
              {links.slice(quick ? 1 : 0).map(({ name, href, Icon, title }) => (
                <a key={name} href={href} target={quick ? "_blank" : undefined} rel="noopener"
                  aria-current={page === name ? "page" : undefined}>
                  <Icon size={16} /><span>{title}</span>{quick && <ChevronRight size={14} />}
                </a>
              ))}
            </nav>
          )}
          <div className="app-actions">
            <button ref={globe} type="button" className="icon language-link" onClick={() => choose(true)}
              title={t.toolbar.language} aria-label={t.toolbar.language}><Globe2 size={18} /></button>
            {quick && <a href="popup.html" target="_blank" rel="noopener" className="icon"
              title={t.toolbar.open} aria-label={t.toolbar.open}><Maximize2 size={17} /></a>}
          </div>
        </header>
        {!privateWindow && <AutoIndex settings={settings} />}
        {children}
      </div>
    </div>
  )
}

export function SettingsShell(props: Props) {
  return <LanguageContext.Provider value={props.language}><Shell {...props} /></LanguageContext.Provider>
}
