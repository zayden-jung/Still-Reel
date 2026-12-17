import { createRoot } from "react-dom/client"
import { loadLanguage } from "../i18n/chrome"
import { loadPreferences, migratePreferences } from "../preferences/chrome"
import { DownloadsPage, IndexPage, SettingsShell, ToolbarSettings } from "../ui"
import { manage, type Listing, type Management } from "./queue"
import { addOldFiles, publishIndex, watchIndex } from "./library"

async function downloads(request: Management) {
  const reply: Listing | undefined = await chrome.runtime.sendMessage({ type: manage, ...request })
  if (!reply?.items || reply.error) throw new Error()
  return reply.items
}

async function start() {
  await migratePreferences().catch(() => {})
  const settings = await loadPreferences()
  const language = loadLanguage(settings)
  const root = createRoot(document.getElementById("app")!)
  const privateWindow = chrome.extension.inIncognitoContext
  const page = location.search === "?quick" ? "quick"
    : !privateWindow && location.search === "?downloads" ? "downloads"
    : !privateWindow && location.search === "?index" ? "index" : "settings"
  root.render(
    <SettingsShell language={language} settings={settings} privateWindow={privateWindow} page={page}>
      {page === "downloads" ? <DownloadsPage request={downloads} />
        : page === "index" ? <IndexPage watch={watchIndex} addFiles={addOldFiles} rebuild={publishIndex} />
          : <ToolbarSettings settings={settings} quick={page === "quick"} />}
    </SettingsShell>
  )
}

void start()
