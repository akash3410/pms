import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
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
      const summary = `${formatNumber(result.updated)} updated · ${formatNumber(
        result.unchanged,
      )} unchanged · ${formatNumber(result.skipped)} skipped`
      if (result.updated > 0) {
        toast.success("Bulk status update finished", { description: summary })
      } else if (result.skipped > 0) {
        toast.error("No orders were updated", { description: summary })
      } else {
        toast.info("Nothing changed", { description: summary })
      }
      onOpenChange(false)
      onCompleted(result)
    } catch (caught) {
      setError(normalizeError(caught).detail)
    }
  }

  const label = department === "CUTTING" ? "cutting" : "operator"
  const orderWord = count === 1 ? "order" : "orders"

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            Update status for {formatNumber(count)} {orderWord}
          </DialogTitle>
          <DialogDescription>
            Applies one department status to every order in the selection. Orders
            you cannot act on are skipped and reported — not silently changed. The
            overall status of each order is recalculated by the server.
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
            <Label htmlFor="bulk-department">Department</Label>
            <Select
              value={department}
              onValueChange={(value) => setDepartment(value as DepartmentCode)}
            >
              <SelectTrigger id="bulk-department">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CUTTING">Cutting</SelectItem>
                <SelectItem value="OPERATOR">Operator</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-status">New status</Label>
            <Select
              value={status}
              onValueChange={(value) => setStatus(value as ProductionStatus)}
            >
              <SelectTrigger id="bulk-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PENDING">Pending</SelectItem>
                <SelectItem value="COMPLETED">Completed</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Completing the {label} department credits the employee currently
              assigned to it, once per target period.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-note">Note (optional)</Label>
            <Textarea
              id="bulk-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Add context to every status-history entry…"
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
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Updating…
              </>
            ) : (
              `Update ${formatNumber(count)} ${orderWord}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
