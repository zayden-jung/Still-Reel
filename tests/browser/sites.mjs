import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { build } from "esbuild"
import { chromium } from "./offline-chrome.mjs"

let browser
let page
before(async () => {
  const bundle = await build({
    entryPoints: ["extension/sites/index.ts"],
    bundle: true, write: false, format: "iife", globalName: "sites",
  })
  browser = await chromium.launch({ channel: "chrome" })
  page = await browser.newPage()
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }))
  await page.goto("https://fixture.test/watch?v=first")
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
})
after(async () => browser?.close())

test("a watch source only reads quality levels and expires on same-tab navigation", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = '<div id="primary-inner"><div id="player"><div id="movie_player"><video></video></div></div></div>'
    let request
    document.addEventListener("still-reel:quality", event => {
      request = event.detail
      document.dispatchEvent(new CustomEvent("still-reel:levels", { detail: '["hd1080","medium","auto"]' }))
    })
    const [place] = sites.findYouTube(document)
    const source = place.sourceFor(0)
    history.pushState({}, "", "/watch?v=second")
    return [place.anchor.id, source.available, request, source.isCurrent(), sites.findYouTube(document)[0].id]
  })
  assert.deepEqual(result, ["player", [1080, 360], null, false, "second"])
})

test("publisher handles belong to the current watch page or post, never a quoted post or mention", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = '<div id="primary-inner"><div id="player"><div id="movie_player"><video></video></div></div></div>' +
      '<ytd-watch-metadata><div id="owner"><div id="channel-name"><a href="/@%E5%B0%8F%E6%A0%91">Tree</a></div></div></ytd-watch-metadata>' +
      '<a href="/@viewer">Viewer</a>'
    const handle = sites.findYouTube(document)[0].account
    document.querySelector("#owner a").href = "/channel/xyz"
    const display = sites.findYouTube(document)[0].account
    document.body.innerHTML =
      '<article><div data-testid="tweetText"><a href="/other/status/1">@Other</a></div>' +
      '<video></video><article><video></video><a href="/quoted/status/2"><time></time></a></article>' +
      '<a href="/author_1/status/3"><time></time></a></article>' +
      '<article><div data-testid="User-Name"><a href="/someone">Someone</a></div><video></video></article>' +
      '<article><video></video></article>'
    return [handle, display, sites.findPosts(document).map(place => [place.id, place.account ?? null])]
  })
  assert.deepEqual(result, ["\u5c0f\u6811", "Tree", [["3", "author_1"], ["2", "quoted"], ["", "someone"], ["", null]]])
})

test("YouTube publication dates ignore metadata left over from the previous watch page", async () => {
  const dates = await page.evaluate(() => {
    document.body.innerHTML = '<div id="primary-inner"><div id="player"></div></div>' +
      '<meta itemprop="videoId"><meta itemprop="datePublished" content="2023-08-01">'
    document.querySelector('meta[itemprop="videoId"]').content = new URL(location.href).searchParams.get("v")
    const first = sites.findYouTube(document)[0].publishedAt
    history.pushState({}, "", "/watch?v=next")
    return [first, sites.findYouTube(document)[0].publishedAt ?? null]
  })
  assert.deepEqual(dates, ["2023-08-01", null])
})

test("the X adapter groups a media grid and ignores text posts, including recycled rows", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article>text</article>
      <article>
        <div data-testid="tweetText">Sample</div>
        <div id="group">
          <div role="group" aria-label="1"><video></video></div>
          <div role="group" aria-label="2"><video id="second"></video></div>
        </div>
        <a href="/author/status/123"><time></time></a>
      </article>`
    const places = sites.findPosts(document)
    const src = places[0].sourceFor(1)
    const valid = src.isCurrent()
    document.querySelector("a").href = "/author/status/456"
    return [places.length, places[0].anchor.id, src.video.id, valid, src.isCurrent()]
  })
  assert.deepEqual(result, [1, "group", "second", true, false])
})

test("retry resolves a lazy X player while a captured source keeps its identity", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = '<article><div data-testid="videoPlayer"></div></article>'
    const [place] = sites.findPosts(document)
    const initial = place.sourceFor(0)
    place.anchor.innerHTML = "<video></video>"
    const original = place.sourceFor(0)
    place.anchor.innerHTML = '<video id="replacement"></video>'
    return [Boolean(initial), original.isCurrent(), place.sourceFor(0).video.id]
  })
  assert.deepEqual(result, [false, false, "replacement"])
})

test("X keeps the action outside a clipped player when its control bar or video links change", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article>
        <div data-testid="tweetText">Clip</div>
        <div id="media">
          <div data-testid="videoPlayer" style="overflow:hidden;height:180px">
            <div data-testid="videoComponent"><video></video></div>
            <div id="controls" role="group" aria-label="Playback"></div>
          </div>
        </div>
        <div><a href="/author/status/123"><time>Now</time></a></div>
      </article>`
    const anchor = () => sites.findPosts(document)[0].anchor.id
    const first = anchor()
    document.querySelector("#controls").outerHTML = '<a href="/author/status/123/video/1">Video</a>'
    const second = anchor()
    document.querySelector('a[href*="/video/"]').remove()
    return [first, second, anchor()]
  })
  assert.deepEqual(result, ["media", "media", "media"])
})

test("X recognizes video covers before hover without matching avatars, still photos or a nested post twice", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article><img src="https://pbs.twimg.com/profile_images/avatar.png"></article>
      <article><img src="https://other.test/ext_tw_video_thumb/1/cover.jpg"></article>
      <article><a href="/author/status/11"><time></time></a>
        <article><img src="https://pbs.twimg.com/ext_tw_video_thumb/3/pu/img/one.jpg">
          <a href="/author/status/22"><time></time></a></article>
      </article>
      <article><img src="https://pbs.twimg.com/amplify_video_thumb/4/img/two.jpg">
        <a href="/author/status/33"><time></time></a></article>
      <article><div style="background-image:url(https://pbs.twimg.com/tweet_video_thumb/three.jpg)"></div>
        <a href="/author/status/38"><time></time></a></article>
      <article><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/still.jpg"></div>
        <a href="/author/status/44"><time></time></a></article>`
    return sites.findPosts(document).map(post => [post.id, post.photos.length, !!post.sourceFor(0)])
  })
  assert.deepEqual(result, [["22", 0, false], ["33", 0, false], ["38", 0, false], ["44", 1, false]])
})

test("X keeps covers next to mounted players in order and refuses reused or ambiguous slots", async () => {
  const result = await page.evaluate(() => {
    const poster = id => "https://pbs.twimg.com/amplify_video_thumb/" + id + "/img/poster.jpg"
    document.body.innerHTML = `
      <article><a href="/example/status/712"><time></time></a>
        <div style="background-image:url(${poster(11)})"><img src="${poster(11)}"></div>
        <div data-testid="videoPlayer"><img src="${poster(22)}"><video poster="${poster(22)}"></video></div>
        <div data-testid="videoPlayer"><img src="${poster(33)}"><img src="${poster(44)}"></div>
      </article>`
    const [post] = sites.findPosts(document)
    const covers = post.videos.map((_, index) => post.coverFor(index)?.media ?? null)
    const live = post.videos.map((_, index) => !!post.sourceFor(index))
    document.querySelector("a").href = "/example/status/713"
    return [covers, live, !!post.coverFor(0)]
  })
  assert.deepEqual(result, [["11", "22", null], [false, true, false], false])
})

test("an X video slot survives player teardown but never follows a recycled post", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article>
        <div><a href="/author/status/123"><time>Now</time></a></div>
        <div id="media"><video></video></div>
        <div role="group"><button data-testid="reply"></button></div>
      </article>`
    const [first] = sites.findPosts(document)
    const old = first.sourceFor(0)
    const row = document.querySelector("#media")
    row.replaceChildren()
    const [idle] = sites.findPosts(document)
    const unloaded = !old.isCurrent() && !first.sourceFor(0)
    row.innerHTML = '<video id="next"></video>'
    const resumed = idle?.sourceFor(0)?.video.id
    document.querySelector("a").href = "/other/status/456"
    const stale = first.sourceFor(0)
    row.replaceChildren()
    return [idle?.anchor === row, unloaded, resumed, !!stale, sites.findPosts(document).length]
  })
  assert.deepEqual(result, [true, true, "next", false, 0])
})

test("X photo discovery excludes avatars, video posters and stale images on recycled posts", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article><img src="https://pbs.twimg.com/profile_images/avatar.png"></article>
      <article>
        <div data-testid="tweetText">Flowers</div>
        <div id="photos">
          <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/one.jpg"></div>
          <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/two.jpg"></div>
        </div>
        <a href="/author/status/123"><time></time></a>
      </article>
      <article><div data-testid="videoPlayer"><div data-testid="tweetPhoto">
        <img src="https://pbs.twimg.com/media/poster.jpg">
      </div></div></article>`
    const posts = sites.findPosts(document)
    const picture = posts[0].photos[1]
    const valid = picture.isCurrent()
    document.querySelector("a").href = "/author/status/456"
    return [posts.length, posts[0].anchor.id, posts[0].photos.length, picture.title, valid,
      picture.isCurrent(), posts[1].photos.length]
  })
  assert.deepEqual(result, [2, "photos", 2, "Flowers · 2", true, false, 0])
})

test("X reserves empty video slots in mixed posts and rejects players moved into a different post", async () => {
  const result = await page.evaluate(() => {
    document.body.innerHTML = `
      <article><div data-testid="tweetText">Mixed</div>
        <div><div data-testid="videoPlayer"><div id="slot" data-testid="videoComponent"></div></div>
          <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/one.jpg"></div></div>
        <a href="/local/status/17"><time>Now</time></a>
      </article>`
    const [place] = sites.findPosts(document)
    const empty = !place.sourceFor(0)
    document.querySelector("#slot").innerHTML = '<video id="loaded"></video>'
    const clip = place.sourceFor(0)
    document.querySelector("a").href = "/local/status/18"
    return [place.videos.length, place.photos.length, empty, clip.video.id, clip.title, clip.isCurrent(), !!place.sourceFor(0)]
  })
  assert.deepEqual(result, [1, 1, true, "loaded", "Mixed", false, false])
})
