export class SaveError extends Error {
  constructor(readonly key: "empty" | "large" | "permission") {
    super(key)
  }
}

type RouteFile = (url: string, name: string) => Promise<string>
// A callback registers the name for a link click. A submitter starts the
// browser download itself, so one batch never triggers multiple page clicks.
export type DownloadRoute = (RouteFile | { submit: RouteFile }) & {
  direct?: (name: string, bytes: number) => Promise<void>
}

/** Save a completed blob and keep its object URL available while Chrome starts the download. */
export async function download(blob: Blob, name: string, route?: DownloadRoute) {
  if (!blob.size) throw new SaveError("empty")
  const url = URL.createObjectURL(blob)
  try {
    let path = name
    if (typeof route === "object") {
      path = await route.submit(url, name)
    } else {
      if (route) path = await route(url, name)
      const link = document.createElement("a")
      link.download = name
      link.href = url
      link.click()
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return { name: path, bytes: blob.size, direct: false }
  } catch {
    URL.revokeObjectURL(url)
    throw new SaveError("permission")
  }
}
