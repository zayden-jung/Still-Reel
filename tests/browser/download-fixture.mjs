import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { chromium } from "./offline-chrome.mjs"
import en from "../../extension/i18n/en.json" with { type: "json" }

export const watch = "https://www.youtube.com/watch?v=local"
export const post = "https://x.com/home"
export const photos = "https://x.com/local/status/25"

// Register this before the browser teardown so a failed assertion cannot leave
// a synthetic response suspended while Chrome is trying to close.
export function holdResponse(t) {
  const { promise: pending, resolve: release } = Promise.withResolvers()
  const limit = setTimeout(release, 20_000)
  limit.unref()
  t.after(() => { clearTimeout(limit); release() })
  return { pending, release }
}

// The usual Playwright download interceptor chooses its own filenames. Give
// native Chrome a disposable profile and download directory for this test.
export async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "still-reel-profile-"))
  const downloads = join(directory, "test-downloads")
  const profile = join(directory, "Default")
  await mkdir(downloads)
  await mkdir(profile)
  await writeFile(join(profile, "Preferences"), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false },
  }))
  const context = await chromium.launchPersistentContext(directory, {
    channel: "chrome", headless: true, downloadsPath: downloads, serviceWorkers: "block", ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  })
  t.after(async () => {
    await context.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  context.setDefaultTimeout(8000)
  const cdp = await context.browser().newBrowserCDPSession()
  const { id } = await cdp.send("Extensions.loadUnpacked", { path: resolve("dist") })
  await cdp.send("Browser.setDownloadBehavior", { behavior: "default" })
  await cdp.detach()
  const origin = "chrome-extension://" + id
  const raster = execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "color=blue:size=1200x600", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-",
  ])
  const requested = []
  await context.route("**/*", route => {
    const url = route.request().url()
    if (url.startsWith(origin + "/")) return route.continue()
    if (url.startsWith("https://pbs.twimg.com/media/")) {
      if (route.request().resourceType() === "fetch") requested.push(url)
      return route.fulfill({ contentType: "image/png", body: raster, headers: { "access-control-allow-origin": "*" } })
    }
    if (url === photos) return route.fulfill({
      contentType: "text/html",
      body: `<article><div data-testid="tweetText">Photos</div>
        <div><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/first"></div>
        <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/second"></div></div>
        <a href="/local/status/25"><time>Now</time></a></article>`,
    })
    const isWatch = url === watch || url.startsWith(watch + "&t=")
    if (!isWatch && url !== post) return route.abort()
    return route.fulfill({
      contentType: "text/html",
      body: isWatch
        ? '<title>Example - YouTube</title><div id="primary-inner"><div id="player"><div id="movie_player"><video muted></video></div></div></div>'
        : '<article><div data-testid="tweetText">Clip</div><video muted></video></article>',
    })
  })
  const settings = await context.newPage()
  await settings.goto(origin + "/popup.html")
  await settings.locator("#folder").fill("Archive/{site}/{type}")
  await settings.locator(".language-link").click()
  await settings.locator('[name="language"][value="en"]').click()
  await settings.locator(".language-screen").waitFor({ state: "detached" })
  await settings.locator("[name=imageQuality]").selectOption("720")
  await settings.locator("[name=imageFormat]").selectOption("webp")
  await settings.locator("button[type=submit]").click()
  await settings.locator("button[type=submit] svg").waitFor()

  async function downloaded(file) {
    const path = join(downloads, file)
    for (let i = 0; i < 60; i++) {
      try { return await readFile(path) } catch (error) {
        if (error.code !== "ENOENT") throw error
      }
      await delay(80)
    }
    const names = await settings.evaluate(async () =>
      (await chrome.downloads.search({})).map(item => [item.state, item.filename]))
    assert.fail("Expected " + path + " in temporary browser, got " + JSON.stringify(names))
  }

  async function index(count, name = "index.json") {
    const file = join(downloads, "Still Reel", name)
    for (let i = 0; i < 80; i++) {
      try {
        const data = JSON.parse(await readFile(file, "utf8"))
        const status = await settings.evaluate(() => chrome.storage.local.get("indexCount"))
        if (data.resources.length === count && status.indexCount === count) return data
      } catch (error) {
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
      }
      await delay(100)
    }
    const stats = await settings.evaluate(async () => ({
      stored: await chrome.storage.local.get(["indexPath", "indexCount", "indexError"]),
      downloads: (await chrome.downloads.search({})).map(item => [item.state, item.filename, item.error]),
    }))
    assert.fail("Missing index of " + count + " files in temporary profile " + JSON.stringify(stats))
  }
  const page = await context.newPage()
  return { page, settings, downloads, downloaded, requested, index, context, origin }
}
