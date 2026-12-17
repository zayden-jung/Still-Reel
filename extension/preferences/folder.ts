import type { Kind, Preferences } from "./model.ts"

export const folderTokens = ["{site}", "{type}", "{time}", "{account}"] as const

export function siteName(hostname: string) {
  return hostname.toLowerCase().replace(/^www\./, "").replace(/\.com$/, "")
}

function localDate(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-")
}

// Keep calendar dates unchanged. Convert a timestamp with a timezone to the user's local day.
export function publicationDate(value: unknown) {
  if (typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return
  const day = value.slice(0, 10)
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || new Date(day).toISOString().slice(0, 10) !== day) return
  return value.length === 10 ? day : localDate(date)
}

const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

// A publisher name comes from the page, never from the trusted folder template.
export function accountName(value: unknown) {
  if (typeof value !== "string") return "unknown"
  const clean = value.normalize("NFC").replace(/[\\/:*?"<>|{}\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ").trim().replace(/^@/, "").replace(/^[. ]+/, "")
  const name = Array.from(clean).slice(0, 48).join("").replace(/[. ]+$/, "")
  return name && !reserved.test(name) ? name : "unknown"
}

function validPath(path: string) {
  return path === "" || path.split("/").every(part =>
    part.length > 0 && part === part.trim() && !part.startsWith(".") && !part.endsWith(".") &&
    new TextEncoder().encode(part).length <= 240 &&
    !/[\\:*?"<>|{}\p{Cc}]/u.test(part) && !reserved.test(part))
}

type FolderContext = {
  account?: string
  time?: Date
  dateSource?: Preferences["dateSource"]
  publishedAt?: string
}

/** Resolve the user's folder template to a path relative to Chrome's downloads folder. */
export function directory(template: string, hostname: string, kind: Kind, context: FolderContext = {}) {
  const published = context.dateSource === "published" ? publicationDate(context.publishedAt) : undefined
  const base = template.replaceAll("{site}", siteName(hostname)).replaceAll("{type}", kind)
    .replaceAll("{time}", published ?? localDate(context.time ?? new Date()))
  const path = base.replaceAll("{account}", () => accountName(context.account))
  // Long or repeated account tokens can overflow an otherwise valid component.
  return validPath(path) ? path : base.replaceAll("{account}", "unknown")
}

// Chrome accepts relative folders. Do not silently repair an unsafe template.
export function validFolder(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 120) return false
  if (value === "") return true
  return validPath(directory(value, "twitter.com", "video"))
}
