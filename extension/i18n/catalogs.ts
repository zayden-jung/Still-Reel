import en from "./en.json" with { type: "json" }
import zh from "./zh.json" with { type: "json" }
import traditional from "./zh-TW.json" with { type: "json" }
import ja from "./ja.json" with { type: "json" }
import ko from "./ko.json" with { type: "json" }
import es from "./es.json" with { type: "json" }
import fr from "./fr.json" with { type: "json" }
import de from "./de.json" with { type: "json" }
import brazilian from "./pt-BR.json" with { type: "json" }

export const catalogs = { en, zh, "zh-TW": traditional, ja, ko, es, fr, de, "pt-BR": brazilian } satisfies Record<string, typeof en>
export type Language = keyof typeof catalogs
export type Failure = keyof typeof en.errors
