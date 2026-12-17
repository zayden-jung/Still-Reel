import { itemId, mediaPath, numberId, splitItem, type Page } from "./identity"

type Fields = Record<string, unknown>
type Size = { width: number; height: number }
type Track = { urls: string[]; mime: "audio/mp4" | "video/mp4"; codec: string; bytes: number; rate: number }
type Picture = Track & Size & { combined: boolean }
export type Details = { id: string; title: string; account?: string; publishedAt?: string; size?: Size }
export type Catalog = { id: string; duration: number; video: Picture[]; audio?: Track }
export type BiliPlan = Omit<Catalog, "video"> & { mode: "bilibili"; video: Picture }

function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}
function list(value: unknown, limit = 120) {
  return Array.isArray(value) ? value.slice(0, limit) as unknown[] : []
}
function text(value: unknown, limit = 160) {
  return typeof value === "string" ? value.trim().slice(0, limit) : ""
}
function amount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0
}
function size(value: Fields) {
  const width = amount(value.width), height = amount(value.height)
  if (width && height && Math.max(width, height) <= 16384) {
    return value.rotate === 1 ? { width: height, height: width } : { width, height }
  }
}

// Keep only the video metadata needed to resolve subsequent parts.
// The rest of a view/detail response can include viewer-specific fields.
export function viewMetadata(input: unknown) {
  const state = fields(input)
  const view = fields(state.videoData ?? state.View ?? state)
  return {
    bvid: text(view.bvid ?? state.bvid, 12), aid: numberId(view.aid ?? state.aid),
    cid: numberId(view.cid ?? state.cid), title: text(view.title, 220), pubdate: amount(view.pubdate),
    owner: { name: text(fields(view.owner).name) }, dimension: size(fields(view.dimension)),
    pages: list(view.pages, 2000).map(value => {
      const part = fields(value)
      return { cid: numberId(part.cid), page: part.page === undefined ? undefined : Number(numberId(part.page)),
        part: text(part.part, 70), dimension: size(fields(part.dimension)) }
    }),
  }
}

/** Resolve the current page to an exact part identity before consuming playback metadata. */
export function pageDetails(page: Page, initial: unknown): Details | undefined {
  const state = fields(initial)
  const view = fields(state.videoData ?? state.View ?? state)
  const id = page.video.startsWith("BV") ? view.bvid ?? state.bvid : "av" + numberId(view.aid ?? state.aid)
  if (id !== page.video) return
  const parts = Array.isArray(view.pages) ? view.pages : []
  const part = fields(parts[page.part - 1])
  if (part.page !== undefined && numberId(part.page) !== String(page.part)) return
  const cid = numberId(parts.length ? part.cid : page.part === 1 ? view.cid ?? state.cid : undefined)
  if (!cid) return
  const time = amount(view.pubdate) * 1000
  const title = text(view.title, 220) || page.video
  const label = text(part.part, 70)
  return {
    id: itemId({ ...page, cid }),
    title: parts.length > 1 ? title + " - P" + page.part + (label && label !== title ? " " + label : "") : title,
    account: text(fields(view.owner).name) || undefined,
    publishedAt: time && time < 8.64e15 ? new Date(time).toISOString() : undefined,
    size: size(fields(part.dimension ?? view.dimension)),
  }
}

function restricted(row: Fields) {
  return !!(row.is_drm || row.drm_tech_type || row.drm || row.is_preview || row.isPreview ||
    row.content_protection || row.contentProtection || row.widevine_pssh)
}

function track(row: Fields, cid: string, audio: boolean, combined: boolean): Track | undefined {
  if (restricted(row)) return
  const mime = audio ? "audio/mp4" : "video/mp4"
  const type = text(row.mimeType ?? row.mime_type).split(";")[0].toLowerCase()
  if (type && type !== mime) return
  const codec = text(row.codecs, 80)
  if (codec && !(audio ? /^mp4a\b/i : /^(avc[13]|av01|hev1|hvc1|vp09)\b/i).test(codec)) return
  const candidates = [row.baseUrl, row.base_url, row.url, ...list(row.backupUrl, 8), ...list(row.backup_url, 8)]
  const urls: string[] = []
  let file: string | undefined
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue
    const path = mediaPath(candidate, cid)
    if (!path || !path.endsWith(combined ? ".mp4" : ".m4s") || (file && path !== file)) continue
    file = path
    if (!urls.includes(candidate)) urls.push(candidate)
    if (urls.length === 6) break
  }
  if (urls.length) return { urls, mime, codec, bytes: amount(row.size), rate: amount(row.bandwidth) }
}

// Only retain downloadable tracks that the player already received.
// Never combine renditions from different responses or infer an address.
/** Extract compatible representations from playback data associated with the selected CID. */
export function catalog(details: Details, input: unknown, requestedCid?: string): Catalog | undefined {
  const item = splitItem(details.id)
  const envelope = fields(input)
  if (!item || (requestedCid !== undefined && requestedCid !== item.cid) ||
      (envelope.code !== undefined && envelope.code !== 0)) return
  const data = fields(envelope.data ?? envelope)
  const dash = fields(data.dash)
  if (restricted(data) || restricted(dash) || (data.cid !== undefined && numberId(data.cid) !== item.cid)) return
  const duration = amount(data.timelength) / 1000 || amount(dash.duration)
  if (!duration || duration > 86400 * 7) return
  const video: Picture[] = []
  if (Array.isArray(dash.video)) {
    for (const value of list(dash.video)) {
      const row = fields(value)
      const source = track(row, item.cid, false, false)
      const dimensions = size(row)
      if (source && dimensions) video.push({ ...source, ...dimensions, combined: false })
    }
    const sound = list(dash.audio)
    const audio = sound.flatMap(value => track(fields(value), item.cid, true, false) ?? [])
      .sort((a, b) => b.rate - a.rate)[0]
    // A playlist that advertised inaccessible audio must not silently
    // become a soundless export.
    if (video.length && (audio || !sound.length)) {
      video.sort((a, b) => b.width * b.height - a.width * a.height)
      return { id: details.id, duration, video, audio }
    }
  } else if (Array.isArray(data.durl) && data.durl.length === 1) {
    const row = fields(data.durl[0])
    const source = track(row, item.cid, false, true)
    const dimensions = size(row) ?? details.size
    if (source && dimensions) return { id: details.id, duration, video: [{ ...source, ...dimensions, combined: true }] }
  }
}

function validTrack(value: Track | undefined, cid: string, audio: boolean, combined: boolean) {
  if (!value || value.mime !== (audio ? "audio/mp4" : "video/mp4") || typeof value.codec !== "string" ||
      !/^[a-z0-9._-]{0,80}$/i.test(value.codec) || value.bytes !== amount(value.bytes) || value.rate !== amount(value.rate) ||
      !Array.isArray(value.urls) || !value.urls.length || value.urls.length > 6) return false
  const path = mediaPath(value.urls[0], cid)
  return !!path && path.endsWith(combined ? ".mp4" : ".m4s") && value.urls.every(url => mediaPath(url, cid) === path)
}

/** Revalidate the chosen tracks and their addresses at the transfer boundary. */
export function validPlan(plan: BiliPlan, id: string, audio: boolean) {
  const item = splitItem(id)
  if (!item || plan?.mode !== "bilibili" || plan.id !== id || !Number.isFinite(plan.duration) ||
      plan.duration <= 0 || plan.duration > 86400 * 7 || typeof plan.video?.combined !== "boolean" ||
      !size(plan.video) || !validTrack(plan.video, item.cid, false, plan.video.combined)) return false
  if (plan.video.combined || !audio) return plan.audio === undefined
  return validTrack(plan.audio, item.cid, true, false) &&
    mediaPath(plan.audio!.urls[0], item.cid) !== mediaPath(plan.video.urls[0], item.cid)
}

// A new signature or edge host can continue an existing file. A different
// object, codec, or audio selection starts a separate task.
export function fingerprint(plan: BiliPlan, id: string, audio: boolean) {
  if (!validPlan(plan, id, audio)) return
  const { cid } = splitItem(id)!
  return [id, ...[plan.video, plan.audio].flatMap(t => t ? [mediaPath(t.urls[0], cid), t.codec] : [])].join("|")
}

/** Choose a representation for the requested output dimensions and audio preference. */
export function select(data: Catalog, wanted: Size, sound: boolean): BiliPlan | undefined {
  const rank = (v: Picture) => /^avc/i.test(v.codec) ? 0 : /^av01/i.test(v.codec) ? 1 : 2
  const video = data.video.filter(v => v.width + 1 >= wanted.width && v.height + 1 >= wanted.height &&
    Math.abs(v.width * wanted.height / (v.height * wanted.width) - 1) < 0.02)
    .sort((a, b) => a.width * a.height - b.width * b.height || rank(a) - rank(b) || b.rate - a.rate)[0]
  if (!video) return
  const plan: BiliPlan = { mode: "bilibili", id: data.id, duration: data.duration,
    video, audio: sound && !video.combined ? data.audio : undefined }
  if (validPlan(plan, data.id, sound)) return plan
}

export function estimate(plan: BiliPlan) {
  const amount = (track: Track) => track.bytes || Math.round(track.rate * plan.duration / 8)
  const video = amount(plan.video), audio = plan.audio && amount(plan.audio)
  if (video && (!plan.audio || audio)) return video + (audio ?? 0)
}
