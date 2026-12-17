import { indexBlob, openLibrary } from "../library"
import "./processor"

// Never put a JSON snapshot or a user's file paths into a data URL in download history.
async function snapshot() {
  const db = await openLibrary()
  try {
    const items = await db.resources()
    return { url: URL.createObjectURL(indexBlob(items)), count: items.length }
  } finally {
    db.close()
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return
  if (message?.type === "still-reel:index-release") {
    URL.revokeObjectURL(message.url)
    respond(true)
    return
  }
  if (message?.type !== "still-reel:index-blob") return
  void snapshot().then(respond, () => respond(null))
  return true
})
