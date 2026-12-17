import type { PreferenceStore } from "../preferences"
import { createLanguageStore } from "./language.ts"

export function loadLanguage(settings: PreferenceStore) {
  const store = createLanguageStore(chrome.i18n.getUILanguage(), language => {
    void settings.save({ language })
  })
  const update = () => store.apply(settings.read().language)
  update()
  settings.subscribe(update)
  return store
}
