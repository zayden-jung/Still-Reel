import type { Format } from "../media"

type Extension = Format | "png" | "webp" | "jpg" | "avif"

export function filename(title: string, suffix: string, format: Extension, fallback: string) {
  const clean = title.replace(/[\\/:*?"<>|\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim()
  const base = Array.from(clean).slice(0, 52).join("").replace(/^[. ]+/, "") || fallback
  return base + " - " + suffix + "." + format
}
