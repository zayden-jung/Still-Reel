import assert from "node:assert/strict"

export async function tasks(page, op = "list", key) {
  const result = await page.evaluate(({ op, key }) => chrome.runtime.sendMessage({
    type: "still-reel:manage", op, key,
  }), { op, key })
  assert.ok(Array.isArray(result?.items), "Missing download queue")
  return result.items
}

export async function waitForTask(page, test, timeout = 10_000) {
  const deadline = Date.now() + timeout
  let list
  do {
    list = await tasks(page)
    const result = list.find(test)
    if (result) return result
    await page.waitForTimeout(120)
  } while (Date.now() < deadline)
  assert.fail("Unexpected queue state " + JSON.stringify(list))
}

// Intercept the extension's own offscreen requests before any external fetch.
// Test data comes from synthetic local files. The media page never plays.
export async function interceptMedia(t, setup, reply, urlPattern = "https://*.googlevideo.com/*", targetFile = "index-blob.html") {
  const { context, origin, settings } = setup
  await settings.evaluate(() => navigator.locks.request("still-reel:document", async () => {
    if (!await chrome.offscreen.hasDocument()) await chrome.offscreen.createDocument({
      url: "index-blob.html", reasons: ["BLOBS"], justification: "Local integration test",
    })
  }))
  const cdp = await context.browser().newBrowserCDPSession()
  t.after(() => cdp.detach().catch(() => {}))
  const { targetInfos } = await cdp.send("Target.getTargets")
  const target = targetInfos.find(t => t.url === origin + "/" + targetFile)
  assert.ok(target)
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId })
  let next = 0
  const pending = new Map()
  function command(method, params) {
    const id = ++next
    const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    void cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) })
      .catch(error => pending.get(id)?.reject(error))
    return result
  }
  cdp.on("Target.receivedMessageFromTarget", event => {
    if (event.sessionId !== sessionId) return
    const message = JSON.parse(event.message)
    if (message.id) {
      if (message.error) pending.get(message.id)?.reject(Error(message.error.message))
      else pending.get(message.id)?.resolve(message.result)
      pending.delete(message.id)
    } else if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params
      void Promise.resolve(reply(request)).then(res => command("Fetch.fulfillRequest", {
        requestId, responseCode: res.status ?? 200, body: res.body.toString("base64"),
        responseHeaders: Object.entries(res.headers).map(([name, value]) => ({ name, value: String(value) })),
      })).catch(() => {})
    }
  })
  await command("Fetch.enable", { patterns: [{ urlPattern }] })
}
