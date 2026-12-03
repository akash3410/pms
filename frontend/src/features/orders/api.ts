import { del, get, patch, post, pruneParams } from "@/lib/api/client"
import type { Paginated } from "@/lib/api/types"

import type {
  AssignmentHistoryEntry,
  AssignInput,
  BatchOrderCreateInput,
  BatchOrderCreateResult,
  BulkAssignInput,
  BulkAssignResult,
  BulkStatusInput,
  BulkStatusResult,
  CombinedOrderCreateInput,
  ImagePreviewInput,
  NoteCreateInput,
  Order,
  OrderCreateInput,
  OrderImage,
  OrderListParams,
  OrderNote,
  OrderUpdateInput,
  SelectionResolution,
  SelectionResolveInput,
  StatusHistoryEntry,
  StatusUpdateInput,
  TaskSummary,
  TaskDetails,
  TaskListParams,
} from "./types"

/** Base path for one order, used by the detail queries and mutations. */
export const orderPath = (id: string) => `/orders/${id}/`
export const taskPath = (id: string) => `/tasks/${id}/`
export const ordersApi = {
  /** GET /orders/ — results are scoped by `orders.view_order` for the caller. */
  list: (params: OrderListParams = {}) =>
    get<Paginated<Order>>("/orders/", pruneParams({ ...params })),

  /** GET /orders/{id}/ — 404 when the record is outside the caller's scope. */
  get: (id: string) => get<Order>(orderPath(id)),

  /**
   * POST /orders/selection/ — resolves a selection and returns the
   * authoritative count. The optional params are the list filters; they define
   * the "all matching orders" set server-side. Nothing is ever assumed from a
   * client-provided count.
   */
  selection: (params: OrderListParams, input: SelectionResolveInput) =>
    post<SelectionResolution>("/orders/selection/", input, {
      params: pruneParams({ ...params }),
    }),

  /**
   * POST /orders/bulk-status/ — updates one department's status across a
   * resolved selection. The list filters are sent as query params so
   * "all matching orders" is resolved server-side; the response reports how
   * many orders changed, were unchanged, or were skipped.
   */
  bulkStatus: (params: OrderListParams, input: BulkStatusInput) =>
    post<BulkStatusResult>("/orders/bulk-status/", input, {
      params: pruneParams({ ...params }),
    }),

  /**
   * POST /orders/bulk-assign/ — assigns one employee to one department across a
   * resolved selection. Orders already assigned to that employee are reported as
   * unchanged; orders that cannot be changed are skipped with their reason.
   */
  bulkAssign: (input: BulkAssignInput) =>
    post<BulkAssignResult>("/orders/bulk-assign/", input),

  /**
   * POST /orders/ — multipart: the order number, the original card image and the
   * two assignees. Statuses and overall status are derived by the backend.
   */
  create: (input: OrderCreateInput) => {
    const form = new FormData()
    form.append("order_number", input.order_number)
    form.append("original_image", input.original_image)
    form.append("cutting_man", input.cutting_man)
    form.append("operator", input.operator)
    return post<Order>("/orders/", form)
  },

  /**
   * POST /orders/batch/ — several independent orders under ONE Task.
   *
   * Separate Orders mode submits every image in a single request: the backend
   * creates exactly one Task for the submission, then one independent order per
   * image. Per-item failures are reported without discarding the successes.
   */
  createBatch: (input: BatchOrderCreateInput) => {
    const form = new FormData()
    for (const number of input.order_numbers) form.append("order_numbers", number)
    for (const image of input.images) form.append("images", image)
    form.append("cutting_man", input.cutting_man)
    form.append("operator", input.operator)
    return post<BatchOrderCreateResult>("/orders/batch/", form)
  },

  /**
   * POST /orders/combined/ — several images as ONE order.
   *
   * Separate Orders mode uses `createBatch`. This endpoint is the only path
   * where one order owns more than one image.
   */
  createCombined: (input: CombinedOrderCreateInput) => {
    const form = new FormData()
    form.append("order_number", input.order_number)
    for (const image of input.images) form.append("images", image)
    form.append("cutting_man", input.cutting_man)
    form.append("operator", input.operator)
    return post<Order>("/orders/combined/", form)
  },

  /**
   * POST /orders/preview-image/ — the server-rendered card for the given input.
   *
   * Creates no records and writes no media. The same renderer backs the final
   * generated image, so the preview matches what will be stored.
   */
  previewImage: (input: ImagePreviewInput, signal?: AbortSignal) => {
    const form = new FormData()
    form.append("order_number", input.order_number)
    form.append("original_image", input.original_image)
    form.append("cutting_man", input.cutting_man)
    form.append("operator", input.operator)
    return post<Blob>("/orders/preview-image/", form, {
      responseType: "blob",
      signal,
    })
  },

  /** GET/POST /orders/{id}/images/ — list or append images. */
  images: (id: string) => get<OrderImage[]>(`${orderPath(id)}images/`),

  addImages: (id: string, images: File[]) => {
    const form = new FormData()
    for (const image of images) form.append("images", image)
    return post<OrderImage[]>(`${orderPath(id)}images/`, form)
  },

  /** PATCH /orders/{id}/images/{imageId}/ — replace one original. */
  replaceImage: (id: string, imageId: string, file: File) => {
    const form = new FormData()
    form.append("original_image", file)
    return patch<OrderImage>(`${orderPath(id)}images/${imageId}/`, form)
  },

  /** DELETE /orders/{id}/images/{imageId}/ — never removes the last image. */
  deleteImage: (id: string, imageId: string) =>
    del<void>(`${orderPath(id)}images/${imageId}/`),

  /** PATCH /orders/{id}/ — metadata and/or a replacement original image. */
  update: (id: string, input: OrderUpdateInput) => {
    if (input.original_image) {
      const form = new FormData()
      if (input.order_number !== undefined) {
        form.append("order_number", input.order_number)
      }
      form.append("original_image", input.original_image)
      return patch<Order>(orderPath(id), form)
    }
    return patch<Order>(orderPath(id), {
      ...(input.order_number !== undefined
        ? { order_number: input.order_number }
        : {}),
    })
  },

  /** PATCH /orders/{id}/assign/ — appends immutable assignment history. */
  assign: (id: string, input: AssignInput) =>
    patch<Order>(`${orderPath(id)}assign/`, input),

  /** GET /orders/{id}/assignments/ — newest first. */
  assignments: (id: string, params?: { page?: number; page_size?: number }) =>
    get<Paginated<AssignmentHistoryEntry>>(
      `${orderPath(id)}assignments/`,
      pruneParams({ ...params }),
    ),

  /**
   * PATCH /orders/{id}/status/ — one department's status. A request equal to the
   * current status is an accepted no-op (no history row, no credit).
   */
  updateStatus: (id: string, input: StatusUpdateInput) =>
    patch<Order>(`${orderPath(id)}status/`, input),

  /** GET /orders/{id}/history/ — immutable status history, newest first. */
  history: (id: string, params?: { page?: number; page_size?: number }) =>
    get<Paginated<StatusHistoryEntry>>(
      `${orderPath(id)}history/`,
      pruneParams({ ...params }),
    ),

  /** GET /orders/{id}/notes/ */
  notes: (id: string, params?: { page?: number; page_size?: number }) =>
    get<Paginated<OrderNote>>(
      `${orderPath(id)}notes/`,
      pruneParams({ ...params }),
    ),

  /** POST /orders/{id}/notes/ */
  createNote: (id: string, input: NoteCreateInput) =>
    post<OrderNote>(`${orderPath(id)}notes/`, input),

  /** GET /tasks/ — list all Tasks visible to the caller. */
  listTasks: (params: TaskListParams = {}) =>
    get<Paginated<TaskSummary>>("/tasks/", pruneParams({ ...params })),

  /** GET /tasks/{id}/ — retrieve a single Task. */
  getTask: (id: string) => get<TaskDetails>(taskPath(id)),

  /** POST /tasks/ — create a new Task (internal, used after order creation). */
  createTask: (creation_mode: "separate" | "combined" | "single") =>
    post<TaskSummary>("/tasks/", { creation_mode }),

  /** DELETE /tasks/{id}/ — delete a Task (admin only, with confirmation). */
  deleteTask: (id: string) =>
    del<void>(taskPath(id)),
}

