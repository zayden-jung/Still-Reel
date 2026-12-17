import type { Resource, Transfer } from "./resource"

type Table = "resources" | "transfers" | "state" | "history"
type History = { key: string; file: Resource }
export type Published = { path: string; revision: string; count: number }

// Both the worker and its temporary Blob document use the extension's own database.
// Completing a download consumes its pending record in the same transaction.
export async function openLibrary(factory: IDBFactory = indexedDB) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open("still-reel-library", 2)
    open.onupgradeneeded = event => {
      if (event.oldVersion < 1) {
        open.result.createObjectStore("resources")
        open.result.createObjectStore("transfers", { keyPath: "id" })
        open.result.createObjectStore("state")
      }
      open.result.createObjectStore("history", { keyPath: "key" })
    }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  db.onversionchange = () => db.close()

  function read<T>(table: Table, key?: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const store = db.transaction(table).objectStore(table)
      const req = key ? store.get(key) : store.getAll()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }

  function write(tables: Table[], run: (tx: IDBTransaction) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(tables, "readwrite")
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      try { run(tx) } catch (error) { tx.abort(); reject(error) }
    })
  }

  return {
    close: () => db.close(),
    resources: () => read<Resource[]>("resources"),
    transfers: () => read<Transfer[]>("transfers"),
    history: () => read<History[]>("history"),
    hide: (key: string) => write(["history"], tx => tx.objectStore("history").delete(key)),
    revision: () => read<string | undefined>("state", "revision"),
    published: () => read<Published | undefined>("state", "published"),
    publish: (file: Published) => write(["state"], tx => tx.objectStore("state").put(file, "published")),
    refresh: () => write(["state"], tx => tx.objectStore("state").put(crypto.randomUUID(), "revision")),
    track: (job: Transfer) => write(["transfers"], tx => tx.objectStore("transfers").put(job)),
    discard: (id: number) => write(["transfers"], tx => tx.objectStore("transfers").delete(id)),
    save: (resource: Resource, id?: number, queued = false) => write(["transfers", "resources", "state", "history"], tx => {
      if (id !== undefined) tx.objectStore("transfers").delete(id)
      // Only explicit exports go into download history. Imports and the JSON
      // index have separate lifetimes. Queued files already have a durable task.
      if (!queued && (resource.site === "x" || resource.site === "twitter")) {
        tx.objectStore("history").put({ key: "file:" + (id ?? crypto.randomUUID()), file: resource })
      }
      tx.objectStore("resources").put(resource, resource.path?.normalize("NFC") ?? crypto.randomUUID())
      tx.objectStore("state").put(crypto.randomUUID(), "revision")
    }),
    /** Import relative paths missing from the catalog in a transaction that preserves existing records. */
    async addMissing(items: Resource[]) {
      let added = 0
      await write(["resources", "state"], tx => {
        const resources = tx.objectStore("resources")
        const seen = new Set<string>()
        for (const item of items) {
          const key = item.path?.normalize("NFC")
          if (!key || seen.has(key)) continue
          seen.add(key)
          // An export may finish during the scan. Preserve its richer metadata.
          const existing = resources.getKey(key)
          existing.onsuccess = () => {
            if (existing.result !== undefined) return
            resources.add(item, key)
            if (++added === 1) tx.objectStore("state").put(crypto.randomUUID(), "revision")
          }
        }
      })
      return added
    },
  }
}
