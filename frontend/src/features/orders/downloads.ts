/**
 * Sequential authenticated media downloads.
 *
 * Browsers throttle or block bursts of simultaneous downloads, so "Download all"
 * fetches and saves one file at a time with a short pause between them. Every
 * file is a separate download (never a ZIP), and a failure of one file never
 * aborts the rest — the caller gets the exact list of failures.
 */
import i18n from "@/i18n"
import { downloadMedia } from "@/lib/api/client"

export interface DownloadItem {
  /** Permission-checked media URL (adds `?download=1` internally if needed). */
  url: string
  /** Base filename used when the server's disposition header is unreadable. */
  filename: string
}

export interface DownloadFailure {
  filename: string
  message: string
}

export interface DownloadOutcome {
  total: number
  succeeded: number
  failures: DownloadFailure[]
}

export type MediaDownloader = (url: string, baseName: string) => Promise<void>

/** Appends `download=1` so the API answers with an attachment. */
export function attachmentUrl(url: string): string {
  const separator = url.includes("?") ? "&" : "?"
  return `${url}${separator}download=1`
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms))

export async function downloadAllSequential(
  items: readonly DownloadItem[],
  options: {
    download?: MediaDownloader
    /** Pause between files, letting each browser download start. */
    delayMs?: number
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<DownloadOutcome> {
  const download = options.download ?? downloadMedia
  const delayMs = options.delayMs ?? 300
  const sleep = options.sleep ?? defaultSleep
  const failures: DownloadFailure[] = []
  let succeeded = 0

  for (const [index, item] of items.entries()) {
    if (options.signal?.aborted) break
    try {
      await download(attachmentUrl(item.url), item.filename)
      succeeded += 1
    } catch (error) {
      failures.push({
        filename: item.filename,
        message: error instanceof Error ? error.message : i18n.t("common:errors.downloadFailed"),
      })
    }
    options.onProgress?.(index + 1, items.length)
    if (index < items.length - 1) await sleep(delayMs)
  }

  return { total: items.length, succeeded, failures }
}
