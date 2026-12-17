import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

async function sampleFile(t, { portrait = false, audio = true, duration = 3, fragmented = false, size } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-test-"))
  t.after(() => rm(directory, { recursive: true }))
  const path = join(directory, "source.mp4")
  execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=" + (size ?? (portrait ? "360x640" : "640x360")) + ":rate=30",
    ...(audio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-c:a", "aac"] : []),
    "-t", String(duration), "-c:v", "libx264", "-pix_fmt", "yuv420p",
    // Keep the eleven-minute recovery fixture small enough for browser transport.
    ...(fragmented && duration > 600 ? ["-crf", "39", "-preset", "veryfast"] : []),
    ...(fragmented
      ? ["-g", "30", "-sc_threshold", "0", "-bf", "0", "-movflags", "+frag_keyframe+empty_moov+default_base_moof"]
      : ["-movflags", "+faststart"]),
    path,
  ])
  return path
}

export async function sample(t, options) {
  const path = await sampleFile(t, options)
  return "data:video/mp4;base64," + (await readFile(path)).toString("base64")
}

// A synchronous child with both stdin and stdout piped can block on a
// large sample. Keep the input and both outputs in the test's temp dir.
export async function mp4Tracks(t) {
  const path = await sampleFile(t, { fragmented: true })
  const outputs = ["v", "a"].map(kind => path + "." + kind + ".mp4")
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", path,
    ...outputs.flatMap((file, i) => ["-map", i ? "0:a" : "0:v", "-c", "copy",
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof", file]),
  ], { timeout: 30000 })
  return Promise.all(outputs.map(file => readFile(file)))
}

export async function probe(t, bytes) {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-probe-"))
  t.after(() => rm(directory, { recursive: true }))
  const path = join(directory, "output")
  await writeFile(path, bytes)
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-i", path, "-f", "null", "-"])
  const result = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height,start_time,duration,nb_frames",
    "-of", "json", path,
  ])
  return JSON.parse(result)
}

export function mp4Pieces(bytes) {
  const starts = []
  let end = bytes.length
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    if (size < 8 || offset + size > bytes.length) throw new Error("Invalid MP4 fixture")
    const type = bytes.toString("ascii", offset + 4, offset + 8)
    if (type === "moof") starts.push(offset)
    if (type === "mfra") end = offset
    offset += size
  }
  return [0, ...starts].map((offset, i) => bytes.subarray(offset, starts[i] ?? end))
}

// Generate a synthetic, silent X-style stream. The long case has two AVC
// configurations and the same twelve GOP lengths as the reported post.
export function adaptiveParts(long = false) {
  const lengths = long ? [90, 90, 90, 77, 13, 90, 90, 11, 79, 90, 90, 6] : [30, 30, 30, 6]
  const count = lengths.reduce((n, length) => n + length, 0)
  const encode = (size, frames) => mp4Pieces(execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=" + size + ":rate=30",
    "-frames:v", String(frames), "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-threads", "3", "-preset", "veryfast", "-crf", "26", "-g", "90", "-bf", "2", "-sc_threshold", "0",
    "-force_key_frames", "expr:" + lengths.map((_, i) =>
      "eq(n," + lengths.slice(0, i).reduce((sum, n) => sum + n, 0) + ")").join("+"),
    "-video_track_timescale", "90000", "-movflags", "+frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets",
    "-f", "mp4", "pipe:1",
  ], { maxBuffer: 64e6 }))
  const first = encode(long ? "960x720" : "480x360", lengths[0])
  const [header, , ...rest] = encode(long ? "1440x1080" : "960x720", count)
  const parts = [...first, header, ...rest]
  const fragments = parts.filter(p => p.includes("moof"))
  if (fragments.length !== lengths.length ||
      fragments.some((p, i) => p.readUInt32BE(p.indexOf("trun") + 8) !== lengths[i])) throw new Error("Unexpected GOP")
  return { parts, count, duration: count / 30 }
}

export async function appendVideo(video, parts, duration, complete = true) {
  await video.evaluate(async (element, { chunks, duration, complete }) => {
    const once = (target, name) => new Promise((resolve, reject) => {
      target.addEventListener(name, resolve, { once: true })
      target.addEventListener("error", () => reject(new Error("MSE rejected fixture")), { once: true })
    })
    const media = new MediaSource()
    const opened = once(media, "sourceopen")
    const ready = once(element, "loadeddata")
    element.src = URL.createObjectURL(media)
    await opened
    const source = media.addSourceBuffer('video/mp4; codecs="avc1.64001f"')
    media.duration = duration
    for (const chunk of chunks) {
      const done = once(source, "updateend")
      source.appendBuffer(Uint8Array.from(atob(chunk), c => c.charCodeAt(0)))
      await done
    }
    if (complete) media.endOfStream()
    await ready
    element.changes = []
    for (const name of ["play", "seeking", "ratechange"]) element.addEventListener(name, () => element.changes.push(name))
  }, { chunks: parts.map(p => p.toString("base64")), duration, complete })
}

// Supply an initial range, then let each seek make more data available.
// All fragments are generated locally, including when the tab is offline.
export async function segmented(t, video, mode, duration = 3) {
  const src = await sample(t, { fragmented: true, duration })
  const bytes = Buffer.from(src.split(",")[1], "base64")
  const pieces = mp4Pieces(bytes)
  if (pieces.length <= duration) throw new Error("Missing MP4 fragments")
  const cuts = mode === "full" ? [] : pieces.slice(2).filter((_, i) => i % 15 === 0)
    .map(piece => piece.byteOffset - bytes.byteOffset)
  const parts = [0, ...cuts].map((offset, i) => bytes.subarray(offset, cuts[i]).toString("base64"))
  await video.evaluate(async (element, { mode, duration, parts }) => {
    const once = (target, name) => new Promise(resolve => target.addEventListener(name, resolve, { once: true }))
    const media = new MediaSource()
    const opened = once(media, "sourceopen")
    element.src = URL.createObjectURL(media)
    await opened
    const source = media.addSourceBuffer('video/mp4; codecs="avc1.64001e, mp4a.40.2"')
    media.duration = duration
    const append = async () => {
      const done = once(source, "updateend")
      source.appendBuffer(Uint8Array.from(atob(parts.shift()), c => c.charCodeAt(0)))
      await done
      if (!parts.length) media.endOfStream()
    }
    await append()
    await element.play()
    element.pause()
    const ready = once(element, "seeked")
    element.currentTime = 0.2
    await ready
    const counts = element.events = { seeks: 0, plays: 0 }
    element.addEventListener("play", () => { counts.plays++ })
    element.addEventListener("seeked", async () => {
      counts.seeks++
      if (mode === "load" && element.currentTime > 0.4 && parts.length && !source.updating) await append()
    })
  }, { mode, duration, parts })
}

// Real MP4 bytes cross the 128 MB window without ever sending a whole movie
// through a single browser message. Five frames per second keeps this cheap.
export async function longVideo(t) {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-long-"))
  t.after(() => rm(directory, { recursive: true }))
  const video = join(directory, "video.mp4")
  const audio = join(directory, "audio.mp4")
  const duration = 4254
  const flags = ["-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-t", String(duration)]
  execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=5",
    "-f", "lavfi", "-i", "sine=sample_rate=48000",
    "-map", "0:v", "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p",
    "-g", "25", "-sc_threshold", "0", "-bf", "0", ...flags, video,
    "-map", "1:a", "-c:a", "aac", "-b:a", "128k", "-frag_duration", "5000000", ...flags, audio,
  ])
  return { duration, data: [await readFile(video), await readFile(audio)] }
}

// Two separate streams like the AV1/MP4 and Opus/WebM pairing used in the player.
// Reorder only whole fragments in tests. Production parsing uses container lengths.
export async function separateTracks(t) {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-tracks-"))
  t.after(() => rm(directory, { recursive: true }))
  const picture = join(directory, "picture.mp4")
  const sound = join(directory, "sound.webm")
  execFileSync("ffmpeg", [
    "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30",
    "-f", "lavfi", "-i", "sine=sample_rate=48000",
    "-map", "0:v", "-t", "4", "-c:v", "libsvtav1", "-preset", "11", "-g", "30",
    "-pix_fmt", "yuv420p", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", picture,
    "-map", "1:a", "-t", "4", "-c:a", "libopus", "-cluster_time_limit", "1000", "-live", "1", sound,
  ], { stdio: "pipe" })
  const video = await readFile(picture)
  const audio = await readFile(sound)
  const clusters = Buffer.from("1f43b675", "hex")
  function parts(data, marker, delta = 0) {
    const points = [0]
    for (let i = data.indexOf(marker); i !== -1; i = data.indexOf(marker, i + 4)) points.push(i - delta)
    return points.map((p, i) => data.subarray(p, points[i + 1]).toString("base64"))
  }
  return { video: parts(video.subarray(0, video.indexOf("mfra") - 4), "moof", 4), audio: parts(audio, clusters) }
}
