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
import { useAssigneeOptions, useBulkAssign } from "@/features/orders/hooks"
import type {
  BulkAssignResult,
  SelectionResolveInput,
} from "@/features/orders/types"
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
      setError("Select an employee to assign.")
      return
    }
    try {
      const result = await mutation.mutateAsync({
        selection,
        department,
        employee_id: employeeId,
      })
      const summary = `${formatNumber(result.updated)} updated · ${formatNumber(
        result.unchanged,
      )} unchanged · ${formatNumber(result.skipped)} skipped`
      if (result.updated > 0) {
        toast.success("Bulk assignment finished", { description: summary })
      } else if (result.skipped > 0) {
        toast.error("No orders were reassigned", { description: summary })
      } else {
        toast.info("Nothing changed", { description: summary })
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
            Assign {label} for {formatNumber(count)} {orderWord}
          </DialogTitle>
          <DialogDescription>
            Replaces the current {label} assignee on every selected order. Each
            order keeps its department status and no completion credit moves.
            Orders that cannot be changed are skipped and reported.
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
            <Label htmlFor="bulk-assign-department">Department</Label>
            <Select
              value={department}
              onValueChange={(value) => setDepartment(value as DepartmentCode)}
            >
              <SelectTrigger id="bulk-assign-department">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CUTTING">Cutting</SelectItem>
                <SelectItem value="OPERATOR">Operator</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-assign-employee">Employee</Label>
            <Select
              value={employeeId}
              onValueChange={setEmployeeId}
              disabled={options.isPending || options.isError}
            >
              <SelectTrigger id="bulk-assign-employee">
                <SelectValue
                  placeholder={
                    options.isPending
                      ? "Loading employees…"
                      : (options.data ?? []).length === 0
                        ? "No eligible employees"
                        : "Select an employee"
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
                Only active employees who belong to this department are listed.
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
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Saving…
              </>
            ) : (
              `Assign ${formatNumber(count)} ${orderWord}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
