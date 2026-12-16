import { CalendarDays, CalendarOff, Pencil, Plus, XCircle } from "lucide-react"
import * as React from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"

import { Can } from "@/app/access"
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { HolidayFormDialog } from "@/features/targets/components/holiday-form-dialog"
import {
  useCancelHoliday,
  useHolidays,
  useTargetSettings,
  useUpdateWeeklyOffDay,
} from "@/features/targets/hooks"
import type { Holiday } from "@/features/targets/types"
import { normalizeError } from "@/lib/api/errors"
import { formatDate, humanize } from "@/lib/format"

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]

function HolidayRow({ holiday }: { holiday: Holiday }) {
  const [editOpen, setEditOpen] = React.useState(false)
  const cancel = useCancelHoliday()

  return (
    <TableRow>
      <TableCell className="font-medium">{formatDate(holiday.date)}</TableCell>
      <TableCell>
        <p className="font-medium">{holiday.name}</p>
        {holiday.description ? (
          <p className="text-xs text-muted-foreground">{holiday.description}</p>
        ) : null}
      </TableCell>
      <TableCell>
        <Badge variant="outline">{humanize(holiday.holiday_type)}</Badge>
      </TableCell>
      <TableCell>
        {holiday.is_cancelled ? (
          <Badge variant="neutral">Cancelled</Badge>
        ) : (
          <Badge variant="success">Active</Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        <Can permission="holidays.manage_holidays">
          {!holiday.is_cancelled ? (
            <div className="flex justify-end gap-1">
              <Button variant="ghost" size="sm" onClick={() => setEditOpen(true)}>
                <Pencil className="size-3.5" /> Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                disabled={cancel.isPending}
                onClick={() => {
                  if (!window.confirm("Cancel this holiday? The record is preserved.")) return
                  cancel.mutate(holiday.id, {
                    onSuccess: () => toast.success("Holiday cancelled."),
                    onError: (error) => toast.error(normalizeError(error).detail),
                  })
                }}
              >
                <XCircle className="size-3.5" /> Cancel
              </Button>
            </div>
          ) : null}
        </Can>
        <HolidayFormDialog open={editOpen} onOpenChange={setEditOpen} holiday={holiday} />
      </TableCell>
    </TableRow>
  )
}

function WeeklyOffDayCard() {
  const settings = useTargetSettings()
  const update = useUpdateWeeklyOffDay()

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarOff className="size-4" /> Weekly off-day
        </CardTitle>
        <CardDescription>
          One shared non-working day, used for planning and display only. It
          does not remove a target: recurring daily and weekly targets cover
          every calendar day.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Off-day</p>
          <Select
            value={String(settings.data?.weekly_off_day ?? 4)}
            onValueChange={(value) => {
              update.mutate(Number(value), {
                onSuccess: (data) =>
                  toast.success(`Weekly off-day set to ${data.weekly_off_day_name}.`),
                onError: (error) => toast.error(normalizeError(error).detail),
              })
            }}
            disabled={settings.isPending || update.isPending}
          >
            <SelectTrigger className="w-48">
              <SelectValue placeholder="Loading…" />
            </SelectTrigger>
            <SelectContent>
              {WEEKDAYS.map((label, index) => (
                <SelectItem key={label} value={String(index)}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          A change applies from the next weekly period; the current week is not
          recalculated.
        </p>
      </CardContent>
    </Card>
  )
}

export function HolidaysPage() {
  const currentYear = new Date().getFullYear()
  const [year, setYear] = React.useState(currentYear)
  const [createOpen, setCreateOpen] = React.useState(false)
  const query = useHolidays({ year, page: 1, page_size: 200 })
  const rows = query.data?.results ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title="Holiday calendar"
        description="Government and factory holidays. The calendar is a shared reference: holidays are recorded and never deleted, and they do not reduce a recurring daily or weekly target."
        crumbs={[{ label: "Targets", to: "/targets" }, { label: "Holidays" }]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets/configurations">
                <CalendarDays className="size-4" />
                Configurations
              </Link>
            </Button>
            <Can permission="holidays.manage_holidays">
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                Add holiday
              </Button>
            </Can>
          </>
        }
      />

      <Can permission="targets.manage_targets">
        <WeeklyOffDayCard />
      </Can>

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-4">
          <p className="text-sm font-medium">{year} holidays</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setYear(year - 1)}>
              {year - 1}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setYear(year + 1)}>
              {year + 1}
            </Button>
          </div>
        </div>

        {query.isPending ? (
          <TableSkeleton rows={5} columns={4} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={CalendarDays}
            title="No holidays for this year"
            description="Add a holiday to record it on the shared calendar."
            action={
              <Can permission="holidays.manage_holidays">
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  Add holiday
                </Button>
              </Can>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Holiday</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((holiday) => (
                <HolidayRow key={holiday.id} holiday={holiday} />
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Can permission="holidays.manage_holidays">
        <HolidayFormDialog open={createOpen} onOpenChange={setCreateOpen} />
      </Can>
    </div>
  )
}
