import { imageSize, type ImageChoice } from "./dimensions"

// Process only local raster bytes. Reuse the original file whenever possible.
export async function convertImage(file: Blob, choice: ImageChoice, signal: AbortSignal) {
  signal.throwIfAborted()
  const original = file.type.split(";")[0]
  if (original !== "image/jpeg" && original !== "image/png" &&
    original !== "image/webp" && original !== "image/avif") throw new TypeError()
  const image = await createImageBitmap(file)
  try {
    signal.throwIfAborted()
    const { width, height } = imageSize(image.width, image.height, choice.imageQuality)
    const mime = choice.imageFormat === "source" ? original : `image/${choice.imageFormat}` as const
    let blob = file
    if (mime !== original || width !== image.width || height !== image.height) {
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext("2d")
      if (!context) throw new Error()
      if (mime === "image/jpeg") {
        context.fillStyle = "white"
        context.fillRect(0, 0, width, height)
      }
      context.imageSmoothingQuality = "high"
      context.drawImage(image, 0, 0, width, height)
      blob = await canvas.convertToBlob({ type: mime, quality: 0.92 })
      if (blob.type !== mime) throw new TypeError()
    }
    signal.throwIfAborted()
    const extension = {
      "image/jpeg": "jpg", "image/webp": "webp", "image/avif": "avif", "image/png": "png",
    } as const
    return { blob, width, height, extension: extension[mime] }
  } finally {
    image.close()
  }
}
