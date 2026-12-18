import { ArrowLeft, Loader2, Plus, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { toast } from "sonner"

import { useAccess } from "@/app/access"
import { EmptyState, ErrorState, LoadingState } from "@/components/feedback/states"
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
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { employeesApi } from "@/features/employees/api"
import {
  useAssignRole,
  usePermissionCatalogue,
  useRemoveRestriction,
  useRevokeRole,
  useRoles,
  useSetRestriction,
  useSetSuperuser,
  useUserEffectiveAccess,
  useUserRestrictions,
  useUserRoles,
} from "@/features/rbac/hooks"
import type { ScopeRestriction, UserRoleAssignment } from "@/features/rbac/types"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import { formatDateTime, formatNumber } from "@/lib/format"
import type { ScopeType } from "@/lib/api/types"

function RoleAssignments({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const [includeRevoked, setIncludeRevoked] = React.useState(false)
  const assignments = useUserRoles(userId, includeRevoked)
  const roles = useRoles({ page_size: 200, is_active: true, ordering: "name" })
  const assign = useAssignRole(userId)
  const revoke = useRevokeRole(userId)
  const [roleId, setRoleId] = React.useState("")
  const [revoking, setRevoking] = React.useState<UserRoleAssignment | null>(null)

  const assignedRoleIds = new Set(
    (assignments.data ?? [])
      .filter((assignment) => assignment.revoked_at === null)
      .map((assignment) => assignment.role.id),
  )
  const available = (roles.data?.results ?? []).filter(
    (role) => !assignedRoleIds.has(role.id),
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("users:userAccess.roleAssignTitle")}</CardTitle>
        <CardDescription>
          {t("users:userAccess.roleAssignDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Select value={roleId} onValueChange={setRoleId} disabled={roles.isPending}>
            <SelectTrigger aria-label={t("users:userAccess.roleToAssign")}>
              <SelectValue
                placeholder={
                  roles.isPending
                    ? t("users:userAccess.loadingRoles")
                    : available.length === 0
                      ? t("users:userAccess.noMoreRoles")
                      : t("users:userAccess.selectRole")
                }
              />
            </SelectTrigger>
            <SelectContent>
              {available.map((role) => (
                <SelectItem key={role.id} value={role.id}>
                  {role.name} · {role.code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            disabled={!roleId || assign.isPending}
            onClick={async () => {
              try {
                await assign.mutateAsync(roleId)
                toast.success(t("users:userAccess.assignedToast"))
                setRoleId("")
              } catch (error) {
                toast.error(normalizeError(error).detail)
              }
            }}
          >
            {assign.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("users:userAccess.assigning")}
              </>
            ) : (
              <>
                <Plus className="size-4" />
                {t("users:userAccess.assignRole")}
              </>
            )}
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Checkbox
            id="include-revoked"
            checked={includeRevoked}
            onCheckedChange={(checked) => setIncludeRevoked(checked === true)}
          />
          <Label htmlFor="include-revoked" className="text-xs">
            {t("users:userAccess.includeRevoked")}
          </Label>
        </div>

        {assignments.isPending ? (
          <LoadingState label={t("users:userAccess.loadingAssignments")} />
        ) : assignments.isError ? (
          <ErrorState
            error={assignments.error}
            onRetry={() => void assignments.refetch()}
          />
        ) : (assignments.data ?? []).length === 0 ? (
          <EmptyState
            icon={ShieldAlert}
            title={t("users:userAccess.noRolesTitle")}
            description={t("users:userAccess.noRolesDescription")}
            className="py-8"
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {(assignments.data ?? []).map((assignment) => (
              <li
                key={assignment.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <div>
                  <p className="text-sm font-medium">
                    {assignment.role.name}{" "}
                    <code className="text-xs text-muted-foreground">
                      {assignment.role.code}
                    </code>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("users:userAccess.assignedAt", {
                      date: formatDateTime(assignment.created_at),
                    })}
                    {assignment.assigned_by_label
                      ? t("users:userAccess.assignedBy", {
                          name: assignment.assigned_by_label,
                        })
                      : ""}
                    {assignment.revoked_at
                      ? t("users:userAccess.revokedAt", {
                          date: formatDateTime(assignment.revoked_at),
                        })
                      : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {assignment.revoked_at ? (
                    <Badge variant="neutral">
                      {t("users:userAccess.revoked")}
                    </Badge>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setRevoking(assignment)}
                    >
                      <Trash2 className="size-4" />
                      {t("users:userAccess.revoke")}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {revoking ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setRevoking(null)}
          title={t("users:userAccess.revokeTitle", {
            role: revoking.role.name,
          })}
          destructive
          confirmLabel={t("users:userAccess.revokeConfirm")}
          pending={revoke.isPending}
          description={
            <p>{t("users:userAccess.revokeDescription")}</p>
          }
          onConfirm={async () => {
            try {
              await revoke.mutateAsync(revoking.id)
              toast.success(t("users:userAccess.revokedToast"))
              setRevoking(null)
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}
    </Card>
  )
}

function ScopeRestrictions({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const restrictions = useUserRestrictions(userId)
  const catalogue = usePermissionCatalogue()
  const setRestriction = useSetRestriction(userId)
  const removeRestriction = useRemoveRestriction(userId)
  const [permissionKey, setPermissionKey] = React.useState("")
  const [scope, setScope] = React.useState<ScopeType | "">("")
  const [removing, setRemoving] = React.useState<ScopeRestriction | null>(null)

  const selectedPermission = (catalogue.data ?? []).find(
    (permission) => permission.key === permissionKey,
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("users:userAccess.scopeTitle")}</CardTitle>
        <CardDescription>
          {t("users:userAccess.scopeDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Select
              value={permissionKey}
              onValueChange={(value) => {
                setPermissionKey(value)
                setScope("")
              }}
              disabled={catalogue.isPending}
            >
              <SelectTrigger aria-label={t("users:userAccess.permissionToRestrict")}>
                <SelectValue placeholder={t("users:userAccess.selectPermission")} />
              </SelectTrigger>
              <SelectContent>
                {(catalogue.data ?? []).map((permission) => (
                  <SelectItem key={permission.key} value={permission.key}>
                    {permission.key}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={scope || undefined}
              onValueChange={(value) => setScope(value as ScopeType)}
              disabled={!selectedPermission}
            >
              <SelectTrigger aria-label={t("users:userAccess.restrictedScope")}>
                <SelectValue placeholder={t("users:userAccess.selectScope")} />
              </SelectTrigger>
              <SelectContent>
                {(selectedPermission?.supported_scopes ?? []).map((option) => (
                  <SelectItem key={option} value={option}>
                    {enumLabel("scope", option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            size="sm"
            disabled={!permissionKey || !scope || setRestriction.isPending}
            onClick={async () => {
              try {
                await setRestriction.mutateAsync({
                  permission: permissionKey,
                  scope: scope as ScopeType,
                })
                toast.success(t("users:userAccess.savedToast"))
                setPermissionKey("")
                setScope("")
              } catch (error) {
                toast.error(normalizeError(error).detail)
              }
            }}
          >
            {setRestriction.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("users:userAccess.saving")}
              </>
            ) : (
              t("users:userAccess.saveRestriction")
            )}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("users:userAccess.scopeHint")}
          </p>
        </div>

        {restrictions.isPending ? (
          <LoadingState label={t("users:userAccess.loadingRestrictions")} />
        ) : restrictions.isError ? (
          <ErrorState
            error={restrictions.error}
            onRetry={() => void restrictions.refetch()}
          />
        ) : (restrictions.data ?? []).length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title={t("users:userAccess.noRestrictionsTitle")}
            description={t("users:userAccess.noRestrictionsDescription")}
            className="py-8"
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {(restrictions.data ?? []).map((restriction) => (
              <li
                key={restriction.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <div>
                  <code className="text-sm">{restriction.permission_key}</code>
                  <p className="text-xs text-muted-foreground">
                    {t("users:userAccess.restrictedTo", {
                      scope: enumLabel("scope", restriction.scope),
                      date: formatDateTime(restriction.created_at),
                    })}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setRemoving(restriction)}
                >
                  <Trash2 className="size-4" />
                  {t("users:userAccess.remove")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {removing ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setRemoving(null)}
          title={t("users:userAccess.removeTitle")}
          destructive
          confirmLabel={t("users:userAccess.remove")}
          pending={removeRestriction.isPending}
          description={
            <p>
              {t("users:userAccess.removeDescription", {
                permission: removing.permission_key,
              })}
            </p>
          }
          onConfirm={async () => {
            try {
              await removeRestriction.mutateAsync(removing.permission_key)
              toast.success(t("users:userAccess.removedToast"))
              setRemoving(null)
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}
    </Card>
  )
}

export function UserAccessPage() {
  const { t } = useTranslation()
  const { userId } = useParams<{ userId: string }>()
  const { isSuperuser, can } = useAccess()
  const employee = useQuery({
    queryKey: ["employees", "detail", userId],
    queryFn: () => employeesApi.get(userId as string),
    enabled: Boolean(userId),
  })
  const effective = useUserEffectiveAccess(userId)
  const setSuperuser = useSetSuperuser(userId ?? "")
  const [confirmSuperuser, setConfirmSuperuser] = React.useState(false)

  if (!userId)
    return (
      <ErrorState
        error={new Error(t("users:userAccess.invalidLink"))}
        title={t("users:userAccess.invalidLink")}
      />
    )
  if (employee.isPending)
    return <LoadingState label={t("users:userAccess.loading")} />;
  if (employee.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/employees">
            <ArrowLeft className="size-4" />
            {t("users:userAccess.backToEmployees")}
          </Link>
        </Button>
        <ErrorState
          error={employee.error}
          title={t("users:userAccess.loadError")}
          onRetry={() => void employee.refetch()}
        />
      </div>
    )
  }

  const person = employee.data
  const canManageUsers = can("users.manage_users")
  const canManageScopes = can("scopes.manage_user_restrictions")
  const canManageSuperusers = can("system.manage_superusers") || isSuperuser
  const isTargetSuperuser = Boolean(effective.data?.is_superuser)

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("users:userAccess.title")}
        description={`${person.full_name} · ${person.employee_code}`}
        crumbs={[
          { label: t("users:userAccess.employeesCrumb"), to: "/employees" },
          { label: person.employee_code, to: `/employees/${person.id}` },
          { label: t("users:userAccess.accessCrumb") },
        ]}
        actions={
          <Button variant="outline" size="sm" asChild>
            <Link to={`/employees/${person.id}`}>
              <ArrowLeft className="size-4" />
              {t("users:userAccess.profileButton")}
            </Link>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={person.is_active ? "success" : "neutral"}>
          {person.is_active
            ? t("common:labels.active")
            : t("common:labels.inactive")}
        </Badge>
        {person.roles.map((role) => (
          <Badge key={role} variant="outline">
            {role}
          </Badge>
        ))}
        {isTargetSuperuser ? (
          <Badge variant="destructive">
            <ShieldAlert aria-hidden="true" />
            {t("users:userAccess.superuser")}
          </Badge>
        ) : null}
      </div>

      {isTargetSuperuser ? (
        <Alert variant="warning">
          <ShieldAlert />
          <AlertDescription>
            {t("users:userAccess.superuserAlert")}
          </AlertDescription>
        </Alert>
      ) : null}

      {canManageUsers ? (
        <RoleAssignments userId={person.id} />
      ) : (
        <Alert>
          <AlertDescription>
            {t("users:userAccess.roleAssignRequires")}
          </AlertDescription>
        </Alert>
      )}

      {canManageScopes ? (
        <ScopeRestrictions userId={person.id} />
      ) : (
        <Alert>
          <AlertDescription>
            {t("users:userAccess.scopeRequires")}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t("users:userAccess.effectiveTitle")}</CardTitle>
          <CardDescription>
            {t("users:userAccess.effectiveDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {effective.isPending ? (
            <LoadingState label={t("users:userAccess.resolving")} />
          ) : effective.isError ? (
            <ErrorState error={effective.error} onRetry={() => void effective.refetch()} />
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {t("users:userAccess.effectiveSummary", {
                  permissions: formatNumber(
                    Object.keys(effective.data.permissions).length,
                  ),
                  restrictions: formatNumber(
                    Object.keys(effective.data.restrictions).length,
                  ),
                })}
              </p>
              <Separator className="my-3" />
              <ul className="grid gap-2 sm:grid-cols-2">
                {Object.entries(effective.data.permissions)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, grants]) => (
                    <li key={key} className="rounded-md border border-border p-2">
                      <code className="text-xs">{key}</code>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {grants.map((grant, index) => (
                          <Badge key={`${key}-${index}`} variant="outline">
                            {enumLabel("scope", grant.scope)}
                          </Badge>
                        ))}
                      </div>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </CardContent>
      </Card>

      {canManageSuperusers ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("users:userAccess.superuserTitle")}</CardTitle>
            <CardDescription>
              {t("users:userAccess.superuserDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant={isTargetSuperuser ? "destructive" : "outline"}
              size="sm"
              disabled={setSuperuser.isPending}
              onClick={() => setConfirmSuperuser(true)}
            >
              {isTargetSuperuser
                ? t("users:userAccess.revokeSuperuser")
                : t("users:userAccess.grantSuperuser")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {confirmSuperuser ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setConfirmSuperuser(false)}
          title={
            isTargetSuperuser
              ? t("users:userAccess.revokeSuperuserTitle")
              : t("users:userAccess.grantSuperuserTitle")
          }
          destructive={isTargetSuperuser}
          confirmLabel={
            isTargetSuperuser
              ? t("users:userAccess.revokeConfirmShort")
              : t("users:userAccess.grantConfirmShort")
          }
          pending={setSuperuser.isPending}
          description={
            <p>
              {isTargetSuperuser
                ? t("users:userAccess.revokeSuperuserDesc")
                : t("users:userAccess.grantSuperuserDesc")}
            </p>
          }
          onConfirm={async () => {
            try {
              await setSuperuser.mutateAsync(!isTargetSuperuser)
              toast.success(
                isTargetSuperuser
                  ? t("users:userAccess.superuserRevokedToast")
                  : t("users:userAccess.superuserGrantedToast"),
              )
              setConfirmSuperuser(false)
              await effective.refetch()
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}
    </div>
  )
}
