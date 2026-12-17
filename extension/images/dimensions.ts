import type { Preferences } from "../preferences"

export type ImageChoice = Pick<Preferences, "imageQuality" | "imageFormat">

/** Fit the image within the selected long edge while preserving its aspect ratio. */
export function imageSize(width: number, height: number, quality: ImageChoice["imageQuality"]) {
  const edge = Math.max(width, height)
  const factor = quality === "source" ? 1 : Math.min(1, Number(quality) / edge)
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
  }
}
