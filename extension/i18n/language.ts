import { catalogs, type Language } from "./catalogs.ts"

export function languageName(language: Language) {
  return catalogs[language].nativeName
}

function supported(value: unknown): value is Language {
  return typeof value === "string" && Object.hasOwn(catalogs, value)
}

/** Resolve Chrome’s locale to a supported interface language. */
export function systemLanguage(system: string): Language {
  const [language, ...region] = system.toLowerCase().replaceAll("_", "-").split("-")
  if (language === "zh") {
    if (region.includes("hans")) return "zh"
    return region.some(tag => ["hant", "tw", "hk", "mo"].includes(tag)) ? "zh-TW" : "zh"
  }
  if (language === "pt") return "pt-BR"
  return supported(language) ? language : "en"
}

/** Publish a consistent language and message catalog to subscribers. */
export function createLanguageStore(system: string, save: (language: Language) => void) {
  const fallback = systemLanguage(system)
  let language: Language = fallback
  const listeners = new Set<() => void>()

  function apply(preference: unknown) {
    const next = supported(preference) ? preference : fallback
    if (next === language) return
    language = next
    listeners.forEach(listener => listener())
  }

  function toggle() {
    apply(language === "zh" ? "en" : "zh")
    save(language)
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return { messages: () => catalogs[language], subscribe, apply, toggle }
}
