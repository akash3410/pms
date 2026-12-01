import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"

import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { FormField, FormGrid } from "@/components/shared/form-field"
import { Alert, AlertDescription, Checkbox } from "@/components/ui/misc"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { employeesApi } from "@/features/employees/api"
import type { Employee } from "@/features/employees/types"
import { useRoles } from "@/features/rbac/hooks"
import { useSession } from "@/features/auth/session"
import { normalizeError } from "@/lib/api/errors"
import { useQueryClient } from "@tanstack/react-query"

/* -------------------------------------------------------------------------- */
/* Edit employee                                                              */
/* -------------------------------------------------------------------------- */
const editSchema = z.object({
  full_name: z.string().trim().min(1, "Full name is required.").max(150),
  employee_code: z.string().trim().min(1, "Employee code is required.").max(40),
  role_ids: z.array(z.string()),
  email: z.union([z.literal(""), z.email("Enter a valid email address.")]),
})
type EditValues = z.infer<typeof editSchema>

/**
 * Employee profile edit.
 *
 * Roles are Dynamic Role ids. Submitting them replaces the active assignments
 * (revocations keep history); the backend requires `users.manage_users` at scope
 * ALL and audits every change.
 */
export function EditEmployeeDialog({
  employee,
  open,
  onOpenChange,
}: {
  employee: Employee
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [pending, setPending] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)
  const roles = useRoles({ page_size: 200, is_active: true, ordering: "name" })
  const form = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      full_name: employee.full_name,
      employee_code: employee.employee_code,
      role_ids: [],
      email: employee.email ?? "",
    },
  })

  const roleIdsByCode = React.useMemo(
    () => new Map((roles.data?.results ?? []).map((role) => [role.code, role.id])),
    [roles.data],
  )

  React.useEffect(() => {
    if (!open) return
    form.reset({
      full_name: employee.full_name,
      employee_code: employee.employee_code,
      email: employee.email ?? "",
      role_ids: employee.roles
        .map((code) => roleIdsByCode.get(code))
        .filter((id): id is string => Boolean(id)),
    })
    setFormError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee, roleIdsByCode])

  const selectedRoleIds = form.watch("role_ids")

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    setPending(true)
    try {
      await employeesApi.update(employee.id, {
        full_name: values.full_name,
        employee_code: values.employee_code,
        email: values.email,
        roles: values.role_ids,
      })
      toast.success("Employee updated.")
      await queryClient.invalidateQueries({ queryKey: ["employees"] })
      await queryClient.invalidateQueries({ queryKey: ["rbac"] })
      onOpenChange(false)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        const target = field === "roles" || field === "role" ? "role_ids" : field
        if (target in values) {
          form.setError(target as keyof EditValues, { message: messages.join(" ") })
        }
      }
    } finally {
      setPending(false)
    }
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit employee</DialogTitle>
          <DialogDescription>
            Username, password and account status are not editable here.
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="edit_full_name"
            label="Full name"
            required
            error={form.formState.errors.full_name?.message}
          >
            <Input id="edit_full_name" {...form.register("full_name")} />
          </FormField>

          <FormGrid>
            <FormField
              id="edit_employee_code"
              label="Employee code"
              required
              error={form.formState.errors.employee_code?.message}
              description="Stored upper-case and unique."
            >
              <Input id="edit_employee_code" {...form.register("employee_code")} />
            </FormField>
          </FormGrid>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Roles</legend>
            <p className="text-xs text-muted-foreground">
              Saving replaces the active role assignments. Revoked assignments stay
              in the history.
            </p>
            {form.formState.errors.role_ids?.message ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {form.formState.errors.role_ids.message}
              </p>
            ) : null}
            {roles.isPending ? (
              <p className="text-xs text-muted-foreground">Loading roles…</p>
            ) : roles.isError ? (
              <p role="alert" className="text-xs text-destructive">
                Could not load roles. {normalizeError(roles.error).detail}
              </p>
            ) : (
              <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
                {(roles.data?.results ?? []).map((role) => (
                  <label
                    key={role.id}
                    className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted"
                  >
                    <Checkbox
                      checked={selectedRoleIds.includes(role.id)}
                      onCheckedChange={(next) =>
                        form.setValue(
                          "role_ids",
                          next === true
                            ? [...selectedRoleIds, role.id]
                            : selectedRoleIds.filter((id) => id !== role.id),
                          { shouldDirty: true },
                        )
                      }
                    />
                    <span className="space-y-0.5">
                      <span className="flex items-center gap-2">
                        {role.name}
                        <code className="text-xs text-muted-foreground">
                          {role.code}
                        </code>
                      </span>
                      {role.description ? (
                        <span className="block text-xs text-muted-foreground">
                          {role.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <FormField
            id="edit_email"
            label="Email address"
            error={form.formState.errors.email?.message}
            description="Changing it resets verification and triggers a new verification email."
          >
            <Input id="edit_email" type="email" {...form.register("email")} />
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Saving…
                </>
              ) : (
                "Save changes"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/* -------------------------------------------------------------------------- */
/* Deactivate / reactivate                                                    */
/* -------------------------------------------------------------------------- */
export function EmployeeStatusDialog({
  employee,
  open,
  onOpenChange,
}: {
  employee: Employee
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { user } = useSession()
  const [pending, setPending] = React.useState(false)
  const isSelf = user?.id === employee.id

  const run = async () => {
    setPending(true)
    try {
      if (employee.is_active) {
        const response = await employeesApi.deactivate(employee.id)
        if (response.active_orders) {
          toast.warning(
            `Employee deactivated. ${response.active_orders} active order assignment(s) must be reassigned.`,
          )
        } else {
          toast.success("Employee deactivated.")
        }
      } else {
        await employeesApi.reactivate(employee.id)
        toast.success("Employee reactivated. Roles are not restored — assign them again.")
      }
      await queryClient.invalidateQueries({ queryKey: ["employees"] })
      onOpenChange(false)
    } catch (error) {
      toast.error(normalizeError(error).detail)
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <ConfirmDialog
        open={open}
        onOpenChange={onOpenChange}
        title={employee.is_active ? "Deactivate employee?" : "Reactivate employee?"}
        destructive={employee.is_active}
        confirmLabel={employee.is_active ? "Deactivate" : "Reactivate"}
        pending={pending}
        onConfirm={() => void run()}
        description={
          isSelf ? (
            <p>The backend rejects deactivating your own account.</p>
          ) : employee.is_active ? (
            <>
              <p>
                <strong>{employee.full_name}</strong> will be signed out and can no
                longer authenticate.
              </p>
              <p>
                All RBAC roles and department memberships are revoked immediately.
                Existing order assignments must be reassigned manually.
              </p>
              <p>The record is never deleted, so history stays intact.</p>
            </>
          ) : (
            <>
              <p>
                <strong>{employee.full_name}</strong> will be able to sign in again.
              </p>
              <p>
                Previously held roles are <strong>not</strong> restored. Assign roles
                explicitly afterwards, or the account has no access.
              </p>
            </>
          )
        }
      />
    </>
  )
}
