export const REQUEST = "still-reel:buffer"
export const RESPONSE = "still-reel:buffer-result"
// The passive tab cache and a single bridge message are bounded. A completed
// movie may be much larger than either of these windows.
export const byteLimit = 128_000_000
export const COLLECT = "still-reel:collect"
export const COLLECTED = "still-reel:collected"

export interface BufferedTrack {
  kind: "audio" | "video"
  mime: string
  bytes: number
  end: number
  pending?: boolean
  data?: Blob
}

export interface BufferSnapshot {
  tracks: BufferedTrack[]
  limited?: boolean
}

export type Receipt = Partial<Record<BufferedTrack["kind"], number>>
export type BatchTrack = BufferedTrack & {
  through: number
  data: Blob
  ranges: [number, number][]
}
export type Batch = { tracks: BatchTrack[]; limited: boolean }
