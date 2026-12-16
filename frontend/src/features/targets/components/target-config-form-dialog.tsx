import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, CalendarClock, Loader2 } from "lucide-react"
import * as React from "react"
import { Controller, useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"

import { FormField, FormGrid } from "@/components/shared/form-field"
import { Alert, AlertDescription } from "@/components/ui/misc"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  useCreateTargetConfiguration,
  useTargetEmployees,
  useTargetSchedulePreview,
  useUpdateTargetConfiguration,
} from "@/features/targets/hooks"
import { initialStartLines, pendingChangeLines } from "@/features/targets/schedule"
import type { TargetConfiguration } from "@/features/targets/types"
import { formatDate } from "@/lib/format"
import { normalizeError } from "@/lib/api/errors"
import type { DepartmentCode } from "@/lib/api/types"

const schema = z.object({
  employee: z.string().uuid("Select an employee."),
  department: z.custom<DepartmentCode>(
    (value) => value === "CUTTING" || value === "OPERATOR",
    { message: "Select a department." },
  ),
  daily_target: z
    .number({ message: "Enter a whole number." })
    .int("Enter a whole number.")
    .min(1, "Daily target must be at least 1."),
  weekly_target: z
    .number({ message: "Enter a whole number." })
    .int("Enter a whole number.")
    .min(1, "Weekly target must be at least 1."),
  notes: z.string().max(500).optional(),
})

type FormValues = z.infer<typeof schema>

/**
 * Create or edit a recurring employee target configuration.
 *
 * The backend owns the effective dates: a new configuration starts the next
 * day (daily) and the next Monday (weekly), while a changed daily target
 * applies from the next day and a changed weekly target from the next Monday.
 * The dialog never writes a date range, so no period can be rewritten
 * retrospectively.
 */
export function TargetConfigFormDialog({
  open,
  onOpenChange,
  configuration,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  configuration?: TargetConfiguration
}) {
  const isEdit = Boolean(configuration)
  const create = useCreateTargetConfiguration()
  const update = useUpdateTargetConfiguration(configuration?.id ?? "")
  const employees = useTargetEmployees()
  const preview = useTargetSchedulePreview(open)
  const [formError, setFormError] = React.useState<string | null>(null)

  const newDailyStart = preview.data?.new_configuration.daily_effective_from
  const newWeeklyStart = preview.data?.new_configuration.weekly_effective_from
  const updateDailyStart =
    preview.data?.update_configuration.daily_effective_from
  const updateWeeklyStart =
    preview.data?.update_configuration.weekly_effective_from

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      employee: configuration?.employee.id ?? "",
      department: (configuration?.department ?? "CUTTING") as DepartmentCode,
      daily_target: configuration?.daily_target ?? 10,
      weekly_target: configuration?.weekly_target ?? 50,
      notes: configuration?.notes ?? "",
    },
  })

  React.useEffect(() => {
    if (!open) return
    setFormError(null)
    form.reset({
      employee: configuration?.employee.id ?? "",
      department: (configuration?.department ?? "CUTTING") as DepartmentCode,
      daily_target: configuration?.daily_target ?? 10,
      weekly_target: configuration?.weekly_target ?? 50,
      notes: configuration?.notes ?? "",
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, configuration])

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      if (configuration) {
        await update.mutateAsync({
          daily_target: values.daily_target,
          weekly_target: values.weekly_target,
          notes: values.notes,
        })
        toast.success(
          "Configuration updated. The running daily and weekly periods keep their target.",
        )
      } else {
        await create.mutateAsync({
          employee: values.employee,
          department: values.department,
          daily_target: values.daily_target,
          weekly_target: values.weekly_target,
          notes: values.notes,
        })
        toast.success(
          newDailyStart
            ? `Configuration created. The daily target starts ${formatDate(newDailyStart)}.`
            : "Configuration created. The daily target starts on the next day.",
        )
      }
      onOpenChange(false)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        const key = field as keyof FormValues
        if (key in values) form.setError(key, { message: messages.join(" ") })
      }
    }
  })

  const pending = create.isPending || update.isPending

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit target configuration" : "New target configuration"}
          </DialogTitle>
          <DialogDescription>
            Daily and weekly targets are configured independently and recur
            automatically. The weekly target is never derived from the daily one.
          </DialogDescription>
        </DialogHeader>

        {formError ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}

        <Alert>
          <CalendarClock />
          <AlertDescription>
            {isEdit
              ? `The daily target changes from ${updateDailyStart ? formatDate(updateDailyStart) : "the next day"} and the weekly target from ${updateWeeklyStart ? formatDate(updateWeeklyStart) : "the next Monday"}. The running week keeps its current target; a weekly change made on a Monday therefore starts the following Monday. Existing periods are never rewritten.`
              : `The daily target starts ${newDailyStart ? formatDate(newDailyStart) : "the next day"} and the weekly target starts ${newWeeklyStart ? formatDate(newWeeklyStart) : "the next Monday"}, as a full Monday–Sunday week. Nothing starts on the creation day.`}
          </AlertDescription>
        </Alert>

        {isEdit && configuration ? (
          <Alert>
            <CalendarClock />
            <AlertDescription>
              <span className="block">
                {initialStartLines(configuration).join(" · ") ||
                  "Both target types have started."}
              </span>
              <span className="block">
                {pendingChangeLines(configuration).join(" · ") ||
                  "No scheduled change."}
              </span>
            </AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="config_employee"
            label="Employee"
            required
            error={form.formState.errors.employee?.message}
          >
            <Controller
              control={form.control}
              name="employee"
              render={({ field }) => (
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  disabled={isEdit || employees.isPending}
                >
                  <SelectTrigger id="config_employee">
                    <SelectValue
                      placeholder={
                        employees.isPending ? "Loading employees…" : "Select an employee"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {(employees.data ?? []).map((employee) => (
                      <SelectItem key={employee.id} value={employee.id}>
                        {employee.full_name} · {employee.employee_code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>

          <FormField
            id="config_department"
            label="Department"
            required
            error={form.formState.errors.department?.message}
          >
            <Controller
              control={form.control}
              name="department"
              render={({ field }) => (
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  disabled={isEdit}
                >
                  <SelectTrigger id="config_department">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CUTTING">Cutting</SelectItem>
                    <SelectItem value="OPERATOR">Operator</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>

          <FormGrid>
            <FormField
              id="config_daily"
              label="Daily target"
              required
              error={form.formState.errors.daily_target?.message}
              description="Completed orders expected on every calendar day."
            >
              <Input
                id="config_daily"
                type="number"
                min={1}
                step={1}
                {...form.register("daily_target", { valueAsNumber: true })}
              />
            </FormField>
            <FormField
              id="config_weekly"
              label="Weekly target"
              required
              error={form.formState.errors.weekly_target?.message}
              description="Full Monday–Sunday target. Holidays never reduce it."
            >
              <Input
                id="config_weekly"
                type="number"
                min={1}
                step={1}
                {...form.register("weekly_target", { valueAsNumber: true })}
              />
            </FormField>
          </FormGrid>

          <FormField
            id="config_notes"
            label="Notes"
            error={form.formState.errors.notes?.message}
          >
            <Textarea
              id="config_notes"
              rows={2}
              placeholder="Optional note for administrators"
              {...form.register("notes")}
            />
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
              ) : isEdit ? (
                "Save configuration"
              ) : (
                "Create configuration"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
