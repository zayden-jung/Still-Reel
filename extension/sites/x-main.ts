import { identifier, receiveVariants, rememberVideos, requestVariants, type PostVideos } from "./x-variants"

// Observe only X's own post responses. Never issue a GraphQL request, look
// at request headers or replace the response consumed by the page.
const posts: PostVideos = new Map()
const endpoint = /^https:\/\/(?:(?:www|api)\.)?(?:x|twitter)\.com\/(?:i\/api\/)?graphql\/[\w-]+\/(?:TweetDetail|TweetResultByRestId|HomeTimeline|HomeLatestTimeline|UserTweets|UserTweetsAndReplies|UserMedia|SearchTimeline|Bookmarks|Likes|ListLatestTweetsTimeline)(?:\?|$)/

const send = XMLHttpRequest.prototype.send
XMLHttpRequest.prototype.send = function (body) {
  this.addEventListener("loadend", function () {
    if (this.status !== 200 || !endpoint.test(this.responseURL)) return
    try {
      if (this.responseType === "json") rememberVideos(this.response, posts)
      else if (!this.responseType || this.responseType === "text") rememberVideos(JSON.parse(this.responseText), posts)
    } catch { /* A non-JSON response supplies no renditions. */ }
  }, { once: true })
  return send.call(this, body)
}

const original = window.fetch
window.fetch = function (...args) {
  const pending = original.apply(this, args)
  void pending.then(async response => {
    if (response.status === 200 && endpoint.test(response.url)) rememberVideos(await response.clone().json(), posts)
  }).catch(() => {})
  return pending
}

document.addEventListener(requestVariants, event => {
  const post = (event as CustomEvent).detail
  if (!identifier(post)) return
  const clips = posts.get(post)
  if (clips) document.dispatchEvent(new CustomEvent(receiveVariants, { detail: JSON.stringify({ post, clips }) }))
})
