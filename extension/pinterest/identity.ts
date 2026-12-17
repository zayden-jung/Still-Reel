export function pinId(raw: string) {
  const url = new URL(raw)
  if (url.origin === "https://www.pinterest.com") {
    return /^\/pin\/(?:[\w-]+--)?(\d{1,25})\/?$/.exec(url.pathname)?.[1]
  }
}

export function splitPin(id: unknown) {
  if (typeof id === "string") return /^pinterest:(\d{1,25})$/.exec(id)?.[1]
}
