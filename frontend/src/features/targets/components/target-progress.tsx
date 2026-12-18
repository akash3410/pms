import { useTranslation } from "react-i18next"

import { Progress } from "@/components/ui/misc"
import { formatNumber, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * Presentation-only rendering of a backend-computed achievement.
 *
 * `achieved` is the number of completion credits the server attributed to the
 * target; the percentage mirrors the backend's own formula (capped at 100) so the
 * two never disagree in meaning.
 */
export function TargetProgress({
  achieved,
  target,
  className,
}: {
  achieved: number
  target: number
  className?: string
}) {
  const { t } = useTranslation()
  const percent =
    target > 0 ? Math.round((Math.min(achieved, target) / target) * 100) : 0
  const reached = target > 0 && achieved >= target

  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium tabular">
          {formatNumber(achieved)} / {formatNumber(target)}
        </span>
        <span
          className={cn(
            "tabular",
            reached ? "font-medium text-status-completed-foreground" : "text-muted-foreground",
          )}
        >
          {formatPercent(percent)}
        </span>
      </div>
      <Progress
        value={percent}
        aria-label={t("targets:progress.a11y", {
          achieved: formatNumber(achieved),
          target: formatNumber(target),
        })}
        className={
          reached ? "[&>[data-slot=progress-indicator]]:bg-status-completed" : undefined
        }
      />
    </div>
  )
}
