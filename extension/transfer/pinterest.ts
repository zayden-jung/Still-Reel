import { pinMedia, validPinPlan, type PinterestPlan } from "../pinterest"
import { TransferError, type Commit, type Offsets, type Request } from "./ranges"
import { transferMedia, type XCursor } from "./x-download"

export async function downloadPinterest(plan: PinterestPlan, audio: boolean, size: { width: number; height: number },
  saved: Offsets, cursor: XCursor | undefined,
  write: Commit, signal: AbortSignal, send: Request = fetch) {
  const { video } = plan
  if (!validPinPlan(plan, size)) throw new TransferError("sourceUnavailable")
  const options = [video, ...(plan.alternatives ?? [])]
  const job = { size, duration: video.duration, audio, saved: { ...saved }, cursor: { ...cursor } }
  let failure: unknown
  for (const candidate of options) {
    const files = candidate.kind === "mp4" ? [candidate.url] : []
    const playlists = candidate.kind === "hls" ? [candidate.url] : []
    if (job.cursor.file && !files.some(url => new URL(url).pathname === job.cursor.file?.path)) continue
    if (job.cursor.video && files.length) continue
    try {
      return await transferMedia({ files, playlists }, url => url === files[0] ? candidate : undefined,
        (url, list) => pinMedia(url, list ? "hls" : "segment"), job, write, signal, send, 180)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof TransferError) || error.key === "protected" || error.key === "transferInterrupted") throw error
      failure = error
    }
  }
  if (failure instanceof TransferError && failure.key === "sourceRejected" && !failure.status) {
    throw new TransferError("sourceUnavailable")
  }
  throw failure ?? new TransferError("changedFile")
}
