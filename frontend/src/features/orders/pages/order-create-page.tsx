import { zodResolver } from "@hookform/resolvers/zod"
import {
  AlertCircle,
  ImagePlus,
  Images,
  Layers,
  Loader2,
  UploadCloud,
  X,
} from "lucide-react"
import * as React from "react"
import { Controller, useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { z } from "zod"

import i18n from "@/i18n"
import { formatNumber } from "@/lib/format"

import { ErrorState } from "@/components/feedback/states"
import { PageHeader } from "@/components/layout/page-header"
import { FormField, FormGrid } from "@/components/shared/form-field"
import { Alert, AlertDescription } from "@/components/ui/misc"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  ACCEPTED_IMAGE_TYPES,
  MAX_BATCH_IMAGES,
  ORDER_NUMBER_MAX_LENGTH,
  ORDER_NUMBER_PATTERN,
  draftOrderNumber,
  imageFileError,
  validateBatchOrderNumbers,
} from "@/features/orders/batch"
import {
  useAssigneeOptions,
  useCreateBatchOrders,
  useCreateCombinedOrder,
  useGeneratedPreview,
} from "@/features/orders/hooks"
import type { BatchOrderCreateResult } from "@/features/orders/types"
import { normalizeError } from "@/lib/api/errors"

const schema = z.object({
  order_number: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("validation:orderNumberRequired") })
    .max(ORDER_NUMBER_MAX_LENGTH, {
      error: () =>
        i18n.t("validation:orderNumberMax", { max: ORDER_NUMBER_MAX_LENGTH }),
    })
    .regex(ORDER_NUMBER_PATTERN, {
      error: () => i18n.t("validation:orderNumberPattern"),
    }),
  cutting_man: z
    .string()
    .uuid({ error: () => i18n.t("validation:selectCuttingMan") }),
  operator: z.string().uuid({ error: () => i18n.t("validation:selectOperator") }),
})

type FormValues = z.infer<typeof schema>

/** Both modes are first-class; neither replaces the other. */
type CreationMode = "separate" | "combined"

interface DraftImage {
  id: string
  file: File
}

interface DraftFailure {
  number: string
  message: string
}

const isSameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified

/** Saves a locally created blob URL (server preview) without another request. */
function downloadBlobUrl(url: string, filename: string) {
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.rel = "noopener"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/**
 * One image's server-rendered preview inside the creation form.
 *
 * Rendering happens on the server with the same renderer used at submit time, so
 * the admin sees exactly what will be generated. Nothing is saved; the object URL
 * is revoked when the preview changes or the component unmounts.
 */
function GeneratedPreview({
  file,
  orderNumber,
  cuttingMan,
  operator,
  filename,
}: {
  file: File
  orderNumber: string
  cuttingMan: string
  operator: string
  filename: string
}) {
  const ready = Boolean(orderNumber.trim() && cuttingMan && operator)
  const preview = useGeneratedPreview(
    ready ? { order_number: orderNumber.trim(), original_image: file, cutting_man: cuttingMan, operator } : null,
  )
  const url = preview.data
  const { t } = useTranslation()

  React.useEffect(() => {
    if (!url) return
    return () => URL.revokeObjectURL(url)
  }, [url])

  return (
    <div className="space-y-1">
      <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
        {preview.isPending && ready ? (
          <div className="flex flex-col items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("orders:createPage.generatingPreview")}
          </div>
        ) : null}

        {preview.isError && ready ? (
          <div
            role="alert"
            className="flex flex-col items-center gap-1 p-2 text-center text-xs text-destructive"
          >
            <AlertCircle className="size-4" aria-hidden="true" />
            {normalizeError(preview.error).detail}
          </div>
        ) : null}

        {url ? (
          <img
            src={url}
            alt={t("orders:createPage.previewAlt", { filename })}
            className="h-full w-full object-contain"
          />
        ) : null}

        {!ready && !url ? (
          <p className="p-2 text-center text-xs text-muted-foreground">
            {t("orders:createPage.previewHint")}
          </p>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("orders:createPage.generated")}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs"
          disabled={!url}
          onClick={() => url && downloadBlobUrl(url, `${filename}-generated.png`)}
        >
          {t("orders:createPage.download")}
        </Button>
      </div>
    </div>
  )
}

export function OrderCreatePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const createBatchOrders = useCreateBatchOrders()
  const createCombinedOrder = useCreateCombinedOrder()
  const [mode, setMode] = React.useState<CreationMode>("separate")
  const [drafts, setDrafts] = React.useState<DraftImage[]>([])
  const [previews, setPreviews] = React.useState<Record<string, string>>({})
  // Numbers the user edited (or that a failed attempt pinned) win over the
  // value derived from the base order number and the image's position.
  const [numberOverrides, setNumberOverrides] = React.useState<Record<string, string>>({})
  const [numberErrors, setNumberErrors] = React.useState<Record<string, string>>({})
  const [fileErrors, setFileErrors] = React.useState<string[]>([])
  const [failures, setFailures] = React.useState<DraftFailure[]>([])
  const [formError, setFormError] = React.useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({})
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)

  const cuttingOptions = useAssigneeOptions("CUTTING")
  const operatorOptions = useAssigneeOptions("OPERATOR")

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { order_number: "", cutting_man: "", operator: "" },
  })
  const baseNumber = form.watch("order_number") ?? ""
  const cuttingMan = form.watch("cutting_man") ?? ""
  const operator = form.watch("operator") ?? ""

  // Object URLs must be revoked to avoid leaking memory between selections.
  React.useEffect(() => {
    const next: Record<string, string> = {}
    for (const draft of drafts) next[draft.id] = URL.createObjectURL(draft.file)
    setPreviews(next)
    return () => {
      for (const url of Object.values(next)) URL.revokeObjectURL(url)
    }
  }, [drafts])

  const addFiles = (incoming: File[]) => {
    setFailures([])
    const errors: string[] = []
    const accepted: DraftImage[] = []
    let overLimit = 0

    for (const candidate of incoming) {
      if (
        drafts.some((draft) => isSameFile(draft.file, candidate)) ||
        accepted.some((draft) => isSameFile(draft.file, candidate))
      ) {
        errors.push(
          t("validation:imageAlreadyAdded", { name: candidate.name }),
        )
        continue
      }
      if (drafts.length + accepted.length >= MAX_BATCH_IMAGES) {
        overLimit += 1
        continue
      }
      const error = imageFileError(candidate)
      if (error) {
        errors.push(`${candidate.name}: ${error}`)
        continue
      }
      accepted.push({ id: crypto.randomUUID(), file: candidate })
    }

    if (overLimit > 0) {
      errors.push(
        t("validation:imageLimit", {
          max: MAX_BATCH_IMAGES,
          count: overLimit,
        }),
      )
    }
    setFileErrors(errors)
    if (accepted.length > 0) {
      setDrafts((previous) => [...previous, ...accepted])
      setFormError(null)
    }
  }

  const removeDraft = (id: string) => {
    setDrafts((previous) => previous.filter((draft) => draft.id !== id))
    setNumberOverrides((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    setNumberErrors((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
  }

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    setFieldErrors({})
    setFailures([])
    setFileErrors([])

    if (drafts.length === 0) {
      setFileErrors([
        mode === "combined"
          ? t("validation:combinedAtLeastOne")
          : t("validation:separateAtLeastOne"),
      ])
      return
    }

    if (mode === "combined") {
      // One number for the whole order: validate it exactly like a single order.
      const issues = validateBatchOrderNumbers([values.order_number])
      if (Object.keys(issues).length > 0) {
        form.setError("order_number", { message: issues[0] })
        return
      }

              setProgress({ done: 0, total: 1 })
      try {
        const order = await createCombinedOrder.mutateAsync({
          order_number: values.order_number.trim(),
          images: drafts.map((draft) => draft.file),
          cutting_man: values.cutting_man,
          operator: values.operator,
        })
        toast.success(
          t("orders:createPage.toastCombinedCreated", {
            number: order.order_number,
            formatted: formatNumber(drafts.length),
          }),
        )
        navigate(order.task ? `/tasks/${order.task}` : "/orders", { replace: true })
      } catch (error) {

        const apiError = normalizeError(error)
        setFormError(apiError.detail)
        setFieldErrors(apiError.fieldErrors)
      } finally {
        setProgress(null)
      }
      return
    }

    const batchNumbers = drafts.map(
      (draft, index) =>
        (numberOverrides[draft.id] ?? draftOrderNumber(values.order_number, index)).trim(),
    )
    const issues = validateBatchOrderNumbers(batchNumbers)
    if (Object.keys(issues).length > 0) {
      setNumberErrors(
        Object.fromEntries(drafts.map((draft, index) => [draft.id, issues[index] ?? ""])),
      )
      return
    }
    setNumberErrors({})

    // One request for the whole submission: the backend creates exactly ONE
    // Task and one independent order per image. Sending one request per image
    // would create one Task per image, which is the bug this replaces.
    let result: BatchOrderCreateResult | null = null
    setProgress({ done: 0, total: 1 })
    try {
      result = await createBatchOrders.mutateAsync({
        order_numbers: batchNumbers,
        images: drafts.map((draft) => draft.file),
        cutting_man: values.cutting_man,
        operator: values.operator,
      })
    } catch (error) {
      // Assignment errors (and any request-level validation error) apply to the
      // whole batch: every image stays on the form with the message shown.
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      setFieldErrors(apiError.fieldErrors)
      return
    } finally {
      setProgress(null)
    }

    if (result.failures.length === 0 && result.task) {
      toast.success(
        result.orders.length === 1 && result.orders[0]
          ? t("orders:createPage.toastOrderCreated", {
              number: result.orders[0].order_number,
            })
          : t("orders:createPage.toastOrdersCreated", {
              count: result.orders.length,
              formatted: formatNumber(result.orders.length),
              task: result.task.task_number,
            }),
      )
      navigate(`/tasks/${result.task.id}`, { replace: true })
      return
    }

    // Partial success: keep only the images that still need an order, and pin
    // their numbers so a retry does not collide with the committed orders.
    const failedIds = new Set(
      result.failures.flatMap((failure) => {
        const draft = drafts[failure.index]
        return draft ? [draft.id] : []
      }),
    )
    setDrafts((previous) => previous.filter((draft) => failedIds.has(draft.id)))
    setNumberOverrides((previous) => {
      const next = { ...previous }
      for (const failure of result.failures) {
        const draft = drafts[failure.index]
        if (draft) next[draft.id] = failure.order_number
      }
      return next
    })
    setFailures(
      result.failures.map((failure) => ({
        number: failure.order_number,
        message: failure.detail,
      })),
    )
    if (result.orders.length > 0) {
      toast.success(
        t("orders:createPage.toastPartialCreated", {
          formatted: formatNumber(result.orders.length),
          total: formatNumber(drafts.length),
          task:
            result.task?.task_number ?? t("orders:createPage.newTask"),
        }),
      )
    }
  })

  const cuttingEmpty =
    !cuttingOptions.isPending &&
    !cuttingOptions.isError &&
    (cuttingOptions.data?.length ?? 0) === 0
  const operatorEmpty =
    !operatorOptions.isPending &&
    !operatorOptions.isError &&
    (operatorOptions.data?.length ?? 0) === 0

  const optionsUnavailable = cuttingOptions.isError || operatorOptions.isError
  const submitting = progress !== null
  const combined = mode === "combined"
  const submitLabel = combined
    ? t("orders:createPage.submitCombined", {
        count: drafts.length,
        formatted: formatNumber(drafts.length),
      })
    : drafts.length > 1
      ? t("orders:createPage.submitSeparate", {
          count: drafts.length,
          formatted: formatNumber(drafts.length),
        })
      : t("orders:createPage.submitSingle")

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("orders:createPage.title")}
        description={
          combined
            ? t("orders:createPage.combinedDescription")
            : t("orders:createPage.separateDescription")
        }
        crumbs={[
          { label: t("orders:createPage.crumbOrders"), to: "/orders" },
          { label: t("orders:createPage.crumbNew") },
        ]}
        actions={
          <Button variant="outline" asChild>
            <Link to="/orders">{t("orders:createPage.cancel")}</Link>
          </Button>
        }
      />

      {optionsUnavailable ? (
        <ErrorState
          error={cuttingOptions.error ?? operatorOptions.error}
          title={t("orders:createPage.loadEmployeesError")}
          onRetry={() => {
            void cuttingOptions.refetch()
            void operatorOptions.refetch()
          }}
        />
      ) : null}

      <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[1.4fr_1fr]" noValidate>
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{t("orders:createPage.modeTitle")}</CardTitle>
              <CardDescription>
                {t("orders:createPage.modeDescription")}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={!combined}
                onClick={() => {
                  setMode("separate")
                  setFormError(null)
                  setFieldErrors({})
                }}
                className={`rounded-lg border p-4 text-left transition-colors ${
                  !combined
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "border-border hover:bg-muted/50"
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Images className="size-4" /> {t("orders:createPage.modeSeparate")}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {t("orders:createPage.modeSeparateBody")}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={combined}
                onClick={() => {
                  setMode("combined")
                  setNumberErrors({})
                  setFormError(null)
                  setFieldErrors({})
                }}
                className={`rounded-lg border p-4 text-left transition-colors ${
                  combined
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "border-border hover:bg-muted/50"
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Layers className="size-4" /> {t("orders:createPage.modeCombined")}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {t("orders:createPage.modeCombinedBody")}
                </span>
              </button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("orders:createPage.detailsTitle")}</CardTitle>
              <CardDescription>
                {combined
                  ? t("orders:createPage.combinedDetailsDescription")
                  : t("orders:createPage.separateDetailsDescription")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {formError ? (
                <Alert variant="destructive">
                  <AlertCircle />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              ) : null}

              <FormField
                id="order_number"
                label={t("orders:createPage.orderNumber")}
                required
                error={
                  form.formState.errors.order_number?.message ??
                  fieldErrors.order_number?.join(" ")
                }
              >
                <input
                  id="order_number"
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive"
                  placeholder={t("orders:createPage.orderNumberPlaceholder")}
                  aria-invalid={Boolean(form.formState.errors.order_number)}
                  {...form.register("order_number")}
                />
              </FormField>

              <FormGrid>
                <FormField
                  id="cutting_man"
                  label={t("orders:createPage.cuttingMan")}
                  required
                  error={
                    form.formState.errors.cutting_man?.message ??
                    fieldErrors.cutting_man?.join(" ")
                  }
                  description={t("orders:createPage.cuttingHint")}
                >
                  <Controller
                    control={form.control}
                    name="cutting_man"
                    render={({ field }) => (
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={cuttingOptions.isPending}
                      >
                        <SelectTrigger
                          id="cutting_man"
                          aria-invalid={Boolean(form.formState.errors.cutting_man)}
                        >
                          <SelectValue
                            placeholder={
                              cuttingOptions.isPending
                                ? t("orders:createPage.loadingEmployees")
                                : cuttingEmpty
                                  ? t("orders:createPage.noEligible")
                                  : t("orders:createPage.selectCuttingMan")
                            }
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {(cuttingOptions.data ?? []).map((employee) => (
                            <SelectItem key={employee.id} value={employee.id}>
                              {employee.full_name} · {employee.employee_code}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </FormField>

                <FormField
                  id="operator"
                  label={t("orders:createPage.operator")}
                  required
                  error={
                    form.formState.errors.operator?.message ??
                    fieldErrors.operator?.join(" ")
                  }
                  description={t("orders:createPage.operatorHint")}
                >
                  <Controller
                    control={form.control}
                    name="operator"
                    render={({ field }) => (
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={operatorOptions.isPending}
                      >
                        <SelectTrigger
                          id="operator"
                          aria-invalid={Boolean(form.formState.errors.operator)}
                        >
                          <SelectValue
                            placeholder={
                              operatorOptions.isPending
                                ? t("orders:createPage.loadingEmployees")
                                : operatorEmpty
                                  ? t("orders:createPage.noEligible")
                                  : t("orders:createPage.selectOperator")
                            }
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {(operatorOptions.data ?? []).map((employee) => (
                            <SelectItem key={employee.id} value={employee.id}>
                              {employee.full_name} · {employee.employee_code}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </FormField>
              </FormGrid>

              {cuttingEmpty || operatorEmpty ? (
                <Alert variant="warning">
                  <AlertCircle />
                  <AlertDescription>
                    {cuttingEmpty && operatorEmpty
                      ? t("orders:createPage.noCuttingOrOperator")
                      : cuttingEmpty
                        ? t("orders:createPage.noCutting")
                        : t("orders:createPage.noOperator")}{" "}
                    {t("orders:createPage.assignHint")}
                  </AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                {combined
                  ? t("orders:createPage.imagesTitleCombined")
                  : t("orders:createPage.imagesTitleSeparate")}
              </CardTitle>
              <CardDescription>
                {combined
                  ? t("orders:createPage.imagesDescriptionCombined", {
                      max: MAX_BATCH_IMAGES,
                    })
                  : t("orders:createPage.imagesDescriptionSeparate", {
                      max: MAX_BATCH_IMAGES,
                    })}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault()
                  addFiles(Array.from(event.dataTransfer.files))
                }}
                className="space-y-3 rounded-lg border border-dashed border-border bg-muted/30 p-4"
              >
                {drafts.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-2 text-center">
                    <UploadCloud className="size-7 text-muted-foreground" aria-hidden="true" />
                    <p className="text-sm font-medium">
                      {t("orders:createPage.dropTitle")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("orders:createPage.dropHint")}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => inputRef.current?.click()}
                    >
                      <ImagePlus className="size-4" />
                      {t("orders:createPage.chooseImages")}
                    </Button>
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {drafts.map((draft, index) => {
                      const numberError = numberErrors[draft.id]
                      return (
                        <div
                          key={draft.id}
                          className="relative space-y-2 rounded-md border border-border bg-background p-2"
                        >
                          {combined ? (
                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
                                  <img
                                    src={previews[draft.id]}
                                    alt={t("orders:createPage.originalPreviewAlt", {
                                      index: index + 1,
                                    })}
                                    className="h-full w-full object-contain"
                                  />
                                </div>
                                <span className="block text-xs font-medium text-muted-foreground">
                                  {t("orders:createPage.original")}
                                </span>
                              </div>
                              <GeneratedPreview
                                file={draft.file}
                                orderNumber={baseNumber}
                                cuttingMan={cuttingMan}
                                operator={operator}
                                filename={`${baseNumber.trim() || "order"}-${index + 1}`}
                              />
                            </div>
                          ) : (
                            <img
                              src={previews[draft.id]}
                              alt={t("orders:createPage.cardPreviewAlt", {
                                index: index + 1,
                              })}
                              className="mx-auto h-32 w-full rounded bg-muted/40 object-contain"
                            />
                          )}

                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs text-muted-foreground">
                              {draft.file.name}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={t("orders:createPage.removeFile", {
                                filename: draft.file.name,
                              })}
                              className="h-6 px-1.5"
                              onClick={() => removeDraft(draft.id)}
                            >
                              <X className="size-3.5" />
                            </Button>
                          </div>

                          {!combined ? (
                            <div className="space-y-1">
                              <Label htmlFor={`draft-number-${draft.id}`} className="text-xs">
                                {t("orders:createPage.orderNumber")}
                              </Label>
                              <input
                                id={`draft-number-${draft.id}`}
                                value={
                                  numberOverrides[draft.id] ??
                                  draftOrderNumber(baseNumber, index)
                                }
                                onChange={(event) => {
                                  const value = event.target.value
                                  setNumberOverrides((previous) => ({
                                    ...previous,
                                    [draft.id]: value,
                                  }))
                                  setNumberErrors((previous) => {
                                    if (!(draft.id in previous)) return previous
                                    const next = { ...previous }
                                    delete next[draft.id]
                                    return next
                                  })
                                }}
                                aria-invalid={Boolean(numberError)}
                                className="flex h-8 w-full rounded-md border border-input bg-background px-2 py-1 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive"
                              />
                              {numberError ? (
                                <p
                                  role="alert"
                                  className="text-xs font-medium text-destructive"
                                >
                                  {numberError}
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              {t("orders:createPage.sharesNumber", {
                                number: baseNumber.trim() || "—",
                              })}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className={drafts.length === 0 ? "mt-3" : undefined}>
                  <Label htmlFor="original_image" className="sr-only">
                    {t("orders:createPage.originalImagesLabel")}
                  </Label>
                  <input
                    ref={inputRef}
                    id="original_image"
                    type="file"
                    multiple
                    accept={ACCEPTED_IMAGE_TYPES.join(",")}
                    className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-xs file:text-secondary-foreground"
                    onChange={(event) => {
                      addFiles(Array.from(event.target.files ?? []))
                      // Allow re-adding the same file after removing it.
                      event.target.value = ""
                    }}
                  />
                </div>
              </div>

              {fileErrors.length > 0 ? (
                <div role="alert" className="space-y-1 text-xs font-medium text-destructive">
                  {fileErrors.map((message) => (
                    <p key={message}>{message}</p>
                  ))}
                </div>
              ) : null}

              {failures.length > 0 ? (
                <Alert variant="destructive">
                  <AlertCircle />
                  <AlertDescription>
                    <p className="font-medium">
                      {t("orders:createPage.notCreatedTitle")}
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-4">
                      {failures.map((failure) => (
                        <li key={`${failure.number}-${failure.message}`}>
                          {failure.number}: {failure.message}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
          </Card>
        </div>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>{t("orders:createPage.nextTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <ul className="list-disc space-y-2 pl-4">
              {combined ? (
                <>
                  <li>
                    <strong className="text-foreground">
                      {t("orders:createPage.oneOrder")}
                    </strong>{" "}
                    {t("orders:createPage.oneOrderBody", {
                      count: drafts.length || 0,
                      formatted: formatNumber(drafts.length || 0),
                    })}
                  </li>
                  <li>{t("orders:createPage.nextCombinedShare")}</li>
                  <li>{t("orders:createPage.nextCombinedDownload")}</li>
                </>
              ) : (
                <>
                  <li>{t("orders:createPage.nextSeparateEach")}</li>
                  <li>{t("orders:createPage.nextSeparatePending")}</li>
                  <li>{t("orders:createPage.nextSeparateGenerated")}</li>
                </>
              )}
              <li>{t("orders:createPage.nextHistory")}</li>
              <li>{t("orders:createPage.nextReassign")}</li>
            </ul>
            <Button type="submit" className="w-full" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {combined
                    ? t("orders:createPage.creatingCombined")
                    : t("orders:createPage.creatingProgress", {
                        done: formatNumber(
                          Math.min(progress.done + 1, progress.total),
                        ),
                        total: formatNumber(progress.total),
                      })}
                </>
              ) : (
                submitLabel
              )}
            </Button>
          </CardContent>
        </Card>
      </form>
    </div>
  )
}
