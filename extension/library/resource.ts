import type { Kind } from "../preferences"

export type Origin = {
  site: string | null
  type: Kind
  account: string | null
  sourceUrl: string | null
  publishedDate: string | null
}

export type Resource = Origin & {
  name: string
  /** Relative to Downloads. Null for a file picker or a directory outside the template. */
  path: string | null
  bytes: number
  savedAt: string | null
}

export type Transfer = {
  id: number
  queued?: boolean
  // Only local object URLs are retained. A signed URL belongs to the
  // current browser session or Chrome's own download history.
  url?: string
  folder: string
  origin: Origin
  name?: string
  created?: number
  ticket?: { key: string; revision: string }
}

export function sourceUrl(site: string, id: unknown, account?: string) {
  if (typeof id !== "string") return null
  if (site === "youtube" && /^[\w-]{1,64}$/.test(id)) return "https://www.youtube.com/watch?v=" + id
  if (site === "pinterest" && /^\d{1,25}$/.test(id)) return "https://www.pinterest.com/pin/" + id + "/"
  if ((site === "x" || site === "twitter") && /^\d{1,25}$/.test(id)) {
    const author = account && /^\w{1,15}$/.test(account) ? account : "i/web"
    return "https://x.com/" + author + "/status/" + id
  }
  return null
}

type CompletedFile = { filename: string; fileSize: number; bytesReceived: number; endTime?: string }

/** Use Chrome's final filename so the index reflects renames and conflicts. */
export function completedResource({ origin, folder }: Transfer, file: CompletedFile): Resource {
  const actual = file.filename.replaceAll("\\", "/")
  const name = actual.slice(actual.lastIndexOf("/") + 1)
  const expected = folder ? folder + "/" + name : name
  return {
    ...origin, name,
    path: actual.normalize("NFC").endsWith("/" + expected.normalize("NFC")) ? expected : null,
    bytes: file.fileSize > 0 ? file.fileSize : file.bytesReceived,
    savedAt: file.endTime ?? new Date().toISOString(),
  }
}
