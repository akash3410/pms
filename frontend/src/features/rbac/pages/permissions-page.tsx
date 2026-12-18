import { KeyRound, Loader2, Plus } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Can, useAccess } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { FormField } from "@/components/shared/form-field"
import {
  ClearFiltersButton,
  FilterSelect,
  SearchInput,
  Toolbar,
} from "@/components/shared/list-toolbar"
import { DataPagination } from "@/components/shared/pagination"
import { Alert, AlertDescription } from "@/components/ui/misc"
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
  useCreatePermission,
  usePermissionCatalogue,
  usePermissions,
  useSetPermissionActive,
  useUpdatePermission,
} from "@/features/rbac/hooks"
import type { Permission } from "@/features/rbac/types"
import { enumLabel } from "@/i18n/labels"
import i18n from "@/i18n"
import { normalizeError } from "@/lib/api/errors"
import { formatDateTime, humanize } from "@/lib/format"
import { SCOPE_TYPES, type ScopeType } from "@/lib/api/types"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { z } from "zod"

const schema = z.object({
  key: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:permissionKeyRequired") })
    .regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, {
      error: () => i18n.t("validation:permissionKeyPattern"),
    }),
  name: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:nameRequired") })
    .max(120),
  description: z.string().max(500).optional(),
  supported_scopes: z
    .array(z.custom<ScopeType>())
    .min(1, { error: () => i18n.t("validation:chooseScope") }),
})
type FormValues = z.infer<typeof schema>

function PermissionDialog({
  open,
  onOpenChange,
  permission,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  permission?: Permission
}) {
  const { t } = useTranslation()
  const create = useCreatePermission()
  const update = useUpdatePermission()
  const [formError, setFormError] = React.useState<string | null>(null)
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    values: {
      key: permission?.key ?? "",
      name: permission?.name ?? "",
      description: permission?.description ?? "",
      supported_scopes: permission?.supported_scopes ?? ["ALL"],
    },
  })

  const pending = create.isPending || update.isPending

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      // `key` is immutable: the backend rejects a changed key on update.
      if (permission) {
        await update.mutateAsync({
          id: permission.id,
          input: {
            name: values.name,
            description: values.description,
            supported_scopes: values.supported_scopes,
          },
        })
        toast.success(t("users:permissions.dialog.updatedToast"))
      } else {
        await create.mutateAsync(values)
        toast.success(t("users:permissions.dialog.createdToast"))
      }
      onOpenChange(false)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field in values) {
          form.setError(field as keyof FormValues, { message: messages.join(" ") })
        }
      }
    }
  })

  const selectedScopes = form.watch("supported_scopes") ?? []

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {permission
              ? t("users:permissions.dialog.editTitle")
              : t("users:permissions.dialog.title")}
          </DialogTitle>
          <DialogDescription>
            {t("users:permissions.dialog.description")}
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <Alert variant="destructive">
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="perm_key"
            label={t("users:permissions.dialog.key")}
            required
            error={form.formState.errors.key?.message}
            description={t("users:permissions.dialog.keyHint")}
          >
            <Input
              id="perm_key"
              disabled={Boolean(permission)}
              placeholder={t("users:permissions.dialog.keyPlaceholder")}
              {...form.register("key")}
            />
          </FormField>

          <FormField
            id="perm_name"
            label={t("users:permissions.dialog.name")}
            required
            error={form.formState.errors.name?.message}
          >
            <Input id="perm_name" {...form.register("name")} />
          </FormField>

          <FormField
            id="perm_description"
            label={t("users:permissions.dialog.descriptionLabel")}
            error={form.formState.errors.description?.message}
          >
            <Textarea id="perm_description" rows={2} {...form.register("description")} />
          </FormField>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              {t("users:permissions.dialog.scopes")}
            </legend>
            <p className="text-xs text-muted-foreground">
              {t("users:permissions.dialog.scopesHint")}
            </p>
            <div className="flex flex-wrap gap-2">
              {SCOPE_TYPES.map((scope) => {
                const active = selectedScopes.includes(scope.value)
                return (
                  <button
                    key={scope.value}
                    type="button"
                    aria-pressed={active}
                    title={t(`users:scopeDescriptions.${scope.value}`)}
                    onClick={() =>
                      form.setValue(
                        "supported_scopes",
                        active
                          ? selectedScopes.filter((item) => item !== scope.value)
                          : [...selectedScopes, scope.value],
                        { shouldValidate: true, shouldDirty: true },
                      )
                    }
                    className={
                      active
                        ? "rounded-md border border-primary bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
                        : "rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                    }
                  >
                    {enumLabel("scope", scope.value)}
                  </button>
                )
              })}
            </div>
            {form.formState.errors.supported_scopes ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {form.formState.errors.supported_scopes.message}
              </p>
            ) : null}
          </fieldset>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("common:actions.saving")}
                </>
              ) : permission ? (
                t("common:actions.saveChanges")
              ) : (
                t("users:permissions.dialog.create")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PermissionsPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can } = useAccess()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<Permission | null>(null)

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const pageSize = [20, 50, 100].includes(Number(searchParams.get("page_size")))
    ? Number(searchParams.get("page_size"))
    : 20
  const search = searchParams.get("search") ?? ""
  const module = searchParams.get("module") ?? undefined

  const catalogue = usePermissionCatalogue()
  const modules = Array.from(
    new Set((catalogue.data ?? []).map((permission) => permission.module)),
  ).sort()

  const query = usePermissions({
    page,
    page_size: pageSize,
    search: search || undefined,
    module,
    ordering: "module",
  })
  const setActive = useSetPermissionActive()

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
  const canManage = can("permissions.manage_permissions")

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("users:permissions.title")}
        description={t("users:permissions.description")}
        crumbs={[{ label: t("users:permissions.title") }]}
        actions={
          <Can permission="permissions.manage_permissions">
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" />
              {t("users:permissions.newPermission")}
            </Button>
          </Can>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={search}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder={t("users:permissions.searchPlaceholder")}
            label={t("users:permissions.searchLabel")}
          />
          <FilterSelect
            label={t("users:permissions.filterModuleA11y")}
            placeholder={t("users:permissions.modulePlaceholder")}
            value={module}
            onChange={(value) => updateParams({ module: value })}
            options={modules.map((item) => ({
              value: item,
              label: humanize(item),
            }))}
          />
          <ClearFiltersButton
            active={Boolean(search || module)}
            onClear={() => setSearchParams(new URLSearchParams(), { replace: true })}
          />
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={8} columns={5} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title={t("users:permissions.emptyTitle")}
            description={t("users:permissions.emptyDescription")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("users:permissions.column.permission")}</TableHead>
                <TableHead>{t("users:permissions.column.module")}</TableHead>
                <TableHead>
                  {t("users:permissions.column.supportedScopes")}
                </TableHead>
                <TableHead>{t("users:permissions.column.status")}</TableHead>
                <TableHead>{t("users:permissions.column.updated")}</TableHead>
                <TableHead className="text-right">
                  {t("users:permissions.column.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((permission) => (
                <TableRow key={permission.id}>
                  <TableCell>
                    <p className="font-medium">{permission.name}</p>
                    <code className="text-xs text-muted-foreground">{permission.key}</code>
                  </TableCell>
                  <TableCell className="text-sm">
                    {humanize(permission.module)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {permission.supported_scopes.map((scope) => (
                        <Badge key={scope} variant="outline">
                          {enumLabel("scope", scope)}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <Badge variant={permission.is_active ? "success" : "neutral"}>
                        {permission.is_active
                          ? t("common:labels.active")
                          : t("common:labels.inactive")}
                      </Badge>
                      {permission.is_system ? (
                        <Badge variant="info">
                          {t("users:permissions.system")}
                        </Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDateTime(permission.updated_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    {canManage ? (
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditing(permission)}
                        >
                          {t("users:permissions.edit")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={setActive.isPending}
                          onClick={async () => {
                            try {
                              await setActive.mutateAsync({
                                id: permission.id,
                                active: !permission.is_active,
                              })
                              toast.success(
                                t(
                                  permission.is_active
                                    ? "users:permissions.deactivatedToast"
                                    : "users:permissions.activatedToast",
                                  { key: permission.key },
                                ),
                              )
                            } catch (error) {
                              toast.error(normalizeError(error).detail)
                            }
                          }}
                        >
                          {permission.is_active
                            ? t("users:permissions.deactivate")
                            : t("users:permissions.activate")}
                        </Button>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {t("users:permissions.readOnly")}
                      </span>
                    )}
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
            pageSizeOptions={[20, 50, 100]}
            onPageChange={(next) => updateParams({ page: String(next) })}
            onPageSizeChange={(size) =>
              updateParams({ page_size: String(size), page: "1" })
            }
          />
        ) : null}
      </Card>

      <Can permission="permissions.manage_permissions">
        <PermissionDialog open={createOpen} onOpenChange={setCreateOpen} />
      </Can>

      {editing ? (
        <PermissionDialog
          open
          onOpenChange={(next) => !next && setEditing(null)}
          permission={editing}
        />
      ) : null}
    </div>
  )
}
