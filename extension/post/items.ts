import { fastStatus, type Media, type NamedSource } from "../exporter"
import type { Preset } from "../media"
import { preferredSize, type Preferences } from "../preferences"
import type { Photo, Placement } from "../sites"

export type PostOptions = Preferences & { audio?: boolean; preset?: Preset }
/** A stable position in the post's video or image list while the export panel is open. */
export type PostItem =
  | { kind: "video"; index: number; source?: NamedSource; cover?: string }
  | { kind: "image"; index: number; photo: Photo }

// Pin the source identities when the dialog opens. Removing one player must
// never cause the next video to be exported twice under different numbers.
export function postItems(place: Placement): PostItem[] {
  const videos = place.videos.map((video, index): PostItem => {
    const cover = place.coverFor?.(index)?.media
    if (!video) return { kind: "video", index, cover, get source() {
      if (cover && cover !== place.coverFor?.(index)?.media) return
      return place.sourceFor(index)
    } }
    const source = place.sourceFor(index)
    return { kind: "video", index, cover, source: source?.video === video ? source : undefined }
  })
  const photos = (place.photos ?? []).map((photo, index): PostItem => ({ kind: "image", index, photo }))
  return [...videos, ...photos]
}

// Resolve each video's own orientation, maximum size and available tracks.
export function videoOptions(info: Media, choice: PostOptions) {
  const audio = info.sound && choice.audio !== false
  const format = choice.videoFormat !== "auto" ? choice.videoFormat
    : info.buffer && fastStatus(info.buffer, info.duration, audio).webm ? "webm" : "mp4"
  return { resolution: preferredSize(info.sizes, choice.videoQuality), format, audio, preset: choice.preset }
}
