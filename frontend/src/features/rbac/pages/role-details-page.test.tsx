import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Permission, RoleAssignedUser } from "../types"

import { AssignedUsersTab, PermissionEditor } from "./role-details-page"

const h = vi.hoisted(() => {
  const permission = (
    key: string,
    name: string,
    module: string,
    isActive: boolean,
  ): Permission => ({
    id: key,
    key,
    name,
    module,
    action: key.split(".")[1] ?? "",
    supported_scopes: ["ALL", "ASSIGNED"],
    description: "",
    is_active: isActive,
    is_system: false,
    created_at: "",
    updated_at: "",
  })

  const catalogue: Permission[] = [
    permission("orders.view_order", "View orders", "orders", true),
    permission("orders.create_order", "Create orders", "orders", true),
    permission("orders.export_orders", "Export orders", "orders", false),
    permission("employees.view_employee", "View employees", "employees", true),
  ]

  const grants = [
    { permission: catalogue[0], scope: "ALL" as const, options: {} },
  ]

  const assignedUsers: RoleAssignedUser[] = [
    {
      id: "a1",
      user_id: "u1",
      user_label: "Jane Smith",
      user_email: "jane@example.com",
      employee_code: "CUT-001",
      user_is_active: true,
      assigned_by_label: "Admin",
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "a2",
      user_id: "u2",
      user_label: "John Doe",
      user_email: "john@example.com",
      employee_code: "OP-002",
      user_is_active: true,
      assigned_by_label: "Admin",
      created_at: "2026-01-02T00:00:00Z",
    },
    {
      id: "a3",
      user_id: "u3",
      user_label: "Retired Worker",
      user_email: "retired@example.com",
      employee_code: "OP-003",
      user_is_active: false,
      assigned_by_label: "Admin",
      created_at: "2026-01-03T00:00:00Z",
    },
  ]

  return { catalogue, grants, assignedUsers, mutateAsync: vi.fn() }
})

vi.mock("@/features/rbac/hooks", () => ({
  usePermissionCatalogue: () => ({
    data: h.catalogue,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRolePermissions: () => ({
    data: h.grants,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useSetRolePermissions: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
  useEmployeeDirectory: () => ({
    data: [],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRole: () => ({
    data: undefined,
    isPending: true,
    isError: false,
    refetch: vi.fn(),
  }),
  useRoleHistory: () => ({
    data: [],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useRoleUsers: () => ({
    data: h.assignedUsers,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useSetRoleActive: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateRole: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

beforeEach(() => {
  h.mutateAsync.mockReset()
  h.mutateAsync.mockResolvedValue([])
})

describe("PermissionEditor", () => {
  it("shows the granted count and marks inactive permissions unavailable", () => {
    render(<PermissionEditor roleId="role-1" />)

    expect(screen.getByText(/1 of 4 permissions granted/)).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "View orders" })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    expect(screen.getByRole("checkbox", { name: "Export orders" })).toBeDisabled()
  })

  it("filters the matrix by name, key, or module", async () => {
    const user = userEvent.setup()
    render(<PermissionEditor roleId="role-1" />)

    await user.type(
      screen.getByRole("searchbox", { name: "Search permissions" }),
      "employee",
    )

    expect(screen.getByText("View employees")).toBeInTheDocument()
    expect(screen.queryByText("View orders")).not.toBeInTheDocument()
    expect(screen.queryByText("Create orders")).not.toBeInTheDocument()
  })

  it("grants a whole module without selecting inactive permissions", async () => {
    const user = userEvent.setup()
    render(<PermissionEditor roleId="role-1" />)

    await user.click(
      screen.getByRole("checkbox", { name: "Select all Orders permissions" }),
    )

    expect(screen.getByText(/2 of 4 permissions granted/)).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "Create orders" })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    expect(screen.getByRole("checkbox", { name: "Export orders" })).toHaveAttribute(
      "aria-checked",
      "false",
    )
    expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument()
  })

  it("selects and clears every active permission globally", async () => {
    const user = userEvent.setup()
    render(<PermissionEditor roleId="role-1" />)

    await user.click(screen.getByRole("button", { name: "Select all" }))
    expect(screen.getByText(/3 of 4 permissions granted/)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Clear all" }))
    expect(screen.getByText(/0 of 4 permissions granted/)).toBeInTheDocument()
  })

  it("submits the complete draft when saving", async () => {
    const user = userEvent.setup()
    render(<PermissionEditor roleId="role-1" />)

    await user.click(
      screen.getByRole("checkbox", { name: "Select all Orders permissions" }),
    )
    await user.click(screen.getByRole("button", { name: "Save permissions" }))

    expect(h.mutateAsync).toHaveBeenCalledWith([
      { permission: "orders.view_order", scope: "ALL" },
      { permission: "orders.create_order", scope: "ALL" },
    ])
  })

  it("collapses a module but still reveals matches while searching", async () => {
    const user = userEvent.setup()
    render(<PermissionEditor roleId="role-1" />)

    await user.click(screen.getByRole("button", { name: /^Orders \(1\/2\)$/ }))
    expect(screen.queryByText("View orders")).not.toBeInTheDocument()

    await user.type(
      screen.getByRole("searchbox", { name: "Search permissions" }),
      "view_order",
    )
    expect(screen.getByText("View orders")).toBeInTheDocument()
  })
})

describe("AssignedUsersTab", () => {
  const renderTab = () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    return render(
      <QueryClientProvider client={client}>
        <AssignedUsersTab roleId="role-1" assignedCount={3} canManage={false} />
      </QueryClientProvider>,
    )
  }

  it("lists every active assignment", () => {
    renderTab()

    expect(screen.getByText("3 active assignments.")).toBeInTheDocument()
    expect(screen.getByText("Jane Smith")).toBeInTheDocument()
    expect(screen.getByText("John Doe")).toBeInTheDocument()
    expect(screen.getByText("Retired Worker")).toBeInTheDocument()
  })

  it("filters the list by user, email, or employee code", async () => {
    const user = userEvent.setup()
    renderTab()

    const search = screen.getByRole("searchbox", { name: "Search assigned users" })
    await user.type(search, "jane")
    expect(screen.getByText("Jane Smith")).toBeInTheDocument()
    expect(screen.queryByText("John Doe")).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, "OP-003")
    expect(screen.getByText("Retired Worker")).toBeInTheDocument()
    expect(screen.queryByText("Jane Smith")).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, "nobody")
    expect(screen.getByText("No assigned users match these filters.")).toBeInTheDocument()
  })
})
