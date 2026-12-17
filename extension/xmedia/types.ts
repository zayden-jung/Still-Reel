export type Size = { width: number; height: number }
export type XMedia = { id: string; files: string[]; playlists: string[]; duration?: number }
export type XPlan = XMedia & { mode: "x"; lookup?: true }
