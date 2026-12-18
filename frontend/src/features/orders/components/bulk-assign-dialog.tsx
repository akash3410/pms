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
import { useAssigneeOptions, useBulkAssign } from "@/features/orders/hooks"
import type {
  BulkAssignResult,
  SelectionResolveInput,
} from "@/features/orders/types"
import { enumLabel } from "@/i18n/labels"
import { normalizeError } from "@/lib/api/errors"
import type { DepartmentCode } from "@/lib/api/types"
import { formatNumber } from "@/lib/format"

/**
 * Assign one employee to one department across the current selection.
 *
 * The dialog only collects the change; the selection is resolved (and every
 * per-order rule enforced) by the backend. Assignment keeps each order's
 * department status and never moves completion credit. The result is reported as
 * explicit updated / unchanged / skipped counts so a partial batch is never
 * presented as a clean success.
 */
export function BulkAssignDialog({
  open,
  onOpenChange,
  count,
  selection,
  onCompleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  count: number
  selection: SelectionResolveInput
  onCompleted: (result: BulkAssignResult) => void
}) {
  const { t } = useTranslation()
  const mutation = useBulkAssign()
  const [department, setDepartment] = React.useState<DepartmentCode>("CUTTING")
  const [employeeId, setEmployeeId] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const options = useAssigneeOptions(department, open)

  React.useEffect(() => {
    if (open) {
      setDepartment("CUTTING")
      setEmployeeId("")
      setError(null)
    }
  }, [open])

  // An employee eligible for one department is not necessarily eligible for the
  // other, so a department change invalidates the current choice.
  React.useEffect(() => {
    setEmployeeId("")
  }, [department])

  const submit = async () => {
    setError(null)
    if (!employeeId) {
      setError(t("orders:bulkAssign.selectEmployeeError"))
      return
    }
    try {
      const result = await mutation.mutateAsync({
        selection,
        department,
        employee_id: employeeId,
      })
      const summary = t("orders:bulkAssign.summary", {
        updated: formatNumber(result.updated),
        unchanged: formatNumber(result.unchanged),
        skipped: formatNumber(result.skipped),
      })
      if (result.updated > 0) {
        toast.success(t("orders:bulkAssign.finished"), { description: summary })
      } else if (result.skipped > 0) {
        toast.error(t("orders:bulkAssign.noneReassigned"), {
          description: summary,
        })
      } else {
        toast.info(t("orders:bulkAssign.nothingChanged"), {
          description: summary,
        })
      }
      onOpenChange(false)
      onCompleted(result)
    } catch (caught) {
      const apiError = normalizeError(caught)
      setError(
        apiError.fieldErrors.employee_id?.join(" ") ||
          apiError.fieldErrors.employee?.join(" ") ||
          apiError.detail,
      )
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
            {t("orders:bulkAssign.title", {
              count,
              formatted: formattedCount,
              department: label,
            })}
          </DialogTitle>
          <DialogDescription>
            {t("orders:bulkAssign.description", { department: label })}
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
            <Label htmlFor="bulk-assign-department">
              {t("orders:bulkAssign.department")}
            </Label>
            <Select
              value={department}
              onValueChange={(value) => setDepartment(value as DepartmentCode)}
            >
              <SelectTrigger id="bulk-assign-department">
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
            <Label htmlFor="bulk-assign-employee">
              {t("orders:bulkAssign.employee")}
            </Label>
            <Select
              value={employeeId}
              onValueChange={setEmployeeId}
              disabled={options.isPending || options.isError}
            >
              <SelectTrigger id="bulk-assign-employee">
                <SelectValue
                  placeholder={
                    options.isPending
                      ? t("orders:bulkAssign.loadingEmployees")
                      : (options.data ?? []).length === 0
                        ? t("orders:bulkAssign.noEligible")
                        : t("orders:bulkAssign.selectEmployee")
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {(options.data ?? []).map((employee) => (
                  <SelectItem key={employee.id} value={employee.id}>
                    {employee.full_name} · {employee.employee_code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {options.isError ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {normalizeError(options.error).detail}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("orders:bulkAssign.eligibleHint")}
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={mutation.isPending}
          >
            {t("orders:bulkAssign.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("orders:bulkAssign.saving")}
              </>
            ) : (
              t("orders:bulkAssign.submit", {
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
