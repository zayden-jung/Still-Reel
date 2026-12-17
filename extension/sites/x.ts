import type { Photo, Placement } from "./types"
import { matchMedia, posterId, postVariants } from "./x-variants"
import { observedResources, playerResource } from "./x-resources"
import { fileSize } from "../xmedia"
import type { Source } from "../media"

const player = '[data-testid="videoComponent"], [data-testid="videoPlayer"]'
const videoMarkers = [
  "video", player, '[data-testid="playButton"]',
  ...["ext_tw_video_thumb", "amplify_video_thumb", "tweet_video_thumb"].flatMap(folder => [
    `img[src^="https://pbs.twimg.com/${folder}/"]`,
    `[style*="https://pbs.twimg.com/${folder}/"]`,
  ]),
].join(", ")
const postBoundary = [
  '[data-testid="tweetText"]', '[data-testid="User-Name"]', 'a[href*="/status/"] time',
  '[data-testid="reply"]', '[data-testid="retweet"]', '[data-testid="like"]',
].join(", ")

function owned<T extends HTMLElement = HTMLElement>(article: HTMLElement, selector: string) {
  return [...article.querySelectorAll<T>(selector)].filter(element => element.closest("article") === article)
}

function permalink(article: HTMLElement) {
  const links = owned<HTMLAnchorElement>(article, 'a[href*="/status/"]')
  return links.find(link => link.querySelector("time")) ?? links.find(link => !link.closest('[data-testid="tweetText"]'))
}

function postId(article: HTMLElement) {
  return permalink(article)?.pathname.match(/\/status\/(\d+)/)?.[1] ?? ""
}

function publisher(article: HTMLElement, link?: HTMLAnchorElement) {
  const handle = link?.pathname.match(/^\/([a-z0-9_]{1,15})\/status\/\d+/i)?.[1]
  if (handle && handle.toLowerCase() !== "i") return handle
  const header = owned(article, '[data-testid="User-Name"]')[0]
  for (const link of header?.querySelectorAll("a[href]") ?? []) {
    const account = link.getAttribute("href")?.match(/^\/([a-z0-9_]{1,15})\/?$/i)?.[1]
    if (account) return account
  }
  return header?.textContent?.match(/@([a-z0-9_]{1,15})\b/i)?.[1]
}

function postPhotos(article: HTMLElement, id: string): Photo[] {
  const images = owned<HTMLImageElement>(article,
    '[data-testid="tweetPhoto"] img, a[href*="/photo/"] img',
  ).filter(image => !image.closest(player) &&
    (image.currentSrc || image.src).startsWith("https://pbs.twimg.com/media/"))
  return images.map((image, index) => {
    const url = image.currentSrc || image.src
    const title = owned(article, '[data-testid="tweetText"]')[0]?.textContent?.trim() || id
    const isCurrent = () => image.isConnected && image.closest("article") === article &&
      (image.currentSrc || image.src) === url && postId(article) === id
    return {
      image, url, isCurrent, title: title + (images.length > 1 ? " · " + (index + 1) : ""),
      async read(signal) {
        if (!isCurrent()) throw new Error()
        // Only after an explicit click, reuse the displayed image URL as-is.
        const response = await fetch(url, {
          cache: "force-cache", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal,
        })
        if (!response.ok) throw new Error()
        return response.blob()
      },
    }
  })
}

// A playback control group or a /status/ link can appear inside the clipped
// player on hover. Only post-level landmarks can identify the media row.
function mediaRow(article: HTMLElement, media: HTMLElement[]) {
  const boundaries = owned(article, postBoundary).filter(element => !element.closest(player))
  let anchor = media[0]
  while (anchor.parentElement && anchor.parentElement !== article) {
    const parent = anchor.parentElement
    if (media.every(element => anchor.contains(element)) &&
      boundaries.some(element => parent.contains(element) && !anchor.contains(element)) &&
      getComputedStyle(anchor).position !== "absolute") break
    anchor = parent
  }
  return anchor
}

// X can unmount the whole player when it stops receiving pointer events.
// Only remember a slot for the same article and confirmed post ID. Never
// keep a detached player as a download source.
const videoRows = new WeakMap<HTMLElement, { id: string; row?: HTMLElement; footer: HTMLElement | null }>()

function placementFor(article: HTMLElement, id: string, markers: HTMLElement[], photos: Photo[]) {
  if (markers.length || photos.length) {
    const anchor = mediaRow(article, [...markers, ...photos.map(photo => photo.image)])
    if (id && markers.length) {
      let footer = anchor.nextElementSibling
      while (footer && !footer.matches(postBoundary) && !footer.querySelector(postBoundary)) {
        footer = footer.nextElementSibling
      }
      videoRows.set(article, { id, row: anchor, footer: footer instanceof HTMLElement ? footer : null })
    } else videoRows.delete(article)
    return { anchor }
  }

  const previous = videoRows.get(article)
  if (previous && previous.id === id) {
    if (previous.row?.closest("article") === article) return { anchor: previous.row }
    previous.row = undefined
    if (previous.footer?.closest("article") === article) return { anchor: previous.footer, before: true }
  }
  videoRows.delete(article)
}

function coverId(slot: HTMLElement) {
  const root = slot.closest<HTMLElement>(player) ?? slot
  const urls = [slot instanceof HTMLVideoElement ? slot.poster : ""]
  for (const node of [root, ...root.querySelectorAll<HTMLElement>("img, [style]")]) {
    if (node.closest("article") !== slot.closest("article")) continue
    if (node instanceof HTMLImageElement) urls.push(node.currentSrc || node.src)
    const background = /^url\(["']?([^"')]+)["']?\)$/.exec(node.style.backgroundImage)?.[1]
    if (background) urls.push(background)
  }
  const ids = [...new Set(urls.map(posterId).filter(Boolean))]
  if (ids.length === 1) return ids[0]
}

function videoMedia(article: HTMLElement, id: string, video: HTMLVideoElement) {
  const data = postVariants(id)
  const slots = videoSlots(article)
  const index = slots.indexOf(video)
  if (index < 0) return
  const thumb = coverId(video)
  const direct = playerResource(video.currentSrc)
  if (thumb && direct && direct.id !== thumb) return
  const matched = matchMedia(data, thumb ?? direct?.id, index, slots.length,
    media => [video.currentSrc, ...observedResources(media)])
  // An exact cover identifies the clip even when the player uses a blob
  // and the page retained no source URL. The worker resolves it on demand.
  return matched ?? (thumb ? { id: thumb, files: [], playlists: [] } : undefined)
}

function videoFile(media: ReturnType<typeof videoMedia>): Source["mp4For"] {
  if (!media) return
  return size => {
    const url = media.files.find(address => {
      const dim = fileSize(address, media.id)
      return dim?.width === size.width && dim.height === size.height
    })
    if (!url) return
    return async (signal, received) => {
      const response = await fetch(url, {
        cache: "force-cache", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal,
      })
      if (response.status !== 200 || !response.body || !/^video\/mp4\b/i.test(response.headers.get("content-type") ?? "")) {
        await response.body?.cancel()
        throw new Error()
      }
      const total = Number(response.headers.get("content-length")) || 0
      let bytes = 0
      const meter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength
          if (chunk.byteLength) received(bytes, total)
          controller.enqueue(chunk)
        },
      })
      const stream = response.body.pipeThrough(meter, { signal })
      const blob = await new Response(stream, { headers: { "Content-Type": "video/mp4" } }).blob()
      if (!blob.size || (total > 0 && blob.size !== total)) throw new Error()
      return blob
    }
  }
}

function postPlacement(article: HTMLElement): Placement | null {
  const markers = owned(article, videoMarkers)
  const id = postId(article)
  const videos = markers.filter((element): element is HTMLVideoElement => element instanceof HTMLVideoElement)
  const photos = postPhotos(article, id)
  const slot = placementFor(article, id, markers, photos)
  if (!slot) return null
  return {
    ...slot, owner: article, videos, photos, site: "X", id,
    get account() { return publisher(article, permalink(article)) },
    get publishedAt() { return permalink(article)?.querySelector("time")?.dateTime || undefined },
    coverFor(index) {
      if (!id || !article.isConnected || postId(article) !== id) return
      const slots = videoSlots(article)
      const slot = slots[index]
      if (!slot || slot instanceof HTMLVideoElement && slot.mediaKeys) return
      const media = coverId(slot)
      if (!media) return
      const post = owned(article, '[data-testid="tweetText"]')[0]?.textContent?.trim()
      return {
        media, title: (post || id) + (slots.length > 1 ? " · " + (index + 1) : ""),
        available: () => matchMedia(postVariants(id), media, index, slots.length, observedResources),
      }
    },
    sourceFor(index) {
      // X can replace a poster with a player after the dialog has opened.
      if (!article.isConnected || postId(article) !== id) return
      const current = owned<HTMLVideoElement>(article, "video")
      const video = current[index]
      if (!video) return
      const post = owned(article, '[data-testid="tweetText"]')[0]?.textContent?.trim()
      const title = (post || id) + (current.length > 1 ? " · " + (index + 1) : "")
      const media = videoMedia(article, id, video)
      return {
        video, title, mp4For: videoFile(media),
        xMedia: () => {
          const latest = videoMedia(article, id, video)
          if (media && latest && media.id !== latest.id) return
          return latest ?? media
        },
        isCurrent: () => video.isConnected && video.closest("article") === article && postId(article) === id,
      }
    },
  }
}

function videoSlots(article: HTMLElement) {
  const selector = 'video, [data-testid="videoComponent"], [data-testid="videoPlayer"]'
  // A player can wrap a component which in turn wraps a video. Only count
  // the innermost marker, and keep its position even before a video exists.
  const slots = [...article.querySelectorAll<HTMLElement>(selector)].filter(element =>
    element.closest("article") === article && !element.querySelector(selector))
  // A static thumbnail can be the entire media slot. Avoid counting a
  // background and its child image twice, or including quoted posts.
  const covers = new Map<string, HTMLElement>()
  for (const node of owned(article, 'img[src*="_video_thumb/"], [style*="_video_thumb/"]')) {
    if (node.closest(player) || node.querySelector(selector)) continue
    const id = coverId(node)
    if (id) covers.set(id, node)
  }
  if (!covers.size) return slots
  for (const slot of slots) {
    const id = coverId(slot)
    if (id) covers.delete(id)
  }
  return [...slots, ...covers.values()].sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
}

function withLazyPlayers(article: HTMLElement, place: Placement): Placement {
  const slots = videoSlots(article)
  if (slots.length <= place.videos.length) return place
  const videos = slots.map(slot => slot instanceof HTMLVideoElement ? slot : undefined)
  return {
    ...place, videos,
    sourceFor(index) {
      const slot = slots[index]
      if (!slot || !article.isConnected || postId(article) !== place.id) return
      let video = videos[index] ?? slot.querySelector("video")
      if (!video && !slot.isConnected && place.id) {
        const current = videoSlots(article)
        const replacement = current[index]
        if (current.length === slots.length && replacement instanceof HTMLVideoElement &&
          !slots.includes(replacement)) video = replacement
      }
      if (!video || video.closest("article") !== article) return
      const live = [...article.querySelectorAll("video")].filter(node => node.closest("article") === article)
      const source = place.sourceFor(live.indexOf(video))
      if (source?.video !== video) return
      const title = live.length > 1 ? source.title.replace(/ · \d+$/, "") : source.title
      return { ...source, title: title + (slots.length > 1 ? " · " + (index + 1) : "") }
    },
  }
}

/** Discover media-bearing X posts and describe where their export actions belong. */
export function findPosts(doc: Document): Placement[] {
  return [...doc.querySelectorAll<HTMLElement>("article")].flatMap(article => {
    const place = postPlacement(article)
    return place ? [withLazyPlayers(article, place)] : []
  })
}
