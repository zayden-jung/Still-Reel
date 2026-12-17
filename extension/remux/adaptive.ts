import {
  AudioSampleSink, AudioSampleSource, BlobSource, Input, MP4, Mp4OutputFormat, Output, Quality,
  MPEG_TS, VideoSampleSink, VideoSampleSource, WEBM, WebMOutputFormat,
  type AudioSample, type InputAudioTrack, type InputVideoTrack, type Target, type VideoSample,
} from "mediabunny"
import type { Dimensions, Format } from "../media"
import { RemuxError } from "./error"
import type { Prepared } from "./tracks"
import { Timeline } from "./timeline"

type Options = {
  format: Format
  resolution: Dimensions
  duration: number
  videoRate: number
  audioRate?: number
}

// Playlist and page metadata can overstate a rendition's dimensions.
// Read the stored track headers before choosing an output size.
export async function storedVideoSize(source: Prepared, signal: AbortSignal): Promise<Dimensions> {
  let size: Dimensions | undefined
  for (const blob of source.tracks.flat()) {
    signal.throwIfAborted()
    const input = new Input({ source: new BlobSource(blob), formats: [MP4, WEBM, MPEG_TS] })
    try {
      const track = await input.getPrimaryVideoTrack()
      if (!track) continue
      const width = await track.getDisplayWidth()
      const height = await track.getDisplayHeight()
      if (!size || width * height > size.width * size.height) size = { width, height }
    } catch {
      signal.throwIfAborted()
      throw new RemuxError("remuxFailed")
    } finally {
      input.dispose()
    }
  }
  signal.throwIfAborted()
  if (!size) throw new RemuxError("missingTrack")
  return size
}

// An uninterrupted fMP4 playlist at the requested size can be remuxed
// directly. MPEG-TS and timestamp resets need a new presentation timeline.
export async function canCopyPlaylist(source: Prepared, size: Dimensions, signal: AbortSignal) {
  for (const group of source.tracks) {
    if (group.length !== 1) return false
    signal.throwIfAborted()
    const input = new Input({ source: new BlobSource(group[0]), formats: [MP4] })
    try {
      if (Math.abs(await input.getFirstTimestamp()) > 0.045) return false
      const video = await input.getPrimaryVideoTrack()
      if (video && (Math.abs(await video.getDisplayWidth() - size.width) > 1 ||
          Math.abs(await video.getDisplayHeight() - size.height) > 1)) return false
    } catch { throw new RemuxError("remuxFailed") }
    finally { input.dispose() }
  }
  return true
}

// Preserve presentation time across decoder resets. Seeking can cause a
// rendition to restart before the end of the preceding one. Decode its GOP
// from the keyframe but never send a duplicate timestamp to the encoder.
async function pump<T extends VideoSample | AudioSample>(
  sections: { start: number; shift: number; samples: () => AsyncIterable<T> }[],
  source: { add: (sample: T) => Promise<void>; close: () => void },
  kind: "video" | "audio", duration: number, signal: AbortSignal, progress?: (time: number) => void,
) {
  const timeline = new Timeline()
  let last = -Infinity
  let reported = -Infinity
  for (const section of sections.sort((a, b) => a.start - b.start)) {
    signal.throwIfAborted()
    for await (const sample of section.samples()) {
      try {
        signal.throwIfAborted()
        if (section.shift) sample.setTimestamp(sample.timestamp + section.shift)
        if (sample.timestamp <= last + 0.000001) continue
        last = sample.timestamp
        timeline.add(last, sample.duration)
        await source.add(sample)
        if (last - reported >= 0.2) {
          reported = last
          progress?.(Math.max(0, last))
        }
      } finally {
        sample.close()
      }
    }
  }
  if (!timeline.complete(duration)) throw new RemuxError(kind === "video" ? "videoGap" : "audioGap")
  source.close()
}

// Each init box supplies a separate decoder configuration. Feed the decoded
// samples to a single encoder at the requested output size, without a player.
export async function convertSections(
  { tracks, starts }: Prepared, options: Options, target: Target, signal: AbortSignal,
  progress?: (time: number) => void,
) {
  signal.throwIfAborted()
  const mp4 = options.format === "mp4"
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(), target })
  const inputs: Input[] = []
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal])
  try {
    const videos: InputVideoTrack[] = []
    const audios: InputAudioTrack[] = []
    const offsets = new Map<InputVideoTrack | InputAudioTrack, number>()
    for (const [i, group] of tracks.entries()) {
      for (const [j, blob] of group.entries()) {
        active.throwIfAborted()
        const input = new Input({ source: new BlobSource(blob), formats: [MP4, WEBM, MPEG_TS] })
        inputs.push(input)
        const video = await input.getPrimaryVideoTrack()
        const audio = options.audioRate && await input.getPrimaryAudioTrack()
        // Use a single offset for a multiplexed input to preserve A/V sync.
        if (starts) {
          const shift = starts[i][j] - await input.getFirstTimestamp()
          if (!Number.isFinite(shift)) throw new RemuxError("changed")
          if (video) offsets.set(video, shift)
          if (audio) offsets.set(audio, shift)
        }
        if (video) videos.push(video)
        if (audio) audios.push(audio)
      }
    }
    if (!videos.length || (options.audioRate && !audios.length)) throw new RemuxError("missingTrack")
    const { width, height } = options.resolution
    let fits = false
    const frames: { start: number; shift: number; samples: () => AsyncIterable<VideoSample> }[] = []
    for (const track of videos) {
      const w = await track.getDisplayWidth()
      const h = await track.getDisplayHeight()
      if (Math.abs((w * height) / (h * width) - 1) > 0.015) throw new RemuxError("changed")
      if (w + 1 >= width && h + 1 >= height) fits = true
      const shift = offsets.get(track) ?? 0
      frames.push({ shift, start: await track.getFirstTimestamp() + shift, samples: () => new VideoSampleSink(track).samples() })
    }
    if (!fits) throw new RemuxError("lowSource")
    const picture = new VideoSampleSource({
      codec: mp4 ? "avc" : "vp9", quality: new Quality({ bitrate: options.videoRate }),
      sizeChangeBehavior: "contain", transform: { width, height },
    })
    output.addVideoTrack(picture)
    const jobs = [() => pump(frames, picture, "video", options.duration, active, progress)]
    if (options.audioRate) {
      const sound = new AudioSampleSource({ codec: mp4 ? "aac" : "opus", quality: new Quality({ bitrate: options.audioRate }) })
      const audio = await Promise.all(audios.map(async track => {
        const shift = offsets.get(track) ?? 0
        return { shift, start: await track.getFirstTimestamp() + shift, samples: () => new AudioSampleSink(track).samples() }
      }))
      output.addAudioTrack(sound)
      jobs.push(() => pump(audio, sound, "audio", options.duration, active))
    }
    active.throwIfAborted()
    await output.start()
    await Promise.all(jobs.map(job => job()))
    active.throwIfAborted()
    await output.finalize()
  } catch (error) {
    stop.abort()
    await output.cancel().catch(() => {})
    signal.throwIfAborted()
    if (error instanceof RemuxError) throw error
    throw new RemuxError("encode")
  } finally {
    inputs.forEach(input => input.dispose())
  }
}
