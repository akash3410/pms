import { describe, expect, it, vi } from "vitest"

import {
  attachmentUrl,
  downloadAllSequential,
  type DownloadItem,
} from "./downloads"

const ITEMS: DownloadItem[] = [
  { url: "/api/v1/orders/1/images/a/generated-image/", filename: "ORD-1-1-generated" },
  { url: "/api/v1/orders/1/images/b/generated-image/", filename: "ORD-1-2-generated" },
  { url: "/api/v1/orders/1/images/c/generated-image/", filename: "ORD-1-3-generated" },
]

describe("attachmentUrl", () => {
  it("adds download=1 and respects an existing query string", () => {
    expect(attachmentUrl("/a/b/")).toBe("/a/b/?download=1")
    expect(attachmentUrl("/a/b/?x=1")).toBe("/a/b/?x=1&download=1")
  })
})

describe("downloadAllSequential", () => {
  it("downloads every file individually, in order, as attachments", async () => {
    const calls: string[] = []
    const download = vi.fn(async (url: string) => {
      calls.push(url)
    })
    const progress: number[] = []

    const outcome = await downloadAllSequential(ITEMS, {
      download,
      delayMs: 0,
      sleep: async () => undefined,
      onProgress: (done) => progress.push(done),
    })

    expect(outcome).toEqual({ total: 3, succeeded: 3, failures: [] })
    expect(calls).toEqual(ITEMS.map((item) => `${item.url}?download=1`))
    expect(progress).toEqual([1, 2, 3])
    // One call per file: never a ZIP or a combined request.
    expect(download).toHaveBeenCalledTimes(3)
  })

  it("continues after a failure and reports exactly which files failed", async () => {
    const download = vi.fn(async (url: string) => {
      if (url.includes("/images/b/")) throw new Error("403 Forbidden")
    })

    const outcome = await downloadAllSequential(ITEMS, {
      download,
      sleep: async () => undefined,
    })

    expect(outcome.succeeded).toBe(2)
    expect(outcome.failures).toEqual([
      { filename: "ORD-1-2-generated", message: "403 Forbidden" },
    ])
    expect(download).toHaveBeenCalledTimes(3)
  })

  it("stops when the caller aborts", async () => {
    const controller = new AbortController()
    const download = vi.fn(async () => {
      controller.abort()
    })

    const outcome = await downloadAllSequential(ITEMS, {
      download,
      signal: controller.signal,
      sleep: async () => undefined,
    })

    expect(outcome.succeeded).toBe(1)
    expect(download).toHaveBeenCalledTimes(1)
  })
})
