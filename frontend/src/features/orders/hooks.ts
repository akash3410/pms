import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { employeesApi } from "@/features/employees/api"
import type { Employee } from "@/features/employees/types"
import type { DepartmentCode } from "@/lib/api/types"

import { ordersApi } from "./api"
import type {
  AssignInput,
  BatchOrderCreateInput,
  BulkAssignInput,
  BulkStatusInput,
  CombinedOrderCreateInput,
  ImagePreviewInput,
  NoteCreateInput,
  Order,
  OrderCreateInput,
  OrderListParams,
  SelectionResolveInput,
  StatusUpdateInput,
} from "./types"

export const orderKeys = {
  all: ["orders"] as const,
  list: (params: OrderListParams) => ["orders", "list", params] as const,
  detail: (id: string) => ["orders", "detail", id] as const,
  assignments: (id: string, page: number) =>
    ["orders", "detail", id, "assignments", page] as const,
  history: (id: string, page: number) =>
    ["orders", "detail", id, "history", page] as const,
  notes: (id: string, page: number) =>
    ["orders", "detail", id, "notes", page] as const,
  selection: (params: OrderListParams, input: SelectionResolveInput) =>
    ["orders", "selection", params, input] as const,
}

export function useOrders(params: OrderListParams) {
  return useQuery({
    queryKey: orderKeys.list(params),
    queryFn: () => ordersApi.list(params),
    // Keep the previous page visible while the next one loads (no flashing).
    placeholderData: (previous) => previous,
  })
}

export function useOrder(id: string | undefined) {
  return useQuery({
    queryKey: orderKeys.detail(id ?? ""),
    queryFn: () => ordersApi.get(id as string),
    enabled: Boolean(id),
  })
}

export interface TaskListParams {
  page?: number
  page_size?: number
  search?: string
  ordering?: string
  creation_mode?: "separate" | "combined" | "single"
}

export function useListTasks(params: TaskListParams = {}) {
  return useQuery({
    queryKey: ["tasks", "list", params],
    queryFn: () => ordersApi.listTasks(params),
  })
}

export function useTask(id: string | undefined) {
  return useQuery({
    queryKey: ["tasks", "detail", id],
    queryFn: () => ordersApi.getTask(id as string),
    enabled: Boolean(id),
  })
}

/**
 * Authoritative count for a selection.
 *
 * Only "all matching orders" needs this: the count of a filtered set is decided
 * server-side, and it changes when the user excludes individual orders. The
 * endpoint is the same one a future bulk action would resolve, so the UI and the
 * action can never disagree about what is selected.
 */
export function useResolvedSelection(
  params: OrderListParams,
  input: SelectionResolveInput,
  enabled = true,
) {
  return useQuery({
    queryKey: orderKeys.selection(params, input),
    queryFn: () => ordersApi.selection(params, input),
    enabled,
  })
}

export function useOrderAssignments(id: string, page: number, enabled = true) {
  return useQuery({
    queryKey: orderKeys.assignments(id, page),
    queryFn: () => ordersApi.assignments(id, { page, page_size: 10 }),
    enabled,
    placeholderData: (previous) => previous,
  })
}

export function useOrderHistory(id: string, page: number, enabled = true) {
  return useQuery({
    queryKey: orderKeys.history(id, page),
    queryFn: () => ordersApi.history(id, { page, page_size: 10 }),
    enabled,
    placeholderData: (previous) => previous,
  })
}

export function useOrderNotes(id: string, page: number, enabled = true) {
  return useQuery({
    queryKey: orderKeys.notes(id, page),
    queryFn: () => ordersApi.notes(id, { page, page_size: 10 }),
    enabled,
    placeholderData: (previous) => previous,
  })
}

/** Invalidate every derived view of one order (and the dashboard/report caches). */
function invalidateOrder(
  queryClient: ReturnType<typeof useQueryClient>,
  id?: string,
) {
  void queryClient.invalidateQueries({ queryKey: ["orders"] })
  if (id) void queryClient.invalidateQueries({ queryKey: orderKeys.detail(id) })
  void queryClient.invalidateQueries({ queryKey: ["reports"] })
  void queryClient.invalidateQueries({ queryKey: ["targets"] })
}

export function useCreateOrder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: OrderCreateInput) => ordersApi.create(input),
    onSuccess: () => invalidateOrder(queryClient),
  })
}

/** Separate Orders mode: one request, one Task, one order per image. */
export function useCreateBatchOrders() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: BatchOrderCreateInput) => ordersApi.createBatch(input),
    onSuccess: () => {
      invalidateOrder(queryClient)
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}

/** Combined mode: several images as one order, grouped by its own Task. */
export function useCreateCombinedOrder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CombinedOrderCreateInput) => ordersApi.createCombined(input),
    onSuccess: () => invalidateOrder(queryClient),
  })
}

/** Append images to an existing order (never creates another order). */
export function useAddOrderImages(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (images: File[]) => ordersApi.addImages(id, images),
    onSuccess: () => invalidateOrder(queryClient, id),
  })
}

export function useReplaceOrderImage(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ imageId, file }: { imageId: string; file: File }) =>
      ordersApi.replaceImage(id, imageId, file),
    onSuccess: () => invalidateOrder(queryClient, id),
  })
}

export function useDeleteOrderImage(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (imageId: string) => ordersApi.deleteImage(id, imageId),
    onSuccess: () => invalidateOrder(queryClient, id),
  })
}

/** Delays a rapidly changing value (used to debounce preview requests). */
export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/**
 * Server-rendered generated-card preview for one image.
 *
 * Requests are debounced and aborted when the inputs change again, and are only
 * made once every required input is present. The query is garbage-collected
 * immediately so its object URL cannot outlive the component that revokes it.
 */
export function useGeneratedPreview(input: ImagePreviewInput | null) {
  const debounced = useDebouncedValue(input)
  const file = debounced?.original_image

  return useQuery({
    queryKey: [
      "orders",
      "preview",
      debounced?.order_number ?? null,
      debounced?.cutting_man ?? null,
      debounced?.operator ?? null,
      file ? `${file.name}:${file.size}:${file.lastModified}` : null,
    ],
    queryFn: async ({ signal }) => {
      const blob = await ordersApi.previewImage(debounced as ImagePreviewInput, signal)
      return URL.createObjectURL(blob)
    },
    enabled: Boolean(debounced),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  })
}

export function useUpdateOrder(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { order_number?: string; original_image?: File }) =>
      ordersApi.update(id, input),
    onSuccess: () => invalidateOrder(queryClient, id),
  })
}

export function useAssignOrder(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: AssignInput) => ordersApi.assign(id, input),
    onSuccess: () => {
      invalidateOrder(queryClient, id)
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
    },
  })
}

export function useUpdateOrderStatus(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: StatusUpdateInput) => ordersApi.updateStatus(id, input),
    onSuccess: (order: Order) => {
      queryClient.setQueryData(orderKeys.detail(id), order)
      void queryClient.invalidateQueries({ queryKey: ["orders"] })
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
      void queryClient.invalidateQueries({ queryKey: ["targets"] })
    },
  })
}

/**
 * Bulk status update across a resolved selection.
 *
 * Every order and the dashboard/report aggregates are invalidated on success,
 * because the backend updates whichever orders the selection resolves to — not
 * necessarily the ones on the current page.
 */
export function useBulkUpdateStatus(params: OrderListParams) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: BulkStatusInput) => ordersApi.bulkStatus(params, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["orders"] })
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
      void queryClient.invalidateQueries({ queryKey: ["targets"] })
    },
  })
}

/**
 * Bulk assignment across a resolved selection.
 *
 * Assigning changes the current assignee pointer and appends assignment history
 * on each affected order, so every order, task and report cache is invalidated.
 */
export function useBulkAssign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: BulkAssignInput) => ordersApi.bulkAssign(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["orders"] })
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
      void queryClient.invalidateQueries({ queryKey: ["reports"] })
      void queryClient.invalidateQueries({ queryKey: ["targets"] })
    },
  })
}

export function useCreateOrderNote(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: NoteCreateInput) => ordersApi.createNote(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["orders", "detail", id] })
    },
  })
}

/**
 * Employees eligible for a department assignment.
 *
 * Assignment validation lives in the backend (`resolve_assignee`): the employee
 * must be active and hold an active membership in the department. The UI mirrors
 * that filter so invalid choices are not offered, but the backend remains the
 * authority.
 */
export function useAssigneeOptions(department: DepartmentCode, enabled = true) {
  return useQuery({
    queryKey: ["employees", "assignable", department],
    queryFn: () => employeesApi.list({ page_size: 200, ordering: "employee_code" }),
    enabled,
    select: (data): Employee[] =>
      data.results.filter(
        (employee) =>
          employee.is_active && employee.departments.includes(department),
      ),
  })
}
