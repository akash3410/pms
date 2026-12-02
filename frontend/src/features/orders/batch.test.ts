import { describe, expect, it } from "vitest"

import {
  MAX_BATCH_IMAGES,
  ORDER_NUMBER_MAX_LENGTH,
  draftOrderNumber,
  imageFileError,
  validateBatchOrderNumbers,
} from "./batch"

describe("draftOrderNumber", () => {
  it("keeps the entered number for the first image", () => {
    expect(draftOrderNumber("ORD-2026-0001", 0)).toBe("ORD-2026-0001")
  })

  it("suffixes later images", () => {
    expect(draftOrderNumber("ORD-2026-0001", 1)).toBe("ORD-2026-0001-2")
    expect(draftOrderNumber("ORD-2026-0001", 2)).toBe("ORD-2026-0001-3")
  })

  it("trims the base and never exceeds the backend limit", () => {
    const base = "A".repeat(ORDER_NUMBER_MAX_LENGTH)
    const derived = draftOrderNumber(`${base}  `, 9)
    expect(derived).toHaveLength(ORDER_NUMBER_MAX_LENGTH)
    expect(derived.endsWith("-10")).toBe(true)
    expect(ORDER_NUMBER_MAX_LENGTH).toBeGreaterThan(MAX_BATCH_IMAGES)
  })

  it("returns nothing when no base number is entered yet", () => {
    expect(draftOrderNumber("   ", 0)).toBe("")
    expect(draftOrderNumber("   ", 3)).toBe("")
  })
})

describe("validateBatchOrderNumbers", () => {
  it("accepts a clean batch", () => {
    expect(validateBatchOrderNumbers(["ORD-1", "ORD-1-2", "ORD-1-3"])).toEqual({})
  })

  it("rejects empty, malformed and over-long numbers", () => {
    const issues = validateBatchOrderNumbers([
      "",
      "-LEADING-DASH",
      "A".repeat(ORDER_NUMBER_MAX_LENGTH + 1),
    ])
    expect(issues[0]).toBe("Order number is required.")
    expect(issues[1]).toContain("Use letters, digits")
    expect(issues[2]).toContain("at most 64 characters")
  })

  it("flags every row sharing a duplicated number", () => {
    const issues = validateBatchOrderNumbers(["ORD-1", "ORD-2", "ORD-1"])
    expect(issues[0]).toBe("This order number is used more than once in this batch.")
    expect(issues[2]).toBe("This order number is used more than once in this batch.")
    expect(issues[1]).toBeUndefined()
  })
})

describe("imageFileError", () => {
  // File#size is derived from content, so stub it instead of allocating 10 MB.
  const file = (type: string, size: number) => {
    const result = new File([new Uint8Array(1)], "card", { type })
    Object.defineProperty(result, "size", { value: size })
    return result
  }

  it("accepts supported images under the limit", () => {
    expect(imageFileError(file("image/png", 1024))).toBeNull()
  })

  it("rejects unsupported types and oversized images", () => {
    expect(imageFileError(file("application/pdf", 1024))).toContain("JPG, PNG or WebP")
    expect(imageFileError(file("image/jpeg", 11 * 1024 * 1024))).toContain("10 MB")
  })
})
