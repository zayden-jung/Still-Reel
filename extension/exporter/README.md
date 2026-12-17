# Video export

The export package translates an input inspection and a user's selection into an output. Its public entry point is [index.ts](index.ts). [inspection.ts](inspection.ts) shares the plan between the export dialog and the output path.

- **exportTracks** assembles a complete checkpoint from the background queue.
- **exportVideo** checks that a page source still matches the selected item and writes the page-side export.
- [variant.ts](variant.ts) validates a progressive representation before using it for a page-side export.

Matching codecs can be copied without re-encoding. When size, bitrate or codec changes, the exporter delegates conversion to the [media package](../media). The [remux package](../remux) checks packet coverage, joins compatible runs and handles output timelines for independently initialized sections. The [files package](../files) owns destination selection and the Chrome download handoff.

Preserve the requested audio selection and validate every required track before saving. For playlist output, validate independent run origins before conversion and use measured media dimensions where the source can differ from advertised metadata.

Use the [exporter tests](../../tests/browser/exporter.mjs) for format, destination and player integration, and the [remux tests](../../tests/browser/remux.mjs) for packet coverage and track stitching.
