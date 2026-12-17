import { BufferError, type Background, type Selection } from "../exporter"
import { MediaError } from "../media"
import { selectPin, splitPin, type PinterestPlan } from "../pinterest"
import { pinCatalog, type Placement } from "../sites"
import { send } from "./queue"
import { follow, submit } from "./submission"

function choose(id: string, selection: Selection): PinterestPlan | undefined {
  const pin = pinCatalog(document)
  if (!pin || pin.id !== splitPin(id)) return
  return selectPin(pin.renditions, selection.resolution ?? pin.renditions[0])
}

export function registerPinRefresh() {
  if (location.origin !== "https://www.pinterest.com" || chrome.extension.inIncognitoContext) return
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id === chrome.runtime.id && !sender.tab && message?.type === "still-reel:refresh-source" &&
        splitPin(message.id)) respond(choose(message.id, message.selection))
  })
}

/** Expose export choices and queue operations for the currently selected Pin. */
export function pinterestBackground({ id }: Placement): Background {
  return {
    metadata(source) {
      const pin = pinCatalog(document)
      if (!pin || pin.id !== splitPin(id) || source?.video.mediaKeys) return
      return { duration: pin.renditions[0].duration, sizes: pin.renditions, sound: true }
    },
    async active() {
      const { key } = await send({ op: "active" }, id)
      if (key) return follow(id, key, true)
    },
    async status(selection) {
      return (await send({ op: "status", selection }, id)).status
    },
    async start(source, selection) {
      if (source.isCurrent?.() === false) throw new MediaError("changed")
      if (source.video.mediaKeys) throw new MediaError("protected")
      const plan = choose(id, selection)
      if (!plan) throw new BufferError("sourceUnavailable")
      const { width, height, duration } = plan.video
      return submit({
        clip: { id, width, height, duration, tracks: [{ kind: "video", mime: "video/mp4" }] },
        selection: { ...selection, audioIfPresent: true }, plan, title: source.title,
      })
    },
  }
}
