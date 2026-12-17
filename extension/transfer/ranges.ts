import type { Segments } from "./segments"
import type { XPiece } from "./x-download"
import { expired, mediaURL, type Kind } from "./sources"

export type Issue = "linkExpired" | "accessDenied" | "sourceRefresh" | "transferInterrupted" | "sourceUnavailable" | "protected" |
  "sourceRejected" | "changedFile" | "missingRange" | "wrongRange" | "notMedia" | "missingSegment" | "unexpectedStream" |
  "xLookupEmpty" | "xResolutionMissing"
export class TransferError extends Error {
  readonly key: Issue
  readonly status?: number
  readonly retryAfter?: number
  constructor(key: Issue, status?: number, retryAfter?: number) {
    super(key)
    this.key = key
    this.status = status
    this.retryAfter = retryAfter
  }
}
export type FileState = { offset: number; total?: number; etag?: string; done?: boolean }
export type Offsets = Partial<Record<Kind, FileState>>
export type Piece = { kind: Kind; data: Blob; start: number; state?: FileState; segment?: Segments[Kind]; range?: [number, number]; x?: XPiece }
export type Commit = (piece: Piece) => Promise<void>
export type Request = (url: string, init: RequestInit) => Promise<Response>

export async function request(url: string, init: RequestInit, signal: AbortSignal, send: Request) {
  const link = mediaURL(url)
  if (!link) throw new TransferError("sourceUnavailable")
  if (expired(link)) throw new TransferError("linkExpired")
  const signals = [signal, AbortSignal.timeout(45_000)]
  if (init.signal) signals.push(init.signal)
  const response = await send(url, {
    ...init, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.any(signals),
  })
  return checkedResponse(response, () => expired(link))
}

/** Map HTTP failures to download states, using explicit expiry evidence and server retry hints. */
export async function checkedResponse(response: Response, isExpired: () => boolean = () => false) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    const status = response.status
    if (status === 401 || status === 403) throw new TransferError(isExpired() ? "linkExpired" : "accessDenied", status)
    if (status === 404 || status === 410) throw new TransferError("sourceUnavailable", status)
    if (status === 408 || status === 429 || status >= 500) {
      const delay = response.headers.get("retry-after")
      const retryAt = delay && /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay ?? "")
      throw new TransferError("transferInterrupted", status, Number.isFinite(retryAt) ? retryAt : undefined)
    }
    throw new TransferError(status === 416 ? "wrongRange" : "sourceRejected", status)
  }
  return response
}

export function waitForNext(signal: AbortSignal, ms: number) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve() }, ms)
    signal.addEventListener("abort", abort, { once: true })
  })
}

const partSize = 4 * 1024 * 1024
const checkpoint = 1024 * 1024

/** Verify that a response belongs to the expected file and starts at the requested byte. */
function validate(response: Response, offset: number, max: number, known?: number, tag?: string) {
  const headers = response.headers
  const type = headers.get("content-type") ?? ""
  if (type && !/^(?:(?:video|audio)\/(?:mp4|webm)|application\/octet-stream)(?:;|$)/i.test(type)) {
    throw new TransferError("notMedia", response.status)
  }
  const etag = headers.get("etag") ?? undefined
  if (tag && etag && tag !== etag) throw new TransferError("changedFile", response.status)
  const length = Number(headers.get("content-length"))
  const partial = headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i)
  if (response.status === 200 && offset) throw new TransferError("missingRange", response.status)
  const total = partial ? Number(partial[3]) : length || known
  if (total && (!Number.isSafeInteger(total) || total <= offset || (known && known !== total))) {
    throw new TransferError("changedFile", response.status)
  }
  if (response.status === 200 && !offset && !partial) return { total, etag, end: total }
  if (response.status !== 206 || !partial || !total) throw new TransferError("missingRange", response.status)
  const end = Number(partial[2]) + 1
  if (Number(partial[1]) !== offset || end <= offset || end > total || end > max ||
      (length && length !== end - offset)) throw new TransferError("wrongRange", response.status)
  return { total, etag, end }
}

// One request at a time. Only acknowledged, validated bytes advance the
// offset. A server ignoring Range on resume cannot corrupt the saved prefix.
export async function downloadRanges(plan: Partial<Record<Kind, { url?: string; mime: string; bytes: number }>>,
  saved: Offsets, write: Commit, signal: AbortSignal, send: Request = fetch, pace = 500, open = request) {
  const state: Offsets = { ...saved }
  let first = true
  for (const kind of ["video", "audio"] as const) {
    const track = plan[kind]
    if (!track?.url) continue
    let offset = state[kind]?.offset ?? 0
    while (!state[kind]?.done) {
      signal.throwIfAborted()
      if (!first) await waitForNext(signal, pace)
      first = false
      const known = state[kind]?.total ?? (track.bytes || undefined)
      const end = Math.min(offset + partSize, known ?? Infinity)
      const tag = state[kind]?.etag
      const headers = new Headers({ Range: "bytes=" + offset + "-" + (end - 1) })
      // If-Range requires a strong validator before reusing persisted bytes.
      if (offset && tag && !tag.startsWith("W/")) headers.set("If-Range", tag)
      const response = await open(track.url, { headers }, signal, send)
      const reader = response.body?.getReader()
      if (!reader) throw new TransferError("notMedia", response.status)
      try {
        const expected = validate(response, offset, end, known, tag)
        let blocks: Uint8Array<ArrayBuffer>[] = []
        let length = 0
        while (true) {
          const { value, done } = await reader.read()
          signal.throwIfAborted()
          // For unknown-length 200 responses keep one block in reserve
          // until EOF, so even a chunked file checkpoints as it arrives.
          if (value?.length && !expected.end && length >= checkpoint) {
            const cursor = { offset: offset + length, etag: expected.etag ?? tag }
            await write({ kind, start: offset, data: new Blob(blocks, { type: track.mime }), state: cursor })
            offset = cursor.offset
            length = 0
            blocks = []
          }
          if (value?.length) {
            blocks.push(new Uint8Array(value))
            length += value.length
          }
          const next = offset + length
          if (expected.end && next > expected.end) throw new TransferError("wrongRange", response.status)
          if (done && (!length || (expected.end && next !== expected.end))) throw new TransferError("transferInterrupted")
          // Keep the final block until EOF confirms this response's length.
          if (!done && (length < checkpoint || !expected.end || next === expected.end)) continue
          const total = expected.total ?? (done ? next : undefined)
          const cursor = { offset: next, total, etag: expected.etag ?? tag, done: done && next === total }
          await write({ kind, start: offset, data: new Blob(blocks, { type: track.mime }), state: cursor })
          state[kind] = cursor
          offset = next
          length = 0
          blocks = []
          if (done) break
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
    }
  }
}
