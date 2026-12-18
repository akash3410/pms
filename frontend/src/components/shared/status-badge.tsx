import { CheckCircle2, CircleDashed, Loader2 } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { enumLabel } from "@/i18n/labels"
import type { OverallStatus, ProductionStatus } from "@/lib/api/types"

/**
 * Status colours are semantic and identical everywhere:
 * pending → amber, in progress → blue, completed → emerald.
 * Labels come from the `statuses` translation namespace.
 */
export function OverallStatusBadge({ status }: { status: OverallStatus }) {
  if (status === "COMPLETED") {
    return (
      <Badge variant="success">
        <CheckCircle2 aria-hidden="true" />
        {enumLabel("overall", status)}
      </Badge>
    )
  }
  if (status === "IN_PROGRESS") {
    return (
      <Badge variant="info">
        <Loader2 aria-hidden="true" />
        {enumLabel("overall", status)}
      </Badge>
    )
  }
  return (
    <Badge variant="warning">
      <CircleDashed aria-hidden="true" />
      {enumLabel("overall", status)}
    </Badge>
  )
}

export function ProductionStatusBadge({ status }: { status: ProductionStatus }) {
  if (status === "COMPLETED") {
    return (
      <Badge variant="success">
        <CheckCircle2 aria-hidden="true" />
        {enumLabel("production", status)}
      </Badge>
    )
  }
  return (
    <Badge variant="warning">
      <CircleDashed aria-hidden="true" />
      {enumLabel("production", status)}
    </Badge>
  )
}

/** Generic enum badge for things like invitation status or department codes. */
export function EnumBadge({ value }: { value: string }) {
  const variant =
    value === "COMPLETED" || value === "ACCEPTED"
      ? "success"
      : value === "IN_PROGRESS" ||
          value === "PENDING" ||
          value === "CANCELLED"
        ? value === "CANCELLED"
          ? "destructive"
          : "warning"
        : value === "EXPIRED"
          ? "neutral"
          : "outline"
  const group =
    value === "ACCEPTED" || value === "CANCELLED" || value === "EXPIRED"
      ? "invitation"
      : "overall"
  return <Badge variant={variant}>{enumLabel(group, value)}</Badge>
}
