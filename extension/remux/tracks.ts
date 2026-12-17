import { RemuxError } from "./error"
import { assemble, header, sameBytes } from "./fragments"
import { mp4Layout, mp4Sections } from "./mp4"
import { webmLayout } from "./webm"

// Reopened MediaSources repeat their initialization and can overlap the last
// few seconds. A truncated tail may be replaced only by the later run. The
// normal packet-level completeness check still runs on the stitched track.
export async function joinRuns(runs: Blob[], signal: AbortSignal) {
  signal.throwIfAborted()
  if (runs.length === 1) return runs[0]
  const pieces = new Map<number, Blob>()
  let init: Blob | undefined
  try {
    for (const [index, run] of runs.entries()) {
      const interrupted = index < runs.length - 1
      const view = await header(run, 0)
      const layout = view.getUint32(0) === 0x1a45dfa3
        ? await webmLayout(run, signal, interrupted) : await mp4Layout(run, signal, interrupted)
      if (!layout) throw new RangeError()
      const current = new Blob(layout.header)
      if (init && !await sameBytes(init, current, signal)) throw new RangeError()
      init ??= current
      for (const piece of layout.pieces) {
        signal.throwIfAborted()
        const slice = run.slice(piece.start, piece.end)
        const existing = pieces.get(piece.time)
        if (existing && !await sameBytes(existing, slice, signal)) throw new RangeError()
        pieces.set(piece.time, slice)
      }
    }
    if (!init || !pieces.size) throw new RangeError()
    const ordered = [...pieces].sort(([a], [b]) => a - b).map(([, slice]) => slice)
    return new Blob([init, ...ordered], { type: runs[0].type })
  } catch {
    signal.throwIfAborted()
    throw new RemuxError("resumeMismatch")
  }
}

// HLS discontinuities may reset decode time. The playlist supplies the
// presentation origin of each independently initialized run.
export type Prepared = { tracks: Blob[][]; starts?: number[][] }

// Keep separate SourceBuffers separate, including a continuous audio track
// accompanying a video that changes configuration.
export async function prepareTracks(blobs: Blob[], signal: AbortSignal): Promise<Prepared> {
  const tracks: Blob[][] = []
  try {
    for (const blob of blobs) {
      signal.throwIfAborted()
      const view = await header(blob, 0)
      const layouts = view.getUint32(0) === 0x1a45dfa3
        ? [await webmLayout(blob, signal)] : await mp4Sections(blob, signal) ?? [undefined]
      const sections = []
      for (const layout of layouts) sections.push(await assemble(blob, layout, signal))
      tracks.push(sections)
    }
    return { tracks }
  } catch {
    signal.throwIfAborted()
    throw new RemuxError("remuxFailed")
  }
}
