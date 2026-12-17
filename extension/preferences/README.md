# Preferences and download folders

[model.ts](model.ts) defines defaults and validates stored settings. [chrome.ts](chrome.ts) connects those fields to Chrome storage and propagates updates to open extension pages. Read values through the preference model so older installations and fresh installs use the same validation.

[folder.ts](folder.ts) validates relative folder templates and expands site, media type, date, and publisher values. Dates use local calendar days unless the publication date option is selected and usable. Empty or invalid publisher values have a safe fallback.

The application starts in English and can follow Chrome when the System language is explicitly selected. Video and image defaults are separate. Turning off automatic index generation affects writes to Still Reel/index.json. The resource catalog continues to record completed media and supports manual rebuilding.

See the [preference model tests](../../tests/preferences.test.mjs) and the [preference storage tests](../../tests/preference-storage.test.mjs) for defaults, validation, and multi-window updates.
