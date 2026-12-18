import * as React from "react"
import { useTranslation } from "react-i18next"
import {
  History,
  ImageIcon,
  ListChecks,
  StickyNote,
  UserRoundCog,
} from "lucide-react"
import { Link, useParams } from "react-router-dom"
import { useAccess } from "@/app/access"
import { LoadingState } from "@/components/feedback/states"
import { AuthenticatedImage } from "@/components/shared/authenticated-image"
import { DataPagination } from "@/components/shared/pagination"
import {
  OverallStatusBadge,
  ProductionStatusBadge,
} from "@/components/shared/status-badge"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AssignDialog } from "@/features/orders/components/assign-dialog"
import { BulkAssignDialog } from "@/features/orders/components/bulk-assign-dialog"
import { BulkStatusDialog } from "@/features/orders/components/bulk-status-dialog"
import {
  AssignmentHistoryTable,
  NotesPanel,
  StatusHistoryTable,
} from "@/features/orders/components/order-activity"
import { SelectionCheckbox } from "@/features/orders/components/selection-toolbar"
import { StatusUpdateDialog } from "@/features/orders/components/status-dialog"
import { useSession } from "@/features/auth/session"
import { enumLabel } from "@/i18n/labels"
import { formatDate, formatNumber } from "@/lib/format"
import { useTask } from "@/features/orders/hooks"
import {
  DownloadAllButton,
  DownloadImageButton,
} from "@/features/orders/pages/order-details-page"
import type { DownloadItem } from "@/features/orders/downloads"
import type {
  OrderImage,
  OrderListItem,
  SelectionResolveInput,
} from "@/features/orders/types"
import type { DepartmentCode } from "@/lib/api/types"

/**
 * Authoritative image list for an order. Historical orders created before
 * OrderImage rows fall back to the legacy first-image URLs.
 */
function resolveImages(order: OrderListItem): OrderImage[] {
  if (order.images && order.images.length > 0) {
    return order.images
  }
  if (order.original_image || order.generated_image) {
    return [
      {
        id: `${order.id}-legacy`,
        position: 0,
        original_filename: "",
        original_image: order.original_image,
        generated_image: order.generated_image,
        created_at: order.created_at,
      },
    ]
  }
  return []
}

/** Client-side page slice for the order blocks rendered on this page. */
function paginate<T>(items: T[], page: number, pageSize: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const start = (safePage - 1) * pageSize
  return { rows: items.slice(start, start + pageSize), page: safePage }
}

export function TaskDetailsPage() {
  const { t } = useTranslation()
  const { taskId } = useParams<{ taskId: string }>()
  const { can, hasScope } = useAccess()
  const { user } = useSession()

  const { data, isLoading, isError } = useTask(taskId)

  const [selectedOrderId, setSelectedOrderId] = React.useState("")
  const [assignTarget, setAssignTarget] = React.useState<{
    order: OrderListItem
    department: DepartmentCode
  } | null>(null)
  const [statusTarget, setStatusTarget] = React.useState<{
    order: OrderListItem
    department: DepartmentCode
  } | null>(null)
  /** Orders ticked in the "Assignments & department status" card. */
  const [selectedOrderIds, setSelectedOrderIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set())
  const [bulkAssignOpen, setBulkAssignOpen] = React.useState(false)
  const [bulkStatusOpen, setBulkStatusOpen] = React.useState(false)
  const [imageOrderPage, setImageOrderPage] = React.useState(1)
  const [imageOrderPageSize, setImageOrderPageSize] = React.useState(5)
  const [assignmentOrderPage, setAssignmentOrderPage] = React.useState(1)
  const [assignmentOrderPageSize, setAssignmentOrderPageSize] = React.useState(5)

  const orders = React.useMemo(() => data?.orders || [], [data])

  /** Keep the activity panel pointed at an order that still exists. */
  React.useEffect(() => {
    if (orders.length === 0) return
    if (!orders.some((order) => order.id === selectedOrderId)) {
      setSelectedOrderId(orders[0]!.id)
    }
  }, [orders, selectedOrderId])

  /** Drop selected ids that no longer belong to this Task (or were deleted). */
  React.useEffect(() => {
    setSelectedOrderIds((previous) => {
      if (previous.size === 0) return previous
      const valid = new Set(orders.map((order) => order.id))
      const next = new Set([...previous].filter((id) => valid.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [orders])

  const generatedDownloads: DownloadItem[] = React.useMemo(() => {
    if (!data) return []
    return orders.flatMap((order) =>
      resolveImages(order)
        .filter((img) => img.generated_image)
        .map((img) => ({
          url: img.generated_image as string,
          filename: `${data.task_number}-order-${order.order_number}-${img.position + 1}.png`,
        })),
    )
  }, [data, orders])

  if (!can("orders.view_order")) {
    return null
  }

  if (isLoading) {
    return <LoadingState label={t("orders:taskDetails.loading")} />
  }

  if (isError || !data) {
    return <p>{t("orders:taskDetails.notFound")}</p>
  }

  const task = data
  const totalImages = orders.reduce(
    (total, order) => total + resolveImages(order).length,
    0,
  )
  const selectedOrder =
    orders.find((order) => order.id === selectedOrderId) ?? orders[0]

  const imageOrders = orders.filter(
    (order) => resolveImages(order).length > 0,
  )
  const imageOrderSlice = paginate(
    imageOrders,
    imageOrderPage,
    imageOrderPageSize,
  )
  const assignmentOrderSlice = paginate(
    orders,
    assignmentOrderPage,
    assignmentOrderPageSize,
  )

  const adminStatusScope = hasScope("production.update_status", "ALL")
  const canUpdateStatus = can("production.update_status")
  const canAssign = can("orders.assign_order")
  const canBulkAct = canUpdateStatus || canAssign

  const toggleOrderSelection = (orderId: string) => {
    setSelectedOrderIds((previous) => {
      const next = new Set(previous)
      if (next.has(orderId)) next.delete(orderId)
      else next.add(orderId)
      return next
    })
  }

  const pageOrderIds = assignmentOrderSlice.rows.map((order) => order.id)
  const selectedOnPage = pageOrderIds.filter((id) =>
    selectedOrderIds.has(id),
  ).length
  const pageSelection =
    pageOrderIds.length === 0 || selectedOnPage === 0
      ? "none"
      : selectedOnPage === pageOrderIds.length
        ? "all"
        : "some"

  /** Select/deselect every order of this page in one update. */
  const setPageSelected = (next: boolean) => {
    setSelectedOrderIds((previous) => {
      const updated = new Set(previous)
      for (const id of pageOrderIds) {
        if (next) updated.add(id)
        else updated.delete(id)
      }
      return updated
    })
  }

  const bulkSelection: SelectionResolveInput = {
    mode: "ids",
    ids: Array.from(selectedOrderIds),
  }

  /** Employees may only act on a department they currently hold. */
  const assignedDepartments = (order: OrderListItem): DepartmentCode[] => {
    const departments: DepartmentCode[] = []
    if (!user) return departments
    if (order.cutting_man?.id === user.id) departments.push("CUTTING")
    if (order.operator?.id === user.id) departments.push("OPERATOR")
    return departments
  }

  const tabs = [
    can("orders.view_assignments")
      ? {
          value: "assignments",
          label: t("orders:taskDetails.tabs.assignments"),
          icon: History,
        }
      : null,
    can("orders.view_history")
      ? {
          value: "history",
          label: t("orders:taskDetails.tabs.history"),
          icon: ListChecks,
        }
      : null,
    can("orders.view_notes")
      ? {
          value: "notes",
          label: t("orders:taskDetails.tabs.notes"),
          icon: StickyNote,
        }
      : null,
  ].filter(Boolean) as { value: string; label: string; icon: typeof History }[]

  const canViewNotes = can("orders.view_notes")

  return (
    <div className="space-y-5">
      <h2 className="text-xl font-semibold">
        {task.task_number}
      </h2>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-sm text-muted-foreground">
            {t("orders:taskDetails.creationMode")}
          </p>
          <p>
            {task.creation_mode === "separate"
              ? t("orders:taskList.modeSeparate")
              : task.creation_mode === "combined"
                ? t("orders:taskList.modeCombined")
                : t("orders:taskList.modeSingle")}
          </p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">
            {t("orders:taskDetails.totalOrders")}
          </p>
          <p>{formatNumber(task.order_count)}</p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">
            {t("orders:taskDetails.totalImages")}
          </p>
          <p>{formatNumber(task.total_images)}</p>
        </div>
        <div>
          <p className="text-sm text-muted-foreground">
            {t("orders:taskDetails.status")}
          </p>
          <p>{enumLabel("overall", task.aggregate_status)}</p>
        </div>
      </div>

      <div className="mt-4">
        <p className="text-sm text-muted-foreground">
          {t("orders:taskDetails.created")}
        </p>
        <p>{formatDate(task.created_at)}</p>
      </div>

      <p className="text-sm text-muted-foreground">
        {t("orders:taskDetails.createdBy")}{" "}
        <strong>
          {task.created_by?.full_name || t("orders:taskDetails.unknown")}
        </strong>
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ImageIcon className="size-4 text-muted-foreground" />
            {t("orders:taskDetails.imagesTitle")}
            <Badge variant="outline">{formatNumber(totalImages)}</Badge>
          </CardTitle>
          <CardDescription>
            {t("orders:taskDetails.imagesDescription")}
          </CardDescription>
          <CardAction>
            <DownloadAllButton items={generatedDownloads} />
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-4">
          {totalImages === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("orders:taskDetails.noImages")}
            </p>
          ) : (
            imageOrderSlice.rows.map((order) => {
              const images = resolveImages(order)

              return (
                <div
                  key={order.id}
                  className="space-y-3 rounded-lg border border-border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link
                      to={`/orders/${order.id}`}
                      className="truncate text-sm font-medium hover:underline"
                    >
                      {order.order_number}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {t("orders:taskDetails.imageCount", {
                        count: images.length,
                        formatted: formatNumber(images.length),
                      })}
                    </span>
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    {images.map((image) => (
                      <div key={image.id} className="space-y-2">
                        <p className="truncate text-xs font-medium text-muted-foreground">
                          {t("orders:taskDetails.imageLabel", {
                            index: formatNumber(image.position + 1),
                          })}
                          {image.original_filename ? ` · ${image.original_filename}` : ""}
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <AuthenticatedImage
                              src={image.original_image}
                              alt={t("orders:taskDetails.originalAlt", {
                                index: formatNumber(image.position + 1),
                                number: order.order_number,
                              })}
                              wrapperClassName="aspect-[4/3] w-full"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs text-muted-foreground">
                                {t("orders:taskDetails.original")}
                              </span>
                              <DownloadImageButton
                                src={image.original_image}
                                baseName={`${order.order_number}-${image.position + 1}-original`}
                              />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <AuthenticatedImage
                              src={image.generated_image}
                              alt={t("orders:taskDetails.generatedAlt", {
                                index: formatNumber(image.position + 1),
                                number: order.order_number,
                              })}
                              wrapperClassName="aspect-[4/3] w-full"
                            />
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs text-muted-foreground">
                                {t("orders:taskDetails.generated")}
                              </span>
                              <DownloadImageButton
                                src={image.generated_image}
                                baseName={`${order.order_number}-${image.position + 1}-generated`}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })
          )}
        </CardContent>
        {imageOrders.length > 0 ? (
          <DataPagination
            page={imageOrderSlice.page}
            pageSize={imageOrderPageSize}
            count={imageOrders.length}
            pageSizeOptions={[5, 10, 20]}
            onPageChange={setImageOrderPage}
            onPageSizeChange={(size) => {
              setImageOrderPageSize(size)
              setImageOrderPage(1)
            }}
          />
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("orders:taskDetails.assignmentsTitle")}</CardTitle>
          <CardDescription>
            {t("orders:taskDetails.assignmentsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {orders.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("orders:taskDetails.noOrders")}
            </p>
          ) : (
            <>
              {canBulkAct ? (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3 sm:flex-row sm:flex-wrap sm:items-center">
                  <div className="flex items-center gap-2">
                    <SelectionCheckbox
                      checked={pageSelection === "all"}
                      indeterminate={pageSelection === "some"}
                      onCheckedChange={setPageSelected}
                      label={t("orders:taskDetails.selectAllOnPageA11y")}
                    />
                    <span className="text-sm font-medium">
                      {t("orders:taskDetails.selectAllOnPage")}
                    </span>
                  </div>
                  <p
                    className="text-sm text-muted-foreground tabular"
                    aria-live="polite"
                  >
                    {t("orders:taskDetails.selectedCount", {
                      count: selectedOrderIds.size,
                      formatted: formatNumber(selectedOrderIds.size),
                    })}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                    {canAssign ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={selectedOrderIds.size === 0}
                        onClick={() => setBulkAssignOpen(true)}
                      >
                        {t("orders:taskDetails.bulkAssign")}
                      </Button>
                    ) : null}
                    {canUpdateStatus ? (
                      <Button
                        size="sm"
                        disabled={selectedOrderIds.size === 0}
                        onClick={() => setBulkStatusOpen(true)}
                      >
                        {t("orders:taskDetails.bulkUpdateStatus")}
                      </Button>
                    ) : null}
                    {selectedOrderIds.size > 0 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelectedOrderIds(new Set())}
                      >
                        {t("orders:taskDetails.clear")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {assignmentOrderSlice.rows.map((order) => {
                const departments = assignedDepartments(order)

                return (
                  <div
                    key={order.id}
                    className="space-y-3 rounded-lg border border-border p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {canBulkAct ? (
                          <SelectionCheckbox
                            checked={selectedOrderIds.has(order.id)}
                            onCheckedChange={() =>
                              toggleOrderSelection(order.id)
                            }
                            label={t("orders:taskDetails.selectedOrder", {
                              number: order.order_number,
                            })}
                          />
                        ) : null}
                        <Link
                          to={`/orders/${order.id}`}
                          className="text-sm font-medium hover:underline"
                        >
                          {order.order_number}
                        </Link>
                      </div>
                      <OverallStatusBadge status={order.overall_status} />
                    </div>

                  {(["CUTTING", "OPERATOR"] as DepartmentCode[]).map(
                    (department) => {
                      const person =
                        department === "CUTTING"
                          ? order.cutting_man
                          : order.operator
                      const status =
                        department === "CUTTING"
                          ? order.cutting_status
                          : order.operator_status
                      const canActOnDepartment =
                        canUpdateStatus &&
                        (adminStatusScope || departments.includes(department))

                      return (
                        <div
                          key={department}
                          className="flex flex-col gap-3 rounded-lg border border-border p-4 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="flex items-center gap-3">
                            <div className="flex size-9 items-center justify-center rounded-md bg-muted">
                              <UserRoundCog className="size-4 text-muted-foreground" />
                            </div>
                            <div>
                              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                                {department === "CUTTING"
                                  ? t("orders:taskDetails.cuttingMan")
                                  : t("orders:taskDetails.operator")}
                              </p>
                              {person ? (
                                <div className="space-y-0.5">
                                  <p className="text-sm font-medium">{person.full_name}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {person.employee_code}
                                  </p>
                                </div>
                              ) : (
                                <span className="text-sm text-muted-foreground">
                                  {t("orders:taskDetails.unassigned")}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <ProductionStatusBadge status={status} />
                            {canAssign ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  setAssignTarget({ order, department })
                                }
                              >
                                <UserRoundCog className="size-4" />
                                {person
                                  ? t("orders:taskDetails.reassign")
                                  : t("orders:taskDetails.assign")}
                              </Button>
                            ) : null}
                            {canActOnDepartment && person ? (
                              <Button
                                size="sm"
                                onClick={() =>
                                  setStatusTarget({ order, department })
                                }
                              >
                                {t("orders:taskDetails.updateStatus")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      )
                    },
                  )}

                    {!canAssign && departments.length === 0 ? (
                      <Alert>
                        <AlertDescription>
                          {t("orders:taskDetails.readOnly")}
                        </AlertDescription>
                      </Alert>
                    ) : null}
                  </div>
                )
              })}
            </>
          )}
        </CardContent>
        {orders.length > 0 ? (
          <DataPagination
            page={assignmentOrderSlice.page}
            pageSize={assignmentOrderPageSize}
            count={orders.length}
            pageSizeOptions={[5, 10, 20]}
            onPageChange={setAssignmentOrderPage}
            onPageSizeChange={(size) => {
              setAssignmentOrderPageSize(size)
              setAssignmentOrderPage(1)
            }}
          />
        ) : null}
      </Card>

      <Card className="gap-0 py-0">
        {tabs.length > 0 && selectedOrder ? (
          <Tabs defaultValue={tabs[0]!.value} className="gap-0">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
              <TabsList>
                {tabs.map((tab) => (
                  <TabsTrigger key={tab.value} value={tab.value}>
                    <tab.icon className="size-4" />
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {orders.length > 1 ? (
                <div className="w-full sm:w-56">
                  <Select
                    value={selectedOrder.id}
                    onValueChange={setSelectedOrderId}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={t("orders:taskDetails.orderForHistory")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {orders.map((order) => (
                        <SelectItem key={order.id} value={order.id}>
                          {order.order_number}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
            {tabs.map((tab) => (
              <TabsContent key={tab.value} value={tab.value} className="pt-0">
                {tab.value === "assignments" ? (
                  <AssignmentHistoryTable orderId={selectedOrder.id} />
                ) : null}
                {tab.value === "history" ? (
                  <StatusHistoryTable orderId={selectedOrder.id} />
                ) : null}
                {tab.value === "notes" ? (
                  <div className="p-4">
                    <NotesPanel orderId={selectedOrder.id} />
                  </div>
                ) : null}
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          <CardContent className="py-8">
            <Alert>
              <AlertDescription>
                {t("orders:taskDetails.noTabAccess")}
                {canViewNotes
                  ? ""
                  : ` ${t("orders:taskDetails.noTabAccessHint")}`}
              </AlertDescription>
            </Alert>
          </CardContent>
        )}
      </Card>

      {generatedDownloads.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("orders:taskDetails.generatedAvailable", {
            count: generatedDownloads.length,
            formatted: formatNumber(generatedDownloads.length),
          })}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("orders:taskDetails.noGenerated")}
        </p>
      )}

      {assignTarget ? (
        <AssignDialog
          order={assignTarget.order}
          department={assignTarget.department}
          open
          onOpenChange={(next) => !next && setAssignTarget(null)}
        />
      ) : null}

      {statusTarget ? (
        <StatusUpdateDialog
          order={statusTarget.order}
          department={statusTarget.department}
          open
          onOpenChange={(next) => !next && setStatusTarget(null)}
        />
      ) : null}

      <BulkAssignDialog
        open={bulkAssignOpen}
        onOpenChange={setBulkAssignOpen}
        count={selectedOrderIds.size}
        selection={bulkSelection}
        onCompleted={() => setSelectedOrderIds(new Set())}
      />

      <BulkStatusDialog
        open={bulkStatusOpen}
        onOpenChange={setBulkStatusOpen}
        count={selectedOrderIds.size}
        params={{}}
        selection={bulkSelection}
        onCompleted={() => setSelectedOrderIds(new Set())}
      />

      <Button
        asChild
        size="sm"
        variant="outline"
        className="mt-3"
      >
        <a href="/tasks">
          {t("orders:taskDetails.backToList")}
        </a>
      </Button>
    </div>
  )
}
