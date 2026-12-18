import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { Controller, useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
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
import i18n from "@/i18n"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import { todayIso } from "@/lib/format"

const schema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, { error: () => i18n.t("validation:dateFormat") }),
  name: z
    .string()
    .min(1, { error: () => i18n.t("validation:holidayNameRequired") })
    .max(120),
  holiday_type: z.custom<HolidayType>(
    (value) => value === "GOVERNMENT" || value === "FACTORY",
    { error: () => i18n.t("validation:selectHolidayType") },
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
  const { t } = useTranslation()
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
        toast.success(t("targets:holidayForm.updatedToast"))
      } else {
        await create.mutateAsync(values)
        toast.success(t("targets:holidayForm.createdToast"))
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
          <DialogTitle>
            {isEdit
              ? t("targets:holidayForm.editTitle")
              : t("targets:holidayForm.title")}
          </DialogTitle>
          <DialogDescription>
            {t("targets:holidayForm.description")}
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
            label={t("targets:holidayForm.date")}
            required
            error={form.formState.errors.date?.message}
          >
            <Input id="holiday_date" type="date" {...form.register("date")} />
          </FormField>

          <FormField
            id="holiday_name"
            label={t("targets:holidayForm.name")}
            required
            error={form.formState.errors.name?.message}
          >
            <Input
              id="holiday_name"
              placeholder={t("targets:holidayForm.namePlaceholder")}
              {...form.register("name")}
            />
          </FormField>

          <FormField
            id="holiday_type"
            label={t("targets:holidayForm.type")}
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
                    <SelectItem value="GOVERNMENT">
                      {enumLabel("holidayType", "GOVERNMENT")}
                    </SelectItem>
                    <SelectItem value="FACTORY">
                      {enumLabel("holidayType", "FACTORY")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>

          <FormField
            id="holiday_description"
            label={t("targets:holidayForm.descriptionLabel")}
            error={form.formState.errors.description?.message}
          >
            <Textarea
              id="holiday_description"
              rows={2}
              placeholder={t("targets:holidayForm.descriptionPlaceholder")}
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
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("common:actions.saving")}
                </>
              ) : isEdit ? (
                t("targets:holidayForm.save")
              ) : (
                t("targets:holidayForm.add")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
