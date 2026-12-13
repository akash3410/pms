import { get, patch, post, pruneParams } from "@/lib/api/client"
import type { Paginated } from "@/lib/api/types"

import type {
  CompletionCredit,
  EmployeeTarget,
  Holiday,
  HolidayInput,
  HolidayListParams,
  TargetConfiguration,
  TargetConfigurationInput,
  TargetConfigurationListParams,
  TargetConfigurationUpdateInput,
  TargetInput,
  TargetListParams,
  TargetSettings,
} from "./types"

/**
 * Targets support list/retrieve/create/partial_update only — the backend does
 * not expose DELETE, so the UI offers no delete action.
 */
export const targetsApi = {
  list: (params: TargetListParams = {}) =>
    get<Paginated<EmployeeTarget>>("/targets/", pruneParams({ ...params })),

  get: (id: string) => get<EmployeeTarget>(`/targets/${id}/`),

  create: (input: TargetInput) => post<EmployeeTarget>("/targets/", input),

  update: (id: string, input: Partial<TargetInput>) =>
    patch<EmployeeTarget>(`/targets/${id}/`, input),
}

/**
 * Recurring target configurations. The backend decides the effective dates
 * (next day / next Monday); clients never calculate them.
 */
export const targetConfigurationsApi = {
  list: (params: TargetConfigurationListParams = {}) =>
    get<Paginated<TargetConfiguration>>(
      "/target-configurations/",
      pruneParams({ ...params }),
    ),

  get: (id: string) => get<TargetConfiguration>(`/target-configurations/${id}/`),

  create: (input: TargetConfigurationInput) =>
    post<TargetConfiguration>("/target-configurations/", input),

  update: (id: string, input: TargetConfigurationUpdateInput) =>
    patch<TargetConfiguration>(`/target-configurations/${id}/`, input),

  pause: (id: string) =>
    post<TargetConfiguration>(`/target-configurations/${id}/pause/`, {}),

  resume: (id: string) =>
    post<TargetConfiguration>(`/target-configurations/${id}/resume/`, {}),

  deactivate: (id: string, reason = "") =>
    post<TargetConfiguration>(`/target-configurations/${id}/deactivate/`, {
      reason,
    }),
}

export const holidaysApi = {
  list: (params: HolidayListParams = {}) =>
    get<Paginated<Holiday>>("/holidays/", pruneParams({ ...params })),

  get: (id: string) => get<Holiday>(`/holidays/${id}/`),

  create: (input: HolidayInput) => post<Holiday>("/holidays/", input),

  update: (id: string, input: Partial<HolidayInput>) =>
    patch<Holiday>(`/holidays/${id}/`, input),

  cancel: (id: string) => post<Holiday>(`/holidays/${id}/cancel/`, {}),
}

export const targetSettingsApi = {
  get: () => get<TargetSettings>("/targets/settings/"),

  updateWeeklyOffDay: (weekday: number) =>
    patch<TargetSettings>("/targets/settings/", { weekly_off_day: weekday }),
}

export const targetCreditsApi = {
  list: (params: { employee?: string; is_reversed?: boolean; page?: number } = {}) =>
    get<Paginated<CompletionCredit>>("/target-credits/", pruneParams({ ...params })),

  reverse: (id: string, reason: string) =>
    post<CompletionCredit>(`/target-credits/${id}/reverse/`, { reason }),
}
