import {
  ArrowLeft,
  Download,
  History,
  ImageIcon,
  ListChecks,
  Loader2,
  Pencil,
  RefreshCw,
  StickyNote,
  UserRoundCog,
} from "lucide-react"
import * as React from "react"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"
import { z } from "zod"
import { zodResolver } from "@hookform/resolvers/zod"

import { useAccess } from "@/app/access"
import { ErrorState, LoadingState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { AuthenticatedImage } from "@/components/shared/authenticated-image"
import { FormField } from "@/components/shared/form-field"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AssignDialog } from "@/features/orders/components/assign-dialog"
import {
  AssignmentHistoryTable,
  NotesPanel,
  StatusHistoryTable,
} from "@/features/orders/components/order-activity"
import { StatusUpdateDialog } from "@/features/orders/components/status-dialog"
import {
  useAddOrderImages,
  useOrder,
  useUpdateOrder,
} from "@/features/orders/hooks"
import {
  downloadAllSequential,
  type DownloadItem,
} from "@/features/orders/downloads"
import type { Order, OrderImage } from "@/features/orders/types"
import { useSession } from "@/features/auth/session"
import i18n from "@/i18n"
import { enumLabel } from "@/i18n/labels"
import { downloadMedia } from "@/lib/api/client"
import { formatDateTime, formatNumber } from "@/lib/format"
import { normalizeError } from "@/lib/api/errors"
import type { DepartmentCode, UserRef } from "@/lib/api/types"

const ORDER_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _-]*$/
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"]

function PersonCell({ person }: { person: UserRef | null }) {
  const { t } = useTranslation()
  if (!person) {
    return (
      <span className="text-sm text-muted-foreground">
        {t("orders:details.unassigned")}
      </span>
    )
  }
  return (
    <div className="space-y-0.5">
      <p className="text-sm font-medium">{person.full_name}</p>
      <p className="text-xs text-muted-foreground">{person.employee_code}</p>
    </div>
  )
}

/**
 * Saves an order image to disk.
 *
 * The endpoint needs the bearer token, so a plain link would answer 401; the
 * blob is fetched through the authenticated client instead. `download=1` asks
 * the API for a readable attachment name (e.g. `ORD-0001-generated.png`).
 */
export function DownloadImageButton({
  src,
  baseName,
}: {
  src: string | null | undefined
  baseName: string
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = React.useState(false)

  const onClick = async () => {
    if (!src) return
    setBusy(true)
    try {
      const separator = src.includes("?") ? "&" : "?"
      await downloadMedia(`${src}${separator}download=1`, baseName)
    } catch (caught) {
      toast.error(normalizeError(caught).detail)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void onClick()}
      disabled={!src || busy}
    >
      {busy ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <Download className="size-4" />
      )}
      {t("orders:details.download")}
    </Button>
  )
}

/**
 * Saves every generated image of an order as a separate file.
 *
 * Downloads are sequential (browsers throttle bursts), progress is shown, and
 * failures are reported per file instead of aborting the whole run.
 */
export function DownloadAllButton({ items }: { items: DownloadItem[] }) {
  const { t } = useTranslation()
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(
    null,
  )

  const onClick = async () => {
    if (items.length === 0) return
    setProgress({ done: 0, total: items.length })
    try {
      const result = await downloadAllSequential(items, {
        onProgress: (done, total) => setProgress({ done, total }),
      })
      if (result.failures.length === 0) {
        toast.success(
          t("orders:details.downloaded", {
            formatted: formatNumber(result.succeeded),
          }),
        )
      } else {
        toast.error(
          t("orders:details.downloadFailed", {
            succeeded: formatNumber(result.succeeded),
            failed: formatNumber(result.failures.length),
            files: result.failures
              .map((failure) => failure.filename)
              .join(", "),
          }),
        )
      }
    } finally {
      setProgress(null)
    }
  }

  return (
    <Button
      size="sm"
      onClick={() => void onClick()}
      disabled={items.length === 0 || progress !== null}
    >
      {progress ? (
        <>
          <Loader2 className="size-4 animate-spin" />
          {t("orders:details.downloading", {
            done: formatNumber(progress.done),
            total: formatNumber(progress.total),
          })}
        </>
      ) : (
        <>
          <Download className="size-4" />
          {t("orders:details.downloadAll")}
        </>
      )}
    </Button>
  )
}

const editSchema = z.object({
  order_number: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:orderNumberRequired") })
    .max(64, { error: () => i18n.t("orders:details.orderNumberMax") })
    .regex(ORDER_NUMBER_PATTERN, {
      error: () => i18n.t("orders:details.orderNumberInvalid"),
    }),
})
type EditValues = z.infer<typeof editSchema>

function EditOrderDialog({
  order,
  open,
  onOpenChange,
}: {
  order: Order
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const mutation = useUpdateOrder(order.id)
  const addImages = useAddOrderImages(order.id)
  const [file, setFile] = React.useState<File | null>(null)
  const [extraFiles, setExtraFiles] = React.useState<File[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const pending = mutation.isPending || addImages.isPending
  const form = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: { order_number: order.order_number },
  })

  React.useEffect(() => {
    if (open) {
      form.reset({ order_number: order.order_number })
      setFile(null)
      setExtraFiles([])
      setError(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.order_number])

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null)
    if (file) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        setError(t("orders:details.chooseImageError"))
        return
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setError(t("orders:details.imageTooLarge"))
        return
      }
    }
    for (const candidate of extraFiles) {
      if (!ACCEPTED_TYPES.includes(candidate.type)) {
        setError(t("orders:details.chooseImagesError"))
        return
      }
      if (candidate.size > MAX_IMAGE_BYTES) {
        setError(t("orders:details.eachImageTooLarge"))
        return
      }
    }
    try {
      await mutation.mutateAsync({
        order_number: values.order_number,
        ...(file ? { original_image: file } : {}),
      })
      if (extraFiles.length > 0) {
        await addImages.mutateAsync(extraFiles)
      }
      toast.success(
        extraFiles.length > 0
          ? t("orders:details.orderAndImagesUpdated")
          : t("orders:details.orderUpdated"),
      )
      onOpenChange(false)
    } catch (caught) {
      const apiError = normalizeError(caught)
      setError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        if (field === "order_number") {
          form.setError("order_number", { message: messages.join(" ") })
        }
      }
    }
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("orders:details.editTitle")}</DialogTitle>
          <DialogDescription>
            {t("orders:details.editDescription")}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField
            id="edit_order_number"
            label={t("orders:createPage.orderNumber")}
            required
            error={form.formState.errors.order_number?.message}
          >
            <Input id="edit_order_number" {...form.register("order_number")} />
          </FormField>

          <FormField
            id="edit_original_image"
            label={t("orders:details.replaceFirstImage")}
            description={t("orders:details.replaceFirstImageDescription")}
          >
            <Input
              id="edit_original_image"
              type="file"
              accept={ACCEPTED_TYPES.join(",")}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </FormField>

          <FormField
            id="edit_add_images"
            label={t("orders:details.addImages")}
            description={t("orders:details.addImagesDescription")}
          >
            <Input
              id="edit_add_images"
              type="file"
              multiple
              accept={ACCEPTED_TYPES.join(",")}
              onChange={(event) => setExtraFiles(Array.from(event.target.files ?? []))}
            />
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending
                ? t("orders:details.saving")
                : t("orders:details.saveChanges")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OrderDetailsPage() {
  const { t } = useTranslation()
  const { orderId } = useParams<{ orderId: string }>()
  const query = useOrder(orderId)
  const { user } = useSession()
  const { can, hasScope } = useAccess()

  const [assignDept, setAssignDept] = React.useState<DepartmentCode | null>(null)
  const [statusDept, setStatusDept] = React.useState<DepartmentCode | null>(null)
  const [editOpen, setEditOpen] = React.useState(false)

  if (!orderId) {
    return (
      <ErrorState
        error={new Error(t("orders:details.invalidLink"))}
        title={t("orders:details.invalidLink")}
      />
    )
  }

  if (query.isPending) return <LoadingState label={t("orders:details.loading")} />
  if (query.isError) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/orders">
            <ArrowLeft className="size-4" />
            {t("orders:details.backToOrders")}
          </Link>
        </Button>
        <ErrorState
          error={query.error}
          title={t("orders:details.loadError")}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const order = query.data
  const adminStatusScope = hasScope("production.update_status", "ALL")
  const canUpdateStatus = can("production.update_status")
  const canAssign = can("orders.assign_order")
  const canEdit = can("orders.edit_order")

  /** Employees may only act on a department they currently hold. */
  const assignedDepartments: DepartmentCode[] = []
  if (user) {
    if (order.cutting_man?.id === user.id) assignedDepartments.push("CUTTING")
    if (order.operator?.id === user.id) assignedDepartments.push("OPERATOR")
  }

  const statusDepartments: DepartmentCode[] = adminStatusScope
    ? ["CUTTING", "OPERATOR"]
    : assignedDepartments

  const tabs = [
    can("orders.view_assignments")
      ? {
          value: "assignments",
          label: t("orders:details.tabs.assignments"),
          icon: History,
        }
      : null,
    can("orders.view_history")
      ? {
          value: "history",
          label: t("orders:details.tabs.history"),
          icon: ListChecks,
        }
      : null,
    can("orders.view_notes")
      ? { value: "notes", label: t("orders:details.tabs.notes"), icon: StickyNote }
      : null,
  ].filter(Boolean) as { value: string; label: string; icon: typeof History }[]

  const canViewNotes = can("orders.view_notes")

  // Authoritative list (one row for a separate order, many for a combined one).
  // Historical rows without an OrderImage entry fall back to the legacy URLs.
  const images: OrderImage[] =
    order.images && order.images.length > 0
      ? order.images
      : order.original_image
        ? [
            {
              id: "legacy",
              position: 0,
              original_filename: "",
              original_image: order.original_image,
              generated_image: order.generated_image,
              created_at: order.created_at,
            },
          ]
        : []

  const generatedDownloads: DownloadItem[] = images
    .filter((image) => image.generated_image)
    .map((image) => ({
      url: image.generated_image as string,
      filename: `${order.order_number}-${image.position + 1}-generated`,
    }))

  return (
    <div className="space-y-5">
      <PageHeader
        title={order.order_number}
        crumbs={[
          { label: t("orders:details.orders"), to: "/orders" },
          { label: order.order_number },
        ]}
        description={t("orders:details.createdBy", {
          date: formatDateTime(order.created_at),
          name: order.created_by?.full_name ?? "—",
        })}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link to="/orders">
                <ArrowLeft className="size-4" />
                {t("orders:details.orders")}
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
              {t("orders:details.refresh")}
            </Button>
            {canEdit ? (
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <Pencil className="size-4" />
                {t("orders:details.edit")}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <OverallStatusBadge status={order.overall_status} />
        <Badge variant="outline">
          {t("orders:details.cuttingStatus", {
            status: enumLabel("production", order.cutting_status),
          })}
        </Badge>
        <Badge variant="outline">
          {t("orders:details.operatorStatus", {
            status: enumLabel("production", order.operator_status),
          })}
        </Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ImageIcon className="size-4 text-muted-foreground" />
            {t("orders:details.imagesTitle")}
            <Badge variant="outline">{formatNumber(images.length)}</Badge>
          </CardTitle>
          <CardDescription>
            {images.length > 1
              ? t("orders:details.imagesDescriptionMultiple")
              : t("orders:details.imagesDescriptionSingle")}
          </CardDescription>
          <CardAction>
            <DownloadAllButton items={generatedDownloads} />
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-4">
          {images.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("orders:details.noImages")}
            </p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {images.map((image) => (
                <div
                  key={image.id}
                  className="space-y-2 rounded-lg border border-border p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-xs font-medium text-muted-foreground">
                      {t("orders:details.imageLabel", {
                        index: formatNumber(image.position + 1),
                      })}
                      {image.original_filename ? ` · ${image.original_filename}` : ""}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <AuthenticatedImage
                        src={image.original_image}
                        alt={t("orders:details.originalAlt", {
                          index: formatNumber(image.position + 1),
                          number: order.order_number,
                        })}
                        wrapperClassName="aspect-[4/3] w-full"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {t("orders:details.original")}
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
                        alt={t("orders:details.generatedAlt", {
                          index: formatNumber(image.position + 1),
                          number: order.order_number,
                        })}
                        wrapperClassName="aspect-[4/3] w-full"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {t("orders:details.generated")}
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
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("orders:details.assignmentsTitle")}</CardTitle>
          <CardDescription>
            {t("orders:details.assignmentsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(["CUTTING", "OPERATOR"] as DepartmentCode[]).map((department) => {
            const person =
              department === "CUTTING" ? order.cutting_man : order.operator
            const status =
              department === "CUTTING" ? order.cutting_status : order.operator_status
            const canActOnDepartment =
              canUpdateStatus &&
              (adminStatusScope || assignedDepartments.includes(department))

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
                        ? t("orders:details.cuttingMan")
                        : t("orders:details.operator")}
                    </p>
                    <PersonCell person={person} />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <ProductionStatusBadge status={status} />
                  {canAssign ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setAssignDept(department)}
                    >
                      <UserRoundCog className="size-4" />
                      {person
                        ? t("orders:details.reassign")
                        : t("orders:details.assign")}
                    </Button>
                  ) : null}
                  {canActOnDepartment && person ? (
                    <Button size="sm" onClick={() => setStatusDept(department)}>
                      {t("orders:details.updateStatus")}
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })}

          {!canAssign && statusDepartments.length === 0 ? (
            <Alert>
              <AlertDescription>
                {t("orders:details.readOnly")}
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card className="gap-0 py-0">
        {tabs.length > 0 ? (
          <Tabs defaultValue={tabs[0]!.value} className="gap-0">
            <div className="border-b border-border p-4">
              <TabsList>
                {tabs.map((tab) => (
                  <TabsTrigger key={tab.value} value={tab.value}>
                    <tab.icon className="size-4" />
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            {tabs.map((tab) => (
              <TabsContent key={tab.value} value={tab.value} className="pt-0">
                {tab.value === "assignments" ? (
                  <AssignmentHistoryTable orderId={order.id} />
                ) : null}
                {tab.value === "history" ? (
                  <StatusHistoryTable orderId={order.id} />
                ) : null}
                {tab.value === "notes" ? (
                  <div className="p-4">
                    <NotesPanel orderId={order.id} />
                  </div>
                ) : null}
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          <CardContent className="py-8">
            <Alert>
              <AlertDescription>
                {t("orders:details.noTabAccess")}
                {canViewNotes ? "" : ` ${t("orders:details.noTabAccessHint")}`}
              </AlertDescription>
            </Alert>
          </CardContent>
        )}
      </Card>

      {assignDept ? (
        <AssignDialog
          order={order}
          department={assignDept}
          open
          onOpenChange={(next) => !next && setAssignDept(null)}
        />
      ) : null}

      {statusDept ? (
        <StatusUpdateDialog
          order={order}
          department={statusDept}
          open
          onOpenChange={(next) => !next && setStatusDept(null)}
        />
      ) : null}

      {canEdit ? (
        <EditOrderDialog
          order={order}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      ) : null}
    </div>
  )
}
