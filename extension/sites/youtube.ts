import type { Placement } from "./types"

const qualityLevels: Record<string, number> = {
  tiny: 144, small: 240, medium: 360, large: 480,
  hd720: 720, hd1080: 1080, hd1440: 1440, hd2160: 2160,
}

function quality(doc: Document) {
  let levels: string[] = []
  function read(event: Event) {
    try {
      const data: unknown = JSON.parse((event as CustomEvent).detail)
      if (Array.isArray(data)) {
        levels = data.filter(value => typeof value === "string" && Object.hasOwn(qualityLevels, value))
      }
    } catch {
      // When the player has no quality API, use the current video dimensions.
    }
  }
  doc.addEventListener("still-reel:levels", read, { once: true })
  doc.dispatchEvent(new CustomEvent("still-reel:quality"))
  doc.removeEventListener("still-reel:levels", read)
  return levels
}

function watchId(doc: Document) {
  const url = new URL(doc.URL)
  return url.pathname === "/watch" ? url.searchParams.get("v") : null
}

function publisher(watch: ParentNode) {
  const owner = watch.querySelector("ytd-watch-metadata #owner, ytd-video-owner-renderer, #above-the-fold #owner")
  if (!owner) return
  const handle = owner.querySelector<HTMLAnchorElement>('a[href^="/@"], a[href*="youtube.com/@"]')
    ?.pathname.match(/^\/@([^/]+)/)?.[1]
  if (handle) {
    try { return decodeURIComponent(handle) } catch { /* Use the visible channel name below. */ }
  }
  return owner.querySelector("#channel-name, ytd-channel-name, a[href^='/channel/']")?.textContent?.trim() || undefined
}

function publication(doc: Document, watch: ParentNode, id: string) {
  const metadata = watch.querySelector("ytd-watch-metadata")
  const visible = metadata?.querySelector<HTMLTimeElement>("#info time[datetime], #date time[datetime]")?.dateTime
  if (visible) return visible
  // YouTube can retain metadata from the previous video after same-tab navigation.
  const videoId = doc.querySelector<HTMLMetaElement>('meta[itemprop="videoId"]')?.content
  const canonical = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
  if (videoId ? videoId !== id : canonical && new URL(canonical).searchParams.get("v") !== id) return
  return doc.querySelector<HTMLMetaElement>('meta[itemprop="datePublished"]')?.content ||
    doc.querySelector<HTMLMetaElement>('meta[itemprop="uploadDate"]')?.content
}

/** Resolve the current watch page and keep its export identity scoped to that video. */
export function findYouTube(doc: Document): Placement[] {
  const id = watchId(doc)
  if (!id) return []
  const visible = doc.querySelector<HTMLElement>("ytd-watch-flexy:not([hidden])")
  if (!visible && doc.querySelector("ytd-watch-flexy")) return []
  const watch = visible ?? doc
  const currentPlayer = () => watch.querySelector<HTMLVideoElement>("#movie_player video.html5-main-video") ??
    watch.querySelector<HTMLVideoElement>("#movie_player video")
  const video = currentPlayer()
  // The player can move into the theater container, or briefly lose its video.
  // The details row stays in the document flow below both player layouts.
  const below = watch.querySelector<HTMLElement>("#primary-inner > #below:not([hidden])")
  const anchor = below ?? watch.querySelector<HTMLElement>("#primary-inner > #player") ??
    video?.closest<HTMLElement>("#player") ?? video?.closest<HTMLElement>("#movie_player")
  if (!anchor) return []
  return [{
    anchor, before: Boolean(below), videos: video ? [video] : [], site: "YouTube", id,
    get account() { return publisher(watch) },
    get publishedAt() { return publication(doc, watch, id) },
    sourceFor(index) {
      const video = currentPlayer()
      if (index !== 0 || !video) return
      const levels = quality(doc)
      return {
        video,
        title: watch.querySelector("ytd-watch-metadata h1")?.textContent?.trim() ||
          doc.title.replace(/ - YouTube$/, ""),
        isCurrent: () => video.isConnected && currentPlayer() === video && watchId(doc) === id,
        isAd: () => Boolean(video.closest(".ad-showing, .ad-interrupting")),
        available: levels.map(level => qualityLevels[level]),
      }
    },
  }]
}
