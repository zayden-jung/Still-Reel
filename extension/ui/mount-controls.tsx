import { ArrowDownToLine, ChevronDown } from "lucide-react"
import { useLayoutEffect, useRef, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import type { DownloadRoute } from "../files"
import type { Background, Submission } from "../exporter"
import { defaults, type Preferences } from "../preferences"
import type { Placement } from "../sites"
import { LanguageContext, useLanguage, type LanguageStore } from "./language"
import { ExportPanel, type PanelState } from "./panel"

// Keep the slot in YouTube's layout, but paint its button above masks, filters
// and clipped player wrappers. Native anchor positioning follows page scroll.
function exposeAction(host: HTMLElement) {
  const button = host.shadowRoot?.querySelector<HTMLButtonElement>(".watch-trigger")
  if (!button?.isConnected || button.matches(":popover-open") || !button.showPopover ||
      !CSS.supports("position-anchor: --still-reel-row")) return
  button.popover = "manual"
  try { button.showPopover() } catch { button.removeAttribute("popover") }
}

function Trigger({ place, open, percent }: { place: Placement; open: () => void; percent?: number | string }) {
  const { t } = useLanguage()
  const watch = place.site === "YouTube"
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (watch && ref.current) exposeAction((ref.current.getRootNode() as ShadowRoot).host as HTMLElement)
  }, [watch])
  const photos = place.photos?.length ?? 0
  const count = place.videos.length + photos
  const action = photos ? (place.videos.length ? t.mediaAction : t.photoAction) : t.action
  return (
    <div className={watch ? "watch-slot" : "flex py-2"}>
      <button ref={ref} className={watch ? "trigger watch-trigger" : "trigger"} aria-haspopup="dialog" title={t.brand + " · " + action}
        onClick={event => { if (event.isTrusted) open() }}>
        <ArrowDownToLine size={16} strokeWidth={2.4} className="text-accent" />
        {action}{count > 1 && " · " + count}
        {percent === undefined
          ? <ChevronDown size={14} className="text-muted" />
          : <span className="text-accent tabular-nums">{percent}%</span>}
      </button>
    </div>
  )
}

/** Maintain one shadow-root action per placement owner and a shared export panel. */
export function mountControls(
  language: LanguageStore,
  styles: string,
  read: () => Preferences = () => defaults,
  routesFor?: (place: Placement) => { route: DownloadRoute; batchRoute: DownloadRoute; background?: Background },
) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(styles)

  function mount(kind: "action" | "panel") {
    const host = document.createElement("div")
    host.dataset.stillReel = kind
    const shadow = host.attachShadow({ mode: "open" })
    shadow.adoptedStyleSheets = [sheet]
    const root = createRoot(shadow)
    function render(children: ReactNode) {
      root.render(<LanguageContext.Provider value={language}>{children}</LanguageContext.Provider>)
    }
    return { host, render, unmount: () => root.unmount() }
  }

  const panel = mount("panel")
  const buttons = new Map<HTMLElement, ReturnType<typeof mount> & { place?: Placement }>()
  let active: Placement | undefined
  let state: PanelState = "settings"
  let session = 0
  let watching: string | undefined

  function owner(place: Placement) {
    return place.owner ?? place.anchor
  }

  function matches(place: Placement) {
    return active && active.site === place.site && active.id === place.id &&
      (place.id !== "" || owner(active) === owner(place))
  }

  function renderButton(place: Placement) {
    const percent = matches(place) && typeof state === "object" ? state.percent : undefined
    buttons.get(owner(place))?.render(
      <Trigger place={place} open={() => open(place)} percent={percent} />
    )
  }

  function report(next: PanelState) {
    if (state === next) return
    state = next
    for (const { place } of buttons.values()) {
      if (place && matches(place)) renderButton(place)
    }
  }

  function close() {
    report("settings")
    active = undefined
    panel.render(null)
  }

  function open(place: Placement, resume?: Submission) {
    if (!panel.host.isConnected) document.body.append(panel.host)
    // A queued download outlives the dialog. Keep the local encoder attached
    // until it finishes, but let a different post submit its own background job.
    if (active && typeof state === "object" && state.queued && !matches(place)) close()
    if (active && typeof state === "object") {
      state.reopen()
      return
    }
    if (active && state === "settings") {
      // Return to the current job without spawning another export or cancelling it.
      panel.host.shadowRoot?.querySelector<HTMLElement>("dialog[open], aside")?.focus({ preventScroll: true })
      return
    }
    active = place
    state = "settings"
    panel.render(<ExportPanel key={++session} preferences={read()} {...routesFor?.(place)}
      place={place} resume={resume} close={close} report={report} />)
  }

  /** Reconcile actions with the latest placements while retaining compatible UI state. */
  return function sync(places: Placement[]) {
    const watch = places.find(place => place.site !== "X")
    if (watch?.id !== watching) {
      watching = watch?.id
      if ((active?.site === "Bilibili" || active?.site === "Pinterest") && (!watch || !matches(watch))) close()
      if (watch && active?.site === "YouTube" && !matches(watch) && typeof state === "object") close()
      // Reattach to an existing transfer after a reload or in-page navigation.
      // A late reply must not replace an already open form or a new video.
      if (watch && !active) {
        const previous = session
        void routesFor?.(watch).background?.active().then(job => {
          if (job && !active && session === previous && watching === watch.id) open(watch, job)
        }).catch(() => {})
      }
    }
    if (active && !panel.host.isConnected) document.body.append(panel.host)
    const current = new Set<HTMLElement>()
    for (const place of places) {
      const { anchor, videos } = place
      const key = owner(place)
      current.add(key)
      let button = buttons.get(key)
      if (!button) {
        button = mount("action")
        buttons.set(key, button)
        for (const type of ["click", "pointerdown", "mousedown", "keydown"]) {
          button.host.addEventListener(type, event => event.stopPropagation())
        }
      }
      if (place.site === "Bilibili" || place.site === "Pinterest") {
        // Keep the action outside the site's app container, which may
        // still be binding the player controls to server-rendered nodes.
        button.host.dataset.placement = "floating"
        if (button.host.parentElement !== document.body) document.body.append(button.host)
      } else if (place.before) {
        if (anchor.previousElementSibling !== button.host) anchor.before(button.host)
      } else if (anchor.nextElementSibling !== button.host) anchor.after(button.host)
      // Reparenting a popover closes it, even if React can reuse its content.
      if (place.site === "YouTube") exposeAction(button.host)
      const old = button.place
      if (old && old.id === place.id && old.anchor === anchor && videos.length === old.videos.length &&
        videos.every((video, index) => video === old.videos[index]) && old.photos?.length === place.photos?.length &&
        (!place.photos || place.photos.every((photo, index) =>
          photo.image === old.photos?.[index].image && photo.url === old.photos[index].url))) continue
      button.place = place
      renderButton(place)
    }
    for (const [key, button] of buttons) {
      if (current.has(key)) continue
      button.unmount()
      button.host.remove()
      buttons.delete(key)
    }
  }
}
