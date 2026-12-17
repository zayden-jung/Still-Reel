import { openLibrary, type Transfer } from "../library"
import type { Action, TaskInfo } from "../resume"

const library = openLibrary()

async function registered(job: Transfer) {
  if (job.queued || (job.origin.site !== "x" && job.origin.site !== "twitter")) return
  const [file] = await chrome.downloads.search({ id: job.id })
  if (file && !file.incognito && file.url === job.url && file.state === "in_progress") return file
}

export async function nativeTasks() {
  const db = await library
  const [history, transfers] = await Promise.all([db.history(), db.transfers()])
  const items: TaskInfo[] = history.map(({ key, file }) => ({
    key, title: file.name, stage: "completed", format: file.name.split(".").at(-1) ?? "",
    site: "x", sourceUrl: file.sourceUrl, bytes: file.bytes, duration: 0, end: 0,
    created: file.savedAt ? Date.parse(file.savedAt) : 0,
  }))
  for (const job of transfers) {
    const file = await registered(job)
    if (!file) continue
    const title = job.name ?? file.filename.split(/[\\/]/).at(-1) ?? ""
    items.push({
      key: "file:" + job.id, title, stage: file.paused ? "paused" : "saving",
      site: "x", sourceUrl: job.origin.sourceUrl, bytes: file.bytesReceived, estimate: Math.max(0, file.totalBytes),
      format: title.split(".").at(-1) ?? "", created: job.created ?? Date.parse(file.startTime), duration: 0, end: 0,
    })
  }
  return items
}

export async function changeNative(key: string, op: Action) {
  const db = await library
  const job = (await db.transfers()).find(item => "file:" + item.id === key)
  const file = job && await registered(job)
  if (op === "remove") {
    if (file) await chrome.downloads.cancel(file.id)
    await db.hide(key)
  } else if (file) {
    if (op === "pause" && !file.paused) await chrome.downloads.pause(file.id)
    if (op === "resume" && file.paused) await chrome.downloads.resume(file.id)
  }
}
