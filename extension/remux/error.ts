export class RemuxError extends Error {
  constructor(readonly key: "videoGap" | "audioGap" | "fastFormat" | "missingTrack" | "remuxFailed" |
    "resumeMismatch" | "encode" | "changed" | "lowSource") {
    super(key)
  }
}
