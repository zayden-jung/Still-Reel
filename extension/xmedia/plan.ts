import { mediaId } from "./identity.ts"
import { fileSize, playlist } from "./media-url.ts"
import type { Size, XMedia, XPlan } from "./types.ts"

/** Validate either an exact-media address list or an explicit pending lookup plan. */
export function validX(plan: XPlan) {
  return plan?.mode === "x" && mediaId(plan.id) && Array.isArray(plan.files) && Array.isArray(plan.playlists) &&
    (plan.lookup === true ? !plan.files.length && !plan.playlists.length :
      plan.lookup === undefined && plan.files.length + plan.playlists.length > 0) &&
    plan.files.length + plan.playlists.length <= 40 &&
    plan.files.every(url => !!fileSize(url, plan.id)) && plan.playlists.every(url => playlist(url, plan.id))
}

// Prefer exact dimensions, then the nearest larger rendition. A playback
// resolution need not be one of the progressive MP4 sizes.
export function fits(actual: Size, wanted: Size) {
  return actual.width + 1 >= wanted.width && actual.height + 1 >= wanted.height &&
    Math.abs(actual.width * wanted.height / (actual.height * wanted.width) - 1) < 0.015
}

/** Order compatible progressive files and retain matching playlists for the background reader. */
export function selectX(media: XMedia, wanted: Size): XPlan | undefined {
  const files = [...new Set(media.files)].filter(url => {
    const size = fileSize(url, media.id)
    return size && fits(size, wanted)
  }).sort((a, b) => fileSize(a, media.id)!.width - fileSize(b, media.id)!.width)
  const playlists = [...new Set(media.playlists)].filter(url => playlist(url, media.id))
  const plan: XPlan = { mode: "x", id: media.id, files: files.slice(0, 24), playlists: playlists.slice(0, 16) }
  if (validX(plan)) return plan
}
