import { ArrowLeft, Loader2, RefreshCw, UserMinus, UserPlus } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"

import { useAccess } from "@/app/access"
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { Alert, AlertDescription, Checkbox, Separator } from "@/components/ui/misc"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  useAddDepartmentMember,
  useDepartment,
  useDepartmentMembers,
  useEmployeeDirectory,
  useEndMembership,
  useSetPrimaryMembership,
  useUpdateDepartment,
} from "@/features/rbac/hooks"
import type { DepartmentMembership } from "@/features/rbac/types"
import { normalizeError } from "@/lib/api/errors"
import { formatDate, formatDateTime } from "@/lib/format"

export function DepartmentDetailsPage() {
  const { t } = useTranslation()
  const { departmentId } = useParams<{ departmentId: string }>()
  const { can } = useAccess()
  const query = useDepartment(departmentId)
  const update = useUpdateDepartment(departmentId ?? "")
  const members = useDepartmentMembers(departmentId, true)
  const directory = useEmployeeDirectory(Boolean(departmentId))
  const addMember = useAddDepartmentMember(departmentId ?? "")
  const endMembership = useEndMembership(departmentId ?? "")
  const setPrimary = useSetPrimaryMembership(departmentId ?? "")

  const [formError, setFormError] = React.useState<string | null>(null)
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [isProduction, setIsProduction] = React.useState(true)
  const [selectedUser, setSelectedUser] = React.useState("")
  const [makePrimary, setMakePrimary] = React.useState(false)
  const [ending, setEnding] = React.useState<DepartmentMembership | null>(null)
  const [showEnded, setShowEnded] = React.useState(false)

  React.useEffect(() => {
    if (!query.data) return
    setName(query.data.name)
    setDescription(query.data.description)
    setIsProduction(query.data.is_production)
  }, [query.data])

  if (!departmentId) {
    return (
      <ErrorState
        error={new Error(t("users:departmentDetails.invalidLink"))}
        title={t("users:departmentDetails.invalidLink")}
      />
    )
  }
  if (query.isPending)
    return <LoadingState label={t("users:departmentDetails.loading")} />;
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/admin/departments">
            <ArrowLeft className="size-4" />
            {t("users:departmentDetails.backToDepartments")}
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title={t("users:departmentDetails.loadError")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const department = query.data
  const canManageDepartment = can("departments.manage_departments")
  const canManageMembers = can("departments.manage_members")

  const visibleMemberships = (members.data ?? []).filter((membership) =>
    showEnded ? true : membership.ended_at === null,
  )

  const saveDetails = async () => {
    setFormError(null)
    try {
      await update.mutateAsync({ name, description, is_production: isProduction })
      toast.success(t("users:departmentDetails.updatedToast"))
    } catch (error) {
      setFormError(normalizeError(error).detail)
    }
  }

  const toggleActive = async () => {
    try {
      await update.mutateAsync({ is_active: !department.is_active })
      toast.success(
        t(
          department.is_active
            ? "users:departmentDetails.deactivatedToast"
            : "users:departmentDetails.activatedToast",
          { code: department.code },
        ),
      )
    } catch (error) {
      toast.error(normalizeError(error).detail)
    }
  }

  const submitMember = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedUser) {
      toast.error(t("users:departmentDetails.selectEmployeeError"))
      return
    }
    try {
      await addMember.mutateAsync({ userId: selectedUser, isPrimary: makePrimary })
      toast.success(t("users:departmentDetails.memberAddedToast"))
      setSelectedUser("")
      setMakePrimary(false)
    } catch (error) {
      toast.error(normalizeError(error).detail)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={department.name}
        description={
          department.description || t("users:departmentDetails.noDescription")
        }
        crumbs={[
          { label: t("users:departmentDetails.departments"), to: "/admin/departments" },
          { label: department.code },
        ]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/departments">
                <ArrowLeft className="size-4" />
                {t("users:departmentDetails.departments")}
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("users:departmentDetails.refresh")}
            </Button>
            {canManageDepartment ? (
              <Button
                variant={department.is_active ? "destructive" : "default"}
                size="sm"
                disabled={update.isPending}
                onClick={() => void toggleActive()}
              >
                {department.is_active
                  ? t("users:departmentDetails.deactivate")
                  : t("users:departmentDetails.activate")}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{department.code}</code>
        <Badge variant={department.is_active ? "success" : "neutral"}>
          {department.is_active
            ? t("users:departmentDetails.active")
            : t("users:departmentDetails.inactive")}
        </Badge>
        <Badge variant={department.is_production ? "info" : "outline"}>
          {department.is_production
            ? t("users:departmentDetails.production")
            : t("users:departmentDetails.support")}
        </Badge>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <Card>
          <CardHeader>
            <CardTitle>{t("users:departmentDetails.detailsTitle")}</CardTitle>
            <CardDescription>
              {t("users:departmentDetails.detailsDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {formError ? (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="dept-name">
                {t("users:departmentDetails.name")}
              </Label>
              <Input
                id="dept-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={!canManageDepartment}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dept-description">
                {t("users:departmentDetails.descriptionLabel")}
              </Label>
              <Textarea
                id="dept-description"
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={!canManageDepartment}
              />
            </div>

            <div className="flex items-start gap-2">
              <Checkbox
                id="dept-production"
                checked={isProduction}
                disabled={!canManageDepartment}
                onCheckedChange={(checked) => setIsProduction(checked === true)}
              />
              <div>
                <Label htmlFor="dept-production">
                  {t("users:departmentDetails.productionLabel")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t("users:departmentDetails.productionHint")}
                </p>
              </div>
            </div>

            {canManageDepartment ? (
              <Button size="sm" onClick={() => void saveDetails()} disabled={update.isPending}>
                {update.isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("users:userAccess.saving")}
                  </>
                ) : (
                  t("users:departmentDetails.saveDetails")
                )}
              </Button>
            ) : null}

            <Separator />
            <p className="text-xs text-muted-foreground">
              {t("users:departmentDetails.created", {
                date: formatDate(department.created_at),
              })}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("users:departmentDetails.membersTitle")}</CardTitle>
            <CardDescription>
              {t("users:departmentDetails.membersDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {canManageMembers ? (
              <form
                onSubmit={(event) => void submitMember(event)}
                className="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
              >
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Select
                    value={selectedUser}
                    onValueChange={setSelectedUser}
                    disabled={directory.isPending}
                  >
                    <SelectTrigger aria-label={t("users:departmentDetails.employeeToAdd")}>
                      <SelectValue
                        placeholder={
                          directory.isPending
                            ? t("users:departmentDetails.loadingEmployees")
                            : t("users:departmentDetails.selectEmployee")
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {(directory.data ?? []).map((employee) => (
                        <SelectItem key={employee.id} value={employee.id}>
                          {employee.full_name} · {employee.employee_code}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="submit" size="sm" disabled={addMember.isPending}>
                    <UserPlus className="size-4" />
                    {t("users:departmentDetails.add")}
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="primary-membership"
                    checked={makePrimary}
                    onCheckedChange={(checked) => setMakePrimary(checked === true)}
                  />
                  <Label htmlFor="primary-membership" className="text-xs">
                    {t("users:departmentDetails.primaryHint")}
                  </Label>
                </div>
              </form>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("users:departmentDetails.manageMembersRequires")}
              </p>
            )}

            <div className="flex items-center gap-2">
              <Checkbox
                id="show-ended"
                checked={showEnded}
                onCheckedChange={(checked) => setShowEnded(checked === true)}
              />
              <Label htmlFor="show-ended" className="text-xs">
                {t("users:departmentDetails.includeEnded")}
              </Label>
            </div>

            {members.isPending ? (
              <TableSkeleton rows={3} columns={3} />
            ) : members.isError ? (
              <ErrorState error={members.error} onRetry={() => void members.refetch()} />
            ) : visibleMemberships.length === 0 ? (
              <EmptyState
                title={t("users:departmentDetails.emptyTitle")}
                description={t("users:departmentDetails.emptyDescription")}
                className="py-10"
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("users:departmentDetails.column.employee")}</TableHead>
                    <TableHead>{t("users:departmentDetails.column.primary")}</TableHead>
                    <TableHead>{t("users:departmentDetails.column.joined")}</TableHead>
                    <TableHead>{t("users:departmentDetails.column.ended")}</TableHead>
                    <TableHead className="text-right">
                      {t("users:departmentDetails.column.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleMemberships.map((membership) => (
                    <TableRow key={membership.id}>
                      <TableCell>
                        <Link
                          to={`/admin/users/${membership.user_id}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {membership.user_label}
                        </Link>
                      </TableCell>
                      <TableCell>
                        {membership.is_primary ? (
                          <Badge variant="info">
                            {t("users:departmentDetails.primary")}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(membership.created_at)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {membership.ended_at ? formatDate(membership.ended_at) : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {canManageMembers && !membership.ended_at ? (
                          <div className="flex justify-end gap-1">
                            {!membership.is_primary ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={setPrimary.isPending}
                                onClick={async () => {
                                  try {
                                    await setPrimary.mutateAsync(membership.id)
                                    toast.success(
                                      t(
                                        "users:departmentDetails.primaryUpdatedToast",
                                      ),
                                    )
                                  } catch (error) {
                                    toast.error(normalizeError(error).detail)
                                  }
                                }}
                              >
                                {t("users:departmentDetails.setPrimary")}
                              </Button>
                            ) : null}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setEnding(membership)}
                            >
                              <UserMinus className="size-4" />
                              {t("users:departmentDetails.end")}
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {ending ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setEnding(null)}
          title={t("users:departmentDetails.endTitle")}
          destructive
          confirmLabel={t("users:departmentDetails.endConfirm")}
          pending={endMembership.isPending}
          description={
            <>
              <p>
                {t("users:departmentDetails.endDescriptionName", {
                  name: ending.user_label,
                  department: department.name,
                })}
              </p>
              <p>{t("users:departmentDetails.endDescriptionRow")}</p>
            </>
          }
          onConfirm={async () => {
            try {
              await endMembership.mutateAsync(ending.id)
              toast.success(t("users:departmentDetails.endedToast"))
              setEnding(null)
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}

      <p className="text-xs text-muted-foreground">
        {t("users:departmentDetails.lastUpdated", {
          date: formatDateTime(department.updated_at),
        })}
      </p>
    </div>
  )
}
