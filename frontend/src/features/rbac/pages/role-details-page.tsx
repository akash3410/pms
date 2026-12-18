import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  History,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
} from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { useAccess } from "@/app/access"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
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
import { Checkbox } from "@/components/ui/misc"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  useEmployeeDirectory,
  usePermissionCatalogue,
  useRole,
  useRoleHistory,
  useRolePermissions,
  useRoleUsers,
  useSetRoleActive,
  useSetRolePermissions,
  useUpdateRole,
} from "@/features/rbac/hooks"
import { userAccessApi } from "@/features/rbac/api"
import type {
  RoleAssignedUser,
  RolePermissionInput,
} from "@/features/rbac/types"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import { formatDate, formatDateTime, formatNumber, humanize } from "@/lib/format"
import type { ScopeType } from "@/lib/api/types"

function scopeLabel(scope: ScopeType) {
  return enumLabel("scope", scope)
}

/**
 * Role permission editor.
 *
 * The API replaces the whole grant set on PUT, so the editor keeps a local draft
 * and submits the complete list. Only scopes declared as supported by a
 * permission are offered — the backend rejects anything else.
 */
export function PermissionEditor({
  roleId,
  onDirtyChange,
}: {
  roleId: string
  onDirtyChange?: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const catalogue = usePermissionCatalogue()
  const current = useRolePermissions(roleId)
  const mutation = useSetRolePermissions(roleId)
  const [draft, setDraft] = React.useState<Record<string, ScopeType>>({})
  const [dirty, setDirty] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [query, setQuery] = React.useState("")
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(new Set())

  React.useEffect(() => {
    if (!current.data) return
    const next: Record<string, ScopeType> = {}
    for (const grant of current.data) {
      next[grant.permission.key] = grant.scope
    }
    setDraft(next)
    setDirty(false)
  }, [current.data])

  React.useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  if (catalogue.isPending || current.isPending) {
    return <LoadingState label={t("users:roleDetails.editor.loading")} />
  }
  if (catalogue.isError) {
    return <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />
  }
  if (current.isError) {
    return <ErrorState error={current.error} onRetry={() => void current.refetch()} />
  }

  const term = query.trim().toLowerCase()
  const matchesQuery = (permission: (typeof catalogue.data)[number]) =>
    !term ||
    permission.name.toLowerCase().includes(term) ||
    permission.key.toLowerCase().includes(term) ||
    permission.module.toLowerCase().includes(term)

  const grouped = new Map<string, typeof catalogue.data>()
  for (const permission of catalogue.data) {
    const list = grouped.get(permission.module) ?? []
    list.push(permission)
    grouped.set(permission.module, list)
  }

  // While searching, every match is shown regardless of collapse state.
  const sections = Array.from(grouped.entries())
    .map(([module, permissions]) => ({ module, permissions: permissions.filter(matchesQuery) }))
    .filter((section) => section.permissions.length > 0)

  // Prefer the broadest scope a permission supports.
  const preferredScope = (supported: readonly ScopeType[]): ScopeType | undefined =>
    supported.includes("ALL") ? "ALL" : supported[0]

  const activeCatalogue = catalogue.data.filter((permission) => permission.is_active)
  const selectedCount = Object.keys(draft).length
  const allSelected =
    activeCatalogue.length > 0 && activeCatalogue.every((permission) => permission.key in draft)

  const toggle = (key: string, supported: readonly ScopeType[]) => {
    setDraft((previous) => {
      const next = { ...previous }
      if (key in next) delete next[key]
      else {
        const preferred = preferredScope(supported)
        if (preferred) next[key] = preferred
      }
      return next
    })
    setDirty(true)
  }

  const setScope = (key: string, scope: ScopeType) => {
    setDraft((previous) => ({ ...previous, [key]: scope }))
    setDirty(true)
  }

  /** Grant or revoke a whole set of permissions in the local draft (never saves). */
  const applySelection = (
    permissions: readonly (typeof catalogue.data)[number][],
    select: boolean,
  ) => {
    const next = { ...draft }
    for (const permission of permissions) {
      if (!permission.is_active) continue
      if (select) {
        if (permission.key in next) continue
        const preferred = preferredScope(permission.supported_scopes)
        if (preferred) next[permission.key] = preferred
      } else {
        delete next[permission.key]
      }
    }
    const unchanged =
      Object.keys(next).length === Object.keys(draft).length &&
      Object.keys(next).every((key) => key in draft)
    if (unchanged) return
    setDraft(next)
    setDirty(true)
  }

  const toggleCollapsed = (module: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(module)) next.delete(module)
      else next.add(module)
      return next
    })
  }

  const reset = () => {
    const next: Record<string, ScopeType> = {}
    for (const grant of current.data ?? []) {
      next[grant.permission.key] = grant.scope
    }
    setDraft(next)
    setDirty(false)
    setError(null)
  }

  const save = async () => {
    setError(null)
    const permissions: RolePermissionInput[] = Object.entries(draft).map(
      ([permission, scope]) => ({ permission, scope }),
    )
    try {
      await mutation.mutateAsync(permissions)
      toast.success(t("users:roleDetails.editor.savedToast"))
      setDirty(false)
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  return (
    <div className="p-4">
      <div className="space-y-3 border-b border-border pb-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("users:roleDetails.editor.searchPlaceholder")}
            aria-label={t("users:roleDetails.editor.searchA11y")}
            className="flex h-9 w-full rounded-md border border-input bg-background pr-3 pl-8 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCollapsed(new Set())}
              disabled={collapsed.size === 0}
            >
              {t("users:roleDetails.editor.expandAll")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCollapsed(new Set(sections.map((section) => section.module)))}
              disabled={sections.every((section) => collapsed.has(section.module))}
            >
              {t("users:roleDetails.editor.collapseAll")}
            </Button>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => applySelection(activeCatalogue, true)}
              disabled={allSelected}
            >
              {t("users:roleDetails.editor.selectAll")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => applySelection(activeCatalogue, false)}
              disabled={selectedCount === 0}
            >
              {t("users:roleDetails.editor.clearAll")}
            </Button>
          </div>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-4 space-y-3">
        {sections.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("users:roleDetails.editor.noMatch", { query: query.trim() })}
          </p>
        ) : null}

        {sections.map(({ module, permissions }) => {
          const activeInModule = permissions.filter((permission) => permission.is_active)
          const selectedInModule = activeInModule.filter(
            (permission) => permission.key in draft,
          ).length
          const allInModule =
            activeInModule.length > 0 && selectedInModule === activeInModule.length
          const isCollapsed = collapsed.has(module) && !term

          return (
            <section
              key={module}
              className="overflow-hidden rounded-lg border border-border"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/40 px-3 py-2">
                <div className="flex items-center gap-2.5">
                  <Checkbox
                    id={`module-${module}`}
                    checked={
                      allInModule ? true : selectedInModule > 0 ? "indeterminate" : false
                    }
                    disabled={activeInModule.length === 0}
                    onCheckedChange={() => applySelection(permissions, !allInModule)}
                    aria-label={t("users:roleDetails.editor.selectModuleA11y", {
                      module: humanize(module),
                    })}
                  />
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(module)}
                    aria-expanded={!isCollapsed}
                    className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-foreground uppercase"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    )}
                    {humanize(module)}{" "}
                    <span className="font-normal text-muted-foreground normal-case">
                      ({selectedInModule}/{activeInModule.length})
                    </span>
                  </button>
                </div>

                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => applySelection(permissions, true)}
                    disabled={allInModule}
                    aria-label={t("users:roleDetails.editor.grantModuleA11y", {
                      module: humanize(module),
                    })}
                  >
                    {t("users:roleDetails.editor.selectAll")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => applySelection(permissions, false)}
                    disabled={selectedInModule === 0}
                    aria-label={t("users:roleDetails.editor.revokeModuleA11y", {
                      module: humanize(module),
                    })}
                  >
                    {t("users:roleDetails.editor.clear")}
                  </Button>
                </div>
              </div>

              {!isCollapsed ? (
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {permissions.map((permission) => {
                    const checked = permission.key in draft
                    return (
                      <li
                        key={permission.key}
                        className="border rounded-md p-3 shadow-sm flex flex-col gap-2 sm:items-center sm:justify-between"
                      >
                        <div className="flex items-start gap-2.5">
                          <Checkbox
                            id={`perm-${permission.key}`}
                            checked={checked}
                            disabled={!permission.is_active}
                            onCheckedChange={() =>
                              toggle(permission.key, permission.supported_scopes)
                            }
                            className="mt-0.5"
                          />
                          <div>
                            <Label
                              htmlFor={`perm-${permission.key}`}
                              className="text-sm font-medium"
                            >
                              {permission.name}
                            </Label>
                            <p className="text-xs text-muted-foreground">
                              <code>{permission.key}</code>
                              {!permission.is_active
                                ? t("users:roleDetails.editor.inactiveSuffix")
                                : ""}
                            </p>
                          </div>
                        </div>

                        <div className="w-full sm:w-44">
                          <Select
                            value={draft[permission.key] ?? ""}
                            onValueChange={(value) =>
                              setScope(permission.key, value as ScopeType)
                            }
                            disabled={!checked}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label={t("users:roleDetails.editor.scopeA11y", {
                                key: permission.key,
                              })}
                            >
                              <SelectValue
                                placeholder={t("users:roleDetails.editor.notGranted")}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {permission.supported_scopes.map((scope) => (
                                <SelectItem key={scope} value={scope}>
                                  {scopeLabel(scope)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </section>
          )
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
        <p className="text-sm text-muted-foreground">
          {t("users:roleDetails.editor.grantedSummary", {
            selected: formatNumber(selectedCount),
            total: formatNumber(catalogue.data.length),
          })}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={!dirty || mutation.isPending} onClick={reset}>
            {t("users:roleDetails.editor.reset")}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={!dirty || mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("common:actions.saving")}
              </>
            ) : (
              <>
                <Save className="size-4" />
                {t("users:roleDetails.editor.savePermissions")}
              </>
            )}
          </Button>
        </div>
      </div>

      {!dirty ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("users:roleDetails.editor.savingNote")}
        </p>
      ) : (
        <p className="mt-2 text-xs font-medium text-status-pending-foreground">
          {t("users:roleDetails.editor.unsaved")}
        </p>
      )}
    </div>
  )
}

function RoleHistory({ roleId }: { roleId: string }) {
  const { t } = useTranslation()
  const query = useRoleHistory(roleId)

  if (query.isPending)
    return <LoadingState label={t("users:roleDetails.history.loading")} />;
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (query.data.length === 0)
    return (
      <p className="p-6 text-sm text-muted-foreground">
        {t("users:roleDetails.history.empty")}
      </p>
    )

  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {query.data.map((event) => (
        <li key={event.id} className="flex flex-wrap items-start justify-between gap-2 p-3">
          <div>
            <p className="text-sm font-medium">{humanize(event.action.replace(/\./g, " "))}</p>
            <p className="text-xs text-muted-foreground">
              {event.actor_label || t("users:roleDetails.history.system")} ·{" "}
              {event.target_type}
            </p>
          </div>
          <span className="text-xs text-muted-foreground">
            {formatDateTime(event.created_at)}
          </span>
        </li>
      ))}
    </ul>
  )
}

function AssignedUserRow({
  assignment,
  canManage,
}: {
  assignment: RoleAssignedUser
  canManage: boolean
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const revoke = useMutation({
    mutationFn: () => userAccessApi.revokeRole(assignment.user_id, assignment.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["rbac"] }),
  })
  const [confirming, setConfirming] = React.useState(false)

  return (
    <>
      <TableRow>
        <TableCell>
          <div className="font-medium">{assignment.user_label || "—"}</div>
          <code className="text-xs text-muted-foreground">
            {assignment.employee_code}
          </code>
        </TableCell>
        <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
          {assignment.user_email || "—"}
        </TableCell>
        <TableCell>
          <Badge variant={assignment.user_is_active ? "success" : "neutral"}>
            {assignment.user_is_active
              ? t("common:labels.active")
              : t("common:labels.inactive")}
          </Badge>
        </TableCell>
        <TableCell className="text-sm text-muted-foreground">
          {formatDate(assignment.created_at)}
        </TableCell>
        <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
          {assignment.assigned_by_label || "—"}
        </TableCell>
        <TableCell className="text-right">
          {canManage ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              <UserMinus className="size-4" />
              {t("users:roleDetails.assignedUserRow.revoke")}
            </Button>
          ) : null}
        </TableCell>
      </TableRow>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("users:roleDetails.assignedUserRow.revokeTitle", {
          name: assignment.user_label,
        })}
        destructive
        confirmLabel={t("users:roleDetails.assignedUserRow.revokeConfirm")}
        pending={revoke.isPending}
        description={
          <>
            <p>{t("users:roleDetails.assignedUserRow.revokeDescription1")}</p>
            <p>{t("users:roleDetails.assignedUserRow.revokeDescription2")}</p>
          </>
        }
        onConfirm={async () => {
          try {
            await revoke.mutateAsync()
            toast.success(
              t("users:roleDetails.assignedUserRow.revokedToast", {
                name: assignment.user_label,
              }),
            )
            setConfirming(false)
          } catch (error) {
            toast.error(normalizeError(error).detail)
          }
        }}
      />
    </>
  )
}

function AssignUserDialog({
  roleId,
  assignedUserIds,
  onClose,
}: {
  roleId: string
  assignedUserIds: string[]
  onClose: () => void
}) {
  const { t } = useTranslation()
  const directory = useEmployeeDirectory()
  const queryClient = useQueryClient()
  const [userId, setUserId] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: (id: string) => userAccessApi.assignRole(id, roleId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["rbac"] }),
  })

  const options = (directory.data ?? []).filter(
    (employee) => !assignedUserIds.includes(employee.id),
  )

  const submit = async () => {
    if (!userId) return
    setError(null)
    try {
      await mutation.mutateAsync(userId)
      toast.success(t("users:roleDetails.assignDialog.assignedToast"))
      onClose()
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !mutation.isPending && !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("users:roleDetails.assignDialog.title")}</DialogTitle>
          <DialogDescription>
            {t("users:roleDetails.assignDialog.description")}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {error}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="assign-user">
            {t("users:roleDetails.assignDialog.employee")}
          </Label>
          {directory.isPending ? (
            <p className="text-sm text-muted-foreground">
              {t("users:roleDetails.assignDialog.loadingEmployees")}
            </p>
          ) : (
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger id="assign-user">
                <SelectValue
                  placeholder={t("users:roleDetails.assignDialog.selectEmployee")}
                />
              </SelectTrigger>
              <SelectContent>
                {options.map((employee) => (
                  <SelectItem key={employee.id} value={employee.id}>
                    {employee.full_name} · {employee.employee_code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!directory.isPending && options.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("users:roleDetails.assignDialog.allHaveRole")}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={!userId || mutation.isPending}
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("users:roleDetails.assignDialog.assigning")}
              </>
            ) : (
              t("users:roleDetails.assignDialog.assignRole")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AssignedUsersTab({
  roleId,
  assignedCount,
  canManage,
}: {
  roleId: string
  assignedCount: number
  canManage: boolean
}) {
  const { t } = useTranslation()
  const query = useRoleUsers(roleId)
  const [assignOpen, setAssignOpen] = React.useState(false)
  const [search, setSearch] = React.useState("")
  const [status, setStatus] = React.useState<"all" | "active" | "inactive">("all")

  if (query.isPending)
    return <LoadingState label={t("users:roleDetails.usersTab.loading")} />;
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const rows = query.data
  const assignedUserIds = rows.map((row) => row.user_id)
  const term = search.trim().toLowerCase()
  const filteredRows = rows.filter((row) => {
    if (status === "active" && !row.user_is_active) return false
    if (status === "inactive" && row.user_is_active) return false
    if (!term) return true
    return [row.user_label, row.employee_code, row.user_email].some((value) =>
      (value ?? "").toLowerCase().includes(term),
    )
  })

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {assignedCount === 0
            ? t("users:roleDetails.usersTab.none")
            : t("users:roleDetails.usersTab.activeCount", {
                count: assignedCount,
                formatted: formatNumber(assignedCount),
              })}
        </p>
        {canManage ? (
          <Button size="sm" onClick={() => setAssignOpen(true)}>
            <UserPlus className="size-4" />
            {t("users:roleDetails.usersTab.assignUser")}
          </Button>
        ) : null}
      </div>

      {rows.length > 0 ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("users:roleDetails.usersTab.searchPlaceholder")}
              aria-label={t("users:roleDetails.usersTab.searchA11y")}
              className="flex h-9 w-full rounded-md border border-input bg-background pr-3 pl-8 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
            />
          </div>
          <div className="sm:w-40">
            <Select
              value={status}
              onValueChange={(value) => setStatus(value as "all" | "active" | "inactive")}
            >
              <SelectTrigger
                size="sm"
                aria-label={t("users:roleDetails.usersTab.filterA11y")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("users:roleDetails.usersTab.allStatuses")}
                </SelectItem>
                <SelectItem value="active">
                  {t("users:roleDetails.usersTab.activeOnly")}
                </SelectItem>
                <SelectItem value="inactive">
                  {t("users:roleDetails.usersTab.inactiveOnly")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      ) : null}

      {rows.length > 0 && filteredRows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {t("users:roleDetails.usersTab.noMatch")}
        </p>
      ) : null}

      {filteredRows.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("users:roleDetails.usersTab.column.user")}</TableHead>
                <TableHead className="hidden sm:table-cell">
                  {t("users:roleDetails.usersTab.column.email")}
                </TableHead>
                <TableHead>{t("users:roleDetails.usersTab.column.status")}</TableHead>
                <TableHead>
                  {t("users:roleDetails.usersTab.column.assigned")}
                </TableHead>
                <TableHead className="hidden md:table-cell">
                  {t("users:roleDetails.usersTab.column.assignedBy")}
                </TableHead>
                <TableHead className="text-right">
                  {t("users:roleDetails.usersTab.column.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredRows.map((assignment) => (
                <AssignedUserRow
                  key={assignment.id}
                  assignment={assignment}
                  canManage={canManage}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {assignOpen ? (
        <AssignUserDialog
          roleId={roleId}
          assignedUserIds={assignedUserIds}
          onClose={() => setAssignOpen(false)}
        />
      ) : null}
    </div>
  )
}

function RoleSettingsTab({
  role,
  canManage,
  onToggleActive,
  pending,
}: {
  role: { code: string; is_active: boolean; is_system: boolean; created_at: string; updated_at: string }
  canManage: boolean
  onToggleActive: () => void
  pending: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-4 p-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{t("users:roleDetails.settings.identity")}</CardTitle>
          <CardDescription>
            {t("users:roleDetails.settings.identityDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              {t("users:roleDetails.settings.code")}
            </span>
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{role.code}</code>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              {t("users:roleDetails.settings.status")}
            </span>
            <Badge variant={role.is_active ? "success" : "neutral"}>
              {role.is_active
                ? t("common:labels.active")
                : t("common:labels.inactive")}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              {t("users:roleDetails.settings.created")}
            </span>
            <span>{formatDateTime(role.created_at)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              {t("users:roleDetails.settings.lastUpdated")}
            </span>
            <span>{formatDateTime(role.updated_at)}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("users:roleDetails.settings.lifecycle")}</CardTitle>
          <CardDescription>
            {t("users:roleDetails.settings.lifecycleDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {role.is_system ? (
            <Alert>
              <AlertDescription>
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Lock className="size-3.5" aria-hidden="true" />
                  {t("users:roleDetails.settings.systemRole")}
                </span>{" "}
                {t("users:roleDetails.settings.systemRoleHint")}
              </AlertDescription>
            </Alert>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {t("users:roleDetails.settings.deleteNote")}
          </p>
          {canManage ? (
            <Button variant="outline" size="sm" onClick={onToggleActive} disabled={pending}>
              {role.is_active
                ? t("users:roleDetails.settings.deactivateRole")
                : t("users:roleDetails.settings.activateRole")}
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}

export function RoleDetailsPage() {
  const { t } = useTranslation()
  const { roleId } = useParams<{ roleId: string }>()
  const navigate = useNavigate()
  const { can } = useAccess()
  const query = useRole(roleId)
  const setActive = useSetRoleActive()
  const updateRole = useUpdateRole(roleId ?? "")
  const [tab, setTab] = React.useState("permissions")
  const [dirty, setDirty] = React.useState(false)
  const [pendingNavigation, setPendingNavigation] = React.useState<
    { tab: string } | { leave: true } | null
  >(null)
  const [editing, setEditing] = React.useState(false)
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (query.data) {
      setName(query.data.name)
      setDescription(query.data.description)
    }
  }, [query.data])

  // Browser-level guard for reloads and tab closure while a draft is unsaved.
  React.useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", handler)
    return () => window.removeEventListener("beforeunload", handler)
  }, [dirty])

  if (!roleId)
    return (
      <ErrorState
        error={new Error(t("users:roleDetails.invalidLink"))}
        title={t("users:roleDetails.invalidLink")}
      />
    )
  if (query.isPending)
    return <LoadingState label={t("users:roleDetails.loading")} />;
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/admin/roles">
            <ArrowLeft className="size-4" />
            {t("users:roleDetails.backToRoles")}
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title={t("users:roleDetails.loadError")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const role = query.data
  const canManage = can("roles.manage_roles")

  const requestTabChange = (next: string) => {
    if (next === tab) return
    if (dirty) setPendingNavigation({ tab: next })
    else setTab(next)
  }

  const requestLeave = () => {
    if (dirty) setPendingNavigation({ leave: true })
    else navigate("/admin/roles")
  }

  const discardAndContinue = () => {
    setDirty(false)
    if (pendingNavigation && "tab" in pendingNavigation) setTab(pendingNavigation.tab)
    if (pendingNavigation && "leave" in pendingNavigation) navigate("/admin/roles")
    setPendingNavigation(null)
  }

  const saveDetails = async () => {
    setError(null)
    try {
      await updateRole.mutateAsync({ name, description })
      toast.success(t("users:roleDetails.updatedToast"))
      setEditing(false)
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  const toggleActive = async () => {
    try {
      await setActive.mutateAsync({ id: role.id, active: !role.is_active })
      toast.success(
        t(
          role.is_active
            ? "users:roleDetails.deactivatedToast"
            : "users:roleDetails.activatedToast",
          { code: role.code },
        ),
      )
    } catch (caught) {
      toast.error(normalizeError(caught).detail)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={role.name}
        description={
          role.description || t("users:roleDetails.noDescription")
        }
        crumbs={[
          { label: t("users:roleDetails.roles") },
          { label: role.code },
        ]}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={requestLeave}>
              <ArrowLeft className="size-4" />
              {t("users:roleDetails.roles")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("users:roleDetails.refresh")}
            </Button>
            {canManage ? (
              <Button size="sm" onClick={() => setEditing((value) => !value)}>
                {editing
                  ? t("users:roleDetails.cancelEdit")
                  : t("users:roleDetails.editDetails")}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{role.code}</code>
        <Badge variant={role.is_active ? "success" : "neutral"}>
          {role.is_active
            ? t("common:labels.active")
            : t("common:labels.inactive")}
        </Badge>
        {role.is_system ? (
          <Badge variant="info">
            <Lock aria-hidden="true" />
            {t("users:roleDetails.systemRole")}
          </Badge>
        ) : null}
        <Badge variant="outline">
          {t("users:roleDetails.permissionsCount", {
            count: formatNumber(role.permissions.length),
          })}
        </Badge>
        <Badge variant="outline">
          {t("users:roleDetails.usersCount", {
            count: role.assigned_user_count,
            formatted: formatNumber(role.assigned_user_count),
          })}
        </Badge>
      </div>

      {editing ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("users:roleDetails.editTitle")}</CardTitle>
            <CardDescription>
              {t("users:roleDetails.editDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="role-name">
                  {t("users:roleDetails.name")}
                </Label>
                <input
                  id="role-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="role-description">
                  {t("users:roleDetails.descriptionLabel")}
                </Label>
                <input
                  id="role-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
                />
              </div>
            </div>
            <Button size="sm" onClick={() => void saveDetails()} disabled={updateRole.isPending}>
              {updateRole.isPending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("common:actions.saving")}
                </>
              ) : (
                t("users:roleDetails.saveDetails")
              )}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card className="gap-0 overflow-hidden py-0">
        <Tabs value={tab} onValueChange={requestTabChange} className="gap-0">
          <div className="overflow-x-auto border-b border-border p-3 sm:p-4">
            <TabsList className="w-full sm:w-auto">
              <TabsTrigger value="permissions">
                <ShieldCheck className="size-4" />
                {t("users:roleDetails.tabs.permissions")}
              </TabsTrigger>
              <TabsTrigger value="users">
                <Users className="size-4" />
                {t("users:roleDetails.tabs.users")}
                {role.assigned_user_count > 0
                  ? ` (${formatNumber(role.assigned_user_count)})`
                  : ""}
              </TabsTrigger>
              <TabsTrigger value="history">
                <History className="size-4" />
                {t("users:roleDetails.tabs.history")}
              </TabsTrigger>
              <TabsTrigger value="settings">
                <Settings className="size-4" />
                {t("users:roleDetails.tabs.settings")}
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="permissions" className="pt-0">
            {canManage ? (
              <PermissionEditor roleId={role.id} onDirtyChange={setDirty} />
            ) : (
              <div className="p-4">
                <Alert>
                  <AlertDescription>
                    {t("users:roleDetails.manageRequires")}
                  </AlertDescription>
                </Alert>
                <ul className="mt-4 divide-y divide-border rounded-lg border border-border">
                  {role.permissions.map((grant) => (
                    <li
                      key={grant.permission.key}
                      className="flex items-center justify-between gap-2 p-3 text-sm"
                    >
                      <div>
                        <p className="font-medium">{grant.permission.name}</p>
                        <code className="text-xs text-muted-foreground">
                          {grant.permission.key}
                        </code>
                      </div>
                      <Badge variant="outline">{scopeLabel(grant.scope)}</Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </TabsContent>

          <TabsContent value="users" className="pt-0">
            <AssignedUsersTab
              roleId={role.id}
              assignedCount={role.assigned_user_count}
              canManage={canManage}
            />
          </TabsContent>

          <TabsContent value="history" className="pt-0">
            <RoleHistory roleId={role.id} />
          </TabsContent>

          <TabsContent value="settings" className="pt-0">
            <RoleSettingsTab
              role={role}
              canManage={canManage}
              onToggleActive={() => void toggleActive()}
              pending={setActive.isPending}
            />
          </TabsContent>
        </Tabs>
      </Card>

      <ConfirmDialog
        open={pendingNavigation !== null}
        onOpenChange={(next) => !next && setPendingNavigation(null)}
        title={t("users:roleDetails.discardTitle")}
        destructive
        confirmLabel={t("users:roleDetails.discardConfirm")}
        description={
          <p>{t("users:roleDetails.discardDescription")}</p>
        }
        onConfirm={discardAndContinue}
      />
    </div>
  )
}
