import { validFolder } from "./folder.ts"

export const videoQualities = ["source", "2160", "1440", "1080", "720", "480", "360", "240"] as const
export const imageQualities = ["source", "2048", "1280", "720"] as const
export const videoFormats = ["auto", "mp4", "webm"] as const
export const imageFormats = ["source", "jpeg", "png", "webp"] as const
export const languages = ["system", "zh", "zh-TW", "en", "ja", "ko", "es", "fr", "de", "pt-BR"] as const
export const dateSources = ["saved", "published"] as const
export type Kind = "video" | "image"

export interface Preferences {
  language: typeof languages[number]
  folder: string
  dateSource: typeof dateSources[number]
  autoIndex: boolean
  videoQuality: typeof videoQualities[number]
  videoFormat: typeof videoFormats[number]
  imageQuality: typeof imageQualities[number]
  imageFormat: typeof imageFormats[number]
}

export const defaults: Preferences = {
  language: "en", folder: "Still Reel/{site}", dateSource: "saved", autoIndex: true,
  videoQuality: "source", videoFormat: "auto",
  imageQuality: "source", imageFormat: "source",
}

export interface PreferenceStore {
  read: () => Preferences
  subscribe: (notify: () => void) => () => void
  save: (changes: Partial<Preferences>) => Promise<void>
}

// Keep the editor's own changes separate from other windows' saved values.
export function edits(saved: Preferences, draft: Partial<Preferences>): Partial<Preferences> {
  return Object.fromEntries((Object.keys(defaults) as (keyof Preferences)[])
    .filter(key => draft[key] !== undefined && saved[key] !== draft[key])
    .map(key => [key, draft[key]]))
}

/** Normalize saved or incoming settings and supply defaults for missing fields. */
export function preferences(values: Record<string, unknown>): Preferences {
  function pick<T extends string>(options: readonly T[], value: unknown) {
    return options.find(item => item === value) ?? options[0]
  }
  return {
    // Use English for a fresh install. An explicit "system" preference still follows Chrome.
    language: languages.find(language => language === values.language) ?? defaults.language,
    folder: validFolder(values.folder) ? values.folder : defaults.folder,
    dateSource: pick(dateSources, values.dateSource),
    autoIndex: values.autoIndex !== false,
    videoQuality: pick(videoQualities, values.videoQuality),
    videoFormat: pick(videoFormats, values.videoFormat),
    imageQuality: pick(imageQualities, values.imageQuality),
    imageFormat: pick(imageFormats, values.imageFormat),
  }
}

/** Select the first offered size that fits the short-edge preference. */
export function preferredSize<T extends { width: number; height: number }>(
  sizes: T[], quality: Preferences["videoQuality"],
) {
  if (quality === "source") return sizes[0]
  return sizes.find(size => Math.min(size.width, size.height) <= Number(quality)) ?? sizes.at(-1)!
}
