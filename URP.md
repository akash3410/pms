# User Requirements Profile Report (URP)

## Project Overview
**Production Order Management System (POMS)** — A Django/React application for managing production orders, employees, targets, and related business operations with role-based access control.

---

## 1. User Authentication & Onboarding

| Feature | Description |
|---------|-------------|
| **Login** | POST `/login` with identifier (email/username) and password. Returns auth token, userref, and redirects to dashboard. |
| **Session Management** | Token stored in `tokenStore`; effective permissions fetched from `GET /rbac/users/{id}/effective-permissions/`. No permission claims in JWT — permissions resolved server-side per request. |
| **Password Recovery** | `/forgot-password`, `/reset-password` pages available. |
| **Email Verification** | `requires_email_verification` flag on User model; accounts created with unverified email must verify before login. |
| **Signup/Invitation** | Users can be invited via email; invitation token hash stored separately. Accept invitation flow sets up new account. |
| **Profile** | GET `/auth/me/` — current user profile; PATCH available for updates. Change password endpoint available. |

---

## 2. User Roles & Authorization

### 2.1 Legacy Roles (Transitional — for API contract backward compatibility)
- **ADMIN** — Admin (retained for compatibility; authorization uses RBAC)
- **CUTTING_MAN** — Cutting Man (retained for compatibility)
- **OPERATOR** — Operator (retained for compatibility)

> **Note**: The `User.role` field is a legacy compatibility field. Authorization never reads it — every access decision goes through the RBAC system. A post-save signal mirrors the legacy value onto the equivalent system role and department membership.

### 2.2 RBAC System (Active Authorization)
The system uses a dynamic, catalogue-driven RBAC model:

#### Permission Catalogue
~60+ permission keys organized by module, e.g.:

| Module | Permission Keys |
|--------|----------------|
| **orders** | `orders.view_order`, `orders.create_order`, `orders.edit_order`, `orders.delete_order`, `orders.assign_order`, `orders.view_notes`, `orders.create_note`, `orders.view_history`, `orders.view_assignments`, `orders.view_media` |
| **production** | `production.update_status`, `production.view_status_history` |
| **employees** | `employees.view_employee`, `employees.create_employee`, `employees.edit_employee`, `employees.deactivate_employee`, `employees.view_profile`, `employees.edit_profile` |
| **users** | `users.manage_users`, `users.view_role_history`, `users.view_effective_permissions` |
| **targets** | `targets.view_targets`, `targets.manage_targets` |
| **reports** | `reports.view_reports` |
| **rbac** | `roles.view_roles`, `roles.manage_roles`, `permissions.view_permissions`, `permissions.manage_permissions`, `permissions.view_change_history`, `scopes.manage_user_restrictions` |
| **departments** | `departments.view_departments`, `departments.manage_departments`, `departments.manage_members` |
| **invitations** | `invitations.create_invitation`, `invitations.resend_invitation`, `invitations.cancel_invitation`, `invitations.view_invitation`, `invitations.manage_settings` |
| **audit** | `audit_logs.view_logs` |
| **system** | `system.manage_email_config`, `system.manage_settings`, `system.manage_superusers` |

Each permission has:
- **Supported scopes**: `ALL`, `ASSIGNED`, `CREATED_BY_ME`, `DEPARTMENT`, `OWN_PROFILE`
- System-prefixed keys (`system.*`) are **never** assignable to business roles

#### Three Migrated System Roles
| Role | Description | Departments | Permission Scope |
|------|-------------|-------------|------------------|
| **ADMIN** | Business administrator: full operational and management access | — | All non-system permissions with `ALL` scope |
| **CUTTING_MAN** | Production employee in Cutting department | CUTTING | Department-scoped permissions for orders, production, targets, employees, users (own profile) |
| **OPERATOR** | Production employee in Operator department | OPERATOR | Department-scoped permissions similar to CUTTING_MAN but for Operator department |

#### Role Assignment
- Users are assigned **roles** (not permissions directly)
- One user → many roles (effective permissions = union across active role assignments)
- Role assignments are **revocable** but never hard-deleted (history preserved)
- `UserRole` model: `user` → `role`, with `revoked_at` flag, `assigned_by`, `revoked_by`

#### Scope Restriction (User-Level)
- Per-permission scope override for one user
- Applied as additional `AND` filter on top of role-derived scope union
- Can **never expand** access — only narrow it
- `UserScopeRestriction` model: `user` → `permission`, with `scope` + `options`

#### Department Membership
- Historical membership of a user in a department
- One primary department per user
- `DepartmentMembership` model: `user` → `department`, `is_primary`, `ended_at`
- Used for relational data scoping in permission filtering

#### Superusers
- `is_superuser=True` bypasses **all** RBAC checks
- Granted effectively unlimited access across all modules and scopes

---

## 3. Frontend Navigation (Permission-Gated)

The sidebar navigation is generated dynamically based on the user's effective permissions. Sections/hide when the user lacks the required permission.

### Navigation Sections

| Section | Items (Permission Required) |
|---------|----------------------------|
| **Operations** | Dashboard (`reports.view_reports`), Orders (`orders.view_order`), My work (`production.update_status`), Employees (`employees.view_employee`) |
| **Performance** | Targets (`targets.view_targets`), Reports (`reports.view_reports`) |
| **Administration** | Roles (`roles.view_roles`), Permissions (`permissions.view_permissions`), Departments (`departments.view_departments`), Invitations (`invitations.view_invitation`), Audit log (`audit_logs.view_logs`) |
| **System** | Settings (`system.manage_settings`), Email (`system.manage_email_config`) |

> **UI is a usability affordance only** — the backend re-checks every request and returns 403 when access is missing.

### Route-Level Permission Enforcement
Each route may require one or more permission keys, e.g.:
- `/orders` → `orders.view_order`
- `/orders/new` → `orders.create_order`
- `/admin/roles` → `roles.view_roles`
- `/admin/users/:userId` → `users.manage_users`, `scopes.manage_user_restrictions`
- `/system/email` → `system.manage_email_config`

---

## 4. User Flows

### 4.1 Authentication Flow
1. User navigates to login page or is redirected when unauthenticated
2. Submit credentials → POST `/login`
3. Response contains `access` token, `refresh` token, `user` object
4. Tokens stored in `tokenStore`; user cached in `localStorage`
5. Session bootstrap: load effective permissions from backend
6. UI renders based on `can(permission)` checks

### 4.2 Authorization per Request
1. Frontend: UI disables/hides elements based on `can(permission)` 
2. Backend: DRF `RBACPermission` class checks effective access for the user
3. Object-level: `has_object_permission` filters queryset by user's scope grants
4. If access denied → 403 response; UI renders `PermissionDeniedState`

### 4.3 Data Scoping
- **Department scope**: User only sees records belonging to their active departments
- **Own profile scope**: User only sees/edits their own profile/record  
- **Created by me**: User only sees records they created
- **Assigned scope**: User only sees records currently assigned to them
- **All scope**: User sees all records in the module (unrestricted)

### 4.4 Admin Functions
- **Manage users**: `users.manage_users` + `scopes.manage_user_restrictions`
- **Manage roles**: `roles.manage_roles`
- **Manage permissions**: `permissions.manage_permissions`
- **Manage departments**: `departments.manage_departments` + `departments.manage_members`
- **Manage invitations**: `invitations.manage_settings`
- **View audit logs**: `audit_logs.view_logs`
- **System settings/email config**: `system.manage_settings`, `system.manage_email_config`

---

## 5. Key Technical Details

### Backend (Django)
- **Models**: `Permission`, `Role`, `RolePermission`, `UserRole`, `UserScopeRestriction`, `DepartmentMembership`
- **Authorization**: `EffectiveAccess` class (computed per request, no cross-request caching)
- **DRF Permissions**: `RBACPermission` (checks `has_permission` + `has_object_permission`)
- **Scope Resolution**: `build_scope_q()` generates queryset filters from scope type + options
- **Superuser bypass**: `is_superuser` check in `EffectiveAccess._load()`

### Frontend (React + TanStack Query)
- **Session context**: `SessionProvider` wraps app; provides `user`, `access`, `can()`, `canAny()`, `hasScope()`
- **Permission resolution**: `GET /rbac/users/{id}/effective-permissions/` — single source of truth
- **Mutations**: All API calls go through `@/lib/api/client` (get/patch/post/pruneParams)
- **Error handling**: `normalizeError` distinguishes 401 vs 403; 403 → `accessDenied` state

### Database (PostgreSQL)
- Custom port **55432** (configured in `backend/pgdata/postgresql.conf`)
- UUID primary keys on all models
- Soft-delete pattern: rows revoked/ended but not hard-deleted while carrying history
- Indexes on `is_active`, `revoked_at`, `ended_at`, `email` (case-insensitive)

---

## 6. Summary of User Capabilities by Role

| Capability | ADMIN | CUTTING_MAN | OPERATOR |
|------------|-------|-------------|----------|
| View dashboard | ✅ | ✅ (own dept data) | ✅ (own dept data) |
| Create orders | ✅ | ❌ | ❌ |
| View own orders | ✅ | ✅ (CUTTING dept) | ✅ (OPERATOR dept) |
| Edit own orders | ✅ | ✅ (own assigned) | ✅ (own assigned) |
| Delete orders | ✅ | ❌ | ❌ |
| Update production status | ✅ | ✅ (CUTTING dept) | ✅ (OPERATOR dept) |
| View employees | ✅ | ✅ (own profile + CUTTING) | ✅ (own profile + OPERATOR) |
| Create employees | ✅ | ❌ | ❌ |
| View own profile | ✅ | ✅ | ✅ |
| Edit own profile | ✅ | ✅ | ✅ |
| Manage users/roles/permissions | ✅ | ❌ | ❌ |
| Manage departments | ✅ | ❌ (dept fixed) | ❌ (dept fixed) |
| View audit logs | ✅ | ❌ | ❌ |
| System settings/email config | ✅ | ❌ | ❌ |
| View effective permissions | ✅ | ✅ (own) | ✅ (own) |

---

## 7. Known Constraints & Design Decisions

- **Legacy role field preserved** (`User.role`) for 164+ existing tests and backward compatibility; never used for authorization decisions
- **RBAC is the source of truth** — frontend checks are affordances only; backend enforces on every request
- **System permissions** (`system.*`) can only be granted to superusers, never to business roles
- **Scope never expands access** — user restrictions and department filtering can only narrow, never broaden
- **History preservation**: role assignments are revoked, department memberships ended, but rows never hard-deleted while they carry history
- **Single source of truth for permissions**: `GET /rbac/users/{id}/effective-permissions/` — refreshed whenever roles/scopes change
- **Custom PostgreSQL port 55432** — data directory at `backend/pgdata/`

---