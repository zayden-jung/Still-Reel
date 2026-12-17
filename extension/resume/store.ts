import { advance, keyFor, progress, type Clip, type Checkpoint, type Fragment } from "./checkpoint"
import { received, type Task } from "./tasks"

type Row = { run: string; parts: Pick<Fragment, "kind" | "data">[] }
export type SavedTrack = { kind: Fragment["kind"]; runs: Blob[]; starts?: number[]; transport?: boolean }

function rows(key: string) {
  return IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
}

// An IndexedDB transaction commits the bytes and the matching playback frontier
// together. Store Blobs, so reading references never materializes an entire movie
// as one ArrayBuffer in the extension worker.
export async function openCheckpoints(factory: IDBFactory = indexedDB) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open("still-reel-incomplete", 2)
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) {
        request.result.createObjectStore("heads", { keyPath: "key" })
        request.result.createObjectStore("chunks")
      }
      request.result.createObjectStore("tasks", { keyPath: "key" })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  database.onversionchange = () => database.close()

  /** Resolve a checkpoint operation only after its IndexedDB transaction has committed. */
  function change<T>(key: string, write: boolean, act: (state: Checkpoint | undefined, tx: IDBTransaction,
    done: (result: T) => void) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = database.transaction(["heads", "chunks", "tasks"], write ? "readwrite" : "readonly")
      let result: T
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error)
      const get = tx.objectStore("heads").get(key)
      get.onsuccess = () => {
        try {
          act(get.result, tx, value => { result = value })
        } catch (error) {
          tx.abort()
          reject(error)
        }
      }
    })
  }

  function remove(key: string, revision: string) {
    return change<boolean>(key, true, (state, tx, done) => {
      if (state?.revision !== revision) return done(false)
      tx.objectStore("heads").delete(key)
      tx.objectStore("chunks").delete(rows(key))
      done(true)
    })
  }

  function list<T>(name: "heads" | "tasks") {
    return new Promise<T[]>((resolve, reject) => {
      const request = database.transaction(name).objectStore(name).getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  function write(task: Task, clear: "keep" | "discard" | "remove" = "keep") {
    return change<void>(task.key, true, (state, tx, done) => {
      if (clear !== "keep") {
        if (state && state.revision !== task.revision) throw new Error("stale")
        tx.objectStore("heads").delete(task.key)
        tx.objectStore("chunks").delete(rows(task.key))
      }
      if (clear === "remove") tx.objectStore("tasks").delete(task.key)
      else tx.objectStore("tasks").put(clear === "discard" ? { ...task, revision: undefined } : task)
      done()
    })
  }

  return {
    heads: () => list<Checkpoint>("heads"),
    tasks: () => list<Task>("tasks"),
    write,
    close: () => database.close(),
    find: (key: string) => change<Checkpoint | undefined>(key, false, (state, _tx, done) => done(state)),
    /** Commit new chunks, coverage and related task state together for the expected revision. */
    append(clip: Clip, run: string, expected: string | undefined, parts: Fragment[], task?: Task, replace = false) {
      const key = task?.key ?? keyFor(clip)
      return change<Checkpoint>(key, true, (previous, tx, done) => {
        if (previous?.revision !== expected || !parts.length) throw new Error("stale")
        const fresh = { key, clip, bytes: 0, ends: {}, revision: "", updated: 0, count: 0 }
        const state = advance(replace ? fresh : previous ?? fresh, parts)
        // A replacement seed must preserve at least the existing continuous prefix.
        if (replace && previous) {
          if (progress(state).end < progress(previous).end) throw new Error("shorter")
          tx.objectStore("chunks").delete(rows(key))
        }
        const row: Row = { run, parts: parts.map(({ kind, data }) => ({ kind, data })) }
        tx.objectStore("chunks").add(row, [key, state.count])
        tx.objectStore("heads").put(state)
        if (task) tx.objectStore("tasks").put(received(task, progress(state), state.revision, state.updated))
        done(state)
      })
    },
    /** Reconstruct ordered track runs from exactly one complete checkpoint revision. */
    async snapshot(key: string, revision: string) {
      return change<SavedTrack[]>(key, false, (state, tx, done) => {
        if (!state || state.revision !== revision || !progress(state).complete) throw new Error("incomplete")
        const request = tx.objectStore("chunks").getAll(rows(key))
        request.onsuccess = () => {
          const records = request.result as Row[]
          // Reject an incomplete journal before constructing the output track blobs.
          if (records.length !== state.count) return tx.abort()
          const tracks = state.clip.tracks.map(({ kind, mime }) => {
            const runs = new Map<string, Blob[]>()
            for (const row of records) {
              for (const part of row.parts) {
                if (part.kind !== kind) continue
                const chunks = runs.get(row.run) ?? []
                chunks.push(part.data)
                runs.set(row.run, chunks)
              }
            }
            const keys = [...runs.keys()]
            const starts = keys.every(key => /^(hls|ts):/.test(key)) ? keys.map(key => Number(key.split(":")[1])) : undefined
            return { kind, runs: Array.from(runs.values(), chunks => new Blob(chunks, { type: mime })),
              ...(starts && { starts, transport: keys.some(key => key.startsWith("ts:")) }) }
          })
          if (tracks.flatMap(t => t.runs).reduce((sum, item) => sum + item.size, 0) !== state.bytes) return tx.abort()
          done(tracks)
        }
      })
    },
    remove,
  }
}
