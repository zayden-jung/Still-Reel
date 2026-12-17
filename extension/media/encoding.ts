import {
  canEncodeAudio, canEncodeVideo, MediaStreamAudioTrackSource, MediaStreamVideoTrackSource,
  type Output, Quality,
} from "mediabunny"
import { audioRate, videoRate, type ExportOptions } from "./options"
import { MediaError, streamOf, type Failure, type Progress } from "./playback"

// Capture timestamps use wall time. Rebase after a stall so buffering and pauses
// don't introduce frozen frames or silent gaps into the saved file.
function playbackClock(video: HTMLVideoElement, frameRate?: number) {
  let offset = 0
  let previous = -1
  return <T extends { timestamp: number; setTimestamp: (seconds: number) => void }>(sample: T) => {
    const drift = sample.timestamp + offset - video.currentTime
    if (Math.abs(drift) > 0.15) offset -= drift
    const time = sample.timestamp + offset
    const next = frameRate ? Math.round(time * frameRate) / frameRate : time
    if (next <= previous || next >= video.duration) return null
    sample.setTimestamp(next)
    previous = next
    return sample
  }
}

export async function supported(format: ExportOptions["format"], audio: boolean) {
  const mp4 = format === "mp4"
  const [picture, sound] = await Promise.all([
    canEncodeVideo(mp4 ? "avc" : "vp9"),
    !audio || canEncodeAudio(mp4 ? "aac" : "opus", { sampleRate: 48000, numberOfChannels: 2 }),
  ])
  return picture && sound
}

export async function encode(
  video: HTMLVideoElement,
  options: ExportOptions,
  output: Output,
  signal: AbortSignal,
  update: Progress,
) {
  const stream = streamOf(video)
  const [image] = stream.getVideoTracks()
  const [sound] = stream.getAudioTracks()
  const mp4 = options.format === "mp4"
  const { width, height } = options.resolution
  const listeners = new AbortController()
  let pictureEnd = -1
  let audioEnd = -1
  try {
    if (!image || (options.audio && !sound)) throw new MediaError("missingTrack")
    // A captured track can report its display refresh rate instead of the frame rate.
    const reported = image.getSettings().frameRate
    const frameRate = reported && reported >= 1 && reported <= 60 ? Math.round(reported) : 30
    const scale = width !== video.videoWidth || height !== video.videoHeight
    const picture = new MediaStreamVideoTrackSource(image, {
      codec: mp4 ? "avc" : "vp9",
      quality: new Quality({ bitrate: videoRate(options) }),
      latencyMode: "realtime",
      sizeChangeBehavior: "contain",
      transform: {
        ...(scale ? { width, height } : {}),
        process: playbackClock(video, frameRate),
      },
      onEncodedPacket: packet => { pictureEnd = packet.timestamp + packet.duration },
    }, { frameRate: null })
    output.addVideoTrack(picture, { frameRate })
    const sources: (MediaStreamVideoTrackSource | MediaStreamAudioTrackSource)[] = [picture]
    if (options.audio) {
      const audio = new MediaStreamAudioTrackSource(sound, {
        codec: mp4 ? "aac" : "opus",
        quality: new Quality({ bitrate: audioRate }),
        transform: { process: playbackClock(video) },
        onEncodedPacket: packet => { audioEnd = packet.timestamp + packet.duration },
      })
      output.addAudioTrack(audio)
      sources.push(audio)
    }

    const on = { signal: listeners.signal }
    const ended = new Promise<void>((resolve, reject) => {
      const fail = (reason: Failure) => reject(new MediaError(reason))
      signal.addEventListener("abort", () => reject(signal.reason), on)
      video.addEventListener("ended", () => resolve(), on)
      video.addEventListener("error", () => fail("playback"), on)
      video.addEventListener("emptied", () => fail("playback"), on)
      video.addEventListener("seeking", () => fail("seek"), on)
      video.addEventListener("ratechange", () => {
        if (video.playbackRate !== 1) fail("rate")
      }, on)
      const pause = () => {
        sources.forEach(source => source.pause())
        update("waiting", video.currentTime)
      }
      video.addEventListener("waiting", pause, on)
      video.addEventListener("pause", pause, on)
      video.addEventListener("playing", () => {
        sources.forEach(source => source.resume())
        update("recording", video.currentTime)
      }, on)
      video.addEventListener("timeupdate", () => {
        if (!video.paused && video.readyState >= 3) update("recording", video.currentTime)
      }, on)
    })
    const interrupted = Promise.race([ended, ...sources.map(source => source.errorPromise)])
    await Promise.race([output.start(), interrupted])
    signal.throwIfAborted()
    await Promise.race([video.play(), interrupted])
    await interrupted
    signal.throwIfAborted()
    update("saving", video.duration)
    await output.finalize()
    const minimum = Math.max(0, video.duration - 0.75)
    if (pictureEnd < minimum || (options.audio && audioEnd < minimum)) {
      throw new MediaError("incomplete")
    }
  } finally {
    listeners.abort()
    stream.getTracks().forEach(track => track.stop())
  }
}
