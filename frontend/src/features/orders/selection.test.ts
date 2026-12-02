import { describe, expect, it } from "vitest"

import {
  clearSelection,
  createSelection,
  isOrderSelected,
  pageSelectionState,
  selectAllMatching,
  selectedCount,
  selectionFiltersKey,
  setOrdersSelected,
  toggleOrder,
  withFilters,
} from "./selection"
import type { OrderListParams } from "./types"

const FILTERS: OrderListParams = { search: "ORD", overall_status: "PENDING" }
const KEY = selectionFiltersKey(FILTERS)
const newSelection = () => createSelection(KEY)

const PAGE_1 = ["101", "102", "103"]
const PAGE_2 = ["104", "105", "106"]

describe("selectionFiltersKey", () => {
  it("ignores pagination and ordering", () => {
    expect(
      selectionFiltersKey({ ...FILTERS, page: 3, page_size: 50, ordering: "order_number" }),
    ).toBe(KEY)
  })

  it("changes when a filter or the search term changes", () => {
    expect(selectionFiltersKey({ ...FILTERS, search: "OTHER" })).not.toBe(KEY)
    expect(
      selectionFiltersKey({ ...FILTERS, overall_status: "COMPLETED" }),
    ).not.toBe(KEY)
    expect(selectionFiltersKey({ ...FILTERS, cutting_status: "PENDING" })).not.toBe(KEY)
  })
})

describe("individual selection", () => {
  it("selects and deselects an order", () => {
    let state = toggleOrder(newSelection(), "101")
    expect(isOrderSelected(state, "101")).toBe(true)
    expect(selectedCount(state, 200)).toBe(1)

    state = toggleOrder(state, "101")
    expect(isOrderSelected(state, "101")).toBe(false)
    expect(selectedCount(state, 200)).toBe(0)
  })

  it("never stores the same id twice", () => {
    let state = toggleOrder(newSelection(), "101")
    state = toggleOrder(state, "101")
    state = toggleOrder(state, "101")
    expect(selectedCount(state, 200)).toBe(1)
    expect(state.ids.size).toBe(1)
  })

  it("counts a duplicate page id once", () => {
    const state = setOrdersSelected(newSelection(), ["101", "101", "102"], true)
    expect(selectedCount(state, 0)).toBe(2)
  })
})

describe("cross-page selection", () => {
  it("keeps selections made on other pages", () => {
    let state = setOrdersSelected(newSelection(), ["101", "103"], true)
    state = setOrdersSelected(state, ["105", "108"], true)
    // Page 1 selections survive navigating to page 2.
    expect(selectedCount(state, 0)).toBe(4)
    expect(isOrderSelected(state, "101")).toBe(true)
    expect(isOrderSelected(state, "105")).toBe(true)
  })

  it("deselecting on a later page leaves earlier pages intact", () => {
    let state = setOrdersSelected(newSelection(), PAGE_1, true)
    state = setOrdersSelected(state, PAGE_2, true)
    state = toggleOrder(state, "105")
    expect(selectedCount(state, 0)).toBe(5)
    expect(isOrderSelected(state, "103")).toBe(true)
    expect(isOrderSelected(state, "105")).toBe(false)
  })
})

describe("page selection state", () => {
  it("reports none, some and all", () => {
    let state = newSelection()
    expect(pageSelectionState(state, PAGE_1)).toBe("none")

    state = toggleOrder(state, "102")
    expect(pageSelectionState(state, PAGE_1)).toBe("some")

    state = setOrdersSelected(state, PAGE_1, true)
    expect(pageSelectionState(state, PAGE_1)).toBe("all")
  })

  it("treats an empty page as unselected", () => {
    expect(pageSelectionState(newSelection(), [])).toBe("none")
  })

  it("selecting a whole page only affects that page", () => {
    let state = setOrdersSelected(newSelection(), PAGE_1, true)
    state = setOrdersSelected(state, PAGE_2, true)
    state = setOrdersSelected(state, PAGE_1, false)
    expect(selectedCount(state, 0)).toBe(3)
    expect(pageSelectionState(state, PAGE_1)).toBe("none")
    expect(pageSelectionState(state, PAGE_2)).toBe("all")
  })
})

describe("select all matching orders", () => {
  it("switches to matching mode and covers the server total", () => {
    const state = selectAllMatching(setOrdersSelected(newSelection(), PAGE_1, true))
    expect(state.mode).toBe("matching")
    expect(state.excluded.size).toBe(0)
    expect(isOrderSelected(state, "999")).toBe(true)
    expect(selectedCount(state, 4200)).toBe(4200)
  })

  it("excludes an order without losing the rest", () => {
    let state = selectAllMatching(newSelection())
    state = toggleOrder(state, "104")
    expect(state.mode).toBe("matching")
    expect(isOrderSelected(state, "104")).toBe(false)
    expect(isOrderSelected(state, "105")).toBe(true)
    expect(selectedCount(state, 10)).toBe(9)
    expect(selectedCount(state, 0)).toBe(0)
  })

  it("re-selecting an excluded order removes the exclusion", () => {
    let state = toggleOrder(selectAllMatching(newSelection()), "104")
    state = toggleOrder(state, "104")
    expect(state.excluded.size).toBe(0)
    expect(selectedCount(state, 10)).toBe(10)
  })

  it("selecting all matching discards previous exclusions", () => {
    let state = toggleOrder(selectAllMatching(newSelection()), "104")
    state = selectAllMatching(state)
    expect(state.excluded.size).toBe(0)
  })

  it("deselecting a whole page inside matching mode excludes exactly that page", () => {
    let state = selectAllMatching(newSelection())
    state = setOrdersSelected(state, PAGE_2, false)
    expect(state.excluded.size).toBe(PAGE_2.length)
    expect(isOrderSelected(state, "104")).toBe(false)
    expect(isOrderSelected(state, "101")).toBe(true)
  })
})

describe("filter changes and clearing", () => {
  it("drops the selection when the filters change", () => {
    const state = setOrdersSelected(newSelection(), ["101", "105"], true)
    const otherKey = selectionFiltersKey({ ...FILTERS, search: "DIFFERENT" })
    const reset = withFilters(state, otherKey)
    expect(reset.filtersKey).toBe(otherKey)
    expect(reset.ids.size).toBe(0)
    expect(reset.mode).toBe("ids")
    expect(selectedCount(reset, 50)).toBe(0)
  })

  it("keeps the same state object when the filters did not change", () => {
    const state = setOrdersSelected(newSelection(), ["101"], true)
    expect(withFilters(state, KEY)).toBe(state)
  })

  it("clears ids and exclusions but remembers the filter set", () => {
    const state = clearSelection(selectAllMatching(newSelection()))
    expect(state.mode).toBe("ids")
    expect(state.filtersKey).toBe(KEY)
    expect(state.ids.size).toBe(0)
    expect(state.excluded.size).toBe(0)
    expect(selectedCount(state, 100)).toBe(0)
  })
})
