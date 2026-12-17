# Contributing

Open a pull request against `main` for one independently reviewable change. Include the user-visible behavior, how you checked it, and the source platform and media format if the change affects downloading.

## Source conventions

Use English for source comments, documentation, filenames and test descriptions. Localized interface strings belong in the language catalogs in `extension/i18n/`. Keep the keys in every catalog aligned with the English catalog.

A module's `index.ts` is its public entry point. It contains re-exports only. Put implementation in focused files alongside it. Use those files directly for imports within the module, and use the public entry point from other modules. Keep quota, compatibility and failure-handling comments close to the operations they describe.

## Validate a change

Install Node.js 22.13 or later, Python 3.10 or later, desktop Chrome 148 or later, and FFmpeg with `libx264`, `libvpx-vp9`, `libsvtav1` and `libopus`. Then install the locked dependencies with `npm ci`.

| Command | Coverage |
| --- | --- |
| `npm run check` | TypeScript checks for the extension |
| `npm run test:unit` | Module boundaries, export-only entry points, preferences, localization and media utilities |
| `npm run test:packaging` | ZIP contents, missing assets, path handling, checksums and deterministic output |
| `npm run test:modules` | Individual media, image, catalog, site and export modules in Chrome |
| `npm run test:browser` | The built extension in Chrome, including popup settings, task controls and site workflows |
| `npm test` | The build and all of the above test suites |
| `STILL_REEL_LONG_TEST=1 npm test` | The same suite with the large resumable transfer enabled |

Build before running the browser suite directly. GitHub runs the full suite on pull requests to `main`, including the large transfer fixture. The tests use an isolated Chrome profile and simulated site responses. Changes to runtime network handling should be verified with a matching fixture first.

## Prepare an installation archive

Run `npm run package` after verification. Load the unpacked contents in a fresh Chrome profile and check the extension version and toolbar popup before attaching the ZIP to a GitHub release. Publish the generated SHA-256 file alongside the ZIP.
