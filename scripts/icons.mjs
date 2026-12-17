// Run with node scripts/icons.mjs after changing the SVG. Chrome's manifest requires raster icons.
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { chromium } from "playwright"

const source = "data:image/svg+xml;base64," + (await readFile("extension/ui/logo.svg")).toString("base64")
const directory = "extension/ui/icons"
await mkdir(directory, { recursive: true })
const frames = []
const browser = await chromium.launch({ channel: "chrome" })
try {
  const page = await browser.newPage()
  for (const size of [16, 20, 24, 32, 40, 48, 64, 96, 128, 192, 256, 512, 1024]) {
    const icon = await page.evaluate(async ({ size, source }) => {
      const mark = new Image()
      mark.src = source
      await mark.decode()
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = size
      const context = canvas.getContext("2d")
      context.imageSmoothingQuality = "high"
      context.drawImage(mark, 0, 0, size, size)
      const pixels = context.getImageData(0, 0, size, size).data
      let holes = 0
      for (let i = 0; i < size * size; i++) {
        const x = i % size
        const y = Math.floor(i / size)
        const middle = value => value >= size / 4 && value < size * 3 / 4
        if ((middle(x) || middle(y)) && pixels[4 * i + 3] !== 255) holes++
      }
      return { data: canvas.toDataURL().split(",")[1], holes, corner: pixels[3] }
    }, { size, source })
    assert.equal(icon.holes, 0, "Only rounded corners may have transparency")
    assert.equal(icon.corner, 0)
    const png = Buffer.from(icon.data, "base64")
    await writeFile(directory + "/" + size + ".png", png)
    if (size <= 256) frames.push({ size, png })
  }
} finally {
  await browser.close()
}

// ICONDIR and one ICONDIRENTRY for each PNG. A zero dimension represents 256 pixels.
const header = Buffer.alloc(6 + 16 * frames.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(frames.length, 4)
let offset = header.length
for (const [i, { size, png }] of frames.entries()) {
  const entry = 6 + 16 * i
  header[entry] = header[entry + 1] = size === 256 ? 0 : size
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(png.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += png.length
}
await writeFile(directory + "/still-reel.ico", Buffer.concat([header, ...frames.map(frame => frame.png)]))
