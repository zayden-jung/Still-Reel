import type { Rendition } from "./types.ts"

export function pinMedia(raw: unknown, kind: "mp4" | "hls" | "segment") {
  if (typeof raw !== "string" || raw.length > 4096 || /[#\s\\]|\/(?:\.{1,2})\//.test(raw)) return false
  const path = /^https:\/\/v1\.pinimg\.com\/videos\/([\w./-]+)(?:\?.*)?$/.exec(raw)?.[1]
  return !!path && (kind === "mp4" ? /\.mp4$/i : kind === "hls" ? /\.m3u8$/i : /\.(?:mp4|m4[asv]|cmf[av]|ts)$/i).test(path)
}

export function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 16384
}

export function validPinVideo(video: Rendition | undefined) {
  return video && (video.kind === "mp4" || video.kind === "hls") && pinMedia(video.url, video.kind) &&
    dimension(video.width) && dimension(video.height) && Number.isFinite(video.duration) && video.duration > 0 &&
    video.duration <= 86400
}
