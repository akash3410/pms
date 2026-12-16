import type {
  DepartmentCode,
  PeriodType,
  UserRef,
} from "@/lib/api/types"

export type TargetStatus = "ACTIVE" | "PAUSED" | "INACTIVE"
export type HolidayType = "GOVERNMENT" | "FACTORY"

/**
 * `apps.targets.serializers.EmployeeTargetSerializer`.
 *
 * A period record. `target_count` is the effective (adjusted) target;
 * `base_target`/`adjusted_target` are populated for generated weekly periods.
 * `achieved_count` is computed by the backend from non-reversed credits.
 */
export interface EmployeeTarget {
  id: string
  employee: UserRef
  configuration: string | null
  is_managed: boolean
  department: DepartmentCode
  period_type: PeriodType
  start_date: string
  end_date: string
  target_count: number
  base_target: number | null
  adjusted_target: number | null
  working_days: number | null
  excluded_dates: string[]
  created_by: UserRef | null
  created_at: string
  achieved_count: number
  overachievement: number
}

export interface TargetListParams {
  page?: number
  page_size?: number
  ordering?: string
  employee?: string
  department?: DepartmentCode
  period_type?: PeriodType
  configuration?: string
}

/** Current period summary returned with a configuration (backend-computed). */
export interface TargetPeriodSummary {
  id: string
  period_type: PeriodType
  start_date: string
  end_date: string
  base_target: number | null
  adjusted_target: number | null
  target_count: number
  working_days: number | null
  excluded_dates: string[]
  achieved: number
  remaining: number
  achievement_percent: number
}

export interface TargetConfiguration {
  id: string
  employee: UserRef
  department: DepartmentCode
  status: TargetStatus
  daily_target: number
  weekly_target: number
  daily_periods_from: string
  weekly_periods_from: string
  daily_started: boolean
  weekly_started: boolean
  active_daily_target: number | null
  active_weekly_target: number | null
  pending_daily_target: number | null
  pending_weekly_target: number | null
  next_daily_effective: string | null
  next_weekly_effective: string | null
  current_daily: TargetPeriodSummary | null
  current_weekly: TargetPeriodSummary | null
  paused_at: string | null
  deactivated_at: string | null
  notes: string
  created_by: UserRef | null
  updated_by: UserRef | null
  created_at: string
  updated_at: string
}

export interface TargetConfigurationInput {
  employee: string
  department: DepartmentCode
  daily_target: number
  weekly_target: number
  notes?: string
}

export interface TargetConfigurationUpdateInput {
  daily_target?: number
  weekly_target?: number
  notes?: string
}

export interface TargetConfigurationListParams {
  page?: number
  page_size?: number
  ordering?: string
  employee?: string
  department?: DepartmentCode
  status?: TargetStatus
}

export interface TargetSchedulePreview {
  business_date: string
  business_weekday: string
  new_configuration: {
    daily_effective_from: string
    weekly_effective_from: string
  }
  update_configuration: {
    daily_effective_from: string
    weekly_effective_from: string
  }
}

export interface Holiday {
  id: string
  date: string
  name: string
  holiday_type: HolidayType
  description: string
  is_cancelled: boolean
  cancelled_at: string | null
  cancelled_by: UserRef | null
  created_by: UserRef | null
  updated_by: UserRef | null
  created_at: string
  updated_at: string
}

export interface HolidayInput {
  date: string
  name: string
  holiday_type: HolidayType
  description?: string
}

export interface HolidayListParams {
  page?: number
  page_size?: number
  year?: number
  start_date?: string
  end_date?: string
  holiday_type?: HolidayType
  is_cancelled?: boolean
}

export interface TargetSettings {
  weekly_off_day: number
  weekly_off_day_name: string
}

/** `apps.targets.serializers.CompletionCreditSerializer`. */
export interface CompletionCredit {
  id: string
  employee: UserRef
  order: string
  target: string
  period_type: PeriodType
  period_start: string
  period_end: string
  period_target: number
  department: DepartmentCode
  credit_date: string
  is_reversed: boolean
  reversed_at: string | null
  reversed_by: UserRef | null
  reversal_reason: string
  created_at: string
}
