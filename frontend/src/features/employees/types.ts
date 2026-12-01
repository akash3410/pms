/**
 * `apps.accounts.serializers.UserSerializer`.
 *
 * Business roles come exclusively from Dynamic RBAC: `roles` lists the active
 * role codes and `departments` the active department codes. `role` is a
 * deprecated, read-only compatibility value derived by the backend; it is
 * `null` whenever a single legacy value cannot represent the assignments.
 */
export interface Employee {
  id: string
  username: string
  full_name: string
  employee_code: string
  role: string | null
  role_display: string | null
  roles: string[]
  departments: string[]
  email: string
  email_verified_at: string | null
  is_active: boolean
  date_joined: string
}

export interface EmployeeCreateInput {
  username: string
  password: string
  full_name: string
  employee_code: string
  /** Active Dynamic Role ids; multiple roles are supported. */
  roles: string[]
  email?: string
  is_active?: boolean
}

export interface EmployeeUpdateInput {
  full_name?: string
  employee_code?: string
  /** When provided, replaces the active role assignments. */
  roles?: string[]
  email?: string
}

/** Deactivation adds the count of still-active assignments that need reassigning. */
export interface EmployeeDeactivationResult extends Employee {
  active_orders?: number
  detail?: string
}
