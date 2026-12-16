import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { employeesApi } from "@/features/employees/api"
import type { Employee } from "@/features/employees/types"

import {
  holidaysApi,
  targetConfigurationsApi,
  targetCreditsApi,
  targetsApi,
  targetSettingsApi,
} from "./api"
import type {
  HolidayInput,
  HolidayListParams,
  TargetConfigurationInput,
  TargetConfigurationListParams,
  TargetConfigurationUpdateInput,
  TargetListParams,
} from "./types"

export const targetKeys = {
  all: ["targets"] as const,
  list: (params: TargetListParams) => ["targets", "list", params] as const,
  detail: (id: string) => ["targets", "detail", id] as const,
  assignable: ["targets", "assignable-employees"] as const,
  configurations: ["targets", "configurations"] as const,
  configurationList: (params: TargetConfigurationListParams) =>
    ["targets", "configurations", "list", params] as const,
  configuration: (id: string) =>
    ["targets", "configurations", "detail", id] as const,
  schedulePreview: ["targets", "configurations", "schedule-preview"] as const,
  holidays: ["targets", "holidays"] as const,
  holidayList: (params: HolidayListParams) =>
    ["targets", "holidays", "list", params] as const,
  settings: ["targets", "settings"] as const,
  credits: (params: Record<string, unknown>) =>
    ["targets", "credits", params] as const,
}

export function useTargets(params: TargetListParams) {
  return useQuery({
    queryKey: targetKeys.list(params),
    queryFn: () => targetsApi.list(params),
    placeholderData: (previous) => previous,
  })
}

export function useTarget(id: string | undefined) {
  return useQuery({
    queryKey: targetKeys.detail(id ?? ""),
    queryFn: () => targetsApi.get(id as string),
    enabled: Boolean(id),
  })
}

/** Employees who can hold a production target (active, in a department). */
export function useTargetEmployees() {
  return useQuery({
    queryKey: targetKeys.assignable,
    queryFn: () => employeesApi.list({ page_size: 200, ordering: "employee_code" }),
    select: (data): Employee[] =>
      data.results.filter(
        (employee) => employee.is_active && employee.departments.length > 0,
      ),
    staleTime: 60_000,
  })
}

function invalidate(queryClient: ReturnType<typeof useQueryClient>, id?: string) {
  void queryClient.invalidateQueries({ queryKey: targetKeys.all })
  if (id) void queryClient.invalidateQueries({ queryKey: targetKeys.detail(id) })
  void queryClient.invalidateQueries({ queryKey: ["reports"] })
}

/* -------------------------------------------------------------------------- */
/* Recurring configurations                                                    */
/* -------------------------------------------------------------------------- */

export function useTargetConfigurations(params: TargetConfigurationListParams) {
  return useQuery({
    queryKey: targetKeys.configurationList(params),
    queryFn: () => targetConfigurationsApi.list(params),
    placeholderData: (previous) => previous,
  })
}

export function useTargetConfiguration(id: string | undefined) {
  return useQuery({
    queryKey: targetKeys.configuration(id ?? ""),
    queryFn: () => targetConfigurationsApi.get(id as string),
    enabled: Boolean(id),
  })
}

export function useTargetSchedulePreview(enabled = true) {
  return useQuery({
    queryKey: targetKeys.schedulePreview,
    queryFn: () => targetConfigurationsApi.schedulePreview(),
    enabled,
    staleTime: 60_000,
  })
}

export function useCreateTargetConfiguration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: TargetConfigurationInput) =>
      targetConfigurationsApi.create(input),
    onSuccess: () => invalidate(queryClient),
  })
}

export function useUpdateTargetConfiguration(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: TargetConfigurationUpdateInput) =>
      targetConfigurationsApi.update(id, input),
    onSuccess: () => invalidate(queryClient, id),
  })
}

function configurationAction(
  queryClient: ReturnType<typeof useQueryClient>,
  action: (id: string) => Promise<unknown>,
) {
  return (id: string) =>
    action(id).then((result) => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.configurations })
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
      return result
    })
}

export function usePauseTargetConfiguration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: configurationAction(queryClient, targetConfigurationsApi.pause),
  })
}

export function useResumeTargetConfiguration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: configurationAction(queryClient, targetConfigurationsApi.resume),
  })
}

export function useDeactivateTargetConfiguration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: configurationAction(
      queryClient,
      targetConfigurationsApi.deactivate,
    ),
  })
}

/* -------------------------------------------------------------------------- */
/* Holidays and settings                                                       */
/* -------------------------------------------------------------------------- */

export function useHolidays(params: HolidayListParams = {}) {
  return useQuery({
    queryKey: targetKeys.holidayList(params),
    queryFn: () => holidaysApi.list(params),
    placeholderData: (previous) => previous,
  })
}

export function useCreateHoliday() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: HolidayInput) => holidaysApi.create(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.holidays })
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
    },
  })
}

export function useUpdateHoliday(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Partial<HolidayInput>) => holidaysApi.update(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.holidays })
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
    },
  })
}

export function useCancelHoliday() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => holidaysApi.cancel(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.holidays })
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
    },
  })
}

export function useTargetSettings() {
  return useQuery({
    queryKey: targetKeys.settings,
    queryFn: () => targetSettingsApi.get(),
    staleTime: 60_000,
  })
}

export function useUpdateWeeklyOffDay() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (weekday: number) => targetSettingsApi.updateWeeklyOffDay(weekday),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.settings })
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
    },
  })
}

export function useCompletionCredits(
  params: { employee?: string; target?: string; is_reversed?: boolean } = {},
) {
  return useQuery({
    queryKey: targetKeys.credits(params),
    queryFn: () => targetCreditsApi.list({ ...params, page: 1 }),
    staleTime: 30_000,
  })
}

/**
 * Reverse a completion credit. The backend marks the row reversed with a
 * reason and an audit event; nothing is ever deleted.
 */
export function useReverseCredit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      targetCreditsApi.reverse(id, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: targetKeys.all })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
    },
  })
}
