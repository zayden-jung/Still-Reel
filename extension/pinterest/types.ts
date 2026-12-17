export type Size = { width: number; height: number }
export type Rendition = Size & { url: string; duration: number; kind: "mp4" | "hls" }
export type PinterestPlan = { mode: "pinterest"; video: Rendition; alternatives?: Rendition[] }
export type Pin = { id: string; title: string; renditions: Rendition[] }
