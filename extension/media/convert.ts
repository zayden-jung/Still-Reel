import {
  BlobSource, BufferSource, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat,
  type Target,
} from "mediabunny"
import { audioRate, videoRate, type ExportOptions } from "./options"
import { MediaError } from "./playback"

// The input has passed packet-level validation. Decode and re-encode locally,
// independently of the page's video element and playback clock.
export async function convert(
  data: ArrayBuffer | Blob,
  options: ExportOptions,
  target: Target,
  signal: AbortSignal,
  progress: (seconds: number) => void,
) {
  signal.throwIfAborted()
  const input = new Input({ source: data instanceof Blob ? new BlobSource(data) : new BufferSource(data), formats: [MP4, WEBM] })
  const mp4 = options.format === "mp4"
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(), target,
  })
  try {
    const { width, height } = options.resolution
    const video = await input.getPrimaryVideoTrack()
    if (!video || (options.audio && !await input.getPrimaryAudioTrack())) throw new MediaError("missingTrack")
    if (width > await video.getDisplayWidth() + 1 || height > await video.getDisplayHeight() + 1) {
      throw new MediaError("lowSource")
    }
    const conversion = await Conversion.init({
      input, output, tracks: "primary", showWarnings: false,
      video: {
        width, height, fit: "contain", codec: mp4 ? "avc" : "vp9",
        bitrate: videoRate(options), forceTranscode: true,
      },
      audio: options.audio ? { codec: mp4 ? "aac" : "opus", bitrate: audioRate } : { discard: true },
    })
    if (!conversion.isValid || conversion.discardedTracks.some(t => t.reason !== "discarded_by_user")) {
      throw new MediaError("encode")
    }
    signal.throwIfAborted()
    const cancel = () => { void conversion.cancel().catch(() => {}) }
    signal.addEventListener("abort", cancel, { once: true })
    try {
      conversion.onProgress = (_, time) => progress(time)
      await conversion.execute()
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  } catch (error) {
    await output.cancel().catch(() => {})
    signal.throwIfAborted()
    if (error instanceof MediaError) throw error
    throw new MediaError("encode")
  } finally {
    input.dispose()
  }
}
