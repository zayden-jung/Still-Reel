# Architecture

Still Reel is a Chrome Manifest V3 extension written in TypeScript and React. The build bundles its browser entry points with esbuild and compiles the interface styles with Tailwind CSS. The distributed extension contains the resulting JavaScript, pages, styles and locale metadata.

## Chrome execution contexts

| Context | Entry points | Responsibility |
| --- | --- | --- |
| Page world | `buffer/main.ts`, `sites/*-main.ts` | Observe the page’s media buffers and playback metadata where the site creates them |
| Content script | `app/content.ts` | Detect supported media, insert page actions, show export options and submit selected jobs |
| Service worker | `app/downloads.ts` and its worker modules | Own task state, native downloads, source bindings and the resource catalog |
| Offscreen extension document | `app/index-blob.ts` | Run background processing and assemble Chrome-readable objects from stored media |
| Toolbar and settings pages | `app/popup.tsx` | Open settings, the download manager or the resource index with shared preferences |

## Module boundaries

Every package has an export-only `index.ts`. Import it from other packages. The files below own the implementations and can be exercised without starting the complete extension.

| Package | Implementation areas |
| --- | --- |
| `buffer` | `protocol.ts` defines the page exchange. `snapshot.ts` validates returned track data and `coverage.ts` measures the buffered prefix. |
| `sites` | Site adapters map page elements into `Placement` contracts. The content script uses the contract to present a consistent export action. |
| `bilibili` | Resolves video and part IDs, reads playback metadata and builds compatible transfer plans. |
| `pinterest` | `identity.ts` matches the Pin, `catalog.ts` parses its data, `media-url.ts` validates source addresses and `plan.ts` selects compatible variants. |
| `xmedia` | `identity.ts` matches post and media IDs, `media-url.ts` validates sources, and `plan.ts` chooses playable variants without persisting signed URLs. |
| `transfer` | Reads direct byte ranges, YouTube SABR and site playlists. Commits and offsets let the worker continue where a compatible transfer stopped. |
| `exporter` | `inspection.ts` describes the media and decides whether conversion is needed. `export.ts` uses that plan for page or worker exports. |
| `remux` | `tracks.ts` prepares or joins track runs. `mux.ts` writes compressed packets to the output and validates track coverage. |
| `media` | Holds encoder settings, playback compatibility and local conversion. |
| `images` | Computes target dimensions and converts local image bytes when requested. |
| `post` | Pins a post’s detected media items and applies the selected export settings to one item or the batch. |
| `files` | Validates output names, selects an output destination and hands completed files to Chrome Downloads. |
| `resume` | Uses IndexedDB for persisted progress. `checkpoint.ts` models progress, `store.ts` writes it, and `tasks.ts` defines the task stages. |
| `library` | Tracks completed files, imports existing media, and exports the JSON catalog. |
| `preferences` | Validates settings and expands safe folder templates. `chrome.ts` connects preferences to Chrome storage. |
| `i18n` | Holds interface catalogs and language selection. Preference values decide whether to use a chosen language or follow Chrome. |
| `ui` | Renders page controls, the export panel, settings and download management. The UI receives interfaces for saving and job actions. |

## Module guides

- [Browser entry points and worker ownership](../extension/app/README.md)
- [Site adapters and media identity](../extension/sites/README.md)
- [Source selection and transfer](../extension/transfer/README.md)
- [Resumable task state](../extension/resume/README.md)
- [Export and output validation](../extension/exporter/README.md)
- [Interface components and state](../extension/ui/README.md)
- [Preferences and folder templates](../extension/preferences/README.md)

## Download lifecycle

1. A site adapter binds the current media or Pin to the page action. The content script keeps this identity with the export options.
2. A complete local buffer can be used when its tracks cover the requested media. Otherwise the worker receives a matching source and creates a task.
3. As the worker receives data, it stores segments and progress together. A retry checks that the new source is compatible before continuing from saved offsets.
4. The offscreen document validates and packages the tracks. It can copy compressed packets when the source matches the output, or convert locally when a new codec or size is needed.
5. Chrome saves the finished file. The worker records the completion and releases the no-longer-needed task data.

The worker, content script and offscreen document each own their own state. Avoid putting a site-specific network call into UI components or relaxing media identity checks to make a single fixture pass.
