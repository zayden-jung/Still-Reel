import { catalog } from "../transfer"

interface Player extends HTMLElement {
  getAvailableQualityLevels?(): string[]
  getPlayerResponse?(): unknown
}
type WatchPage = Window & {
  ytInitialPlayerResponse?: unknown
  ytcfg?: { get: (key: string) => unknown }
}

// Only read a matching response on demand. The normal player owns playback.
document.addEventListener("still-reel:sources", () => {
  const id = new URL(location.href).searchParams.get("v")
  if (location.pathname !== "/watch" || !id) return
  const page = window as WatchPage
  const player = document.querySelector<Player>("#movie_player")
  const requests = performance.getEntriesByType("resource").map(item => item.name)
    .filter(url => url.includes(".googlevideo.com/videoplayback?"))
  const client = {
    clientName: page.ytcfg?.get("INNERTUBE_CONTEXT_CLIENT_NAME"),
    clientVersion: page.ytcfg?.get("INNERTUBE_CLIENT_VERSION") ?? page.ytcfg?.get("INNERTUBE_CONTEXT_CLIENT_VERSION"),
  }
  let current: unknown
  try { current = player?.getPlayerResponse?.() } catch { /* The initial response may still match. */ }
  const data = catalog(id, current, requests, client) ?? catalog(id, page.ytInitialPlayerResponse, requests, client)
  if (data) document.dispatchEvent(new CustomEvent("still-reel:sources-ready", { detail: JSON.stringify(data) }))
})

document.addEventListener("still-reel:quality", () => {
  const player = document.querySelector<Player>("#movie_player")
  const levels = player?.getAvailableQualityLevels?.()
  if (levels) document.dispatchEvent(new CustomEvent("still-reel:levels", { detail: JSON.stringify(levels) }))
})
