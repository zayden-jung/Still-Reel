import { defaults, preferences, type Preferences, type PreferenceStore } from "./model.ts"

const keys = Object.keys(defaults) as (keyof Preferences)[]
const migrated = "stillReelPreferencesMigrated"

// Chrome keeps the sync area available locally even when account sync is
// disabled. Only preference fields belong here. In particular,
// the download catalog, account names and signed addresses stay local.
function area() {
  return chrome.storage.sync ?? chrome.storage.local
}

function fields(values: Partial<Preferences>) {
  const clean = preferences(values)
  return Object.fromEntries(keys.filter(key => Object.hasOwn(values, key)).map(key => [key, clean[key]]))
}

// Run in an extension page or the worker. Concurrent windows cannot both
// seed from an old profile. Never overwrite a value that already synced.
export async function migratePreferences() {
  if (!chrome.storage.sync) return
  await navigator.locks.request("still-reel:preferences", async () => {
    const legacy = await chrome.storage.local.get([...keys, migrated])
    if (legacy[migrated]) return
    const saved = await area().get(keys)
    const missing = fields(legacy)
    for (const key of keys) if (Object.hasOwn(saved, key)) delete missing[key]
    if (Object.keys(missing).length) await area().set(missing)
    await chrome.storage.local.set({ [migrated]: true })
  })
}

/** Read normalized settings and preserve explicit legacy values until migration completes. */
export async function readPreferences(): Promise<Preferences> {
  const saved = await area().get(keys)
  if (!chrome.storage.sync || keys.every(key => Object.hasOwn(saved, key))) return preferences(saved)
  const legacy = await chrome.storage.local.get([...keys, migrated])
  return preferences(legacy[migrated] ? saved : { ...legacy, ...saved })
}

/** Create a subscribed preference store that saves only supplied fields. */
export async function loadPreferences(): Promise<PreferenceStore> {
  let current: Preferences = defaults
  const listeners = new Set<() => void>()
  const storage = area()
  let pending: Promise<void>
  function read(): Promise<void> {
    // A newer storage event may arrive while the initial read is in flight.
    // Wait for that snapshot before the first dialog can use these values.
    const update: Promise<void> = readPreferences().then(next => {
      if (update !== pending) return pending
      if (keys.every(key => current[key] === next[key])) return
      current = next
      listeners.forEach(notify => notify())
    })
    pending = update
    return update
  }
  const changed = (changes: Record<string, unknown>) => {
    if (keys.some(key => key in changes)) void read().catch(() => {})
  }
  storage.onChanged.addListener(changed)
  await read()
  return {
    read: () => current,
    subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    async save(changes) {
      const patch = fields(changes)
      if (Object.keys(patch).length) await storage.set(patch)
      await read()
    },
  }
}
