import { catalog, itemId, numberId, pageDetails, splitItem, videoPage, viewMetadata, type Catalog, type Details } from "../bilibili"

const globals = window as Window & { __INITIAL_STATE__?: unknown; __playinfo__?: unknown }
const play = /^\/x\/player\/(?:wbi\/)?(?:ugc\/)?playurl$/
const view = /^\/x\/web-interface\/(?:wbi\/)?view(?:\/detail)?$/
const recent = new Map<string, { order: number; data?: Catalog; video: string }>()
const views = new Map<string, ReturnType<typeof viewMetadata>>()
let sequence = 0

function details() {
  const page = videoPage(location.href)
  if (!page) return
  return pageDetails(page, views.get(page.video) ?? globals.__INITIAL_STATE__)
}

// Some players consume the embedded catalog and clear the global while
// starting up. Retain only its normalized tracks until the player updates it.
function capture() {
  if (!globals.__playinfo__ || !globals.__INITIAL_STATE__) return
  const page = videoPage(location.href)
  const item = page && pageDetails(page, globals.__INITIAL_STATE__)
  if (!page || !item) return
  const cid = splitItem(item.id)!.cid
  const data = catalog(item, globals.__playinfo__)
  if (!data) return
  if (!recent.has(cid)) recent.set(cid, { order: 0, data, video: page.video })
  if (!views.has(page.video)) views.set(page.video, viewMetadata(globals.__INITIAL_STATE__))
  startup.disconnect()
}
const startup = new MutationObserver(capture)
startup.observe(document, { childList: true, subtree: true })
document.addEventListener("DOMContentLoaded", () => { startup.disconnect(); capture() }, { once: true })

function endpoint(raw: string) {
  if (!raw.startsWith("https://api.bilibili.com/x/")) return
  const url = new URL(raw)
  if (play.test(url.pathname) || view.test(url.pathname)) return url
}

function observe(url: URL, response: unknown, order: number) {
  const page = videoPage(location.href)
  if (!page) return
  if (view.test(url.pathname)) {
    const body = response as { code?: number; data?: unknown }
    if (body?.code !== 0) return
    const found = viewMetadata(body.data)
    const video = page.video.startsWith("BV") ? found.bvid : "av" + found.aid
    if (!/^(?:BV[a-zA-Z0-9]{10}|av[1-9]\d{0,19})$/.test(video)) return
    views.delete(video)
    views.set(video, found)
    if (views.size > 4) views.delete(views.keys().next().value!)
  } else {
    const cid = numberId(url.searchParams.get("cid"))
    if (!cid || (recent.get(cid)?.order ?? 0) > order) return
    const bid = url.searchParams.get("bvid")
    const aid = url.searchParams.get("avid") ?? url.searchParams.get("aid")
    const video = (page.video.startsWith("BV") ? bid : aid && "av" + aid) || page.video
    // A prefetch can finish before history updates. It may only be used
    // later if the page independently resolves to this exact CID.
    const item = details()
    const source = splitItem(item?.id)?.cid === cid && item ? item : { id: itemId({ ...page, video, cid }), title: "" }
    const data = catalog(source, response, cid)
    recent.delete(cid)
    recent.set(cid, { order, data, video })
    if (recent.size > 6) recent.delete(recent.keys().next().value!)
  }
  document.dispatchEvent(new Event("still-reel:bili-updated"))
}

// Observe only player and video metadata replies, without reading headers,
// request bodies or credentials, or changing the response seen by the page.
const original = window.fetch
window.fetch = function (...args) {
  const order = ++sequence
  const pending = original.apply(this, args)
  void pending.then(async response => {
    const url = response.ok && endpoint(response.url)
    if (url) observe(url, await response.clone().json(), order)
  }).catch(() => {})
  return pending
}

const send = XMLHttpRequest.prototype.send
XMLHttpRequest.prototype.send = function (body) {
  const order = ++sequence
  this.addEventListener("loadend", function () {
    try {
      const url = this.status === 200 && endpoint(this.responseURL)
      if (!url) return
      if (this.responseType === "json") observe(url, this.response, order)
      else if (!this.responseType || this.responseType === "text") observe(url, JSON.parse(this.responseText), order)
    } catch { /* Ignore incomplete or non-JSON replies. */ }
  }, { once: true })
  return send.call(this, body)
}

document.addEventListener("still-reel:bili-query", event => {
  const item = details()
  const requested = (event as CustomEvent).detail
  if (!item || (requested && requested !== item.id)) return
  let result: Details | Catalog | undefined = item
  if (requested) {
    const { cid, video } = splitItem(item.id)!
    const cached = recent.get(cid)
    result = cached && cached.video === video && cached.order
      ? cached.data && { ...cached.data, id: item.id }
      : catalog(item, globals.__playinfo__) ?? (cached?.data?.id === item.id ? cached.data : undefined)
  }
  if (result) document.dispatchEvent(new CustomEvent("still-reel:bili-ready", { detail: JSON.stringify(result) }))
})
