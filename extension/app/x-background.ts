import { coverage, readBuffer } from "../buffer"
import { BufferError, type Background, type NamedSource, type Selection } from "../exporter"
import { MediaError } from "../media"
import { findPosts, observeXResources, rememberPlayback, type Placement } from "../sites"
import { fileSize, selectX, splitX, xIdentity, type XPlan } from "../xmedia"
import { send } from "./queue"
import { follow, submit } from "./submission"

function identity(place: Placement, source?: NamedSource) {
  const media = source?.xMedia?.()
  const id = media && xIdentity(place.id, media.id)
  if (id && media) return { id, media }
}

// A refreshed post response can replace an expired playlist in the original
// tab. Never open a new tab, reload the document or manipulate its player.
export function registerXRefresh() {
  if (!/^(www\.)?(x|twitter)\.com$/.test(location.hostname) || chrome.extension.inIncognitoContext) return
  observeXResources()
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return
    if (message?.type === "still-reel:x-player-address") return rememberPlayback(message.url)
    if (message?.type !== "still-reel:refresh-source") return
    const key = splitX(message.id)
    if (!key) return
    for (const place of findPosts(document)) {
      if (place.id !== key.post) continue
      for (const index of place.videos.keys()) {
        const current = identity(place, place.sourceFor(index))
        if (current && current.id === message.id) {
          respond(selectX(current.media, message.size))
          return
        }
      }
    }
  })
}

/** Expose queue operations for an X placement, including media with a poster and no mounted player. */
export function xBackground(place: Placement): Background {
  return {
    cover(index) {
      const cover = place.coverFor?.(index)
      const id = cover && xIdentity(place.id, cover.media)
      if (!id || !cover) return
      return {
        title: cover.title,
        media: cover.media,
        async start(choice) {
          const latest = place.coverFor?.(index)
          if (latest?.media !== cover.media) throw new MediaError("changed")
          const reply = await send({
            op: "cover", available: latest.available(), title: cover.title, account: place.account, publishedAt: place.publishedAt,
            quality: choice.videoQuality, format: choice.videoFormat === "webm" ? "webm" : "mp4",
            preset: choice.preset, audio: choice.audio !== false, probe: new Blob(),
          }, id)
          const { error, key } = reply
          if (error === "protected" || error === "changed") throw new MediaError(error)
          if (error === "xLookupEmpty" || error === "accessDenied" || error === "transferInterrupted" ||
              error === "xResolutionMissing" || error === "backgroundUnsupported" || error === "sourceRejected" ||
              error === "notMedia" || error === "missingSegment" || error === "wrongRange" ||
              error === "sourceUnavailable" || error === "checkpointFull") throw new BufferError(error)
          if (error || !key) throw new BufferError("backgroundStopped")
          return follow(id, key, !!reply.duplicate)
        },
      }
    },
    metadata(source) {
      const media = source?.xMedia?.()
      if (!source || !media) return
      const { video } = source
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : media.duration
      if (!duration || video.readyState >= 1 && video.videoWidth) return
      const sizes = media.files.flatMap(url => fileSize(url, media.id) ?? []).sort((a, b) => b.width - a.width)
      if (sizes.length) return { duration, sizes, sound: true }
    },
    async active() {
      if (place.videos.length !== 1 || place.photos?.length) return
      const current = identity(place, place.sourceFor(0))
      if (!current) return
      const { key } = await send({ op: "active" }, current.id)
      if (key) return follow(current.id, key, true)
    },
    async status(selection, source) {
      const current = identity(place, source)
      if (current) return (await send({ op: "status", selection }, current.id)).status
    },
    async start(source, selection: Selection) {
      const { video } = source
      if (source.isCurrent?.() === false) throw new MediaError("changed")
      if (video.mediaKeys) throw new MediaError("protected")
      const buffer = readBuffer(video)
      if (buffer && coverage(buffer, video.duration, selection.audio).complete) return
      const current = identity(place, source)
      if (!current) throw new BufferError("xSourceMissing")
      const size = selection.resolution ?? { width: video.videoWidth, height: video.videoHeight }
      const plan: XPlan | undefined = current.media.files.length || current.media.playlists.length
        ? selectX(current.media, size)
        : { mode: "x", lookup: true, id: current.media.id, files: [], playlists: [] }
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : current.media.duration
      if (!duration) throw new MediaError("notReady")
      if (!plan) throw new BufferError("xResolutionMissing")
      const { id } = current
      return submit({ selection: video.readyState < 1 ? { ...selection, audioIfPresent: true } : selection, plan, title: source.title,
        account: place.account, publishedAt: place.publishedAt,
        clip: { id, duration, ...size, tracks: [{ kind: "video", mime: "video/mp4" }] },
      })
    },
  }
}
