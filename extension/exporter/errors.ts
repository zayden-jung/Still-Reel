import { SaveError } from "../files"
import type { Failure } from "../i18n"
import { MediaError } from "../media"
import { RemuxError } from "../remux"
import { BufferError } from "./prepare"

export function failureKey(error: unknown): Failure {
  if (error instanceof MediaError || error instanceof SaveError ||
    error instanceof BufferError || error instanceof RemuxError) return error.key
  if (error instanceof DOMException && error.name === "NotAllowedError") return "permission"
  return "generic"
}
