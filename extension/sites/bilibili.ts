import { samePage, splitItem, validPlan, videoPage, type Catalog, type Details } from "../bilibili"
import type { Placement } from "./types"

/** Read page-world metadata only when the response matches the currently selected video part. */
function query<T extends Details | Catalog>(doc: Document, id?: string) {
  const page = videoPage(doc.location.href)
  if (!page) return
  let result: T | undefined
  function receive(event: Event) {
    const raw = (event as CustomEvent).detail
    if (typeof raw !== "string" || raw.length > 2_000_000) return
    try {
      const data = JSON.parse(raw) as T
      if ((!id || data.id === id) && samePage(page, splitItem(data.id))) result = data
    } catch { /* The page does not control extension permissions. */ }
  }
  doc.addEventListener("still-reel:bili-ready", receive, { once: true })
  doc.dispatchEvent(new CustomEvent("still-reel:bili-query", { detail: id }))
  doc.removeEventListener("still-reel:bili-ready", receive)
  return result
}

export function biliCatalog(doc: Document, id: string) {
  const data = query<Catalog>(doc, id)
  if (!data || !Array.isArray(data.video) || !data.video.length || data.video.length > 120) return
  if (data.video.every(video => validPlan({ mode: "bilibili", id, video, audio: data.audio, duration: data.duration },
    id, !!data.audio))) return data
}

/** Locate the Bilibili player and map its current part to an export placement. */
export function findBilibili(doc: Document): Placement[] {
  const player = doc.querySelector<HTMLElement>("#playerWrap, #bilibili-player, #bilibiliPlayer, .bpx-player-container")
  if (!player) return []
  const item = query<Details>(doc)
  if (!item || typeof item.title !== "string" || item.title.length > 320) return []
  const video = player.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video") ?? player.querySelector("video")
  // Some players mount the native video only after the first click. The
  // catalog still describes a downloadable source. Supply an inert preview
  // element in that case, never set a URL or attach it to the document.
  const isCurrent = () => player.isConnected && query<Details>(doc)?.id === item.id
  return [{
    site: "Bilibili", owner: player, anchor: player, id: item.id,
    account: typeof item.account === "string" ? item.account.slice(0, 160) : undefined,
    publishedAt: typeof item.publishedAt === "string" ? item.publishedAt.slice(0, 32) : undefined,
    videos: [video ?? undefined],
    sourceFor: index => index === 0 && isCurrent() ? {
      video: video ?? doc.createElement("video"), title: item.title, isCurrent,
    } : undefined,
  }]
}
