import type {
  DepartmentCode,
  NoteDepartment,
  OverallStatus,
  ProductionStatus,
  UserRef,
} from "@/lib/api/types"

/** `apps.orders.serializers.OrderImageSerializer`. */
export interface OrderImage {
  id: string
  /** Zero-based display order within the order. */
  position: number
  /** Client filename captured at upload time (display/download context only). */
  original_filename: string
  /** Permission-checked API path, not a public media URL. */
  original_image: string | null
  generated_image: string | null
  created_at: string
}

/** `apps.orders.serializers.OrderSerializer`. */
export interface Order {
  id: string
  order_number: string
  /**
   * Primary image URLs, kept for historical single-image consumers. Use
   * `images` for the authoritative list.
   */
  original_image: string | null
  generated_image: string | null
  /** One row for a separate order, several for a combined order. */
  images: OrderImage[]
  image_count: number
  cutting_man: UserRef | null
  operator: UserRef | null
  cutting_status: ProductionStatus
  operator_status: ProductionStatus
  overall_status: OverallStatus
  created_by: UserRef | null
  created_at: string
  updated_at: string
  task: string | null
}

/**
 * Multi-order selection. `ids` is an explicit set; `matching` means every order
 * matching the active filters minus `excluded_ids` (see `selection.ts`).
 */
export type SelectionMode = "ids" | "matching"

export interface SelectionResolveInput {
  mode: SelectionMode
  ids?: string[]
  excluded_ids?: string[]
  include_ids?: boolean
}

/** `apps.orders.serializers.OrderSelectionSerializer`. */
export interface SelectionResolution {
  mode: SelectionMode
  /** Authoritative, server-computed count. Never trust a client-side total. */
  count: number
  /** Bounded preview, only populated when `include_ids` was requested. */
  ids: string[]
  /** Requested ids that are nonexistent or outside the caller's scope. */
  rejected_ids: string[]
  truncated: boolean
}

export interface BulkStatusInput {
  selection: SelectionResolveInput
  department: DepartmentCode
  status: ProductionStatus
  note?: string
}

export interface BulkAssignInput {
  selection: SelectionResolveInput
  department: DepartmentCode
  employee_id: string
}

/** One order a bulk status update could not change, with the reason. */
export interface BulkStatusFailure {
  order_id: string
  detail: string
}

/** `apps.orders.serializers.OrderBulkStatusResultSerializer`. */
export interface BulkStatusResult {
  total: number
  updated: number
  /** Orders already at the requested status (accepted no-ops). */
  unchanged: number
  /** Orders the caller could not act on; never silently ignored. */
  skipped: number
  /** Bounded preview of `skipped` orders. */
  failures: BulkStatusFailure[]
}

/** `apps.orders.serializers.OrderBulkAssignResultSerializer`. */
export interface BulkAssignResult {
  total: number
  /** Orders whose assignee changed. */
  updated: number
  /** Orders already assigned to the requested employee (accepted no-ops). */
  unchanged: number
  /** Orders the caller could not change; never silently ignored. */
  skipped: number
  /** Bounded preview of `skipped` orders. */
  failures: BulkStatusFailure[]
}

export interface OrderListParams {
  page?: number
  page_size?: number
  search?: string
  ordering?: string
  overall_status?: OverallStatus
  cutting_status?: ProductionStatus
  operator_status?: ProductionStatus
}

export interface BatchOrderCreateInput {
  /** `order_numbers[i]` belongs to `images[i]`; same length, same order. */
  order_numbers: string[]
  images: File[]
  cutting_man: string
  operator: string
}

/** One item the backend could not create; the rest of the batch still commits. */
export interface BatchOrderFailure {
  /** Position in the submitted `order_numbers`/`images` arrays. */
  index: number
  order_number: string
  detail: string
}

export interface BatchOrderCreateResult {
  /** The single Task grouping this submission, or null when nothing succeeded. */
  task: TaskSummary | null
  orders: Order[]
  failures: BatchOrderFailure[]
}

export interface TaskListParams {
  page?: number
  page_size?: number
  search?: string
  ordering?: string
  creation_mode?: "separate" | "combined" | "single"
}

export interface TaskSummary {
  id: string
  task_number: string
  creation_mode: "separate" | "combined" | "single"
  order_count: number
  total_images: number
  aggregate_status: OverallStatus
  created_by: UserRef
  created_at: string
}

export interface TaskDetails extends TaskSummary {
  orders: OrderListItem[]
}

export interface OrderListItem {
  id: string
  order_number: string
  /** First image URLs, kept for historical orders without OrderImage rows. */
  original_image: string | null
  generated_image: string | null
  cutting_man: UserRef | null
  operator: UserRef | null
  cutting_status: ProductionStatus
  operator_status: ProductionStatus
  overall_status: OverallStatus
  created_at: string
  images: OrderImage[]
 }

 /** `apps.orders.serializers.AssignmentHistorySerializer`. */
export interface AssignmentHistoryEntry {
  id: number
  department: DepartmentCode
  previous_employee: UserRef | null
  new_employee: UserRef
  assigned_by: UserRef | null
  assigned_at: string
}

/** `apps.production.serializers.ProductionStatusHistorySerializer`. */
export interface StatusHistoryEntry {
  id: number
  employee: UserRef
  department: DepartmentCode
  previous_status: ProductionStatus
  new_status: ProductionStatus
  note: string
  created_at: string
}

/** `apps.production.serializers.OrderNoteSerializer`. */
export interface OrderNote {
  id: string
  author: UserRef
  department: NoteDepartment
  body: string
  created_at: string
}

export interface OrderCreateInput {
  order_number: string
  original_image: File
  cutting_man: string
  operator: string
}

/** POST /orders/combined/ — several images, ONE order. */
export interface CombinedOrderCreateInput {
  order_number: string
  images: File[]
  cutting_man: string
  operator: string
}

/** POST /orders/preview-image/ — renders a card without creating anything. */
export interface ImagePreviewInput {
  order_number: string
  original_image: File
  cutting_man: string
  operator: string
}

export interface OrderUpdateInput {
  order_number?: string
  original_image?: File
}

export interface AssignInput {
  department: DepartmentCode
  employee_id: string
}

export interface StatusUpdateInput {
  status: ProductionStatus
  /**
   * Only used when the actor holds `production.update_status` at scope ALL
   * (administrators). For employees the backend derives it from the assignment.
   */
  department?: DepartmentCode
  note?: string
}

export interface NoteCreateInput {
  department: NoteDepartment
  body: string
}
