import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, BadgeCheck, KeyRound, Loader2, MailWarning } from "lucide-react"
import * as React from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { z } from "zod"

import { ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { FormField } from "@/components/shared/form-field"
import { LanguageSwitcher } from "@/components/shared/language-switcher"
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
import { Input } from "@/components/ui/input"
import { authApi } from "@/features/auth/api"
import { useSession } from "@/features/auth/session"
import i18n from "@/i18n"
import { formatDateTime } from "@/lib/format"
import { normalizeError } from "@/lib/api/errors"

const profileSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(1, i18n.t("validation:fullNameRequired"))
    .max(150, i18n.t("validation:fullNameMax")),
  // The backend owns the email; we only allow a well-formed value.
  email: z.union([
    z.literal(""),
    z.email({ error: () => i18n.t("validation:invalidEmail") }),
  ]),
})
type ProfileValues = z.infer<typeof profileSchema>

export function ProfilePage() {
  const { t } = useTranslation()
  const { user, updateUser, refreshAccess, refreshUser } = useSession()
  const [formError, setFormError] = React.useState<string | null>(null)
  const [sending, setSending] = React.useState(false)

  const form = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    values: {
      full_name: user?.full_name ?? "",
      email: user?.email ?? "",
    },
  })

  if (!user) {
    return <LoadingState label={t("common:states.loadingProfile")} />
  }

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      const updated = await authApi.updateProfile({
        full_name: values.full_name,
        email: values.email,
      })
      updateUser(updated)
      toast.success(t("settings:profile.profileUpdatedToast"))
      // Roles are unaffected, but refresh in case the backend changed anything.
      await refreshUser()
      await refreshAccess().catch(() => undefined)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field === "full_name" || field === "email") {
          form.setError(field, { message: messages.join(" ") })
        }
      }
    }
  })

  const resend = async () => {
    setSending(true)
    try {
      const response = await authApi.resendVerification()
      toast.success(response.detail)
    } catch (error) {
      toast.error(normalizeError(error).detail)
    } finally {
      setSending(false)
    }
  }

  const verified = Boolean(user.email_verified_at)

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("settings:profile.title")}
        description={t("settings:profile.description")}
        crumbs={[{ label: t("navigation:breadcrumbs.profile") }]}
        actions={
          <Button variant="outline" asChild>
            <Link to="/change-password">
              <KeyRound className="size-4" />
              {t("common:actions.changePassword")}
            </Link>
          </Button>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>{t("settings:profile.detailsTitle")}</CardTitle>
            <CardDescription>
              {t("settings:profile.detailsDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSubmit} className="space-y-4" noValidate>
              {formError ? (
                <Alert variant="destructive">
                  <AlertCircle />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              ) : null}

              <FormField
                id="full_name"
                label={t("common:labels.fullName")}
                required
                error={form.formState.errors.full_name?.message}
              >
                <Input id="full_name" {...form.register("full_name")} />
              </FormField>

              <FormField
                id="email"
                label={t("settings:webProfile.emailLabel")}
                error={form.formState.errors.email?.message}
                description={t("settings:profile.emailDescription")}
              >
                <Input id="email" type="email" {...form.register("email")} />
              </FormField>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="employee_code"
                  label={t("settings:webProfile.employeeCode")}
                  description={t("settings:webProfile.employeeCodeDescription")}
                >
                  <Input id="employee_code" value={user.employee_code} readOnly disabled />
                </FormField>
                <FormField
                  id="username"
                  label={t("common:labels.username")}
                  description={t("settings:webProfile.usernameDescription")}
                >
                  <Input id="username" value={user.username} readOnly disabled />
                </FormField>
              </div>

              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t("settings:webProfile.saving")}
                  </>
                ) : (
                  t("settings:webProfile.save")
                )}
              </Button>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{t("common:language.title")}</CardTitle>
              <CardDescription>{t("common:language.description")}</CardDescription>
            </CardHeader>
            <CardContent>
              <LanguageSwitcher />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("settings:access.title")}</CardTitle>
              <CardDescription>
                {t("settings:access.description")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">{t("settings:access.rbacRoles")}</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {user.roles.length === 0 ? (
                    <span className="text-sm text-muted-foreground">{t("settings:access.noRolesAssigned")}</span>
                  ) : (
                    user.roles.map((role) => (
                      <Badge key={role} variant="outline">
                        {role}
                      </Badge>
                    ))
                  )}
                </div>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("settings:profile.accountCreated")}</p>
                <p className="font-medium">{formatDateTime(user.date_joined)}</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("settings:profile.emailVerification")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {verified ? (
                <Alert variant="success">
                  <BadgeCheck />
                  <AlertDescription>
                    {t("settings:profile.verifiedOn", { date: formatDateTime(user.email_verified_at) })}
                  </AlertDescription>
                </Alert>
              ) : (
                <>
                  <Alert variant="warning">
                    <MailWarning />
                    <AlertDescription>
                      {t("settings:profile.unverifiedWarning")}
                    </AlertDescription>
                  </Alert>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void resend()}
                    disabled={sending || !user.email}
                  >
                    {sending ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        {t("authentication:forgot.sending")}
                      </>
                    ) : (
                      t("settings:profile.resendVerification")
                    )}
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}

/** Kept exported for the router's error boundary fallback. */
export function ProfileUnavailable() {
  return (
    <ErrorState error={new Error(i18n.t("common:states.errorTitle"))} />
  )
}
