/**
 * Navigation model.
 *
 * Every entry declares the permission key(s) the backend enforces for that
 * screen, so the sidebar is generated from the user's *effective* access rather
 * than from a hardcoded role list. `label` holds the translation key
 * (`namespace:key`); consumers translate it with the active language.
 */
import {
  Building2,
  CalendarDays,
  ClipboardList,
  FileBarChart2,
  HardHat,
  LayoutDashboard,
  Layers,
  ListChecks,
  Mail,
  ScrollText,
  Settings2,
  ShieldCheck,
  Target,
  Users,
  Workflow,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"

export interface NavItem {
  /** Translation key, e.g. `navigation:items.dashboard`. */
  label: string
  to: string
  icon: LucideIcon
  /** Visible when the user holds any of these permissions; empty = everyone. */
  permissions: string[]
  /** Hide from the sidebar (route still exists) e.g. detail pages. */
  hidden?: boolean
  end?: boolean
}

export interface NavSection {
  id: string
  /** Translation key, e.g. `navigation:sections.operations`. */
  label: string
  items: NavItem[]
}

export const NAV_SECTIONS: NavSection[] = [
  {
    id: "operations",
    label: "navigation:sections.operations",
    items: [
      {
        // Every signed-in account gets a dashboard; the page itself decides
        // which widgets its permissions allow.
        label: "navigation:items.dashboard",
        to: "/",
        icon: LayoutDashboard,
        permissions: [],
        end: true,
      },
      {
        label: "navigation:items.orders",
        to: "/orders",
        icon: ClipboardList,
        permissions: ["orders.view_order"],
      },
      {
        label: "navigation:items.tasks",
        to: "/tasks",
        icon: Layers,
        permissions: ["tasks.view_tasks"],
      },
      {
        label: "navigation:items.myWork",
        to: "/production",
        icon: Workflow,
        permissions: ["production.update_status"],
      },
      {
        label: "navigation:items.employees",
        to: "/employees",
        icon: Users,
        permissions: ["employees.view_employee"],
      },
    ],
  },
  {
    id: "performance",
    label: "navigation:sections.performance",
    items: [
      {
        label: "navigation:items.targets",
        to: "/targets",
        icon: Target,
        permissions: ["targets.view_targets"],
      },
      {
        label: "navigation:items.targetConfig",
        to: "/targets/configurations",
        icon: Target,
        permissions: ["targets.view_targets"],
      },
      {
        label: "navigation:items.holidays",
        to: "/targets/holidays",
        icon: CalendarDays,
        permissions: ["holidays.view_holidays"],
      },
      {
        label: "navigation:items.reports",
        to: "/reports",
        icon: FileBarChart2,
        permissions: ["reports.view_reports"],
      },
    ],
  },
  {
    id: "administration",
    label: "navigation:sections.administration",
    items: [
      {
        label: "navigation:items.roles",
        to: "/admin/roles",
        icon: ShieldCheck,
        permissions: ["roles.view_roles"],
      },
      {
        label: "navigation:items.permissions",
        to: "/admin/permissions",
        icon: ListChecks,
        permissions: ["permissions.view_permissions"],
      },
      {
        label: "navigation:items.departments",
        to: "/admin/departments",
        icon: Building2,
        permissions: ["departments.view_departments"],
      },
      {
        label: "navigation:items.invitations",
        to: "/admin/invitations",
        icon: Mail,
        permissions: ["invitations.view_invitation"],
      },
      {
        label: "navigation:items.auditLog",
        to: "/admin/audit",
        icon: ScrollText,
        permissions: ["audit_logs.view_logs"],
      },
    ],
  },
  {
    id: "system",
    label: "navigation:sections.system",
    items: [
      {
        label: "navigation:items.settings",
        to: "/system/settings",
        icon: Settings2,
        permissions: ["system.manage_settings"],
      },
      {
        label: "navigation:items.email",
        to: "/system/email",
        icon: HardHat,
        permissions: ["system.manage_email_config"],
      },
    ],
  },
]

/** Flattened list used by breadcrumbs and the permission-denied hint. */
export const ALL_NAV_ITEMS: NavItem[] = NAV_SECTIONS.flatMap(
  (section) => section.items,
)

/** Longest matching route wins so `/orders/new` resolves to its section. */
export function findNavItemByPath(pathname: string): NavItem | null {
  const matches = ALL_NAV_ITEMS.filter(
    (item) => pathname === item.to || pathname.startsWith(`${item.to}/`),
  )
  if (matches.length === 0) return null
  return matches.reduce((best, item) =>
    item.to.length > best.to.length ? item : best,
  )
}
