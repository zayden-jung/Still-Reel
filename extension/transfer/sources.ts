export type Kind = "video" | "audio"
export type Format = {
  itag: number
  mime: string
  width: number
  height: number
  audio: boolean
  bytes: number
  modified: string
  bitrate: number
  url?: string
  xtags?: string
  language?: string
  primary?: boolean
}
export type SourceKind = "player" | "timing" | "metadata"
export type Session = { url: string; config: string; clientVersion: string; clientName: number; source?: SourceKind }
export type Catalog = { id: string; duration: number; formats: Format[]; session?: Session }
export type Plan = {
  mode: "file" | "ranges" | "sabr"
  video: Format
  audio?: Format
  session?: Session
}
type Choice = { format: "mp4" | "webm"; audio: boolean; resolution?: { width: number; height: number }; preset?: string }

/** Recognize permitted YouTube media endpoints before a page-provided address is used. */
export function mediaURL(raw: unknown): URL | undefined {
  if (typeof raw !== "string" || raw.length > 16_384) return
  try {
    const link = new URL(raw)
    if (link.protocol === "https:" && !link.username && !link.password && !link.port &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.googlevideo\.com$/.test(link.hostname) &&
        link.pathname === "/videoplayback" && !link.hash) return link
  } catch { /* Untrusted page data. */ }
}

// A refusal alone says nothing about the lifetime of a media address.
export function expired(link: URL, now = Date.now()) {
  const values = link.searchParams.getAll("expire")
  if (values.length !== 1 || !/^\d{1,12}$/.test(values[0])) return false
  const seconds = Number(values[0])
  return seconds > 0 && seconds * 1000 <= now
}

/** Read the identity of a complete, still-current SABR endpoint. */
export function sabrKey(link: URL) {
  const p = link.searchParams
  if (p.getAll("id").length !== 1 || p.get("sabr") !== "1" || p.has("sq") || p.has("range") ||
      p.has("itag") || p.has("s") || p.get("source")?.includes("live") || expired(link)) return
  return p.get("id") || undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

function number(value: unknown, limit = Number.MAX_SAFE_INTEGER) {
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : 0
  return Number.isSafeInteger(n) && n > 0 && n <= limit ? n : 0
}

function text(value: unknown, max: number) {
  return typeof value === "string" && value.length <= max ? value : ""
}

function address(value: Record<string, unknown>) {
  const plain = mediaURL(value.url)
  if (plain) return plain
  const fields = new URLSearchParams(text(value.signatureCipher ?? value.cipher, 32_768))
  const link = mediaURL(fields.get("url"))
  if (!link || fields.has("s")) return
  const name = fields.get("sp") ?? "signature"
  const signature = fields.get("sig") ?? fields.get("signature")
  if (signature && /^(sig|signature|lsig)$/.test(name)) link.searchParams.set(name, signature)
  return link
}

function fullMedia(link: URL) {
  const params = link.searchParams
  return !params.has("sabr") && !params.has("ump") && !params.has("sq") && !params.has("range") &&
    !params.has("s") && !params.get("source")?.includes("live")
}

// Prefer the URL the current page actually used. Do not reuse requests for
// an ad or an earlier SPA video just because they used the same format ID.
function format(raw: unknown, observed: URL[]): Format | undefined {
  const f = record(raw)
  const mime = text(f.mimeType, 256)
  const itag = number(f.itag, 65535)
  if (!itag || !/^(video|audio)\/(webm|mp4)(?:;|$)/i.test(mime) || f.drmFamilies || f.licenseInfos) return
  const video = mime.startsWith("video/")
  const width = video ? number(f.width, 16384) : 0
  const height = video ? number(f.height, 16384) : 0
  if (video && (!width || !height)) return
  const audio = !video || Boolean(f.audioQuality || f.audioChannels || /mp4a|opus|vorbis/i.test(mime))
  const original = address(f)
  const modified = text(f.lastModified, 32) || original?.searchParams.get("lmt") || ""
  const bytes = number(f.contentLength ?? original?.searchParams.get("clen"))
  const match = observed.find(link => {
    const p = link.searchParams
    if (p.has("ump") || p.has("sabr") || p.has("sq") || number(p.get("itag")) !== itag) return false
    if (original?.searchParams.has("id") && p.get("id") !== original.searchParams.get("id")) return false
    return !!bytes && number(p.get("clen")) === bytes && !!modified && modified === p.get("lmt")
  })
  const link = match ? new URL(match) : original
  if (match && link && !/(^|,)range(,|$)/.test(link.searchParams.get("sparams") ?? "")) {
    link.searchParams.delete("range")
  }
  const track = record(f.audioTrack)
  return {
    itag, mime, width, height, audio, bytes, modified,
    bitrate: number(f.bitrate), xtags: text(f.xtags, 1024), language: text(track.id, 64),
    primary: track.audioIsDefault === true,
    url: link && fullMedia(link) ? link.href : undefined,
  }
}

// Extract only public media metadata for the selected watch ID. No headers,
// cookies, player scripts or full page response enter extension storage.
export function catalog(id: string, response: unknown, requests: string[] = [], client?: unknown): Catalog | undefined {
  const raw = record(response)
  const details = record(raw.videoDetails)
  const status = record(raw.playabilityStatus).status
  const stream = record(raw.streamingData)
  if (!/^[\w-]{1,64}$/.test(id) || details.videoId !== id || details.isLive ||
      (status && status !== "OK") || stream.drmFamilies || stream.licenseInfos) return
  const observed = requests.slice(-120).reverse().map(mediaURL).filter((url): url is URL => !!url && !expired(url))
  const input = [stream.formats, stream.adaptiveFormats].flatMap(list => Array.isArray(list) ? list.slice(0, 120) : [])
  const formats = input.map(f => format(f, observed)).filter((f): f is Format => !!f)
  const duration = Math.max(...input.map(f => number(record(f).approxDurationMs, 604_800_000))) / 1000
  const length = duration > 0 ? duration : number(details.lengthSeconds, 604_800)
  if (!length || !formats.some(f => f.width)) return
  const result: Catalog = { id, formats, duration: length }
  const common = record(record(raw.playerConfig).mediaCommonConfig)
  const config = text(record(common.mediaUstreamerRequestConfig).videoPlaybackUstreamerConfig, 262_144)
    .replace(/%3d/gi, "=").replace(/%2b/gi, "+").replace(/%2f/gi, "/")
  const advertised = mediaURL(stream.serverAbrStreamingUrl)
  if (advertised && config && /^[\w+/=-]+$/.test(config)) {
    const key = advertised.searchParams.get("id")
    const actual = observed.find(link => key && sabrKey(link) === key) ?? advertised
    const clientVersion = text(record(client).clientVersion ?? actual.searchParams.get("cver"), 80)
    const clientName = number(record(client).clientName, 10000) || 1
    if (clientVersion) result.session = { url: actual.href, config, clientVersion, clientName,
      source: actual === advertised ? "metadata" : "timing" }
  }
  return result
}

export function dimensions(list: Catalog) {
  return list.formats.filter(f => f.width && (f.url || list.session))
    .sort((a, b) => b.height * b.width - a.height * a.width)
    .filter((f, i, all) => all.findIndex(other => other.width === f.width && other.height === f.height) === i)
    .map(({ width, height }) => ({ width, height }))
}

/** Rank eligible YouTube transport plans by the requested size, format and audio selection. */
export function selectSource(list: Catalog, choice: Choice, current: { width: number; height: number }): Plan | undefined {
  const size = choice.resolution ?? current
  const edge = Math.min(size.width, size.height)
  const target = "/" + choice.format
  const audio = list.formats.filter(f => !f.width && f.audio)
  const candidates: { plan: Plan; score: number }[] = []
  for (const video of list.formats) {
    const distance = Math.min(video.width, video.height) - edge
    if (distance < -1 || video.width * size.height / size.width < video.height * 0.94 ||
        video.width * size.height / size.width > video.height * 1.06) continue
    const same = Math.abs(video.width - size.width) <= 1 && Math.abs(video.height - size.height) <= 1
    const native = video.mime.includes(target)
    const prefer = (same ? 1_000_000 : -distance * 100) + (native ? 10_000 : 0)
    if (video.url && (video.audio || !choice.audio)) {
      const single = same && native && video.audio === choice.audio && !choice.preset
      candidates.push({ plan: { mode: single ? "file" : "ranges", video }, score: prefer + (single ? 4000 : 2000) })
    }
    if (video.audio) continue
    for (const sound of audio) {
      const matches = sound.mime.includes(target)
      const score = prefer + (matches ? 500 : 0) + (sound.primary ? 600 : 0) + Math.min(400, sound.bitrate / 1000)
      if (video.url && sound.url && choice.audio) {
        candidates.push({ plan: { mode: "ranges", video, audio: sound }, score: score + 2000 })
      }
      if (list.session && video.modified && sound.modified) {
        candidates.push({ plan: { mode: "sabr", video, audio: sound, session: list.session }, score })
      }
    }
  }
  return candidates.sort((a, b) => b.score - a.score)[0]?.plan
}

// Recheck every destination in the privileged context, including redirect
// destinations selected by a streaming server. Never accept arbitrary URLs.
export function validPlan(plan: Plan, choice: Choice) {
  const valid = (f: Format, kind: Kind) => f && f.mime.startsWith(kind + "/") &&
    /\/(mp4|webm)(?:;|$)/.test(f.mime) && f.mime.length <= 256 && !!number(f.itag, 65535) &&
    (kind === "audio" || (!!number(f.width, 16384) && !!number(f.height, 16384))) &&
    (f.bytes === 0 || !!number(f.bytes)) && typeof f.modified === "string" && f.modified.length <= 32
  if (!valid(plan.video, "video") || (plan.audio && !valid(plan.audio, "audio"))) return false
  if (choice.audio && !plan.audio && !plan.video.audio) return false
  if (plan.mode === "sabr") return !!plan.audio && !!plan.session && !!mediaURL(plan.session.url) &&
    !!text(plan.session.config, 262_144) && !!text(plan.session.clientVersion, 80) && !!number(plan.session.clientName)
  if (plan.mode !== "file" && plan.mode !== "ranges") return false
  if (plan.mode === "file" && (plan.audio || choice.preset || plan.video.audio !== choice.audio ||
      !plan.video.mime.includes("/" + choice.format))) return false
  return [plan.video, ...(plan.audio ? [plan.audio] : [])].every(f => {
    const url = mediaURL(f.url)
    return !!url && fullMedia(url)
  })
}

/** Describe the selected encoding without including a signed media address. */
export function identity(plan: Plan) {
  const key = (f: Format) => [f.itag, f.modified, f.width, f.height, f.mime, f.bytes, f.language, f.xtags]
  return JSON.stringify([plan.mode, key(plan.video), plan.audio && key(plan.audio)])
}
