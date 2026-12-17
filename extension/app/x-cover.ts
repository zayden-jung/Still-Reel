import { resolutions, shortEdge } from "../media"
import { preferredSize, videoQualities } from "../preferences"
import { coverSources, TransferError } from "../transfer"
import { selectX, splitX } from "../xmedia"
import type { Cover, Start } from "./queue"

// Runs only for an explicit download from an unloaded poster. Keep this
// network operation outside the queue's serialized database transitions.
export async function resolveCover(id: string, request: Cover): Promise<Start> {
  const key = splitX(id)
  const { audio, format, preset, quality, title, account, publishedAt, probe } = request
  if (!key || !(probe instanceof Blob) || !videoQualities.includes(quality) || typeof audio !== "boolean" ||
      typeof title !== "string" || !["mp4", "webm"].includes(format) ||
      (preset !== undefined && !["standard", "small", "high"].includes(preset))) throw new TransferError("sourceRejected")
  const { media, sizes, duration } = await coverSources(key.post, key.media, request.available, AbortSignal.timeout(20_000))
  sizes.sort((a, b) => shortEdge(b) - shortEdge(a))
  const size = preferredSize(resolutions(sizes[0], sizes.map(shortEdge)), quality)
  const plan = selectX(media, size)
  if (!plan) throw new TransferError("xResolutionMissing")
  return {
    op: "start", title, account, publishedAt, probe, plan, seed: [],
    selection: { resolution: size, audio, audioIfPresent: true, format, preset },
    clip: { id, duration, ...size, tracks: [{ kind: "video", mime: "video/mp4" }] },
  }
}
