import { SabrStream, type CompletedSegment } from "googlevideo/sabr-stream"
import { buildSabrFormat, Logger, type Track } from "googlevideo/utils"
import { request, TransferError, waitForNext, type Commit, type Request } from "./ranges"
import { checkpoint, resumeSegments, type Segments } from "./segments"
import type { Format, Kind, Plan } from "./sources"

function format(item: Format, seconds: number) {
  return buildSabrFormat({
    itag: item.itag, mimeType: item.mime, lastModified: item.modified, xtags: item.xtags || undefined,
    bitrate: item.bitrate, width: item.width || undefined, height: item.height || undefined,
    qualityLabel: item.height ? item.height + "p" : undefined,
    audioQuality: item.audio ? "AUDIO_QUALITY_MEDIUM" : undefined,
    audioTrack: item.language ? { id: item.language } : undefined,
    contentLength: item.bytes ? String(item.bytes) : undefined, approxDurationMs: String(Math.round(seconds * 1000)),
  })
}

// Use only the current page's VOD configuration. The library parses the
// multiplexed response, validates video IDs and emits complete segments.
// Reconnection and all durable state belong to the extension's queue.
export async function downloadSabr(plan: Plan, id: string, duration: number, end: number, audio: boolean,
  write: Commit, signal: AbortSignal, saved: Segments = {}, send: Request = fetch) {
  if (!plan.session || !plan.audio) throw new TransferError("sourceUnavailable")
  signal.throwIfAborted()
  Logger.getInstance().setLogLevels()
  const { url, config, clientName, clientVersion } = plan.session
  const formats = [format(plan.video, duration), format(plan.audio, duration)]
  let count = 0
  let refreshRequested = false
  const stream = new SabrStream({
    videoId: id, serverAbrStreamingUrl: url, videoPlaybackUstreamerConfig: config, formats,
    clientInfo: { clientName, clientVersion },
    callbacks: { onReloadPlayerResponse: async () => {
      refreshRequested = true
      throw new TransferError("sourceRefresh")
    } },
    fetchFunction: async (input, init) => {
      if (count++) await waitForNext(init?.signal ? AbortSignal.any([signal, init.signal]) : signal, 500)
      const url = input instanceof Request ? input.url : String(input)
      const response = await request(url, { method: "POST", body: init?.body, signal: init?.signal,
        headers: { "content-type": "application/x-protobuf", accept: "application/vnd.yt-ump" } }, signal, send)
      const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
      if (type !== "application/vnd.yt-ump" || !response.body) {
        await response.body?.cancel().catch(() => {})
        throw new TransferError("unexpectedStream", response.status)
      }
      return response.headers.get("content-type") === type ? response
        : new Response(response.body, { headers: { "content-type": type } })
    },
  })
  if (stream.isLive) throw new TransferError("sourceUnavailable")
  const metadata: Record<Kind, CompletedSegment[]> = { video: [], audio: [] }
  const initialized: Partial<Record<Kind, Track>> = {}
  const seen = new WeakSet<CompletedSegment>()
  const committed = { ...saved }
  const snapshot = resumeSegments(committed, seen)
  function collect(track: Track) {
    initialized[track.type] = track
    for (const part of track.trackedSegments.values()) {
      if (seen.has(part)) continue
      seen.add(part)
      metadata[track.type].push(part)
    }
  }
  stream.on("formatInitialization", track => { initialized[track.type] = track })
  stream.on("trackStateUpdate", tracks => {
    collect(tracks.video)
    collect(tracks.audio)
  })
  let rejected = false
  stream.on("streamProtectionStatusUpdate", status => {
    if (status.status === 2 || status.status === 3) {
      rejected = true
      void stream.abort()
    }
  })
  const cancel = () => { void stream.abort() }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const { videoStream, audioStream } = stream.start({
      snapshot, isPostLiveDvr: false, maxRetries: 0, videoFormat: formats[0], audioFormat: formats[1],
      startTimeMs: Math.max(0, Math.floor(end * 1000) - 12_000), stallDetectionMs: 35_000,
    })
    /** Pair emitted bytes with one segment header and advance only after persistence. */
    async function drain(kind: Kind, source: typeof videoStream) {
      const reader = source.getReader()
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) return
          signal.throwIfAborted()
          // Initialization chunks can arrive in their own response, before
          // the first media segment triggers trackStateUpdate.
          if (!metadata[kind].length && initialized[kind]) collect(initialized[kind])
          const part = metadata[kind].shift()
          if (!part || !value.byteLength || (Number(part.mediaHeader.segmentLengthBytes) > 0 &&
              Number(part.mediaHeader.segmentLengthBytes) !== value.byteLength)) throw new TransferError("missingSegment")
          const itag = part.mediaHeader.formatId?.itag ?? part.mediaHeader.itag
          if (itag && itag !== plan[kind]!.itag) throw new TransferError("changedFile")
          // Drain an unselected audio stream so it cannot block the video stream.
          if (!audio && kind === "audio") continue
          const segment = checkpoint(initialized[kind]!, part, committed[kind])
          if (!segment) continue
          const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          const data = new Blob([new Uint8Array(bytes)], { type: plan[kind]!.mime })
          const start = part.startTimeMs / 1000
          await write({ kind, data, start, segment,
            range: part.mediaHeader.isInitializationSegment ? undefined : [start, part.endTimeMs / 1000] })
          committed[kind] = segment
        }
      } finally { reader.releaseLock() }
    }
    await Promise.all([drain("video", videoStream), drain("audio", audioStream)])
    if (rejected) throw new TransferError("protected")
  } catch (error) {
    if (rejected) throw new TransferError("protected")
    if (refreshRequested) throw new TransferError("sourceRefresh")
    throw error
  } finally {
    signal.removeEventListener("abort", cancel)
    if (!stream.isAborted) await stream.abort()
  }
}
