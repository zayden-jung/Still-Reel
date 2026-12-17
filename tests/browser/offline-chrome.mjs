import { chromium as playwrightChromium } from "playwright"

// Playwright routes fulfill the site's documents and media inside the test.
// Refuse any outgoing request that a fixture did not intercept.
const offline = [
  "--disable-background-networking",
  "--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:9",
]

function browserOptions(options) {
  return { ...options, args: [...(options.args ?? []), ...offline] }
}

export const chromium = {
  launch(options = {}) {
    return playwrightChromium.launch(browserOptions(options))
  },
  launchPersistentContext(profile, options = {}) {
    return playwrightChromium.launchPersistentContext(profile, browserOptions(options))
  },
}
