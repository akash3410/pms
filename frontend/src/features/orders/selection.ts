/**
 * Multi-order selection state (pure, framework-free).
 *
 * Two modes keep selection scalable and unambiguous:
 *
 * - `ids`      — an explicit set of order ids. Used while the user ticks rows.
 *                The set survives pagination and naturally rejects duplicates.
 * - `matching` — *every* order matching the active filters, minus an excluded
 *                set. "Select all matching orders" therefore stores a handful
 *                of exclusions instead of one id per matching order.
 *
 * Every state carries the signature of the filter set it was created for.
 * Changing search or filters produces a fresh (empty) selection, so an outdated
 * "all matching" selection can never be applied to unrelated orders.
 */
import type { OrderListParams } from "./types"

export type SelectionMode = "ids" | "matching"

export interface SelectionState {
  readonly mode: SelectionMode
  readonly filtersKey: string
  readonly ids: ReadonlySet<string>
  readonly excluded: ReadonlySet<string>
}

/** How much of the current page is selected. `some` drives indeterminate. */
export type PageSelection = "none" | "some" | "all"

const NO_IDS: ReadonlySet<string> = new Set<string>()

/**
 * Identity of the filter set a selection belongs to.
 *
 * Pagination is deliberately excluded (selection must survive page changes) and
 * so is ordering (sorting never changes which orders match).
 */
export function selectionFiltersKey(filters: OrderListParams): string {
  return JSON.stringify([
    filters.search?.trim() ?? "",
    filters.overall_status ?? "",
    filters.cutting_status ?? "",
    filters.operator_status ?? "",
  ])
}

export function createSelection(filtersKey: string): SelectionState {
  return { mode: "ids", filtersKey, ids: NO_IDS, excluded: NO_IDS }
}

/** Reset the selection when the active filters changed; otherwise keep it. */
export function withFilters(
  state: SelectionState,
  filtersKey: string,
): SelectionState {
  return state.filtersKey === filtersKey ? state : createSelection(filtersKey)
}

export function isOrderSelected(state: SelectionState, orderId: string): boolean {
  return state.mode === "matching"
    ? !state.excluded.has(orderId)
    : state.ids.has(orderId)
}

export function toggleOrder(state: SelectionState, orderId: string): SelectionState {
  if (state.mode === "matching") {
    const excluded = new Set(state.excluded)
    if (excluded.has(orderId)) excluded.delete(orderId)
    else excluded.add(orderId)
    return { ...state, excluded }
  }
  const ids = new Set(state.ids)
  if (ids.has(orderId)) ids.delete(orderId)
  else ids.add(orderId)
  return { ...state, ids }
}

/** Select or deselect a group of orders (one page) in a single update. */
export function setOrdersSelected(
  state: SelectionState,
  orderIds: Iterable<string>,
  selected: boolean,
): SelectionState {
  const affected = Array.from(new Set(orderIds))
  if (affected.length === 0) return state

  if (state.mode === "matching") {
    const excluded = new Set(state.excluded)
    for (const id of affected) {
      if (selected) excluded.delete(id)
      else excluded.add(id)
    }
    return { ...state, excluded }
  }

  const ids = new Set(state.ids)
  for (const id of affected) {
    if (selected) ids.add(id)
    else ids.delete(id)
  }
  return { ...state, ids }
}

/**
 * Switch to "all orders matching the filters" mode.
 *
 * Everything matching is selected by definition, so previous exclusions are
 * dropped: this action means "select all", not "select all except…".
 */
export function selectAllMatching(state: SelectionState): SelectionState {
  return {
    mode: "matching",
    filtersKey: state.filtersKey,
    ids: NO_IDS,
    excluded: NO_IDS,
  }
}

export function clearSelection(state: SelectionState): SelectionState {
  return createSelection(state.filtersKey)
}

export function pageSelectionState(
  state: SelectionState,
  pageOrderIds: readonly string[],
): PageSelection {
  if (pageOrderIds.length === 0) return "none"
  let selected = 0
  for (const id of pageOrderIds) {
    if (isOrderSelected(state, id)) selected += 1
  }
  if (selected === 0) return "none"
  return selected === pageOrderIds.length ? "all" : "some"
}

/**
 * Number of selected orders.
 *
 * In `matching` mode the authoritative matching total comes from the API
 * (`count` of the filtered list); only the exclusions are tracked here. In `ids`
 * mode the size of the set is the count.
 */
export function selectedCount(
  state: SelectionState,
  matchingTotal: number,
): number {
  if (state.mode === "matching") {
    return Math.max(0, matchingTotal - state.excluded.size)
  }
  return state.ids.size
}
