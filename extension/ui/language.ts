import { createContext, useContext, useSyncExternalStore } from "react"
import type { createLanguageStore } from "../i18n"

export type LanguageStore = ReturnType<typeof createLanguageStore>
export const LanguageContext = createContext<LanguageStore | null>(null)

export function siteLabel(site: string) {
  return site === "youtube" ? "YouTube" : site === "bilibili" ? "Bilibili" : site === "pinterest" ? "Pinterest" : "X"
}

export function useLanguage() {
  const store = useContext(LanguageContext)!
  const t = useSyncExternalStore(store.subscribe, store.messages)
  return { t, toggle: store.toggle }
}

export function fileSize(bytes: number, units: { mb: string; gb: string }) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + " " + units.gb
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 2 : 1) + " " + units.mb
}

export function timeLabel(seconds: number) {
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const pad = (n: number) => String(n).padStart(2, "0")
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" : "") +
    pad(minutes % 60) + ":" + pad(total % 60)
}
