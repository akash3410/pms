import { ArrowLeft, Power, RefreshCw, ShieldCheck, UserCog } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"

import { Can, useAccess } from "@/app/access"
import { ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/misc"
import {
  EditEmployeeDialog,
  EmployeeStatusDialog,
} from "@/features/employees/components/employee-dialogs"
import { employeesApi } from "@/features/employees/api"
import { enumLabel } from "@/i18n/labels"
import { formatDate, formatDateTime } from "@/lib/format"

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{value}</dd>
    </div>
  )
}

export function EmployeeDetailsPage() {
  const { t } = useTranslation()
  const { employeeId } = useParams<{ employeeId: string }>()
  const { can } = useAccess()
  const [editOpen, setEditOpen] = React.useState(false)
  const [statusOpen, setStatusOpen] = React.useState(false)

  const query = useQuery({
    queryKey: ["employees", "detail", employeeId],
    queryFn: () => employeesApi.get(employeeId as string),
    enabled: Boolean(employeeId),
  })

  if (!employeeId) {
    return (
      <ErrorState
        error={new Error(t("employees:details.invalidLink"))}
        title={t("employees:details.invalidLink")}
      />
    )
  }
  if (query.isPending)
    return <LoadingState label={t("employees:details.loading")} />;
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/employees">
            <ArrowLeft className="size-4" />
            {t("employees:details.backToEmployees")}
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title={t("employees:details.loadError")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const employee = query.data
  const canManageAccess = can("users.manage_users")

  return (
    <div className="space-y-5">
      <PageHeader
        title={employee.full_name}
        description={`${employee.employee_code} · ${employee.roles.join(", ") || t("employees:list.noRoles")}`}
        crumbs={[
          { label: t("employees:title"), to: "/employees" },
          { label: employee.employee_code },
        ]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/employees">
                <ArrowLeft className="size-4" />
                {t("employees:details.employees")}
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("employees:details.refresh")}
            </Button>
            <Can permission="employees.edit_employee">
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <UserCog className="size-4" />
                {t("employees:details.edit")}
              </Button>
            </Can>
            <Can permission="employees.deactivate_employee">
              <Button
                variant={employee.is_active ? "destructive" : "default"}
                size="sm"
                onClick={() => setStatusOpen(true)}
              >
                <Power className="size-4" />
                {employee.is_active
                  ? t("employees:details.deactivate")
                  : t("employees:details.reactivate")}
              </Button>
            </Can>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={employee.is_active ? "success" : "neutral"}>
          {employee.is_active
            ? t("employees:details.active")
            : t("employees:details.inactive")}
        </Badge>
        {employee.departments.map((department) => (
          <Badge key={department} variant="outline">
            {enumLabel("department", department)}
          </Badge>
        ))}
        {employee.email_verified_at ? (
          <Badge variant="success">
            {t("employees:details.emailVerified")}
          </Badge>
        ) : (
          <Badge variant="warning">
            {t("employees:details.emailUnverified")}
          </Badge>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("employees:details.account")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2">
              <Detail
                label={t("employees:details.fullName")}
                value={employee.full_name}
              />
              <Detail
                label={t("employees:details.employeeCode")}
                value={employee.employee_code}
              />
              <Detail
                label={t("employees:details.username")}
                value={employee.username}
              />
              <Detail
                label={t("employees:details.email")}
                value={employee.email || "—"}
              />
              <Detail
                label={t("employees:details.emailVerified")}
                value={
                  employee.email_verified_at
                    ? formatDateTime(employee.email_verified_at)
                    : t("employees:details.notVerified")
                }
              />
              <Detail
                label={t("employees:details.joined")}
                value={formatDate(employee.date_joined)}
              />
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("employees:details.access")}</CardTitle>
            <CardDescription>
              {t("employees:details.accessDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <p className="text-xs text-muted-foreground">
                {t("employees:details.activeRoles")}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {employee.roles.length === 0 ? (
                  <span className="text-sm text-muted-foreground">
                    {t("employees:details.noRoles")}
                  </span>
                ) : (
                  employee.roles.map((role) => (
                    <Badge key={role} variant="outline">
                      {role}
                    </Badge>
                  ))
                )}
              </div>
            </div>

            <div>
              <p className="text-xs text-muted-foreground">
                {t("employees:details.departments")}
              </p>
              <p className="text-sm font-medium">
                {employee.departments.length > 0
                  ? employee.departments
                      .map((department) => enumLabel("department", department))
                      .join(", ")
                  : t("employees:details.noDepartments")}
              </p>
            </div>

            {canManageAccess ? (
              <>
                <Separator />
                <Button variant="outline" size="sm" asChild>
                  <Link to={`/admin/users/${employee.id}`}>
                    <ShieldCheck className="size-4" />
                    {t("employees:details.manageAccess")}
                  </Link>
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("employees:details.accessNote")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Can permission="employees.edit_employee">
        <EditEmployeeDialog
          employee={employee}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      </Can>

      <Can permission="employees.deactivate_employee">
        <EmployeeStatusDialog
          employee={employee}
          open={statusOpen}
          onOpenChange={setStatusOpen}
        />
      </Can>
    </div>
  )
}
