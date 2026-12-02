import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { SelectionCheckbox, SelectionToolbar } from "./selection-toolbar"

describe("SelectionCheckbox", () => {
  it("renders a checked box", () => {
    render(
      <SelectionCheckbox
        checked
        onCheckedChange={() => undefined}
        label="Select order ORD-1"
      />,
    )
    const box = screen.getByRole("checkbox", { name: "Select order ORD-1" })
    expect(box).toHaveAttribute("data-state", "checked")
    expect(box).toHaveAttribute("aria-checked", "true")
  })

  it("renders the indeterminate state for a partially selected page", () => {
    render(
      <SelectionCheckbox
        checked={false}
        indeterminate
        onCheckedChange={() => undefined}
        label="Select all orders on this page"
      />,
    )
    const box = screen.getByRole("checkbox", {
      name: "Select all orders on this page",
    })
    expect(box).toHaveAttribute("data-state", "indeterminate")
    expect(box).toHaveAttribute("aria-checked", "mixed")
  })

  it("reports the new selection and never bubbles to the surrounding card", async () => {
    const user = userEvent.setup()
    const onCheckedChange = vi.fn()
    const onCardClick = vi.fn()

    render(
      <div onClick={onCardClick}>
        <SelectionCheckbox
          checked={false}
          onCheckedChange={onCheckedChange}
          label="Select order ORD-1"
        />
      </div>,
    )

    await user.click(screen.getByRole("checkbox", { name: "Select order ORD-1" }))

    expect(onCheckedChange).toHaveBeenCalledWith(true)
    expect(onCardClick).not.toHaveBeenCalled()
  })
})

describe("SelectionToolbar", () => {
  const baseProps = {
    count: 3,
    mode: "ids" as const,
    pageSelection: "none" as const,
    pageCount: 20,
    matchingTotal: 120,
    excludedCount: 0,
    onSelectAllMatching: vi.fn(),
    onClear: vi.fn(),
  }

  it("shows the selected count and that it spans pages", () => {
    render(<SelectionToolbar {...baseProps} />)
    expect(screen.getByText("3 selected")).toBeInTheDocument()
    expect(screen.getByText("Across every page you selected")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /select all/i }),
    ).not.toBeInTheDocument()
  })

  it("offers 'select all matching' only once the whole page is selected", async () => {
    const user = userEvent.setup()
    const onSelectAllMatching = vi.fn()
    render(
      <SelectionToolbar
        {...baseProps}
        pageSelection="all"
        onSelectAllMatching={onSelectAllMatching}
      />,
    )

    await user.click(
      screen.getByRole("button", { name: "Select all 120 matching orders" }),
    )
    expect(onSelectAllMatching).toHaveBeenCalledTimes(1)
  })

  it("hides 'select all matching' when every matching order is already on the page", () => {
    render(
      <SelectionToolbar
        {...baseProps}
        pageSelection="all"
        pageCount={120}
        matchingTotal={120}
      />,
    )
    expect(
      screen.queryByRole("button", { name: /select all/i }),
    ).not.toBeInTheDocument()
  })

  it("describes matching-mode selection and its exclusions", () => {
    render(
      <SelectionToolbar {...baseProps} mode="matching" pageSelection="none" excludedCount={2} />,
    )
    expect(
      screen.getByText("All orders matching these filters · 2 excluded"),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /select all/i }),
    ).not.toBeInTheDocument()
  })

  it("clears the selection", async () => {
    const user = userEvent.setup()
    const onClear = vi.fn()
    render(<SelectionToolbar {...baseProps} onClear={onClear} />)

    await user.click(screen.getByRole("button", { name: "Clear selection" }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it("renders a caller-provided, implemented bulk action", () => {
    render(
      <SelectionToolbar
        {...baseProps}
        actions={<button type="button">Bulk update status</button>}
      />,
    )
    expect(
      screen.getByRole("button", { name: "Bulk update status" }),
    ).toBeInTheDocument()
  })

  it("does not pretend unimplemented bulk actions exist", () => {
    render(<SelectionToolbar {...baseProps} />)
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /assign/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /export/i })).not.toBeInTheDocument()
  })
})
