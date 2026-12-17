import type { Dimensions } from "../media"
import { fileSize, mediaId as identifier, playlist, posterId, type XMedia } from "../xmedia"
import { playerResource } from "./x-resources"

export { identifier, posterId }

export const requestVariants = "still-reel:x-variants"
export const receiveVariants = "still-reel:x-variants-ready"

type Variant = Dimensions & { url: string; bitrate: number }
type Clip = { id: string; variants: Variant[]; playlists: string[]; duration?: number }
export type PostVideos = Map<string, Clip[]>

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

// Validate the URL again in the isolated world. Never follow an arbitrary
// page-supplied URL or derive a new CDN path from a thumbnail.
function variant(url: unknown, id: string, bitrate: unknown): Variant | undefined {
  if (typeof url !== "string" || url.length > 2048 || typeof bitrate !== "number" ||
      !Number.isSafeInteger(bitrate) || bitrate < 0) return
  const size = fileSize(url, id)
  if (size) return { url, bitrate, ...size }
}

function clips(media: unknown[]): Clip[] {
  const videos: Clip[] = []
  for (const item of media) {
    if (!record(item) || (item.type !== "video" && item.type !== "animated_gif")) continue
    const key = typeof item.media_key === "string" ? /^\d+_(\d+)$/.exec(item.media_key)?.[1] : undefined
    const id = item.id_str ?? key ?? posterId(item.media_url_https)
    if (!identifier(id)) return []
    const info = item.video_info
    const list = record(info) && Array.isArray(info.variants) ? info.variants : []
    const variants = list.flatMap(value => {
      if (!record(value) || value.content_type !== "video/mp4") return []
      return variant(value.url, id, value.bitrate ?? value.bit_rate ?? 0) ?? []
    })
    const playlists = list.flatMap(value => record(value) && typeof value.url === "string" &&
      /^(?:application\/(?:x-mpegurl|vnd\.apple\.mpegurl)|audio\/mpegurl)$/i.test(String(value.content_type)) &&
      playlist(value.url, id) ? [value.url] : [])
    const duration = record(info) && typeof info.duration_millis === "number" ? info.duration_millis / 1000 : undefined
    videos.push({ id, variants, playlists, duration })
  }
  return videos
}

// A detail response may put variants in entities.media and leave only
// placeholders in extended_entities. Preserve the authoritative ordering
// of the slots. Fill missing variants only by exact media ID, never by index.
function postClips(legacy: Record<string, unknown>) {
  const result: Clip[] = []
  for (const source of [legacy.extended_entities, legacy.entities]) {
    if (!record(source) || !Array.isArray(source.media)) continue
    const items = clips(source.media)
    if (!result.length) result.push(...items)
    else for (const clip of result) {
      const other = items.find(item => item.id === clip.id)
      if (!other) continue
      if (!clip.variants.length) clip.variants = other.variants
      if (!clip.playlists.length) clip.playlists = other.playlists
      clip.duration ??= other.duration
    }
  }
  return result
}

// X nests posts in timelines, quotes and detail responses. Retain only the
// post/media IDs and rendition metadata, never a response or tweet object.
export function rememberVideos(data: unknown, store: PostVideos) {
  const pending = [data]
  const visited = new WeakSet<object>()
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== "object" || visited.has(node)) continue
    visited.add(node)
    if (record(node)) {
      const legacy = record(node.legacy) ? node.legacy : node
      const post = node.rest_id ?? legacy.id_str
      if (identifier(post) && (legacy.extended_entities || legacy.entities)) {
        const videos = postClips(legacy)
        if (videos.some(video => video.variants.length || video.playlists.length)) {
          store.delete(post)
          store.set(post, videos)
          if (store.size > 128) store.delete(store.keys().next().value!)
        }
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") pending.push(child)
    }
  }
}

export function matchMedia(data: unknown, poster: string | undefined, index: number, count: number,
  resources: string[] | ((id: string) => string[]) = []): XMedia | undefined {
  const list = Array.isArray(data) ? data : []
  const candidate = poster ? list.find(item => item?.id === poster) : list.length === count ? list[index] : undefined
  const id = poster ?? candidate?.id
  if (!identifier(id)) return
  const variants: Variant[] = Array.isArray(candidate?.variants) ? candidate.variants.flatMap((item: unknown) =>
    record(item) ? variant(item.url, id, item.bitrate) ?? [] : []) : []
  const files = variants.sort((a, b) => b.bitrate - a.bitrate).map(v => v.url)
  const playlists: string[] = Array.isArray(candidate?.playlists)
    ? candidate.playlists.filter((url: unknown) => playlist(url, id)) : []
  // Never guess a filename. A matching thumbnail can identify media that
  // arrived before our post observer, even on a page with multiple players.
  const children: string[] = []
  const observedFiles: string[] = []
  for (const url of typeof resources === "function" ? resources(id) : resources) {
    const resource = playerResource(url)
    if (resource?.id !== id) continue
    if (resource.kind === "master") playlists.push(url)
    else if (resource.kind === "rendition") children.push(url)
    else observedFiles.push(url)
  }
  // The master carries the audio group and resolution list. A random MP4
  // observed during HLS playback can be just a decoder initialization box.
  if (!playlists.length) playlists.push(...children)
  if (!playlists.length) files.push(...observedFiles)
  if (files.length || playlists.length) return {
    id, files: [...new Set(files)], playlists: [...new Set(playlists)],
    duration: Number.isFinite(candidate?.duration) && candidate.duration > 0 ? candidate.duration : undefined,
  }
}

export function matchClip(data: unknown, poster: string | undefined, index: number, count: number) {
  const media = matchMedia(data, poster, index, count)
  if (!media?.files.length) return
  return (size: Dimensions) => media.files.find(url => {
    const dim = fileSize(url, media.id)
    return dim?.width === size.width && dim.height === size.height
  })
}

export function postVariants(post: string) {
  if (!identifier(post)) return
  let result: unknown
  function receive(event: Event) {
    const raw = (event as CustomEvent).detail
    if (typeof raw !== "string" || raw.length > 128_000) return
    try {
      const value = JSON.parse(raw)
      if (value?.post === post) result = value.clips
    } catch { /* Ignore malformed events from the page. */ }
  }
  document.addEventListener(receiveVariants, receive, { once: true })
  try {
    document.dispatchEvent(new CustomEvent(requestVariants, { detail: post }))
    return result
  } finally {
    document.removeEventListener(receiveVariants, receive)
  }
}
