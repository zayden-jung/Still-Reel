import { validPinVideo } from "./media-url.ts"
import type { PinterestPlan, Rendition, Size } from "./types.ts"

function fits(video: Size, size: Size) {
  return video.width + 1 >= size.width && video.height + 1 >= size.height &&
    Math.abs(video.width * size.height / (video.height * size.width) - 1) < 0.015
}

/** Choose a matching rendition and retain bounded alternatives with compatible durations. */
export function selectPin(variants: Rendition[], size: Size): PinterestPlan | undefined {
  const matching = variants.filter(video => fits(video, size))
    .sort((a, b) => a.width * a.height - b.width * b.height || Number(a.kind === "hls") - Number(b.kind === "hls"))
  const video = matching[0]
  if (!video) return
  const seen = new Set([video.url])
  const alternatives = matching.slice(1).filter(candidate => {
    if (seen.has(candidate.url) || Math.abs(candidate.duration - video.duration) > 0.25) return false
    seen.add(candidate.url)
    return true
  }).slice(0, 3)
  return { mode: "pinterest", video, alternatives }
}

/** Validate the selected Pin rendition and check that its alternatives match the requested media. */
export function validPinPlan(plan: PinterestPlan, wanted?: Size) {
  return validPinVideo(plan.video) && (plan.alternatives === undefined ||
    (Array.isArray(plan.alternatives) && plan.alternatives.length <= 3 && plan.alternatives.every(video =>
      validPinVideo(video) && fits(video, wanted ?? plan.video) && Math.abs(video.duration - plan.video.duration) <= 0.25)))
}
