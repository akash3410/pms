import { Loader2, MailCheck, Save, Send } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import axios from "axios"

import { Can, useAccess } from "@/app/access"
import { ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { FormField } from "@/components/shared/form-field"
import { Alert, AlertDescription, Separator, Switch } from "@/components/ui/misc"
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
import { Label } from "@/components/ui/label"
import {
  useEmailConfiguration,
  useTestEmail,
  useUpdateEmailConfiguration,
} from "@/features/settings/hooks"
import { normalizeError } from "@/lib/api/errors"

interface Draft {
  host: string
  port: string
  username: string
  from_email: string
  timeout: string
  password_env_var: string
  use_tls: boolean
  use_ssl: boolean
  is_active: boolean
}

const EMPTY: Draft = {
  host: "",
  port: "587",
  username: "",
  from_email: "",
  timeout: "10",
  password_env_var: "EMAIL_HOST_PASSWORD",
  use_tls: true,
  use_ssl: false,
  is_active: false,
}

export function EmailSettingsPage() {
  const { t } = useTranslation()
  const { isSuperuser } = useAccess()
  const query = useEmailConfiguration(true)
  const update = useUpdateEmailConfiguration()
  const test = useTestEmail()

  const [draft, setDraft] = React.useState<Draft>(EMPTY)
  const [dirty, setDirty] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [testAddress, setTestAddress] = React.useState("")
  const [lastTest, setLastTest] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!query.data) return
    setDraft({
      host: query.data.host,
      port: String(query.data.port),
      username: query.data.username,
      from_email: query.data.from_email,
      timeout: String(query.data.timeout),
      password_env_var: query.data.password_env_var,
      use_tls: query.data.use_tls,
      use_ssl: query.data.use_ssl,
      is_active: query.data.is_active,
    })
    setDirty(false)
  }, [query.data])

  if (query.isPending) return <LoadingState label={t("settings:email.loading")} />
  if (query.isError) {
    return (
      <div className="space-y-4">
        <PageHeader title={t("settings:email.title")} crumbs={[{ label: t("navigation:breadcrumbs.email") }]} />
        <ErrorState
          error={query.error}
          title={t("settings:email.errorTitle")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const config = query.data
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }))
    setDirty(true)
  }

  const save = async () => {
    setError(null)
    try {
      await update.mutateAsync({
        host: draft.host,
        port: Number(draft.port),
        username: draft.username,
        from_email: draft.from_email,
        timeout: Number(draft.timeout),
        password_env_var: draft.password_env_var,
        use_tls: draft.use_tls,
        use_ssl: draft.use_ssl,
        is_active: draft.is_active,
      })
      toast.success(t("settings:email.savedToast"))
      setDirty(false)
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  const sendTest = async () => {
    setLastTest(null)
    try {
      const result = await test.mutateAsync(testAddress || undefined)
      setLastTest(result.detail)
      toast.success(result.detail)
    } catch (caught) {
      const apiError = normalizeError(caught)
      // A 502 body carries the exception class name, never credentials.
      const reason = axios.isAxiosError<{ reason?: string }>(caught)
        ? caught.response?.data?.reason
        : undefined
      setLastTest(reason ? `${apiError.detail} (${reason})` : apiError.detail)
      toast.error(apiError.detail)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("settings:email.title")}
        description={t("settings:email.description")}
        crumbs={[{ label: t("navigation:breadcrumbs.emailConfig") }]}
        actions={isSuperuser ? <Badge variant="info">{t("common:labels.superuser")}</Badge> : null}
      />

      <Alert>
        <MailCheck />
        <AlertDescription>
          {t("settings:email.passwordNote")}
        </AlertDescription>
      </Alert>

      <Can permission="system.manage_email_config">
        <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>{t("settings:email.transport")}</CardTitle>
              <CardDescription>
                {t("settings:email.currentStatus")}{" "}
                {config.is_active ? (
                  <Badge variant="success">{t("settings:email.active")}</Badge>
                ) : (
                  <Badge variant="neutral">{t("settings:email.inactive")}</Badge>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {error ? (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="smtp-host" label={t("settings:email.host")} required>
                  <Input
                    id="smtp-host"
                    value={draft.host}
                    onChange={(event) => set("host", event.target.value)}
                  />
                </FormField>
                <FormField id="smtp-port" label={t("settings:email.port")} required>
                  <Input
                    id="smtp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={draft.port}
                    onChange={(event) => set("port", event.target.value)}
                  />
                </FormField>
                <FormField id="smtp-user" label={t("settings:email.username")}>
                  <Input
                    id="smtp-user"
                    value={draft.username}
                    onChange={(event) => set("username", event.target.value)}
                  />
                </FormField>
                <FormField id="smtp-from" label={t("settings:email.fromAddress")} required>
                  <Input
                    id="smtp-from"
                    type="email"
                    value={draft.from_email}
                    onChange={(event) => set("from_email", event.target.value)}
                  />
                </FormField>
                <FormField
                  id="smtp-env"
                  label={t("settings:email.passwordEnvVar")}
                  required
                  description={t("settings:email.passwordEnvVarDescription")}
                >
                  <Input
                    id="smtp-env"
                    value={draft.password_env_var}
                    onChange={(event) => set("password_env_var", event.target.value)}
                  />
                </FormField>
                <FormField id="smtp-timeout" label={t("settings:email.timeout")}>
                  <Input
                    id="smtp-timeout"
                    type="number"
                    min={1}
                    max={120}
                    value={draft.timeout}
                    onChange={(event) => set("timeout", event.target.value)}
                  />
                </FormField>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="flex items-center gap-2">
                  <Switch
                    id="smtp-tls"
                    checked={draft.use_tls}
                    onCheckedChange={(checked) => set("use_tls", checked)}
                  />
                  <Label htmlFor="smtp-tls">{t("settings:email.starttls")}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    id="smtp-ssl"
                    checked={draft.use_ssl}
                    onCheckedChange={(checked) => set("use_ssl", checked)}
                  />
                  <Label htmlFor="smtp-ssl">{t("settings:email.implicitSsl")}</Label>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    id="smtp-active"
                    checked={draft.is_active}
                    onCheckedChange={(checked) => set("is_active", checked)}
                  />
                  <Label htmlFor="smtp-active">{t("settings:email.enabled")}</Label>
                </div>
              </div>

              <Separator />

              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  {t("settings:email.transportNote")}
                </p>
                <Button onClick={() => void save()} disabled={!dirty || update.isPending}>
                  {update.isPending ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t("common:actions.saving")}
                    </>
                  ) : (
                    <>
                      <Save className="size-4" />
                      {t("settings:email.save")}
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-5">
            <Card>
              <CardHeader>
                <CardTitle>{t("settings:email.credentialStatus")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t("settings:email.passwordPresent")}</span>
                  {config.has_password ? (
                    <Badge variant="success">{t("settings:email.detected")}</Badge>
                  ) : (
                    <Badge variant="destructive">{t("settings:email.missing")}</Badge>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t("settings:email.environmentVariable")}</span>
                  <code className="text-xs">{config.password_env_var}</code>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("settings:email.credentialNote")}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t("settings:email.testTitle")}</CardTitle>
                <CardDescription>
                  {t("settings:email.testDescription")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="test-email">{t("settings:email.recipient")}</Label>
                  <Input
                    id="test-email"
                    type="email"
                    placeholder={t("settings:email.recipientPlaceholder")}
                    value={testAddress}
                    onChange={(event) => setTestAddress(event.target.value)}
                  />
                </div>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => void sendTest()}
                  disabled={test.isPending}
                >
                  {test.isPending ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      {t("settings:email.sending")}
                    </>
                  ) : (
                    <>
                      <Send className="size-4" />
                      {t("settings:email.sendTest")}
                    </>
                  )}
                </Button>
                {lastTest ? (
                  <p className="text-xs text-muted-foreground">{lastTest}</p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </div>
      </Can>
    </div>
  )
}
