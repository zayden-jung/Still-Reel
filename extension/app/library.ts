import { folderResources, indexPath, managedIndex, openLibrary } from "../library"

type Picker = (options: { mode: "read"; startIn: "downloads" }) => Promise<FileSystemDirectoryHandle>
type Status = { path: string; count: number; error: boolean }

export function watchIndex(update: (status: Status) => void) {
  const keys = ["indexPath", "indexCount", "indexError"]
  async function read() {
    const data = await chrome.storage.local.get(keys)
    const path = typeof data.indexPath === "string" ? managedIndex(data.indexPath) : undefined
    update({ path: path ?? indexPath, count: typeof data.indexCount === "number" ? data.indexCount : 0, error: !!data.indexError })
  }
  function changed(changes: Record<string, unknown>) {
    if (keys.some(key => key in changes)) void read()
  }
  chrome.storage.local.onChanged.addListener(changed)
  void read()
  return () => chrome.storage.local.onChanged.removeListener(changed)
}

export async function publishIndex(force = true) {
  if (!await chrome.runtime.sendMessage({ type: "still-reel:publish", force })) throw new Error()
}

export async function addOldFiles() {
  const picker = (window as Window & { showDirectoryPicker?: Picker }).showDirectoryPicker
  if (!picker) throw new Error()
  const root = await picker.call(window, { mode: "read", startIn: "downloads" })
  const items = await folderResources(root)
  if (!items) return null
  const db = await openLibrary()
  try {
    const count = await db.addMissing(items)
    await publishIndex(false)
    return count
  } finally {
    db.close()
  }
}
