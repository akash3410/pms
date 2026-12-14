import { ArrowLeft, Pencil, RefreshCw, Undo2 } from "lucide-react"
import * as React from "react"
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
import { daysInRange, formatDate, formatDateTime, humanize } from "@/lib/format"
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
          toast.success("Completion credit reversed. The record is preserved.")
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
          <DialogTitle>Reverse completion credit</DialogTitle>
          <DialogDescription>
            The credit is marked reversed with your reason and an audit event —
            the row itself is never deleted.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">
            {credit.employee.full_name} · {humanize(credit.department)} ·{" "}
            {formatDate(credit.credit_date)} · order {credit.order}
          </p>
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why is this credit being reversed?"
            rows={3}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={reverse.isPending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={submit}
            disabled={reverse.isPending || !reason.trim()}
          >
            {reverse.isPending ? "Working…" : "Reverse credit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CompletionCreditsCard({ targetId }: { targetId: string }) {
  const credits = useCompletionCredits({ target: targetId })
  const [reversing, setReversing] = React.useState<CompletionCredit | null>(null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Completion credits</CardTitle>
        <CardDescription>
          One credit per eligible department completion, attributed by the
          backend. Reversals keep the row and require a reason.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {credits.isPending ? (
          <LoadingState label="Loading credits…" />
        ) : credits.isError ? (
          <ErrorState
            error={credits.error}
            title="Could not load completion credits"
            onRetry={() => void credits.refetch()}
          />
        ) : credits.data.results.length === 0 ? (
          <EmptyState
            title="No credits yet"
            description="Credits appear here as soon as an eligible department completes an order in this period."
          />
        ) : (
          <div className="space-y-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Employee</TableHead>
                  <TableHead>Department</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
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
                    <TableCell>{humanize(credit.department)}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {credit.order}
                    </TableCell>
                    <TableCell>
                      {credit.is_reversed ? (
                        <Badge variant="destructive">Reversed</Badge>
                      ) : (
                        <Badge variant="success">Counted</Badge>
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
                            <Undo2 className="size-3.5" /> Reverse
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
                Showing {credits.data.results.length} of {credits.data.count}{" "}
                credits.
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
  const search = configurationId ?? targetId
  const trail = useAuditTrail({ search, page_size: 20, ordering: "-created_at" })

  return (
    <Can permission="audit_logs.view_logs">
      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>
            Audit events recorded for this {configurationId ? "configuration" : "period"}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {trail.isPending ? (
            <LoadingState label="Loading history…" />
          ) : trail.isError ? (
            <ErrorState
              error={trail.error}
              title="Could not load the audit trail"
              onRetry={() => void trail.refetch()}
            />
          ) : trail.data.results.length === 0 ? (
            <EmptyState
              title="No recorded events"
              description="Configuration, holiday and credit changes appear here."
            />
          ) : (
            <ul className="divide-y divide-border text-sm">
              {trail.data.results.map((event) => (
                <li key={event.id} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="font-medium">
                    {humanize(event.action.replace(/\./g, " "))}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    {event.actor_label || "system"} ·{" "}
                    {formatDateTime(event.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3">
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/audit">Open full audit log</Link>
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
  const { targetId } = useParams<{ targetId: string }>()
  const query = useTarget(targetId)

  if (!targetId) {
    return <ErrorState error={new Error("Missing target id")} title="Invalid target link" />
  }
  if (query.isPending) return <LoadingState label="Loading target…" />
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/targets">
            <ArrowLeft className="size-4" />
            Back to targets
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title="Could not load this target"
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const target = query.data

  return (
    <div className="space-y-5">
      <PageHeader
        title={`${target.employee.full_name} · ${humanize(target.department)}`}
        description={`${humanize(target.period_type)} target created ${formatDateTime(
          target.created_at,
        )} by ${target.created_by?.full_name ?? "—"}`}
        crumbs={[{ label: "Targets", to: "/targets" }, { label: "Details" }]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets">
                <ArrowLeft className="size-4" />
                Targets
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              Refresh
            </Button>
            {target.is_managed ? (
              <Can permission="targets.manage_targets">
                <Button size="sm" asChild>
                  <Link to="/targets/configurations">
                    <Pencil className="size-4" />
                    Edit configuration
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
            <CardTitle>Achievement</CardTitle>
            <CardDescription>
              Completion credits attributed to this target by the backend.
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
                <dt className="text-xs text-muted-foreground">Target</dt>
                <dd className="font-medium tabular">{target.target_count}</dd>
                {target.base_target !== null &&
                target.base_target !== target.target_count ? (
                  <dd className="text-xs text-muted-foreground tabular">
                    Base {target.base_target}
                  </dd>
                ) : null}
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Achieved</dt>
                <dd className="font-medium tabular">{target.achieved_count}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Remaining</dt>
                <dd className="font-medium tabular">
                  {Math.max(0, target.target_count - target.achieved_count)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Overachievement</dt>
                <dd className="font-medium tabular">{target.overachievement}</dd>
              </div>
            </dl>
            {target.base_target !== null &&
            target.base_target !== target.target_count ? (
              <Alert>
                <AlertDescription>
                  This weekly target was adjusted from its base of{" "}
                  {target.base_target} because {target.excluded_dates.length}{" "}
                  working day(s) were excluded by holidays, leaving{" "}
                  {target.working_days} eligible working days. Elapsed days are
                  never removed retrospectively.
                </AlertDescription>
              </Alert>
            ) : null}
            <Alert>
              <AlertDescription>
                {target.is_managed ? (
                  <>
                    This period is generated by a recurring target
                    configuration. It is read-only; change the employee&apos;s
                    configuration instead.
                  </>
                ) : (
                  <>
                    This is a preserved legacy period. Target periods are
                    read-only for everyone — new targets come only from
                    recurring configurations, and historical periods are never
                    edited or deleted.
                  </>
                )}
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Target definition</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">Employee</p>
              <p className="font-medium">{target.employee.full_name}</p>
              <p className="text-xs text-muted-foreground">
                {target.employee.employee_code}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Department</p>
              <Badge variant="outline">{humanize(target.department)}</Badge>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Period type</p>
              <p className="font-medium">{humanize(target.period_type)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Date range</p>
              <p className="font-medium">
                {formatDate(target.start_date)} – {formatDate(target.end_date)}
              </p>
              <p className="text-xs text-muted-foreground">
                {daysInRange(target.start_date, target.end_date)} days
              </p>
            </div>
            {target.working_days !== null ? (
              <div>
                <p className="text-xs text-muted-foreground">Working days</p>
                <p className="font-medium tabular">{target.working_days}</p>
              </div>
            ) : null}
            <div>
              <p className="text-xs text-muted-foreground">Source</p>
              <p className="font-medium">
                {target.is_managed ? "Recurring configuration" : "Legacy manual"}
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
