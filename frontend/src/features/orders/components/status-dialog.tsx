import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Alert, AlertDescription } from "@/components/ui/misc"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useAccess } from "@/app/access"
import { useUpdateOrderStatus } from "@/features/orders/hooks"
import type { Order } from "@/features/orders/types"
import { normalizeError } from "@/lib/api/errors"
import type { DepartmentCode, ProductionStatus } from "@/lib/api/types"

/** The subset of an order these controls read; list items satisfy it too. */
type StatusableOrder = Pick<
  Order,
  "id" | "order_number" | "cutting_man" | "operator" | "cutting_status" | "operator_status"
>

/**
 * Update one department's production status.
 *
 * Business rules the UI must not bypass:
 *  - a real transition into COMPLETED credits the *current assignee* (server-side);
 *  - requesting the current status is accepted but is a no-op (no history row);
 *  - employees may only act on departments they are currently assigned to.
 */
export function StatusUpdateDialog({
  order,
  department,
  open,
  onOpenChange,
}: {
  order: StatusableOrder
  department: DepartmentCode
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const mutation = useUpdateOrderStatus(order.id)
  const { hasScope } = useAccess()
  const current =
    department === "CUTTING" ? order.cutting_status : order.operator_status
  const [status, setStatus] = React.useState<ProductionStatus>(current)
  const [note, setNote] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)

  /**
   * Work sequencing (enforced by the server), in both directions:
   *  - operator work depends on the cut pieces, so an operator cannot complete
   *    their department before cutting is completed;
   *  - once the operator has completed, cutting cannot be sent back to pending.
   * Administrators (ALL scope) keep the override.
   */
  const adminScope = hasScope("production.update_status", "ALL")
  const cuttingPending = order.cutting_status !== "COMPLETED"
  const blockedReason = adminScope
    ? null
    : department === "OPERATOR" && cuttingPending && status === "COMPLETED"
      ? t("orders:statusDialog.operatorBlocked")
      : department === "CUTTING" &&
          order.operator_status === "COMPLETED" &&
          status === "PENDING"
        ? t("orders:statusDialog.cuttingBlocked")
        : null

  React.useEffect(() => {
    if (open) {
      setStatus(current)
      setNote("")
      setError(null)
    }
  }, [open, current])

  const submit = async () => {
    setError(null)
    try {
      await mutation.mutateAsync({
        status,
        department,
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      if (status === current) {
        toast.info(t("orders:statusDialog.unchanged"))
      } else {
        toast.success(
          t("orders:statusDialog.success", {
            department: t(`statuses:department.${department}`),
            status: t(`statuses:production.${status}`),
          }),
        )
      }
      onOpenChange(false)
    } catch (caught) {
      const apiError = normalizeError(caught)
      setError(apiError.detail)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {department === "CUTTING"
              ? t("orders:statusDialog.cuttingTitle")
              : t("orders:statusDialog.operatorTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("orders:statusDialog.description", {
              number: order.order_number,
              status: t(`statuses:production.${current}`),
            })}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {blockedReason ? (
          <Alert>
            <AlertCircle />
            <AlertDescription>{blockedReason}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="status">{t("orders:statusDialog.newStatus")}</Label>
            <Select
              value={status}
              onValueChange={(value) => setStatus(value as ProductionStatus)}
            >
              <SelectTrigger id="status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PENDING">{t("statuses:production.PENDING")}</SelectItem>
                <SelectItem value="COMPLETED">{t("statuses:production.COMPLETED")}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("orders:statusDialog.creditsHint")}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="note">{t("orders:statusDialog.noteLabel")}</Label>
            <Textarea
              id="note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t("orders:statusDialog.notePlaceholder")}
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
            {t("common:actions.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={mutation.isPending || Boolean(blockedReason)}
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("common:actions.saving")}
              </>
            ) : (
              t("orders:statusDialog.submit")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
