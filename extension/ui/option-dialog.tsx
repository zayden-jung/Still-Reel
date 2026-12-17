import { Check, X } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import { useLanguage } from "./language"

export type Option = {
  name: string
  detail?: string
  selected: boolean
  disabled?: boolean
  choose: () => void
}

export function OptionDialog({ label, options, hint, close }: {
  label: string
  options: Option[]
  hint?: string
  close: () => void
}) {
  const { t } = useLanguage()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const current = dialog.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled')
      ?? dialog.querySelector<HTMLButtonElement>('button[aria-pressed]:enabled')
    current?.focus()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} aria-label={label} className="panel option-dialog"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
      onClick={event => { event.stopPropagation(); if (event.target === ref.current) close() }}>
      <div>
        <header className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">{label}</h2>
          <button className="icon" type="button" aria-label={t.close} onClick={close}><X size={18} /></button>
        </header>
        <div className="option-list" onKeyDown={event => {
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
          const buttons = Array.from(event.currentTarget.querySelectorAll("button:enabled")) as HTMLButtonElement[]
          if (!buttons.length) return
          event.preventDefault()
          event.stopPropagation()
          const index = buttons.indexOf(event.target as HTMLButtonElement)
          const offset = event.key === "ArrowUp" ? -1 : 1
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
            (index + offset + buttons.length) % buttons.length
          buttons[next].focus()
        }}>
          {options.map(({ name, detail, selected, disabled, choose }) => (
            <button type="button" key={name} disabled={disabled} aria-pressed={selected}
              onClick={() => { choose(); close() }}>
              <span className="font-medium">{name}</span>
              {detail && <span className="text-[12px] text-muted tabular-nums">{detail}</span>}
              <span className="ml-auto flex w-4 justify-end">{selected && <Check size={16} strokeWidth={2.5} />}</span>
            </button>
          ))}
        </div>
        {hint && <p className="mt-3 text-[12px] leading-relaxed text-muted">{hint}</p>}
      </div>
    </dialog>
  )
}
