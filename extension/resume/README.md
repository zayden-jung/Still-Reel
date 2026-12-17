# Resumable task state

The worker uses IndexedDB to store the task and its media checkpoints. [checkpoint.ts](checkpoint.ts) computes coverage, [store.ts](store.ts) implements transactions, and [tasks.ts](tasks.ts) defines stages, progress, and retry policy.

| Store | Contents |
| --- | --- |
| heads | Clip identity, current revision, track coverage, byte count and number of committed chunks |
| chunks | Ordered binary parts grouped into per-track runs for packaging |
| tasks | Queue state, output choices, transfer cursors, and progress shown in the UI |

An append checks the expected revision, then commits chunk bytes, coverage, and task state in one transaction. If a write aborts, the previous cursor remains authoritative. A new attempt token keeps late processor replies from applying to a paused, removed, or restarted task.

Task completeness uses the continuous prefix shared by all required tracks. Snapshot reads require a matching complete revision and validate the stored chunk and byte counts before creating track blobs. A confirmed Chrome save can discard the checkpoint while retaining the completed task record.

Use the [library and checkpoint browser tests](../../tests/browser/library.mjs) to exercise transaction behavior and the [download tests](../../tests/browser/downloads.mjs) to verify recovery in the built extension.
