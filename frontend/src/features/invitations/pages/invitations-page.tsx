import { Loader2, Mail, Plus, Send, Settings2, XCircle } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { z } from "zod"

import { Can } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { FormField } from "@/components/shared/form-field"
import { FilterSelect, SearchInput, Toolbar } from "@/components/shared/list-toolbar"
import { DataPagination } from "@/components/shared/pagination"
import { Alert, AlertDescription, Checkbox, Separator } from "@/components/ui/misc"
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
import { Label } from "@/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  useCancelInvitation,
  useCreateInvitation,
  useInvitationSettings,
  useInvitations,
  useResendInvitation,
  useUpdateInvitationSettings,
} from "@/features/invitations/hooks"
import {
  INVITATION_STATUSES,
  type Invitation,
  type InvitationStatus,
} from "@/features/invitations/types"
import { useRoles } from "@/features/rbac/hooks"
import { enumLabel } from "@/i18n/labels"
import i18n from "@/i18n"
import { normalizeError } from "@/lib/api/errors"
import { formatDate, formatDateTime, formatNumber } from "@/lib/format"

type BadgeTone = "success" | "warning" | "neutral" | "destructive"

const STATUS_VARIANT: Record<InvitationStatus, BadgeTone> = {
  PENDING: "warning",
  ACCEPTED: "success",
  CANCELLED: "neutral",
  EXPIRED: "destructive",
}

const createSchema = z.object({
  email: z.email({ error: () => i18n.t("validation:invalidEmail") }),
  full_name: z.string().trim().max(150).optional(),
  employee_code: z.string().trim().max(40).optional(),
  role_ids: z.array(z.string()),
})
type CreateValues = z.infer<typeof createSchema>

function CreateInvitationDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const create = useCreateInvitation()
  const roles = useRoles({ page_size: 200, is_active: true, ordering: "name" })
  const [formError, setFormError] = React.useState<string | null>(null)
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    values: {
      email: "",
      full_name: "",
      employee_code: "",
      role_ids: [],
    },
  })

  React.useEffect(() => {
    if (open) {
      form.reset({ email: "", full_name: "", employee_code: "", role_ids: [] })
      setFormError(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      await create.mutateAsync({
        email: values.email,
        full_name: values.full_name,
        employee_code: values.employee_code,
        roles: values.role_ids,
      })
      toast.success(t("invitations:createDialog.sentToast"))
      onOpenChange(false)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field === "email" || field === "full_name" || field === "employee_code") {
          form.setError(field, { message: messages.join(" ") })
        }
      }
    }
  })

  const selected = form.watch("role_ids")

  return (
    <Dialog open={open} onOpenChange={(next) => !create.isPending && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("invitations:createDialog.title")}</DialogTitle>
          <DialogDescription>
            {t("invitations:createDialog.description")}
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <Alert variant="destructive">
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="invite_email"
            label={t("invitations:createDialog.email")}
            required
            error={form.formState.errors.email?.message}
          >
            <Input id="invite_email" type="email" autoFocus {...form.register("email")} />
          </FormField>

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              id="invite_name"
              label={t("invitations:createDialog.fullName")}
              error={form.formState.errors.full_name?.message}
            >
              <Input id="invite_name" {...form.register("full_name")} />
            </FormField>
            <FormField
              id="invite_code"
              label={t("invitations:createDialog.employeeCode")}
              error={form.formState.errors.employee_code?.message}
            >
              <Input id="invite_code" {...form.register("employee_code")} />
            </FormField>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              {t("invitations:createDialog.roles")}
            </legend>
            <p className="text-xs text-muted-foreground">
              {t("invitations:createDialog.rolesHint")}
            </p>
            {roles.isPending ? (
              <p className="text-xs text-muted-foreground">
                {t("invitations:createDialog.loadingRoles")}
              </p>
            ) : (
              <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
                {(roles.data?.results ?? []).map((role) => {
                  const checked = selected.includes(role.id)
                  return (
                    <label
                      key={role.id}
                      className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(next) =>
                          form.setValue(
                            "role_ids",
                            next === true
                              ? [...selected, role.id]
                              : selected.filter((id) => id !== role.id),
                            { shouldDirty: true },
                          )
                        }
                      />
                      <span>{role.name}</span>
                      <code className="text-xs text-muted-foreground">{role.code}</code>
                    </label>
                  )
                })}
              </div>
            )}
          </fieldset>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={create.isPending}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("invitations:createDialog.sending")}
                </>
              ) : (
                t("invitations:createDialog.send")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function InvitationSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const settings = useInvitationSettings(open)
  const update = useUpdateInvitationSettings()
  const [hours, setHours] = React.useState("")

  React.useEffect(() => {
    if (settings.data) setHours(String(settings.data.invitation_expiry_hours))
  }, [settings.data])

  const max = settings.data?.max_invitation_expiry_hours ?? 168
  const parsed = Number(hours)
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= max

  return (
    <Dialog open={open} onOpenChange={(next) => !update.isPending && onOpenChange(next)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("invitations:settingsDialog.title")}</DialogTitle>
          <DialogDescription>
            {t("invitations:settingsDialog.description")}
          </DialogDescription>
        </DialogHeader>

        {settings.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{normalizeError(settings.error).detail}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="expiry-hours">
            {t("invitations:settingsDialog.hoursLabel")}
          </Label>
          <Input
            id="expiry-hours"
            type="number"
            min={1}
            max={max}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("invitations:settingsDialog.hoursHint", {
              max: formatNumber(max),
            })}
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={update.isPending}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            disabled={!valid || update.isPending}
            onClick={async () => {
              try {
                await update.mutateAsync(parsed)
                toast.success(t("invitations:settingsDialog.updatedToast"))
                onOpenChange(false)
              } catch (error) {
                toast.error(normalizeError(error).detail)
              }
            }}
          >
            {update.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("common:actions.saving")}
              </>
            ) : (
              t("common:actions.save")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function InvitationsPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [cancelling, setCancelling] = React.useState<Invitation | null>(null)

  const page = Math.max(1, Number(searchParams.get("page") ?? "1"))
  const pageSize = [10, 20, 50].includes(Number(searchParams.get("page_size")))
    ? Number(searchParams.get("page_size"))
    : 20
  const search = searchParams.get("search") ?? ""
  const status = searchParams.get("status") as InvitationStatus | null

  const query = useInvitations({
    page,
    page_size: pageSize,
    search: search || undefined,
    status: status ?? undefined,
    ordering: "-created_at",
  })
  const resend = useResendInvitation()
  const cancel = useCancelInvitation()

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
        title={t("invitations:title")}
        description={t("invitations:description")}
        crumbs={[{ label: t("invitations:title") }]}
        actions={
          <>
            <Can permission="invitations.manage_settings">
              <Button variant="outline" onClick={() => setSettingsOpen(true)}>
                <Settings2 className="size-4" />
                {t("invitations:settingsButton")}
              </Button>
            </Can>
            <Can permission="invitations.create_invitation">
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                {t("invitations:inviteEmployee")}
              </Button>
            </Can>
          </>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <Toolbar>
          <SearchInput
            value={search}
            onChange={(value) => updateParams({ search: value || undefined })}
            placeholder={t("invitations:searchPlaceholder")}
            label={t("invitations:searchLabel")}
          />
          <FilterSelect
            label={t("invitations:filterStatusA11y")}
            placeholder={t("common:labels.status")}
            value={status ?? undefined}
            onChange={(value) => updateParams({ status: value })}
            options={INVITATION_STATUSES.map((item) => ({
              value: item.value,
              label: enumLabel("invitation", item.value, item.label),
            }))}
          />
        </Toolbar>

        {query.isPending ? (
          <TableSkeleton rows={5} columns={5} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Mail}
            title={t("invitations:emptyTitle")}
            description={t("invitations:emptyDescription")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("invitations:column.recipient")}</TableHead>
                <TableHead>{t("invitations:column.roles")}</TableHead>
                <TableHead>{t("invitations:column.status")}</TableHead>
                <TableHead>{t("invitations:column.expires")}</TableHead>
                <TableHead>{t("invitations:column.sent")}</TableHead>
                <TableHead className="text-right">
                  {t("invitations:column.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((invitation) => (
                <TableRow key={invitation.id}>
                  <TableCell>
                    <p className="font-medium">{invitation.email}</p>
                    <p className="text-xs text-muted-foreground">
                      {[invitation.full_name, invitation.employee_code]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </p>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {invitation.roles.length === 0 ? (
                        <span className="text-xs text-muted-foreground">
                          {t("common:labels.none")}
                        </span>
                      ) : (
                        invitation.roles.map((role) => (
                          <Badge key={role.id} variant="outline">
                            {role.code}
                          </Badge>
                        ))
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[invitation.status]}>
                      {enumLabel("invitation", invitation.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(invitation.expires_at)}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {invitation.last_sent_at
                      ? `${formatDateTime(invitation.last_sent_at)} · ${formatNumber(invitation.send_count)}×`
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    {invitation.status === "PENDING" ? (
                      <div className="flex justify-end gap-1">
                        <Can permission="invitations.resend_invitation">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={resend.isPending}
                            onClick={async () => {
                              try {
                                await resend.mutateAsync(invitation.id)
                                toast.success(
                                  t("invitations:resendToast"),
                                )
                              } catch (error) {
                                toast.error(normalizeError(error).detail)
                              }
                            }}
                          >
                            <Send className="size-4" />
                            {t("invitations:resend")}
                          </Button>
                        </Can>
                        <Can permission="invitations.cancel_invitation">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setCancelling(invitation)}
                          >
                            <XCircle className="size-4" />
                            {t("invitations:cancelAction")}
                          </Button>
                        </Can>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {invitation.accepted_at
                          ? t("invitations:acceptedAt", {
                              date: formatDate(invitation.accepted_at),
                            })
                          : invitation.cancelled_at
                            ? t("invitations:cancelledAt", {
                                date: formatDate(invitation.cancelled_at),
                              })
                            : t("invitations:noActions")}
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
            pageSizeOptions={[10, 20, 50]}
            onPageChange={(next) => updateParams({ page: String(next) })}
            onPageSizeChange={(size) =>
              updateParams({ page_size: String(size), page: "1" })
            }
          />
        ) : null}
      </Card>

      <Can permission="invitations.create_invitation">
        <CreateInvitationDialog open={createOpen} onOpenChange={setCreateOpen} />
      </Can>

      <Can permission="invitations.manage_settings">
        <InvitationSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
        />
      </Can>

      {cancelling ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setCancelling(null)}
          title={t("invitations:cancelTitle")}
          destructive
          confirmLabel={t("invitations:cancelConfirm")}
          pending={cancel.isPending}
          description={
            <>
              <p>
                {t("invitations:cancelDescription1", {
                  email: cancelling.email,
                })}
              </p>
              <Separator className="my-2" />
              <p className="text-xs">{t("invitations:cancelDescription2")}</p>
            </>
          }
          onConfirm={async () => {
            try {
              await cancel.mutateAsync(cancelling.id)
              toast.success(t("invitations:cancelledToast"))
              setCancelling(null)
            } catch (error) {
              toast.error(normalizeError(error).detail)
            }
          }}
        />
      ) : null}
    </div>
  )
}
