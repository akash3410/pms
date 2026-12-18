/**
 * Forgot-password, reset-password, invitation acceptance and email verification.
 *
 * All four endpoints are public. The backend deliberately never reveals whether
 * an email address exists (forgot-password always answers 204), so the UI keeps
 * its confirmation message identical in both cases.
 */
import { zodResolver } from "@hookform/resolvers/zod"
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
} from "lucide-react"
import * as React from "react"
import { useForm, type UseFormRegisterReturn } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Link, useSearchParams } from "react-router-dom"
import { z } from "zod"

import i18n from "@/i18n"

import { FieldMessage } from "@/components/feedback/states"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/misc"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { AuthLayout } from "@/features/auth/components/auth-layout"
import { authApi } from "@/features/auth/api"
import { normalizeError } from "@/lib/api/errors"

/* -------------------------------------------------------------------------- */
/* Forgot password                                                            */
/* -------------------------------------------------------------------------- */
const forgotSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:emailRequired") })
    .email({ error: () => i18n.t("validation:invalidEmail") }),
})
type ForgotValues = z.infer<typeof forgotSchema>

export function ForgotPasswordPage() {
  const { t } = useTranslation()
  const [sent, setSent] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)
  const form = useForm<ForgotValues>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { email: "" },
  })

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      await authApi.forgotPassword(values.email)
      setSent(true)
    } catch (error) {
      setFormError(normalizeError(error).detail)
    }
  })

  if (sent) {
    return (
      <AuthLayout
        title={t("authentication:forgot.sentTitleWeb")}
        description={t("authentication:forgot.sentDescriptionWeb")}
        footer={
          <Link to="/login" className="font-medium text-primary hover:underline">
            {t("common:actions.backToSignIn")}
          </Link>
        }
      >
        <Alert variant="success">
          <MailCheck />
          <AlertTitle>{t("authentication:forgot.requestReceived")}</AlertTitle>
          <AlertDescription>
            {t("authentication:forgot.requestDescription")}
          </AlertDescription>
        </Alert>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={t("authentication:forgot.webTitle")}
      description={t("authentication:forgot.webDescription")}
      footer={
        <Link to="/login" className="font-medium text-primary hover:underline">
          {t("common:actions.backToSignIn")}
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="email">{t("authentication:forgot.email")}</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            autoFocus
            placeholder={t("authentication:login.identifierPlaceholder")}
            aria-invalid={Boolean(form.formState.errors.email)}
            {...form.register("email")}
          />
          <FieldMessage message={form.formState.errors.email?.message} />
        </div>
        <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              {t("authentication:forgot.sending")}
            </>
          ) : (
            t("authentication:forgot.submit")
          )}
        </Button>
      </form>
    </AuthLayout>
  )
}

/* -------------------------------------------------------------------------- */
/* Password field with reveal toggle                                          */
/* -------------------------------------------------------------------------- */
export function PasswordField({
  id,
  label,
  registration,
  error,
  autoComplete = "new-password",
  hint,
}: {
  id: string
  label: string
  registration: UseFormRegisterReturn
  error?: string
  autoComplete?: string
  hint?: string
}) {
  const { t } = useTranslation()
  const [visible, setVisible] = React.useState(false)
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          className="pr-9"
          aria-invalid={Boolean(error)}
          {...registration}
        />
        <button
          type="button"
          onClick={() => setVisible((value) => !value)}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
          aria-label={visible ? t("authentication:passwordField.hide") : t("authentication:passwordField.show")}
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <FieldMessage message={error} />
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Reset password                                                             */
/* -------------------------------------------------------------------------- */
const passwordSchema = z
  .object({
    password: z
      .string()
      .min(8, { error: () => i18n.t("validation:atLeast8") }),
    confirm: z
      .string()
      .min(1, { error: () => i18n.t("validation:confirmNewPassword") }),
  })
  .refine((values) => values.password === values.confirm, {
    path: ["confirm"],
    message: i18n.t("validation:passwordsDoNotMatch"),
  })
type PasswordValues = z.infer<typeof passwordSchema>

export function ResetPasswordPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const token = params.get("token") ?? ""
  const [done, setDone] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({})

  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { password: "", confirm: "" },
  })

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    setFieldErrors({})
    try {
      await authApi.resetPassword(token, values.password)
      setDone(true)
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      setFieldErrors(apiError.fieldErrors)
    }
  })

  if (!token) {
    return (
      <AuthLayout title={t("authentication:reset.invalidTitle")} description={t("authentication:reset.invalidDescription")}>
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>
            {t("authentication:reset.invalidAlert")}
          </AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link to="/forgot-password">{t("authentication:reset.requestNew")}</Link>
        </Button>
      </AuthLayout>
    )
  }

  if (done) {
    return (
      <AuthLayout
        title={t("authentication:reset.doneTitleWeb")}
        description={t("authentication:reset.doneDescriptionWeb")}
      >
        <Alert variant="success">
          <CheckCircle2 />
          <AlertDescription>{t("authentication:reset.doneAlert")}</AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link to="/login">{t("common:actions.goToSignIn")}</Link>
        </Button>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t("authentication:reset.chooseTitle")} description={t("authentication:reset.chooseDescription")}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}
        <PasswordField
          id="password"
          label={t("authentication:reset.newPassword")}
          registration={form.register("password")}
          error={form.formState.errors.password?.message}
        />
        {fieldErrors.new_password ? (
          <FieldMessage message={fieldErrors.new_password.join(" ")} />
        ) : null}
        <PasswordField
          id="confirm"
          label={t("authentication:reset.confirmPassword")}
          registration={form.register("confirm")}
          error={form.formState.errors.confirm?.message}
        />
        <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              {t("common:actions.saving")}
            </>
          ) : (
            t("authentication:reset.setNew")
          )}
        </Button>
      </form>
    </AuthLayout>
  )
}

/* -------------------------------------------------------------------------- */
/* Invitation acceptance                                                      */
/* -------------------------------------------------------------------------- */
export function AcceptInvitationPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const token = params.get("token") ?? ""
  const [done, setDone] = React.useState(false)
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { password: "", confirm: "" },
  })

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      await authApi.acceptInvitation(token, values.password)
      setDone(true)
    } catch (error) {
      setFormError(normalizeError(error).detail)
    }
  })

  if (!token) {
    return (
      <AuthLayout
        title={t("authentication:accept.incompleteTitle")}
        description={t("authentication:accept.incompleteDescription")}
      >
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{t("authentication:accept.incompleteAlert")}</AlertDescription>
        </Alert>
      </AuthLayout>
    )
  }

  if (done) {
    return (
      <AuthLayout
        title={t("authentication:accept.welcomeTitle")}
        description={t("authentication:accept.welcomeDescription")}
      >
        <Alert variant="success">
          <CheckCircle2 />
          <AlertDescription>{t("authentication:accept.welcomeAlert")}</AlertDescription>
        </Alert>
        <Button asChild className="w-full">
          <Link to="/login">{t("common:actions.goToSignIn")}</Link>
        </Button>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout
      title={t("authentication:accept.title")}
      description={t("authentication:accept.webDescription")}
      footer={
        <Link to="/login" className="font-medium text-primary hover:underline">
          {t("common:actions.backToSignIn")}
        </Link>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        ) : null}
        <PasswordField
          id="password"
          label={t("authentication:accept.password")}
          registration={form.register("password")}
          error={form.formState.errors.password?.message}
        />
        <PasswordField
          id="confirm"
          label={t("authentication:accept.confirmPassword")}
          registration={form.register("confirm")}
          error={form.formState.errors.confirm?.message}
        />
        <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              {t("authentication:accept.activating")}
            </>
          ) : (
            t("authentication:accept.submit")
          )}
        </Button>
      </form>
    </AuthLayout>
  )
}

/* -------------------------------------------------------------------------- */
/* Email verification                                                         */
/* -------------------------------------------------------------------------- */
export function VerifyEmailPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const token = params.get("token") ?? ""
  const [state, setState] = React.useState<"pending" | "success" | "error">("pending")
  const [message, setMessage] = React.useState("")

  React.useEffect(() => {
    if (!token) {
      setState("error")
      setMessage(t("authentication:verify.missingToken"))
      return
    }
    let cancelled = false
    authApi
      .verifyEmail(token)
      .then((response) => {
        if (cancelled) return
        setState("success")
        setMessage(response.detail)
      })
      .catch((error) => {
        if (cancelled) return
        setState("error")
        setMessage(normalizeError(error).detail)
      })
    return () => {
      cancelled = true
    }
  }, [token])

  return (
    <AuthLayout title={t("authentication:verify.title")}>
      {state === "pending" ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("authentication:verify.pending")}
        </div>
      ) : null}
      {state === "success" ? (
        <Alert variant="success">
          <CheckCircle2 />
          <AlertTitle>{t("authentication:verify.verifiedTitle")}</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
      {state === "error" ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>{t("authentication:verify.failedTitle")}</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
      <Button asChild className="w-full">
        <Link to="/login">{t("authentication:verify.continue")}</Link>
      </Button>
    </AuthLayout>
  )
}
