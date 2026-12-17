import { byteLimit, COLLECT, COLLECTED, REQUEST, RESPONSE, type BufferedTrack, type Receipt } from "./protocol"

// Page world only. Keep the bytes accepted by the player's MediaSource.
// No media URLs, cookies or HTTP requests are needed.
interface Track extends BufferedTrack {
  chunks: Blob[]
  ranges?: [number, number][]
  offset?: number
  sealed?: boolean
}
interface Session {
  file?: boolean
  url: string
  tracks: Track[]
  bytes: number
  limited?: boolean
  collecting?: boolean
}

const sessions = new Map<string, Session>()
let retained = 0

function release(session: Session) {
  if (!sessions.delete(session.url)) return
  retained -= session.bytes
  for (const track of session.tracks) track.chunks.length = 0
  session.tracks.length = 0
  session.bytes = 0
}

function remember(session: Session, track: Track, chunk: Blob) {
  // Keep a usable prefix when passive playback fills the window. The active
  // collector frees committed chunks incrementally, never the whole movie.
  if (session.limited || session.bytes + chunk.size > byteLimit) {
    session.limited = true
    return false
  }
  for (const other of sessions.values()) {
    if (retained + chunk.size <= byteLimit) break
    if (other !== session && !other.collecting) release(other)
  }
  if (retained + chunk.size > byteLimit) {
    session.limited = true
    return false
  }
  retained += chunk.size
  session.bytes += chunk.size
  track.bytes += chunk.size
  track.chunks.push(chunk)
  return true
}

/** Release only whole chunks covered by the collector's persisted byte receipt. */
function acknowledge(session: Session, track: Track, through: number | undefined) {
  const offset = track.offset ?? 0
  if (!through || through <= offset || through > offset + track.bytes) return
  let count = 0
  let bytes = 0
  while (offset + bytes < through && count < track.chunks.length) bytes += track.chunks[count++].size
  if (offset + bytes !== through) return
  track.chunks.splice(0, count)
  track.offset = through
  track.bytes -= bytes
  session.bytes -= bytes
  retained -= bytes
}

/** Observe successful SourceBuffer appends and keep their continuous presentation coverage. */
function watchBuffer(session: Session, buffer: SourceBuffer, mime: string) {
  const kind = mime.startsWith("audio/") ? "audio" : "video"
  if (!/^(audio|video)\/(mp4|webm)\b/i.test(mime) ||
    session.tracks.some(track => track.kind === kind)) return release(session)
  const pending: (Blob | null)[] = []
  const track: Track = {
    kind, mime, bytes: 0, end: 0, chunks: [],
    get pending() { return pending.length > 0 },
  }
  session.tracks.push(track)

  // A single fragment can span many appends. Copy the exact view synchronously,
  // but only retain it on a successful update. A player can reuse the buffer.
  const append = buffer.appendBuffer
  // A subsequent append can start while the preceding update event is queued.
  // Removal operations also emit update, so keep their position in the queue.
  const remove = buffer.remove
  buffer.remove = function (start, end) {
    remove.call(this, start, end)
    if (!track.sealed && sessions.has(session.url)) pending.push(null)
  }
  buffer.appendBuffer = function (data) {
    append.call(this, data)
    if (track.sealed || !sessions.has(session.url)) return
    if (session.limited) return
    try {
      if (data.byteLength > byteLimit || Math.abs(this.timestampOffset) > 0.15) return release(session)
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data)
      pending.push(view.length ? new Blob([view]) : null)
    } catch {
      release(session)
    }
  }
  buffer.addEventListener("update", () => {
    const chunk = pending.shift()
    if (!chunk || track.sealed || !sessions.has(session.url)) return
    try {
      if (!remember(session, track, chunk)) return
      const ranges = buffer.buffered
      track.ranges = []
      for (let i = 0; i < ranges.length; i++) {
        if (i < 64) track.ranges.push([ranges.start(i), ranges.end(i)])
        if (ranges.start(i) <= track.end + 0.12) track.end = Math.max(track.end, ranges.end(i))
      }
    } catch {
      release(session)
    }
  })
  const invalidate = () => {
    if (pending.shift()) release(session)
  }
  buffer.addEventListener("error", invalidate)
  buffer.addEventListener("abort", invalidate)
}

function observe(source: MediaSource, url: string) {
  // Never keep an unbounded list of detached or never-opened feed players.
  if (sessions.size >= 32) release([...sessions.values()].find(entry => !entry.collecting) ?? sessions.values().next().value!)
  const session: Session = { url, bytes: 0, tracks: [] }
  sessions.set(url, session)
  source.addEventListener("sourceclose", () => release(session), { once: true })
  source.sourceBuffers.addEventListener("removesourcebuffer", () => release(session))
  const add = source.addSourceBuffer
  source.addSourceBuffer = function (mime) {
    const buffer = add.call(this, mime)
    if (sessions.has(url)) {
      try { watchBuffer(session, buffer, mime) } catch { release(session) }
    }
    return buffer
  }
}

const create = URL.createObjectURL
URL.createObjectURL = function (object) {
  const url = create.call(this, object)
  if (typeof MediaSource !== "undefined" && object instanceof MediaSource) {
    try { observe(object, url) } catch { sessions.delete(url) }
  } else if (object instanceof Blob && /^video\/(mp4|webm)\b/.test(object.type) &&
      object.size > 0 && object.size <= byteLimit) {
    // Some players assign a complete local file instead of a MediaSource.
    if (sessions.size >= 32) release(sessions.values().next().value!)
    const track: Track = { kind: "video", mime: object.type, bytes: 0, end: 0, chunks: [] }
    const session: Session = { url, tracks: [track], bytes: 0, file: true }
    sessions.set(url, session)
    remember(session, track, object)
  }
  return url
}

const revoke = URL.revokeObjectURL
URL.revokeObjectURL = function (url) {
  const session = sessions.get(url)
  if (session?.file) release(session)
  revoke.call(this, url)
}

document.addEventListener("encrypted", event => {
  if (!(event.target instanceof HTMLVideoElement)) return
  const session = sessions.get(event.target.currentSrc)
  if (session) release(session)
}, true)

document.addEventListener(REQUEST, event => {
  const video = event.target
  if (!(video instanceof HTMLVideoElement) || video.mediaKeys) return
  const session = sessions.get(video.currentSrc)
  if (!session) return
  if (session.file) session.tracks[0].end = video.duration
  const includeData = (event as CustomEvent).detail === "snapshot"
  const tracks = session.tracks.map(track => {
    const { kind, mime, bytes, end, chunks, pending } = track
    // buffered can include a later append whose update has not yet delivered
    // its bytes. Sealing in this window would permanently drop the tail.
    // Restoring the viewer's original position can cause re-append of evicted
    // segments. Preserve a complete track for subsequent exports.
    if (includeData && !pending && end > 0 && Math.abs(video.duration - end) < 0.12) track.sealed = true
    return { kind, mime, bytes, end, pending, data: includeData ? new Blob(chunks, { type: mime }) : undefined }
  })
  video.dispatchEvent(new CustomEvent(RESPONSE, { detail: { tracks, limited: session.limited } }))
}, true)

// Only the separate reader uses receipts. Acknowledge the exact prefix the
// extension has persisted, including when new data arrived during the write.
document.addEventListener(COLLECT, event => {
  const video = event.target
  if (!(video instanceof HTMLVideoElement) || video.mediaKeys) return
  const session = sessions.get(video.currentSrc)
  if (!session || session.file) return
  const receipt = (event as CustomEvent<Receipt>).detail
  session.collecting = true
  const tracks = session.tracks.map(track => {
    acknowledge(session, track, receipt?.[track.kind])
    const { kind, mime, bytes, end, pending } = track
    return { kind, mime, bytes, end, pending, through: (track.offset ?? 0) + bytes,
      ranges: track.ranges ?? [], data: new Blob(track.chunks, { type: mime }) }
  })
  video.dispatchEvent(new CustomEvent(COLLECTED, { detail: { tracks, limited: !!session.limited } }))
}, true)
