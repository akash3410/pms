import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { Controller, useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"

import { FormField } from "@/components/shared/form-field"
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
import { useCreateHoliday, useUpdateHoliday } from "@/features/targets/hooks"
import type { Holiday, HolidayType } from "@/features/targets/types"
import { normalizeError } from "@/lib/api/errors"
import { todayIso } from "@/lib/format"

const schema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD."),
  name: z.string().min(1, "Holiday name is required.").max(120),
  holiday_type: z.custom<HolidayType>(
    (value) => value === "GOVERNMENT" || value === "FACTORY",
    { message: "Select a holiday type." },
  ),
  description: z.string().max(500).optional(),
})

type FormValues = z.infer<typeof schema>

export function HolidayFormDialog({
  open,
  onOpenChange,
  holiday,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  holiday?: Holiday
}) {
  const isEdit = Boolean(holiday)
  const create = useCreateHoliday()
  const update = useUpdateHoliday(holiday?.id ?? "")
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      date: holiday?.date ?? todayIso(),
      name: holiday?.name ?? "",
      holiday_type: holiday?.holiday_type ?? "FACTORY",
      description: holiday?.description ?? "",
    },
  })

  React.useEffect(() => {
    if (!open) return
    setFormError(null)
    form.reset({
      date: holiday?.date ?? todayIso(),
      name: holiday?.name ?? "",
      holiday_type: holiday?.holiday_type ?? "FACTORY",
      description: holiday?.description ?? "",
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, holiday])

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      if (holiday) {
        await update.mutateAsync(values)
        toast.success("Holiday updated.")
      } else {
        await create.mutateAsync(values)
        toast.success("Holiday added to the calendar.")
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
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit holiday" : "Add holiday"}</DialogTitle>
          <DialogDescription>
            Holidays are shared across every employee and are never deleted.
            They do not reduce a recurring daily or weekly target.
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
            id="holiday_date"
            label="Date"
            required
            error={form.formState.errors.date?.message}
          >
            <Input id="holiday_date" type="date" {...form.register("date")} />
          </FormField>

          <FormField
            id="holiday_name"
            label="Name"
            required
            error={form.formState.errors.name?.message}
          >
            <Input
              id="holiday_name"
              placeholder="e.g. Eid-ul-Fitr"
              {...form.register("name")}
            />
          </FormField>

          <FormField
            id="holiday_type"
            label="Type"
            required
            error={form.formState.errors.holiday_type?.message}
          >
            <Controller
              control={form.control}
              name="holiday_type"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="holiday_type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GOVERNMENT">Government holiday</SelectItem>
                    <SelectItem value="FACTORY">Factory holiday</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>

          <FormField
            id="holiday_description"
            label="Description"
            error={form.formState.errors.description?.message}
          >
            <Textarea
              id="holiday_description"
              rows={2}
              placeholder="Optional context"
              {...form.register("description")}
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
                "Save holiday"
              ) : (
                "Add holiday"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
