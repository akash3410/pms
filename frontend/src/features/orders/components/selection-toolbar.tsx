import { CheckSquare, X } from "lucide-react"
import * as React from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/misc"
import type { PageSelection, SelectionMode } from "@/features/orders/selection"
import { formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Selection checkbox used by rows, cards and the page header.
 *
 * Radix renders `indeterminate` as its own state, so the shared Checkbox shows a
 * dash. The click is stopped from bubbling: on a card the checkbox overlays a
 * link, and ticking it must never navigate.
 */
export function SelectionCheckbox({
  checked,
  indeterminate = false,
  onCheckedChange,
  label,
  className,
}: {
  checked: boolean
  indeterminate?: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  className?: string
}) {
  return (
    <Checkbox
      checked={indeterminate ? "indeterminate" : checked}
      onCheckedChange={(value) => onCheckedChange(value === true)}
      aria-label={label}
      className={cn(
        "size-5 border-2 border-primary/50 bg-background shadow-sm",
        className,
      )}
      onClick={(event) => event.stopPropagation()}
    />
  )
}

/**
 * Selection summary and actions.
 *
 * Only selection infrastructure lives here — no bulk operation is offered until
 * one is actually implemented. A future action (bulk assign, print, export…)
 * mounts beside "Clear selection" and resolves the same selection server-side.
 */
export function SelectionToolbar({
  count,
  mode,
  pageSelection,
  pageCount,
  matchingTotal,
  excludedCount,
  onSelectAllMatching,
  onClear,
  actions,
}: {
  count: number
  mode: SelectionMode
  pageSelection: PageSelection
  pageCount: number
  matchingTotal: number
  excludedCount: number
  onSelectAllMatching: () => void
  onClear: () => void
  /** Contextual bulk actions; only real, implemented actions belong here. */
  actions?: React.ReactNode
}) {
  const { t } = useTranslation()
  const canWiden =
    mode === "ids" && pageSelection === "all" && matchingTotal > pageCount

  return (
    <div
      role="region"
      aria-label={t("orders:selection.region")}
      className="flex flex-col gap-3 border-b border-border bg-primary/5 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center"
    >
      <div className="flex min-w-0 items-center gap-2">
        <CheckSquare className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <p className="text-sm font-medium tabular" aria-live="polite">
          {t("common:actions.selectedCount", { count: formatNumber(count) })}
        </p>
        <span className="truncate text-xs text-muted-foreground">
          {mode === "matching"
            ? excludedCount > 0
              ? t("orders:selection.allMatchingExcluded", { count: formatNumber(excludedCount) })
              : t("orders:selection.allMatching")
            : t("orders:selection.acrossPages")}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        {actions}
        {canWiden ? (
          <Button variant="outline" size="sm" onClick={onSelectAllMatching}>
            {t("orders:selection.selectAllMatching", {
              count: matchingTotal,
              formatted: formatNumber(matchingTotal),
            })}
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X className="size-3.5" />
          {t("orders:selection.clear")}
        </Button>
      </div>
    </div>
  )
}
