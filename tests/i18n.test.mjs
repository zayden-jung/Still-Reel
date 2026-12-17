import assert from "node:assert/strict"
import { test } from "node:test"
import { createLanguageStore, languageName, systemLanguage } from "../extension/i18n/index.ts"
import { languages } from "../extension/preferences/index.ts"
import zh from "../extension/i18n/zh.json" with { type: "json" }
import en from "../extension/i18n/en.json" with { type: "json" }

test("locale catalogs provide the same strings and interpolation slots", () => {
  function structure(value) {
    if (typeof value === "string") {
      assert.ok(value.trim())
      return (value.match(/\{\w+\}/g) ?? []).sort()
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, structure(child)]))
  }
  const store = createLanguageStore("en", assert.fail)
  for (const locale of languages.slice(1)) {
    store.apply(locale)
    const messages = store.messages()
    assert.equal(messages.locale, locale)
    assert.ok(messages.description.length <= 132)
    assert.equal(languageName(locale), messages.nativeName)
    assert.deepEqual(structure(messages), structure(en), locale)
  }
})

test("browser locales choose the supported language, script and fallback", () => {
  for (const [tag, expected] of Object.entries({
    "zh-Hant": "zh-TW", "zh_HK": "zh-TW", "zh-MO": "zh-TW", "zh-TW": "zh-TW",
    "zh-Hans-HK": "zh", "zh-CN": "zh", "zh-SG": "zh", "pt-BR": "pt-BR", "pt-PT": "pt-BR",
    "fr-CA": "fr", "es-419": "es", "de-AT": "de", "en-GB": "en", "ja-JP": "ja", ko: "ko", it: "en",
  })) assert.equal(systemLanguage(tag), expected)
  const store = createLanguageStore("ko-KR", assert.fail)
  store.apply("fr")
  store.apply("system")
  assert.equal(store.messages().locale, "ko")
  store.apply("__proto__")
  assert.equal(store.messages().locale, "ko")
})

test("language selection follows Chrome, persists user changes and handles external updates", () => {
  const persisted = []
  const store = createLanguageStore("zh-Hans", value => persisted.push(value))
  assert.equal(store.messages(), zh)
  const updates = []
  const stop = store.subscribe(() => updates.push(store.messages().action))
  store.toggle()
  assert.equal(store.messages(), en)
  store.apply("en")
  store.apply("zh")
  assert.deepEqual(persisted, ["en"])
  stop()
  store.apply("en")
  store.apply(null)
  assert.equal(store.messages(), zh)
  assert.deepEqual(updates, [en.action, zh.action])
})
