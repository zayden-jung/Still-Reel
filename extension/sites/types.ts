import type { Source } from "../media"

export interface Photo {
  image: HTMLImageElement
  url: string
  title: string
  isCurrent: () => boolean
  read: (signal: AbortSignal) => Promise<Blob>
}

export interface Placement {
  /** Stable owner of the action when the insertion anchor gets replaced. */
  owner?: HTMLElement
  anchor: HTMLElement
  before?: boolean
  /** An empty slot represents a known player that has not mounted its video yet. */
  videos: (HTMLVideoElement | undefined)[]
  photos?: Photo[]
  site: "YouTube" | "X" | "Bilibili" | "Pinterest"
  id: string
  /** Publisher of this post or video, independent of the signed-in viewer. */
  account?: string
  publishedAt?: string
  /** A poster can identify the clip before the player is mounted. */
  coverFor?: (index: number) => {
    media: string
    title: string
    available: () => import("../xmedia").XMedia | undefined
  } | undefined
  sourceFor: (index: number) => (Source & { title: string }) | undefined
}
