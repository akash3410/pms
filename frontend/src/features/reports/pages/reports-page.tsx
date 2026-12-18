import { Bar, BarChart, CartesianGrid, ResponsiveContainer, XAxis, YAxis } from "recharts"
import { FileBarChart2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"

import { EmptyState, ErrorState, LoadingState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Progress } from "@/components/ui/misc"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  useEmployeePerformanceReport,
  useProductionReport,
  useTargetsReport,
} from "@/features/reports/hooks"
import { enumLabel } from "@/i18n/labels"
import {
  formatDate,
  formatNumber,
  formatPercent,
} from "@/lib/format"
import type { ProductionStatus } from "@/lib/api/types"

const WINDOW_SIZE = 100

function ProductionSection() {
  const { t } = useTranslation()
  const query = useProductionReport()

  if (query.isPending)
    return <LoadingState label={t("reports:production.loading")} />;
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const report = query.data
  const rows = (["PENDING", "IN_PROGRESS", "COMPLETED"] as ProductionStatus[]).map(
    (status) => ({
      status: enumLabel("production", status),
      cutting: report.cutting[status] ?? 0,
      operator: report.operator[status] ?? 0,
    }),
  )

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="py-4">
          <CardContent>
            <p className="text-xs text-muted-foreground">
              {t("reports:production.totalOrders")}
            </p>
            <p className="text-2xl font-semibold tabular">
              {formatNumber(report.total_orders)}
            </p>
          </CardContent>
        </Card>
        <Card className="py-4">
          <CardContent>
            <p className="text-xs text-muted-foreground">
              {t("reports:production.completedOrders")}
            </p>
            <p className="text-2xl font-semibold tabular">
              {formatNumber(report.completed_orders)}
            </p>
          </CardContent>
        </Card>
        <Card className="py-4">
          <CardContent>
            <p className="text-xs text-muted-foreground">
              {t("reports:production.completionRate")}
            </p>
            <p className="text-2xl font-semibold tabular">
              {formatPercent(report.completion_rate_percent)}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("reports:production.chartTitle")}</CardTitle>
          <CardDescription>
            {t("reports:production.chartDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="status" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
                <Bar
                  dataKey="cutting"
                  name={t("reports:production.cutting")}
                  radius={[4, 4, 0, 0]}
                  fill="var(--chart-1)"
                />
                <Bar
                  dataKey="operator"
                  name={t("reports:production.operator")}
                  radius={[4, 4, 0, 0]}
                  fill="var(--chart-2)"
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="mt-2 flex gap-4 text-xs text-muted-foreground">
            <li className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-[var(--chart-1)]" />{" "}
              {t("reports:production.cutting")}
            </li>
            <li className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-[var(--chart-2)]" />{" "}
              {t("reports:production.operator")}
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}

function EmployeeSection() {
  const { t } = useTranslation()
  const [offset, setOffset] = React.useState(0)
  const query = useEmployeePerformanceReport({ limit: WINDOW_SIZE, offset })

  if (query.isPending) return <TableSkeleton rows={6} columns={4} />
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const rows = [...query.data].sort((a, b) => b.completion_credits - a.completion_credits)
  const maxCredits = Math.max(1, ...rows.map((row) => row.completion_credits))

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={FileBarChart2}
        title={t("reports:employees.emptyTitle")}
        description={t("reports:employees.emptyDescription")}
      />
    )
  }

  return (
    <div className="space-y-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("reports:employees.column.employee")}</TableHead>
            <TableHead className="text-right">
              {t("reports:employees.column.cuttingAssigned")}
            </TableHead>
            <TableHead className="text-right">
              {t("reports:employees.column.operatorAssigned")}
            </TableHead>
            <TableHead>
              {t("reports:employees.column.completionCredits")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.employee.id}>
              <TableCell>
                <p className="font-medium">{row.employee.full_name}</p>
                <p className="text-xs text-muted-foreground">
                  {row.employee.employee_code} ·{" "}
                  {row.employee.roles.length > 0
                    ? row.employee.roles.join(", ")
                    : t("reports:employees.noRoles")}
                  {!row.employee.is_active
                    ? t("reports:employees.inactiveSuffix")
                    : ""}
                </p>
              </TableCell>
              <TableCell className="text-right tabular">
                {formatNumber(row.cutting_assigned)}
              </TableCell>
              <TableCell className="text-right tabular">
                {formatNumber(row.operator_assigned)}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-2">
                  <Progress
                    value={(row.completion_credits / maxCredits) * 100}
                    className="h-1.5 w-24"
                  />
                  <span className="text-sm tabular">
                    {formatNumber(row.completion_credits)}
                  </span>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {t("reports:pagination.showing", {
            from: formatNumber(offset + 1),
            to: formatNumber(offset + rows.length),
          })}
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - WINDOW_SIZE))}
          >
            {t("common:actions.previous")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={query.data.length < WINDOW_SIZE}
            onClick={() => setOffset(offset + WINDOW_SIZE)}
          >
            {t("common:actions.next")}
          </Button>
        </div>
      </div>
    </div>
  )
}

function TargetSection() {
  const { t } = useTranslation()
  const [offset, setOffset] = React.useState(0)
  const query = useTargetsReport({ limit: WINDOW_SIZE, offset })

  if (query.isPending) return <TableSkeleton rows={6} columns={4} />
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const rows = query.data
  if (rows.length === 0) {
    return (
      <EmptyState
        title={t("reports:targets.emptyTitle")}
        description={t("reports:targets.emptyDescription")}
      />
    )
  }

  return (
    <div className="space-y-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("reports:employees.column.employee")}</TableHead>
            <TableHead>{t("reports:targets.column.department")}</TableHead>
            <TableHead>{t("reports:targets.column.period")}</TableHead>
            <TableHead className="text-right">
              {t("reports:targets.column.target")}
            </TableHead>
            <TableHead className="text-right">
              {t("reports:targets.column.achieved")}
            </TableHead>
            <TableHead>{t("reports:targets.column.achievement")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.target_id}>
              <TableCell>
                <p className="font-medium">{row.employee.full_name}</p>
                <p className="text-xs text-muted-foreground">{row.employee.employee_code}</p>
              </TableCell>
              <TableCell className="text-sm">
                {enumLabel("department", row.department)}
              </TableCell>
              <TableCell className="text-sm">
                {enumLabel("period", row.period_type)}
                <span className="block text-xs text-muted-foreground">
                  {formatDate(row.start_date)} – {formatDate(row.end_date)}
                </span>
              </TableCell>
              <TableCell className="text-right tabular">
                {formatNumber(row.target_count)}
                {row.is_adjusted ? (
                  <span className="block text-xs font-normal text-muted-foreground">
                    {t("reports:targets.adjustedFrom", {
                      value: formatNumber(row.base_target),
                    })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular">
                {formatNumber(row.achieved)}
                {row.overachievement > 0 ? (
                  <span className="block text-xs font-normal text-status-completed-foreground">
                    {t("reports:targets.over", {
                      value: formatNumber(row.overachievement),
                    })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-2">
                  <Progress
                    value={Math.min(100, row.achievement_percent)}
                    className="h-1.5 w-24"
                  />
                  <span className="text-sm tabular">
                    {formatPercent(row.achievement_percent)}
                  </span>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {t("reports:pagination.showing", {
            from: formatNumber(offset + 1),
            to: formatNumber(offset + rows.length),
          })}
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - WINDOW_SIZE))}
          >
            {t("common:actions.previous")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length < WINDOW_SIZE}
            onClick={() => setOffset(offset + WINDOW_SIZE)}
          >
            {t("common:actions.next")}
          </Button>
        </div>
      </div>
    </div>
  )
}

export function ReportsPage() {
  const { t } = useTranslation()
  return (
    <div className="space-y-5">
      <PageHeader
        title={t("reports:title")}
        description={t("reports:description")}
        crumbs={[{ label: t("reports:title") }]}
      />

      <Card className="gap-0 py-0">
        <Tabs defaultValue="production" className="gap-0">
          <div className="border-b border-border p-4">
            <TabsList>
              <TabsTrigger value="production">
                {t("reports:tab.production")}
              </TabsTrigger>
              <TabsTrigger value="employees">
                {t("reports:tab.employees")}
              </TabsTrigger>
              <TabsTrigger value="targets">{t("reports:tab.targets")}</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="production" className="p-4">
            <ProductionSection />
          </TabsContent>
          <TabsContent value="employees" className="p-4">
            <EmployeeSection />
          </TabsContent>
          <TabsContent value="targets" className="p-4">
            <TargetSection />
          </TabsContent>
        </Tabs>
      </Card>
    </div>
  )
}
