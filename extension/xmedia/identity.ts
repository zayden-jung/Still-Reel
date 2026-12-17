export function mediaId(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,22}$/.test(value)
}

export function posterId(url: unknown) {
  if (typeof url === "string") return /^https:\/\/pbs\.twimg\.com\/(?:ext_tw_video|amplify_video)_thumb\/(\d{1,22})\//.exec(url)?.[1]
}

export function xIdentity(post: string, media: string) {
  if (mediaId(post) && mediaId(media)) return "x:" + post + ":" + media
}

export function splitX(key: string) {
  const parts = /^x:(\d{1,22}):(\d{1,22})$/.exec(key)
  if (parts) return { post: parts[1], media: parts[2] }
}
