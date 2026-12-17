import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { choose, field } from "./choices.mjs"
import { interceptMedia, tasks, waitForTask } from "./queue.mjs"
import { basename, join, resolve } from "node:path"
import { after, before, test } from "node:test"
import { chromium } from "./offline-chrome.mjs"
import en from "../../extension/i18n/en.json" with { type: "json" }
import zh from "../../extension/i18n/zh.json" with { type: "json" }
import { adaptiveParts, appendVideo, mp4Pieces, probe, sample, segmented } from "./fixture.mjs"

const watch = "https://www.youtube.com/watch?v=fixture"
const timeline = "https://x.com/home"
const player = `<title>Local clip - YouTube</title>
  <ytd-watch-flexy><div id="primary-inner"><div id="player">
    <div id="movie_player"><video muted loop controls></video></div>
  </div></div></ytd-watch-flexy>
  <script>Object.assign(document.querySelector("#movie_player"), {
    getAvailableQualityLevels: () => ["hd720", "medium", "auto"],
    setPlaybackQualityRange() {}
  })</script>`
const feed = `<article>Text only</article>
  <article onclick="window.postOpened = true">
    <div data-testid="tweetText">Two clips</div>
    <div id="grid" style="display:flex"><video muted loop></video><video muted loop></video></div>
    <a href="/example/status/123"><time>Now</time></a>
  </article>`

let context
let popupUrl
let manager
let profile
let downloads
let sequence = 0
before(async () => {
  profile = await mkdtemp(join(tmpdir(), "still-reel-ui-"))
  downloads = join(profile, "test-downloads")
  await mkdir(join(profile, "Default"))
  await mkdir(downloads)
  await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false },
  }))
  context = await chromium.launchPersistentContext(profile, {
    channel: "chrome", headless: true, downloadsPath: downloads, serviceWorkers: "block",
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--autoplay-policy=no-user-gesture-required"],
  })
  context.setDefaultTimeout(8000)
  const cdp = await context.browser().newBrowserCDPSession()
  const extension = await cdp.send("Extensions.loadUnpacked", { path: resolve("dist") })
  popupUrl = "chrome-extension://" + extension.id + "/popup.html"
  await cdp.send("Browser.setDownloadBehavior", { behavior: "default" })
  await cdp.detach()
  manager = await context.newPage()
  await manager.goto(popupUrl + "?downloads")
  // Match the manifest in Chrome, but serve only local fixtures.
  await context.route("**/*", route => {
    const url = route.request().url()
    if (url.startsWith("chrome-extension://" + extension.id + "/")) return route.continue()
    if (!url.startsWith(watch + "-") && url !== timeline) return route.abort()
    return route.fulfill({ contentType: "text/html", body: url === timeline ? feed : player })
  })
})
after(async () => {
  await context?.close()
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 })
})

async function open(t, url) {
  const page = await context.newPage()
  t.after(() => page.close())
  await page.goto(url === watch ? watch + "-" + ++sequence : url)
  const action = page.locator("[data-still-reel=action] button")
  const panel = page.locator("[data-still-reel=panel]")
  await action.waitFor()
  return { page, action, panel }
}

async function prepare(video, src) {
  await video.evaluate(async (element, url) => {
    element.src = url
    await element.play()
    element.pause()
  }, src)
}

async function selectLanguage(page, language) {
  await page.locator(".language-link").click()
  await page.locator('[name="language"][value="' + language + '"]').click()
  await page.locator(".language-screen").waitFor({ state: "detached" })
  await page.waitForFunction(value => document.documentElement.lang === value, language)
}

async function language(panel, messages) {
  const action = panel.page().locator("[data-still-reel=action] button").first()
  if (!(await action.innerText()).includes(messages.action)) {
    const popup = await context.newPage()
    try {
      await popup.goto(popupUrl + "?quick")
      await selectLanguage(popup, messages === en ? "en" : "zh")
    } finally {
      await popup.close()
      await panel.page().bringToFront()
    }
  }
  await action.filter({ hasText: messages.action }).waitFor()
}

// Worker downloads have no initiating page. Read only the dedicated test
// directory, and decode the actual file regardless of which tab is open.
async function save(t, page, panel, duration = 3) {
  const paths = () => readdir(downloads, { recursive: true })
  const before = new Set(await paths())
  await panel.locator("button.primary").click()
  if (page.url().startsWith(watch)) {
    await panel.locator("dialog section[data-stage]").waitFor()
    await waitForTask(manager, item => item.sourceUrl === page.url() && item.stage === "completed", 15_000)
    await panel.locator("dialog section[data-stage=completed]").waitFor()
    await page.keyboard.press("Escape")
    await panel.locator("dialog").waitFor({ state: "detached" })
  } else {
    await panel.locator("aside[role=status], section[data-stage=completed], section[data-stage=failed]")
      .waitFor({ timeout: duration > 20 ? 45_000 : 15_000 })
    assert.equal(await panel.locator("section[data-stage=failed]").count(), 0, await panel.innerText())
  }
  for (let i = 0; i < (duration > 20 ? 560 : 80); i++) {
    const path = (await paths()).find(p => !before.has(p) && /\.(webm|mp4)$/.test(p))
    if (path) {
      const file = await probe(t, await readFile(join(downloads, path)))
      assert.ok(Math.abs(Number(file.format.duration) - duration) < 0.35)
      return { ...file, name: basename(path) }
    }
    await page.waitForTimeout(80)
  }
  assert.fail("Missing media in isolated downloads " + JSON.stringify(await paths()))
}

test("toolbar settings persist independently, validate paths and sync language to open tabs", async t => {
  const { page, action, panel } = await open(t, watch)
  const popup = await context.newPage()
  t.after(() => popup.close())
  await popup.goto(popupUrl)
  await selectLanguage(popup, "zh")
  const folder = popup.locator("#folder")
  await folder.fill("../bad")
  assert.ok(await popup.locator("button[type=submit]").isDisabled())
  await popup.getByRole("alert").waitFor()
  await folder.fill("\u6536\u85cf/")
  assert.equal(await popup.locator("[name=dateSource]").count(), 0)
  for (const token of ["{time}", "{account}"]) {
    await popup.getByRole("button", { name: zh.toolbar.insert.replace("{token}", token) }).click()
    await folder.pressSequentially("/")
  }
  assert.equal(await folder.inputValue(), "\u6536\u85cf/{time}/{account}/")
  await folder.pressSequentially("{type}")
  assert.match(await popup.locator("output").first().innerText(), /^\u6536\u85cf\/\d{4}-\d\d-\d\d\/\u793a\u4f8b\u8d26\u53f7\/video$/)
  assert.equal(await popup.locator("[name=dateSource]").inputValue(), "saved")
  await popup.locator("[name=dateSource]").selectOption("published")
  await popup.getByText(zh.toolbar.dateFallback).waitFor()
  assert.equal(await popup.locator("output").first().innerText(), "\u6536\u85cf/2025-03-08/\u793a\u4f8b\u8d26\u53f7/video")
  assert.ok(await popup.locator("form").evaluate(form => form.scrollWidth <= form.clientWidth))
  await selectLanguage(popup, "en")
  await popup.locator("[name=dateSource]").selectOption("saved")
  assert.ok(await popup.locator("form").evaluate(form => form.scrollWidth <= form.clientWidth))
  await selectLanguage(popup, "zh")
  await popup.locator("[name=dateSource]").selectOption("published")
  await folder.fill("\u6536\u85cf/{site}/{type}")
  assert.equal(await popup.locator("[name=dateSource]").count(), 0)
  assert.deepEqual(await popup.locator("output").allTextContents(), ["\u6536\u85cf/youtube/video", "\u6536\u85cf/x/image", "\u6536\u85cf/bilibili/video"])
  const choices = { videoQuality: "240", videoFormat: "webm", imageQuality: "1280", imageFormat: "png" }
  for (const [key, value] of Object.entries(choices)) await popup.locator("[name=" + key + "]").selectOption(value)
  await popup.getByText(zh.toolbar.save, { exact: true }).click()
  await popup.getByText(zh.toolbar.saved, { exact: true }).waitFor()
  await action.filter({ hasText: zh.action }).waitFor()
  await popup.reload()
  await folder.waitFor()
  assert.equal(await folder.inputValue(), "\u6536\u85cf/{site}/{type}")
  assert.equal((await popup.evaluate(() => chrome.storage.sync.get("dateSource"))).dateSource, "published")
  for (const [key, value] of Object.entries(choices)) assert.equal(await popup.locator("[name=" + key + "]").inputValue(), value)
  const [width, height] = await popup.locator("form").evaluate(f => [f.scrollWidth, f.scrollHeight])
  assert.ok(width <= 740 && height <= 660, [width, height].join("x"))
  await page.bringToFront()
  await segmented(t, page.locator("video"), "full")
  await action.click()
  await panel.locator("dialog").waitFor()
  assert.equal(await panel.locator(".language, .mode").count(), 0)
  assert.match(await field(panel, "resolution").locator(".video-selection").innerText(), /240p/)
  assert.equal(await field(panel, "format").locator(".video-selection").innerText(), zh.formats.webm)
  await popup.getByText(zh.toolbar.restore, { exact: true }).click()
  await selectLanguage(popup, "en")
  await popup.getByText(en.toolbar.save, { exact: true }).click()
  await popup.getByText(en.toolbar.saved, { exact: true }).waitFor()
  await action.filter({ hasText: en.action }).waitFor()
  await panel.getByText(en.audio, { exact: true }).waitFor()
  assert.equal(await folder.inputValue(), "Still Reel/{site}")
  assert.match(await field(panel, "resolution").locator(".video-selection").innerText(), /240p/)
  await panel.getByRole("button", { name: en.close }).click()
  await action.click()
  await panel.locator("dialog").waitFor()
  assert.match(await field(panel, "resolution").locator(".video-selection").innerText(), /360p/)
  assert.equal(await field(panel, "format").locator(".video-selection").innerText(), en.formats.mp4)
})

test("two open settings windows keep independent edits and follow the same synced defaults", async t => {
  const first = await context.newPage()
  t.after(() => first.close())
  await first.goto(popupUrl + "?quick")
  const next = context.waitForEvent("page")
  await first.evaluate(url => chrome.windows.create({ url, focused: false }), popupUrl)
  const second = await next
  t.after(() => second.close())
  await second.waitForURL(popupUrl)
  assert.equal(await first.locator(".quick .app-header [name=language]").count(), 0)
  assert.equal(await first.locator(".quick .app-header .language-link").innerText(), "")
  const folder = first.locator("#folder")
  await folder.fill("Private/{account}/{time}")
  await second.locator("[name=imageFormat]").selectOption("png")
  await second.locator("button[type=submit]").click()
  await second.locator("button[type=submit] svg").waitFor()
  await first.waitForFunction(() => document.querySelector("[name=imageFormat]")?.value === "png")
  assert.equal(await folder.inputValue(), "Private/{account}/{time}")
  await first.locator("button[type=submit]").click()
  await second.waitForFunction(() => document.querySelector("#folder")?.value === "Private/{account}/{time}")
  await second.reload()
  assert.equal(await second.locator("[name=imageFormat]").inputValue(), "png")
  assert.equal(await second.locator("#folder").inputValue(), "Private/{account}/{time}")
  await first.evaluate(() => chrome.storage.sync.set({ folder: "Still Reel/{site}", imageFormat: "source" }))
  await second.waitForFunction(() => document.querySelector("[name=imageFormat]")?.value === "source")
})

test("the language screen updates every page without submitting a folder draft", async t => {
  const quick = await context.newPage()
  const full = await context.newPage()
  t.after(() => Promise.all([quick.close(), full.close()]))
  const popup = await manager.evaluate(() => chrome.runtime.getManifest().action.default_popup)
  assert.equal(popup, "popup.html?quick")
  await full.goto(popupUrl)
  await quick.goto(popupUrl + "?quick")
  await quick.locator("#folder").fill("Unsaved/{time}")
  await quick.locator(".language-link").click()
  assert.equal(await quick.locator(".language-list button").count(), 10)
  assert.equal(await quick.locator(".language-list button[aria-pressed=true]").count(), 1)
  await quick.keyboard.press("Escape")
  await quick.locator(".language-screen").waitFor({ state: "detached" })
  const locales = ["zh", "zh-TW", "ko", "ja", "de", "pt-BR", "es", "fr", "en"]
  for (const locale of locales) {
    await selectLanguage(quick, locale)
    for (const p of [full, manager]) {
      await p.waitForFunction(code => document.documentElement.lang === code, locale, { polling: 50 })
    }
    const dimensions = await quick.locator(".quick").evaluate(el => [el.scrollWidth, el.scrollHeight])
    assert.ok(dimensions[0] <= 380 && dimensions[1] <= 600, locale + " " + dimensions)
    assert.equal(await quick.locator("#folder").inputValue(), "Unsaved/{time}")
    assert.equal(await full.locator("#folder").inputValue(), "Still Reel/{site}")
    const labels = await quick.locator(".app-header nav a").allTextContents()
    assert.deepEqual(labels, (await full.locator(".app-header nav a").allTextContents()).slice(1))
  }
  await quick.reload()
  assert.equal(await quick.locator("#folder").inputValue(), "Still Reel/{site}")
  await full.locator('nav a[href="popup.html?index"]').click()
  await full.locator(".index-page").waitFor()
  await full.locator('nav a[href="popup.html?downloads"]').click()
  await full.locator(".downloads-page").waitFor()
  await full.locator('nav a[href="popup.html"]').click()
  await full.locator(".toolbar").waitFor()
})

test("the video picker keeps the form open, supports keyboard selection and recalculates bitrate", async t => {
  const { page, action, panel } = await open(t, watch)
  await page.setViewportSize({ width: 340, height: 640 })
  await segmented(t, page.locator("video"), "full")
  await action.click()
  await language(panel, en)
  const bitrate = field(panel, "bitrate")
  const picker = panel.locator(".option-dialog")
  await bitrate.click()
  const rates = picker.locator(".option-list button span:nth-child(2).text-muted")
  assert.deepEqual(await rates.allTextContents(), ["0.32 Mbps", "0.69 Mbps", "1.15 Mbps"])
  assert.equal(await picker.locator("button[aria-pressed=true]").innerText(), en.automatic)
  await page.keyboard.press("Escape")
  await picker.waitFor({ state: "detached" })
  assert.ok(await bitrate.evaluate(button => button.matches(":focus")))
  await bitrate.click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await picker.waitFor({ state: "detached" })
  assert.equal(await bitrate.locator(".video-selection").textContent(), en.presets.high)
  assert.ok(await panel.locator(".video-controls").evaluate(row => row.scrollWidth <= row.clientWidth))
  await choose(panel, "resolution", "240p")
  await bitrate.click()
  assert.equal(await rates.last().innerText(), "0.51 Mbps")
  assert.equal(await picker.locator("button[aria-pressed=true] span:first-child").innerText(), en.presets.high)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await picker.waitFor({ state: "detached" })
  assert.equal(await bitrate.locator(".video-selection").innerText(), en.automatic)
  await panel.locator(".buffer-values").click()
  assert.equal(await picker.count(), 0)
  assert.equal(await panel.locator("dialog[open]").count(), 1)
})

test("watch page exports H.264 with audio and keeps settings during language changes", async t => {
  const { page, action, panel } = await open(t, watch)
  const second = await open(t, timeline)
  await page.bringToFront()
  await prepare(page.locator("video"), await sample(t))
  assert.equal(await page.locator("#player + [data-still-reel=action]").count(), 1)
  await action.evaluate(button => button.click())
  assert.equal(await panel.locator("dialog").count(), 0)
  await action.click()
  await language(panel, en)
  const logo = panel.locator("header img")
  assert.equal(await logo.evaluate(async image => {
    await image.decode()
    return image.naturalWidth > 0 && image.src.startsWith("data:image/svg+xml")
  }), true)
  const select = field(panel, "resolution")
  await select.click()
  const picker = panel.locator("dialog.option-dialog")
  assert.deepEqual(await picker.locator(".option-list button span:first-child").allTextContents(), ["360p", "240p"])
  assert.deepEqual(await picker.locator(".option-list button span:nth-child(2)").allTextContents(), ["640 × 360", "426 × 240"])
  await picker.getByText("240p", { exact: true }).click()
  assert.equal(await panel.locator("select, .mode").count(), 0)
  await choose(panel, "bitrate", en.presets.high)
  await language(panel, zh)
  await second.action.filter({ hasText: zh.action }).waitFor()
  await second.page.reload()
  await second.action.filter({ hasText: zh.action }).waitFor()
  assert.equal(await select.locator(".video-selection").innerText(), "240p")
  assert.ok(await panel.getByRole("switch").isChecked())
  assert.equal(await field(panel, "bitrate").locator(".video-selection").innerText(), zh.presets.high)
  const { streams, name } = await save(t, page, panel)
  assert.equal(name, "Local clip - 240p.mp4")
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  const video = streams.find(s => s.codec_name === "h264")
  assert.deepEqual([video.width, video.height], [426, 240])
})

test("a grid gets one action, supports silent sources and exports the second clip without audio", async t => {
  const { page, action, panel } = await open(t, timeline)
  await prepare(page.locator("video").first(), await sample(t, { audio: false }))
  await prepare(page.locator("video").last(), await sample(t, { portrait: true }))
  assert.equal(await action.count(), 1)
  assert.equal(await page.locator("#grid + [data-still-reel=action]").count(), 1)
  await action.click()
  await language(panel, en)
  assert.equal(await page.evaluate(() => window.postOpened), undefined)
  assert.equal(await panel.locator(".media-options [aria-pressed=true]").innerText(), en.batch.download.replace("{count}", "2"))
  await panel.getByRole("button", { name: en.videoNumber.replace("{number}", "1") }).click()
  assert.ok(await panel.getByRole("switch").isDisabled())
  await panel.getByRole("button", { name: en.videoNumber.replace("{number}", "2") }).click()
  await panel.getByRole("switch").click()
  await choose(panel, "format", en.formats.webm)
  await choose(panel, "bitrate", en.presets.small)
  await choose(panel, "resolution", "240p")
  const { streams, name } = await save(t, page, panel)
  assert.equal(name, "Two clips · 2 - 240p - Silent.webm")
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height]), [["vp9", 240, 426]])
  await page.locator("article").last().evaluate(article => article.remove())
  await action.waitFor({ state: "detached" })
})

test("the same X action stays visible and clickable below the video across hover, idle and player replacement", async t => {
  const url = "https://x.com/example/status/987"
  const page = await context.newPage()
  t.after(() => page.close())
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: `
    <style>
      article > div:empty:not([id]) {
        height: 2px; max-height: 2px; overflow: hidden; opacity: 0; pointer-events: none;
      }
      #media { width: 240px; height: 300px; overflow: hidden }
      [data-testid="videoComponent"] { height: 300px }
    </style>
    <article onclick="window.postOpened = true">
      <div data-testid="tweetText">Portrait</div>
      <div id="media"><div data-testid="videoPlayer">
        <div data-testid="videoComponent"><video muted></video></div>
      </div></div>
      <div id="metadata"><a href="/example/status/987"><time>Now</time></a></div>
    </article>
    <script>
      const media = document.querySelector("#media")
      media.onpointerenter = () => media.firstElementChild.insertAdjacentHTML(
        "beforeend", '<div role="group" aria-label="Playback"></div>')
      media.onpointerleave = () => media.replaceChildren()
    </script>` }))
  await page.goto(url)
  const action = page.locator("[data-still-reel=action] button")
  const panel = page.locator("[data-still-reel=panel]")
  const original = await action.elementHandle()
  async function checkAction() {
    // Allow the content script to process the mutation and its own insertion.
    await page.waitForTimeout(350)
    assert.equal(await action.count(), 1)
    assert.ok(await action.evaluate((button, initial) => {
      const rect = button.getBoundingClientRect()
      const host = button.getRootNode().host
      return button === initial && getComputedStyle(host).opacity === "1" &&
        document.elementFromPoint(rect.left + 5, rect.top + rect.height / 2) === host &&
        rect.top >= document.querySelector("#media").getBoundingClientRect().bottom &&
        rect.bottom <= document.querySelector("#metadata").getBoundingClientRect().top
    }, original))
  }
  await checkAction()
  await page.locator("#media").hover()
  await page.locator('[aria-label="Playback"]').waitFor({ state: "attached" })
  await checkAction()
  await page.mouse.move(500, 10)
  await page.locator("video").waitFor({ state: "detached" })
  await checkAction()
  await page.locator("#media").evaluate(row => row.replaceWith(row.cloneNode(false)))
  await checkAction()
  await action.click()
  await panel.getByRole("alert").waitFor()
  await page.locator("#media").evaluate(row => { row.innerHTML = "<video muted></video>" })
  await segmented(t, page.locator("video"), "full")
  await panel.locator("button.primary").click()
  await field(panel, "resolution").waitFor()
  assert.equal(await page.evaluate(() => window.postOpened), undefined)
  await page.keyboard.press("Escape")
  await panel.locator("dialog").waitFor({ state: "detached" })
  await checkAction()
  await page.evaluate(() => {
    document.querySelector("#media").remove()
    document.querySelector("#metadata a").href = "/example/status/988"
  })
  await action.waitFor({ state: "detached" })
})

test("X discovers a lazy video before hover and restores a removed action without affecting adjacent posts", async t => {
  const { page, action } = await open(t, timeline)
  const post = page.locator("article").first()
  await post.evaluate(article => {
    article.innerHTML = '<div id="lazy"></div><a href="/example/status/456"><time>Later</time></a>'
  })
  await page.waitForTimeout(350)
  assert.equal(await action.count(), 1)
  await post.locator("#lazy").evaluate(row => { row.dataset.testid = "videoPlayer" })
  const button = post.locator("[data-still-reel=action] button")
  await button.waitFor({ timeout: 1500 })
  await post.evaluate(article => {
    article.querySelector("#lazy").removeAttribute("data-testid")
    article.querySelector("[data-still-reel=action]").remove()
  })
  await button.waitFor({ timeout: 1500 })
  assert.equal(await action.count(), 2)
  await post.locator("a").evaluate(link => { link.href = "/example/status/789" })
  await button.waitFor({ state: "detached" })
  assert.equal(await action.count(), 1)
})

test("a partial YouTube cache without an address fails in place without seeking, playing or opening a tab", async t => {
  const { page, action, panel } = await open(t, watch)
  const video = page.locator("video")
  await segmented(t, video, "stall")
  const pages = context.pages().length
  await action.click()
  await language(panel, en)
  await panel.getByRole("button", { name: en.videoDownload, exact: true }).click()
  await panel.getByRole("alert").filter({ hasText: en.errors.sourceUnavailable }).waitFor()
  assert.equal(await checkPosition(video), 0)
  assert.equal(context.pages().length, pages)
  assert.equal((await tasks(manager)).some(row => row.sourceUrl === page.url()), false)
  assert.ok(await action.isVisible())
})

async function checkPosition(video) {
  const state = await video.evaluate(v => [v.paused, v.currentTime, v.events.plays, v.events.seeks])
  assert.deepEqual(state.slice(0, 3), [true, 0.2, 0])
  return state[3]
}

test("buffered export downloads a fully buffered video offline without playback or seeking", async t => {
  const { page, action, panel } = await open(t, watch)
  const video = page.locator("video")
  await segmented(t, video, "full")
  const requests = []
  page.on("request", request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await context.setOffline(true)
  t.after(() => context.setOffline(false))
  await action.click()
  await language(panel, en)
  await panel.getByText("100%", { exact: true }).waitFor()
  const buffer = panel.locator(".buffer-state")
  const caption = await buffer.locator(".buffer-values > span").last().boundingBox()
  const bar = await buffer.locator("progress").boundingBox()
  const status = await buffer.locator("span:has(svg)").boundingBox()
  assert.ok(caption.x > bar.x && caption.y + caption.height <= bar.y)
  assert.ok(Math.abs(status.x - bar.x) < 1 && status.y + status.height <= bar.y)
  assert.ok(Math.abs(status.y - caption.y) < 1 && Math.abs(caption.x + caption.width - bar.x - bar.width) < 1)
  const audio = await panel.getByRole("switch").boundingBox()
  assert.ok(status.y - audio.y - audio.height >= 20)
  assert.equal(await buffer.locator("p").count(), 0)
  assert.match(await buffer.locator(".buffer-values").innerText(), /[0-9.]+ MB \/ [0-9.]+ MB/)
  assert.equal(await buffer.evaluate(el => getComputedStyle(el).borderTopWidth), "0px")
  assert.match(await panel.locator(".buffer-state").innerText(), /[0-9.]+ MB/)
  await buffer.locator("progress").click()
  assert.equal(await panel.locator("details, .option-dialog").count(), 0)
  await choose(panel, "format", en.formats.webm)
  assert.equal(await panel.getByText(en.convertHint, { exact: true }).count(), 0)
  await choose(panel, "format", en.formats.mp4)
  await panel.getByRole("switch").click()
  await language(panel, zh)
  assert.equal(await panel.getByRole("switch").isChecked(), false)
  assert.equal(await panel.locator("button.primary").innerText(), zh.videoDownload)
  const { name, streams } = await save(t, page, panel)
  assert.equal(name, "Local clip - 360p - " + zh.silent + ".mp4")
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height]), [["h264", 640, 360]])
  assert.equal(await checkPosition(video), 0)
  assert.deepEqual(requests, [])
})

test("X saves every frame across a resolution change offline without moving the player", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const long = process.env.STILL_REEL_LONG_TEST === "1"
  const { parts, count, duration } = adaptiveParts(long)
  await appendVideo(video, parts, duration)
  const requests = []
  page.on("request", req => { if (/^https?:/.test(req.url())) requests.push(req.url()) })
  await context.setOffline(true)
  t.after(() => context.setOffline(false))
  await action.click()
  await language(panel, en)
  await panel.getByText("100%", { exact: true }).waitFor()
  const [width, height] = long ? [960, 720] : [480, 360]
  await choose(panel, "resolution", height + "p")
  await choose(panel, "format", en.formats.mp4)
  const { streams } = await save(t, page, panel, duration)
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height, Number(s.nb_frames)]),
    [["h264", width, height, count]])
  assert.ok(Math.abs(Number(streams[0].duration) - duration) < 0.01)
  assert.deepEqual(await video.evaluate(v => [v.paused, v.currentTime, v.changes]), [true, 0, []])
  assert.deepEqual(requests, [])
})

async function interceptX(t, reply) {
  // Allow the previous job's debounced index write to release the shared
  // offscreen document before installing a new synthetic origin.
  await manager.evaluate(async () => {
    let idleSince = performance.now()
    const deadline = idleSince + 10_000
    do {
      if (await chrome.offscreen.hasDocument()) idleSince = performance.now()
      if (performance.now() - idleSince > 900) return
      await new Promise(resolve => setTimeout(resolve, 75))
    } while (performance.now() < deadline)
    throw new Error("Previous test still holds the offscreen document")
  })
  const origin = popupUrl.slice(0, -"/popup.html".length)
  return interceptMedia(t, { context, origin, settings: manager }, reply, "https://*.twimg.com/*")
}

async function xPost(page, media, xhr = false, collection = "extended_entities") {
  const endpoint = "https://x.com/i/api/graphql/local/TweetDetail?fixture=1"
  const post = { rest_id: "123", legacy: { [collection]: { media } } }
  await page.route(endpoint, route => route.fulfill({ json: { data: { result: post } } }))
  const received = await page.evaluate(async ({ endpoint, xhr }) => {
    const response = xhr ? await new Promise(resolve => {
      const request = new XMLHttpRequest()
      request.open("GET", endpoint)
      request.responseType = "json"
      request.onloadend = () => resolve(request.response)
      request.send()
    }) : await (await fetch(endpoint)).json()
    return response.data.result.rest_id
  }, { endpoint, xhr })
  assert.equal(received, "123")
  await page.waitForFunction(() => {
    let found = false
    const check = () => { found = true }
    document.addEventListener("still-reel:x-variants-ready", check)
    document.dispatchEvent(new CustomEvent("still-reel:x-variants", { detail: "123" }))
    document.removeEventListener("still-reel:x-variants-ready", check)
    return found
  })
}

async function xResponse(page, size, body, xhr = false) {
  const url = "https://video.twimg.com/amplify_video/1234/vid/avc1/" + size + "/local.mp4?tag=23"
  const requests = []
  const handle = route => {
    const { referer, cookie } = route.request().headers()
    requests.push([referer, cookie])
    return route.fulfill({ contentType: "video/mp4", body, headers: { "access-control-allow-origin": "*" } })
  }
  await context.route(url, handle)
  page.once("close", () => void context.unroute(url, handle))
  await xPost(page, [{ type: "video", id_str: "1234",
    video_info: { variants: [{ url, content_type: "video/mp4", bitrate: 2000000 }] } }], xhr)
  return requests
}

test("X uses a matching MP4 on download, never on discovery, and leaves a partial player paused", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  await segmented(t, video, "stall")
  const data = Buffer.from((await sample(t)).split(",")[1], "base64")
  const received = []
  await interceptX(t, request => {
    received.push(request)
    return { body: data, headers: { "Content-Type": "video/mp4", "Content-Length": data.length } }
  })
  const requests = await xResponse(page, "640x360", data)
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  await choose(panel, "resolution", "360p")
  assert.deepEqual(requests, [])
  const { streams } = await save(t, page, panel)
  assert.deepEqual(requests, [])
  assert.equal(received.length, 1)
  assert.match(received[0].url, /1234\/vid\/avc1\/640x360\/local.mp4/)
  assert.ok(!Object.keys(received[0].headers).some(key => /^(?:cookie|referer)$/i.test(key)))
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  assert.equal(await checkPosition(video), 0)
})

test("X reuses a uniform full cache even when a file URL exists", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  await segmented(t, video, "full")
  const requests = await xResponse(page, "640x360", Buffer.alloc(0))
  await action.click()
  await language(panel, en)
  await choose(panel, "resolution", "360p")
  await choose(panel, "format", en.formats.mp4)
  await save(t, page, panel)
  assert.deepEqual(requests, [])
  assert.equal(await checkPosition(video), 0)
})

test("X prefers the exact file for mixed quality and applies silence, bitrate and WebM settings", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const { parts, duration } = adaptiveParts()
  await appendVideo(video, parts, duration)
  const data = Buffer.from((await sample(t, { duration, size: "480x360" })).split(",")[1], "base64")
  const requests = await xResponse(page, "480x360", data)
  await action.click()
  await language(panel, en)
  await choose(panel, "resolution", "360p")
  await choose(panel, "format", en.formats.webm)
  await choose(panel, "bitrate", en.presets.small)
  const { streams } = await save(t, page, panel, duration)
  assert.equal(requests.length, 1)
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height]), [["vp9", 480, 360]])
  assert.deepEqual(await video.evaluate(v => v.changes), [])
})

test("X falls back to mixed local sections when the XHR variant has the wrong dimensions", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const { parts, count, duration } = adaptiveParts()
  await appendVideo(video, parts, duration)
  const data = Buffer.from((await sample(t, { duration })).split(",")[1], "base64")
  const requests = await xResponse(page, "480x360", data, true)
  await action.click()
  await language(panel, en)
  await choose(panel, "resolution", "360p")
  await choose(panel, "format", en.formats.mp4)
  const { streams } = await save(t, page, panel, duration)
  assert.equal(requests.length, 1)
  assert.deepEqual(streams.map(s => [s.codec_name, s.width, s.height, Number(s.nb_frames)]), [["h264", 480, 360, count]])
  assert.deepEqual(await video.evaluate(v => v.changes), [])
})

test("partial X media without a matching address fails in place without touching playback", async t => {
  const { page, action, panel } = await open(t, timeline)
  const video = page.locator("video").first()
  const duration = process.env.STILL_REEL_LONG_TEST === "1" ? 75 : 3
  await segmented(t, video, "load", duration)
  await action.click()
  await language(panel, en)
  await panel.getByRole("button", { name: en.videoNumber.replace("{number}", "1") }).click()
  await panel.getByRole("button", { name: en.videoDownload, exact: true }).waitFor()
  await panel.locator("button.primary").click()
  await panel.getByText(en.errors.xSourceMissing).waitFor()
  assert.equal(await checkPosition(video), 0)
})

test("X distinguishes missing resolution from missing address and lets the user retry at the available size", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  await segmented(t, video, "stall")
  const body = Buffer.from((await sample(t, { size: "426x240" })).split(",")[1], "base64")
  const requests = await xResponse(page, "426x240", body)
  const seen = []
  await interceptX(t, request => {
    seen.push(request.url)
    return { body, headers: { "Content-Type": "video/mp4", "Content-Length": body.length } }
  })
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  await choose(panel, "resolution", "360p")
  await panel.locator("button.primary").click()
  await panel.getByText(en.errors.xResolutionMissing).waitFor()
  assert.deepEqual(seen, [])
  await choose(panel, "resolution", "240p")
  assert.equal(await panel.getByText(en.errors.xResolutionMissing).count(), 0)
  const { streams } = await save(t, page, panel)
  assert.equal(streams.find(track => track.codec_name === "h264").height, 240)
  assert.equal(seen.length, 1)
  assert.deepEqual(requests, [])
  assert.equal(await checkPosition(video), 0)
})

test("the watch action visibly paints below the video through masks, hover and a reattached host", async t => {
  const { page, action, panel } = await open(t, watch)
  await page.addStyleTag({ content: `
    body { background: #000; height: 2000px; margin: 0; padding: 50px 0 0 76px }
    #player { height: 230px }
    #primary-inner { filter: opacity(0) }
    #primary-inner:hover { filter: none }
    #primary-inner > div:empty { opacity: 0; visibility: hidden; mask-image: linear-gradient(transparent, transparent) }
  ` })
  const slot = page.locator("[data-still-reel=action]")
  const check = async () => {
    const row = await slot.boundingBox()
    const button = await action.boundingBox()
    assert.ok(row && button && Math.abs(row.x - button.x) <= 1 && Math.abs(row.y + 8 - button.y) <= 1,
      JSON.stringify({ row, button }))
    // Hit-testing alone cannot detect a transparent but still clickable button.
    const pixels = execFileSync("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
      { input: await page.screenshot({ clip: button }) })
    let accent = 0
    for (let i = 0; i < pixels.length; i += 3) {
      if (pixels[i] > 165 && pixels[i] - pixels[i + 2] > 60) accent++
    }
    assert.ok(accent > 15, "The download icon must be painted, even without hover")
    assert.equal(await slot.count(), 1)
  }
  await page.mouse.move(0, 0)
  await check()
  await action.hover()
  await page.mouse.move(0, 0)
  await page.evaluate(() => window.scrollBy(0, 92))
  await page.waitForTimeout(250)
  await check()
  await slot.evaluate(node => node.remove())
  await action.waitFor()
  await check()
  await action.click()
  await panel.locator("dialog").waitFor()
})

test("the export action survives a player replacement, theater layout and a host redraw", async t => {
  const { page, action } = await open(t, watch)
  await page.evaluate(() => {
    document.querySelector("#primary-inner").insertAdjacentHTML("beforeend", '<div id="below"></div>')
    document.querySelector("#movie_player").remove()
  })
  await page.waitForTimeout(350)
  assert.equal(await action.count(), 1)
  assert.ok(await action.isVisible())
  await page.evaluate(() => {
    document.querySelector("#player").hidden = true
    document.querySelector("ytd-watch-flexy").insertAdjacentHTML("afterbegin",
      '<div id="full-bleed"><div id="movie_player"><video></video></div></div>')
    document.querySelector("[data-still-reel=action]").remove()
  })
  await action.waitFor({ timeout: 1500 })
  assert.equal(await page.locator("[data-still-reel=action] + #below").count(), 1)
  await page.evaluate(() => {
    history.pushState({}, "", "/feed/subscriptions")
    document.dispatchEvent(new Event("yt-navigate-finish"))
  })
  await action.waitFor({ state: "detached" })
})

test("the export action returns to settings after the completed task is dismissed", async t => {
  const { page, action, panel } = await open(t, watch)
  await segmented(t, page.locator("video"), "full")
  await action.click()
  await save(t, page, panel)
  await action.click()
  await panel.locator("dialog button.primary").waitFor({ timeout: 1500 })
  assert.equal(await panel.locator("aside").count(), 0)
  assert.equal(await action.count(), 1)
})

for (const audio of [true, false]) test("X downloads an unloaded cover with " + (audio ? "sound" : "no audio") + " before playback", async t => {
  const { page, panel, action } = await open(t, timeline)
  const id = audio ? "641" : "642"
  const poster = "https://pbs.twimg.com/amplify_video_thumb/" + id + "/img/poster.jpg"
  const file = "https://video.twimg.com/amplify_video/" + id + "/vid/avc1/640x360/cold.mp4"
  const body = Buffer.from((await sample(t, { audio })).split(",")[1], "base64")
  await page.locator("#grid").evaluate((grid, { audio, poster }) => {
    window.playerChanges = []
    for (const event of ["play", "seeking", "ratechange"]) {
      document.addEventListener(event, () => window.playerChanges.push(event), true)
    }
    const slot = document.createElement(audio ? "img" : "video")
    if (audio) slot.src = poster
    else slot.poster = poster
    grid.replaceChildren(slot)
  }, { audio, poster })
  const seen = []
  await interceptX(t, request => {
    seen.push(request.url)
    return { body, headers: { "Content-Type": "video/mp4", "Content-Length": body.length } }
  })
  const origin = popupUrl.slice(0, -"/popup.html".length)
  await interceptMedia(t, { context, origin, settings: manager }, request => {
    seen.push(request.url)
    return { body: Buffer.from(JSON.stringify({ __typename: "Tweet", id_str: "123",
      video: { durationMs: 3000, poster, variants: [{ type: "video/mp4", src: file }] },
    })), headers: { "Content-Type": "application/json" } }
  }, "https://cdn.syndication.twimg.com/*", "downloads.js")
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  assert.deepEqual(seen, [])
  const { streams } = await save(t, page, panel)
  assert.deepEqual(streams.map(s => s.codec_name).sort(), audio ? ["aac", "h264"] : ["h264"])
  assert.equal(seen.length, 2)
  assert.equal(new URL(seen[0]).searchParams.get("id"), "123")
  assert.equal(seen[1], file)
  assert.deepEqual(await page.evaluate(() => window.playerChanges), [])
  assert.equal(await page.locator("video").count(), audio ? 0 : 1)
})

test("X uses the post's original file for a static cover without another metadata request", async t => {
  const { page, panel, action } = await open(t, timeline)
  const poster = "https://pbs.twimg.com/ext_tw_video_thumb/654/pu/img/portrait.jpg"
  const file = "https://video-s.twimg.com/ext_tw_video/654/pu/vid/avc1/360x640/movie.mp4"
  const body = Buffer.from((await sample(t, { portrait: true })).split(",")[1], "base64")
  await page.locator("#grid").evaluate((grid, poster) => {
    const cover = document.createElement("div")
    cover.style.backgroundImage = "url(" + poster + ")"
    grid.replaceChildren(cover)
  }, poster)
  await xPost(page, [{ type: "video", media_key: "7_654", video_info: {
    duration_millis: 3000, variants: [{ content_type: "video/mp4", url: file }],
  } }])
  const seen = []
  await interceptX(t, request => {
    seen.push(request.url)
    return { body, headers: { "Content-Type": "video/mp4", "Content-Length": body.length } }
  })
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  assert.deepEqual(seen, [])
  const { streams } = await save(t, page, panel)
  assert.deepEqual(seen, [file])
  assert.equal(await page.locator("video").count(), 0)
  assert.deepEqual(streams.filter(s => s.width).map(s => [s.width, s.height]), [[360, 640]])
})

test("an X cover with only an HLS address queues the complete movie without a player or embed lookup", async t => {
  const { page, panel, action } = await open(t, timeline)
  const root = "https://video.twimg.com/amplify_video/643/"
  const master = root + "pl/master.m3u8"
  const child = root + "pl/movie.m3u8"
  await page.locator("#grid").evaluate(grid => {
    grid.innerHTML = '<img src="https://pbs.twimg.com/amplify_video_thumb/643/img/cover.jpg">'
  })
  await xPost(page, [{ type: "video", id_str: "643", video_info: {
    variants: [{ content_type: "application/x-mpegURL", url: master }],
  } }])
  const data = mp4Pieces(Buffer.from((await sample(t, { audio: false, fragmented: true })).split(",")[1], "base64"))
  const files = new Map([
    [master, Buffer.from("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nmovie.m3u8")],
    [child, Buffer.from(["#EXTM3U", '#EXT-X-MAP:URI="../vid/init.mp4"',
      ...data.slice(1).flatMap((_, i) => ["#EXTINF:1,", "../vid/" + i + ".m4s"]), "#EXT-X-ENDLIST"].join("\n"))],
    ...data.map((part, i) => [root + "vid/" + (i ? i - 1 + ".m4s" : "init.mp4"), part]),
  ])
  const preflight = []
  const queued = []
  const respond = seen => ({ url }) => {
    seen.push(url)
    return { status: files.has(url) ? 200 : 404, body: files.get(url) ?? Buffer.alloc(0),
      headers: { "Content-Type": url.endsWith(".m3u8") ? "application/x-mpegURL" : "video/mp4" } }
  }
  await interceptX(t, respond(queued))
  const origin = popupUrl.slice(0, -"/popup.html".length)
  await interceptMedia(t, { context, origin, settings: manager }, respond(preflight), "https://*.twimg.com/*", "downloads.js")
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  assert.deepEqual([...preflight, ...queued], [])
  const { streams } = await save(t, page, panel)
  assert.deepEqual(preflight, [master, child])
  assert.deepEqual(queued, [...files.keys()])
  assert.equal(await page.locator("video").count(), 0)
  assert.deepEqual(streams.map(s => [s.width, s.height, Number(s.nb_frames)]), [[640, 360, 90]])
})

test("X uses a successful player worker response missing from the page's resource history", async t => {
  const { page, panel, action } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  await segmented(t, video, "stall")
  const file = "https://video-s.twimg.com/amplify_video/912/vid/avc1/640x360/movie.mp4?tag=29"
  const body = Buffer.from((await sample(t)).split(",")[1], "base64")
  const pattern = "https://video-s.twimg.com/amplify_video/912/**"
  const route = r => r.fulfill({ status: r.request().url() === file ? 206 : 403,
    body: Buffer.from("probe"), contentType: "video/mp4", headers: { "access-control-allow-origin": "*" } })
  await context.route(pattern, route)
  t.after(() => context.unroute(pattern, route))
  const result = await page.evaluate(async file => {
    const script = "onmessage=async ({data})=>{for(const url of data)postMessage((await fetch(url)).status)}"
    const address = URL.createObjectURL(new Blob([script], { type: "application/javascript" }))
    const worker = new Worker(address)
    try {
      const codes = await new Promise((resolve, reject) => {
        const seen = []
        worker.onmessage = e => { if (seen.push(e.data) === 2) resolve(seen) }
        worker.onerror = () => reject(Error("Worker request failed"))
        worker.postMessage([file, file + "&refused"])
      })
      return [codes, performance.getEntriesByName(file).length]
    } finally {
      worker.terminate()
      URL.revokeObjectURL(address)
    }
  }, file)
  assert.deepEqual(result, [[206, 403], 0])
  await video.evaluate(v => { v.poster = "https://pbs.twimg.com/amplify_video_thumb/912/img/p.jpg" })
  const seen = []
  await interceptX(t, request => {
    seen.push(request.url)
    return { body, headers: { "Content-Type": "video/mp4", "Content-Length": body.length } }
  })
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  assert.deepEqual(seen, [])
  const { streams } = await save(t, page, panel)
  assert.deepEqual(seen, [file])
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ["aac", "h264"])
  assert.equal(await checkPosition(video), 0)
})

test("X queues at 55% without a page URL and resolves the public video after the tab closes", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const [width, height, duration, prefix] = process.env.STILL_REEL_LONG_TEST === "1"
    ? [960, 720, 27.2, 15] : [480, 360, 3.6, 2]
  const data = Buffer.from((await sample(t, {
    fragmented: true, duration, size: width + "x" + height, audio: false,
  })).split(",")[1], "base64")
  const poster = "https://pbs.twimg.com/amplify_video_thumb/9358/img/poster.jpg"
  const file = "https://video-s.twimg.com/amplify_video/9358/vid/avc1/" + width + "x" + height + "/movie.mp4?tag=29"
  await video.evaluate((v, poster) => { v.poster = poster }, poster)
  await appendVideo(video, mp4Pieces(data).slice(0, 1 + prefix), duration, false)
  const seen = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  t.after(() => release())
  await interceptX(t, async request => {
    seen.push(request)
    if (request.url.startsWith("https://cdn.syndication.twimg.com/tweet-result?")) {
      await gate
      return { headers: { "Content-Type": "application/json" }, body: Buffer.from(JSON.stringify({
        id_str: "123", mediaDetails: [{ type: "video", media_url_https: poster,
          video_info: { variants: [{ url: file, content_type: "video/mp4" }] } }],
      })) }
    }
    if (request.url !== file) return { status: 404, body: Buffer.alloc(0), headers: {} }
    return { body: data, headers: { "Content-Type": "video/mp4", "Content-Length": data.length } }
  })
  const before = new Set(await readdir(downloads, { recursive: true }))
  const existing = new Set((await tasks(manager)).map(t => t.key))
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  await choose(panel, "resolution", height + "p")
  await panel.getByText("55%", { exact: true }).waitFor()
  assert.deepEqual(seen, [])
  await panel.locator("button.primary").click()
  await panel.locator("section[data-stage], [role=alert]").first().waitFor()
  assert.deepEqual(await panel.locator("[role=alert]").allTextContents(), [])
  assert.deepEqual(await video.evaluate(v => [v.paused, v.currentTime, v.changes]), [true, 0, []])
  await page.close()
  release()
  const finished = await waitForTask(manager, row => !existing.has(row.key) && row.site === "x" &&
    ["completed", "failed"].includes(row.stage), 30_000)
  assert.equal(finished.stage, "completed", JSON.stringify({ finished, seen }))
  assert.equal(seen.length, 2)
  assert.equal(new URL(seen[0].url).searchParams.get("id"), "123")
  assert.equal(seen[1].url, file)
  assert.equal(seen.some(r => Object.keys(r.headers).some(h => /^(?:cookie|referer|authorization)$/i.test(h))), false)
  const paths = (await readdir(downloads, { recursive: true })).filter(p => !before.has(p) && p.endsWith(".mp4"))
  assert.equal(paths.length, 1)
  const { streams } = await probe(t, await readFile(join(downloads, paths[0])))
  assert.deepEqual(streams.map(s => [s.width, s.height, Number(s.nb_frames)]), [[width, height, duration * 30]])
  assert.ok(Math.abs(Number(streams[0].duration) - duration) < 0.05)
})

test("X recovers a partial silent video after the resource timing buffer fills, without a post response", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const long = process.env.STILL_REEL_LONG_TEST === "1"
  const [width, height, duration, prefix] = long ? [1440, 1080, 27.2, 21] : [480, 360, 3, 2]
  const size = width + "x" + height
  const root = "https://video.twimg.com/amplify_video/9359/"
  const address = root + "pl/main.m3u8?tag=16"
  const pieces = mp4Pieces(Buffer.from((await sample(t, {
    fragmented: true, duration, size, audio: false,
  })).split(",")[1], "base64"))
  const variant = "pl/avc1/" + size + "/video.m3u8"
  const data = "/amplify_video/9359/vid/avc1/" + size + "/"
  const files = new Map([
    [address, Buffer.from("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=" + size + "\n" +
      "/amplify_video/9359/" + variant + "\n")],
    [root + variant, Buffer.from([
      "#EXTM3U", "#EXT-X-TARGETDURATION:1", '#EXT-X-MAP:URI="' + data + 'init.mp4"',
      ...pieces.slice(1).flatMap((_, i) => ["#EXTINF:" + Math.min(1, duration - i) + ",", data + i + ".m4s"]),
      "#EXT-X-ENDLIST",
    ].join("\n"))],
    ...pieces.map((part, i) => ["https://video.twimg.com" + data + (i ? i - 1 + ".m4s" : "init.mp4"), part]),
  ])
  // A detail page may have no time link. Only the poster identifies the
  // player, and the global Resource Timing history predates its playlist.
  const pageRequests = []
  await page.route("https://video.twimg.com/**", route => {
    const url = route.request().url()
    pageRequests.push(url)
    return route.fulfill({ body: files.get(url) ?? Buffer.alloc(1),
      contentType: "application/x-mpegURL", headers: { "access-control-allow-origin": "*" } })
  })
  const retained = await page.evaluate(async address => {
    performance.clearResourceTimings()
    performance.setResourceTimingBufferSize(1)
    for (const url of [address.replace("/9359/", "/777/"), address]) await (await fetch(url)).text()
    return performance.getEntriesByType("resource").map(e => e.name)
  }, address)
  assert.deepEqual(retained, [address.replace("/9359/", "/777/")])
  // Attach the poster after the playlist arrived, as on a prefetched card.
  await video.evaluate(v => {
    v.closest("article").querySelector("time").remove()
    v.poster = "https://pbs.twimg.com/amplify_video_thumb/9359/img/poster.jpg"
  })
  await appendVideo(video, pieces.slice(0, 1 + prefix), duration, false)
  const seen = []
  await interceptX(t, ({ url }) => {
    seen.push(url)
    const body = files.get(url)
    return { status: body ? 200 : 404, body: body ?? Buffer.alloc(0),
      headers: { "Content-Type": url.includes(".m3u8") ? "application/x-mpegURL" : "video/mp4" } }
  })
  const before = new Set(await readdir(downloads, { recursive: true }))
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  await choose(panel, "resolution", height + "p")
  await panel.getByText(long ? "77%" : "66%", { exact: true }).waitFor()
  assert.deepEqual(seen, [])
  const existing = new Set((await tasks(manager)).map(t => t.key))
  await panel.locator("button.primary").click()
  await panel.locator("section[data-stage], [role=alert]").first().waitFor()
  assert.deepEqual(await panel.locator("[role=alert]").allTextContents(), [])
  assert.deepEqual(await video.evaluate(v => [v.paused, v.currentTime, v.changes]), [true, 0, []])
  assert.equal(pageRequests.length, 2)
  await page.close()
  const finished = await waitForTask(manager, row => !existing.has(row.key) && row.site === "x" &&
    !row.audio && row.quality === height && ["completed", "failed"].includes(row.stage), 30_000)
  assert.equal(finished.stage, "completed", JSON.stringify({ finished, seen }))
  assert.equal(finished.sourceUrl, "https://x.com/example/status/123")
  assert.deepEqual(seen, [...files.keys()])
  const paths = (await readdir(downloads, { recursive: true })).filter(p => !before.has(p) && p.endsWith(".mp4"))
  assert.equal(paths.length, 1)
  const { streams } = await probe(t, await readFile(join(downloads, paths[0])))
  assert.deepEqual(streams.map(s => [s.width, s.height, Number(s.nb_frames)]), [[width, height, Math.round(duration * 30)]])
  assert.ok(Math.abs(Number(streams[0].duration) - duration) < 0.05)
})

test("X resumes a playlist on another rendition after the post closes, with no repeated frames", async t => {
  const { page, action, panel } = await open(t, timeline)
  await page.locator("video").last().evaluate(v => v.remove())
  const video = page.locator("video")
  const { parts, count, duration } = adaptiveParts()
  await appendVideo(video, parts.slice(0, 2), duration, false)
  const root = "https://video.twimg.com/ext_tw_video/921/pu/pl/"
  const playlist = (prefix, n) => Buffer.from([
    "#EXTM3U", "#EXT-X-TARGETDURATION:1", "#EXT-X-MEDIA-SEQUENCE:" + n,
    '#EXT-X-MAP:URI="' + prefix + '.mp4"',
    ...[1, 1, 1, 0.2].flatMap((d, i) => ["#EXTINF:" + d + ",", prefix + i + ".m4s"]),
    "#EXT-X-ENDLIST",
  ].join("\n"))
  const files = new Map([
    ["index.m3u8", Buffer.from("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=480x360\nlo.m3u8\n" +
      "#EXT-X-STREAM-INF:BANDWIDTH=1300000,RESOLUTION=960x720\nhi.m3u8\n")],
    ["lo.m3u8", playlist("lo", 42)], ["hi.m3u8", playlist("hi", 1)],
    ["lo.mp4", parts[0]], ["lo0.m4s", parts[1]], ["hi.mp4", parts[2]],
    ["hi1.m4s", parts[3]], ["hi2.m4s", parts[4]], ["hi3.m4s", parts[5]],
  ])
  const seen = []
  let allow
  const gate = new Promise(resolve => { allow = resolve })
  t.after(allow)
  await interceptX(t, async ({ url }) => {
    const name = url.slice(root.length)
    seen.push(name)
    if (name === "lo1.m4s") await gate
    const body = files.get(name)
    if (!body) return { status: name === "lo1.m4s" ? 403 : 404, body: Buffer.alloc(0), headers: {} }
    return { body, headers: { "Content-Type": name.endsWith("m3u8") ? "application/x-mpegURL" : "video/mp4" } }
  })
  await xPost(page, [{ type: "video", id_str: "921", video_info: {
    variants: [{ url: root + "index.m3u8", content_type: "application/x-mpegURL" }],
  } }])
  const previous = new Set(await readdir(downloads, { recursive: true }))
  await action.click()
  await language(panel, en)
  await choose(panel, "format", en.formats.mp4)
  await panel.locator("button.primary").click()
  const job = await waitForTask(manager, item => item.mode === "x" && item.stage === "reading" && item.end === 1)
  assert.deepEqual(await video.evaluate(v => [v.paused, v.currentTime, v.changes]), [true, 0, []])
  await page.close()
  allow()
  const finished = await waitForTask(manager, t => t.key === job.key && ["completed", "failed"].includes(t.stage), 18_000)
  assert.equal(finished.stage, "completed", JSON.stringify({ finished, seen }))
  assert.deepEqual(seen, ["index.m3u8", "lo.m3u8", "lo.mp4", "lo0.m4s", "lo1.m4s",
    "hi.m3u8", "hi.mp4", "hi1.m4s", "hi2.m4s", "hi3.m4s"])
  const paths = (await readdir(downloads, { recursive: true })).filter(p => !previous.has(p) && p.endsWith(".mp4"))
  assert.equal(paths.length, 1)
  const { streams } = await probe(t, await readFile(join(downloads, paths[0])))
  assert.deepEqual(streams.map(s => [s.width, s.height, Number(s.nb_frames)]), [[480, 360, count]])
  assert.ok(Math.abs(Number(streams[0].duration) - duration) < 0.05)
})

test("an X batch submits both partial clips once and does not seek or play either video", async t => {
  const { page, action, panel } = await open(t, timeline)
  const videos = page.locator("video")
  await segmented(t, videos.first(), "stall")
  await segmented(t, videos.last(), "load")
  const ids = ["811", "812"]
  const urls = ids.map(id => "https://video.twimg.com/amplify_video/" + id + "/vid/640x360/clip.mp4")
  const seen = []
  const body = Buffer.from((await sample(t)).split(",")[1], "base64")
  await interceptX(t, request => {
    seen.push(request.url)
    return { body, headers: { "Content-Type": "video/mp4", "Content-Length": body.length } }
  })
  await xPost(page, ids.map((id, i) => ({ type: "video", media_key: "13_" + id, video_info: {
    variants: [{ url: urls[i], content_type: "video/mp4" }],
  } })), true, "entities")
  await language(panel, zh)
  const previous = new Set((await tasks(manager)).map(item => item.key))
  await action.click()
  assert.equal(await panel.locator(".media-options [aria-pressed=true]").innerText(), zh.batch.download.replace("{count}", "2"))
  await panel.getByRole("button", { name: zh.download, exact: true }).click()
  await panel.locator("aside[role=status]").waitFor()
  const pending = (await tasks(manager)).filter(t => t.site === "x" && !previous.has(t.key))
  assert.equal(pending.length, 2)
  for (const job of pending) await waitForTask(manager, item => item.key === job.key && item.stage === "completed")
  assert.deepEqual(seen, urls)
  assert.equal(await checkPosition(videos.first()), 0)
  assert.equal(await checkPosition(videos.last()), 0)
  await language(panel, en)
})
