import {
  BlobSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat,
  type EncodedPacket, type InputTrack, type Target,
} from "mediabunny"
import type { Format } from "../media"
import { RemuxError } from "./error"
import { opusDuration, Timeline } from "./timeline"
import { prepareTracks, type Prepared } from "./tracks"

interface Options {
  format: Format
  duration: number
  audio: boolean
}

/** Copy compressed packets and measure the presentation intervals contained in the output. */
async function copyTrack(
  input: InputTrack,
  send: (packet: EncodedPacket, first: boolean) => Promise<void>,
  duration: number,
  signal: AbortSignal,
  progress?: (seconds: number) => void,
) {
  const gap = input.isVideoTrack() ? "videoGap" : "audioGap"
  const opus = await input.getCodec() === "opus"
  const timeline = new Timeline(opus ? 0.002 : undefined)
  let first = true
  let previous = -1
  let lastYield = performance.now()
  for await (const packet of new EncodedPacketSink(input).packets()) {
    signal.throwIfAborted()
    if (first && packet.type !== "key") throw new RemuxError(gap)
    const length = opus ? Math.min(opusDuration(packet.data), packet.duration) : packet.duration
    timeline.add(packet.timestamp, length)
    await send(packet, first)
    first = false
    if (packet.timestamp - previous >= 0.2) {
      previous = packet.timestamp
      progress?.(Math.max(0, previous))
    }
    if (performance.now() - lastYield > 32) {
      await new Promise(resolve => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
  }
  if (!timeline.complete(duration)) throw new RemuxError(gap)
}

// Accept local blobs only. Each input can be a standalone track or a multiplexed
// file. Copy compressed packets without a decoder, encoder or playback clock.
export async function remux(
  source: Blob[] | Prepared,
  options: Options,
  target: Target,
  signal: AbortSignal,
  progress?: (seconds: number) => void,
) {
  signal.throwIfAborted()
  const inputs: Input[] = []
  const format = options.format === "mp4" ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat()
  const output = new Output({ format, target })
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal])
  try {
    const { tracks: groups } = Array.isArray(source) ? await prepareTracks(source, active) : source
    for (const group of groups) {
      if (group.length !== 1) throw new RemuxError("resumeMismatch")
      inputs.push(new Input({ source: new BlobSource(group[0]), formats: [MP4, WEBM] }))
    }
    const tracks = (await Promise.all(inputs.map(input => input.getTracks()))).flat()
    const video = tracks.find(track => track.isVideoTrack())
    const audio = options.audio ? tracks.find(track => track.isAudioTrack()) : undefined
    if (!video || (options.audio && !audio)) throw new RemuxError("missingTrack")
    const videoCodec = await video.getCodec()
    const videoConfig = await video.getDecoderConfig()
    if (!videoConfig || !videoCodec || !format.getSupportedVideoCodecs().includes(videoCodec)) {
      throw new RemuxError("fastFormat")
    }
    const picture = new EncodedVideoPacketSource(videoCodec)
    const rotation = await video.getRotation()
    output.addVideoTrack(picture, { rotation })
    const jobs = [async () => {
      const meta = { decoderConfig: videoConfig }
      await copyTrack(video, (packet, first) => picture.add(packet, first ? meta : undefined), options.duration, active, progress)
      picture.close()
    }]
    if (audio) {
      const audioCodec = await audio.getCodec()
      const audioConfig = await audio.getDecoderConfig()
      if (!audioConfig || !audioCodec || !format.getSupportedAudioCodecs().includes(audioCodec)) {
        throw new RemuxError("fastFormat")
      }
      const sound = new EncodedAudioPacketSource(audioCodec)
      output.addAudioTrack(sound)
      jobs.push(async () => {
        const meta = { decoderConfig: audioConfig }
        await copyTrack(audio, (packet, first) => sound.add(packet, first ? meta : undefined), options.duration, active)
        sound.close()
      })
    }
    active.throwIfAborted()
    await output.start()
    await Promise.all(jobs.map(job => job()))
    active.throwIfAborted()
    await output.finalize()
    return { width: await video.getDisplayWidth(), height: await video.getDisplayHeight() }
  } catch (error) {
    stop.abort()
    await output.cancel().catch(() => {})
    signal.throwIfAborted()
    if (error instanceof RemuxError) throw error
    throw new RemuxError("remuxFailed")
  } finally {
    inputs.forEach(input => input.dispose())
  }
}
