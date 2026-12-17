import { FolderDown } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react"
import type { PostItem } from "../post"
import { useLanguage } from "./language"

type Drag = { id: number; x: number; y: number; scroll?: number; slider?: DOMRect; moved: boolean }

export type GallerySelection = "all" | number

/** Navigate between the batch selection and individual post attachments. */
export function Gallery({ items, selection, choose, busy, children }: {
  items: PostItem[]
  selection: GallerySelection
  choose: (selection: GallerySelection) => void
  busy: boolean
  children: ReactNode
}) {
  const { t } = useLanguage()
  const container = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const drag = useRef<Drag | null>(null)
  const blockClick = useRef(false)
  const wheel = useRef({ last: 0, distance: 0, moved: false })
  // The first position selects the entire post. Media keep their zero-based indices.
  const index = selection === "all" ? 0 : selection + 1
  const limit = items.length

  function selectPosition(position: number) {
    if (position < 0 || position > limit || busy) return
    if (position === 0) strip.current!.scrollLeft = 0
    if (position !== index) choose(position === 0 ? "all" : position - 1)
  }

  useLayoutEffect(() => {
    const row = strip.current
    const button = selected.current
    if (!row || !button) return
    const edges = () => {
      row.toggleAttribute("data-left", row.scrollLeft > 1)
      row.toggleAttribute("data-right", row.scrollLeft + row.clientWidth < row.scrollWidth - 1)
    }
    const reveal = () => {
      if (index === 0) row.scrollLeft = 0
      const visible = row.getBoundingClientRect()
      const active = button.getBoundingClientRect()
      const pad = 16
      if (active.left < visible.left + pad) row.scrollLeft += active.left - visible.left - pad
      if (active.right > visible.right - pad) row.scrollLeft += active.right - visible.right + pad
      edges()
    }
    if (row.matches(":focus-within")) button.focus({ preventScroll: true })
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(row)
    row.addEventListener("scroll", edges)
    return () => {
      resize.disconnect()
      row.removeEventListener("scroll", edges)
    }
  }, [index, t])

  useEffect(() => {
    const root = container.current
    const row = strip.current
    if (!root || !row || busy) return
    const scroll = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || !(event.target instanceof Element)) return
      const inStrip = row.contains(event.target)
      if (!inStrip && !event.target.closest("[data-preview]")) return
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      const delta = (horizontal ? event.deltaX : event.deltaY) *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1)
      if (!delta) return
      if (inStrip && !horizontal && !event.shiftKey && row.scrollWidth > row.clientWidth) {
        event.preventDefault()
        row.scrollLeft += delta
        return
      }
      // Preserve ordinary vertical scrolling in short windows and pinch zoom.
      const dialog = root.closest("dialog")
      if (!horizontal && !event.shiftKey && dialog && dialog.scrollHeight > dialog.clientHeight) return
      event.preventDefault()
      const gesture = wheel.current
      // A trackpad gesture produces a long tail of events, including after the
      // next canvas mounts. Only advance once until it rests or reverses.
      if (event.timeStamp - gesture.last > 160 || gesture.distance * delta < 0) {
        gesture.distance = 0
        gesture.moved = false
      }
      gesture.last = event.timeStamp
      gesture.distance += delta
      if (!gesture.moved && Math.abs(gesture.distance) >= 32) {
        gesture.moved = true
        selectPosition(index + Math.sign(delta))
      }
    }
    root.addEventListener("wheel", scroll, { passive: false })
    return () => root.removeEventListener("wheel", scroll)
  }, [busy, index, limit, choose])

  if (items.length < 2) return children

  function begin(event: PointerEvent<HTMLDivElement>) {
    drag.current = null
    blockClick.current = false
    if (busy || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return
    const row = strip.current!
    const inStrip = row.contains(event.target)
    const slider = selected.current?.contains(event.target) ? row.getBoundingClientRect() : undefined
    if (inStrip ? !slider && event.pointerType !== "mouse" : !event.target.closest("[data-preview]")) return
    event.target.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
      scroll: inStrip ? row.scrollLeft : undefined, slider, moved: false }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    const dx = start.x - event.clientX
    if (Math.abs(dx) > 5) start.moved = true
    // Drag the active option onto another one. Crossing the strip edge pans the row instead.
    if (start.slider && event.clientX >= start.slider.left && event.clientX <= start.slider.right) return
    start.slider = undefined
    if (start.scroll !== undefined) strip.current!.scrollLeft = start.scroll + dx
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    drag.current = null
    if (start.scroll !== undefined) {
      blockClick.current = start.moved
      if (start.moved && start.slider && event.clientY >= start.slider.top && event.clientY <= start.slider.bottom) {
        const position = [...strip.current!.children].findIndex(button => {
          const rect = button.getBoundingClientRect()
          return event.clientX >= rect.left && event.clientX <= rect.right
        })
        selectPosition(position)
      }
      return
    }
    const dx = start.x - event.clientX
    if (Math.abs(dx) >= 32 && Math.abs(dx) > Math.abs(start.y - event.clientY)) {
      selectPosition(index + Math.sign(dx))
    }
  }

  function option(position: number) {
    const active = index === position
    return {
      ref: active ? selected : undefined,
      "aria-pressed": active,
      tabIndex: active ? 0 : -1,
      disabled: busy,
      onClick: () => selectPosition(position),
    }
  }

  return (
    <div ref={container} className="gallery" onPointerDown={begin} onPointerMove={move}
      onPointerUp={end} onPointerCancel={() => { drag.current = null }}>
      <div ref={strip} className="segments media-options mb-4" role="group" aria-label={t.sourceList}
        onClickCapture={event => {
          if (blockClick.current && event.detail > 0) event.stopPropagation()
        }}
        onKeyDown={event => {
          const next = event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1
            : event.key === "Home" ? 0 : event.key === "End" ? limit : undefined
          if (next === undefined || busy) return
          event.preventDefault()
          selectPosition(next)
        }}>
        <button className="download-all" title={t.batch.hint} {...option(0)}>
          <FolderDown size={15} aria-hidden="true" />{t.batch.download.replace("{count}", String(items.length))}
        </button>
        {items.map((item, i) => (
          <button key={i} {...option(i + 1)}>
            {(item.kind === "image" ? t.photoNumber : t.videoNumber).replace("{number}", String(item.index + 1))}
          </button>
        ))}
      </div>
      {children}
    </div>
  )
}
