import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, describe, expect, it, vi } from "vitest"

import { OrderCreatePage } from "./order-create-page"

const hookMocks = vi.hoisted(() => ({
  createBatch: vi.fn(),
  createCombined: vi.fn(),
  preview: vi.fn(),
}))

vi.mock("@/features/orders/hooks", () => ({
  useAssigneeOptions: () => ({
    data: [],
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useCreateBatchOrders: () => ({
    mutateAsync: hookMocks.createBatch,
    isPending: false,
  }),
  useCreateCombinedOrder: () => ({
    mutateAsync: hookMocks.createCombined,
    isPending: false,
  }),
  useGeneratedPreview: () => ({
    data: "blob:generated-preview",
    isPending: false,
    isError: false,
    error: null,
  }),
}))

beforeAll(() => {
  // jsdom does not implement object URLs.
  URL.createObjectURL = vi.fn(() => `blob:preview-${Math.random()}`)
  URL.revokeObjectURL = vi.fn()
  if (!("randomUUID" in crypto)) {
    Object.defineProperty(crypto, "randomUUID", {
      value: () => `id-${Math.random()}`,
    })
  }
})

function renderPage() {
  return render(
    <MemoryRouter>
      <OrderCreatePage />
    </MemoryRouter>,
  )
}

describe("OrderCreatePage modes", () => {
  it("starts in Separate Orders mode and keeps it selected by default", () => {
    renderPage()
    expect(screen.getByRole("button", { name: /separate orders/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(
      screen.getByRole("button", { name: /single combined order/i }),
    ).toHaveAttribute("aria-pressed", "false")
    expect(screen.getByText(/each image becomes its own order/i)).toBeInTheDocument()
  })

  it("switches to one combined order without losing the selected images", async () => {
    const user = userEvent.setup()
    renderPage()

    const file = new File(["bytes"], "card.png", { type: "image/png" })
    await user.upload(screen.getByLabelText("Original order images"), file)
    expect(screen.getByAltText("Order card preview 1")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /single combined order/i }))

    expect(
      screen.getByRole("button", { name: /single combined order/i }),
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("button", { name: /separate orders/i }),
    ).toHaveAttribute("aria-pressed", "false")
    // The image stays in the form and is now shown in the gallery.
    expect(screen.getByAltText("Original preview 1")).toBeInTheDocument()
    expect(screen.getByAltText("Generated preview for order-1")).toBeInTheDocument()
    expect(screen.getByText(/shares order number/i)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /create 1 order with 1 image/i })).toBeInTheDocument()
  })

  it("removes an image before submission", async () => {
    const user = userEvent.setup()
    renderPage()

    const file = new File(["bytes"], "card.png", { type: "image/png" })
    await user.upload(screen.getByLabelText("Original order images"), file)
    await user.click(screen.getByRole("button", { name: "Remove card.png" }))

    expect(screen.queryByAltText("Order card preview 1")).not.toBeInTheDocument()
    expect(screen.getByText("Drop the order cards here")).toBeInTheDocument()
  })

  it("blocks submission with missing fields in combined mode", async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole("button", { name: /single combined order/i }))
    await user.click(screen.getByRole("button", { name: /create 1 order with 0 images/i }))

    expect(screen.getByText("Order number is required.")).toBeInTheDocument()
    expect(hookMocks.createCombined).not.toHaveBeenCalled()
    expect(hookMocks.createBatch).not.toHaveBeenCalled()
  })
})
