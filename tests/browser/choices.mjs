import assert from "node:assert/strict"

export const field = (panel, key) => panel.locator("[data-choice=" + key + "]")

export async function choose(panel, key, label) {
  const control = field(panel, key)
  await control.click()
  const dialog = panel.locator(".option-dialog")
  await dialog.getByText(label, { exact: true }).click()
  await dialog.waitFor({ state: "detached" })
  assert.equal(await control.locator(".video-selection").innerText(), label)
}
