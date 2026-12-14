import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AuditLog } from "@/features/audit/types"
import type { CompletionCredit, EmployeeTarget } from "@/features/targets/types"

import { TargetDetailsPage } from "./target-details-page"

const h = vi.hoisted(() => {
  const permissions = new Set([
    "targets.view_targets",
    "targets.manage_targets",
    "targets.correct_credits",
    "audit_logs.view_logs",
  ])

  const target: EmployeeTarget = {
    id: "t-1",
    employee: {
      id: "e-1",
      full_name: "Cutter One",
      employee_code: "CUT-001",
      role: null,
      roles: [],
    },
    configuration: "c-1",
    is_managed: true,
    department: "CUTTING",
    period_type: "DAILY",
    start_date: "2026-12-14",
    end_date: "2026-12-14",
    target_count: 10,
    base_target: null,
    adjusted_target: null,
    working_days: null,
    excluded_dates: [],
    created_by: null,
    created_at: "2026-12-14T08:00:00Z",
    achieved_count: 1,
    overachievement: 0,
  }

  const credit: CompletionCredit = {
    id: "cr-1",
    employee: target.employee,
    order: "ORD-1",
    target: target.id,
    period_type: "DAILY",
    period_start: "2026-12-14",
    period_end: "2026-12-14",
    period_target: 10,
    department: "CUTTING",
    credit_date: "2026-12-14",
    is_reversed: false,
    reversed_at: null,
    reversed_by: null,
    reversal_reason: "",
    created_at: "2026-12-14T09:00:00Z",
  }

  const audit: AuditLog = {
    id: 1,
    actor_id: "a-1",
    actor_label: "Admin One",
    action: "target_configuration.created",
    target_type: "targets.targetconfiguration",
    target_id: "c-1",
    before: null,
    after: null,
    metadata: null,
    request_id: "r-1",
    created_at: "2026-12-14T08:00:00Z",
  }

  const reverse = vi.fn().mockResolvedValue(credit)
  return { permissions, target, credit, audit, reverse, refetch: vi.fn() }
})

vi.mock("@/app/access", () => ({
  Can: ({
    permission,
    children,
  }: {
    permission: string | string[]
    children: React.ReactNode
  }) => {
    const keys = Array.isArray(permission) ? permission : [permission]
    return <>{keys.some((key) => h.permissions.has(key)) ? children : null}</>
  },
  useAccess: () => ({
    can: (key: string) => h.permissions.has(key),
    canAny: (...keys: string[]) => keys.some((key) => h.permissions.has(key)),
    hasScope: () => true,
    isSuperuser: false,
    access: { permissions: [], roles: [] },
    accessDenied: false,
  }),
}))

vi.mock("react-router-dom", () => ({
  useParams: () => ({ targetId: h.target.id }),
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string
    children: React.ReactNode
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}))

vi.mock("@/features/targets/hooks", () => ({
  useTarget: () => ({
    isPending: false,
    isError: false,
    isFetching: false,
    data: h.target,
    refetch: h.refetch,
  }),
  useCompletionCredits: () => ({
    isPending: false,
    isError: false,
    data: { count: 1, results: [h.credit], next: null, previous: null },
    refetch: h.refetch,
  }),
  useReverseCredit: () => ({ mutate: h.reverse, isPending: false }),
}))

vi.mock("@/features/rbac/hooks", () => ({
  useAuditTrail: () => ({
    isPending: false,
    isError: false,
    data: { count: 1, results: [h.audit], next: null, previous: null },
    refetch: h.refetch,
  }),
}))

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <TargetDetailsPage />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  h.reverse.mockClear()
  h.permissions.clear()
  for (const key of [
    "targets.view_targets",
    "targets.manage_targets",
    "targets.correct_credits",
    "audit_logs.view_logs",
  ]) {
    h.permissions.add(key)
  }
})

describe("TargetDetailsPage", () => {
  it("offers no manual edit action for a generated period", () => {
    renderPage()
    expect(screen.getByText(/read-only/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /edit target/i })).toBeNull()
    expect(screen.queryByRole("button", { name: /create target/i })).toBeNull()
    // Generated periods are changed through their configuration instead.
    expect(screen.getByRole("link", { name: /edit configuration/i })).toHaveAttribute(
      "href",
      "/targets/configurations",
    )
  })

  it("keeps a legacy period readable but not editable", () => {
    h.target.is_managed = false
    h.target.configuration = null
    renderPage()
    expect(screen.getByText(/preserved legacy period/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /edit target/i })).toBeNull()
    expect(screen.queryByRole("link", { name: /edit configuration/i })).toBeNull()
    h.target.is_managed = true
    h.target.configuration = "c-1"
  })

  it("lists completion credits and reverses one with a reason", async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByText("ORD-1")).toBeInTheDocument()
    expect(screen.getByText("Counted")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /reverse/i }))
    const reason = screen.getByRole("textbox")
    await user.type(reason, "Wrong employee credited")
    await user.click(screen.getByRole("button", { name: /reverse credit/i }))

    await waitFor(() =>
      expect(h.reverse.mock.calls[0]?.[0]).toEqual({
        id: "cr-1",
        reason: "Wrong employee credited",
      }),
    )
  })

  it("requires a reason before the reversal can be submitted", async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole("button", { name: /reverse/i }))
    expect(screen.getByRole("button", { name: /reverse credit/i })).toBeDisabled()
    expect(h.reverse).not.toHaveBeenCalled()
  })

  it("shows the audit history for the configuration", () => {
    renderPage()
    expect(screen.getByText("History")).toBeInTheDocument()
    expect(screen.getByText(/target configuration created/i)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /open full audit log/i })).toHaveAttribute(
      "href",
      "/admin/audit",
    )
  })
})
