import type { Dimensions, Format, Preset, Source } from "../media"

export type NamedSource = Source & { title: string }

export type Metadata = { sizes: Dimensions[]; sound: boolean; duration: number }
export type Submission = {
  existing: boolean
  read: () => Promise<import("../resume").TaskInfo | undefined>
  manage: () => Promise<void>
}
export type Background = {
  cover?: (index: number) => { title: string; media: string; start: (choice: import("../post").PostOptions) => Promise<Submission> } | undefined
  metadata: (source?: NamedSource) => Metadata | undefined
  active: () => Promise<Submission | undefined>
  status: (selection: Selection, source?: NamedSource) => Promise<{ end: number; bytes: number; complete: boolean; estimate?: number } | undefined>
  start: (source: NamedSource, selection: Selection) => Promise<Submission | undefined>
}

export type ExportStage = "preparing" | "saving" | "converting" | "loading" | "receiving" | "stalled" | "packaging"
export type Progress = (stage: ExportStage, seconds: number) => void

export type Selection = {
  format: Format
  resolution?: Dimensions
  audio: boolean
  preset?: Preset
  allowLoading?: boolean
  /** When only the cover is available the presence of audio is unknown. */
  audioIfPresent?: boolean
}
