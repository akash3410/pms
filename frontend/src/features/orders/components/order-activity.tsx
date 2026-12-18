import { ArrowRight, History, Loader2, MessageSquarePlus, StickyNote } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { toast } from "sonner"

import {
  EmptyState,
  ErrorState,
  TableSkeleton,
} from "@/components/feedback/states"
import { DataPagination } from "@/components/shared/pagination"
import { Can } from "@/app/access"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  useCreateOrderNote,
  useOrderAssignments,
  useOrderHistory,
  useOrderNotes,
} from "@/features/orders/hooks"
import { ProductionStatusBadge } from "@/components/shared/status-badge"
import { enumLabel } from "@/i18n/labels"
import { formatDateTime } from "@/lib/format"
import { normalizeError } from "@/lib/api/errors"
import type { NoteDepartment, UserRef } from "@/lib/api/types"

function person(user: UserRef | null): string {
  if (!user) return "—"
  return `${user.full_name} (${user.employee_code})`
}

function noteDepartmentLabel(department: NoteDepartment, t: TFunction): string {
  switch (department) {
    case "CUTTING":
      return t("orders:activity.noteCutting")
    case "OPERATOR":
      return t("orders:activity.noteOperator")
    default:
      return t("orders:activity.noteGeneral")
  }
}

/** Immutable assignment / reassignment trail. */
export function AssignmentHistoryTable({ orderId }: { orderId: string }) {
  const { t } = useTranslation()
  const [page, setPage] = React.useState(1)
  const query = useOrderAssignments(orderId, page)
  const rows = query.data?.results ?? []

  if (query.isPending) return <TableSkeleton rows={4} columns={4} />
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (rows.length === 0)
    return (
      <EmptyState
        icon={History}
        title={t("orders:activity.noAssignmentsTitle")}
        description={t("orders:activity.noAssignmentsDescription")}
      />
    )

  return (
    <div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("orders:activity.colDepartment")}</TableHead>
            <TableHead>{t("orders:activity.colChange")}</TableHead>
            <TableHead>{t("orders:activity.colAssignedBy")}</TableHead>
            <TableHead>{t("orders:activity.colWhen")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell>
                <Badge variant="outline">{enumLabel("department", entry.department)}</Badge>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap items-center gap-1.5 text-sm">
                  <span className={entry.previous_employee ? "" : "text-muted-foreground"}>
                    {entry.previous_employee
                      ? person(entry.previous_employee)
                      : t("common:labels.unassigned")}
                  </span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="font-medium">{person(entry.new_employee)}</span>
                </div>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {person(entry.assigned_by)}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {formatDateTime(entry.assigned_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <DataPagination
        page={page}
        pageSize={10}
        count={query.data?.count ?? 0}
        onPageChange={setPage}
      />
    </div>
  )
}

/** Immutable production status trail. */
export function StatusHistoryTable({ orderId }: { orderId: string }) {
  const { t } = useTranslation()
  const [page, setPage] = React.useState(1)
  const query = useOrderHistory(orderId, page)
  const rows = query.data?.results ?? []

  if (query.isPending) return <TableSkeleton rows={4} columns={4} />
  if (query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (rows.length === 0)
    return (
      <EmptyState
        icon={History}
        title={t("orders:activity.noHistoryTitle")}
        description={t("orders:activity.noHistoryDescription")}
      />
    )

  return (
    <div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("orders:activity.colDepartment")}</TableHead>
            <TableHead>{t("orders:activity.colTransition")}</TableHead>
            <TableHead>{t("orders:activity.colEmployee")}</TableHead>
            <TableHead>{t("orders:activity.colNote")}</TableHead>
            <TableHead>{t("orders:activity.colWhen")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell>
                <Badge variant="outline">{enumLabel("department", entry.department)}</Badge>
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    {enumLabel("production", entry.previous_status)}
                  </span>
                  <ArrowRight className="size-3 text-muted-foreground" aria-hidden="true" />
                  <ProductionStatusBadge status={entry.new_status} />
                </div>
              </TableCell>
              <TableCell className="text-sm">{person(entry.employee)}</TableCell>
              <TableCell className="max-w-[280px] truncate text-sm text-muted-foreground">
                {entry.note || "—"}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {formatDateTime(entry.created_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <DataPagination
        page={page}
        pageSize={10}
        count={query.data?.count ?? 0}
        onPageChange={setPage}
      />
    </div>
  )
}

/** Order notes with an inline composer. */
export function NotesPanel({
  orderId,
  defaultDepartment = "GENERAL",
}: {
  orderId: string
  defaultDepartment?: NoteDepartment
}) {
  const { t } = useTranslation()
  const [page, setPage] = React.useState(1)
  const [body, setBody] = React.useState("")
  const [department, setDepartment] = React.useState<NoteDepartment>(defaultDepartment)
  const [error, setError] = React.useState<string | null>(null)
  const query = useOrderNotes(orderId, page)
  const createNote = useCreateOrderNote(orderId)
  const rows = query.data?.results ?? []

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    if (!body.trim()) {
      setError(t("orders:activity.noteRequired"))
      return
    }
    try {
      await createNote.mutateAsync({ department, body: body.trim() })
      setBody("")
      setPage(1)
      toast.success(t("orders:activity.noteAdded"))
    } catch (caught) {
      const apiError = normalizeError(caught)
      setError(apiError.fieldErrors.body?.join(" ") || apiError.detail)
    }
  }

  return (
    <div className="space-y-4">
      <Can permission="orders.create_note">
        <form
          onSubmit={(event) => void submit(event)}
          className="space-y-2 rounded-lg border border-border bg-muted/30 p-4"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-medium">{t("orders:activity.addNote")}</p>
            <div className="w-full sm:w-44">
              <Select
                value={department}
                onValueChange={(value) => setDepartment(value as NoteDepartment)}
              >
                <SelectTrigger size="sm" aria-label={t("orders:activity.noteDepartment")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GENERAL">{t("orders:activity.noteGeneral")}</SelectItem>
                  <SelectItem value="CUTTING">{t("orders:activity.noteCutting")}</SelectItem>
                  <SelectItem value="OPERATOR">{t("orders:activity.noteOperator")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <Textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={t("orders:activity.notePlaceholder")}
            aria-label={t("orders:activity.noteBody")}
            maxLength={2000}
          />
          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={createNote.isPending}>
              {createNote.isPending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("common:actions.saving")}
                </>
              ) : (
                <>
                  <MessageSquarePlus className="size-4" />
                  {t("orders:activity.addNoteButton")}
                </>
              )}
            </Button>
          </div>
        </form>
      </Can>

      {query.isPending ? (
        <TableSkeleton rows={3} columns={2} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={StickyNote}
          title={t("orders:activity.noNotesTitle")}
          description={t("orders:activity.noNotesDescription")}
        />
      ) : (
        <>
          <ul className="space-y-3">
            {rows.map((note) => (
              <li key={note.id} className="rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{note.author.full_name}</span>
                  <span aria-hidden="true">·</span>
                  <span>{note.author.employee_code}</span>
                  <Badge variant="outline">{noteDepartmentLabel(note.department, t)}</Badge>
                  <span className="ml-auto">{formatDateTime(note.created_at)}</span>
                </div>
                <p className="mt-2 text-sm whitespace-pre-wrap">{note.body}</p>
              </li>
            ))}
          </ul>
          <DataPagination
            page={page}
            pageSize={10}
            count={query.data?.count ?? 0}
            onPageChange={setPage}
          />
        </>
      )}
    </div>
  )
}
