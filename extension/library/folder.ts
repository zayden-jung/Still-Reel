import type { Resource } from "./resource"

export function mediaKind(name: string) {
  if (/\.(mp4|webm)$/i.test(name)) return "video"
  if (/\.(png|jpe?g|webp|avif)$/i.test(name)) return "image"
  return null
}

// A user selects the download root explicitly. Never retain handles or read
// file contents, and don't infer publisher or save dates from arbitrary names.
export async function folderResources(root: FileSystemDirectoryHandle) {
  if (root.name !== "Still Reel") return null
  const resources: Resource[] = []
  async function visit(directory: FileSystemDirectoryHandle, parent: string) {
    for await (const entry of directory.values()) {
      const name = entry.name
      if (!name || name.startsWith(".") || /[\\/\p{Cc}]/u.test(name)) continue
      const path = parent + "/" + name
      if (entry instanceof FileSystemDirectoryHandle) {
        await visit(entry, path)
        continue
      }
      const type = mediaKind(name)
      if (!type || !(entry instanceof FileSystemFileHandle)) continue
      const { size } = await entry.getFile()
      if (!size) continue
      const site = path.match(/^Still Reel\/(youtube|twitter|x)\//)?.[1] ?? null
      resources.push({ path, name, bytes: size, type, site, account: null, publishedDate: null, savedAt: null, sourceUrl: null })
    }
  }
  await visit(root, root.name)
  return resources
}
