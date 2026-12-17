# Site adapters

A site adapter returns a [placement](types.ts) with a stable media identity, an insertion anchor and a way to resolve the selected source. The content script scans for placements and the UI reconciles them when a site replaces its nodes.

| Site | Identity to preserve |
| --- | --- |
| YouTube | The watch video ID, including after navigation within the same document |
| X | The owning post and attachment identity, including a known slot whose player is still unmounted |
| Bilibili | The current video page and exact part CID |
| Pinterest | The current Pin ID, including when metadata is available before the player |

Page-world bridge files observe the page's own metadata. Isolated adapters validate bridge responses before forming a placement or passing data to the worker. Keep site selectors and page-specific identity decisions here. Export controls should consume the placement contract.

When fixing a selector or identity mismatch, cover the relevant navigation or node replacement in the [site fixtures](../../tests/browser/sites.mjs) and extend the [built extension tests](../../tests/browser/extension.mjs) when the action's visibility or click behavior changes.
