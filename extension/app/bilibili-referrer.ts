const ruleId = 1
let enabled: boolean | undefined

// An offscreen request has no tab to supply the original page's Referer.
// Preserve only the source origin on our own background media requests.
// No match for site traffic, ordinary tabs, an API request or another extension.
export async function setBiliReferrer(active: boolean) {
  if (enabled === active) return
  const api = chrome.declarativeNetRequest
  const rule: chrome.declarativeNetRequest.Rule = {
    id: ruleId,
    condition: {
      initiatorDomains: [chrome.runtime.id],
      requestDomains: ["bilivideo.com", "bilivideo.cn", "upos-hz-mirrorakam.akamaized.net"],
      urlFilter: "/upgcxcode/",
      resourceTypes: ["xmlhttprequest"],
      tabIds: [chrome.tabs.TAB_ID_NONE],
    },
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "Referer", operation: "set", value: "https://www.bilibili.com/" }],
    },
  }
  await api.updateSessionRules({ removeRuleIds: [ruleId], addRules: active ? [rule] : [] })
  enabled = active
}
