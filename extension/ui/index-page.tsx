import { FileJson, FolderOpen, RefreshCw } from "lucide-react"
import { useEffect, useState } from "react"
import { useLanguage } from "./language"

type Status = { path: string; count: number; error: boolean }
type Props = {
  watch: (update: (data: Status) => void) => () => void
  addFiles: () => Promise<number | null>
  rebuild: () => Promise<void>
}

export function IndexPage({ watch, addFiles, rebuild }: Props) {
  const { t } = useLanguage()
  const words = t.library
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<number | "rebuilt" | "wrongFolder" | "error" | null>(null)
  useEffect(() => watch(setStatus), [watch])
  useEffect(() => {
    document.title = t.brand + " · " + words.title
    document.documentElement.lang = t.locale
  }, [t, words])

  async function run(importing: boolean) {
    setBusy(true)
    setResult(null)
    try {
      if (importing) {
        setResult(await addFiles() ?? "wrongFolder")
      } else {
        await rebuild()
        setResult("rebuilt")
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setResult("error")
    } finally {
      setBusy(false)
    }
  }

  const message = typeof result === "number"
    ? (result ? words.added.replace("{count}", String(result)) : words.noNew)
    : result && words[result]
  return (
    <main className="index-page">
      <h1 className="mt-7 mb-2 text-[24px] font-semibold">{words.title}</h1>
      <p className="text-muted">{words.summary}</p>
      {status && (
        <div className="index-file my-5 flex flex-wrap items-center gap-3">
          <FileJson className="text-accent" size={22} />
          <div className="grow">
            <div className="font-semibold">{status.path}</div>
            <div className="text-[13px] text-muted">{words.count.replace("{count}", String(status.count))}</div>
          </div>
          <button className="trigger" type="button" onClick={() => void run(false)} disabled={busy}>
            <RefreshCw size={14} />{words.rebuild}
          </button>
        </div>
      )}
      <h2 className="mb-1 text-[16px] font-semibold">{words.older}</h2>
      <p className="text-muted">{words.hint}</p>
      <button type="button" className="primary mt-4" disabled={busy} onClick={() => void run(true)}>
        <FolderOpen size={17} />{words.choose}
      </button>
      <div className="mt-3 text-[13px]" role="status">
        {busy ? words.working : message}
      </div>
      {status?.error && !busy && <p className="text-accent" role="alert">{words.failed}</p>}
    </main>
  )
}
