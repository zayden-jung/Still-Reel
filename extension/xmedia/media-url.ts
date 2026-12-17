import type { Size } from "./types.ts"

// Accept the two actual video hosts only, without rewriting a signed URL.
// Validate the raw path before URL normalization can erase a dot segment.
export function videoAddress(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 4096 || /[#\s\\]/.test(raw) || /\/(?:\.|%2e){1,2}\//i.test(raw)) return
  const match = /^https:\/\/video(?:-s)?\.twimg\.com\/(?:ext_tw_video|amplify_video)\/(\d{1,22})\/(?:pu\/)?((?:vid|aud|pl)\/[\w./-]+)(?:\?.*)?$/.exec(raw)
  if (match) return { id: match[1], path: match[2] }
}

export function mediaPath(raw: unknown, id: string) {
  const address = videoAddress(raw)
  if (address && address.id === id) return address.path
}

export function fileSize(raw: unknown, id: string): Size | undefined {
  const path = mediaPath(raw, id)
  const match = path && /^vid\/(?:avc1\/)?(\d{1,5})x(\d{1,5})\/[\w-]+\.mp4$/.exec(path)
  if (!match) return
  const width = Number(match[1])
  const height = Number(match[2])
  if (width && height && Math.max(width, height) <= 16384) return { width, height }
}

export function playlist(raw: unknown, id: string) {
  const path = mediaPath(raw, id)
  return !!path && path.startsWith("pl/") && path.endsWith(".m3u8")
}
