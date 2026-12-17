import { mediaPath, playlist, type Size } from "../xmedia"
import { TransferError } from "./ranges"

type Range = { offset: number; length: number }
export type Resource = { url: string; range?: Range }
export type Part = Resource & { init?: Resource; start: number; end: number; boundary: boolean }
export type Stream = Partial<Size> & { url: string; bandwidth: number; audio?: string }
export type PlaylistAddress = (url: string, list: boolean) => boolean

export function xPlaylistAddress(id: string): PlaylistAddress {
  return (url, list) => list ? playlist(url, id) : /\.(?:mp4|m4[asv]|ts)$/i.test(mediaPath(url, id) ?? "")
}

function attributes(line: string) {
  const values = new Map<string, string>()
  for (const match of line.matchAll(/(?:^|,)\s*([A-Z0-9-]+)=("[^"]*"|[^,]+)/g)) {
    values.set(match[1], match[2].replace(/^"|"$/g, ""))
  }
  return values
}

function range(value: string, implicit?: number): Range {
  const match = /^(\d+)(?:@(\d+))?$/.exec(value)
  const length = Number(match?.[1])
  const offset = Number(match?.[2] ?? implicit)
  if (!Number.isSafeInteger(length + offset) || length <= 0 || offset < 0) throw new TransferError("wrongRange")
  return { offset, length }
}

// Only fixed-duration, unencrypted playlists belonging to this media ID.
// Sequence numbers are local to one playlist, never a cross-stream cursor.
export function parsePlaylist(text: string, base: string, audio: boolean, allowed: PlaylistAddress) {
  if (!allowed(base, true) || text.length > 4_000_000 || !/^#EXTM3U\s/.test(text.trim())) {
    throw new TransferError("notMedia")
  }
  const address = (path: string, list: boolean) => {
    let url: string
    try { url = new URL(path, base).href } catch { throw new TransferError("sourceRejected") }
    if (!allowed(url, list)) throw new TransferError("sourceRejected")
    return url
  }
  const streams: (Stream & { group?: string })[] = []
  const groups = new Map<string, string>()
  const parts: Part[] = []
  let init: Resource | undefined
  let pending: Map<string, string> | undefined
  let duration: number | undefined
  let bytes: string | undefined
  let start = 0
  let boundary = true
  let ended = false
  for (const raw of text.trim().split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith("#")) {
      const [tag] = line.split(":", 1)
      const value = line.slice(tag.length + 1)
      if (tag === "#EXT-X-KEY" || tag === "#EXT-X-SESSION-KEY") {
        if (attributes(value).get("METHOD") !== "NONE") throw new TransferError("protected")
      } else if (tag === "#EXT-X-MEDIA" && audio) {
        const attrs = attributes(value)
        const group = attrs.get("GROUP-ID")
        const uri = attrs.get("URI")
        if (group && uri && attrs.get("TYPE") === "AUDIO" && (!groups.has(group) || attrs.get("DEFAULT") === "YES")) {
          groups.set(group, address(uri, true))
        }
      } else if (tag === "#EXT-X-STREAM-INF") pending = attributes(value)
      else if (tag === "#EXT-X-MAP") {
        const attrs = attributes(value)
        const uri = attrs.get("URI")
        if (!uri) throw new TransferError("missingSegment")
        const spec = attrs.get("BYTERANGE")
        const next = { url: address(uri, false), range: spec ? range(spec) : undefined }
        boundary ||= next.url !== init?.url || next.range?.offset !== init?.range?.offset ||
          next.range?.length !== init?.range?.length
        init = next
      } else if (tag === "#EXTINF") {
        duration = Number(value.split(",")[0])
        if (!Number.isFinite(duration) || duration <= 0) throw new TransferError("missingSegment")
      } else if (tag === "#EXT-X-BYTERANGE") bytes = value
      else if (tag === "#EXT-X-DISCONTINUITY") boundary = true
      else if (tag === "#EXT-X-GAP") throw new TransferError("missingSegment")
      else if (tag === "#EXT-X-ENDLIST") ended = true
      continue
    }
    if (pending) {
      const size = /^(\d+)x(\d+)$/i.exec(pending.get("RESOLUTION") ?? "")
      streams.push({ url: address(line, true), group: pending.get("AUDIO"),
        width: size ? Number(size[1]) : undefined, height: size ? Number(size[2]) : undefined,
        bandwidth: Number(pending.get("BANDWIDTH")) || 0 })
      pending = undefined
    } else {
      if (!duration || ended) throw new TransferError("missingSegment")
      const url = address(line, false)
      const previous = parts.at(-1)
      const offset = previous?.url === url && previous.range ? previous.range.offset + previous.range.length : undefined
      const end = Math.round((start + duration) * 1e6) / 1e6
      parts.push({ url, init, boundary, start, end, range: bytes ? range(bytes, offset) : undefined })
      boundary = false
      duration = undefined
      bytes = undefined
      start = end
    }
  }
  if (pending || duration || (streams.length && parts.length)) throw new TransferError("notMedia")
  if (streams.length) {
    for (const stream of streams) if (stream.group) stream.audio = groups.get(stream.group)
    return { streams, parts }
  }
  if (!parts.length || !ended) throw new TransferError("missingSegment")
  return { streams, parts }
}

export function orderStreams(streams: Stream[], size: Size) {
  const aspect = size.width / size.height
  const same = streams.filter(s => !s.width || !s.height || Math.abs(s.width / s.height / aspect - 1) < 0.015)
  const distance = (s: Stream) => !s.width ? Infinity : s.width >= size.width - 1
    ? Math.abs(s.width - size.width) : 16384 + size.width - s.width
  return same.sort((a, b) => distance(a) - distance(b) || b.bandwidth - a.bandwidth)
}
