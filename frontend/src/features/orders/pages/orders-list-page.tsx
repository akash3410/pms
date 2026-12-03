import { ClipboardList, LayoutGrid, List, Plus, RefreshCw } from "lucide-react"
import * as React from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"

import { Can } from "@/app/access"
import {
  EmptyState,
  ErrorState,
  TableSkeleton,
} from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { AuthenticatedImage } from "@/components/shared/authenticated-image"
import { DataPagination } from "@/components/shared/pagination"
import {
  ClearFiltersButton,
  FilterSelect,
  SearchInput,
  Toolbar,
} from "@/components/shared/list-toolbar"
import {
  OverallStatusBadge,
  ProductionStatusBadge,
} from "@/components/shared/status-badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { BulkStatusDialog } from "@/features/orders/components/bulk-status-dialog"
import {
  SelectionCheckbox,
  SelectionToolbar,
} from "@/features/orders/components/selection-toolbar"
import { useOrders, useResolvedSelection } from "@/features/orders/hooks"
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
  type SelectionState,
} from "@/features/orders/selection"
import type {
  Order,
  OrderListParams,
  SelectionResolveInput,
} from "@/features/orders/types"
import type { OverallStatus, ProductionStatus } from "@/lib/api/types"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"

function assigneeLabel(
  person: Order["cutting_man"],
): { name: string; code: string } {
  if (!person) return { name: "Unassigned", code: "" }
  return { name: person.full_name, code: person.employee_code }
}

function orderSearchParams(
  params: URLSearchParams,
): Required<Pick<OrderListParams, "page" | "page_size">> & OrderListParams {
  const page = Number(params.get("page") ?? "1")
  const pageSize = Number(params.get("page_size") ?? "20")
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    page_size: [10, 20, 50, 100].includes(pageSize) ? pageSize : 20,
    search: params.get("search") ?? undefined,
    ordering: params.get("ordering") ?? "-created_at",
    overall_status: (params.get("overall_status") as OverallStatus) ?? undefined,
    cutting_status: (params.get("cutting_status") as ProductionStatus) ?? undefined,
    operator_status: (params.get("operator_status") as ProductionStatus) ?? undefined,
  }
}

/**
 * The part of the query string that defines *which* orders are listed.
 *
 * Pagination is excluded so a selection survives page changes; the backend uses
 * exactly these parameters when it resolves an "all matching orders" selection.
 */
function orderFilters(params: OrderListParams): OrderListParams {
  return {
    search: params.search,
    ordering: params.ordering,
    overall_status: params.overall_status,
    cutting_status: params.cutting_status,
    operator_status: params.operator_status,
  }
}

/**
 * One desktop table row.
 *
 * Memoised with a stable `onToggle` so ticking an order only re-renders the row
 * whose selection actually changed.
 */
const OrderTableRow = React.memo(function OrderTableRow({
  order,
  selected,
  onToggle,
}: {
  order: Order
  selected: boolean
  onToggle: (id: string) => void
}) {
  const navigate = useNavigate()
  const cutting = assigneeLabel(order.cutting_man)
  const operator = assigneeLabel(order.operator)

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className="data-[state=selected]:bg-primary/5"
    >
      <TableCell className="pl-4">
        <SelectionCheckbox
          checked={selected}
          onCheckedChange={() => onToggle(order.id)}
          label={`Select order ${order.order_number}`}
        />
      </TableCell>
      <TableCell>
        <Link
          to={`/orders/${order.id}`}
          className="font-medium text-primary hover:underline"
        >
          {order.order_number}
        </Link>
      </TableCell>
      <TableCell>
        <div className="space-y-1">
          <p className="text-sm">{cutting.name}</p>
          <ProductionStatusBadge status={order.cutting_status} />
        </div>
      </TableCell>
      <TableCell>
        <div className="space-y-1">
          <p className="text-sm">{operator.name}</p>
          <ProductionStatusBadge status={order.operator_status} />
        </div>
      </TableCell>
      <TableCell>
        <OverallStatusBadge status={order.overall_status} />
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {formatDateTime(order.created_at)}
      </TableCell>
      <TableCell className="text-right">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate(`/orders/${order.id}`)}
        >
          View
        </Button>
      </TableCell>
    </TableRow>
  )
})

/**
 * One mobile card.
 *
 * The selection checkbox is an overlay in the card's top-left corner. It sits
 * outside the card's link, so ticking it never opens the order, and the content
 * is inset to keep the checkbox clear of the text.
 */
const OrderMobileCard = React.memo(function OrderMobileCard({
  order,
  selected,
  onToggle,
}: {
  order: Order
  selected: boolean
  onToggle: (id: string) => void
}) {
  return (
    <li className={cn("relative", selected && "bg-primary/5")}>
      <div className="absolute top-3 left-4 z-10">
        <SelectionCheckbox
          checked={selected}
          onCheckedChange={() => onToggle(order.id)}
          label={`Select order ${order.order_number}`}
        />
      </div>
      <Link
        to={`/orders/${order.id}`}
        className="block space-y-2 p-4 pl-12 transition-colors hover:bg-muted/40"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium">{order.order_number}</p>
            <p className="text-xs text-muted-foreground">
              {formatDateTime(order.created_at)}
            </p>
          </div>
          <OverallStatusBadge status={order.overall_status} />
        </div>
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <dt className="text-muted-foreground">Cutting</dt>
            <dd className="font-medium">
              {assigneeLabel(order.cutting_man).name}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Operator</dt>
            <dd className="font-medium">
              {assigneeLabel(order.operator).name}
            </dd>
          </div>
        </dl>
      </Link>
    </li>
  )
})

/**
 * One gallery card.
 *
 * Shows the server-generated order card with the selection checkbox overlaid in
 * the top-left corner. The checkbox sits outside the card's link (and stops
 * propagation), so ticking it never navigates to the order.
 */
const OrderGalleryCard = React.memo(function OrderGalleryCard({
  order,
  selected,
  onToggle,
}: {
  order: Order
  selected: boolean
  onToggle: (id: string) => void
}) {
  return (
    <li
      data-state={selected ? "selected" : undefined}
      className={cn(
        "relative overflow-hidden rounded-xl border bg-card transition-colors",
        selected
          ? "border-primary ring-1 ring-primary/40"
          : "border-border hover:border-primary/40",
      )}
    >
      <div className="absolute top-3 left-3 z-10 rounded-md bg-background/90 p-1 shadow-sm backdrop-blur-sm">
        <SelectionCheckbox
          checked={selected}
          onCheckedChange={() => onToggle(order.id)}
          label={`Select order ${order.order_number}`}
        />
      </div>
      <Link to={`/orders/${order.id}`} className="block" aria-label={`Open order ${order.order_number}`}>
        <AuthenticatedImage
          src={order.generated_image}
          alt={`Order card for ${order.order_number}`}
          wrapperClassName="aspect-[4/3] w-full rounded-none border-0 border-b border-border"
        />
        <div className="space-y-2 p-3">
          <div className="flex items-start justify-between gap-2">
            <p className="truncate font-medium">{order.order_number}</p>
            <OverallStatusBadge status={order.overall_status} />
          </div>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div className="min-w-0">
              <dt className="text-muted-foreground">Cutting</dt>
              <dd className="truncate font-medium">
                {assigneeLabel(order.cutting_man).name}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground">Operator</dt>
              <dd className="truncate font-medium">
                {assigneeLabel(order.operator).name}
              </dd>
            </div>
          </dl>
        </div>
      </Link>
    </li>
  )
})

export function OrdersListPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const params = orderSearchParams(searchParams)
  const query = useOrders(params)
  const [view, setView] = React.useState<"table" | "gallery">("table")
  const [bulkStatusOpen, setBulkStatusOpen] = React.useState(false)

  // Stable identities keep the memoised rows from re-rendering on every tick of
  // an unrelated selection checkbox.
  const orders = React.useMemo(() => query.data?.results ?? [], [query.data])
  const total = query.data?.count ?? 0

  const filters = orderFilters(params)
  const filtersKey = selectionFiltersKey(filters)
  const [selection, setSelection] = React.useState<SelectionState>(() =>
    createSelection(filtersKey),
  )
  // Derived, not stored: a filter change yields an empty selection immediately
  // instead of briefly showing a stale "all matching" count.
  const activeSelection = withFilters(selection, filtersKey)

  const pageIds = React.useMemo(() => orders.map((order) => order.id), [orders])
  const pageSelection = pageSelectionState(activeSelection, pageIds)

  // Only "all matching orders" needs a server round-trip: it is the one count
  // that cannot be derived from the loaded page.
  const selectionInput = React.useMemo<SelectionResolveInput>(
    () =>
      activeSelection.mode === "matching"
        ? {
            mode: "matching",
            excluded_ids: Array.from(activeSelection.excluded).sort(),
          }
        : { mode: "ids", ids: Array.from(activeSelection.ids) },
    [activeSelection],
  )

  const resolved = useResolvedSelection(
    filters,
    selectionInput,
    activeSelection.mode === "matching",
  )

  const selectedTotal =
    activeSelection.mode === "matching"
      ? (resolved.data?.count ?? selectedCount(activeSelection, total))
      : activeSelection.ids.size

  const toggleSelection = React.useCallback(
    (id: string) => {
      setSelection((previous) => toggleOrder(withFilters(previous, filtersKey), id))
    },
    [filtersKey],
  )

  const setPageSelected = React.useCallback(
    (next: boolean) => {
      setSelection((previous) =>
        setOrdersSelected(withFilters(previous, filtersKey), pageIds, next),
      )
    },
    [filtersKey, pageIds],
  )

  const selectAllMatchingOrders = React.useCallback(() => {
    setSelection((previous) => selectAllMatching(withFilters(previous, filtersKey)))
  }, [filtersKey])

  const clearAll = React.useCallback(() => {
    setSelection((previous) => clearSelection(withFilters(previous, filtersKey)))
  }, [filtersKey])

  const updateParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key)
      else next.set(key, value)
    }
    // Any filter change resets pagination, except an explicit page change.
    if (!("page" in patch)) next.delete("page")
    setSearchParams(next, { replace: true })
  }

  const hasFilters = Boolean(
    params.search ||
      params.overall_status ||
      params.cutting_status ||
      params.operator_status,
  )

  const clearFilters = () => {
    const next = new URLSearchParams()
    if (params.page_size !== 20) next.set("page_size", String(params.page_size))
    setSearchParams(next, { replace: true })
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Orders"
        description="Every production order you can access, with its current assignments and derived status."
        crumbs={[{ label: "Orders" }]}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw
                className={query.isFetching ? "size-4 animate-spin" : "size-4"}
              />
              Refresh
            </Button>
            <Can permission="orders.create_order">
              <Button asChild>
                <Link to="/orders/new">
                  <Plus className="size-4" />
                  New order
                </Link>
              </Button>
            </Can>
          </>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={params.search ?? ""}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder="Order number, cutting man, operator…"
            label="Search orders"
          />
          <FilterSelect
            label="Filter by overall status"
            placeholder="Overall status"
            value={params.overall_status}
            onChange={(value) =>
              updateParams({ overall_status: value as OverallStatus | undefined })
            }
            options={[
              { value: "PENDING", label: "Pending" },
              { value: "IN_PROGRESS", label: "In progress" },
              { value: "COMPLETED", label: "Completed" },
            ]}
          />
          <FilterSelect
            label="Filter by cutting status"
            placeholder="Cutting"
            value={params.cutting_status}
            onChange={(value) =>
              updateParams({
                cutting_status: value as ProductionStatus | undefined,
              })
            }
            options={[
              { value: "PENDING", label: "Cutting: pending" },
              { value: "COMPLETED", label: "Cutting: completed" },
            ]}
          />
          <FilterSelect
            label="Filter by operator status"
            placeholder="Operator"
            value={params.operator_status}
            onChange={(value) =>
              updateParams({
                operator_status: value as ProductionStatus | undefined,
              })
            }
            options={[
              { value: "PENDING", label: "Operator: pending" },
              { value: "COMPLETED", label: "Operator: completed" },
            ]}
          />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
          <div
            role="group"
            aria-label="Order view"
            className="flex items-center gap-1 sm:ml-auto"
          >
            <Button
              variant={view === "table" ? "secondary" : "ghost"}
              size="icon"
              aria-pressed={view === "table"}
              aria-label="Table view"
              onClick={() => setView("table")}
            >
              <List className="size-4" />
            </Button>
            <Button
              variant={view === "gallery" ? "secondary" : "ghost"}
              size="icon"
              aria-pressed={view === "gallery"}
              aria-label="Gallery view"
              onClick={() => setView("gallery")}
            >
              <LayoutGrid className="size-4" />
            </Button>
          </div>
        </Toolbar>

        {selectedTotal > 0 ? (
          <SelectionToolbar
            count={selectedTotal}
            mode={activeSelection.mode}
            pageSelection={pageSelection}
            pageCount={orders.length}
            matchingTotal={total}
            excludedCount={activeSelection.excluded.size}
            onSelectAllMatching={selectAllMatchingOrders}
            onClear={clearAll}
            actions={
              <Can permission="production.update_status">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setBulkStatusOpen(true)}
                >
                  Bulk update status
                </Button>
              </Can>
            }
          />
        ) : null}

        {query.isPending ? (
          <TableSkeleton rows={8} columns={6} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : orders.length === 0 ? (
          <EmptyState
            icon={ClipboardList}
            title={hasFilters ? "No orders match these filters" : "No orders yet"}
            description={
              hasFilters
                ? "Try a different search term or clear the filters."
                : "Create the first production order to get started."
            }
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : (
                <Can permission="orders.create_order">
                  <Button asChild size="sm">
                    <Link to="/orders/new">
                      <Plus className="size-4" />
                      New order
                    </Link>
                  </Button>
                </Can>
              )
            }
          />
        ) : (
          <>
            {view === "gallery" ? (
              <ul className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {orders.map((order) => (
                  <OrderGalleryCard
                    key={order.id}
                    order={order}
                    selected={isOrderSelected(activeSelection, order.id)}
                    onToggle={toggleSelection}
                  />
                ))}
              </ul>
            ) : null}

            {/* Desktop table */}
            <div className={cn("hidden md:block", view === "gallery" && "md:hidden")}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 pl-4">
                      <SelectionCheckbox
                        checked={pageSelection === "all"}
                        indeterminate={pageSelection === "some"}
                        onCheckedChange={setPageSelected}
                        label="Select all orders on this page"
                      />
                    </TableHead>
                    <TableHead>Order</TableHead>
                    <TableHead>Cutting</TableHead>
                    <TableHead>Operator</TableHead>
                    <TableHead>Overall</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.map((order) => (
                    <OrderTableRow
                      key={order.id}
                      order={order}
                      selected={isOrderSelected(activeSelection, order.id)}
                      onToggle={toggleSelection}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Mobile cards */}
            <ul
              className={cn(
                "divide-y divide-border md:hidden",
                view === "gallery" && "hidden",
              )}
            >
              {orders.map((order) => (
                <OrderMobileCard
                  key={order.id}
                  order={order}
                  selected={isOrderSelected(activeSelection, order.id)}
                  onToggle={toggleSelection}
                />
              ))}
            </ul>
          </>
        )}

        {query.data && total > 0 ? (
          <DataPagination
            page={params.page}
            pageSize={params.page_size}
            count={total}
            onPageChange={(page) => updateParams({ page: String(page) })}
            onPageSizeChange={(size) =>
              updateParams({ page_size: String(size), page: "1" })
            }
          />
        ) : null}
      </Card>

      <BulkStatusDialog
        open={bulkStatusOpen}
        onOpenChange={setBulkStatusOpen}
        count={selectedTotal}
        params={filters}
        selection={selectionInput}
        onCompleted={clearAll}
      />
    </div>
  )
}
