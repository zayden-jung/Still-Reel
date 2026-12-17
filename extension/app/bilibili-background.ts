import { estimate, select, splitItem } from "../bilibili"
import { BufferError, type Background, type Selection } from "../exporter"
import { MediaError } from "../media"
import type { Clip } from "../resume"
import { biliCatalog, type Placement } from "../sites"
import { send } from "./queue"
import { follow, submit } from "./submission"

function choose(id: string, selection: Selection) {
  const data = biliCatalog(document, id)
  if (data) return select(data, selection.resolution ?? data.video[0], selection.audio)
}

export function registerBiliRefresh() {
  if (location.hostname !== "www.bilibili.com" || chrome.extension.inIncognitoContext) return
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "still-reel:refresh-source" ||
        !splitItem(message.id)) return
    respond(choose(message.id, message.selection))
  })
}

/** Build a background adapter whose catalog and task identity stay bound to one Bilibili part. */
export function biliBackground(place: Placement): Background {
  const { id, account, publishedAt } = place
  return {
    metadata() {
      const data = biliCatalog(document, id)
      if (data) return {
        duration: data.duration, sizes: data.video.map(({ width, height }) => ({ width, height })),
        sound: !!data.audio || data.video[0].combined,
      }
    },
    async active() {
      const { key } = await send({ op: "active" }, id)
      if (key) return follow(id, key, true)
    },
    async status(selection) {
      const { status } = await send({ op: "status", selection }, id)
      if (status) return status
      const plan = choose(id, selection)
      if (plan) return { end: 0, bytes: 0, complete: false, estimate: estimate(plan) }
    },
    async start(source, selection) {
      if (source.isCurrent?.() === false) throw new MediaError("changed")
      if (source.video.mediaKeys) throw new MediaError("protected")
      const plan = choose(id, selection)
      if (!plan) throw new BufferError("sourceUnavailable")
      const { width, height, mime } = plan.video
      const clip: Clip = { id, duration: plan.duration, width, height, tracks: [{ kind: "video", mime }] }
      if (plan.audio) clip.tracks.push({ kind: "audio", mime: plan.audio.mime })
      return submit({ clip, account, publishedAt, selection, plan, title: source.title })
    },
  }
}
