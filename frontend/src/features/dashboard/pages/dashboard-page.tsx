import {
  Activity,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Layers,
  RefreshCw,
  Target,
  Trophy,
  UserRound,
  Users,
  Workflow,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import {
  Bar,
  BarChart,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts"

import { Can, useAccess } from "@/app/access"
import {
  CardSkeleton,
  EmptyState,
  ErrorState,
} from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { OverallStatusBadge } from "@/components/shared/status-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { Skeleton } from "@/components/ui/misc"
import { useSession } from "@/features/auth/session"
import {
  useDashboardReport,
  useProductionReport,
} from "@/features/reports/hooks"
import { enumLabel } from "@/i18n/labels"
import { formatNumber, humanize } from "@/lib/format"

const STATUS_COLORS: Record<string, string> = {
  PENDING: "var(--status-pending)",
  IN_PROGRESS: "var(--status-progress)",
  COMPLETED: "var(--status-completed)",
}

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string
  value: number | string
  hint?: string
  icon: React.ComponentType<{ className?: string }>
}) {
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3 py-1">
        <div className="space-y-1">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {label}
          </p>
          <p className="text-2xl font-semibold tabular">{value}</p>
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
          <Icon className="size-4 text-muted-foreground" />
        </div>
      </CardContent>
    </Card>
  )
}

interface QuickLink {
  to: string
  label: string
  description: string
  icon: LucideIcon
  /** Empty means every signed-in account may open it. */
  permissions: string[]
}

const QUICK_LINKS: QuickLink[] = [
  {
    to: "/production",
    label: "navigation:items.myWork",
    description: "dashboard:personal.links.myWorkDescription",
    icon: Workflow,
    permissions: ["production.update_status"],
  },
  {
    to: "/orders",
    label: "navigation:items.orders",
    description: "dashboard:personal.links.ordersDescription",
    icon: ClipboardList,
    permissions: ["orders.view_order"],
  },
  {
    to: "/tasks",
    label: "navigation:items.tasks",
    description: "navigation:descriptions.tasks",
    icon: Layers,
    permissions: ["tasks.view_tasks"],
  },
  {
    to: "/targets",
    label: "navigation:items.targets",
    description: "dashboard:personal.links.targetsDescription",
    icon: Target,
    permissions: ["targets.view_targets"],
  },
  {
    to: "/employees",
    label: "navigation:items.employees",
    description: "navigation:descriptions.employees",
    icon: Users,
    permissions: ["employees.view_employee"],
  },
  {
    to: "/profile",
    label: "dashboard:personal.links.profile",
    description: "dashboard:personal.links.profileDescription",
    icon: UserRound,
    permissions: [],
  },
]

/** Landing page for accounts that may not read the operational reports. */
function PersonalDashboard() {
  const { t } = useTranslation()
  const { user } = useSession()
  const { canAny } = useAccess()
  const links = QUICK_LINKS.filter(
    (link) => link.permissions.length === 0 || canAny(...link.permissions),
  )
  const hasOperationalDestination = links.some(
    (link) => link.permissions.length > 0,
  )

  return (
    <div className="space-y-5">
      <PageHeader
        title={user ? t("dashboard:greeting", { name: user.full_name.split(" ")[0] }) : t("dashboard:title")}
        description={t("dashboard:personal.description")}
      />

      {!hasOperationalDestination ? (
        <Alert>
          <AlertDescription>
            {t("dashboard:personal.noPermissions")}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {links.map((link) => {
          const Icon = link.icon
          return (
            <Link key={link.to} to={link.to} className="group">
              <Card className="h-full transition-colors group-hover:border-primary/50">
                <CardHeader>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex size-9 items-center justify-center rounded-md bg-muted">
                      <Icon className="size-4 text-muted-foreground" />
                    </div>
                    <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </div>
                  <CardTitle className="pt-2">{t(link.label)}</CardTitle>
                  <CardDescription>{t(link.description)}</CardDescription>
                </CardHeader>
              </Card>
            </Link>
          )
        })}
      </div>
    </div>
  )
}

/** Full statistical dashboard, shown when the account holds `reports.view_reports`. */
function ReportsDashboard() {
  const { t } = useTranslation()
  const { user } = useSession()
  const dashboard = useDashboardReport()
  const production = useProductionReport()

  const refresh = () => {
    void dashboard.refetch()
    void production.refetch()
  }

  if (dashboard.isPending) {
    return (
      <div className="space-y-5">
        <PageHeader title={t("dashboard:title")} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <CardSkeleton key={index} />
          ))}
        </div>
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <Skeleton className="h-4 w-32" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-56 w-full" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-4 w-32" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-56 w-full" />
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (dashboard.isError) {
    return (
      <div className="space-y-5">
        <PageHeader title={t("dashboard:title")} />
        <ErrorState
          error={dashboard.error}
          title={t("dashboard:errorTitle")}
          onRetry={refresh}
        />
      </div>
    )
  }

  const data = dashboard.data
  const statusData = (["PENDING", "IN_PROGRESS", "COMPLETED"] as const).map(
    (status) => ({
      name: enumLabel("overall", status),
      key: status,
      value: data.orders_by_status[status] ?? 0,
    }),
  )
  const departmentData = Object.entries(data.employees_by_department).map(
    ([code, count]) => ({ name: enumLabel("department", code), value: count }),
  )
  const roleData = Object.entries(data.employees_by_role).map(([code, count]) => ({
    name: humanize(code),
    value: count,
  }))
  const hasStatusData = statusData.some((entry) => entry.value > 0)

  return (
    <div className="space-y-5">
      <PageHeader
        title={user ? t("dashboard:greeting", { name: user.full_name.split(" ")[0] }) : t("dashboard:title")}
        description={t("dashboard:web.description")}
        actions={
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCw
              className={dashboard.isFetching ? "size-4 animate-spin" : "size-4"}
            />
            {t("dashboard:web.refresh")}
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={t("dashboard:web.totalOrders")}
          value={formatNumber(data.orders_total)}
          icon={ClipboardList}
          hint={t("dashboard:web.pendingCount", { count: formatNumber(data.orders_by_status.PENDING ?? 0) })}
        />
        <KpiCard
          label={t("dashboard:web.completedToday")}
          value={formatNumber(data.orders_completed_today)}
          icon={CheckCircle2}
          hint={t("dashboard:web.completedTodayHint")}
        />
        <KpiCard
          label={t("dashboard:web.activeStaff")}
          value={formatNumber(data.active_employees)}
          icon={Users}
          hint={t("dashboard:web.activeStaffHint")}
        />
        <KpiCard
          label={t("dashboard:web.completionRate")}
          value={
            production.data
              ? `${formatNumber(Math.round(production.data.completion_rate_percent))}%`
              : "—"
          }
          icon={Activity}
          hint={t("dashboard:web.completionRateHint")}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <KpiCard
          label={t("dashboard:web.targetsConfigured")}
          value={formatNumber(data.targets_total)}
          icon={Target}
        />
        <KpiCard
          label={t("dashboard:web.completionCredits")}
          value={formatNumber(data.completion_credits_total)}
          icon={Trophy}
          hint={t("dashboard:web.completionCreditsHint")}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("dashboard:web.ordersByStatus")}</CardTitle>
            <CardDescription>
              {t("dashboard:web.ordersByStatusDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {hasStatusData ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={60}
                      outerRadius={90}
                      paddingAngle={2}
                      strokeWidth={1}
                    >
                      {statusData.map((entry) => (
                        <Cell key={entry.key} fill={STATUS_COLORS[entry.key]} />
                      ))}
                    </Pie>
                    <ChartTooltip
                      contentStyle={{
                        borderRadius: 8,
                        border: "1px solid var(--border)",
                        background: "var(--popover)",
                        color: "var(--popover-foreground)",
                        fontSize: 12,
                      }}
                    />
                    <Legend
                      verticalAlign="bottom"
                      height={28}
                      formatter={(value) => (
                        <span className="text-xs text-muted-foreground">{value}</span>
                      )}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={ClipboardList}
                title={t("dashboard:web.noOrdersRecorded")}
                description={t("dashboard:web.noOrdersRecordedDescription")}
                className="py-10"
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("dashboard:web.employeesByDepartment")}</CardTitle>
            <CardDescription>
              {t("dashboard:web.employeesByDepartmentDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {departmentData.length > 0 ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={departmentData} margin={{ left: -20, right: 8 }}>
                    <XAxis
                      dataKey="name"
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 12 }}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 12 }}
                    />
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)" }}
                      contentStyle={{
                        borderRadius: 8,
                        border: "1px solid var(--border)",
                        background: "var(--popover)",
                        color: "var(--popover-foreground)",
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="value" name={t("dashboard:web.employeesSeries")} radius={[6, 6, 0, 0]} fill="var(--chart-1)" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={Users}
                title={t("dashboard:web.noDepartmentMemberships")}
                description={t("dashboard:web.noDepartmentMembershipsDescription")}
                className="py-10"
              />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Card className="gap-0 py-0">
          <CardHeader className="border-b border-border py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <CardTitle>{t("dashboard:recentOrders.title")}</CardTitle>
                <CardDescription>{t("dashboard:recentOrders.title")}</CardDescription>
              </div>
              <Can permission="orders.view_order">
                <Button variant="outline" size="sm" asChild>
                  <Link to="/orders">{t("common:actions.viewAll")}</Link>
                </Button>
              </Can>
            </div>
          </CardHeader>
          <CardContent className="py-0">
            {data.recent_orders.length === 0 ? (
              <EmptyState
                icon={ClipboardList}
                title={t("dashboard:web.noOrdersYet")}
                description={t("dashboard:web.noOrdersYetDescription")}
                className="py-10"
              />
            ) : (
              <ul className="divide-y divide-border">
                {data.recent_orders.map((order) => (
                  <li key={order.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{order.order_number}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {order.cutting_man?.full_name ?? t("common:labels.unassigned")} ·{" "}
                        {order.operator?.full_name ?? t("common:labels.unassigned")}
                      </p>
                    </div>
                    <OverallStatusBadge status={order.overall_status} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("dashboard:web.employeesByRole")}</CardTitle>
            <CardDescription>{t("dashboard:web.employeesByRoleDescription")}</CardDescription>
          </CardHeader>
          <CardContent>
            {roleData.length === 0 ? (
              <EmptyState
                icon={Users}
                title={t("dashboard:web.noRoleAssignments")}
                description={t("dashboard:web.noRoleAssignmentsDescription")}
                className="py-10"
              />
            ) : (
              <ul className="space-y-3">
                {roleData
                  .sort((a, b) => b.value - a.value)
                  .map((entry) => (
                    <li key={entry.name} className="flex items-center justify-between gap-3">
                      <Badge variant="outline">{entry.name}</Badge>
                      <span className="text-sm font-medium tabular">
                        {formatNumber(entry.value)}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {production.isError ? (
        <Alert>
          <AlertDescription>
            {t("dashboard:web.completionUnavailable", { message: String((production.error as Error)?.message ?? "") })}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}

/**
 * Permission-aware landing page.
 *
 * Accounts without report access get a personal workspace instead of a denial
 * wall, so every employee can sign in and reach the screens their roles grant.
 */
export function DashboardPage() {
  const { can } = useAccess()
  return can("reports.view_reports") ? <ReportsDashboard /> : <PersonalDashboard />
}
