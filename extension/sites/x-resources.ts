import { fileSize, playlist, videoAddress } from "../xmedia"

// Keep only usable entry points. Segments, audio-only lists and initialization
// boxes are children of a playlist, never a video to submit on their own.
export function playerResource(raw: unknown) {
  const address = videoAddress(raw)
  if (!address) return
  const { id, path } = address
  if (playlist(raw, id)) {
    if (/^pl\/(?:mp4a|aac|audio)[/._-]/i.test(path)) return
    return { id, path, kind: /^pl\/[^/]+$/.test(path) ? "master" : "rendition" }
  }
  if (fileSize(raw, id) && !/\/(?:init|initialization)[._-]/i.test(path)) return { id, path, kind: "file" }
}

// This index belongs to one isolated document. A refreshed query replaces
// only the same media path. Do not put playback URLs into extension storage.
export function playerResources() {
  const recent = new Map<string, Map<string, string>>()
  function remember(url: string, status = 0) {
    // Cross-origin timing records may hide the response status.
    if (status && status !== 200 && status !== 206) return
    const resource = playerResource(url)
    if (!resource) return
    const { id, path } = resource
    const entries = recent.get(id) ?? new Map<string, string>()
    entries.delete(path)
    entries.set(path, url)
    if (entries.size > 16) entries.delete(entries.keys().next().value!)
    recent.delete(id)
    recent.set(id, entries)
    if (recent.size > 128) recent.delete(recent.keys().next().value!)
  }
  function addresses(id: string) {
    return Array.from(recent.get(id)?.values() ?? []).reverse()
  }
  return { remember, addresses }
}

const observed = playerResources()
let observer: PerformanceObserver | undefined

// A dedicated player worker can have its own resource timing timeline.
// Chrome still attributes the response to the initiating document.
export function playbackResponse(event: {
  initiator?: string; method: string; tabId: number; frameId: number; documentId?: string; statusCode: number; url: string
}) {
  if (event.frameId !== 0 || event.tabId < 0 || !event.documentId || event.method !== "GET" ||
      !/^https:\/\/(?:www\.)?(?:x|twitter)\.com$/.test(event.initiator ?? "") ||
      (event.statusCode !== 200 && event.statusCode !== 206) || !playerResource(event.url)) return
  return { tab: event.tabId, documentId: event.documentId, address: event.url }
}

export function rememberPlayback(address: unknown) {
  if (typeof address === "string") observed.remember(address)
}

function collect(entries: PerformanceEntry[]) {
  for (const entry of entries) observed.remember(entry.name, (entry as PerformanceResourceTiming).responseStatus)
}

// X can fetch a playlist long after Resource Timing's page buffer is full.
// Subscribe from document_start without clearing or resizing the site's buffer.
export function observeXResources() {
  if (observer || typeof PerformanceObserver === "undefined") return
  observer = new PerformanceObserver(list => collect(list.getEntries()))
  observer.observe({ type: "resource", buffered: true })
}

export function observedResources(id: string) {
  // Flush queued records if the user clicked in the same event loop turn.
  collect(observer ? observer.takeRecords() : performance.getEntriesByType("resource"))
  return observed.addresses(id)
}
