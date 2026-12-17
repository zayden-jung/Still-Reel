import { mediaKind, sourceUrl, type Origin, type Transfer } from "../library"
import { accountName, directory, publicationDate, siteName } from "../preferences"
import { migratePreferences, readPreferences } from "../preferences/chrome"
import { failed, indexSuggestion, record, track } from "./catalog"
import { registerQueue } from "./jobs"

chrome.runtime.onInstalled.addListener(() => { void migratePreferences().catch(() => {}) })

// Bind a suggestion to one user export before Chrome assigns its filename.
// Ignore every unrelated browser download. No file bytes cross this channel.
const pending = new Map<string, Pick<Transfer, "origin" | "folder" | "ticket" | "queued"> & { filename: string }>()

/** Validate a page save and associate its output name with one Chrome download. */
async function register(value: unknown, sender: chrome.runtime.MessageSender, submit: boolean) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url ||
      !value || typeof value !== "object" || !("name" in value)) return false
  const { name } = value
  const page = new URL(sender.url)
  if (page.protocol !== "https:" || !/^(www\.)?(youtube|twitter|x)\.com$/.test(page.hostname) ||
      typeof name !== "string" || /[\\/:*?"<>|\p{Cc}]/u.test(name) || name.startsWith(".")) return false
  const direct = "type" in value && value.type === "still-reel:direct"
  const kind = direct ? "video" : mediaKind(name)
  if (!kind) return false
  const { folder, dateSource } = await readPreferences()
  const account = "account" in value && typeof value.account === "string" ? value.account : undefined
  const time = "time" in value && typeof value.time === "number" ? new Date(value.time) : new Date()
  if (!Number.isFinite(time.getTime())) return false
  const publishedAt = "publishedAt" in value && typeof value.publishedAt === "string" ? value.publishedAt : undefined
  const site = siteName(page.hostname)
  const origin: Origin = {
    site, type: kind, account: account ? accountName(account) : null,
    sourceUrl: sourceUrl(site, "id" in value ? value.id : null, account),
    publishedDate: publicationDate(publishedAt) ?? null,
  }
  if (direct) {
    const bytes = "bytes" in value ? value.bytes : null
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return false
    if (!sender.tab?.incognito) {
      await record({ ...origin, name, bytes, path: null, savedAt: new Date().toISOString() }).catch(failed)
    }
    return name
  }
  const url = "url" in value ? value.url : null
  if (typeof url !== "string" || !url.startsWith("blob:" + page.origin + "/")) return false
  const path = directory(folder, page.hostname, kind, { account, time, dateSource, publishedAt })
  const filename = path ? path + "/" + name : name
  // The filename listener also runs for downloads started by this worker.
  // Register before submitting or Chrome can use the blob UUID as the name.
  pending.set(url, { filename, folder: path, origin })
  setTimeout(() => pending.delete(url), 30_000)
  if (submit) {
    try {
      await chrome.downloads.download({ url, filename, conflictAction: "uniquify" })
    } catch (error) {
      pending.delete(url)
      throw error
    }
  }
  return filename
}

registerQueue(async (task, url) => {
  const filename = task.folder ? task.folder + "/" + task.name : task.name!
  const entry = { filename, folder: task.folder, origin: task.origin, queued: true }
  pending.set(url, entry)
  setTimeout(() => { if (pending.get(url) === entry) pending.delete(url) }, 30_000)
  try {
    return await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false })
  } catch (error) {
    pending.delete(url)
    throw error
  }
})

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const submit = message?.type === "still-reel:submit"
  if (!submit && message?.type !== "still-reel:save" && message?.type !== "still-reel:direct") return
  void register(message, sender, submit).then(respond, () => respond(false))
  return true
})

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const entry = pending.get(item.url)
  if (!entry) return suggest(indexSuggestion(item.url))
  const local = item.url.startsWith("blob:")
  if (!local && item.byExtensionId !== chrome.runtime.id) return suggest()
  pending.delete(item.url)
  const { filename, folder, origin, ticket, queued } = entry
  const accept = () => suggest({ filename, conflictAction: "uniquify" })
  if (item.incognito) return accept()
  // Hold Chrome's filename decision until the pending transfer is durable.
  void track({
    id: item.id, url: local ? item.url : undefined, folder, origin, ticket, queued, name: filename.split("/").at(-1), created: Date.now(),
  }).catch(failed).then(accept)
  return true
})
