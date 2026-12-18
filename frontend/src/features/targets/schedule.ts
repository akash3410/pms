import i18n from "@/i18n"
import { formatDate, formatNumber } from "@/lib/format"

import type { TargetConfiguration } from "./types"

/**
 * Presentation helpers for effective dates.
 *
 * Every date and value here comes from the backend. Nothing is calculated in
 * the browser: the client only decides how to phrase what the API returned,
 * and it never presents an initial start date as a pending update.
 */

/** Lines describing when a configuration still has to start. */
export function initialStartLines(configuration: TargetConfiguration): string[] {
  const lines: string[] = []
  if (!configuration.daily_started) {
    lines.push(
      i18n.t("targets:schedule.dailyStarts", {
        value: formatNumber(configuration.daily_target),
        date: formatDate(configuration.daily_periods_from),
      }),
    )
  }
  if (!configuration.weekly_started) {
    lines.push(
      i18n.t("targets:schedule.weeklyStarts", {
        value: formatNumber(configuration.weekly_target),
        date: formatDate(configuration.weekly_periods_from),
      }),
    )
  }
  return lines
}

/** Lines describing the values a running configuration uses today. */
export function currentTargetLines(configuration: TargetConfiguration): string[] {
  const lines: string[] = []
  if (configuration.daily_started) {
    const value = configuration.active_daily_target ?? configuration.daily_target
    lines.push(i18n.t("targets:schedule.daily", { value: formatNumber(value) }))
  }
  if (configuration.weekly_started) {
    const value =
      configuration.active_weekly_target ?? configuration.weekly_target
    lines.push(i18n.t("targets:schedule.weekly", { value: formatNumber(value) }))
  }
  return lines
}

/**
 * Lines describing scheduled *changes* (never the first start of a
 * configuration, which is reported by `initialStartLines`).
 */
export function pendingChangeLines(configuration: TargetConfiguration): string[] {
  const lines: string[] = []
  if (configuration.next_daily_effective) {
    const value =
      configuration.pending_daily_target ?? configuration.daily_target
    lines.push(
      i18n.t("targets:schedule.dailyFrom", {
        value: formatNumber(value),
        date: formatDate(configuration.next_daily_effective),
      }),
    )
  }
  if (configuration.next_weekly_effective) {
    const value =
      configuration.pending_weekly_target ?? configuration.weekly_target
    lines.push(
      i18n.t("targets:schedule.weeklyFrom", {
        value: formatNumber(value),
        date: formatDate(configuration.next_weekly_effective),
      }),
    )
  }
  return lines
}

/** True when the configuration has a start or a change still to come. */
export function hasUpcomingSchedule(configuration: TargetConfiguration): boolean {
  return (
    !configuration.daily_started ||
    !configuration.weekly_started ||
    configuration.next_daily_effective !== null ||
    configuration.next_weekly_effective !== null
  )
}
