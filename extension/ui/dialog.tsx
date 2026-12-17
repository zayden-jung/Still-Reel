import { X } from "lucide-react"
import { useLayoutEffect, useRef, type ReactNode } from "react"
import { useLanguage } from "./language"
import logo from "./logo.svg"

export function Dialog({ children, close, label }: {
  children: ReactNode
  close: () => void
  label?: string
}) {
  const { t } = useLanguage()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="panel" aria-label={label ?? t.action} onCancel={event => { event.preventDefault(); close() }}
      onClick={event => { if (event.target === ref.current) close() }}>
      <div className="p-6">
        <header className="mb-5 flex items-center justify-between">
          <span className="flex items-center gap-2 font-semibold">
            <img src={logo} alt="" width={23} height={23} /> {t.brand}
          </span>
          <button className="icon" aria-label={t.close} onClick={close}><X size={19} /></button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
