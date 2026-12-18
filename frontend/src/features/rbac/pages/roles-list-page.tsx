import { Copy, Loader2, Plus, ShieldCheck, Trash2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { Can, useAccess } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { FormField } from "@/components/shared/form-field"
import { FilterSelect, SearchInput, Toolbar } from "@/components/shared/list-toolbar"
import { DataPagination } from "@/components/shared/pagination"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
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
  useCreateRole,
  useDeleteRole,
  useRoles,
  useSetRoleActive,
} from "@/features/rbac/hooks"
import { rolesApi } from "@/features/rbac/api"
import type { Role } from "@/features/rbac/types"
import i18n from "@/i18n"
import { normalizeError } from "@/lib/api/errors"
import { formatDate } from "@/lib/format"
import { z } from "zod"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:roleNameRequired") })
    .max(80),
  code: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9_]*$/, {
      error: () => i18n.t("validation:underscoresOnly"),
    })
    .optional(),
  description: z.string().max(500).optional(),
})
type CreateValues = z.infer<typeof createSchema>

function CreateRoleDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const createRole = useCreateRole()
  const [formError, setFormError] = React.useState<string | null>(null)
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { name: "", code: "", description: "" },
  })

  React.useEffect(() => {
    if (open) {
      form.reset({ name: "", code: "", description: "" })
      setFormError(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      const role = await createRole.mutateAsync({
        name: values.name,
        description: values.description,
        ...(values.code ? { code: values.code } : {}),
      })
      toast.success(
        t("users:rolesList.createdToast", { code: role.code }),
      )
      onOpenChange(false)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field === "name" || field === "code" || field === "description") {
          form.setError(field, { message: messages.join(" ") })
        }
      }
    }
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !createRole.isPending && onOpenChange(next)}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("users:rolesList.create.title")}</DialogTitle>
          <DialogDescription>
            {t("users:rolesList.create.description")}
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {formError}
          </p>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="role_name"
            label={t("users:rolesList.create.name")}
            required
            error={form.formState.errors.name?.message}
          >
            <Input id="role_name" autoFocus {...form.register("name")} />
          </FormField>

          <FormField
            id="role_code"
            label={t("users:rolesList.create.code")}
            error={form.formState.errors.code?.message}
            description={t("users:rolesList.create.codeHint")}
          >
            <Input
              id="role_code"
              placeholder={t("users:rolesList.create.codePlaceholder")}
              {...form.register("code")}
            />
          </FormField>

          <FormField
            id="role_description"
            label={t("users:rolesList.create.descriptionLabel")}
            error={form.formState.errors.description?.message}
          >
            <Textarea id="role_description" rows={3} {...form.register("description")} />
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={createRole.isPending}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={createRole.isPending}>
              {createRole.isPending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("users:rolesList.create.creating")}
                </>
              ) : (
                t("users:rolesList.create.create")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DuplicateRoleDialog({
  role,
  onClose,
}: {
  role: Role
  onClose: () => void
}) {
  const { t } = useTranslation()
  const createRole = useCreateRole()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [formError, setFormError] = React.useState<string | null>(null)
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      name: `${role.name} (${t("users:rolesList.duplicateDialog.copySuffix")})`,
      code: "",
      description: role.description,
    },
  })

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      const created = await createRole.mutateAsync({
        name: values.name,
        description: values.description,
        ...(values.code ? { code: values.code } : {}),
      })
      // The API replaces the whole grant set, so copy the source role's grants.
      const grants = role.permissions.map((grant) => ({
        permission: grant.permission.key,
        scope: grant.scope,
        options: grant.options,
      }))
      try {
        await rolesApi.setPermissions(created.id, grants)
        toast.success(
          t("users:rolesList.duplicateDialog.createdToast", {
            code: created.code,
            count: grants.length,
          }),
        )
      } catch (error) {
        toast.error(
          t("users:rolesList.duplicateDialog.failedToast", {
            code: created.code,
            detail: normalizeError(error).detail,
          }),
        )
      }
      await queryClient.invalidateQueries({ queryKey: ["rbac"] })
      onClose()
      navigate(`/admin/roles/${created.id}`)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field === "name" || field === "code" || field === "description") {
          form.setError(field, { message: messages.join(" ") })
        }
      }
    }
  })

  return (
    <Dialog
      open
      onOpenChange={(next) => !createRole.isPending && !next && onClose()}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("users:rolesList.duplicateDialog.title", { code: role.code })}
          </DialogTitle>
          <DialogDescription>
            {t("users:rolesList.duplicateDialog.description", {
              count: role.permissions.length,
            })}
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {formError}
          </p>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="duplicate_name"
            label={t("users:rolesList.duplicateDialog.name")}
            required
            error={form.formState.errors.name?.message}
          >
            <Input id="duplicate_name" autoFocus {...form.register("name")} />
          </FormField>
          <FormField
            id="duplicate_code"
            label={t("users:rolesList.duplicateDialog.code")}
            error={form.formState.errors.code?.message}
            description={t("users:rolesList.duplicateDialog.codeHint")}
          >
            <Input
              id="duplicate_code"
              placeholder={t("users:rolesList.duplicateDialog.codePlaceholder")}
              {...form.register("code")}
            />
          </FormField>
          <FormField
            id="duplicate_description"
            label={t("users:rolesList.duplicateDialog.descriptionLabel")}
            error={form.formState.errors.description?.message}
          >
            <Textarea
              id="duplicate_description"
              rows={3}
              {...form.register("description")}
            />
          </FormField>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={createRole.isPending}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={createRole.isPending}>
              {createRole.isPending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("users:rolesList.duplicateDialog.duplicating")}
                </>
              ) : (
                t("users:rolesList.duplicateDialog.duplicate")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RolesListPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can } = useAccess()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [duplicating, setDuplicating] = React.useState<Role | null>(null)
  const [deleting, setDeleting] = React.useState<Role | null>(null)

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const pageSize = [10, 20, 50].includes(Number(searchParams.get("page_size")))
    ? Number(searchParams.get("page_size"))
    : 20
  const search = searchParams.get("search") ?? ""
  // `searchParams.get` yields `null` when absent — normalise before comparing.
  const status = searchParams.get("is_active") ?? undefined

  const params = {
    page,
    page_size: pageSize,
    search: search || undefined,
    ordering: "name",
    is_active: status === undefined ? undefined : status === "true",
  }

  const query = useRoles(params)
  const setActive = useSetRoleActive()
  const deleteRole = useDeleteRole()

  const updateParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") next.delete(key)
      else next.set(key, value)
    }
    if (!("page" in patch)) next.delete("page")
    setSearchParams(next, { replace: true })
  }

  const rows = query.data?.results ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("users:rolesList.title")}
        description={t("users:rolesList.description")}
        crumbs={[{ label: t("users:rolesList.title") }]}
        actions={
          <Can permission="roles.manage_roles">
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" />
              {t("users:rolesList.newRole")}
            </Button>
          </Can>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={search}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder={t("users:rolesList.searchPlaceholder")}
            label={t("users:rolesList.searchLabel")}
          />
          <FilterSelect
            label={t("users:rolesList.filterStatusA11y")}
            placeholder={t("common:labels.status")}
            value={status ?? undefined}
            onChange={(value) => updateParams({ is_active: value })}
            options={[
              { value: "true", label: t("common:labels.active") },
              { value: "false", label: t("common:labels.inactive") },
            ]}
          />
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={5} columns={6} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title={t("users:rolesList.emptyTitle")}
            description={t("users:rolesList.emptyDescription")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("users:rolesList.column.role")}</TableHead>
                <TableHead>{t("users:rolesList.column.permissions")}</TableHead>
                <TableHead>{t("users:rolesList.column.assigned")}</TableHead>
                <TableHead>{t("users:rolesList.column.status")}</TableHead>
                <TableHead>{t("users:rolesList.column.created")}</TableHead>
                <TableHead className="text-right">
                  {t("users:rolesList.column.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((role) => (
                <TableRow key={role.id}>
                  <TableCell>
                    <Link
                      to={`/admin/roles/${role.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {role.name}
                    </Link>
                    <div className="flex items-center gap-1.5">
                      <code className="text-xs text-muted-foreground">{role.code}</code>
                      {role.is_system ? (
                        <Badge variant="outline">
                          {t("users:rolesList.system")}
                        </Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm tabular">
                    {role.permissions.length}
                  </TableCell>
                  <TableCell className="text-sm tabular">
                    {role.assigned_user_count}
                  </TableCell>
                  <TableCell>
                    <Badge variant={role.is_active ? "success" : "neutral"}>
                      {role.is_active
                        ? t("common:labels.active")
                        : t("common:labels.inactive")}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(role.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {can("roles.manage_roles") ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={setActive.isPending}
                            onClick={async () => {
                              try {
                                await setActive.mutateAsync({
                                  id: role.id,
                                  active: !role.is_active,
                                })
                                toast.success(
                                  t(
                                    role.is_active
                                      ? "users:rolesList.deactivateToast"
                                      : "users:rolesList.activateToast",
                                    { code: role.code },
                                  ),
                                )
                              } catch (error) {
                                toast.error(normalizeError(error).detail)
                              }
                            }}
                          >
                            {role.is_active
                              ? t("users:rolesList.deactivate")
                              : t("users:rolesList.activate")}
                          </Button>
                          {!role.is_system ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setDuplicating(role)}
                            >
                              <Copy className="size-4" />
                              {t("users:rolesList.duplicate")}
                            </Button>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeleting(role)}
                          >
                            <Trash2 className="size-4" />
                            {t("users:rolesList.delete")}
                          </Button>
                        </>
                      ) : (
                        <Button variant="ghost" size="sm" asChild>
                          <Link to={`/admin/roles/${role.id}`}>
                            {t("users:rolesList.view")}
                          </Link>
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {query.data && query.data.count > 0 ? (
          <DataPagination
            page={page}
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

      <Can permission="roles.manage_roles">
        <CreateRoleDialog open={createOpen} onOpenChange={setCreateOpen} />
        {duplicating ? (
          <DuplicateRoleDialog
            role={duplicating}
            onClose={() => setDuplicating(null)}
          />
        ) : null}
      </Can>

      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setDeleting(null)}
          title={t("users:rolesList.deleteTitle", { code: deleting.code })}
          destructive
          confirmLabel={t("users:rolesList.deleteConfirm")}
          pending={deleteRole.isPending}
          description={
            <>
              <p>{t("users:rolesList.deleteBody1")}</p>
              <p>{t("users:rolesList.deleteBody2")}</p>
            </>
          }
          onConfirm={async () => {
            try {
              await deleteRole.mutateAsync(deleting.id)
              toast.success(
                t("users:rolesList.deletedToast", { code: deleting.code }),
              )
              setDeleting(null)
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}
    </div>
  )
}
