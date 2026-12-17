import { byteLimit, COLLECT, COLLECTED, REQUEST, RESPONSE, type Batch, type Receipt,
  type BufferSnapshot, type BufferedTrack } from "./protocol"

// Treat values from the page as untrusted. Only accept local binary data, never a URL.
function validTrack(track: BufferedTrack, data: boolean, empty = false) {
  return track && (track.kind === "video" || track.kind === "audio") &&
    typeof track.mime === "string" && track.mime.length <= 256 &&
    track.mime.startsWith(track.kind + "/") && /\/(mp4|webm)\b/i.test(track.mime) &&
    Number.isSafeInteger(track.bytes) && track.bytes >= (empty ? 0 : 1) && track.bytes <= byteLimit &&
    Number.isFinite(track.end) && track.end >= 0 &&
    (track.pending === undefined || typeof track.pending === "boolean") &&
    (!data || (track.data instanceof Blob && track.data.size === track.bytes))
}

/** Read validated cache metadata or local blobs from the video element's synchronous bridge. */
export function readBuffer(video: HTMLVideoElement, data = false): BufferSnapshot | undefined {
  if (video.mediaKeys) return
  const url = video.currentSrc
  if (url.startsWith("data:video/")) {
    const prefix = /^data:(video\/(?:mp4|webm));base64,/i.exec(url)
    if (!prefix || !Number.isFinite(video.duration)) return
    const text = url.slice(prefix[0].length)
    const bytes = text.length * 3 / 4 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0)
    if (bytes <= 0 || bytes > byteLimit) return
    const mime = prefix[1]
    try {
      const content = data ? new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))], { type: mime }) : undefined
      return { tracks: [{ kind: "video", mime, bytes, end: video.duration, data: content }] }
    } catch { return }
  }
  if (!url.startsWith("blob:")) return
  let result: BufferSnapshot | undefined
  function read(event: Event) {
    const tracks = (event as CustomEvent<BufferSnapshot>).detail?.tracks
    if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 2 ||
      !tracks.every(track => validTrack(track, data)) ||
      tracks.reduce((total, track) => total + track.bytes, 0) > byteLimit ||
      tracks.filter(track => track.kind === "video").length !== 1) return
    result = { tracks, limited: (event as CustomEvent<BufferSnapshot>).detail.limited === true }
  }
  video.addEventListener(RESPONSE, read, { once: true })
  try {
    video.dispatchEvent(new CustomEvent(REQUEST, { detail: data ? "snapshot" : "status" }))
    return result
  } finally {
    video.removeEventListener(RESPONSE, read)
  }
}

/** Read buffered chunks after the last acknowledged offset for each track. */
export function collectBatch(video: HTMLVideoElement, receipt: Receipt): Batch | undefined {
  if (video.mediaKeys || !video.currentSrc.startsWith("blob:")) return
  let batch: Batch | undefined
  function read(event: Event) {
    const value = (event as CustomEvent<Batch>).detail
    const tracks = value?.tracks
    if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 2 ||
        tracks.filter(t => t?.kind === "video").length !== 1 ||
        !tracks.every(t => validTrack(t, true, true) && Number.isSafeInteger(t.through) &&
          t.through === (receipt[t.kind] ?? 0) + t.bytes && Array.isArray(t.ranges) && t.ranges.length <= 64 &&
          t.ranges.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite) &&
            pair[0] >= 0 && pair[1] >= pair[0])) ||
        tracks.reduce((sum, t) => sum + t.bytes, 0) > byteLimit) return
    batch = { tracks, limited: value.limited === true }
  }
  video.addEventListener(COLLECTED, read, { once: true })
  try {
    video.dispatchEvent(new CustomEvent(COLLECT, { detail: receipt }))
    return batch
  } finally {
    video.removeEventListener(COLLECTED, read)
  }
}
