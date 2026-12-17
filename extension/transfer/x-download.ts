import { fileSize, selectX, validX, type Size, type XPlan } from "../xmedia"
import { lookupVideos, readPlaylist } from "./x-catalog"
import { checkedResponse, downloadRanges, TransferError, waitForNext, type Commit, type Offsets, type Request } from "./ranges"
import type { Kind } from "./sources"
import { orderStreams, xPlaylistAddress, type Part, type PlaylistAddress, type Resource } from "./x-playlist"

type XFile = Size & { path: string }
type XSection = { end: number; run: number; group: number; done: boolean; separate: boolean; transport: boolean }
export type XPiece = { file: XFile } | { section: XSection }
export type XCursor = { file?: XFile; video?: XSection; audio?: XSection }

type Job = { post?: string; duration: number; size: Size; audio: boolean; saved: Offsets; cursor?: XCursor }

function canSwitch(error: unknown) {
  return error instanceof TransferError && !["protected", "transferInterrupted", "checkpointFull"].includes(error.key)
}

/** Download one identified X attachment and refresh its source when an eligible transfer fails. */
export async function downloadX(plan: XPlan, job: Job, write: Commit, signal: AbortSignal,
  send: Request = fetch, pace = 180) {
  if (!validX(plan)) throw new TransferError("sourceUnavailable")
  const active = { ...job, saved: { ...job.saved }, cursor: { ...job.cursor } }
  async function resolve() {
    if (!job.post) throw new TransferError("sourceRejected")
    const catalog = await lookupVideos(job.post, signal, send)
    const media = catalog.find(item => item.id === plan.id)
    if (!media) throw new TransferError("xLookupEmpty")
    if (media.duration && Math.abs(media.duration - job.duration) > 0.25) throw new TransferError("changedFile")
    const fresh = selectX(media, job.size)
    if (!fresh) throw new TransferError("xResolutionMissing")
    return fresh
  }
  // Resolve in the queue so closing the tab cannot interrupt a lookup.
  // A newly resolved URL may expire mid-transfer. Renew at most once per
  // attempt and never loop on a refusal before the first confirmed write.
  const initial = plan.lookup ? await resolve() : plan
  let advanced = false
  try {
    return await transferX(initial, active, async piece => {
      await write(piece)
      advanced = true
    }, signal, send, pace)
  } catch (error) {
    signal.throwIfAborted()
    if (!job.post || (plan.lookup && !advanced) || !(error instanceof TransferError) ||
        (error.key !== "accessDenied" && error.key !== "sourceUnavailable")) throw error
    const fresh = await resolve()
    fresh.files = fresh.files.filter(url => !initial.files.includes(url))
    fresh.playlists = fresh.playlists.filter(url => !initial.playlists.includes(url))
    if (!fresh.files.length && !fresh.playlists.length) throw error
    await transferX(fresh, active, write, signal, send, pace)
  }
}

function transferX(plan: XPlan, job: Job & { cursor: XCursor }, write: Commit, signal: AbortSignal,
  send: Request, pace: number) {
  return transferMedia(plan, url => fileSize(url, plan.id), xPlaylistAddress(plan.id), job, write, signal, send, pace)
}

/** Read a validated progressive file or finite playlist using a transport-specific cursor. */
export async function transferMedia(plan: Pick<XPlan, "files" | "playlists">, sizeOf: (url: string) => Size | undefined,
  allowed: PlaylistAddress, job: Job & { cursor: XCursor }, write: Commit, signal: AbortSignal,
  send: Request, pace: number) {
  let first = true
  const open = async (url: string, init: RequestInit) => {
    if (!sizeOf(url) && !allowed(url, true) && !allowed(url, false)) throw new TransferError("sourceRejected")
    if (!first && pace) await waitForNext(signal, pace)
    first = false
    signal.throwIfAborted()
    return checkedResponse(await send(url, {
      ...init, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal,
    }))
  }
  const { cursor, saved } = job
  let fault: unknown
  // A refreshed query can still name the same byte-addressed object. A
  // different file or an HLS segment is never appended to an MP4 prefix.
  if (!cursor.video && !cursor.audio) {
    for (const url of plan.files) {
      const path = new URL(url).pathname
      if (cursor.file && cursor.file.path !== path) continue
      const size = sizeOf(url)
      if (!size) throw new TransferError("sourceRejected")
      const file = { path, ...size }
      try {
        await downloadRanges({ video: { url, mime: "video/mp4", bytes: 0 } }, saved, async piece => {
          await write({ ...piece, x: { file } })
          saved.video = piece.state
          cursor.file = file
        }, signal, send, 0, open)
        return
      } catch (error) {
        signal.throwIfAborted()
        if (!canSwitch(error)) throw error
        fault = error
      }
    }
    if (cursor.file || saved.video?.offset) throw fault ?? new TransferError("changedFile")
  }

  async function list(url: string) {
    const response = await open(url, { cache: "no-cache" })
    return readPlaylist(response, url, job.audio, allowed)
  }

  async function read({ url, range }: Resource) {
    const end = range && range.offset + range.length - 1
    const headers = range ? { Range: "bytes=" + range.offset + "-" + end } : undefined
    const response = await open(url, { headers })
    const returned = response.headers.get("content-range") ?? ""
    const expected = range && "bytes " + range.offset + "-" + end + "/"
    if (expected ? response.status !== 206 || !returned.startsWith(expected) : response.status !== 200) {
      await response.body?.cancel()
      throw new TransferError("wrongRange", response.status)
    }
    const data = await response.blob()
    if (!data.size || (range && data.size !== range.length)) throw new TransferError("transferInterrupted")
    const head = new DataView(await data.slice(0, 8).arrayBuffer())
    const ts = head.getUint8(0) === 0x47 && data.size % 188 === 0
    if (!ts && (head.byteLength < 8 || ![0x66747970, 0x6d6f6f76, 0x6d6f6f66, 0x73747970, 0x73696478, 0x66726565]
      .includes(head.getUint32(4)))) throw new TransferError("notMedia")
    return { data, ts }
  }

  /** Resume each playlist track by presentation time and commit a continuous timeline. */
  async function collect(video: Part[], audio?: Part[]) {
    const separate = !!audio
    if (cursor.video && cursor.video.separate !== separate) throw new TransferError("unexpectedStream")
    const tracks: { kind: Kind; parts: Part[]; index: number; run?: number }[] = [{ kind: "video", parts: video, index: 0 }]
    if (audio) tracks.push({ kind: "audio", parts: audio, index: 0 })
    for (const track of tracks) {
      const until = cursor[track.kind]?.end ?? 0
      if (Math.abs((track.parts.at(-1)?.end ?? 0) - job.duration) > 0.25) throw new TransferError("missingSegment")
      // Find by presentation time. Rerouted playlists can have different
      // sequence numbers and GOP lengths. Decode overlap only once on export.
      while (track.parts[track.index]?.end <= until + 0.001) track.index++
    }
    while (true) {
      signal.throwIfAborted()
      // Advance the lagging track first so paired coverage continues to grow.
      const next = tracks.filter(t => !cursor[t.kind]?.done)
        .sort((a, b) => (cursor[a.kind]?.end ?? 0) - (cursor[b.kind]?.end ?? 0))[0]
      if (!next) return
      const { kind, parts, index } = next
      const part = parts[index]
      if (!part || part.start > (cursor[kind]?.end ?? 0) + 0.04) throw new TransferError("missingSegment")
      const startRun = next.run === undefined || part.boundary
      const init = startRun && part.init ? (await read(part.init)).data : undefined
      const segment = await read(part)
      if (startRun) next.run = part.start
      if (!segment.ts && !part.init) throw new TransferError("missingSegment")
      // A replacement GOP can begin at exactly the old run's origin. Keep
      // the two initialization boxes separate even when their times match.
      const group = (cursor[kind]?.group ?? 0) + Number(startRun)
      const section: XSection = {
        separate, run: next.run!, group, end: part.end, done: index === parts.length - 1, transport: segment.ts,
      }
      signal.throwIfAborted()
      await write({ kind, data: init ? new Blob([init, segment.data]) : segment.data, start: part.start,
        range: [part.start, section.done ? job.duration : part.end], x: { section } })
      cursor[kind] = section
      next.index++
    }
  }

  const visited = new Set<string>()
  for (const root of plan.playlists) {
    try {
      const master = await list(root)
      const streams = master.parts.length ? [{ url: root, audio: undefined }] : orderStreams(master.streams, job.size)
      for (const stream of streams) {
        if (visited.has(stream.url)) continue
        visited.add(stream.url)
        try {
          const picture = master.parts.length ? master : await list(stream.url)
          const sound = stream.audio ? await list(stream.audio) : undefined
          await collect(picture.parts, sound?.parts)
          return
        } catch (error) {
          signal.throwIfAborted()
          if (!canSwitch(error)) throw error
          fault = error
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (!canSwitch(error)) throw error
      fault = error
    }
  }
  throw fault ?? new TransferError("sourceUnavailable")
}
