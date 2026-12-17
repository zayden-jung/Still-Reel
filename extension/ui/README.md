# Extension interface

The UI renders page actions, the export dialog, the toolbar popup and the full management pages. It consumes placement, settings and task interfaces from the extension modules.

| Component | Maintains |
| --- | --- |
| [mount-controls.tsx](mount-controls.tsx) | The relationship between a placement owner, its action and the shared panel |
| [panel.tsx](panel.tsx) and [gallery.tsx](gallery.tsx) | The current selection, export options and the choice between one attachment and a batch |
| [current-download.tsx](current-download.tsx) | The currently observed job, dialog visibility and the action's progress label |
| [downloads-page.tsx](downloads-page.tsx) | Management filters and commands submitted against task keys |
| [settings-shell.tsx](settings-shell.tsx) and [toolbar.tsx](toolbar.tsx) | Locale selection, preferences shared between windows, and resource index controls |

Keep page-specific DOM selection in [site adapters](../sites). Use the [message catalogs](../i18n) for visible text. The toolbar and the full page read the same preference store. Progress values come from the worker's acknowledged data, while visibility and selected fields belong to the UI.

Use [extension integration tests](../../tests/browser/extension.mjs) for action placement, language switching and multi-window settings. Use [download integration tests](../../tests/browser/downloads.mjs) for task controls and index settings.
