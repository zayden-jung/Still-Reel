import { createLanguageStore } from "../i18n"
import { readPreferences } from "../preferences/chrome"
import type { TransferPlan } from "../transfer"
import type { Task } from "../resume"
import type { ProcessReport } from "./processor"

const url = "index-blob.html"
const holders = new Set<"index" | "queue">()

// The extension has a single offscreen document. An index write can finish
// while another file is still being assembled or Chrome is reading its Blob.
export function hold(owner: "index" | "queue") {
  return navigator.locks.request("still-reel:document", async () => {
    const contexts = await chrome.runtime.getContexts({ documentUrls: [chrome.runtime.getURL(url)] })
    if (!contexts.length) {
      const language = createLanguageStore(chrome.i18n.getUILanguage(), () => {})
      language.apply((await readPreferences()).language)
      await chrome.offscreen.createDocument({ url, reasons: ["BLOBS"], justification: language.messages().indexReason })
    }
    holders.add(owner)
  })
}

export function release(owner: "index" | "queue") {
  return navigator.locks.request("still-reel:document", async () => {
    if (!holders.delete(owner)) return
    if (owner === "queue") await chrome.runtime.sendMessage({ type: "still-reel:processor", stop: true }).catch(() => {})
    if (!holders.size) await chrome.offscreen.closeDocument().catch(() => {})
  })
}

export function isProcessor(sender: chrome.runtime.MessageSender) {
  return !sender.tab && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL(url)
}

export async function processor(task?: Task, plan?: TransferPlan): Promise<ProcessReport> {
  if (!holders.has("queue")) await hold("queue")
  const command = { type: "still-reel:processor", task, plan }
  try {
    return await chrome.runtime.sendMessage(command)
  } catch {
    // Recreate a discarded document, using only the persisted checkpoint.
    await hold("queue")
    return await chrome.runtime.sendMessage(command)
  }
}
