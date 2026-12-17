import { execFileSync } from "node:child_process"
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { build } from "esbuild"

await mkdir("dist", { recursive: true })
const styles = execFileSync("tailwindcss", ["-i", "extension/ui/theme.css", "--minify"], {
  encoding: "utf8",
})
await build({
  entryPoints: {
    content: "extension/app/content.ts",
    popup: "extension/app/popup.tsx",
    downloads: "extension/app/downloads.ts",
    "index-blob": "extension/app/index-blob.ts",
    buffer: "extension/buffer/main.ts",
    youtube: "extension/sites/youtube-main.ts",
    bilibili: "extension/sites/bilibili-main.ts",
    x: "extension/sites/x-main.ts",
  },
  outdir: "dist",
  target: "chrome120",
  bundle: true,
  minify: true,
  format: "iife",
  loader: { ".svg": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"', STILL_REEL_CSS: JSON.stringify(styles) },
})
await copyFile("extension/app/popup.html", "dist/popup.html")
await copyFile("extension/app/index-blob.html", "dist/index-blob.html")
await writeFile("dist/popup.css", styles)
await copyFile("extension/manifest.json", "dist/manifest.json")

// Keep attribution next to the offline bundles. The protobuf package includes
// its BSD notice in the wire implementation, but no standalone license file.
const licenses = await Promise.all(["googlevideo", "mediabunny", "react", "react-dom", "scheduler", "lucide-react"]
  .map(async name => name + "\n\n" + await readFile("node_modules/" + name + "/LICENSE", "utf8")))
const wire = await readFile("node_modules/@bufbuild/protobuf/dist/esm/wire/varint.js", "utf8")
const notice = wire.split("/**")[0].replace(/^\/\/ ?/gm, "")
if (!notice.includes("Copyright") || !notice.includes("Redistribution")) {
  throw new Error("Missing Protocol Buffers attribution")
}
const apacheLicense = await readFile("node_modules/playwright/LICENSE", "utf8")
licenses.push("@bufbuild/protobuf\n\nCopyright 2021-2026 Buf Technologies, Inc.\n" + apacheLicense, notice)
await writeFile("dist/THIRD-PARTY-NOTICES.txt", licenses.join("\n\n"))
await mkdir("dist/icons", { recursive: true })
for (const size of [16, 32, 48, 128]) {
  await copyFile("extension/ui/icons/" + size + ".png", "dist/icons/" + size + ".png")
}
for (const file of await readdir("extension/i18n")) {
  if (!file.endsWith(".json")) continue
  const copy = JSON.parse(await readFile("extension/i18n/" + file, "utf8"))
  if (copy.locale + ".json" !== file) throw new Error("Locale mismatch: " + file)
  const chromeLocale = copy.locale === "zh" ? "zh_CN" : copy.locale.replaceAll("-", "_")
  const path = "dist/_locales/" + chromeLocale
  await mkdir(path, { recursive: true })
  const messages = { name: { message: copy.name }, description: { message: copy.description } }
  await writeFile(path + "/messages.json", JSON.stringify(messages))
}
