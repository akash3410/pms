import { CalendarDays, CalendarOff, Pencil, Plus, XCircle } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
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
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import { formatDate, formatNumber } from "@/lib/format"

/** Backend weekday indexes: 0 = Monday … 6 = Sunday. */
const WEEKDAY_KEYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const

function HolidayRow({ holiday }: { holiday: Holiday }) {
  const { t } = useTranslation()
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
        <Badge variant="outline">
          {enumLabel("holidayType", holiday.holiday_type)}
        </Badge>
      </TableCell>
      <TableCell>
        {holiday.is_cancelled ? (
          <Badge variant="neutral">{t("targets:holidays.cancelled")}</Badge>
        ) : (
          <Badge variant="success">{t("targets:holidays.active")}</Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        <Can permission="holidays.manage_holidays">
          {!holiday.is_cancelled ? (
            <div className="flex justify-end gap-1">
              <Button variant="ghost" size="sm" onClick={() => setEditOpen(true)}>
                <Pencil className="size-3.5" /> {t("targets:holidays.edit")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                disabled={cancel.isPending}
                onClick={() => {
                  if (!window.confirm(t("targets:holidays.cancelConfirm"))) return
                  cancel.mutate(holiday.id, {
                    onSuccess: () =>
                      toast.success(t("targets:holidays.cancelSuccess")),
                    onError: (error) => toast.error(normalizeError(error).detail),
                  })
                }}
              >
                <XCircle className="size-3.5" /> {t("targets:holidays.cancelAction")}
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
  const { t } = useTranslation()
  const settings = useTargetSettings()
  const update = useUpdateWeeklyOffDay()

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarOff className="size-4" /> {t("targets:holidays.weeklyOffDay")}
        </CardTitle>
        <CardDescription>
          {t("targets:holidays.offDayDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">
            {t("targets:holidays.offDayLabel")}
          </p>
          <Select
            value={String(settings.data?.weekly_off_day ?? 4)}
            onValueChange={(value) => {
              update.mutate(Number(value), {
                onSuccess: (data) =>
                  toast.success(
                    t("targets:holidays.offDaySuccess", {
                      day: t(
                        `targets:holidays.weekdays.${WEEKDAY_KEYS[data.weekly_off_day] ?? "monday"}`,
                      ),
                    }),
                  ),
                onError: (error) => toast.error(normalizeError(error).detail),
              })
            }}
            disabled={settings.isPending || update.isPending}
          >
            <SelectTrigger className="w-48">
              <SelectValue placeholder={t("common:actions.loading")} />
            </SelectTrigger>
            <SelectContent>
              {WEEKDAY_KEYS.map((key, index) => (
                <SelectItem key={key} value={String(index)}>
                  {t(`targets:holidays.weekdays.${key}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("targets:holidays.offDayNote")}
        </p>
      </CardContent>
    </Card>
  )
}

export function HolidaysPage() {
  const { t } = useTranslation()
  const currentYear = new Date().getFullYear()
  const [year, setYear] = React.useState(currentYear)
  const [createOpen, setCreateOpen] = React.useState(false)
  const query = useHolidays({ year, page: 1, page_size: 200 })
  const rows = query.data?.results ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("targets:holidays.title")}
        description={t("targets:holidays.description")}
        crumbs={[
          { label: t("targets:title"), to: "/targets" },
          { label: t("targets:holidaysLink") },
        ]}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/targets/configurations">
                <CalendarDays className="size-4" />
                {t("targets:holidays.configurations")}
              </Link>
            </Button>
            <Can permission="holidays.manage_holidays">
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                {t("targets:holidays.add")}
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
          <p className="text-sm font-medium">
            {t("targets:holidays.yearTitle", {
              year: formatNumber(year),
            })}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setYear(year - 1)}>
              {formatNumber(year - 1)}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setYear(year + 1)}>
              {formatNumber(year + 1)}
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
            title={t("targets:holidays.emptyTitle")}
            description={t("targets:holidays.emptyDescriptionAction")}
            action={
              <Can permission="holidays.manage_holidays">
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  {t("targets:holidays.add")}
                </Button>
              </Can>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("targets:holidays.column.date")}</TableHead>
                <TableHead>{t("targets:holidays.column.holiday")}</TableHead>
                <TableHead>{t("targets:holidays.column.type")}</TableHead>
                <TableHead>{t("targets:holidays.column.status")}</TableHead>
                <TableHead className="text-right">
                  {t("targets:holidays.column.actions")}
                </TableHead>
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
