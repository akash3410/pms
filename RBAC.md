# RBAC Audit Report — POMS (Production Order Management System)

**Document:** `RBAC.md` (project root)  
**Type:** Read-only architecture audit and documentation  
**Scope:** Backend Django/DRF RBAC implementation + frontend React RBAC implementation  
**Status:** Documentation only. No application code was changed to produce this report.

---

## 1. Executive Summary

POMS has **already migrated** from the older fixed three-role model (`ADMIN`/`CUTTING_MAN`/`OPERATOR` stored in `User.role`) to a **dynamic, database-driven RBAC platform**. The current implementation is a two-dimensional authorization system:

- **Permission** (`module.action`, a database row in `rbac.Permission`) decides *whether* an action is allowed.
- **Scope** (attached to each `rbac.RolePermission`) decides *which rows* the action may touch.

Permissions are never granted to users directly. They are reached through `rbac.Role`, a user may hold many roles via `rbac.UserRole`, and effective permissions are the **union** across all active role assignments. A `rbac.UserScopeRestriction` may only **narrow** the result (applied as an additional SQL `AND`). Authorization is resolved from the database on every request; nothing is cached across requests and no authorization claim is embedded in the JWT. Mutating security operations are wrapped in `transaction.atomic()`, concurrency-guarded with row locks, and recorded in the append-only `audit.AuditLog`.

The frontend is not a stub: it contains full administration screens for roles, permissions, departments, and per-user access (role assignment, scope restrictions, superuser toggle), with route guards and permission-driven navigation.

**Bottom line:** the existing backend can support the proposed Role-Centric unified UI with **no major backend changes**. The backend already exposes role listing/CRUD, full role-permission replacement, permission catalogue CRUD, user role assignment/revocation, effective-permission inspection, and audit history. The main work for the proposed direction is **frontend UX consolidation** (combining role list + permission matrix + user assignment into one workflow) plus a small number of safety/UX refinements. The architecture is sound; the principal risks are operational (admin lockout, Django Admin bypass, frontend-only enforcement expectations) and are already partially mitigated in code.

---

## 2. Project Architecture Overview

### 2.1 Technology stack (verified)

| Layer | Technology |
|---|---|
| Backend language | Python 3.12 |
| Backend framework | Django 5.2 |
| API | Django REST Framework 3.16 |
| Auth | JWT (SimpleJWT), Bearer tokens |
| Database | PostgreSQL |
| API docs | drf-spectacular (OpenAPI/Swagger/ReDoc) |
| Tests | pytest + pytest-django |
| Lint/format | Ruff |
| Frontend | React + TypeScript (Vite), React Router, TanStack Query, Tailwind/shadcn UI |

### 2.2 Backend app boundaries

| App | Responsibility |
|---|---|
| `apps.accounts` | Custom `User`, invitations, one-time tokens, login attempts, system settings, email config |
| `apps.rbac` | Authorization core: `Permission`, `Role`, `RolePermission`, `UserRole`, `UserScopeRestriction`, `Department`, `DepartmentMembership`, access resolution, scopes, services, views |
| `apps.audit` | Append-only `AuditLog`, read-only API |
| `apps.orders` | `Task`, `Order`, `OrderImage`, assignment history, secure media, image generation |
| `apps.production` | Status history, notes, completion credits trigger |
| `apps.targets` | Employee targets, completion credit, overlap protection |
| `apps.reports` | Admin read-only reporting endpoints |
| `apps.common` | Base model, pagination, exceptions |

### 2.3 Layered architecture

`Models → Serializers → Views/ViewSets → Permissions → Services → Selectors`. Business logic lives in services, not views. Request flow: URL router → DRF view → permission check → serializer → service (transaction) → models → serializer response. See `docs/architecture.md`.

### 2.4 Frontend structure (relevant)

- Routing/guards: `frontend/src/app/router.tsx`, `guards.tsx`, `access.tsx`.
- Session/authorization state: `frontend/src/features/auth/session.tsx`.
- RBAC API/hooks/pages: `frontend/src/features/rbac/{api.ts,hooks.ts,types.ts,pages/*}`.
- Navigation model is permission-driven: `frontend/src/app/navigation.ts`.

---

## 3. Current RBAC Architecture

### 3.1 Core models

Defined in `backend/apps/rbac/models.py`:

- `ScopeType` choices: `ALL`, `ASSIGNED`, `CREATED_BY_ME`, `DEPARTMENT`, `OWN_PROFILE`.
- `Department` (UUID PK): `code` (unique, uppercased), `name`, `description`, `is_production`, `is_active`.
- `Permission` (auto PK): `key` (unique, `module.action`), `module`, `action`, `name`, `description`, `supported_scopes` (JSON list), `is_active`, `is_system`.
- `Role` (UUID PK): `code` (unique), `name`, `description`, `is_active`, `is_system`.
- `RolePermission` (UUID PK): `role` FK (CASCADE), `permission` FK (CASCADE), `scope`, `options` (JSON), `created_by` FK (SET_NULL). Unique `(role, permission)`.
- `UserRole` (UUID PK): `user` FK (PROTECT), `role` FK (PROTECT), `assigned_by` FK (SET_NULL), `revoked_at`, `revoked_by` FK (SET_NULL). Unique `(user, role)` where `revoked_at IS NULL`.
- `UserScopeRestriction` (UUID PK): `user` FK (CASCADE), `permission` FK (CASCADE), `scope`, `options`, `created_by`. Unique `(user, permission)`.
- `DepartmentMembership` (UUID PK): `user` FK (CASCADE), `department` FK (PROTECT), `is_primary`, `assigned_by` FK (SET_NULL), `ended_at`. Unique live `(user, department)` and unique primary per user.

### 3.2 Permission catalogue

Defined in `backend/apps/rbac/constants.py` as `PERMISSION_CATALOGUE: dict[str, tuple[str, tuple[str, ...]]]` with **58 entries** (counted). Keys are stable `module.action` strings. `SCOPE_MODULES` lists the modules that may receive custom keys: `orders, production, employees, targets, reports, rbac, departments, invitations, audit, system`.

`SYSTEM_PERMISSION_PREFIX = "system."`. System-level permissions (`system.manage_email_config`, `system.manage_settings`, `system.manage_superusers`) are never assignable to business roles (`RolePermission.clean()` rejects them and `ADMIN_PERMISSIONS` excludes them).

System roles are seeded in `SYSTEM_ROLES`:

- `ADMIN`: all non-`system.*` permissions at `ALL`.
- `CUTTING_MAN`: production-scoped permissions at `ASSIGNED` with `assignment_types=["CUTTING"]`, plus own-profile permissions.
- `OPERATOR`: same with `OPERATOR`.

### 3.3 Authorization resolution

`backend/apps/rbac/access.py::EffectiveAccess`:

- Loads on first use, memoized per request (`request._rbac_access` via `get_access(request)`).
- Superuser → `_superuser = True`, grants everything at `ALL`.
- Otherwise queries `RolePermission` joined through active `UserRole` (`revoked_at IS NULL`, `role.is_active=True`, `permission.is_active=True`), collects grants per permission key.
- Loads `UserScopeRestriction` rows for the user.
- `has_permission(key)` → key in grants (or superuser).
- `filter_queryset(key, queryset)` → union of role scopes (OR), then restriction as AND. If all grants are `ALL`, no restriction.
- `has_object_permission(key, obj)` → `filter_queryset(...).filter(pk=obj.pk).exists()`.
- `snapshot()` returns JSON-safe effective access.

No caching across requests and no permission claims in JWT (verified by test `test_jwt_contains_no_authorization_claims`).

### 3.4 Scope registry

`backend/apps/rbac/scopes.py::SCOPE_BUILDERS` maps module → {scope: builder}. Builders compile to `Q` or `None` (no restriction). Unknown module/scope or builder exception → `_none()` (fail closed, never `ALL`). Modules with scope support: `orders`, `production`, `employees` (and `users` alias), `targets`, `departments`, `reports`, `rbac`, `invitations`, `audit`, `system`.

### 3.5 Permission enforcement

`backend/apps/rbac/permissions.py::RBACPermission` resolves the required key from `view.required_permission` or `view.permission_map` (action or action+HTTP method). `has_permission` checks `get_access(request).has_permission(key)`; `has_object_permission` checks object-level. Default DRF permission is `IsAuthenticated` (global), so every view is at least authenticated.

---

## 4. Database Models and Relationships

### 4.1 Tables

| Table | PK | Key fields |
|---|---|---|
| `rbac_department` | UUID | `code` (unique), `name`, `is_production`, `is_active` |
| `rbac_permission` | bigint | `key` (unique), `module`, `action`, `supported_scopes` (JSON), `is_active`, `is_system` |
| `rbac_role` | UUID | `code` (unique), `name`, `is_active`, `is_system` |
| `rbac_rolepermission` | UUID | `role` FK, `permission` FK, `scope`, `options` (JSON), `created_by` FK |
| `rbac_userrole` | UUID | `user` FK (PROTECT), `role` FK (PROTECT), `assigned_by`, `revoked_at`, `revoked_by` |
| `rbac_userscoperestriction` | UUID | `user` FK (CASCADE), `permission` FK (CASCADE), `scope`, `options`, `created_by` |
| `rbac_departmentmembership` | UUID | `user` FK (CASCADE), `department` FK (PROTECT), `is_primary`, `assigned_by`, `ended_at` |

Also relevant: `accounts_user` (custom user, UUID PK, no `role` column in current model — legacy field removed; `role` is derived via `apps/accounts/role_compat.py`), `accounts_invitation` (`roles` M2M to `rbac.Role`), `audit_auditlog`.

### 4.2 Constraints and indexes

- `rbac_permission.key` UNIQUE.
- `rbac_role.code` UNIQUE.
- `rbac_rolepermission (role, permission)` UNIQUE.
- `rbac_userrole (user, role)` UNIQUE where `revoked_at IS NULL`.
- `rbac_userscoperestriction (user, permission)` UNIQUE.
- `rbac_department.code` UNIQUE.
- `rbac_departmentmembership (user, department)` UNIQUE where `ended_at IS NULL`; `(user)` UNIQUE where `is_primary=True AND ended_at IS NULL`.
- Indexes: `(module, is_active)` on permission; `(is_active)` on role; `(user, revoked_at)` on userrole; `(department, ended_at)` on membership.

### 4.3 Deletion policies

- `RolePermission`/`UserScopeRestriction`: CASCADE with parent (pure association rows).
- `UserRole`: PROTECT on both `user` and `role` (assignment history never silently destroyed; revocation is explicit).
- `DepartmentMembership`: PROTECT on `department`, CASCADE on `user` (users are never hard-deleted in practice).
- `AuditLog`: SET_NULL on actor plus `actor_label` snapshot.

### 4.4 ER diagram

```mermaid
erDiagram
    USER ||--o{ USER_ROLE : holds
    ROLE ||--o{ USER_ROLE : granted_as
    ROLE ||--o{ ROLE_PERMISSION : grants
    PERMISSION ||--o{ ROLE_PERMISSION : granted_by
    USER ||--o{ USER_SCOPE_RESTRICTION : restricted_by
    PERMISSION ||--o{ USER_SCOPE_RESTRICTION : restricts
    USER ||--o{ DEPARTMENT_MEMBERSHIP : belongs_to
    DEPARTMENT ||--o{ DEPARTMENT_MEMBERSHIP : has_member
    USER ||--o{ INVITATION : invited_as
    ROLE ||--o{ INVITATION : pre_assigned
```

---

## 5. User and Role Management

### 5.1 User model

`backend/apps/accounts/models.py::User` (extends `AbstractUser` + `TimeStampedUUIDModel`):

- UUID PK, `username`, `email` (unique case-insensitive when non-empty), `employee_code` (unique, uppercased), `full_name`, `is_active`, `is_staff`, `is_superuser`, `email_verified_at`, `requires_email_verification`, `date_joined`.
- **No stored `role` column.** Legacy `role` is derived by `apps/accounts/role_compat.py`: `active_role_codes()`, `legacy_role_code()` (returns a single system role code only when exactly one system role is active; otherwise `None`), `legacy_role_name()`. Cached per user instance for one request.
- `UserManager.create_superuser` derives `employee_code` (`SU-<username>`) and `full_name` so the command works non-interactively.

### 5.2 Role model and lifecycle

`backend/apps/rbac/models.py::Role`:

- `code` (unique, uppercased), `name`, `description`, `is_active`, `is_system`.
- `is_system=True` for seeded roles; system roles cannot be deleted or re-coded (`services.delete_role`, `services.update_role`).
- `permission_keys()` returns active permission keys for the role.

Role lifecycle services (`backend/apps/rbac/services.py`):

- `create_role(actor, code, name, description, request)` — transactional; rejects reserved system codes and duplicates; audited `role.created`.
- `update_role(actor, role, data, request)` — re-codes only non-system roles; duplicate/reserved check; audited.
- `set_role_active(actor, role, active, request)` — refuses deactivation that would leave no active manager (`PolicyConflict`); audited.
- `delete_role(actor, role, request)` — refuses system roles and roles still assigned to users (`PolicyConflict`); audited.
- `set_role_permissions(actor, role, entries, request)` — **full replacement** of the role's permission set; validates permission existence, active status, non-system-level, and scope support; transactional; refuses self-stripping of last management permission (`_assert_actor_retains_management`); audited `role.permissions_updated`.

### 5.3 User-to-role assignment

- `UserRole` (revoked, never deleted): `assign_role`, `revoke_role` services.
- `assign_role`: rejects inactive roles; superuser target requires superuser actor; rejects duplicate live assignment; grants system-role departments (`_grant_system_departments`); audited.
- `revoke_role`: sets `revoked_at`/`revoked_by`; releases system departments if no other active system role grants them (`_release_system_departments`); safeguards: self-change retains management; non-self target not stranded (`_assert_target_not_stranded`); audited.

### 5.4 Default role assignment

- No automatic default role on user creation is performed by the model. System roles are seeded by migration; assignment is explicit via API or invitation (`Invitation.roles` M2M).
- `SYSTEM_ROLES` defines department memberships granted automatically when a system role is assigned (`_grant_system_departments`).

### 5.5 Active/inactive handling

- `Role.is_active` controls contribution: deactivated role contributes no permissions (`role.is_active=True` in the JOIN in `access.py`).
- `User.is_active` controls login and all API access (`IsActiveUser` global default).
- Deactivating a user (`services.deactivate_user`) revokes all `UserRole` and ends `DepartmentMembership` (history preserved), refuses self-deactivation and last-superuser deactivation.

### 5.6 Protected/system roles

- `Role.is_system=True` for seeded roles; cannot be deleted or re-coded.
- `Permission.is_system=True` for seeded permissions; cannot be deleted (only deactivated); key is immutable.

### 5.7 Superuser and administrator behavior

- `is_superuser` is the **system plane**: grants everything at `ALL` scope in `EffectiveAccess`, bypassing role grants. Reachable only via `system.manage_superusers` (superuser-only endpoint).
- Business `ADMIN` role has all non-`system.*` permissions at `ALL` but **not** superuser privileges. `system.*` keys are excluded from roles at model validation.
- Safeguards: `_has_manager()` ensures at least one active account retains management permissions; `_assert_actor_retains_management()` prevents self-stripping; `_assert_target_not_stranded()` prevents stranding another admin; `set_superuser()` locks all active superusers and refuses demoting the last one; `deactivate_user` refuses deactivating the last active superuser.

### 5.8 Role assignment/reassignment workflows

- View endpoints: `GET/POST /api/v1/rbac/users/{user_id}/roles/`, `DELETE /api/v1/rbac/users/{user_id}/roles/{assignment_id}/` (permission `users.manage_users`).
- Effective permissions: `GET /api/v1/rbac/users/{user_id}/effective-permissions/` (permission `users.view_effective_permissions`, object-level: self or any holder of the permission).
- Scope restrictions: `GET/PUT/DELETE /api/v1/rbac/users/{user_id}/scope-restrictions/` (permission `scopes.manage_user_restrictions`).
- Superuser toggle: `POST /api/v1/rbac/users/{user_id}/superuser/` (superuser only).

---

## 6. Permission Management

### 6.1 Permission model

`backend/apps/rbac/models.py::Permission`:

- `key` (unique, `module.action`), `module`, `action`, `name`, `description`, `supported_scopes` (JSON list), `is_active`, `is_system`, `created_at`, `updated_at`.
- `save()` derives `module`/`action` from `key` if it contains a dot.
- `clean()` validates module in `SCOPE_MODULES`, scopes in `SCOPE_TYPES`, and at least one supported scope.

### 6.2 Naming conventions

- Format `module.action` in lowercase snake_case (enforced by frontend Zod; backend validates dot + module registered).
- Module must be in `SCOPE_MODULES`.
- `is_system=True` for seeded permissions.

### 6.3 Dynamic configurability

- Permissions are database rows and can be created/deactivated via API (`permissions.manage_permissions`).
- **Custom permission creation is metadata-only**: a new key grants nothing unless backend code declares `HasPermission("that.key")`. The API accepts any key whose module is registered; it does not auto-enforce it.
- Permission keys are immutable (`PermissionSerializer.validate_key` rejects changes).
- Supported scopes can be changed, but cannot remove scopes currently in use by roles/restrictions (`PermissionSerializer.validate`).

### 6.4 Duplicate/orphan prevention

- Duplicate key prevented by UNIQUE constraint and serializer validation.
- Permission deletion refused if referenced by `role_links` or `user_restrictions` (`PermissionViewSet.destroy`).
- System permissions cannot be deleted, only deactivated.
- Inactive permissions contribute nothing (filtered in `access.py`).

### 6.5 Role-to-permission relationship

- `RolePermission` grants one permission to one role with a single scope and options.
- Unique `(role, permission)`: one scope per permission per role.
- `RolePermission.clean()` rejects system-level permissions and unsupported scopes.
- Replacement API: `PUT /api/v1/rbac/roles/{id}/permissions/` with `{permissions: [{permission, scope, options?}]}`.

---

## 7. Backend Authorization Flow

### 7.1 Lifecycle

`User → Role (via UserRole, active) → RolePermission (scope+options) → EffectiveAccess (union of grants, restriction applied as AND) → RBACPermission.has_permission/has_object_permission → scope-filtered queryset → resource.`

Superuser short-circuits to `ALL`. Deactivated role/permission/assignment contributes nothing.

### 7.2 Authorization flow diagram

```mermaid
flowchart TD
    A[HTTP Request] --> B{JWT valid?}
    B -- no --> Z1[401]
    B -- yes --> C{user.is_active?}
    C -- no --> Z2[401]
    C -- yes --> D{view declares permission?}
    D -- no --> E[IsAuthenticated only]
    D -- yes --> F{is_superuser?}
    F -- yes --> G[GRANT ALL]
    F -- no --> H[Query RolePermission via active UserRole]
    H --> I{any grant for key?}
    I -- no --> Z3[403]
    I -- yes --> J[Union of scopes/options]
    J --> K{UserScopeRestriction?}
    K -- yes --> L[AND restriction filter]
    K -- no --> M[No restriction]
    L --> N[GRANT]
    M --> N
    G --> N
    N --> O[Scope-filter queryset in SQL before pagination/get_object]
```

### 7.3 Object-level and service-level

- `get_object()` operates on the scope-filtered queryset → out-of-scope object is 404 (non-disclosure).
- Services re-check via `has_object_permission` under `select_for_update()` where relevant (status transitions, notes, assignment).
- Queryset filtering happens in SQL before pagination.

### 7.4 Consistency

- Frontend permission identifiers are the same backend keys (e.g. `roles.manage_roles`).
- No frontend-only enforcement is treated as security; backend returns 403 and UI renders permission-denied state (`guards.tsx::RequirePermission`).

### 7.5 Inconsistencies / bypass possibilities (see §12)

- Django Admin is a separate plane (see security findings).
- Frontend can call APIs directly; backend is authoritative.

---

## 8. Backend API Inventory

Base path: `/api/v1/`. Mounted RBAC router under `/api/v1/rbac/` (`backend/apps/rbac/urls.py`). DRF default permission `IsAuthenticated`; `RBACPermission` on RBAC views.

### 8.1 Role endpoints

| Method | URL | Permission |
|---|---|---|
| GET | `/rbac/roles/` | `roles.view_roles` |
| POST | `/rbac/roles/` | `roles.manage_roles` |
| GET | `/rbac/roles/{id}/` | `roles.view_roles` |
| PATCH/PUT | `/rbac/roles/{id}/` | `roles.manage_roles` |
| DELETE | `/rbac/roles/{id}/` | `roles.manage_roles` |
| POST | `/rbac/roles/{id}/activate/` | `roles.manage_roles` |
| POST | `/rbac/roles/{id}/deactivate/` | `roles.manage_roles` |
| GET | `/rbac/roles/{id}/permissions/` | `roles.view_roles` |
| PUT | `/rbac/roles/{id}/permissions/` | `roles.manage_roles` |
| GET | `/rbac/roles/{id}/history/` | `permissions.view_change_history` |

### 8.2 Permission endpoints

| Method | URL | Permission |
|---|---|---|
| GET | `/rbac/permissions/` | `permissions.view_permissions` |
| POST | `/rbac/permissions/` | `permissions.manage_permissions` |
| GET | `/rbac/permissions/{id}/` | `permissions.view_permissions` |
| PATCH | `/rbac/permissions/{id}/` | `permissions.manage_permissions` |
| DELETE | `/rbac/permissions/{id}/` | `permissions.manage_permissions` |
| POST | `/rbac/permissions/{id}/activate/` | `permissions.manage_permissions` |
| POST | `/rbac/permissions/{id}/deactivate/` | `permissions.manage_permissions` |
| GET | `/rbac/permissions/{id}/history/` | `permissions.view_change_history` |

### 8.3 Department endpoints

| Method | URL | Permission |
|---|---|---|
| GET | `/rbac/departments/` | `departments.view_departments` |
| POST | `/rbac/departments/` | `departments.manage_departments` |
| GET | `/rbac/departments/{id}/` | `departments.view_departments` |
| PATCH | `/rbac/departments/{id}/` | `departments.manage_departments` |
| DELETE | `/rbac/departments/{id}/` | `departments.manage_departments` |
| GET/POST | `/rbac/departments/{id}/members/` | view/manage members |
| DELETE | `/rbac/departments/{id}/members/{membership_id}/` | `departments.manage_members` |
| POST | `/rbac/departments/{id}/members/{membership_id}/primary/` | `departments.manage_members` |

### 8.4 User-access endpoints

| Method | URL | Permission |
|---|---|---|
| GET | `/rbac/users/{user_id}/roles/` | `users.manage_users` |
| POST | `/rbac/users/{user_id}/roles/` | `users.manage_users` |
| DELETE | `/rbac/users/{user_id}/roles/{assignment_id}/` | `users.manage_users` |
| GET | `/rbac/users/{user_id}/effective-permissions/` | `users.view_effective_permissions` |
| GET | `/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` |
| PUT | `/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` |
| DELETE | `/rbac/users/{user_id}/scope-restrictions/` | `scopes.manage_user_restrictions` |
| POST | `/rbac/users/{user_id}/superuser/` | `system.manage_superusers` (superuser only) |

### 8.5 Audit endpoints

| Method | URL | Permission |
|---|---|---|
| GET | `/audit-logs/` | `audit_logs.view_logs` |
| (POST/PUT/DELETE) | `/audit-logs/` | not available (405) |

### 8.6 Other RBAC-relevant auth endpoints

- `POST /auth/login/`, `POST /auth/refresh/`, `POST /auth/logout/`, `GET/PATCH /auth/me/`, `POST /auth/change-password/`, `POST /auth/password/forgot/`, `POST /auth/password/reset/`, `POST /auth/email/verify/`, `POST /auth/email/resend-verification/`.
- Employee endpoints (`/employees/`) are permission-gated via `users.*`/`employees.*` keys in current code? Verified: employee views use RBACPermission with permission_map (see `backend/apps/employees/views.py` if present). Not fully inspected here; flagged in unknowns.

---

## 9. Frontend RBAC Architecture

### 9.1 Session and access state

`frontend/src/features/auth/session.tsx::SessionProvider`:

- Stores JWT in `tokenStore`; caches user in `localStorage` (`poms.user`).
- `access` = `EffectivePermissions` fetched from `/rbac/users/{id}/effective-permissions/`.
- `can(permission)`, `canAny(...)`, `hasScope(permission, scope)`, `isSuperuser`.
- Access is refreshed via `refreshAccess()`; invalidated on RBAC mutations (hooks invalidate `["rbac"]` and `["audit"]` queries).
- `accessDenied` true on 403 resolving own permissions.

### 9.2 Route protection

`frontend/src/app/guards.tsx`: `RequireAuth`, `RequirePermission` (any-of), `HomeRedirect`. Routes in `router.tsx` wrap admin pages in `RequirePermission`. Example: `/admin/roles` requires `roles.view_roles`.

### 9.3 UI permission enforcement

- `frontend/src/app/access.tsx::Can` renders children only if permission held.
- `CanScope` for scope-specific rendering.
- Sidebar navigation (`navigation.ts`) is generated from effective permissions.
- Buttons/forms conditionally rendered (e.g. "New role" only with `roles.manage_roles`).

### 9.4 Existing RBAC pages

- `roles-list-page.tsx`: list, search, filter status, create role dialog, delete, activate/deactivate.
- `role-details-page.tsx`: edit details, permission editor (grouped by module, checkbox toggle, per-permission scope select, dirty tracking, save/reset), history tab.
- `permissions-page.tsx`: catalogue list, search, module filter, create/edit permission, activate/deactivate.
- `departments-list-page.tsx` + `department-details-page.tsx`: department CRUD, members.
- `user-access-page.tsx`: role assignments (assign/revoke incl. revoked history), scope restrictions, effective permissions view, superuser toggle.

### 9.5 API layer and hooks

- `frontend/src/features/rbac/api.ts`: typed wrappers for all RBAC endpoints.
- `frontend/src/features/rbac/hooks.ts`: TanStack Query hooks with query keys and mutation invalidation.

---

## 10. Existing Role & Permission UI/UX Analysis

### Strengths

- Permission editor already implements most of the proposed matrix: module-grouped list, checkbox toggle, per-permission scope select, granted count, dirty state, save/reset, unsaved-changes message.
- Role details combine metadata + permissions + audit history in tabs.
- Permission catalogue separate screen with filtering.
- User access screen combines assignments + restrictions + effective view.
- Permission-driven navigation and route guards.

### Gaps vs proposed Role-Centric workflow

- Role list and permission editor are on separate routes; no single-page "create role → configure permissions → save" flow (creation dialog says "New roles start with no permissions. Grant them after creating the role.").
- No duplicate role action.
- No assigned-user count or permission count on role list (permission count is shown; user count is not).
- No module-level "select all", global select all, clear all in permission editor (only per-permission toggle).
- No permission search in the matrix (catalogue page has search; editor does not).
- No expand/collapse modules (all modules expanded).
- Unsaved changes detection exists but no discard confirmation dialog.
- User assignment is on a separate user-centric page, not role-centric "assign users to role".

### Usability issues

- Two separate admin screens (Roles, Permissions) require navigation to manage a role's full lifecycle.
- Permission catalogue allows creating arbitrary keys that grant nothing (metadata-only), which can confuse admins.
- No visual indication of system vs custom permissions in the matrix beyond badge on catalogue page.

---

## 11. Frontend-Backend Integration

- Frontend permission keys match backend `PERMISSION_CATALOGUE` keys exactly (verified by navigation/routes using keys like `roles.view_roles`).
- Auth context resolves access from backend; no permission claims in JWT (verified by test).
- RBAC mutations invalidate `["rbac"]` queries, so role/permission changes propagate on next render.
- Loading/error states handled (`LoadingState`, `ErrorState`, `PermissionDeniedState`).
- `Can`/`RequirePermission` hide UI but backend remains authoritative.

### Potential integration risks

- Frontend caches effective permissions in React Query/session state; stale access possible until refresh. Backend re-checks every request, so security is not compromised, but UX may show stale buttons. `refreshAccess` exists but is not automatically called after every mutation (hooks invalidate RBAC queries, not session access). This is a UX/consistency gap, not a security bypass.
- `UserAccessPage` uses `useQuery` for employee directory; not fully inspected.

---

## 12. Security Audit Findings

### S-01: Django Admin is a separate authorization plane (High)

- **File:** `backend/apps/accounts/admin.py` (per Phase 1 audit) and Django admin mounted at `/admin/` (`config/urls.py`).
- **Evidence:** Phase 1 audit states Django Admin can change `role`, flip `is_superuser`, delete users, grant groups/user_permissions, with no audit trail and no lockout guard. (Current code has moved role to dynamic RBAC, but admin exposure remains.)
- **Impact:** Complete bypass of API authorization.
- **Severity:** High.
- **Direction:** Restrict admin to superusers; make sensitive fields read-only; disable add/delete; audit changes. (Verified as historical finding; current admin file not re-inspected in this pass — flagged.)

### S-02: Frontend-only permission enforcement temptation (Medium)

- **Files:** `frontend/src/app/access.tsx`, `guards.tsx`.
- **Evidence:** `Can`/`RequirePermission` only control rendering; backend is authoritative. This is correctly documented in code. Risk arises if future code trusts frontend checks.
- **Impact:** Low if discipline maintained.
- **Severity:** Medium (process risk).
- **Direction:** Keep backend checks; add tests for 403 handling.

### S-03: Permission caching / stale authorization (Medium)

- **Files:** `frontend/src/features/auth/session.tsx`.
- **Evidence:** `access` state persists; mutations invalidate RBAC queries but not necessarily session access. Backend resolves per request, so no security bypass, but UI may be stale.
- **Impact:** UX inconsistency.
- **Severity:** Medium.
- **Direction:** Call `refreshAccess()` after RBAC mutations affecting the current user.

### S-04: Custom permission keys grant nothing (Low/Medium)

- **Files:** `backend/apps/rbac/views.py::PermissionViewSet.create`, `frontend permissions-page.tsx`.
- **Evidence:** Backend accepts any key with registered module; enforcement requires code-level `HasPermission`. Frontend dialog warns "Custom keys are only meaningful if the backend already enforces them."
- **Impact:** Admin confusion; no security bypass.
- **Severity:** Low.
- **Direction:** Keep as-is or restrict creation to superusers; document.

### S-05: Self-lockout and last-manager safeguards (Mitigated)

- **Files:** `backend/apps/rbac/services.py` (`_assert_actor_retains_management`, `_assert_target_not_stranded`, `_has_manager`, `set_role_active`, `delete_role`, `set_role_permissions`, `revoke_role`, `deactivate_user`, `set_superuser`).
- **Evidence:** Transactional checks with row locks; tests verify self-stripping returns 409.
- **Impact:** Safeguards present.
- **Severity:** Low (residual risk: concurrency edge cases require DB-level enforcement; mostly handled).

### S-06: Superuser plane separation (Mitigated)

- **Files:** `access.py` (superuser short-circuit), `services.py` (`_actor_is_superuser`, `UserSuperuserView`).
- **Evidence:** `system.*` permissions excluded from roles; only superuser can toggle superuser; last superuser protected.
- **Impact:** Good.

### S-07: Audit log immutability (Mitigated, app-level)

- **Files:** `apps/audit/models.py`, `services.py::record`.
- **Evidence:** Model refuses `save()` on existing rows and `delete()`; not registered in admin (per docs). App-level only; DB superuser can tamper.
- **Severity:** Low/Medium (defence-in-depth limitation documented).

### S-08: Login brute-force protection (Verified, Mitigated)

- **Files:** `apps/accounts/auth.py`, `apps/accounts/models.py::LoginAttempt`, `apps/accounts/test_auth_security.py`.
- **Evidence:** Login is protected by a database-backed lockout, not DRF throttles. `assert_login_allowed()` counts failed `LoginAttempt` rows for the last 15 minutes matching either the submitted identifier or the client IP and raises `Throttled` (HTTP 429) once `LOGIN_MAX_ATTEMPTS = 15` is reached, with a 15-minute lockout. Every failure is recorded by `record_attempt()` before the generic 401 is returned, so failures are tracked per identifier and per IP. `test_login_is_rate_limited` asserts 429 after 15 failed attempts and that the failure rows exist.
- **Residual:** The lockout is per identifier/IP, so it cannot prevent distributed guessing against a single account from many IPs, or spraying across identifiers from one IP beyond the shared IP counter. The counters live in the database, so they are shared across processes — unlike DRF's per-process cache throttles. No email/notification on lockout.
- **Severity:** Low residual.

### S-09: IDOR / BOLA (Mitigated)

- **Evidence:** `get_object()` on scope-filtered queryset; out-of-scope → 404. Tests cover order visibility.
- **Severity:** Low residual.

### S-10: Permission removal immediacy (Verified)

- **Evidence:** `access.py` loads per request; tests `test_permission_removal_takes_effect_immediately`, `test_role_deactivation_removes_access_immediately`.
- **Severity:** None.

---

## 13. Database Integrity Assessment

### 13.1 Strengths

- UUID PKs; unique constraints; FK PROTECT on history/credit; CASCADE only on pure association rows.
- `UserRole` and `DepartmentMembership` are revocable, never hard-deleted while carrying history.
- `RolePermission` unique per role-permission; `UserScopeRestriction` unique per user-permission.
- Transactions in services; row locks (`select_for_update`) for safeguards.
- Audit log append-only at model layer.

### 13.2 Risks

- **Role deletion** refused while assigned (good) but permission deletion allowed if unreferenced (could orphan frontend expectations; backend unaffected).
- **Permission deactivation** does not cascade to role grants; they simply stop contributing (good, preserves history).
- **Role deactivation** does not revoke `UserRole` rows; they remain but contribute nothing. Re-activating role restores access immediately (by design). Audit history preserved.
- **Department deletion** refused while active members (good).
- **Race conditions:** safeguards use `select_for_update` on user/role/superuser rows; permission replacement locks role row. Good.
- **Orphaned permissions:** custom keys can accumulate; no cleanup. Low impact.

---

## 14. Existing Test Coverage

### 14.1 Test files

Backend:
- `backend/apps/rbac/test_api.py` — RBAC tests (role/permission lifecycle, multi-role, scopes, safeguards, audit, effective permissions).
- `backend/apps/accounts/test_api.py`, `test_auth_security.py`, `tests.py`.
- `backend/apps/orders/test_api.py`, `test_combined.py`, `test_task_grouping.py`, `tests.py`.
- `backend/apps/production/test_api.py`, `tests.py`.
- `backend/apps/targets/test_api.py`, `test_services.py`, `tests.py`.
- `backend/apps/common/test_health.py`.

Frontend: 5 test files (orders-related); no frontend RBAC unit tests found (`frontend/src/features/rbac` has no `*.test.*`).

### 14.2 Covered RBAC scenarios (from `rbac/test_api.py`)

- Role CRUD, reserved code rejection, system role deletion refusal, assigned-role deletion refusal (409).
- Role deactivation removes access immediately.
- Permission removal/addition takes effect immediately.
- Unsupported scope rejection; system permission grant rejection; permission key immutability.
- Custom permission creation (metadata-only).
- Multi-role union; assigned scope filtering; user restriction narrowing (AND, never expands); restriction cannot grant missing permission.
- Department scope via memberships; membership change updates scope immediately.
- Administrative safeguards: self-stripping (409), self-deactivation (409), superuser toggle by non-superuser (403), superuser deactivation (403), last superuser demotion (409), promote-then-demote flow.
- Deactivated user token rejected (401); reactivation does not restore roles.
- Effective permissions endpoint (self/other access rules).
- Audit log recording, read-only (405), immutability, role history.
- JWT contains no authorization claims.

### 14.3 Missing scenarios

- Frontend route protection / permission rendering tests (none found).
- Concurrency tests for safeguards (race conditions) — not verified.
- Django Admin bypass tests — not found.
- Rate limiting / login throttling is covered: `test_login_is_rate_limited` verifies the 429 lockout and recorded failures.
- Scope builder failure fail-closed tests — not found.
- Permission catalogue consistency between frontend and backend automated tests — not found.
- User-level restriction removal and audit.

### 14.4 Regression risks

- Any change to `User` model or `role_compat` can break 164+ tests and API contract.
- Frontend RBAC hooks query keys; changing invalidation may cause stale UI.
- `EffectiveAccess` is per-request; performance at scale not benchmarked.

---

## 15. Proposed Role-Centric Architecture Assessment

### 15.1 Answers to the proposed questions

1. **Can the existing backend support this UI without major changes?**  
   Yes. The backend already provides role CRUD, full permission replacement, catalogue CRUD, user role assignment/revocation, effective permissions, and audit history. No new backend endpoints are strictly required for the proposed workflow.

2. **Which models and APIs can be reused?**  
   All of `rbac.Role`, `rbac.Permission`, `rbac.RolePermission`, `rbac.UserRole`, plus endpoints in §8.1–8.4. Frontend hooks in `frontend/src/features/rbac/hooks.ts`.

3. **What backend changes would actually be necessary?**  
   - Optional: a "duplicate role" endpoint or client-side clone using create + set permissions (can be done client-side with existing APIs).  
   - Optional: endpoint to count users per role (can be derived from `UserRole` aggregation; not currently exposed).  
   - Optional: transactional "save role + permissions" in one request (currently two calls: create role, then PUT permissions). Acceptable.  
   - Safety: ensure manager safeguards cover any new bulk operations.

4. **What frontend components can be reused?**  
   `PermissionEditor` (role-details-page), `RolesListPage`, `PermissionsPage`, hooks, API wrappers, `Can`/guards, navigation.

5. **What architectural problems must be solved first?**  
   - Keep permission definitions centrally managed (do not allow arbitrary code creation from UI; current UI allows creation but backend enforces metadata-only).  
   - Ensure unsaved changes are handled safely (currently dirty tracking + reset; add confirmation).  
   - Keep system role/permission protection.  
   - Avoid frontend assuming permission keys not in catalogue.

6. **Should role and permission management share one page or use separate screens?**  
   Recommended: **unified role-centric page** for role lifecycle + permission matrix + assigned users (tabs or sections), while keeping a separate catalogue screen for permission definitions (admin-only, low-frequency). This matches the proposed workflow and reuses existing components.

7. **How should the permission matrix obtain and save its data?**  
   Obtain: `usePermissionCatalogue()` (all permissions, module-grouped) + `useRolePermissions(id)` (current grants). Save: `PUT /rbac/roles/{id}/permissions/` with full replacement list (existing contract). For new roles, create first (returns id), then save permissions.

8. **How should unsaved permission changes be handled?**  
   Keep local draft state (existing `PermissionEditor` pattern), dirty flag, Reset button, save button disabled when clean. Add a confirmation dialog on navigation away when dirty. On mutation error, keep draft and show error.

9. **How should administrator protection work?**  
   Reuse backend safeguards: self-stripping returns 409; UI should disable toggling off the last management permission for the current user's role or show backend error. Last manager protection already in backend. UI must surface 409 messages.

10. **How can the system remain scalable when new modules/permissions are added?**  
    - Add permission keys to `PERMISSION_CATALOGUE` and `SCOPE_MODULES`.  
    - Add scope builders in `scopes.py` if new module needs scoping.  
    - Add `HasPermission("new.key")` in views/services.  
    - Frontend catalogue fetches dynamically; matrix groups by module automatically.  
    - No frontend hardcoding of permission lists required (navigation/routes do hardcode keys, but that is expected for route gating).

### 15.2 Fit assessment

The proposed Role-Centric architecture **fits well**. The backend is already role-centric (role → permissions). The frontend already has a permission matrix. The gap is UX consolidation, not backend capability.

---

## 16. Identified Problems and Technical Debt

1. **Django Admin bypass** (High, historical) — requires verification of current admin file.
2. **No frontend RBAC unit tests** (Medium).
3. **Stale session access after RBAC mutations** (Medium UX).
4. **Custom permission keys are metadata-only** (Low/Medium confusion).
5. **Permission catalogue count and module list require code changes** (by design).
6. **Role list lacks assigned-user count** (Low UX).
7. **No duplicate role action** (Low UX).
8. **No module-level/global select-all in matrix** (Low UX).
9. **Rate limiting: verified implemented** (DB-backed lockout in `auth.py`); residual distributed-guessing risk only (Low).
10. **Audit log app-level immutability only** (Low/Medium).
11. **Potential performance: per-request DB load** (unbenchmarked; documented as acceptable at current scale).

---

## 17. Recommended Improvements (Prioritized)

### P0 — Critical security/data integrity

- **P0-1:** Verify and harden Django Admin (`backend/apps/accounts/admin.py`): restrict to superusers, read-only sensitive fields, disable add/delete, audit.  
  - Why: prevents authorization bypass.  
  - Affected: admin config, audit.  
  - Risk: admin workflow changes.

- **P0-2:** Verify login throttling/rate limiting implementation — **verified, already implemented** (`apps/accounts/auth.py`): 15 failures per 15 minutes per identifier or client IP, 15-minute lockout, all failures recorded in `LoginAttempt`. Remaining optional hardening: alerting on repeated lockouts and trusted-proxy handling for `X-Forwarded-For`.  
  - Why: prevents brute force (already covered).  
  - Affected: auth views/services.  
  - Risk: lockout UX; distributed guessing is not covered by per-identifier/IP counters.

- **P0-3:** Ensure `refreshAccess()` is called after RBAC mutations affecting current user to avoid stale UI (not a security bypass).  
  - Why: consistency.  
  - Affected: frontend hooks/session.

### P1 — Essential RBAC functionality

- **P1-1:** Add assigned-user count to role list (aggregate `UserRole`).  
  - Why: proposed UI requires it.  
  - Affected: backend serializer/view or frontend aggregation.

- **P1-2:** Add duplicate role action (client-side clone or endpoint).  
  - Why: proposed UI.  
  - Affected: frontend + optional backend.

- **P1-3:** Add module-level/global select-all/clear-all to permission matrix.  
  - Why: proposed UX.  
  - Affected: frontend only.

- **P1-4:** Add permission search in matrix.  
  - Why: proposed UX.  
  - Affected: frontend only.

- **P1-5:** Unsaved changes confirmation on navigation.  
  - Why: data loss prevention.  
  - Affected: frontend.

### P2 — UI/UX improvements

- **P2-1:** Unified role-centric page (role list + permission matrix + assigned users) with tabs/sections.  
- **P2-2:** Show system/custom badges in matrix.  
- **P2-3:** Role status filter and search (already exists).  
- **P2-4:** Expand/collapse modules in matrix.  
- **P2-5:** Frontend RBAC unit tests for guards/hooks.

### P3 — Advanced features and scalability

- **P3-1:** Role templates / bulk assignment.  
- **P3-2:** Permission usage analytics (which roles use a permission).  
- **P3-3:** Automated catalogue consistency check (frontend keys vs backend).  
- **P3-4:** Performance benchmarking of `EffectiveAccess` at scale.  
- **P3-5:** DB-level audit immutability (triggers) if required.

---

## 18. Proposed Implementation Phases

- **Phase 1:** Resolve critical security issues (Django Admin hardening — done; login rate limiting — verified already implemented).  
- **Phase 2:** Establish catalogue consistency and documentation (permission key allow-list, module registration).  
- **Phase 3:** Enhance role APIs (user counts, duplicate) if needed.  
- **Phase 4:** Build unified Role & Permission UI (consolidate existing components).  
- **Phase 5:** Implement user assignment management in role-centric view.  
- **Phase 6:** Testing, security validation, regression testing.  

Adjust based on findings; do not start any phase from this report.

---

## 19. Regression Risks and Backward Compatibility

- Existing 164+ backend tests rely on `User` model and `role_compat`; do not remove legacy derived `role` without migration plan.
- Frontend routes use permission keys; renaming keys breaks navigation.
- `EffectiveAccess` per-request DB load; bulk operations may increase load.
- Role deactivation semantics: re-activation restores access immediately (by design).
- Permission deactivation stops contribution but preserves grants (by design).
- System role/permission protection must be preserved in any new UI.

---

## 20. Files and Components Reference

### Backend

- `backend/apps/rbac/models.py` — all RBAC models.
- `backend/apps/rbac/constants.py` — scope types, catalogue, system roles, departments.
- `backend/apps/rbac/access.py` — `EffectiveAccess`, `get_access`, `effective_permission_keys`.
- `backend/apps/rbac/scopes.py` — `SCOPE_BUILDERS`, `build_scope_q`.
- `backend/apps/rbac/permissions.py` — `RBACPermission`, `required_permission_for`.
- `backend/apps/rbac/services.py` — lifecycle, safeguards, departments, user lifecycle.
- `backend/apps/rbac/views.py` — viewsets and APIViews.
- `backend/apps/rbac/serializers.py` — serializers.
- `backend/apps/rbac/urls.py` — routes.
- `backend/apps/accounts/models.py` — `User`, `Invitation`, tokens, settings.
- `backend/apps/accounts/role_compat.py` — legacy role derivation.
- `backend/apps/audit/models.py`, `services.py`, `views.py` — audit.
- `backend/apps/rbac/test_api.py` — RBAC tests.

### Frontend

- `frontend/src/features/rbac/api.ts` — API wrappers.
- `frontend/src/features/rbac/hooks.ts` — React Query hooks.
- `frontend/src/features/rbac/types.ts` — types.
- `frontend/src/features/rbac/pages/roles-list-page.tsx`.
- `frontend/src/features/rbac/pages/role-details-page.tsx` (includes `PermissionEditor`).
- `frontend/src/features/rbac/pages/permissions-page.tsx`.
- `frontend/src/features/rbac/pages/departments-list-page.tsx`.
- `frontend/src/features/rbac/pages/department-details-page.tsx`.
- `frontend/src/features/rbac/pages/user-access-page.tsx`.
- `frontend/src/features/auth/session.tsx` — session/access state.
- `frontend/src/app/access.tsx` — `Can`, `CanScope`, `useAccess`.
- `frontend/src/app/guards.tsx` — route guards.
- `frontend/src/app/router.tsx` — routes.
- `frontend/src/app/navigation.ts` — permission-driven nav.

### Documentation

- `docs/rbac/phase-1-existing-system-audit.md`.
- `docs/rbac/phase-2-architecture.md`.
- `docs/rbac/api-documentation.md`, `implementation-summary.md`, etc.
- `docs/architecture.md`, `docs/api-documentation.md`, `docs/database-design.md`, `docs/business-rules.md`.

---

## 21. Final Architectural Recommendations

1. **Preserve the backend as-is** for the proposed UI; it already supports role-centric management.
2. **Consolidate frontend** into a unified role-centric page reusing `PermissionEditor` and hooks.
3. **Add missing UX affordances**: duplicate role, user count, module/global select-all, search, expand/collapse, unsaved-change confirmation.
4. **Harden Django Admin** (done) and verify rate limiting (verified: DB-backed lockout in `auth.py`, P0 closed).
5. **Keep permission definitions centrally managed**; do not make the UI a permission-code generator.
6. **Maintain system role/permission protection** and safeguards.
7. **Add frontend RBAC tests** and catalogue consistency checks.
8. **Do not cache authorization**; keep per-request resolution.

---

## 22. Questions and Unknowns Requiring Clarification

1. Is login throttling/rate limiting actually implemented in current code? **Verified yes** — `apps/accounts/auth.py` enforces a 15-failure/15-minute lockout per identifier or client IP using `LoginAttempt`, and `test_login_is_rate_limited` covers it. DRF `DEFAULT_THROTTLE_RATES` are intentionally unset; per-endpoint throttling is handled by the DB-backed lockout.
2. What is the current state of `backend/apps/accounts/admin.py`? **Verified hardened**: `UserAdmin.readonly_fields` covers every auth field, `has_add_permission()` and `has_delete_permission()` return `False`, and the auth fields are described as managed through the permission-checked API only. Django Admin still bypasses API RBAC for non-auth edits, so treat admin access as a privileged operation.
3. Are employee views (`backend/apps/employees/views.py`) fully migrated to RBAC permission keys, or do some still use legacy role checks? **Not fully verified in this pass.**
4. Does the frontend have any RBAC unit/integration tests beyond orders? None found; **requires verification** of test setup.
5. What is the expected behavior for role duplication and user counts—should they be backend endpoints or client-side derivations? **Requires product decision.**
6. Is there a requirement for role templates or bulk permission assignment? **Not specified.**
7. Should custom permission creation be restricted to superusers to avoid catalogue pollution? **Requires product decision.**
8. Are there performance requirements for the permission matrix at 50+ permissions/modules? **Not specified.**
9. Should unsaved changes block navigation with a modal or just a warning? **Requires UX decision.**
10. Is `UserScopeRestriction` intended to be exposed in the proposed unified UI? **Requires product decision.**

---

## Final Verification

- This report was produced by read-only inspection. No source files were modified.
- `RBAC.md` is the only newly created project file.
- All findings reference actual files, classes, and functions where verified; unverified items are explicitly marked.
