// Timestamps arrive in decode order, so B-frames can temporarily leave gaps.
// Merge actual presentation intervals instead of trusting a container duration.
export class Timeline {
  private readonly tolerance: number

  constructor(tolerance = 0.045) {
    this.tolerance = tolerance
  }

  private spans: { start: number; end: number }[] = []

  add(time: number, duration: number) {
    if (!Number.isFinite(time + duration) || duration < 0) throw new RangeError()
    const span = { start: time, end: time + duration }
    const tolerance = this.tolerance
    let index = this.spans.length
    while (index && this.spans[index - 1].end + tolerance >= span.start) {
      const previous = this.spans[--index]
      if (previous.start > span.end + tolerance) continue
      span.start = Math.min(span.start, previous.start)
      span.end = Math.max(span.end, previous.end)
      this.spans.splice(index, 1)
    }
    this.spans.splice(index, 0, span)
    if (this.spans.length > 256) throw new RangeError()
  }

  complete(duration: number) {
    if (this.spans.length !== 1) return false
    const [{ start, end }] = this.spans
    return Math.abs(start) < 0.12 && Math.abs(end - duration) < 0.15 && end > start
  }
}

// RFC 6716 §§3.1–3.2. WebM can infer duration from the next timestamp,
// including any missing clusters. Only credit samples actually in this packet.
export function opusDuration(bytes: Uint8Array) {
  if (!bytes.length) throw new RangeError()
  const config = bytes[0] >> 3
  const code = bytes[0] & 3
  const frames = code === 0 ? 1 : code === 3 ? bytes[1] & 63 : 2
  const ms = config < 12 ? [10, 20, 40, 60][config % 4]
    : config < 16 ? [10, 20][config % 2] : [2.5, 5, 10, 20][config % 4]
  if (!frames || frames * ms > 120) throw new RangeError()
  return frames * ms / 1000
}
