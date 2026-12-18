import { Link, useSearchParams } from "react-router-dom"
import { useTranslation } from "react-i18next"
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

const MODE_LABEL_KEYS: Record<string, string> = {
  separate: "orders:taskList.modeSeparate",
  combined: "orders:taskList.modeCombined",
  single: "orders:taskList.modeSingle",
}

export function TaskListPage() {
  const { t } = useTranslation()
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

  if (!can("tasks.view_tasks")) {
    return null
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("orders:taskList.title")}
        description={t("orders:taskList.description")}
        crumbs={[{ label: t("orders:taskList.crumb") }]}
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={search}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder={t("orders:taskList.searchPlaceholder")}
            label={t("orders:taskList.searchLabel")}
          />
          <FilterSelect
            label={t("orders:taskList.modeFilterA11y")}
            placeholder={t("orders:taskList.modePlaceholder")}
            value={creationMode}
            onChange={(value) => updateParams({ creation_mode: value })}
            allLabel={t("orders:taskList.allModes")}
            options={[
              { value: "separate", label: t("orders:taskList.modeSeparate") },
              { value: "combined", label: t("orders:taskList.modeCombined") },
              { value: "single", label: t("orders:taskList.modeSingle") },
            ]}
          />
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              {t("common:actions.clear")}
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
            title={
              hasFilters ? t("orders:taskList.emptyFilteredTitle") : t("orders:taskList.emptyTitle")
            }
            description={
              hasFilters
                ? t("orders:taskList.emptyFilteredDescription")
                : t("orders:taskList.emptyDescription")
            }
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  {t("common:actions.clearFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("orders:taskList.columnTaskNumber")}</TableHead>
                <TableHead>{t("orders:taskList.columnMode")}</TableHead>
                <TableHead>{t("orders:taskList.columnOrders")}</TableHead>
                <TableHead>{t("orders:taskList.columnImages")}</TableHead>
                <TableHead>{t("orders:taskList.columnStatus")}</TableHead>
                <TableHead>{t("orders:taskList.columnCreated")}</TableHead>
                <TableHead className="text-right">{t("orders:taskList.columnActions")}</TableHead>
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
                    {(() => {
                      const modeKey = MODE_LABEL_KEYS[task.creation_mode]
                      return modeKey ? t(modeKey) : task.creation_mode
                    })()}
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
                        {t("orders:taskList.view")}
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
