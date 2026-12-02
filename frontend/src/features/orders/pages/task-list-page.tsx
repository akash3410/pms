import { Link, useSearchParams } from "react-router-dom"
import { Eye, Layers } from "lucide-react"

import { useAccess } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { FilterSelect, SearchInput, Toolbar } from "@/components/shared/list-toolbar"
import { DataPagination } from "@/components/shared/pagination"
import { OverallStatusBadge } from "@/components/shared/status-badge"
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
import { useListTasks } from "@/features/orders/hooks"
import { formatDate } from "@/lib/format"

const PAGE_SIZES = [10, 20, 50, 100]

const MODE_LABELS: Record<string, string> = {
  separate: "Separate Orders",
  combined: "Combined Order",
  single: "Single Image",
}

export function TaskListPage() {
  const { can } = useAccess()
  const [searchParams, setSearchParams] = useSearchParams()

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const requestedSize = Number(searchParams.get("page_size") ?? "20")
  const pageSize = PAGE_SIZES.includes(requestedSize) ? requestedSize : 20
  const search = searchParams.get("search") ?? ""
  const rawMode = searchParams.get("creation_mode") ?? ""
  const creationMode =
    rawMode === "separate" || rawMode === "combined" || rawMode === "single"
      ? rawMode
      : undefined

  const query = useListTasks({
    page,
    page_size: pageSize,
    search: search || undefined,
    creation_mode: creationMode,
  })

  const tasks = query.data?.results ?? []
  const total = query.data?.count ?? 0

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

  const hasFilters = Boolean(search || creationMode)

  const clearFilters = () => {
    const next = new URLSearchParams()
    if (pageSize !== 20) next.set("page_size", String(pageSize))
    setSearchParams(next, { replace: true })
  }

  if (!can("orders.view_order")) {
    return null
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Tasks"
        description="Each submission creates exactly one Task grouping the orders it produced."
        crumbs={[{ label: "Tasks" }]}
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={search}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder="Task number or order number…"
            label="Search tasks"
          />
          <FilterSelect
            label="Filter by creation mode"
            placeholder="Creation mode"
            value={creationMode}
            onChange={(value) => updateParams({ creation_mode: value })}
            allLabel="All modes"
            options={[
              { value: "separate", label: "Separate Orders" },
              { value: "combined", label: "Combined Order" },
              { value: "single", label: "Single Image" },
            ]}
          />
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear
            </Button>
          ) : null}
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={8} columns={6} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : tasks.length === 0 ? (
          <EmptyState
            icon={Layers}
            title={hasFilters ? "No tasks match these filters" : "No tasks yet"}
            description={
              hasFilters
                ? "Try a different search term or clear the filters."
                : "Tasks are created automatically when orders are submitted."
            }
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Task #</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Orders</TableHead>
                <TableHead>Images</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell>
                    <Link
                      to={`/tasks/${task.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {task.task_number}
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {MODE_LABELS[task.creation_mode] ?? task.creation_mode}
                  </TableCell>
                  <TableCell className="tabular">{task.order_count}</TableCell>
                  <TableCell className="tabular">{task.total_images}</TableCell>
                  <TableCell>
                    <OverallStatusBadge status={task.aggregate_status} />
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(task.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" asChild>
                      <Link to={`/tasks/${task.id}`}>
                        <Eye className="size-4" />
                        View
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {query.data && total > 0 ? (
          <DataPagination
            page={page}
            pageSize={pageSize}
            count={total}
            onPageChange={(next) => updateParams({ page: String(next) })}
            onPageSizeChange={(size) =>
              updateParams({ page_size: String(size), page: "1" })
            }
          />
        ) : null}
      </Card>
    </div>
  )
}
