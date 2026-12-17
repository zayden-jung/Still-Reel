import { hold, release } from "./offscreen"
import { completedResource, indexPath, managedIndex, openLibrary, type Resource, type Transfer } from "../library"
import { readPreferences } from "../preferences/chrome"
import { store as checkpoints } from "./task-store"

const db = openLibrary()
const active = new Map<number, Transfer>()
const checking = new Map<number, Promise<void>>()
const ready = db.then(async store => {
  for (const job of await store.transfers()) active.set(job.id, job)
})

export function failed() {
  void chrome.storage.local.set({ indexError: true }).catch(() => {})
}

/** Journal an extension-owned Chrome download before handling its terminal events. */
export async function track(job: Transfer) {
  await ready
  await (await db).track(job)
  active.set(job.id, job)
}

/** Store a completed resource and schedule a coalesced JSON export. */
export async function record(resource: Resource, id?: number, queued?: boolean) {
  await (await db).save(resource, id, queued)
  schedule()
}

/** Serialize terminal checks for one download ID, including checks resumed after worker startup. */
async function settle(id: number) {
  await ready
  if (!active.has(id)) return
  // A terminal event may arrive while we are still checking a restored transfer.
  const previous = checking.get(id)
  const next = (previous ?? Promise.resolve()).then(() => checkTransfer(id))
  checking.set(id, next)
  try {
    await next
  } finally {
    if (checking.get(id) === next) checking.delete(id)
  }
}

async function checkTransfer(id: number) {
  const job = active.get(id)
  if (!job) return
  // Query only an ID registered by this extension. Chrome may have added a
  // duplicate suffix or the user may have changed the filename.
  const [file] = await chrome.downloads.search({ id })
  if (file?.state === "in_progress") return
  const matches = job.url ? file?.url === job.url : file?.byExtensionId === chrome.runtime.id
  if (file?.state === "interrupted" && file.canResume && !job.url && matches) {
    const tasks = await (await checkpoints()).tasks()
    if (tasks.some(task => task.downloadId === id)) return
  }
  if (file?.state === "complete" && matches && !file.incognito) {
    await record(completedResource(job, file), id, job.queued)
    if (job.ticket) {
      // Finish any in-flight transfer registered before the queue upgrade.
      const db = await checkpoints()
      await db.remove(job.ticket.key, job.ticket.revision).catch(() => {})
    }
  } else {
    await (await db).discard(id)
  }
  active.delete(id)
}

chrome.downloads.onChanged.addListener(delta => {
  if (delta.state?.current === "complete" || delta.state?.current === "interrupted") {
    void settle(delta.id).catch(failed)
  }
})
chrome.downloads.onErased.addListener(id => { void settle(id).catch(failed) })

// Coalesce bursts of completed items. Only one writer can own the index at a time.
let timer: ReturnType<typeof setTimeout> | undefined
let writer = Promise.resolve()
let suggestion: (chrome.downloads.FilenameSuggestion & { url: string }) | undefined

export function indexSuggestion(url: string) {
  if (suggestion?.url !== url) return
  const { filename, conflictAction } = suggestion
  return { filename, conflictAction }
}

function schedule() {
  clearTimeout(timer)
  timer = setTimeout(() => { void flush() }, 500)
}

function flush(manual = false) {
  clearTimeout(timer)
  const pending = writer.then(() => publish(manual))
  writer = pending.catch(failed)
  return pending
}

function indexDownload(id: number) {
  return new Promise<chrome.downloads.DownloadItem>((resolve, reject) => {
    function stop() {
      clearTimeout(timeout)
      chrome.downloads.onChanged.removeListener(changed)
    }
    function fail() { stop(); reject(new Error()) }
    function check() {
      void chrome.downloads.search({ id }).then(([file]) => {
        if (file?.state === "in_progress") return
        stop()
        if (file?.state === "complete") resolve(file)
        else reject(new Error())
      }, fail)
    }
    function changed(delta: chrome.downloads.DownloadDelta) {
      if (delta.id === id && delta.state) check()
    }
    const timeout = setTimeout(fail, 20_000)
    chrome.downloads.onChanged.addListener(changed)
    check()
  })
}

async function snapshot() {
  await hold("index")
  const result = await chrome.runtime.sendMessage({ type: "still-reel:index-blob" })
  if (!result?.url?.startsWith("blob:" + chrome.runtime.getURL("")) || !Number.isSafeInteger(result.count)) {
    throw new Error()
  }
  return result as { url: string; count: number }
}

/** Write the current catalog revision to the canonical JSON path and confirm completion in Chrome. */
async function publish(manual: boolean) {
  if (!manual && !(await readPreferences()).autoIndex) return
  const store = await db
  const [revision, previous] = await Promise.all([store.revision(), store.published()])
  if (!revision || (revision === previous?.revision && previous.path === indexPath)) return

  let indexUrl: string | undefined
  try {
    const { url, count } = await snapshot()
    indexUrl = url
    // The user may have disabled automatic writes while the snapshot was prepared.
    if (!manual && !(await readPreferences()).autoIndex) return
    const filename = indexPath
    const conflictAction = "overwrite"
    suggestion = { url, filename, conflictAction }
    const id = await chrome.downloads.download({ url, filename, conflictAction, saveAs: false })
    const result = await indexDownload(id)
    const path = managedIndex(result.filename)
    if (path !== indexPath || result.url !== url) throw new Error()
    // Mark the revision published only after Chrome confirms the expected filename and blob.
    await store.publish({ revision, path, count })
    await chrome.storage.local.set({ indexError: false, indexPath: path, indexCount: count })
  } finally {
    suggestion = undefined
    if (indexUrl) await chrome.runtime.sendMessage({ type: "still-reel:index-release", url: indexUrl }).catch(() => {})
    await release("index")
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "still-reel:publish" || sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL("popup.html?index") || sender.tab?.incognito) return
  void (async () => {
    const manual = message.force === true
    if (manual) await (await db).refresh()
    await flush(manual)
  })().then(() => respond(true), () => respond(false))
  return true
})

// The worker can go away between filename determination, completion and the
// delayed JSON write. Resume the journal without scanning other downloads.
void ready.then(async () => {
  await Promise.all([...active.keys()].map(settle))
  schedule()
}).catch(failed)
