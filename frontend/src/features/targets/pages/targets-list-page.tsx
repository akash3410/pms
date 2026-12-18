import { CalendarDays, Plus, Settings2, Target } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate, useSearchParams } from "react-router-dom"

import { Can } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import {
  ClearFiltersButton,
  FilterSelect,
  Toolbar,
} from "@/components/shared/list-toolbar"
import { DataPagination } from "@/components/shared/pagination"
import { Badge } from "@/components/ui/badge"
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
import { TargetProgress } from "@/features/targets/components/target-progress"
import { useTargets } from "@/features/targets/hooks"
import type { TargetListParams } from "@/features/targets/types"
import { enumLabel } from "@/i18n/labels"
import { formatDate } from "@/lib/format"
import {
  PERIOD_TYPES,
  type DepartmentCode,
  type PeriodType,
} from "@/lib/api/types"

export function TargetsListPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const pageSize = [10, 20, 50].includes(Number(searchParams.get("page_size")))
    ? Number(searchParams.get("page_size"))
    : 20
  const params: TargetListParams = {
    page: Number.isFinite(page) ? page : 1,
    page_size: pageSize,
    department: (searchParams.get("department") as DepartmentCode) ?? undefined,
    period_type: (searchParams.get("period_type") as PeriodType) ?? undefined,
    ordering: searchParams.get("ordering") ?? "-start_date",
  }

  const query = useTargets(params)

  const updateParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key)
      else next.set(key, value)
    }
    if (!("page" in patch)) next.delete("page")
    setSearchParams(next, { replace: true })
  }

  const hasFilters = Boolean(params.department || params.period_type)
  const rows = query.data?.results ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("targets:title")}
        description={t("targets:description")}
        crumbs={[{ label: t("targets:title") }]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets/holidays">
                <CalendarDays className="size-4" />
                {t("targets:holidaysLink")}
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets/configurations">
                <Settings2 className="size-4" />
                {t("targets:configurations")}
              </Link>
            </Button>
            <Can permission="targets.manage_targets">
              <Button asChild>
                <Link to="/targets/configurations">
                  <Plus className="size-4" />
                  {t("targets:newConfiguration")}
                </Link>
              </Button>
            </Can>
          </>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            <FilterSelect
              label={t("targets:filters.departmentA11y")}
              placeholder={t("targets:filters.department")}
              value={params.department}
              onChange={(value) =>
                updateParams({ department: value as DepartmentCode | undefined })
              }
              options={[
                { value: "CUTTING", label: enumLabel("department", "CUTTING") },
                { value: "OPERATOR", label: enumLabel("department", "OPERATOR") },
              ]}
            />
            <FilterSelect
              label={t("targets:filters.periodA11y")}
              placeholder={t("targets:filters.period")}
              value={params.period_type}
              onChange={(value) =>
                updateParams({ period_type: value as PeriodType | undefined })
              }
              options={PERIOD_TYPES.map((period) => ({
                value: period.value,
                label: enumLabel("period", period.value),
              }))}
            />
            <FilterSelect
              label={t("targets:filters.sortA11y")}
              placeholder={t("targets:filters.sort")}
              value={params.ordering}
              allLabel={t("targets:sorts.newest")}
              onChange={(value) => updateParams({ ordering: value })}
              options={[
                { value: "start_date", label: t("targets:sorts.startDateAsc") },
                { value: "-start_date", label: t("targets:sorts.startDateDesc") },
                { value: "created_at", label: t("targets:sorts.createdAscDate") },
                { value: "-created_at", label: t("targets:sorts.createdDescDate") },
              ]}
            />
            <ClearFiltersButton
              active={hasFilters}
              onClear={() => setSearchParams(new URLSearchParams(), { replace: true })}
            />
          </div>
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={6} columns={5} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Target}
            title={
              hasFilters
                ? t("targets:emptyFilteredTitle")
                : t("targets:emptyTitle")
            }
            description={
              hasFilters
                ? t("targets:emptyFilteredDescription")
                : t("targets:emptyDescription")
            }
            action={
              <Can permission="targets.manage_targets">
                <Button size="sm" asChild>
                  <Link to="/targets/configurations">
                    <Plus className="size-4" />
                    {t("targets:newConfiguration")}
                  </Link>
                </Button>
              </Can>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("targets:column.employee")}</TableHead>
                <TableHead>{t("targets:column.department")}</TableHead>
                <TableHead>{t("targets:column.period")}</TableHead>
                <TableHead>{t("targets:column.dateRange")}</TableHead>
                <TableHead className="w-[180px]">
                  {t("targets:column.achievement")}
                </TableHead>
                <TableHead className="text-right">
                  {t("targets:column.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((target) => (
                <TableRow key={target.id}>
                  <TableCell>
                    <Link
                      to={`/targets/${target.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {target.employee.full_name}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {target.employee.employee_code}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {enumLabel("department", target.department)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">
                    {enumLabel("period", target.period_type)}
                    {target.is_managed ? (
                      <span className="block text-xs text-muted-foreground">
                        {t("targets:recurring")}
                      </span>
                    ) : (
                      <span className="block text-xs text-muted-foreground">
                        {t("targets:legacy")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(target.start_date)} – {formatDate(target.end_date)}
                  </TableCell>
                  <TableCell>
                    <TargetProgress
                      achieved={target.achieved_count}
                      target={target.target_count}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => navigate(`/targets/${target.id}`)}
                    >
                      {t("targets:view")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {query.data && query.data.count > 0 ? (
          <DataPagination
            page={params.page ?? 1}
            pageSize={pageSize}
            count={query.data.count}
            pageSizeOptions={[10, 20, 50]}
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
