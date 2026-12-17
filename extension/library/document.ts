import type { Resource } from "./resource"

export const indexPath = "Still Reel/index.json"

// Recognize older numbered indexes in saved publication records.
export function managedIndex(filename: string) {
  return filename.replaceAll("\\", "/").match(/(?:^|\/)(Still Reel\/index(?: \(\d+\))?\.json)$/)?.[1]
}

/** Serialize the current resource catalog into a versioned JSON blob. */
export function indexBlob(resources: Resource[]) {
  const document = { version: 1, updatedAt: new Date().toISOString(), resources }
  return new Blob([JSON.stringify(document, null, 2), "\n"], { type: "application/json" })
}
