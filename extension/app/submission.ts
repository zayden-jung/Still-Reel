import { BufferError, type Submission } from "../exporter"
import { MediaError } from "../media"
import { send, type Start } from "./queue"

/** Create an item-scoped handle for reading a job and opening its manager. */
export function follow(item: string, key: string, existing: boolean): Submission {
  return {
    existing,
    async read() {
      const result = await send({ op: "current", key }, item)
      if (result.error) throw new BufferError("backgroundStopped")
      return result.current
    },
    async manage() {
      if ((await send({ op: "manager", key }, item)).error) throw new BufferError("backgroundStopped")
    },
  }
}

/** Submit an address-backed task and translate queue errors for the export panel. */
export async function submit(request: Omit<Start, "op" | "seed" | "probe">) {
  const id = request.clip.id
  const reply = await send({ ...request, op: "start", seed: [], probe: new Blob() }, id)
    .catch(() => { throw new BufferError("backgroundStopped") })
  if (reply.error === "changed") throw new MediaError("changed")
  if (reply.error === "sourceUnavailable" && request.plan?.mode === "x") throw new BufferError("xSourceMissing")
  if (reply.error === "backgroundUnsupported" || reply.error === "sourceUnavailable" ||
      reply.error === "checkpointFull") throw new BufferError(reply.error)
  if (!reply.key || reply.error) throw new BufferError("backgroundStopped")
  return follow(id, reply.key, !!reply.duplicate)
}
