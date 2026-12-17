# Extension entry points

This directory connects Chrome's execution contexts to the media modules. It owns browser events, task orchestration, and the handoff to Chrome Downloads. Site and media parsing belong in the corresponding packages.

| Entry point | Role |
| --- | --- |
| [content.ts](content.ts) | Scans the document with a site adapter and attaches actions through the UI package |
| [downloads.ts](downloads.ts) | Runs the service worker, owns Chrome download naming, and registers the job queue |
| [jobs.ts](jobs.ts) | Validates senders, separates page commands from manager commands, and serializes worker state transitions |
| [task-store.ts](task-store.ts) | Validates submissions, deduplicates tasks, and binds session-scoped sources |
| [task-worker.ts](task-worker.ts) | Advances work, handles pause and retry, and saves completed output through Chrome |
| [index-blob.ts](index-blob.ts) and [processor.ts](processor.ts) | Run the offscreen document for JSON blob creation, media transfer, and local packaging |
| [catalog.ts](catalog.ts) | Records confirmed downloads and coalesces updates to the JSON index |
| [popup.tsx](popup.tsx) | Selects the extension settings, downloads, or media index view |

## Ownership and lifetime

The worker owns durable state. The offscreen document handles long-running work for one attempt token and reports back through extension messages. A committed checkpoint and its progress can outlive both the source tab and one worker instance. New source addresses are kept in Chrome session storage and are validated against the task identity before reuse.

The download manager and the action below a video read the same task record. The manager may list and manage all extension jobs. A page gets only the job associated with its current placement. Closing a progress dialog leaves an accepted job running.

Test the handoff, worker recovery, and Chrome integration with the [download fixtures](../../tests/browser/downloads.mjs). Build locally first using the commands in [Contributing](../../CONTRIBUTING.md).
