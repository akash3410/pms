import { describe, expect, it } from "vitest"

import {
  currentTargetLines,
  hasUpcomingSchedule,
  initialStartLines,
  pendingChangeLines,
} from "./schedule"
import type { TargetConfiguration } from "./types"

function configuration(
  overrides: Partial<TargetConfiguration> = {},
): TargetConfiguration {
  return {
    id: "c-1",
    employee: {
      id: "e-1",
      full_name: "Cutter One",
      employee_code: "CUT-001",
      role: null,
      roles: [],
    },
    department: "CUTTING",
    status: "ACTIVE",
    daily_target: 10,
    weekly_target: 50,
    daily_periods_from: "2026-12-16",
    weekly_periods_from: "2026-12-21",
    daily_started: false,
    weekly_started: false,
    active_daily_target: null,
    active_weekly_target: null,
    pending_daily_target: null,
    pending_weekly_target: null,
    next_daily_effective: null,
    next_weekly_effective: null,
    current_daily: null,
    current_weekly: null,
    paused_at: null,
    deactivated_at: null,
    notes: "",
    created_by: null,
    updated_by: null,
    created_at: "2026-12-15T08:00:00Z",
    updated_at: "2026-12-15T08:00:00Z",
    ...overrides,
  }
}

describe("target configuration schedule presentation", () => {
  it("shows the initial start dates of a brand-new configuration", () => {
    const lines = initialStartLines(configuration())
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain("Daily 10")
    expect(lines[0]).toContain("16")
    expect(lines[1]).toContain("Weekly 50")
    expect(lines[1]).toContain("21")
    // An initial start is never a pending change.
    expect(pendingChangeLines(configuration())).toEqual([])
    expect(currentTargetLines(configuration())).toEqual([])
    expect(hasUpcomingSchedule(configuration())).toBe(true)
  })

  it("separates the running target from a scheduled change", () => {
    const running = configuration({
      daily_started: true,
      weekly_started: true,
      daily_periods_from: "2026-12-14",
      weekly_periods_from: "2026-12-14",
      active_daily_target: 10,
      active_weekly_target: 50,
      pending_daily_target: 15,
      pending_weekly_target: 60,
      next_daily_effective: "2026-12-17",
      next_weekly_effective: "2026-12-21",
    })
    expect(initialStartLines(running)).toEqual([])
    expect(currentTargetLines(running)).toEqual(["Daily 10", "Weekly 50"])
    const pending = pendingChangeLines(running)
    expect(pending[0]).toContain("Daily 15")
    expect(pending[0]).toContain("17")
    expect(pending[1]).toContain("Weekly 60")
    expect(hasUpcomingSchedule(running)).toBe(true)
  })

  it("reports nothing scheduled for a fully running configuration", () => {
    const running = configuration({
      daily_started: true,
      weekly_started: true,
      active_daily_target: 10,
      active_weekly_target: 50,
    })
    expect(pendingChangeLines(running)).toEqual([])
    expect(hasUpcomingSchedule(running)).toBe(false)
  })
})
