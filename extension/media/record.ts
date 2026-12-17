import { Mp4OutputFormat, Output, WebMOutputFormat, type Target } from "mediabunny"
import { encode } from "./encoding"
import type { ExportOptions } from "./options"
import { checkVideo, MediaError, rewind, type Source, type Progress } from "./playback"

export async function record(
  source: Source,
  options: ExportOptions,
  target: Target,
  signal: AbortSignal,
  update: Progress = () => {},
) {
  checkVideo(source)
  const { video } = source
  const mp4 = options.format === "mp4"
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
    target,
  })
  const guard = new AbortController()
  const stop = AbortSignal.any([signal, guard.signal])
  const rate = video.playbackRate
  const loop = video.loop
  const paused = video.paused
  const position = video.currentTime
  // A player may replace its blob URL while switching source quality.
  let recordingUrl: string | undefined
  const sameVideo = () => (source.isCurrent?.() ?? true) && (!recordingUrl || video.currentSrc === recordingUrl)
  const monitor = setInterval(() => {
    if (!sameVideo() || source.isAd?.()) {
      const lostPlayback = !video.currentSrc && (source.isCurrent?.() ?? true)
      guard.abort(new MediaError(lostPlayback ? "playback" : "changed"))
    }
  }, 250)
  let complete = false
  try {
    stop.throwIfAborted()
    update("preparing", 0)
    video.loop = false
    video.playbackRate = 1
    await rewind(source, options, stop, update)
    stop.throwIfAborted()
    recordingUrl = video.currentSrc
    await encode(video, options, output, stop, update)
    stop.throwIfAborted()
    complete = true
  } finally {
    clearInterval(monitor)
    if (!complete) {
      await output.cancel().catch(() => {})
    }
    if (sameVideo()) {
      video.loop = loop
      video.playbackRate = rate
      if (!complete && !source.isAd?.()) {
        video.currentTime = position
        if (paused) video.pause()
        else void video.play().catch(() => {})
      }
    }
  }
}
