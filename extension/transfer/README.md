# Source selection and transfer

This package turns a validated media plan into chunks that a worker can commit. [plan.ts](plan.ts) defines the shared plan union. The site-specific packages normalize their own rendition metadata.

| Source | How progress is resumed |
| --- | --- |
| Direct file | Chrome owns the download and its native byte progress |
| Byte ranges | [ranges.ts](ranges.ts) reads from the last committed offset and checks the returned range, length, and available file validator |
| YouTube SABR | [sabr.ts](sabr.ts) reports complete chunks and [segments.ts](segments.ts) builds resumable state from committed segments |
| Bilibili | [bilibili.ts](bilibili.ts) applies the range reader to audio and video tracks and can continue on a compatible backup address |
| X and Pinterest playlists | The shared reader in [x-download.ts](x-download.ts) follows presentation time and retains initialization boundaries when a compatible rendition changes |

Only a successful write acknowledgment advances the reader's cursor. Keep URLs scoped to the current session and compare the media identity before reusing saved progress. For playlists, a sequence number identifies a position within one playlist. Presentation time provides the resume position after a compatible source change.

HTTP 401 and 403 responses are classified as an expired address only when expiry has independent evidence. Transient failures can carry a Retry-After value for the worker's retry policy.

The [download integration tests](../../tests/browser/downloads.mjs) cover failed responses, restart behavior, and interrupted tracks. [Transport tests](../../tests) also exercise range validation and playlist parsing with local fixtures.
