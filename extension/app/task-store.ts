import { estimate as biliEstimate, fingerprint as biliIdentity, permalink, splitItem } from "../bilibili"
import { filename } from "../files"
import { createLanguageStore } from "../i18n"
import { sourceUrl } from "../library"
import { accountName, directory, publicationDate } from "../preferences"
import { readPreferences } from "../preferences/chrome"
import { compatible, openCheckpoints, progress, running, type Checkpoint, type Clip, type Task } from "../resume"
import type { Selection } from "../exporter"
import type { Start } from "./queue"
import { identity, replaced, validPlan, type TransferPlan } from "../transfer"
import { splitX, validX } from "../xmedia"
import { splitPin, validPinPlan } from "../pinterest"

const slot = (key: string) => "still-reel:source:" + key
type Binding = { plan: TransferPlan; tab: number }
/** Build a site-specific compatibility key before associating a transfer plan with a task. */
export function fingerprint(plan: TransferPlan, selection: Selection, id: string) {
  const pin = splitPin(id)
  if (plan.mode === "pinterest") {
    if (pin && validPinPlan(plan, selection.resolution)) return id + "|" + plan.video.kind + "|" + new URL(plan.video.url).pathname
    return
  }
  if (pin) return
  if (plan.mode === "bilibili") return biliIdentity(plan, id, selection.audio)
  if (splitItem(id)) return
  const x = splitX(id)
  if (plan.mode === "x") return x?.media === plan.id && validX(plan) ? id : undefined
  return !x && validPlan(plan, selection) ? identity(plan) : undefined
}
/** Read the current session's transfer plan and originating tab for a saved task. */
export async function binding(key: string): Promise<Binding | undefined> {
  return (await chrome.storage.session.get(slot(key)))[slot(key)] as Binding | undefined
}
export const forget = (key: string) => chrome.storage.session.remove(slot(key))

/** Accept a replacement plan from the originating tab only when its media identity still matches. */
export async function refresh(task: Task) {
  const previous = await binding(task.key)
  if (!previous || !task.input || task.refreshed) return false
  const plan: TransferPlan | undefined = await chrome.tabs.sendMessage(previous.tab, {
    type: "still-reel:refresh-source", id: task.clip.id, selection: task.selection,
    size: { width: task.clip.width, height: task.clip.height },
  }, { frameId: 0 }).catch(() => undefined)
  if (!plan || fingerprint(plan, task.selection, task.clip.id) !== task.input.identity) return false
  if (plan.mode === "x" || plan.mode === "bilibili" || plan.mode === "pinterest") {
    if (previous.plan.mode !== plan.mode || JSON.stringify(plan) === JSON.stringify(previous.plan)) return false
  } else if (previous.plan.mode === "x" || previous.plan.mode === "bilibili" || previous.plan.mode === "pinterest" ||
      !replaced(previous.plan, plan)) return false
  await chrome.storage.session.set({ [slot(task.key)]: { plan, tab: previous.tab } })
  return true
}

const db = openCheckpoints()
export const store = () => db

function validSize(size: { width: number; height: number }) {
  return [size.width, size.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384)
}

export function valid(clip: Clip, id: string) {
  return clip.id === id && Number.isFinite(clip.duration) && clip.duration > 0 && validSize(clip) &&
    clip.tracks.length <= 2 && (!clip.tracks.length || clip.tracks.filter(t => t.kind === "video").length === 1) &&
    clip.tracks.every(t => (t.kind === "audio" || t.kind === "video") && t.mime.length <= 256 &&
      t.mime.startsWith(t.kind + "/") && /\/(mp4|webm)\b/i.test(t.mime))
}

function quality(clip: Clip, selection: Selection) {
  const size = selection.resolution ?? clip
  return Math.min(size.width, size.height)
}

function videoName(title: string, edge: number, format: Selection["format"], audio: boolean | undefined,
  labels: { silent: string; brand: string }) {
  const suffix = edge + "p" + (audio ? "" : " - " + labels.silent)
  return filename(title, suffix, format, labels.brand)
}

export async function withOutputQuality(task: Task, edge: number | undefined): Promise<Task> {
  if (!edge || edge === task.quality) return task
  const language = createLanguageStore(chrome.i18n.getUILanguage(), () => {})
  language.apply((await readPreferences()).language)
  return { ...task, quality: edge,
    name: videoName(task.title, edge, task.selection.format, task.audio, language.messages()) }
}

export function matches(task: Task, id: string, selection: Selection) {
  // Presentation fields can change once the stored tracks are inspected.
  // Use requested options to keep a saving task tied to its original click.
  return task.clip.id === id && running(task.stage) && task.selection.preset === selection.preset &&
    task.selection.audio === selection.audio && task.format === selection.format &&
    quality(task.clip, task.selection) === quality(task.clip, selection)
}

async function create(clip: Clip, selection: Selection, title: string, account?: string, publishedAt?: string) {
  const settings = await readPreferences()
  const { folder, dateSource } = settings
  const language = createLanguageStore(chrome.i18n.getUILanguage(), () => {})
  language.apply(settings.language)
  const labels = language.messages()
  const edge = quality(clip, selection)
  const now = Date.now()
  const x = splitX(clip.id)
  const bili = splitItem(clip.id)
  const pin = splitPin(clip.id)
  const site = bili ? "bilibili" : pin ? "pinterest" : x ? "x" : "youtube"
  const link = bili ? permalink(bili) : sourceUrl(site, pin ?? x?.post ?? clip.id, account)
  const task: Task = {
    key: crypto.randomUUID(), title: title.trim().slice(0, 300) || clip.id, clip, selection, stage: "queued",
    created: now, attempts: 0, advanced: now, duration: clip.duration, end: 0, bytes: 0, quality: edge,
    audio: selection.audio, format: selection.format, site, sourceUrl: link,
    name: videoName(title, edge, selection.format, selection.audio, labels),
    folder: directory(folder, site + ".com", "video", { account, publishedAt, dateSource, time: new Date(now) }),
    origin: { site, sourceUrl: link, type: "video",
      account: account ? accountName(account) : null, publishedDate: publicationDate(publishedAt) ?? null },
  }
  return task
}

/** Validate a download request, reuse a matching job when possible and persist its starting state. */
export async function enqueue(id: string, request: Start, documentId: string, tab: number) {
  const { clip, selection, seed, title, account, publishedAt, plan } = request
  if (clip.id !== id) return { error: "changed" } as const
  if (splitItem(id) && (plan?.mode !== "bilibili" || seed.length || plan.duration !== clip.duration ||
      plan.video?.width !== clip.width || plan.video?.height !== clip.height ||
      clip.tracks.length !== (plan.audio ? 2 : 1))) return { error: "sourceUnavailable" } as const
  if (splitPin(id) && (plan?.mode !== "pinterest" || seed.length || !validPinPlan(plan, selection.resolution) ||
      plan.video.duration !== clip.duration || plan.video.width !== clip.width || plan.video.height !== clip.height ||
      clip.tracks.length !== 1 || clip.tracks[0].mime !== "video/mp4")) return { error: "sourceUnavailable" } as const
  if (!(request.probe instanceof Blob)) return { error: "backgroundUnsupported" } as const
  if (!valid(clip, id) || typeof title !== "string" || typeof selection.audio !== "boolean" ||
      !["mp4", "webm"].includes(selection.format) || (selection.resolution && !validSize(selection.resolution)) ||
      (selection.preset && !["standard", "small", "high"].includes(selection.preset)) ||
      (seed.length && seed.length !== clip.tracks.length)) return { error: "backgroundUnsupported" } as const
  const tasks = await (await db).tasks()
  const existing = tasks.find(task => matches(task, id, selection))
  if (existing) return { key: existing.key, duplicate: true }
  const task = await create(clip, selection, title, account, publishedAt)
  if (seed.length) {
    // A page seed may start a job only when every selected track covers the full clip.
    if (plan || !seed.every(part => part.ranges.some(([from, to]) => from === 0 && to >= clip.duration - 0.12))) {
      return { error: "sourceUnavailable" } as const
    }
    await (await db).append(clip, "page:" + documentId, undefined, seed, task)
  } else {
    const key = plan && fingerprint(plan, selection, id)
    if (!plan || !key) return { error: "sourceUnavailable" } as const
    // Retain saved bytes only when the source and export selection still match.
    const retry = tasks.find(old => old.stage === "failed" && old.input?.identity === key &&
      (plan.mode === "x" ? Math.abs(old.duration - clip.duration) < 0.25 && old.clip.width === clip.width &&
        old.clip.height === clip.height : compatible(old.clip, clip)) &&
      old.format === task.format && old.quality === task.quality && old.audio === task.audio &&
      old.selection.preset === selection.preset)
    const estimate = plan.mode === "bilibili" ? biliEstimate(plan)
      : plan.mode !== "x" && plan.mode !== "pinterest" && plan.video.bytes && (!selection.audio || !plan.audio || plan.audio.bytes)
      ? plan.video.bytes + (selection.audio ? plan.audio?.bytes ?? 0 : 0) : undefined
    const next: Task = retry
      ? { ...retry, stage: "queued", error: undefined, httpStatus: undefined, attempts: 0, refreshed: false }
      : { ...task, estimate, input: { mode: plan.mode, identity: key, offsets: {} } }
    // Signed URLs expire. Keep them in this browser session only.
    await chrome.storage.session.set({ [slot(next.key)]: { plan, tab } })
    try { await (await db).write(next) } catch (error) { await forget(next.key); throw error }
    return { key: next.key }
  }
  return { key: task.key }
}

// v1 persisted only the clip and its checkpoint, even for a zero-length
// prefix. Register every such record once, without opening any watch page.
async function recover(state: Checkpoint) {
  const { clip, key, revision, updated } = state
  const format = clip.tracks.some(t => t.mime.includes("webm")) ? "webm" : "mp4"
  const audio = clip.tracks.some(t => t.kind === "audio" || /mp4a|opus|vorbis/i.test(t.mime))
  const task = await create(clip, { audio, format }, clip.id)
  const { end, bytes } = progress(state)
  await (await db).write({ ...task, key, revision, stage: "paused", end, bytes, created: updated })
}

/** Expose legacy checkpoints as paused jobs so the manager can resume or remove them. */
export async function registerOldTasks() {
  const database = await db
  const tasks = new Set((await database.tasks()).map(t => t.key))
  for (const state of await database.heads()) if (!tasks.has(state.key)) await recover(state)
}
