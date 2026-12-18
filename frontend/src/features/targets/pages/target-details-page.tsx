import { ArrowLeft, Pencil, RefreshCw, Undo2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"

import { Can } from "@/app/access"
import { EmptyState, ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { TargetProgress } from "@/features/targets/components/target-progress"
import {
  useCompletionCredits,
  useReverseCredit,
  useTarget,
} from "@/features/targets/hooks"
import type { CompletionCredit } from "@/features/targets/types"
import { useAuditTrail } from "@/features/rbac/hooks"
import { enumLabel } from "@/i18n/labels"
import {
  daysInRange,
  formatDate,
  formatDateTime,
  formatNumber,
  humanize,
} from "@/lib/format"
import { normalizeError } from "@/lib/api/errors"

/* -------------------------------------------------------------------------- */
/* Completion credits (read + reverse; never deleted)                          */
/* -------------------------------------------------------------------------- */

function ReverseCreditDialog({
  credit,
  onOpenChange,
}: {
  credit: CompletionCredit
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = React.useState("")
  const reverse = useReverseCredit()

  const close = () => {
    if (reverse.isPending) return
    setReason("")
    onOpenChange(false)
  }

  const submit = () => {
    const trimmed = reason.trim()
    if (!trimmed) return
    reverse.mutate(
      { id: credit.id, reason: trimmed },
      {
        onSuccess: () => {
          toast.success(t("targets:details.credits.reversedToast"))
          close()
        },
        onError: (error) => toast.error(normalizeError(error).detail),
      },
    )
  }

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("targets:details.credits.reverseTitle")}</DialogTitle>
          <DialogDescription>
            {t("targets:details.credits.reverseDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">
            {t("targets:details.credits.reverseContext", {
              name: credit.employee.full_name,
              department: enumLabel("department", credit.department),
              date: formatDate(credit.credit_date),
              order: credit.order,
            })}
          </p>
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t("targets:details.credits.reversePlaceholder")}
            rows={3}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={reverse.isPending}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={submit}
            disabled={reverse.isPending || !reason.trim()}
          >
            {reverse.isPending
              ? t("targets:details.credits.reverseWorking")
              : t("targets:details.credits.reverseSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CompletionCreditsCard({ targetId }: { targetId: string }) {
  const { t } = useTranslation()
  const credits = useCompletionCredits({ target: targetId })
  const [reversing, setReversing] = React.useState<CompletionCredit | null>(null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("targets:details.credits.title")}</CardTitle>
        <CardDescription>
          {t("targets:details.credits.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {credits.isPending ? (
          <LoadingState label={t("targets:details.credits.loading")} />
        ) : credits.isError ? (
          <ErrorState
            error={credits.error}
            title={t("targets:details.credits.loadError")}
            onRetry={() => void credits.refetch()}
          />
        ) : credits.data.results.length === 0 ? (
          <EmptyState
            title={t("targets:details.credits.emptyTitle")}
            description={t("targets:details.credits.emptyDescription")}
          />
        ) : (
          <div className="space-y-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("targets:details.credits.column.date")}</TableHead>
                  <TableHead>
                    {t("targets:details.credits.column.employee")}
                  </TableHead>
                  <TableHead>
                    {t("targets:details.credits.column.department")}
                  </TableHead>
                  <TableHead>
                    {t("targets:details.credits.column.order")}
                  </TableHead>
                  <TableHead>
                    {t("targets:details.credits.column.status")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("targets:details.credits.column.action")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {credits.data.results.map((credit) => (
                  <TableRow key={credit.id}>
                    <TableCell className="tabular">
                      {formatDate(credit.credit_date)}
                    </TableCell>
                    <TableCell className="font-medium">
                      {credit.employee.full_name}
                    </TableCell>
                    <TableCell>
                      {enumLabel("department", credit.department)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {credit.order}
                    </TableCell>
                    <TableCell>
                      {credit.is_reversed ? (
                        <Badge variant="destructive">
                          {t("targets:details.credits.reversed")}
                        </Badge>
                      ) : (
                        <Badge variant="success">
                          {t("targets:details.credits.counted")}
                        </Badge>
                      )}
                      {credit.is_reversed && credit.reversal_reason ? (
                        <p className="mt-1 max-w-56 text-xs text-muted-foreground">
                          {credit.reversal_reason}
                          {credit.reversed_by
                            ? ` — ${credit.reversed_by.full_name}`
                            : ""}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">
                      <Can permission="targets.correct_credits">
                        {!credit.is_reversed ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive"
                            onClick={() => setReversing(credit)}
                          >
                            <Undo2 className="size-3.5" />{" "}
                            {t("targets:details.credits.reverse")}
                          </Button>
                        ) : null}
                      </Can>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {credits.data.count > credits.data.results.length ? (
              <p className="text-xs text-muted-foreground">
                {t("targets:details.credits.showing", {
                  shown: formatNumber(credits.data.results.length),
                  total: formatNumber(credits.data.count),
                })}
              </p>
            ) : null}
          </div>
        )}
        {reversing ? (
          <ReverseCreditDialog credit={reversing} onOpenChange={() => setReversing(null)} />
        ) : null}
      </CardContent>
    </Card>
  )
}

/* -------------------------------------------------------------------------- */
/* Audit history for this period                                               */
/* -------------------------------------------------------------------------- */

function TargetHistoryCard({
  targetId,
  configurationId,
}: {
  targetId: string
  configurationId: string | null
}) {
  // Generated periods are governed by their configuration, so the lifecycle
  // events (create/update/pause/resume/deactivate) target the configuration;
  // legacy rows are looked up by their own id.
  const { t } = useTranslation()
  const search = configurationId ?? targetId
  const trail = useAuditTrail({ search, page_size: 20, ordering: "-created_at" })

  return (
    <Can permission="audit_logs.view_logs">
      <Card>
        <CardHeader>
          <CardTitle>{t("targets:details.history.title")}</CardTitle>
          <CardDescription>
            {configurationId
              ? t("targets:details.history.descriptionConfig")
              : t("targets:details.history.descriptionPeriod")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {trail.isPending ? (
            <LoadingState label={t("targets:details.history.loading")} />
          ) : trail.isError ? (
            <ErrorState
              error={trail.error}
              title={t("targets:details.history.loadError")}
              onRetry={() => void trail.refetch()}
            />
          ) : trail.data.results.length === 0 ? (
            <EmptyState
              title={t("targets:details.history.emptyTitle")}
              description={t("targets:details.history.emptyDescription")}
            />
          ) : (
            <ul className="divide-y divide-border text-sm">
              {trail.data.results.map((event) => (
                <li key={event.id} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="font-medium">
                    {humanize(event.action.replace(/\./g, " "))}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    {event.actor_label || t("targets:details.history.system")} ·{" "}
                    {formatDateTime(event.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3">
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/audit">
                {t("targets:details.history.openLog")}
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </Can>
  )
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export function TargetDetailsPage() {
  const { t } = useTranslation()
  const { targetId } = useParams<{ targetId: string }>()
  const query = useTarget(targetId)

  if (!targetId) {
    return (
      <ErrorState
        error={new Error(t("targets:details.invalidLink"))}
        title={t("targets:details.invalidLink")}
      />
    )
  }
  if (query.isPending) return <LoadingState label={t("targets:details.loading")} />
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/targets">
            <ArrowLeft className="size-4" />
            {t("targets:details.backToTargets")}
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title={t("targets:details.loadError")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const target = query.data

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("targets:details.titleWithDept", {
          name: target.employee.full_name,
          department: enumLabel("department", target.department),
        })}
        description={t("targets:details.description", {
          period: enumLabel("period", target.period_type),
          date: formatDateTime(target.created_at),
          name: target.created_by?.full_name ?? "—",
        })}
        crumbs={[
          { label: t("targets:title"), to: "/targets" },
          { label: t("targets:details.detailsCrumb") },
        ]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets">
                <ArrowLeft className="size-4" />
                {t("targets:details.targets")}
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("targets:details.refresh")}
            </Button>
            {target.is_managed ? (
              <Can permission="targets.manage_targets">
                <Button size="sm" asChild>
                  <Link to="/targets/configurations">
                    <Pencil className="size-4" />
                    {t("targets:details.editConfiguration")}
                  </Link>
                </Button>
              </Can>
            ) : null}
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t("targets:details.achievement")}</CardTitle>
            <CardDescription>
              {t("targets:details.achievementDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <TargetProgress
              achieved={target.achieved_count}
              target={target.target_count}
              className="max-w-xl"
            />
            <dl className="grid gap-4 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("targets:details.target")}
                </dt>
                <dd className="font-medium tabular">
                  {formatNumber(target.target_count)}
                </dd>
                {target.base_target !== null &&
                target.base_target !== target.target_count ? (
                  <dd className="text-xs text-muted-foreground tabular">
                    {t("targets:details.base", {
                      value: formatNumber(target.base_target),
                    })}
                  </dd>
                ) : null}
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("targets:details.achieved")}
                </dt>
                <dd className="font-medium tabular">
                  {formatNumber(target.achieved_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("targets:details.remaining")}
                </dt>
                <dd className="font-medium tabular">
                  {formatNumber(
                    Math.max(0, target.target_count - target.achieved_count),
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("targets:details.overachievement")}
                </dt>
                <dd className="font-medium tabular">
                  {formatNumber(target.overachievement)}
                </dd>
              </div>
            </dl>
            {target.base_target !== null &&
            target.base_target !== target.target_count ? (
              <Alert>
                <AlertDescription>
                  {t("targets:details.adjusted", {
                    count: target.excluded_dates.length,
                    formatted: formatNumber(target.excluded_dates.length),
                    base: formatNumber(target.base_target),
                    working: formatNumber(target.working_days),
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
            <Alert>
              <AlertDescription>
                {target.is_managed
                  ? t("targets:details.readOnlyManaged")
                  : t("targets:details.readOnlyLegacy")}
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("targets:details.definition")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.employee")}
              </p>
              <p className="font-medium">{target.employee.full_name}</p>
              <p className="text-xs text-muted-foreground">
                {target.employee.employee_code}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.department")}
              </p>
              <Badge variant="outline">
                {enumLabel("department", target.department)}
              </Badge>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.periodType")}
              </p>
              <p className="font-medium">
                {enumLabel("period", target.period_type)}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.dateRange")}
              </p>
              <p className="font-medium">
                {formatDate(target.start_date)} – {formatDate(target.end_date)}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.days", {
                  count: daysInRange(target.start_date, target.end_date),
                  formatted: formatNumber(
                    daysInRange(target.start_date, target.end_date),
                  ),
                })}
              </p>
            </div>
            {target.working_days !== null ? (
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("targets:details.workingDays")}
                </p>
                <p className="font-medium tabular">
                  {formatNumber(target.working_days)}
                </p>
              </div>
            ) : null}
            <div>
              <p className="text-xs text-muted-foreground">
                {t("targets:details.source")}
              </p>
              <p className="font-medium">
                {target.is_managed
                  ? t("targets:details.sourceRecurring")
                  : t("targets:details.sourceLegacy")}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <CompletionCreditsCard targetId={target.id} />
      <TargetHistoryCard
        targetId={target.id}
        configurationId={target.configuration}
      />
    </div>
  )
}
