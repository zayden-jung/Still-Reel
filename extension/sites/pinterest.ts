import { pinId, pinMedia, readPinScript, validPinVideo, type Pin, type Rendition } from "../pinterest"
import type { Placement } from "./types"

const embedded = new WeakMap<HTMLScriptElement, { id: string; pin?: Pin }>()

/** Read cached metadata for the current Pin or use its validated progressive player source. */
export function pinCatalog(doc: Document): Pin | undefined {
  const id = pinId(doc.location.href)
  if (!id) return
  for (const script of doc.querySelectorAll<HTMLScriptElement>("script:not([src])")) {
    const previous = embedded.get(script)
    if (previous?.id === id) {
      if (previous.pin) return previous.pin
      continue
    }
    const text = script.textContent
    if (!text) continue
    const pin = readPinScript(text, id)
    embedded.set(script, { id, pin })
    if (pin) return pin
  }
  const video = doc.querySelector<HTMLVideoElement>('[data-test-id="pin-closeup"] video')
  if (!video || video.mediaKeys || !pinMedia(video.currentSrc, "mp4")) return
  const rendition: Rendition = { url: video.currentSrc, kind: "mp4",
    width: video.videoWidth, height: video.videoHeight, duration: video.duration }
  if (validPinVideo(rendition)) return { id, title: "", renditions: [rendition] }
}

/** Expose a video Pin's action even before its native video element is mounted. */
export function findPinterest(doc: Document): Placement[] {
  const pin = pinCatalog(doc)
  if (!pin) return []
  const video = doc.querySelector<HTMLVideoElement>('[data-test-id="pin-closeup"] video') ?? undefined
  const anchor = doc.body
  const isCurrent = () => pinId(doc.location.href) === pin.id
  const title = pin.title || doc.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content.slice(0, 250) ||
    doc.title.slice(0, 250) || pin.id
  return [{
    site: "Pinterest", anchor, id: "pinterest:" + pin.id, videos: [video],
    sourceFor: index => index === 0 && isCurrent() ? {
      video: video ?? doc.createElement("video"), title, isCurrent,
    } : undefined,
  }]
}
