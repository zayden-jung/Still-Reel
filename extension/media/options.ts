export type Dimensions = { width: number; height: number }
export type Format = "mp4" | "webm"
export type Preset = "small" | "standard" | "high"

export interface ExportOptions {
  format: Format
  resolution: Dimensions
  audio: boolean
  preset: Preset
}

export const audioRate = 128_000

export function shortEdge(size: Dimensions) {
  return Math.min(size.width, size.height)
}

export function resolutions({ width, height }: Dimensions, available: number[] = []): Dimensions[] {
  const source = Math.min(width, height)
  if (!source) return []
  const sizes = new Map<number, Dimensions>()
  // A rounded 854×480 rendition must not turn a 1080p export into 1922×1080.
  const ratio = Math.max(width, height) / source
  const aspect = Math.abs(ratio - 16 / 9) < 0.004 ? 16 / 9 : ratio
  function scaled(edge: number) {
    const long = Math.round(aspect * edge / 2) * 2
    return width > height ? { width: long, height: edge } : { width: edge, height: long }
  }
  sizes.set(source, { width: width + width % 2, height: height + height % 2 })
  const edges = [240, 360, 480, 720, 1080, 1440, 2160].filter(edge => edge < source)
  for (const edge of [...edges, ...available]) {
    if (!sizes.has(edge)) sizes.set(edge, scaled(edge))
  }
  return [...sizes.values()].sort((a, b) => shortEdge(b) - shortEdge(a))
}

export function videoRate({ resolution, preset }: Pick<ExportOptions, "resolution" | "preset">) {
  const pixels = resolution.width * resolution.height
  const factor = { small: 1.4, standard: 3, high: 5 }[preset]
  return Math.max(150_000, Math.round(pixels * factor / 1000) * 1000)
}

export function estimateBytes(options: ExportOptions, duration: number) {
  return Math.round((videoRate(options) + (options.audio ? audioRate : 0)) * duration / 8)
}
