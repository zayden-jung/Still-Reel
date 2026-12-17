import { expired, mediaURL, sabrKey, type Plan } from "./sources"

type ResponseInfo = {
  initiator?: string
  tabId: number
  frameId: number
  documentId?: string
  statusCode: number
  method: string
  url: string
}

// Confirm the originating document before forwarding a playback address.
// Extension requests, embeds, redirects and refused responses are ineligible.
export function playerResponse(event: ResponseInfo) {
  if (event.frameId !== 0 || event.tabId < 0 || !event.documentId ||
      (event.initiator !== "https://www.youtube.com" && event.initiator !== "https://youtube.com") ||
      event.method !== "POST" || ![200, 206].includes(event.statusCode)) return
  const url = mediaURL(event.url)
  if (url && sabrKey(url)) return { tab: event.tabId, documentId: event.documentId, address: url.href }
}

// Lives in the isolated world of one watch document. Never send observed
// addresses back through the page's DOM bridge or write them to disk.
export function playerAddresses() {
  const recent = new Map<string, URL>()
  return {
    clear() { recent.clear() },
    remember(value: unknown) {
      const url = mediaURL(value)
      const id = url && sabrKey(url)
      if (!id || !url) return
      recent.delete(id)
      recent.set(id, url)
      if (recent.size > 4) recent.delete(recent.keys().next().value!)
    },
    select(plan?: Plan) {
      if (plan?.mode !== "sabr" || !plan.session) return plan
      const given = mediaURL(plan.session.url)
      const id = given?.searchParams.get("id")
      const match = id && recent.get(id)
      if (match && !expired(match)) {
        return { ...plan, session: { ...plan.session, url: match.href, source: "player" as const } }
      }
      // MAIN-world messages cannot attest to the result of a request.
      if (plan.session.source === "timing" || plan.session.source === "metadata" || !plan.session.source) return plan
      return { ...plan, session: { ...plan.session, source: "metadata" as const } }
    },
  }
}

// The sequence counter and buffered duration can change on every request.
// They do not make an already refused destination a fresh one.
function destination(value?: string) {
  const url = mediaURL(value)
  if (!url || expired(url)) return
  url.searchParams.delete("rn")
  url.searchParams.delete("rbuf")
  return url.href
}

export function replaced(previous: Plan, next: Plan) {
  if (previous.mode !== next.mode) return false
  const locations = (plan: Plan) => plan.mode === "sabr" ? [plan.session?.url] :
    plan.audio ? [plan.video.url, plan.audio.url] : [plan.video.url]
  const old = locations(previous).map(destination)
  const current = locations(next).map(destination)
  return current.every(Boolean) && current.some((url, index) => url !== old[index])
}
