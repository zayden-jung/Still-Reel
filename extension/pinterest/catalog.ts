import { dimension, pinMedia, validPinVideo } from "./media-url.ts"
import type { Pin, Rendition } from "./types.ts"

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}

// Exact string IDs retain all digits. Only a matching Pin is allowed to
// supply video data, even if the same response contains recommendations.
export function readPin(input: unknown, id: string): Pin | undefined {
  let remaining = 20_000
  function visit(value: unknown, depth: number): Pin | undefined {
    if (--remaining < 0 || depth > 22 || !value || typeof value !== "object") return
    const record = fields(value)
    if ((record.entityId ?? record.id) === id) {
      const story = fields(record.story_pin_data ?? record.storyPinData)
      const blocks = Array.isArray(story.pages) && story.pages.length === 1 ? fields(story.pages[0]).blocks : undefined
      const video = fields(record.videos)
      const block = Array.isArray(blocks) && blocks.length === 1 ? fields(fields(blocks[0]).video) : {}
      const entries = video.video_list ?? video.videoList ?? block.video_list ?? block.videoList
      const renditions = (Array.isArray(entries) ? entries : Object.values(fields(entries))).slice(0, 50).flatMap(value => {
        const entry = fields(value)
        const { url, width, height } = entry
        const duration = entry.durationMs ?? entry.duration
        const kind = pinMedia(url, "mp4") ? "mp4" : "hls"
        if (typeof url !== "string" || typeof duration !== "number" || !dimension(width) || !dimension(height)) return []
        const video: Rendition = { url, kind, width, height, duration: duration / 1000 }
        return validPinVideo(video) ? [video] : []
      })
      if (renditions.length) {
        const title = [record.title, record.grid_title, record.gridTitle].find(v => typeof v === "string" && v.trim())
        return { id, title: typeof title === "string" ? title.trim().slice(0, 250) : "",
          renditions: renditions.sort((a, b) => b.width * b.height - a.width * a.height) }
      }
    }
    for (const child of Array.isArray(value) ? value : Object.values(record)) {
      if (remaining <= 0) break
      const result = visit(child, depth + 1)
      if (result) return result
    }
  }
  return visit(input, 0)
}

export function readPinScript(text: string, id: string) {
  if (text.length > 12_000_000 || !text.includes(id) || !/video_list|videoList/.test(text)) return
  try { return readPin(JSON.parse(text), id) }
  catch { /* Some pages put a Relay response in the second argument of a script call. */ }
  const relay = /window\.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__\(\s*"(?:[^"\\]|\\.)*"\s*,\s*(?=\{)/g
  let calls = 0
  for (const match of text.matchAll(relay)) {
    if (++calls > 24) return
    const start = match.index + match[0].length
    const object = text.slice(start)
    let depth = 0
    for (const token of object.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
      if (token[0] === "{") depth++
      if (token[0] === "}" && --depth === 0) {
        try {
          const pin = readPin(JSON.parse(object.slice(0, token.index + 1)), id)
          if (pin) return pin
        } catch { /* Accept JSON objects only. */ }
        break
      }
    }
  }
}
