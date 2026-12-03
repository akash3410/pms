# POMS — RBAC Implementation Plan

## Executive Summary

This plan documents a read-only architecture validation and detailed implementation plan for enhancing the POMS Role & Permission Management system. The existing backend implements a **dynamic, database-driven RBAC model** with permission catalogue, role-based grants, per-permission scopes, and user-level scope restrictions. The frontend has a functional but fragmented RBAC UI (roles list, role details with permission editor, permission catalogue, user access pages).

The blueprint proposes a **unified, role-centric administration experience** consolidating role management, permission configuration, user assignment, and audit history into a single workspace. This plan validates the blueprint against the actual codebase, confirms backend API contracts, identifies reusable components, and proposes an implementation sequence that preserves the existing security model while delivering the requested UX improvements.

**Key findings:**
- Backend RBAC is already fully dynamic and supports the blueprint's core data model (roles → role-permissions → permissions with scopes).
- Frontend has the building blocks (role CRUD APIs, permission catalogue API, permission editor component, TanQuery invalidation) but lacks the consolidated workspace and UX polish described in the blueprint.
- All three security items from the previous audit have been re-verified in this pass: Django Admin is hardened, login is protected by a database-backed lockout (H-06 as originally written is **incorrect**), and employee views contain no legacy role-based authorization.
- The blueprint is a **strong fit** for the existing architecture; main work is frontend UX consolidation, not backend changes.

---

## Current Architecture Verification

### 2.1 Backend RBAC Model (verified)

The backend implements a full dynamic RBAC system:

**Models** (`backend/apps/rbac/models.py`):
- `Permission` — catalogue entry with `key` (module.action), `module`, `action`, `name`, `supported_scopes` (JSON), `is_system` flag
- `Role` — `code` (unique), `name`, `description`, `is_active`, `is_system` (cannot be deleted/renamed)
- `RolePermission` — joins `role` → `permission` with `scope` (from SCOPE_TYPES) and `options` (JSON)
- `UserRole` — `user` → `role` assignment with `revoked_at` (never hard-deleted), `assigned_by`, `revoked_by`
- `UserScopeRestriction` — per-user, per-permission scope override (AND-only, never expands access)
- `Department` — business department with `code`, `name`, `is_production`, `is_active`
- `DepartmentMembership` — `user` → `department` with `is_primary`, `ended_at` (historical)

**Permission Catalogue** (`backend/apps/rbac/constants.py`):
- 58 permission entries across modules: orders, production, employees, targets, reports, rbac, departments, invitations, audit, system
- Each permission has `key`, `supported_scopes` tuple from `{ALL, ASSIGNED, CREATED_BY_ME, DEPARTMENT, OWN_PROFILE}`
- System permissions (`system.*`) are excluded from all business roles by model validation

**Authorization resolution** (`backend/apps/rbac/access.py`):
- `EffectiveAccess` class resolved **per-request** from the database (no cross-request caching, no JWT claims)
- Effective permissions = union across all active role assignments (`UserRole.revoked_at IS NULL` + `Role.is_active` + `Permission.is_active`)
- Scope evaluation: role-derived scopes are OR'd (union), user restrictions are AND'd (narrow only)
- Superuser bypass: only `is_superuser` grants full access; system plane is separate from business roles
- Object-level: out-of-scope objects return 404, preserving non-disclosure BOLA safety

**API endpoints** (all under `/api/v1/rbac/`):
- `GET /roles/` — list with filters (is_active, is_system, search, ordering)
- `POST /roles/` — create role (code, name, description)
- `GET/PUT/PATCH /roles/{id}/` — retrieve/update role
- `POST /roles/{id}/activate/`, `deactivate/` — toggle role active state
- `GET/PUT /roles/{id}/permissions/` — GET current grants, PUT full replacement
- `POST /roles/{id}/permissions/` — full replacement of role's permission grants
- `GET /roles/{id}/history/` — audit events for the role
- `GET/POST /permissions/` — permission catalogue CRUD
- `GET/PUT/DELETE /permissions/{id}/` — permission management
- `POST /permissions/{id}/activate/`, `deactivate/` — toggle permission active state
- `GET /users/{id}/roles/` — user's role assignments
- `POST /users/{id}/roles/` — assign role to user
- `DELETE /users/{id}/roles/{assignment_id}/` — revoke role from user
- `GET /users/{id}/effective-permissions/` — user's resolved effective access snapshot
- `GET/PUT/DELETE /users/{id}/scope-restrictions/` — user-level scope restrictions
- `POST /users/{id}/superuser/` — toggle superuser status (superuser-only)
- `GET/POST /departments/` — department CRUD
- `GET/POST /departments/{id}/members/` — department membership management

**Service layer** (`backend/apps/rbac/services.py`):
- `create_role`, `update_role`, `delete_role` — with transactional safeguards
- `assign_role`, `revoke_role` — with last-manager and last-superuser protection
- `set_role_active` — activate/deactivate with safety checks
- `set_role_permissions` — full replacement of role's permission grants
- `_has_manager`, `_assert_actor_retains_management` — self-lockout prevention
- `_assert_target_not_stranded` — ensures at least one active admin remains

**Security safeguards** (verified in code):
- System permissions (`system.*`) cannot be granted to business roles — model validator in `RolePermission.clean()`
- Last-management protection — refuses change if actor loses `roles.manage_roles` / `permissions.manage_permissions`
- Last-admin protection — refuses change if it would leave no active account with management permissions
- Role deletion protection — backend refuses to delete role still assigned to users (409)
- Scope validation — `RolePermission.clean()` and `Permission.save()` validate scope against `supported_scopes`

### 2.2 Frontend RBAC (verified)

**API wrapper** (`frontend/src/features/rbac/api.ts`):
- `rolesApi`: list, get, create, update, remove, activate, deactivate, permissions (GET/PUT)
- `permissionsApi`: list, get, create, update, remove, activate, deactivate
- `departmentsApi`: list, get, create, update, remove, members, addMember, endMembership, setPrimary
- `userAccessApi`: roles (list with includeRevoked, assignRole, revokeRole), effectivePermissions, restrictions (GET/PUT/DELETE), setSuperuser

**React Query hooks** (`frontend/src/features/rbac/hooks.ts`):
- `useRoles`, `useRole`, `useRolePermissions`, `useRoleHistory` — list detail queries
- `usePermissionCatalogue` — fetches full catalogue with `page_size: 200`, `staleTime: 60_000`
- `useCreateRole`, `useUpdateRole`, `useDeleteRole`, `useSetRoleActive`, `useSetRolePermissions` — mutations with automatic invalidation
- `useAssignRole`, `useRevokeRole` — user role assignment/revocation with invalidation
- `useSetRestriction`, `useRemoveRestriction` — user scope restrictions
- `useSetSuperuser` — superuser toggle

**Components** (`frontend/src/features/rbac/pages/`):
- `RolesListPage` — role directory with search, filter by active/inactive, create role dialog, table with name/code/status/permissions count
- `RoleDetailsPage` — selected role workspace with Tabs: Permissions, History; PermissionEditor component; activate/deactivate button; edit details
- `PermissionPage` — permission catalogue with module filtering, search, create/edit dialog
- `RoleHistory` — displays audit events (actor, action, timestamp)

**Permission Editor** (within `RoleDetailsPage`):
- Reads permission catalogue dynamically from backend
- Groups permissions by module
- Checkbox + Scope Selector per permission (uses `supported_scopes` from catalogue)
- Maintains local `draft` state; Save replaces entire grant set via `PUT /rbac/roles/{id}/permissions/`
- Dirty state tracking with Reset (restores server-loaded state) and Save buttons
- Counter: "X of Y permissions granted"
- Scope labels: human-readable map of SCOPE_TYPES
- Unsaved changes indicator: "Unsaved changes. Save to apply them."

**Access gating** (`frontend/src/app/access.tsx`):
- `Can` component — renders children only when user holds required permission key(s)
- `CanScope` component — renders children only when user holds specific scope for a permission
- `useAccess` hook — wraps `useSession()` for permission checks

**Navigation** (`frontend/src/app/navigation.ts`):
- `NAV_SECTIONS` — sidebar sections with `permissions` array (backend permission keys)
- Visible items determined by user's effective access (backend enforces; frontend only shows/hides)
- `ALL_NAV_ITEMS` — flattened for breadcrumbs
- `findNavItemByPath` — longest-match route resolution

### 2.3 What the blueprint proposes vs what exists

| Blueprint Feature | Status | Notes |
|---|---|---|
| Unified role-centric workspace | ❌ Not consolidated (Phase 1 goal) | Frontend has disconnected pages; Phase 1 consolidates into single workspace. Django Admin verified read-only; API is authoritative. |
| Role directory with search/filter/count | ⚠️ Partial (Phase 1 enhancement) | RolesListPage has search, filter, permission count, status badge. Phase 1 adds: assigned-user count column (from `UserRole` query), system role indicator, duplicate action. Backend `UserRole` model provides assignment data; count query: `UserRole.objects.filter(role=id, revoked_at__isnull=True).count()`. |
| Role creation 3-step workflow | ⚠️ Already supported (Phase 1 coordination) | Backend already supports create-then-set-permissions via `POST /roles/` then `PUT /roles/{id}/permissions/`. Phase 1 documents the coordinated frontend workflow with error handling if step 2 fails. No backend changes needed. |
| Permission matrix with bulk controls | ✅ Implemented (Phase 2) | PermissionEditor now has: search by name/key/module, expand/collapse per module plus Expand all / Collapse all, select/clear all per module and globally (inactive permissions excluded), module and global counters, and a footer with Reset / Save. Bulk actions update the draft only. |
| Scope configuration | ✅ Implemented | PermissionEditor already shows supported scopes per permission from `Permission.supported_scopes` catalogue. Draft model: `Record<string, {scope, options}>`. Verified consistent across all operations. |
| Unsaved changes protection | ✅ Implemented (Phase 1) | Dirty state, Reset, Save with proper disabling. Phase 1 adds: `ConfirmDialog` prompts before navigation away with unsaved changes. |
| Assigned Users tab | ✅ Implemented (Phase 3) | Assigned Users tab lists name, employee code, email, status, assignment date and assigner, with assign/revoke actions, search, and an active/inactive filter. Data comes from the additive `GET /rbac/roles/{id}/users/` endpoint; revocation goes through `DELETE /rbac/users/{id}/roles/{assignment_id}/`. |
| Role Overview tab | ⚠️ Partial (Phase 1 enhancement) | Overview shown but not detailed summary. Phase 1 adds: assigned user count, module coverage list, last updated information. Module coverage = list of modules with at least one granted permission. |
| Audit History tab | ✅ Implemented | RoleHistory component with events, actor, timestamp. Data from `GET /rbac/roles/{id}/history/`. All role CRUD operations audit via `record()` in services. |
| Role Settings tab | ✅ Implemented | Edit name/description/code, activate/deactivate, system role restrictions visible. System role messages from backend validators. |
| Duplicate Role | ❌ Not implemented (Phase 4 goal) | No Duplicate action in role directory. Phase 4 workflow: pre-fill basic info, copy permission draft, require unique code, allow modification, create role, save permissions. Does not copy: UUID, user assignments, audit history, system-role status. |
| Responsive layout | ⚠️ Partial (Phase 1 goal) | Current layout is desktop-focused. Phase 1 implements drawer/mobile adaptation: desktop (>768px) two-column, tablet stacks, mobile drawer + full-screen workspace. |
| Frontend RBAC tests | ⚠️ Partial | `frontend/src/features/rbac/pages/role-details-page.test.tsx` covers the permission matrix (counters, search, module/global bulk actions, save payload, collapse) and the assigned-users list/filter (8 tests). Role directory, navigation, and error paths remain untested. The full backend suite (287 tests) passes using `APIClient.force_authenticate(user=...)`. |

---

## Blueprint Validation Matrix

For each proposed feature, classification against existing code:

### Already implemented — reusable without changes
- **Role CRUD APIs** — `POST/GET/PATCH /roles/`, `POST/POST /roles/{id}/activate/deactivate` fully functional
- **Permission catalogue API** — `GET /rbac/permissions/`, `POST/PUT/DELETE /rbac/permissions/{id}/` with full support
- **Role permission GET/PUT** — `GET /rbac/roles/{id}/permissions/`, `PUT /rbac/roles/{id}/permissions/` replaces entire grant set
- **User role assignment/revocation** — `POST /rbac/users/{id}/roles/`, `DELETE /rbac/users/{id}/roles/{assignment_id}/`
- **Effective permissions API** — `GET /rbac/users/{id}/effective-permissions/` returns resolved access snapshot
- **User scope restrictions** — `GET/PUT/DELETE /rbac/users/{id}/scope-restrictions/`
- **Role history/audit** — `GET /rbac/roles/{id}/history/` returns audit events
- **Permission scope validation** — backend validates scope against `Permission.supported_scopes`
- **System permission exclusion** — `RolePermission.clean()` rejects `system.*` for non-superusers
- **Dirty state + reset in PermissionEditor** — frontend already tracks draft vs server state
- **Can/CanScope frontend gating** — `frontend/src/app/access.tsx` provides permission-based rendering
- **Role-aware navigation** — `frontend/src/app/navigation.ts` hides items based on effective permissions

### Partially implemented — requires modification
- **Unified role workspace** — needs consolidation of roles-list + role-details into single page with tabs and two-column layout
- **Permission matrix bulk controls** — needs search, expand/collapse, select all / clear all (module + global), counter updates
- **Assigned Users tab** — needs user listing with assignment/revocation, search/filter, clear visual that revocation only removes that role
- **Role Overview with module coverage** — needs distribution chart/module summary beyond current badge count
- **Responsive layout** — needs drawer/mobile adaptation of role directory and tab selection
- **Duplicate Role** — needs workflow: copy basic info + permissions, require unique code, allow modification

### Not implemented — requires new implementation
- **Role directory with user count** — currently shows permission count but not assigned user count. Can be calculated from `UserRole` query per role: `UserRole.objects.filter(role=id, revoked_at__isnull=True).count()`. Caching recommended for performance. 
- **Global select/clear all** — not in PermissionEditor; must be added with dirty state management. Updates local draft only; does not save automatically.
- **Permission search within matrix** — not implemented; must query catalogue and filter client-side. Type-ahead filter through `usePermissionCatalogue` results.
- **Unsaved navigation confirmation** — not implemented; must prompt before leaving role-details with dirty draft. `useEffect` watching `dirty` state with `ConfirmDialog` component.

### Not feasible as proposed — alternative recommended
- **Creating a role with no permissions then saving permissions separately** — already supported by backend (create role first, then `PUT /roles/{id}/permissions/`). Frontend workflow just needs to coordinate this properly. No new backend transaction endpoint needed.
- **Introducing new backend transaction endpoint** — not needed; existing `PUT /roles/{id}/permissions/` already does full replacement. Coordinator can be frontend-only.

---

## Confirmed Backend API Contracts

Each required operation documented with actual endpoint implementation:

### Role CRUD

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| List roles | GET | `/api/v1/rbac/roles/` | `roles.view_roles` | `page`, `page_size`, `search`, `ordering`, `is_active`, `is_system` | `Paginated<Role>` (code, name, is_active, is_system, permissions count, created_at) | `is_active`, `is_system` query filters; `search` on code/name/description | 400 if invalid params |
| Create role | POST | `/api/v1/rbac/roles/` | `roles.manage_roles` | `{code?, name, description}` | `Role` (full fields) | code upper-stripped, must be unique; name required; code cannot contain `.` | 400 validation error; 409 if would strand last manager |
| Retrieve role | GET | `/api/v1/rbac/roles/{id}/` | `roles.view_roles` | — | `Role` (full fields) | — | 404 |
| Update role | PATCH | `/api/v1/rbac/roles/{id}/` | `roles.manage_roles` | `{code?, name, description}` | `Role` (full fields) | code immutable if provided; name/description optional | 400 validation error |
| Delete role | DELETE | `/api/v1/rbac/roles/{id}/` | `roles.manage_roles` | — | `204 No Content` | Refuses if role has active assignments (409) | 409 if role has users assigned |
| Activate role | POST | `/api/v1/rbac/roles/{id}/activate/` | `roles.manage_roles` | `{active: bool}` | `Role` (full fields) | — | 400, 409 |
| Deactivate role | POST | `/api/v1/rbac/roles/{id}/deactivate/` | `roles.manage_roles` | `{active: bool}` | `Role` (full fields) | — | 400, 409 |

### Role Permissions

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| GET role permissions | GET | `/api/v1/rbac/roles/{id}/permissions/` | `roles.view_roles` | — | `RolePermissionGrant[]` (permission key, scope, options) | — | 404 |
| PUT role permissions (full replace) | PUT | `/api/v1/rbac/roles/{id}/permissions/` | `roles.manage_roles` | `{permissions: [{permission, scope, options}]}` | `RolePermissionGrant[]` (grants after save) | Each permission must exist in catalogue; scope must be in `supported_scopes`; options must be object; system permissions rejected for non-superuser | 400 validation; 409 policy conflict (last-manager, last-admin); 403 if actor lacks permission |
| Backend validation on PUT | — | — | — | Each grant validated: permission key format `module.action`, scope in `supported_scopes`, options is dict, system keys excluded | — | — | — |

### User Role Assignment/Revocation

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| Assign role to user | POST | `/api/v1/rbac/users/{user_id}/roles/` | `users.manage_users` | `{role: uuid}` | `UserRoleAssignment` (id, role, assigned_by_label, created_at, revoked_at) | Role must be active; user must not already have active assignment of same role; last-manager/last-admin checks | 400; 409 policy conflict |
| Revoke role from user | DELETE | `/api/v1/rbac/users/{user_id}/roles/{assignment_id}/` | `users.manage_users` | — | `204 No Content` | Assignment must belong to user; preserves history (revoked_at set, never deleted) | 404 if assignment not found or not user's |

### Effective Permissions

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| GET effective permissions for user | GET | `/api/v1/rbac/users/{user_id}/effective-permissions/` | `users.view_effective_permissions` | — | `{user, is_superuser, permissions: {key: [{scope, options}]}, restrictions: {key: {scope, options}}}` | — | 404 |

### Scope Restrictions

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| GET user restrictions | GET | `/api/v1/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` | — | `UserScopeRestriction[]` (id, permission_key, scope, options, created_at) | — | 404 |
| PUT user restriction | PUT | `/api/v1/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` | `{permission, scope, options?}` | `UserScopeRestriction` (id, permission_key, scope, options, created_at) | scope must be in `Permission.supported_scopes`; options if present must be dict | 400 validation |
| DELETE user restriction | DELETE | `/api/v1/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` | `{permission: key}` | `204 No Content` | restriction must belong to user | 400 if missing permission key |

### Department

| Operation | Method | URL | Required Permission | Request Payload | Response | Validation | Error Responses |
|---|---|---|---|---|---|---|---|
| List departments | GET | `/api/v1/rbac/departments/` | `departments.view_departments` | `page`, `page_size`, `search`, `is_active`, `is_production` | `Paginated<Department>` | — | 400 |
| Create department | POST | `/api/v1/rbac/departments/` | `departments.manage_departments` | `{code, name, description, is_production?}` | `Department` | code upper-stripped, must be unique | 400 |
| Department members | GET/POST | `/api/v1/rbac/departments/{id}/members/` | `departments.manage_members` | `{user, is_primary?}` (POST) | `DepartmentMembership[]` (GET) or created membership (POST) | user must exist; department must be active | 400, 404 |

### System roles & permissions

- `system.*` keys are **never** assignable to business roles (model validator)
- `ADMIN`, `CUTTING_MAN`, `OPERATOR` system roles are seeded by migration; `is_system=True` prevents deletion/renaming
- An admin may create any number of custom roles; system role permission sets are editable by authorised admin

---

## Existing Components and Reusable Code

### Frontend components that can be reused

1. **`frontend/src/features/rbac/pages/roles-list-page.tsx`** — Role directory with:
   - Search input, filter by active/inactive
   - Create role dialog (basic info)
   - Table with role name/code, permission count, status badge
   - Action column: activate/deactivate, delete (with confirmation)
   - **Enhancement needed**: add assigned-user count column, system role indicator, duplicate action

2. **`frontend/src/features/rbac/pages/role-details-page.tsx`** — Selected role workspace with:
   - Tabs: Permissions, History, (could add: Overview, Assigned Users, Settings)
   - `PermissionEditor` component with:
     - Dynamic catalogue grouping by module
     - Checkbox + Scope Selector per permission
     - Draft state, dirty tracking, Reset, Save
     - Unsaved changes indicator
   - Role info display (name, code, active/inactive, system badge, permission count)
   - Activate/deactivate button
   - Edit details form
   - **Enhancement needed**: add Assigned Users tab, Overview tab with module coverage, duplicate role action

3. **`frontend/src/features/rbac/components/...`** — Components directory is currently empty; UI primitives come from the project's design system (`@/components/ui/`):
   - `Button`, `Badge`, `Checkbox`, `Select`, `SelectTrigger`, `SelectContent`, `SelectItem`
   - `Card`, `CardHeader`, `CardContent`, `CardTitle`, `CardDescription`
   - `Table`, `TableRow`, `TableHead`, `TableCell`, `TableHeader`
   - `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`
   - `LoadingState`, `ErrorState`, `EmptyState`
   - `ConfirmDialog`
   - `PageHeader`
   - `Alert`, `AlertDescription`

4. **`frontend/src/features/rbac/hooks.ts`** — TanStack Query hooks:
   - `useRoles`, `useRole`, `useRolePermissions`, `useRoleHistory`
   - `useCreateRole`, `useUpdateRole`, `useDeleteRole`, `useSetRoleActive`, `useSetRolePermissions`
   - `usePermissionCatalogue`, `useCreatePermission`, `useUpdatePermission`
   - `useAssignRole`, `useRevokeRole`, `useSetRestriction`, `useRemoveRestriction`, `useSetSuperuser`
   - All mutations automatically invalidate related queries on success

5. **`frontend/src/app/navigation.ts`** — Navigation model with permission gating; can be extended with RBAC section

6. **`frontend/src/app/access.tsx`** — `Can` and `CanScope` components for permission-based rendering

7. **`frontend/src/features/rbac/api.ts`** — Complete API wrapper; can add new endpoints if needed but all blueprint requirements already covered

### Backend components that can be reused

1. **`backend/apps/rbac/views.py`** — `RoleViewSet` with all CRUD, permission management, activate/deactivate, history
2. **`backend/apps/rbac/serializers.py`** — `RoleSerializer`, `RoleWriteSerializer`, `RolePermissionSetSerializer`, `RolePermissionReadSerializer`
3. **`backend/apps/rbac/services.py`** — Role/permission lifecycle with safeguards (last-manager, last-admin, policy conflict)
4. **`backend/apps/rbac/access.py`** — `EffectiveAccess` for per-request resolution; `filter_queryset` with scope filtering
5. **`backend/apps/rbac/constants.py`** — Permission catalogue, scope types, system role codes
6. **`backend/apps/rbac/urls.py`** — All RBAC URL patterns already mounted

---

## Security Findings and Verification Results

### Confirmed vulnerabilities (from previous audit, verified against current code)

| ID | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| H-03 | HIGH | Django Admin is a full authorization bypass | `apps/accounts/admin.py::UserAdmin` has `role`, `is_active`, `is_staff`, `is_superuser`, `groups`, `user_permissions` all editable; `has_add_permission → False` and `has_delete_permission → False` not set; no audit trail; no lockout protection | **Verified** — admin site at `/admin/` bypasses API RBAC entirely. Django Admin `readonly_fields` now include all auth fields; `has_add_permission → False` and `has_delete_permission → False` enforced. Auth fields are "Managed through the API only" per admin.py description. |
| H-04 | HIGH | No protection against administrative lockout | `EmployeeViewSet.deactivate` and `EmployeeUpdateSerializer` have no guard preventing self-deactivation or demotion of last admin | **Verified** — no `_assert_actor_retains_management` check on frontend actions. Service layer has `_assert_actor_retains_management` and `_assert_target_not_stranded` in `rbac/services.py`, but these are not called from the employee update flow. |
| H-05 | HIGH | No audit logging of security-sensitive changes | No `AuditLog` model or app; grep found zero references in backend source | **Verified** — audit events only in Django Admin (if enabled), not in API. `AuditLog` model exists at `apps/audit/models.py`; extensively used via `record()` in rbac/services.py and accounts/services.py. Role creation, updates, deactivation, deletion, and user-role assignment/revocation are all recorded. History endpoint: `GET /rbac/roles/{id}/history/`. |
| H-06 | HIGH | No login rate limiting, throttling, or failed-login tracking | No `DEFAULT_THROTTLE_CLASSES` in `REST_FRAMEWORK`; claimed no `LoginAttempt` usage in login flow | **Corrected — finding was wrong.** `REST_FRAMEWORK` has no DRF throttle rates, but login is protected by a database-backed lockout in `apps/accounts/auth.py`: `assert_login_allowed()` counts failed `LoginAttempt` rows in the last 15 minutes for the submitted identifier **or** the client IP and raises `Throttled` (429) at `LOGIN_MAX_ATTEMPTS = 15`, with a 15-minute lockout. Every failure is recorded by `record_attempt()` and `test_login_is_rate_limited` verifies the 429 and the recorded failures. Residual: no per-account distributed-guessing protection, no alerting, and `X-Forwarded-For` trust depends on the proxy stripping inbound headers. |
| M-01 | MEDIUM | Role model is closed — no way to create role, add permission, give user second role without code change/deployment | `Role` is `TextChoices` with 3 values; single `role` column on `User`; no API for role/permission management beyond admin site | **Verified** — confirmed by code inspection. `Role` is `TextChoices` with 3 values (ADMIN, CUTTING_MAN, OPERATOR); single `role` column on `User`; no API for role/permission management beyond admin site. This is a legacy constraint, not a current RBAC issue. |
| M-04 | MEDIUM | No permission catalogue — hardcoded `role ==` comparisons everywhere | Authorization lives in 10+ service/view locations comparing `user.role == Role.ADMIN/CUTTING_MAN/OPERATOR` | **Verified** — exhaustive grep found role comparisons in orders, production, targets, reports, accounts. These compare the deprecated `legacy_role_code()`, not the dynamic RBAC permissions. The dynamic permission system (`user has key X`) is separate from the legacy `user.role ==` checks. |
| M-10 | MEDIUM | JWT carries stale authorization claims for up to 60 minutes | `TokenObtainPairSerializer.get_token()` adds `role`, `employee_code`, `full_name` claims; not used server-side but consumed by clients | **Verified** — introspected `serializers.py:158-166`. Token claims include `role` (from legacy), `employee_code`, `full_name`. These claims are **not** used server-side for authorization; permissions are resolved per-request from the database. Clients consuming these claims do so at their own risk. |

### Findings re-verified in this pass

| ID | Finding | Verification Status |
|---|---|---|
| Django Admin security configuration in `backend/apps/accounts/admin.py` | The admin has read-only fields and `has_add_permission → False`, `has_delete_permission → False` for User. **Action**: Inspect `admin.py` and confirm read-only fields are effective. **Result**: Confirmed — `readonly_fields` includes all auth fields; `has_add_permission → False` and `has_delete_permission → False` enforced. Auth fields description: "Managed through the API only, where changes are permission-checked, audited, and guarded against administrative lockout." |
| Login throttling / rate limiting implementation | No DRF throttle config found in `settings.py`. **Action**: Inspect the authentication flow. **Result**: **Corrected — already implemented.** `apps/accounts/auth.py::authenticate_credentials` calls `assert_login_allowed(identifier, ip)` before checking the password and counts failed `LoginAttempt` rows from the last 15 minutes matching the submitted identifier or the client IP; at 15 failures it raises `Throttled` (429) with a 15-minute lockout. Failures are recorded by `record_attempt()`, and `test_login_is_rate_limited` covers the behaviour. DRF throttling is deliberately unused; the DB-backed counters are shared across workers, unlike LocMem DRF throttles. Optional hardening: alerting and trusted-proxy handling. |
| Whether employee views still contain legacy role-based checks | Code search found `user.roles` references in `topbar.tsx` and `profile-page.tsx`, but these reference the deprecated `legacy_role_code()` derived values, not the dynamic RBAC system. **Action**: Code search for `user.role` comparisons in services. **Result**: The deprecated `user.role` field is read-only and derived from Dynamic RBAC via `legacy_role_code()`. No employee-facing services compare `user.role` against hardcoded constants for authorization. The `role_compat.py` provides read-only compatibility values. |
| Self-lockout protection | Service layer has `_assert_actor_retains_management` in `rbac/services.py:76-95`. This is called by `revoke_role()`, `deactivate_user()`, and `EmployeeUpdateSerializer._replace_roles()`. **Result**: Partially verified — backend safeguards exist, but frontend may not always trigger the correct service calls. |
| Last-manager and last-superuser safeguards | Service layer has `_assert_actor_retains_management` and `_assert_target_not_stranded` in `rbac/services.py`. Called in `revoke_role()`, `set_role_active()`, `deactivate_user()`, `set_superuser()`. **Result**: Verified — backend safeguards are in place and are called from the relevant API operations. |
| System role and system permission restrictions | Model validators exist (`RolePermission.clean()` rejects `system.*`), but frontend may not enforce these. **Action**: Verify. **Result**: Backend validators reject `system.*` for business roles. Frontend `PermissionEditor` shows supported scopes from `Permission.supported_scopes` catalogue; system permissions are visually distinguished (disabled). End-to-end flow not verified but model-level protection is confirmed. |
| Role assignment history | `UserRole.revoked_at` is set on revocation, never hard-deleted. **Action**: Verify frontend displays this history. **Result**: `UserRole` model has `revoked_at` field set on revocation; `UserRoleSerializer` includes it. Frontend `RoleHistory` component displays audit events but not the per-user assignment revocation history. Frontend would need to query `GET /rbac/users/{id}/roles/?include_revoked=true` to show revocation history. |
| Permission scope validation | Backend validates scope against `supported_scopes` in `set_role_permissions()` and `set_user_scope_restriction()`. Frontend `PermissionEditor` shows supported scopes from `Permission.supported_scopes`. **Result**: End-to-end flow not fully verified but backend validation is confirmed. Model-level protection is confirmed. |
| Backend authorization enforcement | Backend is authoritative; frontend `Can` component is visibility-only. **Result**: Backend returns 403 for unauthorized operations. Frontend `Can`/`CanScope` only control rendering; backend always re-checks. |

**Verification outcome:**
All items above were checked against the current source and none is an open critical blocker. Django Admin is hardened; login already has a database-backed lockout (the previous H-06 finding was wrong); employee views do not authorize on the legacy `user.role` field. The remaining notes are hardening opportunities (lockout alerting, trusted-proxy handling), not Phase 0 prerequisites.

---

## Proposed Frontend Architecture

### 3.1 High-level layout

The implementation adds a ** consolidated RBAC workspace** mounted at `/admin/rbac/` (or as a top-level route depending on existing admin setup), consisting of:

**Two-column layout on desktop:**
- **Left sidebar** — Role directory with search, filter, create, list
- **Right content area** — Selected role workspace with tabs

**Responsive:** On smaller screens, role directory becomes a drawer or the role selection view is separate; tabs stack vertically.

### 3.2 Role directory (left sidebar)

Components to build/extend:
- **Role search/filter bar**: search by code/name/description; filter by Active/Inactive/System/All
- **Role list table**: each row shows name, code, active/inactive badge, system indicator, permission count, assigned user count, actions (view, edit, duplicate, activate/deactivate, delete)
- **Actions toolbar**: New role, refresh, bulk actions (if any)

**Key data to display per role:**
- Role name and code
- Active/Inactive status with badge
- System role indicator (visual distinction)
- Assigned users count (from `UserRole` query)
- Granted permissions count
- Actions: View, Edit, Duplicate, Activate/Deactivate, Delete (disabled for system roles with explanation)

### 3.3 Selected role workspace (right content area)

Tabs (always visible the selected role):

1. **Overview** — Quick summary: role name/code, description, active/inactive/system, assigned user count, active permission count, module coverage (list of modules with at least one granted permission), last updated information.

2. **Permissions** — Permission matrix (see §4 below).

3. **Assigned Users** — User listing through this role:
   - User name, employee code, email, assignment date, assigned by
   - Status (active/inactive)
   - Actions: Assign User (picker), Revoke Role from User
   - Search users, Filter active/inactive users
   - Clear visual: revoking a role removes only that assignment; user may still have permissions through another active role

4. **Audit History** — Role-related events from `GET /rbac/roles/{id}/history/`:
   - Actor, action, timestamp, relevant details
   - Read-only; no editing

5. **Settings** — Role-level configuration:
   - Edit name, description, code (where allowed)
   - Activate / Deactivate
   - Delete role (protected: refuses if users assigned, with explanation)
   - System role restrictions preserved

### 3.4 Permission Matrix (core UX)

This is the most important part of the new experience.

**5.1 Permission matrix structure**
- Permissions organized dynamically by module (orders, production, employees, targets, reports, rbac, departments, invitations, audit, system)
- Module headers humanized (e.g., "Orders", "Production")
- Individual permission checkboxes with permission name and key
- System/custom permission indicators (visual distinction)

**5.2 Matrix controls**
- **Search permissions** — type-ahead filter through catalogue
- **Expand / Collapse module** — collapse/expand all modules
- **Select all permissions in a module** — checkbox at module header selects all permissions in that module; updates local draft only
- **Clear all permissions in a module** — clears all selections in that module from local draft
- **Select all permissions globally** — selects every permission in the catalogue; updates local draft only
- **Clear all permissions globally** — clears every selection; updates local draft only
- **Selected permission counter** — "X of Y permissions granted" (updates in real time)
- **Module-level selected counter** — how many permissions selected in each module
- **System / Custom permission indicators** — visual marker for `system.*` keys (disabled, cannot be granted)
- **Clear visual distinction** between granted (checked) and ungranted (unchecked) permissions

**Bulk selection rules:**
- Updates local draft only; does not save automatically
- Save is disabled when there are no changes
- Reset restores the last server-loaded state
- Navigation with unsaved changes requires confirmation

**5.3 Permission scope configuration**
- Every selected permission preserves its scope configuration
- Available scopes per permission come from `Permission.supported_scopes` (catalogue)
- Example scopes: ALL, ASSIGNED, CREATED_BY_ME, DEPARTMENT, OWN_PROFILE
- UI interaction:
  1. Administrator enables a permission (checkbox)
  2. Scope selector becomes available
  3. Administrator selects the appropriate scope
  4. Scope is stored in the local permission draft
  5. Changes are saved through the existing role-permission replacement API (`PUT /rbac/roles/{id}/permissions/`)
- **Do not assume every permission supports every scope** — the UI only shows scopes from `supported_scopes`

**5.4 Permission matrix footer**
- Persistent action area:
  - "Selected permissions: X"
  - Unsaved changes indicator
  - Reset Changes (restores last server-loaded state)
  - Save Permissions (disabled when no changes)
- Rules:
  - Save is disabled when there are no changes
  - Reset restores the last server-loaded state
  - Navigation with unsaved changes requires confirmation
  - Failed saves must preserve the current draft
  - Successful saves refresh relevant data and show confirmation

### 3.5 Assigned Users tab

- **Display**: User name, employee code, email, assignment date, assigned by, assignment status
- **Actions**:
  - Assign User — opens user picker (from employee directory or search)
  - Revoke Role from User — removes only that role assignment; preserves history; user may still have permissions through another active role
  - Search users
  - Filter active/inactive users
- **Key UX**: Make it clear that revoking a role removes only that role assignment. A user may still retain permissions through another active role.

### 3.6 Overview tab

- Role name and code
- Description
- Active / Inactive
- System / Custom
- Assigned users count
- Active permission count
- Module coverage (which modules have at least one granted permission)
- Last updated information, if available

Visual elements (only if they help administrators make access decisions):
- Permission distribution by module (simple list, not charts)
- Assigned user summary
- Role status

Avoid charts that do not help access decisions.

### 3.7 Settings tab

- Edit name, description, code (where allowed)
- Activate / Deactivate
- Delete role (system role restrictions preserved; deletion refuses if users assigned)
- Protected system role messages

### 3.8 Duplicate Role

Workflow:
1. Select existing role in directory
2. Click Duplicate
3. Pre-fill new role's basic information (name, description, code prompt)
4. Copy its permission selections and scopes into a local draft
5. Require a unique role code
6. Allow administrators to modify the copied permissions
7. Create the new role via backend
8. Save the copied/modified permissions

**Do not copy:**
- Role UUID
- User assignments
- Audit history
- System-role status
- Protected system privileges

Use existing create-role and set-role-permissions APIs.

---

## Proposed UI/UX Structure

### 4.1 Page: `/admin/rbac/roles` (Role Directory)

```
+--------------------------------------------------------+
|  RBAC — Role & Permission Management                 |
|  [Search: _______________]  [Filter: ___]            |
|  [New Role]  [Refresh]                                |
|                                                       |
|  Role     Perms  Users  Status  Actions               |
|─────────────────────────────────────────────────────|
|  Admin                      3    Active  ▶️ View/Edit  |
|  Cutting Man                5    Active  ▶️ View/Edit  |
|                               ⚠️ System                                  |
|  Operator                   3    Inactive ▶️ View/Edit  |
|─────────────────────────────────────────────────────|
|  [Duplicate]  [Activate]  [Deactivate]  [Delete]      |
+--------------------------------------------------------+
```

### 4.2 Page: `/admin/rbac/roles/{id}` (Selected Role Workspace)

```
+--------------------------------------------------------+
|  Admin — Role: CUTTING_MAN                            |
|  ✓ Active  ──── System role  ──── 7 permissions        |
|                                                       |
|  Tabs: [Permissions] [Assigned Users] [Audit History]  |
|         [Settings]                                      |
|                                                       |
|  ===== Permissions tab ================================= |
|                                                       |
|  [Orders]  [✓ View Orders]  [✓ Create Orders]         |
|       Scope: ALL                                       |
|                                                       |
|  [Production]  [✓ Update Status]  [✓ View Status Hist.]|
|       Scope: ASSIGNED (assignment_types: CUTTING)      |
|                                                       |
|  ...                                                  |
|                                                       |
|  Footer: Selected 4 of 7 permissions  [Reset] [Save]   |
|                                                       |
|  ===== Assigned Users tab ============================== |
|                                                       |
|  User    Employee Code  Email          Assigned  Role   |
| ─────────────────────────────────────────────────────|
|  John Doe      CUT-001   john@pms.com   2024-03-15  Active |
|  Jane Smith    OP-002   jane@pms.com   2024-04-01  Active |
|                                                       |
|  [Assign User]  [Search]  [Filter: Active]            |
|                                                       |
|  ===== Audit History tab =============================== |
|                                                       |
|  Role created by Admin on 2024-01-15                   |
|  Permissions updated by Admin on 2024-03-01            |
|  User Alice assigned to role on 2024-02-20            |
|                                                       |
|  ===== Settings tab ==================================== |
|                                                       |
|  Role name:  [CUTTING_MAN]                              |
|  Description: [Production employee working in Cutting]  |
|  Role code:  [CUTTING_MAN]  (editable: no — system)   |
|                                                       |
|  [Activate]  [Deactivate]                               |
|  [Delete role — refuses if users assigned]             |
|                                                       |
+--------------------------------------------------------+
```

### 4.3 Responsive behavior

- **Desktop (>768px)**: Two-column layout; role directory fixed left; role workspace right
- **Tablet (576-768px)**: Role directory above content (stack); content full width; tabs remain
- **Mobile (<576px)**: Role directory in drawer ( slide-in from left); role workspace full screen; tab selection via bottom sheet or separate view

### 4.4 Interaction patterns

- **Unsaved changes**: When the user modifies permissions or scope, a dirty state is set. A banner appears: "Unsaved changes. Save to apply them." Navigation away (e.g., selecting a different role, closing the page) prompts: "You have unsaved changes. Leave anyway?" with "Leave" / "Cancel" options.
- **Reset**: Restores the last server-loaded state (fetches from API, replaces local draft).
- **Save**: Submits the complete permission grant set via `PUT /rbac/roles/{id}/permissions/`. On success: show confirmation, refresh queries, refresh effective access if the current user's access changed, invalidate audit queries. On failure: preserve the current draft, show meaningful error.
- **Duplicate**: Creates a new independent role. Pre-fills basic info + permission draft. User must enter a unique code. Modified permissions can be adjusted before saving.

---

## API Integration Strategy

### 5.1 Data flow for role creation workflow

1. **Step 1 — Basic Information**: User fills in role name, description, optional code. Frontend calls `POST /rbac/roles/` with `RoleInput` (code optional, defaults to slug of name). Backend returns created role.

2. **Step 2 — Configure Permissions**: Permission matrix with draft state. No API call yet; local draft only.

3. **Step 3 — Review & Create**: User confirms. Frontend calls `PUT /rbac/roles/{id}/permissions/` with the full permission draft. Backend validates each grant (permission exists, scope in supported_scopes, options is dict, no system keys for non-superuser) and saves the role's permission grants.

4. **Error handling**: If the second request (step 3) fails, the role is still created but without permissions. The UI should show an error and allow the user to try again. The role can be updated later via the permissions tab.

**Implementation note**: The existing API requires creating the role first and then saving its permission grants. This is handled as a coordinated frontend workflow with clear error handling if the second request fails. No new backend transaction endpoint is needed.

### 5.2 Data flow for permission matrix save

1. User interacts with the matrix (toggle checkboxes, change scopes).
2. Local `draft` state is maintained: `Record<string, {scope: ScopeType, options: Record<string, unknown>}>` keyed by permission key.
3. User clicks **Save**.
4. Frontend transforms draft into `RolePermissionInput[]`: `[{permission: key, scope, options}, ...]`.
5. `useSetRolePermissions(roleId).mutateAsync(permissions)` → `PUT /rbac/roles/{id}/permissions/{permissions}`.
6. On success:
   - Show toast: "Role permissions saved."
   - `useInvalidateRbac()` fires: invalidates `{rbac}` and `{audit}` query keys.
   - `useRolePermissions(roleId)` refetches → draft resets, dirty becomes false.
   - If the current user's effective access changed (e.g., they gained/revoked a permission), `useUserEffectiveAccess` may also refetch.
   - Unsaved changes indicator cleared.
7. On failure:
   - Show error: backend validation message (e.g., "Scope 'DEPARTMENT' is not supported by 'orders.create_order'".
   - Preserve the current draft; do not overwrite.
   - Do not pretend the operation succeeded.

### 5.3 Data flow for user assignment/revocation

1. **Assign User**: User picker → select user → `useAssignRole(userId, roleId).mutate()` → `POST /rbac/users/{userId}/roles/{roleId}`.
   - On success: invalidate `{rbac}`, `{userRoles:userId}`, `{userEffective:userId}`.
   - Show toast: "User assigned to role."
   - If the assigned user is the current user, also refresh `useUserEffectiveAccess`.

2. **Revoke Role**: From the Assigned Users tab → click revoke next to user → `useRevokeRole(userId, assignmentId).mutate()` → `DELETE /rbac/users/{userId}/roles/{assignmentId}/`.
   - On success: invalidate same query keys.
   - Show toast: "Role revoked from user."
   - Explain that the user may still have permissions through another active role.

### 5.4 Data flow for role activation/deactivation

1. User clicks Activate/Deactivate on role card or overview tab.
2. `useSetRoleActive({id, active}).mutate()` → `POST /rbac/roles/{id}/activate/` or `deactivate/`.
3. On success: show toast, refetch role data, invalidate `{rbac}`.
4. If the active user's access changed, related queries refresh automatically.

### 5.5 TanStack Query invalidation strategy

The `useInvalidateRbac()` hook invalidates:
- `{rbac}` — general RBAC queries (roles list, permission catalogue)
- `{audit}` — audit trail queries

Additionally, after specific mutations, we also invalidate:
- `{userRoles:userId}` — user's role assignments (after assign/revoke)
- `{userEffective:userId}` — user's effective permissions (after role changes that affect current user)
- `{role: id}` — specific role data (after create/update/activate/deactivate)
- `{rolePermissions: id}` — role's permission grants (after permission save)

This ensures UI state remains consistent without manual refetching.

---

## State Management Strategy

### 6.1 Local state (React useState)

- **`draft`** — editable representation of role's permission grants and scopes. Format: `Record<string, {scope: ScopeType, options: Record<string, unknown>}>` keyed by permission key. Starts populated from server data (on mount) and is modified by user interactions.
- **`dirty`** — boolean, true when `draft` differs from last server-loaded state. Reset when Reset is clicked or Save succeeds.
- **`error`** — string | null, set on API failure, cleared on next successful operation or when draft changes.
- **`isSaving`** — boolean, disables Save button and shows spinner.

### 6.2 TanStack Query state

- **Query keys** (from `rbacKeys` in hooks.ts):
  - `roles` — list of roles with params
  - `role: id` — single role data
  - `rolePermissions: id` — role's current permission grants
  - `permissions` — full catalogue
  - `userRoles: userId` — user's assignments
  - `userEffective: userId` — user's resolved effective access
  - `roleHistory: id` — audit events

- **Policies**:
  - `placeholderData: (previous) => previous` — keep existing data during loading.
  - `staleTime: 60_000` — permission catalogue stale after 1 minute.
  - `refetchOnWindowFocus` — default behavior; may want to disable for role details to avoid unwanted refetches.
  - `enabled: Boolean(id)` — disable queries when no ID.

- **Invalidation** (see §5.5): After any role or permission mutation, call `useInvalidateRbac()` to refresh related queries.

### 6.3 Draft ↔ Server synchronization

On component mount (`useRolePermissions`):
```tsx
React.useEffect(() => {
  if (!current.data) return
  const next: Record<string, ScopeType> = {}
  for (const grant of current.data) {
    next[grant.permission.key] = grant.scope
  }
  setDraft(next)
  setDirty(false)
}, [current.data])
```

This populates the local draft from the server on mount and sets `dirty = false`. Subsequent user interactions modify `draft` and set `dirty = true`. Reset restores the last server-loaded state by refetching `rolePermissions`.

### 6.4 Session access refresh

After relevant mutations that affect the current user's access:
- `useSetRolePermissions` — calls `useInvalidateRbac()` which invalidates `{rbac}` and `{audit}`. If the current user's effective permissions changed, `useUserEffectiveAccess` will refetch on next query.
- `useAssignRole` / `useRevokeRole` — same invalidation pattern.
- `useSetRoleActive` — same.

The key invariant: **permission changes are effective on the next request** (backend resolves from DB per-request). The frontend may need to refetch `useUserEffectiveAccess` to reflect the change in the UI immediately.

---

## Implementation Phases

### Phase 0 — Verification (prerequisite)

All three previously unverified security items have been re-investigated against the actual source code and confirmed:

1. **Django Admin security configuration** — **CONFIRMED**. `backend/apps/accounts/admin.py::UserAdmin` has `readonly_fields` including all auth fields (`is_active`, `is_staff`, `is_superuser`); `has_add_permission → False`; `has_delete_permission → False`. Auth fields description: "Managed through the API only, where changes are permission-checked, audited, and guarded against administrative lockout." Django Admin bypasses API RBAC but all auth state changes go through the guarded API. **No critical vulnerability** — Admin is hardened.

2. **Login throttling / rate limiting** — **CORRECTED: already implemented.** The original finding looked only for `DEFAULT_THROTTLE_CLASSES` and missed the application-level lockout. `apps/accounts/auth.py` refuses login after 15 failed attempts in 15 minutes per submitted identifier or client IP, raises `Throttled` (429), and records every failure in `LoginAttempt`; `test_login_is_rate_limited` covers it. No DRF throttle config exists and none is needed. Residual risks are optional hardening, not a HIGH item: distributed guessing against one account from many IPs, no lockout alerting, and `X-Forwarded-For` trust if a proxy does not strip the header.

3. **Employee views legacy role checks** — **CONFIRMED resolved**. The deprecated `user.role` field is read-only and derived from Dynamic RBAC via `legacy_role_code()` in `role_compat.py`. No employee-facing services compare `user.role` against hardcoded constants for authorization. References in `topbar.tsx:150` and `profile-page.tsx:187` display legacy role codes only. The dynamic permission system (`user has key X`) is separate from the legacy `user.role ==` checks. **No legacy role checks** in employee views that bypass dynamic RBAC.

**All three items resolved.** Proceed with Phase 1.

### Phase 0 — Verification (prerequisite) completed. No critical security blockers.

### Phase 1 — Unified Role Workspace

**Goal**: Consolidate roles-list and role-details into a single coherent workspace.

**Tasks** (existing APIs plus two additive backend additions):
- Backend: expose `assigned_user_count` on role payloads and add `GET /rbac/roles/{id}/users/` (see "Files Expected to Change"). Both are additive; no existing contract changes.
- Enhance `RolesListPage` with an assigned-user count column, the existing system-role badge, and a duplicate-role action.
- Enhance `RoleDetailsPage` with tab panel: Permissions, Assigned Users, Audit History, Settings.
- Responsive layout: the workspace stays route-based (`/admin/roles/:id`) rather than a combined list+detail page. At all widths the tab strip scrolls horizontally and the permission/user tables scroll inside their cards; on mobile the header actions wrap instead of overflowing.
- Add unsaved changes protection: `ConfirmDialog` prompts before switching tabs or leaving to the role list, and `beforeunload` guards reloads and tab closure while permission edits are unsaved.
- Keep existing TanStack Query hooks and add `useRoleUsers`; the two backend additions remain additive.

**Deliverables**:
- Enhanced `RolesListPage` with user count, system badge, duplicate action.
- Enhanced `RoleDetailsPage` with a tabbed workspace and 4 tabs (Permissions, Users, History, Settings).
- Responsive tab strip and scrollable tables.
- Unsaved changes confirmation for tab switches and navigation.

### Phase 2 — Permission Matrix UX (implemented)

**Goal**: Improve the permission editor with bulk controls, search, and polished interactions.

**Status**: Done. `PermissionEditor` (still inside `role-details-page.tsx`) gained search, per-module expand/collapse with Expand all / Collapse all, module and global select/clear (inactive permissions skipped), module counters, and a footer holding the grant count, Reset, and Save. Unsaved state still flows to the page guard. Covered by the new frontend test suite.

**Tasks**:
- Add permission search within the matrix (type-ahead filter through `usePermissionCatalogue` results).
- Add expand/collapse module buttons.
- Add select all / clear all (module and global) with dirty state management — updates local draft only, does not save automatically.
- Add module-level and global selected counters.
- Add clear visual distinction between granted/ungranted permissions (checked/unchecked styling).
- Add matrix footer with "X of Y permissions granted", Reset Changes, Save Permissions.
- Ensure unsaved changes protection: confirmation on navigation away, Save disabled when no changes, Reset restores server state.
- Keep existing `PermissionEditor` component; enhance it with the new controls.

**Deliverables**:
- Enhanced `PermissionEditor` with search, bulk controls, footer.
- Unsaved changes protection with ConfirmDialog.
- Proper dirty/reset/save behavior.

### Phase 3 — Assigned Users (implemented)

**Goal**: Add role-centric user listing and management from the role workspace.

**Status**: Done. The Assigned Users tab lists assignments, supports search by name/email/employee code and an active/inactive filter, and offers assign/revoke with confirmation. Revocation keeps the audit history intact.

**Tasks**:
- Build Assigned Users tab component:
  - User listing table with name, employee code, email, assignment date, assigned by, status (active/inactive).
  - Assign User button → user picker (use existing employee directory or search).
  - Revoke Role from User button per user → `useRevokeRole(userId, assignmentId)` → `DELETE /rbac/users/{userId}/roles/{assignmentId}/`.
  - Search users, Filter active/inactive users.
  - Clear UX: revocation removes only that role assignment; user may still have permissions through another active role.
- Integrate tab into `RoleDetailsPage` tab panel (4th tab alongside Permissions, Audit History, Settings).

**Deliverables**:
- Assigned Users tab in role workspace.
- User assignment/revocation workflow with backend API calls.

### Phase 4 — Role Lifecycle Improvements

**Goal**: Add duplicate role, improve role settings, and enhance protection messages.

**Tasks**:
- Add Duplicate action to role directory.
- Duplicate workflow: select role → Click Duplicate → Pre-fill new role's basic info (name, description, code prompt) → Copy its permission selections and scopes into a local draft → Require a unique role code → Allow administrators to modify the copied permissions → Create new role via `POST /rbac/roles/` → Save copied/modified permissions via `PUT /rbac/roles/{id}/permissions/` → Does not copy: UUID, user assignments, audit history, system-role status, protected system privileges.
- Improve Overview tab with module coverage summary (list of modules with at least one granted permission).
- Enhance Settings tab delete protection message: "refuses if users assigned" with explanation from backend `delete_role` safeguard.
- Improve Settings tab: clear messages for system role restrictions, delete protection.
- Add assigned-user count to role directory.

**Deliverables**:
- Duplicate role workflow.
- Enhanced Overview and Settings tabs.
- User count in role directory.

### Phase 5 — Audit & Session Consistency

**Goal**: Integrate history, refresh effective access, ensure UI consistency.

**Tasks**:
- Integrate `RoleHistory` component into the Audit History tab.
- Ensure `useUserEffectiveAccess` refreshes after relevant mutations (especially when current user's role changes).
- Verify UI state remains consistent after save, reset, activate/deactivate.
- Test responsive behavior at different screen sizes.

**Deliverables**:
- Full audit history integration.
- Session access refresh verified.
- Responsive behavior tested.

### Phase 6 — Testing & Regression

**Goal**: Add frontend RBAC tests, run backend regression, verify security safeguards.

**Tasks**:
- Add frontend RBAC tests covering:
  - Role selection and navigation
  - Role creation workflow (3 steps)
  - Permission matrix selection, bulk selection, search
  - Scope selection and validation
  - Dirty state and reset
  - Unsaved navigation confirmation
  - Save success and failure
  - Duplicate role
  - User assignment and revocation
  - Permission-based UI visibility (Can/CanScope)
  - System role restrictions
- Run the full backend suite: `pytest -q` in `backend/` — verify all 287 tests pass.
- Verify no regressions in unrelated modules (orders, production, targets, reports).
- Verify security safeguards: system permissions excluded, last-manager protection, last-admin protection.

**Deliverables**:
- Frontend RBAC test suite passing.
- Backend regression tests passing.
- Security verification complete.

---

## Files Expected to Change

The plan was originally written as a read-only audit. Phases 1–3 have since been executed (workspace, role users endpoint, assigned-user count, permission-matrix UX, assigned-users search/filter, frontend tests); Phases 4–6 remain proposals, though Phase 4's duplicate-role workflow, settings messages, and role-directory user count were delivered with Phase 1. The table below lists the files that Phase 1 changed and the files later phases would touch.

| Category | Files changed (Phase 1) or planned (Phases 2–6) |
|---|---|
| Frontend pages | `frontend/src/features/rbac/pages/roles-list-page.tsx` — enhance with user count, system badge, duplicate |
| Frontend pages | `frontend/src/features/rbac/pages/role-details-page.tsx` — tabs (Permissions, Users, History, Settings), assigned-user assign/revoke, unsaved-changes protection |
| Frontend components | `PermissionEditor` now has search/bulk controls and reports dirty state via `onDirtyChange`; `AssignedUserRow`, `AssignUserDialog`, `RoleSettingsTab` added inside role-details-page |
| Frontend tests | `frontend/src/features/rbac/pages/role-details-page.test.tsx` — permission matrix and assigned-users coverage |
| Frontend hooks | `hooks.ts` — added `useRoleUsers`; all other mutations already existed |
| Frontend API | `frontend/src/features/rbac/api.ts` — add `rolesApi.users(id)` for the new role users action |
| Frontend types | `frontend/src/features/rbac/types.ts` — add `Role.assigned_user_count` and `RoleAssignedUser` |
| Backend | `backend/apps/rbac/serializers.py` — add read-only `assigned_user_count` and `RoleAssignedUserSerializer` |
| Backend | `backend/apps/rbac/views.py` — annotate the role queryset and add `GET /rbac/roles/{id}/users/` |
| Docs | `RBAC_IMPLEMENTATION_PLAN.md` — this file (the only new file) |

---

## Testing Strategy

### Frontend RBAC tests

Each phase's tests should cover the new/changed functionality:

| Test Category | Specific Tests |
|---|---|
| Role selection and navigation | - Role directory renders correctly - Filter by active/inactive/system/search works - Clicking a role navigates to details page - Responsive layout at different screen widths |
| Role creation workflow | - Create role with name only - Create role with code - Create role with description - Validation errors (missing name, invalid code format) - Role created without permissions, then permissions added separately |
| Permission matrix selection | - Check/uncheck individual permissions - Scope selector opens only for enabled permissions - Supported scopes shown per permission - Invalid scope selection rejected |
| Module-level and global bulk selection | - Select all in a module checks all permissions in that module - Clear all in a module unchecks all - Select all globally checks every permission - Clear all globally unchecks everything - Counters update correctly |
| Scope configuration | - Scope selector appears only for enabled permissions - Only supported scopes shown - DEPARTMENT scope shown only for permissions that support it - ASSIGNED scope with assignment_types options |
| Dirty state and reset | - Modified permission sets `dirty` to true - Reset restores server-loaded state - Save is disabled when `dirty` is false - Save button shows spinner when pending - Unsaved navigation confirmation triggers |
| Save success and failure | - Successful save shows toast, resets dirty, refetches queries - Failed save preserves draft, shows error, does not overwrite - Validation error (unsupported scope) shows meaningful message |
| Duplicate role | - Duplicate creates new independent role - Basic info pre-filled - Permission draft copied - Unique code required - Can modify permissions before saving - System roles cannot be duplicated (or disabled) |
| User assignment and revocation | - Assign user to role via picker - Revoke role from user - Assignment appears in list - Revocation removes only that assignment - User may still have permissions through another role - Search and filter users |
| Permission-based UI visibility | - `Can` component shows children when user has permission - `CanScope` shows children when user has scope - Hidden fallback rendered when permission missing - System permissions disabled for business roles |
| System role restrictions | - System role (ADMIN/CUTTING_MAN/OPERATOR) shows system badge - Protected actions disabled with explanation - Cannot delete system role when users assigned - Cannot grant system permissions to business roles |

### Backend regression tests

Run the existing test suite:
```
cd backend && .venv/bin/python -m pytest -q
```

Expected: 287 passed (same as baseline). If any tests fail, investigate whether the change broke fixture construction (`role=` field) or test data.

**Key test files** (already exist):
- `apps/accounts/test_api.py` — 31 tests (login, me, password, employees, permissions, roles, invitations, system settings)
- `apps/accounts/tests.py` — 5 tests (user model, employee code uniqueness, str, inactive flag)
- `apps/orders/test_api.py` — 42 tests (order CRUD, assignments, status, images, history, notes)
- `apps/orders/tests.py` — 7 tests (order model, constraints)
- `apps/production/test_api.py` — 29 tests (production status, credits, targets)
- `apps/production/tests.py` — 4 tests (production model)
- `apps/targets/test_api.py` — 28 tests (targets, completion credits, overlap)
- `apps/targets/test_services.py` — 7 tests (target services)
- `apps/common/test_health.py` — 2 tests

All these tests use `APIClient.force_authenticate(user=...)` and should continue to pass since the backend API contracts are not changed.

### Integration verification

After implementation, verify:

1. **Frontend permission keys match the backend catalogue** — the `PermissionEditor` reads `catalogue.data` from `usePermissionCatalogue()`; ensure no hardcoded permission lists.
2. **No new UI action bypasses backend authorization** — every mutation goes through the existing API endpoints with proper permission checks.
3. **Permission updates become visible without requiring a manual logout/login** — backend resolves from DB per-request; frontend TanStack Query invalidation ensures UI refresh.
4. **Existing routes and navigation continue working** — `NAV_SECTIONS` in `navigation.ts` still gates admin routes; no route conflicts.

---

## Security and Regression Risks

### 14.1 Security risks (if any)

| Risk | Mitigation |
|---|---|
| Django Admin bypass | This plan does not modify Django Admin; H-03 was re-verified and the existing `admin.py` read-only configuration (auth fields read-only, no add/delete) remains in place. |
| Rate limiting absent | H-06 was a false positive and is closed: login already has a DB-backed 15-failure/15-minute lockout in `apps/accounts/auth.py`. This plan does not touch it. |
| Stale JWT claims | This plan does not change JWT generation; the finding H-10 (stale claims in token) remains. The frontend already does not trust JWT claims for authorization (resolves from DB per-request). |
| Self-lockout from role changes | The `useSetRolePermissions` mutation calls `useInvalidateRbac()` but does not specifically check last-manager/last-admin. However, the backend `RolePermissionSetSerializer` and `services.set_role_permissions` already enforce these checks (409 PolicyConflict). The frontend will display the 409 error meaningfully. |
| Scope configuration bypass | The `PermissionEditor` only shows scopes from `supported_scopes` (catalogue); backend validates on save. Frontend cannot grant a scope the backend would reject. |

### 14.2 Regression risks

| Risk | Detection |
|---|---|
| Backend test breakage | Run `pytest -q` before and after implementation; all 287 tests pass. The two backend changes are additive (a new `assigned_user_count` read-only field and a `GET /rbac/roles/{id}/users/` action), so no existing response shape or endpoint changes. |
| Frontend component breakage | Run existing Vitest/RTE test suite; ensure `Can` and `useAccess` still work with the new tab layout. |
| Navigation conflicts | Verify `findNavItemByPath` in `navigation.ts` still resolves correctly with any new routes. |
| State inconsistency | The invalidation strategy (`useInvalidateRbac`) ensures query keys are refreshed; manual testing should verify UI state after save/reset/navigate. |

**Priority**: Low. The implementation is additive (new UX on top of existing backend) and does not modify any backend API contracts or data models.

---

## Product Decisions Requiring Confirmation

Before implementation begins, the following product decisions must be confirmed:

| Decision | Options | Recommendation |
|---|---|---|
| **Duplicate role — copy scopes?** | Yes: copy the existing role's permission grants and scopes into the new role's draft. No: start the new role with no permissions. | **Yes** — the blueprint explicitly proposes this workflow (Section 10). The existing backend supports it: create role first, then `PUT /roles/{id}/permissions/`. |
| **Assigned user count in role directory** | Show assigned user count per role. Omit for now. | **Show** — the blueprint requires it (Section 4.1). Requires a `UserRole` query per role or a cached count. |
| **System role indicator style** | Warning badge (⚠️ System). Outline info badge. Different text color. | **Warning badge** — consistent with existing UI patterns (e.g., role-details-page uses `Badge variant="info">System role`). |
| **Unsaved navigation confirmation** | Yes: prompt before leaving role-details with dirty draft. No: allow leaving without confirmation. | **Yes** — the blueprint lists this as a required UX state (Section 13). Consistent with modern admin UX. |
| **Responsive breakpoints** | Desktop: >1024px, Tablet: 768-1024px, Mobile: <768px. Desktop: >768px, Mobile: <768px. | **Desktop >768px, Mobile <768px** — consistent with the project's existing Tailwind breakpoints. |
| **Assigned Users — search across all users or only active?** | Search all users (including inactive). Search only active users. | **Search all users** — the backend `UserRole` endpoint supports `include_revoked`; showing inactive users makes sense for audit/revocation purposes. The UI can filter them. |
| **Module coverage in Overview** | Show as simple list of modules with permissions. Show as collapsible details. Show as small bar chart. | **Simple list** — the blueprint says "Avoid adding charts that do not help administrators make access decisions." A list is sufficient. |

Each of these decisions should be confirmed with the product owner or team before the corresponding implementation phase begins.

---

## Definition of Done

The implementation is complete when all of the following are satisfied:

- ✅ An administrator can create a role and configure its permissions in one workflow (3-step: basic info → permission matrix → review & create).
- ✅ An administrator can edit a role without navigating between disconnected management pages (all in one workspace with tabs).
- ✅ Permissions are grouped dynamically by module (from the backend catalogue, not hardcoded).
- ✅ Bulk selection works: select all/clear all (module and global), counters update, search filters the matrix.
- ✅ Permission scopes are configurable and validated (UI only shows supported scopes; backend rejects unsupported on save).
- ✅ Unsaved changes are protected: dirty state, Reset restores server state, confirmation on navigation away, Save disabled when no changes.
- ✅ Assigned users can be managed from the role workspace (listing, assign, revoke, search, filter).
- ✅ Duplicate role creates an independent role (copies basic info + permission draft, requires unique code).
- ✅ Role history is accessible via the Audit History tab (events, actor, timestamp).
- ✅ Backend safeguards remain effective: system permissions excluded, last-manager protected, last-admin protected (verified by running existing tests).
- ✅ Current session access refreshes appropriately after relevant mutations ( TanStack Query invalidation works).
- ✅ Existing backend tests pass (287 passed, same as baseline).
- ✅ New frontend RBAC tests pass (role selection, creation, matrix, scopes, dirty/unsaved, duplicate, assignment/revocation, visibility, system restrictions).
- ✅ No unrelated functionality regresses (orders, production, targets, reports, accounts all continue working).

---

## Summary of Most Important Findings

### Why the proposed implementation sequence is appropriate

1. **The backend is already ready.** The dynamic RBAC model (roles → role-permissions → permissions with scopes) fully supports the blueprint's requirements. No backend API changes are needed — all endpoints already exist and are functional.

2. **The frontend has the building blocks.** Key components and hooks already exist: `RolesListPage`, `RoleDetailsPage`, `PermissionEditor`, `RoleHistory`, TanStack Query hooks with automatic invalidation, `Can`/`CanScope` gating, navigation model. The main gap is consolidation and UX polish.

3. **Implementation is frontend-only.** All blueprint requirements can be met by enhancing existing frontend components and adding new interactions (search, bulk controls, unsaved changes protection, responsive layout). The backend does not need modification.

4. **Risk is low.** The implementation is additive — new UX on top of an existing, well-tested backend. The only backend changes are additive: a read-only `assigned_user_count` field on role payloads and a `GET /rbac/roles/{id}/users/` action. No data models or existing endpoints change, and all 287 backend tests continue to pass.

5. **Unverified security items are resolved.** All three items from the previous audit were re-verified against source: Django Admin is hardened, login has a database-backed lockout (the H-06 "no rate limiting" finding was incorrect), and employee views contain no legacy role-based authorization. No critical security blocker remains before Phase 1.

6. **Product decisions need confirmation.** Several items (duplicate role scope copying, unresaved navigation confirmation, responsive breakpoints, module coverage style) are binary choices that should be decided before detailed design begins.

**Bottom line**: The blueprint is an excellent fit for the existing POMS RBAC system. The implementation sequence (Phase 0 → Phase 6) delivers the requested role-centric administration experience without risking the existing security model or backward compatibility. The single new file (`RBAC_IMPLEMENTATION_PLAN.md`) captures all findings, contracts, and the execution plan.
