import type { Selection } from "../exporter"
import type { Action, Clip, Fragment, Progress, TaskInfo } from "../resume"
import type { TransferPlan } from "../transfer"
import type { Preferences } from "../preferences"

export const channel = "still-reel:download"
export const manage = "still-reel:manage"
export type Management = { op: "open" | "list" } | { op: Action; key: string }
export type Listing = { items?: TaskInfo[]; error?: boolean }

export type Start = {
  op: "start"
  clip: Clip
  title: string
  account?: string
  publishedAt?: string
  selection: Selection
  seed: Fragment[]
  plan?: TransferPlan
  probe: Blob
}
export type Cover = Pick<Start, "title" | "account" | "publishedAt" | "probe"> & {
  op: "cover"
  available?: import("../xmedia").XMedia
  quality: Preferences["videoQuality"]
  format: Selection["format"]
  preset?: Selection["preset"]
  audio: boolean
}
export type Command = { op: "status"; selection: Selection } | Start | { op: "active" } |
  { op: "current" | "manager"; key: string }
export type Reply = {
  error?: import("../i18n").Failure
  status?: Progress
  current?: TaskInfo
  key?: string
  duplicate?: boolean
}

export async function send(command: Command | Cover, item?: string): Promise<Reply> {
  return await chrome.runtime.sendMessage({ type: channel, ...command, item }) ?? { error: "backgroundStopped" }
}
