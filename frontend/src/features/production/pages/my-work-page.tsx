import { CheckCircle2, ClipboardList, Loader2, RefreshCw, Wrench } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { toast } from "sonner"

import { useAccess } from "@/app/access"
import { EmptyState, ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { DataPagination } from "@/components/shared/pagination"
import { ProductionStatusBadge } from "@/components/shared/status-badge"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useSession } from "@/features/auth/session"
import {
  useOrders,
  useUpdateOrderStatus,
} from "@/features/orders/hooks"
import type { Order } from "@/features/orders/types"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import { formatDateTime, formatNumber } from "@/lib/format"
import type { DepartmentCode } from "@/lib/api/types"

const PAGE_SIZE = 10

/** Which department of this order belongs to the signed-in employee? */
function myDepartments(order: Order, userId: string): DepartmentCode[] {
  const departments: DepartmentCode[] = []
  if (order.cutting_man?.id === userId) departments.push("CUTTING")
  if (order.operator?.id === userId) departments.push("OPERATOR")
  return departments
}

/**
 * Quick completion control.
 *
 * Statuses are per department and the backend only accepts a transition from the
 * currently assigned employee (scope ASSIGNED) or a user with scope ALL. The
 * overall order status is recalculated server-side — never here.
 */
function CompleteButton({
  order,
  department,
}: {
  order: Order
  department: DepartmentCode
}) {
  const { t } = useTranslation()
  const mutation = useUpdateOrderStatus(order.id)
  const current =
    department === "CUTTING" ? order.cutting_status : order.operator_status

  if (current === "COMPLETED") {
    return (
      <Button variant="outline" size="sm" disabled>
        <CheckCircle2 className="size-4" />
        {enumLabel("production", "COMPLETED")}
      </Button>
    )
  }

  return (
    <Button
      size="sm"
      disabled={mutation.isPending}
      onClick={async () => {
        try {
          await mutation.mutateAsync({ status: "COMPLETED", department })
          toast.success(
            t("production:markedCompleted", { number: order.order_number }),
          )
        } catch (error) {
          toast.error(normalizeError(error).detail)
        }
      }}
    >
      {mutation.isPending ? (
        <>
          <Loader2 className="size-4 animate-spin" />
          {t("common:actions.saving")}
        </>
      ) : (
        <>
          <CheckCircle2 className="size-4" />
          {t("production:complete")}
        </>
      )}
    </Button>
  )
}

export function MyWorkPage() {
  const { t } = useTranslation()
  const { user } = useSession()
  const { hasScope } = useAccess()
  const [scope, setScope] = React.useState<"active" | "all">("active")
  const [page, setPage] = React.useState(1)

  // One permission-scoped fetch; the "mine" slice is derived from assignments.
  const query = useOrders({
    page_size: 100,
    ordering: "-updated_at",
  })

  if (!user)
    return <LoadingState label={t("production:loadingIdentity")} />
  if (query.isPending) return <LoadingState label={t("production:loading")} />
  if (query.isError) {
    return (
      <div className="space-y-5">
        <PageHeader
          title={t("production:title")}
          crumbs={[{ label: t("production:title") }]}
        />
        <ErrorState
          error={query.error}
          title={t("production:errorTitle")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const adminScope = hasScope("production.update_status", "ALL")

  const mine = query.data.results.filter(
    (order) => myDepartments(order, user.id).length > 0,
  )
  const filtered =
    scope === "active"
      ? mine.filter((order) => order.overall_status !== "COMPLETED")
      : mine

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const visible = filtered.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  )

  const pending = filtered.filter((order) =>
    myDepartments(order, user.id).some(
      (department) =>
        (department === "CUTTING" ? order.cutting_status : order.operator_status) ===
        "PENDING",
    ),
  ).length

  const myDepartmentLabels = Array.from(
    new Set(mine.flatMap((order) => myDepartments(order, user.id))),
  ).map((department) => enumLabel("department", department))

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("production:title")}
        description={t("production:description")}
        crumbs={[{ label: t("production:title") }]}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("production:refresh")}
            </Button>
            {adminScope ? (
              <Button variant="outline" size="sm" asChild>
                <Link to="/orders">
                  <ClipboardList className="size-4" />
                  {t("production:allOrders")}
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="py-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("production:kpi.assigned")}
            </p>
            <p className="text-2xl font-semibold tabular">
              {formatNumber(mine.length)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("production:kpi.awaiting")}
            </p>
            <p className="text-2xl font-semibold tabular">
              {formatNumber(pending)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-1">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("production:kpi.departments")}
            </p>
            <p className="text-sm font-medium">
              {myDepartmentLabels.join(" · ") || "—"}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("production:kpi.departmentsHint")}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b border-border py-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>{t("production:cardTitle")}</CardTitle>
              <CardDescription>
                {t("production:cardDescription")}
              </CardDescription>
            </div>
            <Tabs
              value={scope}
              onValueChange={(value) => {
                setScope(value as "active" | "all")
                setPage(1)
              }}
            >
              <TabsList>
                <TabsTrigger value="active">
                  {t("production:scope.active")}
                </TabsTrigger>
                <TabsTrigger value="all">{t("production:scope.all")}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardHeader>

        <CardContent className="py-0">
          {visible.length === 0 ? (
            <EmptyState
              icon={Wrench}
              title={
                scope === "active"
                  ? t("production:emptyActiveTitle")
                  : t("production:emptyAllTitle")
              }
              description={
                scope === "active"
                  ? t("production:emptyActiveDescription")
                  : t("production:emptyAllDescription")
              }
            />
          ) : (
            <ul className="divide-y divide-border">
              {visible.map((order) => {
                const departments = myDepartments(order, user.id)
                return (
                  <li key={order.id} className="space-y-3 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <Link
                          to={`/orders/${order.id}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {order.order_number}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {t("production:updated", {
                            date: formatDateTime(order.updated_at),
                          })}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">
                          {enumLabel("overall", order.overall_status)}
                        </Badge>
                        <Button variant="outline" size="sm" asChild>
                          <Link to={`/orders/${order.id}`}>
                            {t("production:details")}
                          </Link>
                        </Button>
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      {departments.map((department) => {
                        const status =
                          department === "CUTTING"
                            ? order.cutting_status
                            : order.operator_status
                        return (
                          <div
                            key={department}
                            className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
                          >
                            <div className="space-y-1">
                              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                                {enumLabel("department", department)}
                              </p>
                              <ProductionStatusBadge status={status} />
                            </div>
                            <CompleteButton order={order} department={department} />
                          </div>
                        )
                      })}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>

        {filtered.length > 0 ? (
          <DataPagination
            page={currentPage}
            pageSize={PAGE_SIZE}
            count={filtered.length}
            onPageChange={setPage}
          />
        ) : null}
      </Card>

      {query.data.count > query.data.results.length ? (
        <Alert>
          <AlertDescription>
            {t("production:truncatedNote", {
              shown: formatNumber(query.data.results.length),
              total: formatNumber(query.data.count),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}
