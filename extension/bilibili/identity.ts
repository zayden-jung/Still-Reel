export type Page = { video: string; part: number }
export type Item = Page & { cid: string }

export function numberId(value: unknown): string | undefined {
  const text = typeof value === "string" ? value : Number.isSafeInteger(value) ? String(value) : ""
  if (/^[1-9]\d{0,19}$/.test(text)) return text
}

// Only regular video pages. P identifies the page in the browser and CID
// identifies the exact media in the player response and on the CDN.
export function videoPage(raw: string): Page | undefined {
  try {
    const url = new URL(raw)
    const match = /^\/video\/(BV[a-zA-Z0-9]{10}|av[1-9]\d{0,19})\/?$/.exec(url.pathname)
    const part = url.searchParams.get("p") ?? "1"
    if (url.origin === "https://www.bilibili.com" && !url.username && !url.password && match &&
        /^[1-9]\d{0,4}$/.test(part) && url.searchParams.getAll("p").length <= 1) {
      return { video: match[1], part: Number(part) }
    }
  } catch { /* Unsupported address. */ }
}

export function itemId(item: Item) {
  return "bili:" + item.video + ":" + item.part + ":" + item.cid
}

export function splitItem(value: unknown): Item | undefined {
  if (typeof value !== "string") return
  const match = /^bili:(BV[a-zA-Z0-9]{10}|av[1-9]\d{0,19}):([1-9]\d{0,4}):([1-9]\d{0,19})$/.exec(value)
  if (match) return { video: match[1], part: Number(match[2]), cid: match[3] }
}

export function samePage(first?: Page, second?: Page) {
  return !!first && first.video === second?.video && first.part === second.part
}

export function permalink({ video, part }: Page) {
  return "https://www.bilibili.com/video/" + video + "/" + (part === 1 ? "" : "?p=" + part)
}

// Keep the file identity, never the signed query. Edge nodes may put
// /v1/resource in front of the same object on a regular CDN.
export function mediaPath(raw: unknown, cid: string) {
  if (!numberId(cid) || typeof raw !== "string" || raw.length > 8192 || !raw.startsWith("https://") ||
      /[#\s\\]/.test(raw) || /\/(?:\.|%2e){1,2}\//i.test(raw)) return
  try {
    const { hostname, username, password, port, pathname } = new URL(raw)
    if (username || password || !(/^(?:[a-z0-9-]+\.)+bilivideo\.(?:com|cn)$/.test(hostname) ||
        hostname === "upos-hz-mirrorakam.akamaized.net")) return
    if (port && !(hostname.endsWith(".mcdn.bilivideo.cn") && ["4483", "8082"].includes(port))) return
    const path = pathname.replace(/^\/v1\/resource\//, "/")
    const match = /^\/upgcxcode\/\d{1,2}\/\d{1,2}\/(\d+)\/(\d+)[_-][\w-]+\.(?:m4s|mp4)$/.exec(path)
    if (match?.[1] === cid && match[2] === cid) return path
  } catch { /* Reject malformed links from the page. */ }
}
