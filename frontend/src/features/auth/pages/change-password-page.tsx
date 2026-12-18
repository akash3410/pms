import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, KeyRound, Loader2 } from "lucide-react"
import * as React from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { z } from "zod"

import i18n from "@/i18n"

import { PageHeader } from "@/components/layout/page-header"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { authApi } from "@/features/auth/api"
import { PasswordField } from "@/features/auth/pages/password-pages"
import { normalizeError } from "@/lib/api/errors"

const schema = z
  .object({
    current_password: z
      .string()
      .min(1, { error: () => i18n.t("validation:currentPasswordRequired") }),
    new_password: z
      .string()
      .min(8, { error: () => i18n.t("validation:atLeast8") }),
    confirm: z
      .string()
      .min(1, { error: () => i18n.t("validation:confirmNewPassword") }),
  })
  .refine((values) => values.new_password === values.confirm, {
    path: ["confirm"],
    message: i18n.t("validation:passwordsDoNotMatch"),
  })
  .refine((values) => values.new_password !== values.current_password, {
    path: ["new_password"],
    message: i18n.t("validation:differentPassword"),
  })

type FormValues = z.infer<typeof schema>

export function ChangePasswordPage() {
  const { t } = useTranslation()
  const [formError, setFormError] = React.useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({})
  const [done, setDone] = React.useState(false)

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { current_password: "", new_password: "", confirm: "" },
  })

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    setFieldErrors({})
    try {
      await authApi.changePassword({
        current_password: values.current_password,
        new_password: values.new_password,
      })
      setDone(true)
      form.reset()
      toast.success(t("authentication:changePassword.successToast"))
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      setFieldErrors(apiError.fieldErrors)
    }
  })

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("authentication:changePassword.title")}
        description={t("authentication:changePassword.description")}
        crumbs={[{ label: t("navigation:breadcrumbs.profile"), to: "/profile" }, { label: t("navigation:breadcrumbs.password") }]}
        actions={
          <Button variant="outline" asChild>
            <Link to="/profile">{t("common:actions.backToProfile")}</Link>
          </Button>
        }
      />

      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" />
            {t("authentication:changePassword.cardTitle")}
          </CardTitle>
          <CardDescription>
            {t("authentication:changePassword.cardDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {done ? (
            <Alert variant="success">
              <AlertDescription>
                {t("authentication:changePassword.updated")}
              </AlertDescription>
            </Alert>
          ) : null}

          <form onSubmit={onSubmit} className="mt-4 space-y-4" noValidate>
            {formError ? (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <PasswordField
              id="current_password"
              label={t("authentication:changePassword.current")}
              autoComplete="current-password"
              registration={form.register("current_password")}
              error={form.formState.errors.current_password?.message}
            />

            <PasswordField
              id="new_password"
              label={t("authentication:changePassword.new")}
              registration={form.register("new_password")}
              error={
                form.formState.errors.new_password?.message ??
                fieldErrors.new_password?.join(" ")
              }
              hint={t("authentication:changePassword.hint")}
            />

            <PasswordField
              id="confirm"
              label={t("authentication:changePassword.confirm")}
              registration={form.register("confirm")}
              error={form.formState.errors.confirm?.message}
            />

            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("authentication:changePassword.updating")}
                </>
              ) : (
                t("authentication:changePassword.submit")
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
