import { coverage, readBuffer } from "../buffer"
import { BufferError, type Background } from "../exporter"
import { MediaError } from "../media"
import { identify, type Clip, type Fragment } from "../resume"
import type { Placement } from "../sites"
import { dimensions, playerAddresses, selectSource, validPlan, type Catalog } from "../transfer"
import { send } from "./queue"

/** Read a bounded media catalog for the current watch ID from the page-world bridge. */
function sources(id: string): Catalog | undefined {
  if (location.pathname !== "/watch" || new URL(location.href).searchParams.get("v") !== id) return
  let result: Catalog | undefined
  function receive(event: Event) {
    const raw = (event as CustomEvent).detail
    if (typeof raw !== "string" || raw.length > 2_000_000) return
    try {
      const value = JSON.parse(raw)
      if (value?.id === id && Array.isArray(value.formats) && value.formats.length <= 240 &&
          Number.isFinite(value.duration) && value.duration > 0) result = value
    } catch { /* Ignore malformed responses. */ }
  }
  document.addEventListener("still-reel:sources-ready", receive, { once: true })
  document.dispatchEvent(new CustomEvent("still-reel:sources"))
  document.removeEventListener("still-reel:sources-ready", receive)
  return result
}

const addresses = playerAddresses()

/** Track current-player addresses and answer the worker's refresh requests for the watch page. */
export function registerSourceRefresh() {
  if (!/^(www\.)?youtube\.com$/.test(location.hostname) || chrome.extension.inIncognitoContext) return
  document.addEventListener("yt-navigate-start", addresses.clear)
  window.addEventListener("pagehide", addresses.clear)
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || location.pathname !== "/watch") return
    if (message?.type === "still-reel:player-address") {
      addresses.remember(message.url)
      respond(true)
      return
    }
    if (message?.type !== "still-reel:refresh-source") return
    const data = sources(message.id)
    respond(data && addresses.select(selectSource(data, message.selection, message.size)))
  })
}

/** Give the export panel one YouTube placement's media choices and queue operations. */
export function backgroundFor(place: Placement): Background {
  const { id } = place
  function follow(key: string, existing: boolean) {
    return {
      existing,
      async read() {
        if (location.pathname !== "/watch" || new URL(location.href).searchParams.get("v") !== id) return
        const result = await send({ op: "current", key })
        if (result.error) throw new BufferError("backgroundStopped")
        return result.current
      },
      async manage() {
        const result = await send({ op: "manager", key })
        if (result.error) throw new BufferError("backgroundStopped")
      },
    }
  }
  return {
    async active() {
      const { key } = await send({ op: "active" })
      return key ? follow(key, true) : undefined
    },
    metadata() {
      const data = sources(id)
      if (!data) return
      const sizes = dimensions(data)
      if (sizes.length) return { sizes, sound: data.formats.some(f => f.audio), duration: data.duration }
    },
    async status(selection) {
      return (await send({ op: "status", selection })).status
    },
    async start(source, selection) {
      const { video } = source
      if (source.isCurrent?.() === false) throw new MediaError("changed")
      if (source.isAd?.()) throw new MediaError("ad")
      if (video.mediaKeys) throw new MediaError("protected")
      const size = selection.resolution ?? { width: video.videoWidth, height: video.videoHeight }
      const buffer = readBuffer(video)
      const local = buffer && size.width <= video.videoWidth + 1 && size.height <= video.videoHeight + 1 &&
        coverage(buffer, video.duration, selection.audio).complete
      const snapshot = local ? readBuffer(video, true) : undefined
      const data = sources(id)
      const plan = !snapshot && data ? addresses.select(selectSource(data, selection, size)) : undefined
      let clip: Clip
      let seed: Fragment[] = []
      // Prefer a complete compatible cache before creating a source-backed task.
      if (snapshot && coverage(snapshot, video.duration, selection.audio).complete) {
        clip = identify(id, video, snapshot, selection.audio)
        seed = snapshot.tracks.filter(t => selection.audio || t.kind === "video")
          .map(t => ({ kind: t.kind, mime: t.mime, data: t.data!, ranges: [[0, t.end]] }))
      } else if (data && plan && validPlan(plan, selection)) {
        const { width, height } = plan.video
        const duration = Number.isFinite(video.duration) && Math.abs(video.duration - data.duration) < 1
          ? video.duration : data.duration
        clip = { id, width, height, duration, tracks: [{ kind: "video", mime: plan.video.mime }] }
        if (plan.audio && selection.audio) clip.tracks.push({ kind: "audio", mime: plan.audio.mime })
      } else throw new BufferError("sourceUnavailable")
      const reply = await send({
        op: "start", clip, selection, seed, plan, probe: new Blob(), title: source.title,
        account: place.account, publishedAt: place.publishedAt,
      }).catch(() => { throw new BufferError("backgroundStopped") })
      if (reply.error === "changed") throw new MediaError("changed")
      if (!reply.key || reply.error) throw new BufferError(reply.error === "checkpointFull" ? "checkpointFull"
        : reply.error === "backgroundUnsupported" ? "backgroundUnsupported" : reply.error === "sourceUnavailable"
          ? "sourceUnavailable" : "backgroundStopped")
      const key = reply.key
      return follow(key, !!reply.duplicate)
    },
  }
}
