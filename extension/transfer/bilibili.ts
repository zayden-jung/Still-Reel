import { validPlan, type BiliPlan } from "../bilibili"
import { checkedResponse, downloadRanges, TransferError, waitForNext,
  type Commit, type Offsets, type Request } from "./ranges"

function expired(url: string) {
  const deadline = new URL(url).searchParams.get("deadline")
  return !!deadline && /^\d{10}$/.test(deadline) && Number(deadline) * 1000 <= Date.now()
}

async function open(url: string, init: RequestInit, signal: AbortSignal, send: Request) {
  if (expired(url)) throw new TransferError("linkExpired")
  const response = await send(url, {
    ...init, credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
  })
  return checkedResponse(response, () => expired(url))
}

// Reuse the range reader's Content-Range, ETag and length checks for both
// tracks. Switching hosts resumes from the last acknowledged byte, including
// checkpoints written in the middle of the response that just failed.
export async function downloadBilibili(plan: BiliPlan, saved: Offsets, write: Commit,
  signal: AbortSignal, send: Request = fetch, pace = 250) {
  if (!validPlan(plan, plan.id, !!plan.audio)) throw new TransferError("sourceUnavailable")
  const state = { ...saved }
  let first = true
  for (const kind of ["video", "audio"] as const) {
    const track = plan[kind]
    if (!track || state[kind]?.done) continue
    for (const [index, url] of track.urls.entries()) {
      signal.throwIfAborted()
      if (!first) await waitForNext(signal, pace)
      first = false
      let committing = false
      try {
        const file = { url, mime: track.mime, bytes: track.bytes }
        await downloadRanges({ [kind]: file }, state, async piece => {
          committing = true
          await write(piece)
          state[kind] = piece.state
          committing = false
        }, signal, send, pace, open)
        break
      } catch (error) {
        signal.throwIfAborted()
        if (committing || index + 1 >= track.urls.length) throw error
        // Respect rate limits and server retry hints. Never switch past a
        // conflicting validator or write through a local storage error.
        if (error instanceof TransferError && (error.status === 429 || error.retryAfter ||
            !["sourceUnavailable", "accessDenied", "linkExpired", "transferInterrupted"].includes(error.key))) throw error
      }
    }
  }
}
