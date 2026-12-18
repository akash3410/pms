import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Alert, AlertDescription } from "@/components/ui/misc"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useBulkUpdateStatus } from "@/features/orders/hooks"
import type {
  BulkStatusResult,
  OrderListParams,
  SelectionResolveInput,
} from "@/features/orders/types"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import type { DepartmentCode, ProductionStatus } from "@/lib/api/types"
import { formatNumber } from "@/lib/format"

/**
 * Update one department's status across the current selection.
 *
 * The dialog only collects the change; the selection is resolved (and every
 * per-order rule enforced) by the backend. The result is reported as explicit
 * updated / unchanged / skipped counts so a partial batch is never presented as
 * a clean success.
 */
export function BulkStatusDialog({
  open,
  onOpenChange,
  count,
  params,
  selection,
  onCompleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  count: number
  params: OrderListParams
  selection: SelectionResolveInput
  onCompleted: (result: BulkStatusResult) => void
}) {
  const { t } = useTranslation()
  const mutation = useBulkUpdateStatus(params)
  const [department, setDepartment] = React.useState<DepartmentCode>("CUTTING")
  const [status, setStatus] = React.useState<ProductionStatus>("COMPLETED")
  const [note, setNote] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      setDepartment("CUTTING")
      setStatus("COMPLETED")
      setNote("")
      setError(null)
    }
  }, [open])

  const submit = async () => {
    setError(null)
    try {
      const result = await mutation.mutateAsync({
        selection,
        department,
        status,
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      const summary = t("orders:bulkAssign.summary", {
        updated: formatNumber(result.updated),
        unchanged: formatNumber(result.unchanged),
        skipped: formatNumber(result.skipped),
      })
      if (result.updated > 0) {
        toast.success(t("orders:bulkStatus.finished"), { description: summary })
      } else if (result.skipped > 0) {
        toast.error(t("orders:bulkStatus.noneUpdated"), { description: summary })
      } else {
        toast.info(t("orders:bulkStatus.nothingChanged"), {
          description: summary,
        })
      }
      onOpenChange(false)
      onCompleted(result)
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  const label = enumLabel("department", department)
  const formattedCount = formatNumber(count)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("orders:bulkStatus.title", {
              count,
              formatted: formattedCount,
            })}
          </DialogTitle>
          <DialogDescription>
            {t("orders:bulkStatus.description")}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-department">
              {t("orders:bulkStatus.department")}
            </Label>
            <Select
              value={department}
              onValueChange={(value) => setDepartment(value as DepartmentCode)}
            >
              <SelectTrigger id="bulk-department">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CUTTING">
                  {enumLabel("department", "CUTTING")}
                </SelectItem>
                <SelectItem value="OPERATOR">
                  {enumLabel("department", "OPERATOR")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-status">
              {t("orders:bulkStatus.newStatus")}
            </Label>
            <Select
              value={status}
              onValueChange={(value) => setStatus(value as ProductionStatus)}
            >
              <SelectTrigger id="bulk-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PENDING">
                  {enumLabel("production", "PENDING")}
                </SelectItem>
                <SelectItem value="COMPLETED">
                  {enumLabel("production", "COMPLETED")}
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("orders:bulkStatus.creditsHint", { department: label })}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-note">
              {t("orders:bulkStatus.noteLabel")}
            </Label>
            <Textarea
              id="bulk-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t("orders:bulkStatus.notePlaceholder")}
              maxLength={1000}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={mutation.isPending}
          >
            {t("orders:bulkStatus.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("orders:bulkStatus.updating")}
              </>
            ) : (
              t("orders:bulkStatus.submit", {
                count,
                formatted: formattedCount,
              })
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
