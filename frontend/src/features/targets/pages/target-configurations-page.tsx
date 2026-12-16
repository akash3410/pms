import { CalendarDays, Pause, Play, Plus, Settings2, Target, XCircle } from "lucide-react"
import * as React from "react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Can } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { ClearFiltersButton, FilterSelect, Toolbar } from "@/components/shared/list-toolbar"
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
import { TargetConfigFormDialog } from "@/features/targets/components/target-config-form-dialog"
import {
  useDeactivateTargetConfiguration,
  usePauseTargetConfiguration,
  useResumeTargetConfiguration,
  useTargetConfigurations,
} from "@/features/targets/hooks"
import type {
  TargetConfiguration,
  TargetConfigurationListParams,
  TargetStatus,
} from "@/features/targets/types"
import {
  currentTargetLines,
  initialStartLines,
  pendingChangeLines,
} from "@/features/targets/schedule"
import { humanize } from "@/lib/format"
import type { DepartmentCode } from "@/lib/api/types"
import { normalizeError } from "@/lib/api/errors"

const STATUS_BADGE: Record<TargetStatus, "success" | "warning" | "neutral"> = {
  ACTIVE: "success",
  PAUSED: "warning",
  INACTIVE: "neutral",
}

function ConfigActions({ configuration }: { configuration: TargetConfiguration }) {
  const [editOpen, setEditOpen] = React.useState(false)
  const pause = usePauseTargetConfiguration()
  const resume = useResumeTargetConfiguration()
  const deactivate = useDeactivateTargetConfiguration()

  const run = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action()
      toast.success(message)
    } catch (error) {
      toast.error(normalizeError(error).detail)
    }
  }

  return (
    <div className="flex flex-wrap justify-end gap-1">
      <Can permission="targets.manage_targets">
        <Button variant="ghost" size="sm" onClick={() => setEditOpen(true)}>
          Edit
        </Button>
        {configuration.status === "ACTIVE" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={pause.isPending}
            onClick={() => void run(() => pause.mutateAsync(configuration.id), "Configuration paused.")}
          >
            <Pause className="size-3.5" /> Pause
          </Button>
        ) : null}
        {configuration.status === "PAUSED" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={resume.isPending}
            onClick={() => void run(() => resume.mutateAsync(configuration.id), "Configuration resumed.")}
          >
            <Play className="size-3.5" /> Resume
          </Button>
        ) : null}
        {configuration.status !== "INACTIVE" ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive"
            disabled={deactivate.isPending}
            onClick={() => {
              if (
                !window.confirm(
                  "Deactivate this target configuration? Future recurrence stops; all history is preserved.",
                )
              ) {
                return
              }
              void run(
                () => deactivate.mutateAsync(configuration.id),
                "Configuration deactivated.",
              )
            }}
          >
            <XCircle className="size-3.5" /> Deactivate
          </Button>
        ) : null}
      </Can>
      <TargetConfigFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        configuration={configuration}
      />
    </div>
  )
}

export function TargetConfigurationsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [createOpen, setCreateOpen] = React.useState(false)

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const pageSize = [10, 20, 50].includes(Number(searchParams.get("page_size")))
    ? Number(searchParams.get("page_size"))
    : 20
  const params: TargetConfigurationListParams = {
    page: Number.isFinite(page) ? page : 1,
    page_size: pageSize,
    department: (searchParams.get("department") as DepartmentCode) ?? undefined,
    status: (searchParams.get("status") as TargetStatus) ?? undefined,
    ordering: searchParams.get("ordering") ?? "-created_at",
  }

  const query = useTargetConfigurations(params)
  const rows = query.data?.results ?? []
  const hasFilters = Boolean(params.department || params.status)

  const updateParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key)
      else next.set(key, value)
    }
    if (!("page" in patch)) next.delete("page")
    setSearchParams(next, { replace: true })
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Target configurations"
        description="Recurring daily and weekly targets per employee and department. Configure once; periods are generated automatically. A new configuration starts the next day (daily) and the next Monday (weekly)."
        crumbs={[{ label: "Targets", to: "/targets" }, { label: "Configurations" }]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets/holidays">
                <CalendarDays className="size-4" />
                Holidays
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets">
                <Target className="size-4" />
                Periods
              </Link>
            </Button>
            <Can permission="targets.manage_targets">
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                New configuration
              </Button>
            </Can>
          </>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            <FilterSelect
              label="Filter by department"
              placeholder="Department"
              value={params.department}
              onChange={(value) =>
                updateParams({ department: value as DepartmentCode | undefined })
              }
              options={[
                { value: "CUTTING", label: "Cutting" },
                { value: "OPERATOR", label: "Operator" },
              ]}
            />
            <FilterSelect
              label="Filter by status"
              placeholder="Status"
              value={params.status}
              onChange={(value) =>
                updateParams({ status: value as TargetStatus | undefined })
              }
              options={[
                { value: "ACTIVE", label: "Active" },
                { value: "PAUSED", label: "Paused" },
                { value: "INACTIVE", label: "Deactivated" },
              ]}
            />
            <ClearFiltersButton
              active={hasFilters}
              onClear={() => setSearchParams(new URLSearchParams(), { replace: true })}
            />
          </div>
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={6} columns={6} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Settings2}
            title={hasFilters ? "No configurations match" : "No target configurations"}
            description={
              hasFilters
                ? "Clear the filters to see all configurations."
                : "Create a configuration once and the daily/weekly targets recur automatically."
            }
            action={
              <Can permission="targets.manage_targets">
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  New configuration
                </Button>
              </Can>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Daily</TableHead>
                <TableHead className="text-right">Weekly</TableHead>
                <TableHead>Starts</TableHead>
                <TableHead>Current period</TableHead>
                <TableHead>Scheduled change</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((configuration) => (
                <TableRow key={configuration.id}>
                  <TableCell>
                    <p className="font-medium">{configuration.employee.full_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {configuration.employee.employee_code}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{humanize(configuration.department)}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_BADGE[configuration.status]}>
                      {humanize(configuration.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular">
                    {configuration.daily_target}
                  </TableCell>
                  <TableCell className="text-right tabular">
                    {configuration.weekly_target}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {initialStartLines(configuration).length > 0 ? (
                      initialStartLines(configuration).map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))
                    ) : (
                      <span>Started</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {configuration.current_weekly ? (
                      <span className="font-medium tabular">
                        {configuration.current_weekly.achieved} /{" "}
                        {configuration.current_weekly.target_count}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Not started</span>
                    )}
                    {currentTargetLines(configuration).length > 0 ? (
                      <span className="block text-xs text-muted-foreground">
                        {currentTargetLines(configuration).join(" · ")}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {pendingChangeLines(configuration).length > 0 ? (
                      pendingChangeLines(configuration).map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))
                    ) : (
                      <span>—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <ConfigActions configuration={configuration} />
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

      <Can permission="targets.manage_targets">
        <TargetConfigFormDialog open={createOpen} onOpenChange={setCreateOpen} />
      </Can>
    </div>
  )
}
