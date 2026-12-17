import { samePage, splitItem, videoPage } from "../bilibili"
import { fraction, publicInfo, running } from "../resume"
import { playerResponse, TransferError } from "../transfer"
import { splitX } from "../xmedia"
import { playbackResponse } from "../sites"
import { pinId, splitPin } from "../pinterest"
import { resolveCover } from "./x-cover"
import { channel, manage, type Command, type Management, type Reply } from "./queue"
import { isProcessor } from "./offscreen"
import { changeNative, nativeTasks } from "./native-tasks"
import { enqueue, matches, registerOldTasks, store } from "./task-store"
import { alarm, append, changeTask, fault, pump, type Handoff } from "./task-worker"

// Serialize short state transitions. Collection and encoding happen elsewhere.
let last: Promise<unknown> = Promise.resolve()
function serial<T>(action: () => Promise<T>): Promise<T> {
  const next = last.then(action, action)
  last = next.catch(() => {})
  return next
}

/** Derive the item identity from Chrome's sender metadata and the live top-level tab. */
function watch(sender: chrome.runtime.MessageSender, item?: string) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url || !sender.documentId ||
      !sender.tab?.id || sender.tab.incognito) return
  // After YouTube's same-document navigation, sender.url can still point
  // to the very first video. Chrome also supplies the tab's current URL.
  // Keep the document-origin check and never accept a page-supplied URL.
  const url = new URL(sender.tab.url ?? sender.url)
  if (url.origin !== new URL(sender.url).origin) return
  if (url.protocol === "https:" && /^(www\.)?(x|twitter)\.com$/.test(url.hostname) &&
      typeof item === "string" && splitX(item)) return item
  if (url.hostname === "www.bilibili.com" && samePage(videoPage(url.href), splitItem(item))) return item
  const pin = pinId(url.href)
  if (pin && splitPin(item) === pin) return item
  const id = url.searchParams.get("v")
  if (url.protocol === "https:" && /^(www\.)?youtube\.com$/.test(url.hostname) &&
      url.pathname === "/watch" && id && /^[\w-]{1,64}$/.test(id)) return id
}

/** Handle a content script command within the scope of its current media item. */
async function handle(id: string, message: Command, sender: chrome.runtime.MessageSender): Promise<Reply> {
  if (message.op === "start") return enqueue(id, message, sender.documentId!, sender.tab!.id!)
  const tasks = await (await store()).tasks()
  if (message.op === "active") {
    const active = tasks.find(t => t.clip.id === id && running(t.stage))
    return active ? { key: active.key } : {}
  }
  if (message.op !== "status") {
    // A watch page gets only its own submission, never the management list.
    const task = tasks.find(t => t.key === message.key && t.clip.id === id)
    if (!task) return {}
    if (message.op === "current") return { current: publicInfo(task) }
    if (message.op === "manager") {
      const url = chrome.runtime.getURL("popup.html?downloads")
      const [open] = await chrome.runtime.getContexts({
        contextTypes: ["TAB"], documentUrls: [url], windowIds: [sender.tab!.windowId],
      })
      if (open) await chrome.tabs.update(open.tabId, { active: true })
      else await chrome.tabs.create({ url, windowId: sender.tab!.windowId })
    }
    return {}
  }
  const current = tasks.find(t => matches(t, id, message.selection))
  if (!current) return {}
  const ratio = fraction(publicInfo(current))
  return { key: current.key, status: {
    end: ratio * current.duration, bytes: current.bytes, complete: ratio === 1, estimate: current.estimate,
  } }
}

/** Apply a manager action to a durable task or an extension-owned Chrome download. */
async function control(message: Management) {
  const db = await store()
  // Include late checkpoints left by tabs that were open during an update.
  if (message.op === "open") await registerOldTasks()
  if ("key" in message && typeof message.key === "string" &&
      ["pause", "resume", "remove", "restart"].includes(message.op)) {
    const task = (await db.tasks()).find(t => t.key === message.key)
    if (task) await changeTask(task, message.op)
    else if (message.key.startsWith("file:")) await changeNative(message.key, message.op)
  }
  return { items: [...(await db.tasks()).map(publicInfo), ...await nativeTasks()] }
}

/** Wire page commands, manager actions, processor replies and wake events into the worker queue. */
export function registerQueue(handoff: Handoff) {
  // Chrome supplies the document ID and status. No blocking, headers or
  // request body. Send only to the isolated script of that exact document.
  chrome.webRequest?.onResponseStarted.addListener(event => {
    const target = playerResponse(event)
    if (!target) return
    void chrome.tabs.sendMessage(target.tab, { type: "still-reel:player-address", url: target.address },
      { documentId: target.documentId }).catch(() => {})
  }, { urls: ["https://*.googlevideo.com/videoplayback*"] })

  chrome.webRequest?.onResponseStarted.addListener(event => {
    const target = playbackResponse(event)
    if (!target) return
    void chrome.tabs.sendMessage(target.tab, { type: "still-reel:x-player-address", url: target.address },
      { documentId: target.documentId }).catch(() => {})
  }, { urls: ["https://video.twimg.com/*", "https://video-s.twimg.com/*"] })

  const wake = () => serial(() => pump(handoff))
  function advance() { void wake().catch(() => {}) }

  // A discarded offscreen document cannot send the next pulse. A single
  // local alarm lets the worker resume downloading or encoding.
  chrome.alarms.onAlarm.addListener(event => {
    if (event.name === alarm) advance()
  })

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "still-reel:piece" && isProcessor(sender)) {
      void serial(() => append(message.key, message.token, message.piece)).then(respond,
        error => respond({ error: fault(error) }))
      return true
    }
    if (message?.type === "still-reel:pulse" && isProcessor(sender)) {
      void wake().then(() => respond(true), () => respond(false))
      return true
    }
    if (message?.type === manage && sender.id === chrome.runtime.id && !sender.tab?.incognito &&
        sender.url === chrome.runtime.getURL("popup.html?downloads")) {
      void serial(() => control(message)).then(value => {
        respond(value)
        if (message.op !== "list" && message.op !== "open") advance()
      }, () => respond({ error: true }))
      return true
    }
    if (message?.type !== channel) return
    const id = watch(sender, message.item)
    if (!id) { respond({ error: "backgroundUnsupported" }); return }
    if (message.op === "cover") {
      if (!splitX(id)) { respond({ error: "backgroundUnsupported" }); return }
      // Resolve cover metadata outside the serialized state transitions.
      void resolveCover(id, message).then(start => serial(() => handle(id, start, sender))).then(reply => {
        advance()
        respond(reply)
      }, error => respond({ error: error instanceof TransferError ? error.key : "transferInterrupted" }))
      return true
    }
    void serial(() => handle(id, message, sender)).then(reply => {
      respond(reply)
      if (message.op === "start") advance()
    }, error => respond({ error: fault(error) }))
    return true
  })

  chrome.runtime.onStartup.addListener(advance)
  void serial(async () => {
    await registerOldTasks()
    advance()
  }).catch(() => {})
}
