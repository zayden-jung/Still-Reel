import { fileSize, mediaId, playlist, posterId, validX, videoAddress, type XMedia } from "../xmedia"
import { checkedResponse, TransferError, type Request } from "./ranges"
import { parsePlaylist, xPlaylistAddress, type PlaylistAddress } from "./x-playlist"

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function duration(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value / 1000
}

// Only the requested post's own media can supply a URL. In particular, do
// not recursively search quoted posts, replies, cards or suggested content.
export function publicVideos(data: unknown, post: string): XMedia[] {
  if (!mediaId(post) || !record(data) || data.id_str !== post ||
    (data.__typename !== undefined && data.__typename !== "Tweet")) return []
  const videos = new Map<string, XMedia>()
  function add(entry: unknown, player: boolean) {
    if (!record(entry) || (!player && entry.type !== "video" && entry.type !== "animated_gif")) return
    const availability = player ? entry.mediaAvailability : entry.ext_media_availability
    if (record(availability) && availability.status !== "available") return
    const info = player ? entry : entry.video_info
    if (!record(info) || !Array.isArray(info.variants)) return
    const poster = posterId(player ? entry.poster : entry.media_url_https)
    const key = typeof entry.media_key === "string" ? /^\d+_(\d+)$/.exec(entry.media_key)?.[1] : undefined
    const claimed = player ? undefined : entry.id_str ?? key
    if (claimed !== undefined && (!mediaId(claimed) || (poster && poster !== claimed))) return
    const variants = info.variants.slice(0, 64).filter(record)
    const matching = new Set(variants.map(item => videoAddress(item.url ?? item.src)?.id).filter(mediaId))
    const id = poster ?? claimed ?? (matching.size === 1 ? [...matching][0] : undefined)
    if (!mediaId(id) || !matching.has(id)) return
    const result = videos.get(id) ?? { id, files: [], playlists: [] }
    result.duration ??= duration(info.duration_millis ?? info.durationMs)
    const files = new Set(result.files)
    const lists = new Set(result.playlists)
    for (const item of variants) {
      const url = item.url ?? item.src
      const type = item.content_type ?? item.type
      if (typeof url !== "string" || typeof type !== "string") continue
      if (type === "video/mp4" && fileSize(url, id)) files.add(url)
      if (/^application\/(?:x-mpegurl|vnd\.apple\.mpegurl)$/i.test(type) && playlist(url, id)) lists.add(url)
    }
    if (files.size || lists.size) videos.set(id, {
      id, files: [...files], playlists: [...lists], duration: result.duration,
    })
  }
  if (Array.isArray(data.mediaDetails)) for (const item of data.mediaDetails.slice(0, 16)) add(item, false)
  add(data.video, true)
  return [...videos.values()]
}

// X's public embedded Post widget uses a deterministic parameter derived
// from the public post number. No viewer credentials or page URL are used.
export async function lookupVideos(post: string, signal: AbortSignal, send: Request = fetch) {
  if (!mediaId(post)) throw new TransferError("sourceRejected")
  signal.throwIfAborted()
  const endpoint = new URL("https://cdn.syndication.twimg.com/tweet-result")
  endpoint.searchParams.set("id", post)
  endpoint.searchParams.set("lang", "en")
  endpoint.searchParams.set("token", (Number(post) / 1e15 * Math.PI).toString(36).replace(/[.0]/g, ""))
  const response = await send(endpoint.href, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  })
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel().catch(() => {})
    throw new TransferError("xLookupEmpty", response.status)
  }
  await checkedResponse(response)
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel().catch(() => {})
    throw new TransferError("xLookupEmpty", response.status)
  }
  const json = await limitedText(response, 1_048_576, "xLookupEmpty")
  signal.throwIfAborted()
  let data: unknown
  try { data = JSON.parse(json) }
  catch { throw new TransferError("xLookupEmpty", response.status) }
  const result = publicVideos(data, post)
  if (!result.length) throw new TransferError("xLookupEmpty", response.status)
  return result
}

async function limitedText(response: Response, maxBytes: number, issue: "xLookupEmpty" | "notMedia") {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new TransferError(issue, response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) throw new TransferError(issue, response.status)
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return text + decoder.decode()
}

export async function readPlaylist(response: Response, url: string, audio: boolean, allowed: PlaylistAddress) {
  return parsePlaylist(await limitedText(response, 4_000_000, "notMedia"), url, audio, allowed)
}

// An unloaded card can already have a master playlist but no MP4 URL,
// dimensions or clock. Read at most the master and one finite variant for
// metadata. Actual segments are fetched only by the resumable queue.
export async function coverSources(post: string, id: string, available: XMedia | undefined,
  signal: AbortSignal, send: Request = fetch) {
  if (!mediaId(post) || !mediaId(id) || (available && (available.id !== id || !validX({ ...available, mode: "x" })))) {
    throw new TransferError("sourceRejected")
  }
  signal.throwIfAborted()
  const list = async (url: string) => {
    if (!playlist(url, id)) throw new TransferError("sourceRejected")
    signal.throwIfAborted()
    const reply = await send(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal })
    return readPlaylist(await checkedResponse(reply), url, false, xPlaylistAddress(id))
  }
  async function describe(media: XMedia) {
    const sizes = media.files.flatMap(url => fileSize(url, id) ?? [])
    let seconds = media.duration && Number.isFinite(media.duration) && media.duration > 0 ? media.duration : undefined
    const root = media.playlists[0]
    if (root && (!seconds || !sizes.length)) {
      const master = await list(root)
      if (!sizes.length) for (const { width, height } of master.streams) {
        if (width && height && Math.max(width, height) <= 16384) sizes.push({ width, height })
      }
      const variant = master.streams[0]?.url
      const parts = (!seconds || !sizes.length) && variant && variant !== root ? (await list(variant)).parts : master.parts
      seconds ??= parts.at(-1)?.end
      if (!sizes.length) {
        const size = fileSize(parts[0]?.init?.url, id) ?? fileSize(parts[0]?.url, id)
        if (size) sizes.push(size)
      }
    }
    if (!seconds) throw new TransferError("xLookupEmpty")
    if (!sizes.length) throw new TransferError("xResolutionMissing")
    return { media, sizes, duration: seconds }
  }
  if (available) {
    try { return await describe(available) }
    catch (error) {
      if (!(error instanceof TransferError) || !["xLookupEmpty", "xResolutionMissing", "sourceUnavailable",
        "accessDenied"].includes(error.key)) throw error
    }
  }
  const media = (await lookupVideos(post, signal, send)).find(item => item.id === id)
  if (!media) throw new TransferError("xLookupEmpty")
  return describe(media)
}
