import { loadLanguage } from "../i18n/chrome"
import { loadPreferences } from "../preferences/chrome"
import { findBilibili, findPinterest, findPosts, findYouTube, type Placement } from "../sites"
import { mountControls } from "../ui"
import { backgroundFor, registerSourceRefresh } from "./background"
import { biliBackground, registerBiliRefresh } from "./bilibili-background"
import { registerXRefresh, xBackground } from "./x-background"
import { pinterestBackground, registerPinRefresh } from "./pinterest-background"

declare const STILL_REEL_CSS: string

/** Bind a placement's media identity and publisher to the appropriate save routes. */
function routesFor(place: Placement) {
  const { id, account, publishedAt, site } = place
  // Share one timestamp across a post, even when a batch crosses midnight.
  let time: number | undefined
  async function save(type: string, url: string, name: string) {
    time ??= Date.now()
    const path = await chrome.runtime.sendMessage({ type, url, name, id, account, time, publishedAt })
    if (typeof path !== "string") throw new Error()
    return path
  }
  async function direct(name: string, bytes: number) {
    await chrome.runtime.sendMessage({ type: "still-reel:direct", name, bytes, id, account, publishedAt })
  }
  return {
    background: site === "YouTube" ? backgroundFor(place) : site === "Bilibili" ? biliBackground(place)
      : site === "Pinterest" ? pinterestBackground(place) : xBackground(place),
    route: Object.assign((url: string, name: string) => save("still-reel:save", url, name), { direct }),
    batchRoute: { submit: (url: string, name: string) => save("still-reel:submit", url, name), direct },
  }
}

/** Mount controls against the current site adapter and refresh them after relevant page changes. */
async function start() {
  const settings = await loadPreferences()
  const language = loadLanguage(settings)
  const render = mountControls(language, STILL_REEL_CSS, settings.read, routesFor)
  const find = location.hostname.endsWith("youtube.com") ? findYouTube
    : location.hostname === "www.bilibili.com" ? findBilibili
    : location.hostname === "www.pinterest.com" ? findPinterest : findPosts
  let pending = false

  function schedule() {
    // Collapse bursts of DOM mutations into one placement scan.
    if (pending) return
    pending = true
    setTimeout(() => {
      pending = false
      render(find(document))
    }, 150)
  }

  const observer = new MutationObserver(records => {
    // Ignore counters, playback clocks and other text-only mutations.
    if (records.some(record => record.type === "attributes" ||
      [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element))) schedule()
  })
  const attributeFilter = ["href", "poster", "hidden", "src", "srcset"]
  if (find === findPosts) attributeFilter.push("data-testid")
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter })
  document.addEventListener("yt-navigate-finish", schedule)
  if (find === findBilibili) {
    document.addEventListener("still-reel:bili-updated", schedule)
  }
  if (find === findBilibili || find === findPinterest) {
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    navigation?.addEventListener("currententrychange", schedule)
  }
  document.addEventListener("loadedmetadata", schedule, true)
  window.addEventListener("popstate", schedule)
  render(find(document))
}

// A successful media response may arrive before the watch UI even exists.
registerSourceRefresh()
registerXRefresh()
registerBiliRefresh()
registerPinRefresh()
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start(), { once: true })
else void start()
