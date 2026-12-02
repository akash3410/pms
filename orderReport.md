# POMS — Existing Order System & Image Workflow Audit

**Type of document:** read-only architecture / implementation audit
**Scope:** the POMS repository as it exists on disk today (`backend/`, `frontend/`, `docs/`)
**Date:** 2026-12-03
**Status:** investigation only — **no existing project file was modified**; this report is the only new file.

---

## 0. Method and evidence

The audit was performed by reading the source directly (models, serializers, services, views, selectors, settings, migrations, React pages/hooks, tests) rather than relying on the documentation, because several documents are stale (see §7.2).

Verification that was actually run, on the untouched tree:

| Command | Result |
|---|---|
| `cd backend && .venv/bin/python -m pytest -q` | **251 passed** in 21.02s |
| `cd frontend && npm test` | **37 passed** (3 files: `selection.test.ts` 18, `selection-toolbar.test.tsx` 10, `batch.test.ts` 9) |

Working-tree state matters for this audit:

```
$ git log --oneline | head -3
cd0c48b generated order image
a94d619 fix
e64b48d fix
```

`git status` shows the **multi-order selection / gallery / bulk-status** work and the **multi-image creation** work are **uncommitted** (modified `orders/{selectors,serializers,views}.py`, new `frontend/src/features/orders/{selection.ts,batch.ts,components/selection-toolbar.tsx,components/bulk-status-dialog.tsx}`). Everything described below is what the code does *now*, but §3's multi-image behaviour is **not in git history** — a clone of `HEAD` would have a single-file upload form. That distinction is called out again in §3.9.

Terminology used throughout: **original image** = the admin-supplied order card; **generated image** = the server-rendered card with assignee names overlaid.

---

## 1. Project-wide understanding

### 1.1 Repository layout

```
.
├── backend/            Django 5.2 + DRF API (the system of record)
│   ├── apps/
│   │   ├── accounts/   User, invitations, one-time tokens, login attempts, system/email settings
│   │   ├── rbac/       Dynamic roles, permissions, scopes, departments, memberships, restrictions
│   │   ├── audit/      Append-only security audit log
│   │   ├── orders/     Order, AssignmentHistory, order images, selection + bulk status
│   │   ├── production/ ProductionStatusHistory, OrderNote, status change service
│   │   ├── targets/    EmployeeTarget, CompletionCredit (ledger)
│   │   └── reports/    Read-only dashboard/report aggregates
│   ├── common/         enums, abstract model, pagination, error envelope, file validation
│   ├── config/         urls, api_urls, settings/{base,development,production}.py
│   ├── media/          Local MEDIA_ROOT (originals/, generated/)
│   ├── pgdata/         Bundled PostgreSQL 16 cluster (dev artefact — never commit)
│   └── conftest.py     pytest fixtures (API client, users, departments)
├── frontend/           React 19 + TypeScript SPA (pure API consumer)
│   ├── src/app/        router, guards, access helpers, providers
│   ├── src/features/   orders, production, employees, targets, reports, rbac, audit, auth, settings
│   ├── src/lib/api/    axios client, token store, error normaliser
│   └── src/components/ layout + hand-written shadcn/ui-style primitives
├── docs/               25+ markdown documents (architecture, business rules, RBAC phases, audits)
├── docx/, URP.md, .kilo/  requirements and planning artefacts
└── orderReport.md      ← this document
```

### 1.2 Frameworks, libraries, versions

**Backend** (`backend/requirements*.txt`, `config/settings/base.py`)

| Concern | Actual technology |
|---|---|
| Language / runtime | Python 3.12 |
| Framework | Django **5.2.19** |
| API | Django REST Framework 3.16 |
| Auth | `djangorestframework-simplejwt` (access 60 min, refresh 7 days, rotation + blacklist) |
| Database | PostgreSQL 16 (dev cluster bundled under `backend/pgdata`, port 55432 per `frontend/README.md`; app defaults to `127.0.0.1:5432`) |
| Images | Pillow (decode, validate, composite, encode) |
| API schema | drf-spectacular → `/api/schema/`, `/api/docs/` (Swagger), `/api/redoc/` |
| Filtering | django-filter, DRF SearchFilter, OrderingFilter |
| Config | `python-dotenv` + environment variables, settings split `base`/`development`/`production` |
| Tests | pytest + pytest-django (251 tests) |
| Lint | Ruff |

**Frontend** (`frontend/package.json`)

| Concern | Actual technology |
|---|---|
| UI | React 19.1, TypeScript 5.9 (`strict` + `noUncheckedIndexedAccess`), Vite 7 |
| Routing | React Router 7, code-split routes via `React.lazy` (`src/app/router.tsx`) |
| Server state | TanStack Query 5 |
| Forms | React Hook Form 7 + Zod 4 (`zodResolver`) |
| HTTP | Axios with bearer-token + single-flight refresh interceptor (`src/lib/api/client.ts`) |
| Styling | Tailwind CSS 4 + CSS variables; Radix UI primitives; Lucide icons |
| Charts / toasts | Recharts 3 / Sonner |
| Tests | Vitest + Testing Library + jsdom (37 tests) |
| Dev transport | Vite proxy `/api → http://127.0.0.1:8000` (`vite.config.ts`), so browser stays same-origin |

### 1.3 Application modules and responsibilities

| App | Responsibility (verified) | Key files |
|---|---|---|
| `accounts` | Custom `User` (UUID PK, `employee_code`, `full_name`), invitation lifecycle, password reset / email verification one-time tokens, `LoginAttempt` throttling ledger, `SystemSetting`, `EmailConfiguration` (SMTP password never stored — env-var name only) | `models.py`, `services.py`, `auth.py`, `serializers.py`, `views.py` |
| `rbac` | `Department`, `Permission`, `Role`, `RolePermission`, `UserRole` (revocable assignments), `UserScopeRestriction`, `DepartmentMembership`; **42 permission keys** and 5 scope types; `EffectiveAccess` resolver + SQL scope compiler | `constants.py`, `access.py`, `scopes.py`, `models.py`, `permissions.py`, `services.py`, `views.py` |
| `audit` | Append-only `AuditLog`: ORM refuses update/delete, not registered in Django admin. Used by **accounts** and **rbac** services only (see §7.3) | `models.py`, `services.py` |
| `orders` | `Order`, `AssignmentHistory`, order-number validation, create/assign/update services, order-card generation, multi-selection resolution, bulk status update, authenticated image delivery | `models.py`, `serializers.py`, `services.py`, `images.py`, `selectors.py`, `views.py` |
| `production` | `ProductionStatusHistory`, `OrderNote`, department status transition service (locking, credit rules), status/notes endpoints mounted on the order viewset | `models.py`, `services.py`, `serializers.py` |
| `targets` | `EmployeeTarget` (daily/weekly/monthly, non-overlapping), `CompletionCredit` ledger with `UNIQUE(employee, order, target)` | `models.py`, `services.py`, `views.py` |
| `reports` | Read-only aggregates: dashboard, employee performance, production distribution, target achievement (`reports.view_reports`) | `views.py`, `urls.py` |
| `common` | `Department`/`ProductionStatus`/`OverallStatus`/`PeriodType`/`NoteDepartment` enums, `TimeStampedUUIDModel`, pagination (`page_size` ≤ 200), POMS error envelope, image file validation | `enums.py`, `models.py`, `pagination.py`, `exceptions.py`, `utils/file_validation.py` |

### 1.4 Database configuration

- Single PostgreSQL database via `DATABASES["default"]`, all values from env (`POSTGRES_DB/USER/PASSWORD/HOST/PORT`), `CONN_MAX_AGE=60`, `connect_timeout=10`.
- Dev cluster lives in-repo under `backend/pgdata` (its WAL/base files are the bulk of `git status` noise and must never be committed).
- 22 migration files across the apps; order constraints added in `orders/migrations/0002_order_chk_order_overall_status_consistent.py`.
- No Redis, Celery, or any background worker is present. **All image processing and bulk work happens synchronously inside the HTTP request.**

### 1.5 API structure and communication

- Single versioned root: `/api/v1/` (`config/api_urls.py`), built from a `DefaultRouter` for `employees`, `orders`, `targets`, `invitations`, plus explicit paths for `auth/`, `reports/`, `rbac/`, `audit-logs/`, `system/*`, `health/`.
- Error contract is uniform (`common/exceptions.py::poms_exception_handler`):
  ```json
  { "detail": "Human readable message", "errors": { "field": ["message"] } }
  ```
  `ProtectedError` is mapped to **409** instead of a 500.
- Pagination: `PageNumberPagination`, default 20, client `page_size`, hard cap 200.
- Orders list supports `?search=` (order number, both assignees, both employee codes), `?overall_status=`, `?cutting_status=`, `?operator_status=`, `?ordering=` (`created_at`, `order_number`, `overall_status`).
- The frontend never constructs media URLs directly; serializers return permission-checked endpoint paths (`/api/v1/orders/{id}/original-image/`), and `getObjectUrl()`/`downloadMedia()` fetch them with the bearer token.

### 1.6 Authentication and authorization

**Authentication** (`apps/accounts/auth.py`, `views.py`):
- `POST /auth/login/` accepts **email (preferred) or username**, case-insensitive; all credential failures return the same message to prevent enumeration.
- Login throttling: 15 failures per 15-minute window per identifier **or** IP, 15-minute lockout, recorded in `LoginAttempt`.
- JWT access/refresh with rotation and blacklist; `POST /auth/logout/` blacklists the refresh token.
- Email verification, forgot/reset password, invitation acceptance are the only unauthenticated endpoints; everything else defaults to `IsAuthenticated` + `IsActiveUser`.

**Authorization** is *dynamic RBAC*, not role checks:
- `EffectiveAccess(user)` loads grants on every request (memoised per request only, never cached, never embedded in the JWT).
- A grant is `(permission_key, scope, options)`, e.g. `orders.view_order @ ASSIGNED {assignment_types:["CUTTING"]}`.
- Scopes: `ALL`, `ASSIGNED`, `CREATED_BY_ME`, `DEPARTMENT`, `OWN_PROFILE`. `scopes.py` compiles each scope to a SQL `Q` object; **unknown/unsupported combinations fail closed to an empty queryset**, never to `ALL`.
- `UserScopeRestriction` adds an extra **AND** filter, so a restriction can only narrow access.
- `RBACPermission` reads `permission_map` / `required_permission` from the view and enforces both endpoint-level (`has_permission`) and row-level (`has_object_permission`) access.
- System roles seeded from code (`rbac/constants.py`): `ADMIN` (all business permissions at `ALL`), `CUTTING_MAN`, `OPERATOR` (their department's production permissions at `ASSIGNED`). Roles are DB rows and can be edited at runtime.
- The frontend mirrors this only for *presentation*: `RequirePermission` routes, `<Can>`, `<CanScope>`, `useAccess().can/hasScope`. Every screen also handles a 403 explicitly.

### 1.7 Documentation inventory and its accuracy

`docs/` contains architecture, business rules, database design, API documentation, deployment, development setup, testing strategy, five audit-remediation batches, and ten RBAC phase documents. They are detailed and largely reflect the security work that was done (audit IDs such as `POMS-AUDIT-004/005/009` appear in code comments).

However three documents are **out of date** relative to the code and are listed in §7.2; the most consequential is `docs/architecture.md`, which still describes `ADMIN / CUTTING_MAN / OPERATOR` as fixed roles assigned on the user, and `docs/business-rules.md`, which still describes eligibility as "role matches the department".

---

## 2. Existing Order Management System

### 2.1 Data model

```mermaid
erDiagram
    User ||--o{ Order : "created_by (PROTECT)"
    User ||--o{ Order : "cutting_man (PROTECT, nullable)"
    User ||--o{ Order : "operator (PROTECT, nullable)"
    Order ||--o{ AssignmentHistory : "assignments (CASCADE)"
    Order ||--o{ ProductionStatusHistory : "status_history (CASCADE)"
    Order ||--o{ OrderNote : "notes (CASCADE)"
    Order ||--o{ CompletionCredit : "completion_credits (PROTECT from credit side)"
    EmployeeTarget ||--o{ CompletionCredit : "credits (PROTECT)"
    User ||--o{ DepartmentMembership : "department_memberships"
    Department ||--o{ DepartmentMembership : "memberships"
    User ||--o{ UserRole : "role_assignments (revocable)"
    Role ||--o{ UserRole : "user_assignments"
    Role ||--o{ RolePermission : "permission_links"
    Permission ||--o{ RolePermission : "role_links"
    User ||--o{ UserScopeRestriction : "scope_restrictions"
```

#### `Order` (`apps/orders/models.py:43-141`)

| Column | Type / rule | Notes |
|---|---|---|
| `id` | `UUIDField` PK, `default=uuid.uuid4`, not editable | From `TimeStampedUUIDModel`; non-enumerable |
| `created_at` | `DateTimeField(auto_now_add)`, indexed | |
| `updated_at` | `DateTimeField(auto_now)` | Bumped manually in `_generate_and_attach_image` |
| `order_number` | `CharField(64)`, **unique**, indexed | Human-facing business identifier, client-supplied |
| `original_image` | `ImageField(upload_to=original_image_upload_to)` — **required, exactly one** | Path `originals/{order.pk}/{filename}` |
| `generated_image` | `ImageField(upload_to=generated_image_upload_to)`, nullable | Path `generated/{order.pk}/{filename}` |
| `cutting_man` | FK `accounts.User`, `PROTECT`, nullable, `related_name="cutting_orders"` | Current Cutting department assignee |
| `operator` | FK `accounts.User`, `PROTECT`, nullable, `related_name="operator_orders"` | Current Operator department assignee |
| `cutting_status` | `CharField(20)` choices PENDING/COMPLETED, default PENDING | |
| `operator_status` | same | |
| `overall_status` | `CharField(20)` choices PENDING/IN_PROGRESS/COMPLETED, `editable=False`, indexed | **Derived**, never client-set |
| `created_by` | FK `accounts.User`, `PROTECT`, required, `related_name="created_orders"` | |

- `Meta.ordering = ["-created_at"]`; indexes `(cutting_status, operator_status)` and `(created_by, created_at)`.
- `CheckConstraint chk_order_overall_status_consistent` (migration `0002`) makes a stale `overall_status` impossible **at the database level**, even for a rogue `QuerySet.update()`.
- `Order.save()` always recomputes `overall_status = compute_overall_status(cutting_status, operator_status)` (`models.py:9-40`, `132-138`).
- `order_number` is `unique=True` *and* `db_index=True` — the index is redundant with the unique index (cosmetic).

#### `AssignmentHistory` (`models.py:144-177`)

`BigAutoField` PK, `order` FK **CASCADE**, `department` (CUTTING/OPERATOR), `previous_employee` (nullable, PROTECT), `new_employee` (PROTECT), `assigned_by` (PROTECT), `assigned_at` (`auto_now_add`, indexed). Index `(order, department)`, ordering `-assigned_at`. Treated as append-only: the admin disables editing (`has_change_permission → False`) and the order admin inlines it read-only with add/delete disabled.

#### `ProductionStatusHistory` (`apps/production/models.py:8-40`)

`BigAutoField`, `order` CASCADE, `employee` PROTECT, `department`, `previous_status`, `new_status`, `note` (free text), `created_at`. Indexes `(order, department, created_at)` and `(employee, created_at)`.

#### `OrderNote` (`apps/production/models.py:43-61`)

UUID PK, `order` CASCADE, `author` PROTECT, `department` ∈ {GENERAL, CUTTING, OPERATOR}, `body`.

#### Target ledger (`apps/targets/models.py`)

`EmployeeTarget(employee, department, period_type, start_date, end_date, target_count, created_by)` and `CompletionCredit(employee, order, target, department, credit_date, notes)` with `UNIQUE(employee, order, target)` — one order can never be credited twice for the same target period.

#### Deletion semantics

- `Order` → `AssignmentHistory`, `ProductionStatusHistory`, `OrderNote`, `CompletionCredit` cascade **from the order side** (`CompletionCredit.order` is `PROTECT`, so credits actually block order deletion).
- `User` → `PROTECT` from every order/history/credit FK: an employee with history cannot be deleted, only deactivated.
- There is **no soft delete** and no `deleted_at` column anywhere.

### 2.2 Order ID generation

Two distinct identifiers, deliberately:

1. **Technical id** — UUID v4 generated in Python (`uuid.uuid4`) as the primary key. Chosen so URLs cannot be enumerated (`common/models.py` docstring). Not a database sequence; no collision handling needed.
2. **Business id** — `order_number`, free-text supplied by the admin, 1–64 chars, must match `^[A-Za-z0-9][A-Za-z0-9 _-]*$`, unique. Validation is split:
   - format/length → `_validate_order_number_format()` (`serializers.py:31-44`)
   - uniqueness → pre-check `Order.objects.filter(...).exists()` in `validate_order_number` (`serializers.py:125-131`, `171-179`)
   - final guarantee → the DB `unique=True` constraint.

There is no automatic numbering, no prefix scheme, no per-year sequence. The frontend's batch helper invents suffixes (`base`, `base-2`, `base-3`, …) purely client-side (§3.2).

### 2.3 Order creation workflow (end to end)

```
[Browser] /orders/new  ──multipart/form-data──▶  POST /api/v1/orders/
                                                   │
                         IsAuthenticated + IsActiveUser + RBACPermission
                         permission_map: create → orders.create_order  (scope ALL only)
                                                   │
                         OrderCreateSerializer.is_valid()
                           ├─ order_number format + uniqueness pre-check
                           ├─ validate_image_file(original_image)
                           └─ validate(): resolve_assignee(cutting_man, CUTTING)
                                          resolve_assignee(operator, OPERATOR)
                                                   │
                         OrderViewSet.create()  (views.py:107-124)
                                                   │
                         create_order()  @transaction.atomic  (services.py:73-112)
                           ├─ defensive re-validation of both assignees
                           ├─ Order(...).save()          → original file written to storage
                           ├─ AssignmentHistory ×2       (CUTTING, OPERATOR, previous=None)
                           └─ _generate_and_attach_image → Pillow card → generated_image
                                                   │
                         201 + OrderSerializer (image fields are *endpoint URLs*, not /media/ paths)
```

Frontend side (`order-create-page.tsx`): Zod schema validates order number, both UUID selects; RHF `handleSubmit`; `ordersApi.create()` builds `FormData` with exactly `order_number`, `original_image`, `cutting_man`, `operator` (`api.ts:58-70`); `useCreateOrder()` invalidates `["orders"]`, `["reports"]`, `["targets"]` on success.

Notable properties:

- **Both assignees are mandatory at creation.** `OrderCreateSerializer` has no `required=False` for them, so an order cannot be born unassigned through the API — even though the model allows null.
- Images are validated four ways before use: byte size, declared content-type, extension, and an actual Pillow `verify()` + header dimension check; decompression-bomb warnings are escalated to hard validation errors (`common/utils/file_validation.py`).
- The order number is **never** part of a storage path (paths key on the UUID), so a bad order number cannot cause traversal (`models.original_image_upload_to`, audit id `POMS-AUDIT-004`).

### 2.4 Assignment workflow (Cutting Man / Operator)

Three entry points write assignments, all through `assign_employee()` (`services.py:115-144`):

| Entry point | Endpoint | Permission |
|---|---|---|
| Initial assignment | part of `POST /orders/` | `orders.create_order` |
| Reassignment | `PATCH /orders/{id}/assign/` | `orders.assign_order` (`ALL` or `DEPARTMENT`) |
| — | `GET /orders/{id}/assignments/` (read) | `orders.view_assignments` |

`assign_employee` sequence (atomic):
1. `resolve_assignee(new_employee.pk, department)` — the single source of truth:
   - department must be in `Department.values`;
   - user must exist, `is_active=True`;
   - user must have an **active `DepartmentMembership`** in an active department (`ended_at IS NULL`).
2. Reject no-op assignment ("already assigned").
3. Append `AssignmentHistory(order, department, previous, new, assigned_by)`.
4. Update only the pointer field (`cutting_man` / `operator`) with `update_fields=[field, "updated_at"]`.
5. Regenerate the order-card image.

**Cutting Man mechanism:** there is no `role == "CUTTING_MAN"` check anywhere in the assignment path. Eligibility is membership-driven, so a custom role, a re-named department, or an admin who also holds a Cutting membership all behave consistently. The UI mirrors the filter (`useAssigneeOptions` → active employees whose `departments` include the department, `hooks.ts`), but the backend re-validates.

**Operator mechanism:** identical, parameterised by `Department.OPERATOR`; a user may legally hold both assignments on different orders (and technically on the same order, since nothing forbids `cutting_man == operator` — see §7.7).

**Reassignment and status:** reassignment changes only the assignee. The department status is untouched, no `ProductionStatusHistory` row is written, and no completion credit moves (Rule B in `docs/business-rules.md`, implemented by the fact that `assign_employee` never touches status fields).

### 2.5 Status and lifecycle

Two independent department statuses, each `PENDING` or `COMPLETED`; one derived overall status:

| Cutting | Operator | Overall |
|---|---|---|
| PENDING | PENDING | `PENDING` |
| COMPLETED | PENDING | `IN_PROGRESS` |
| PENDING | COMPLETED | `IN_PROGRESS` |
| COMPLETED | COMPLETED | `COMPLETED` |

Implementation: `compute_overall_status()` in `models.py`, called from `Order.save()`, mirrored by the DB check constraint.

Transitions go through `update_department_status()` (`apps/production/services.py:107-166`) and are allowed **both directions** (reopen is supported):

```
PATCH /orders/{id}/status/         permission: production.update_status
  ├─ admin (scope ALL): must send `department` explicitly, else 400
  ├─ employee: department derived from current assignment
  │            → 403 if they hold neither department on this order
  ├─ transaction.atomic + SELECT FOR UPDATE on the order row
  ├─ re-verify assignee against the locked row (defeats a concurrent reassignment)
  ├─ no-op rule: requested == current  → return, NO history row, NO credit
  ├─ set status, save()              → overall_status recomputed
  ├─ ProductionStatusHistory row     (previous → new, employee, note)
  └─ if new == COMPLETED: _record_completion → CompletionCredit per matching target
```

Completion credit rules (`_record_completion`, `apps/targets/services.py::record_completion_credits`):
- credit goes to the **current assignee of that department**, never to the actor;
- credit for the **actual completion date** (`timezone.localdate()`), matched against target ranges;
- `UNIQUE(employee, order, target)` makes reopen → re-complete idempotent;
- reassignment keeps historical credits with the employee who did the work.

Bulk variant: `POST /orders/bulk-status/` (§2.8) applies the *same* service per order.

### 2.6 Editing and deletion behaviour

**Edit** — `PATCH /orders/{id}/`, `orders.edit_order` (catalogue allows `ALL`, `ASSIGNED`, `DEPARTMENT`):

- Allowed fields are only `order_number` and `original_image` (`OrderUpdateSerializer`, `serializers.py:157-179`). Statuses, assignments and `overall_status` are **not** PATCH-able here.
- Replacing the original image runs the same upload validation, then `partial_update()` calls `_generate_and_attach_image()` and refreshes from DB, so the card is rebuilt from the **new** original (`views.py:126-138`). The old original file is left in storage (no cleanup).
- Changing `order_number` does **not** move files (paths are UUID-keyed) and does not rewrite the existing generated filename.

**Delete** — intentionally absent from the API:

```python
http_method_names = ["get", "post", "patch", "head", "options"]   # views.py:82
```

So `DELETE /orders/{id}/` returns **405**. The permission catalogue nevertheless declares `orders.delete_order`, and nothing references it (verified by grep) — see §7.4. Deletion is only possible through the Django admin (`OrderAdmin` is registered), which bypasses the API permission model, cascades the history tables, is blocked by `PROTECT` once completion credits exist, and writes no audit entry.

There is no bulk delete, no restore, no archival flag.

### 2.7 Tracking, history and reporting

| Capability | Where | Notes |
|---|---|---|
| Order list with search/filters/ordering/page size | `GET /orders/` + `orders-list-page.tsx` | scope-filtered in SQL; table view + gallery view (uncommitted), mobile card list |
| Order detail | `GET /orders/{id}/` + `order-details-page.tsx` | both images, both assignees, both statuses, tabs for assignments/history/notes |
| Assignment history | `GET /orders/{id}/assignments/` | paginated, newest first, `select_related` employees |
| Status history | `GET /orders/{id}/history/` | immutable log with notes |
| Order notes | `GET/POST /orders/{id}/notes/` | department-scoped; employees limited to GENERAL + own departments |
| Employee "My work" | `/production` + `my-work-page.tsx` | derived from current assignments (client-side filter of the first 100 orders — §7.9) |
| Dashboard | `GET /reports/dashboard/` | totals, by-status counts, completed today, employees by department/role, 5 recent orders |
| Employee performance | `GET /reports/employees/` | per-employee cutting/operator assignment counts + credit count |
| Production report | `GET /reports/production/` | status distributions, completed count, completion rate |
| Targets report | `GET /reports/targets/` | achieved vs target with percentages |
| Audit log | `GET /audit-logs/` | **does not contain order events** (§7.3) |

All report endpoints require `reports.view_reports` and share `ReportBaseView`; `limit` is clamped to 1..500, `offset` ≥ 0.

### 2.8 Order API surface (as implemented)

Base: `/api/v1/orders/` — `OrderViewSet` (`ModelViewSet`, `parser_classes = [MultiPartParser, FormParser, JSONParser]`).

| Method & path | Action | Permission key | Scope behaviour |
|---|---|---|---|
| `GET /orders/` | list | `orders.view_order` | `orders_for_user()` → `EffectiveAccess.filter_queryset` (SQL) |
| `POST /orders/` | create | `orders.create_order` | `ALL` only in seeded ADMIN role |
| `GET /orders/{id}/` | retrieve | `orders.view_order` | 404 outside scope |
| `PATCH /orders/{id}/` | partial update | `orders.edit_order` | object-scoped |
| `PATCH /orders/{id}/assign/` | assign/reassign | `orders.assign_order` | object-scoped |
| `GET /orders/{id}/assignments/` | assignment history | `orders.view_assignments` | object-scoped |
| `PATCH /orders/{id}/status/` | one department status | `production.update_status` | per-order assignee rule in service |
| `GET /orders/{id}/history/` | status history | `production.view_status_history` | object-scoped |
| `GET/POST /orders/{id}/notes/` | notes | `orders.view_notes` / `orders.create_note` | department rule in service |
| `GET /orders/{id}/original-image/` | stream original | `orders.view_media` | object-scoped, `Cache-Control: private, no-store` |
| `GET /orders/{id}/generated-image/` | stream generated | `orders.view_media` | `?download=1` → attachment named `{order_number}-{kind}.{ext}` |
| `POST /orders/selection/` | resolve selection | `orders.view_order` | access-scoped; `ids` or `matching` |
| `POST /orders/bulk-status/` | bulk status | `production.update_status` | per-order authorization in service |

Supporting endpoints: `/employees/` (assignee options), `/reports/*`, `/rbac/*`, `/audit-logs/`, `/system/*`, `/health/`.

**Selection/bulk contract** (`serializers.py:193-279`, `selectors.py:24-56`, `views.py:181-327`):

```jsonc
// request
{ "selection": { "mode": "ids" | "matching", "ids": [...], "excluded_ids": [...] },
  "department": "CUTTING", "status": "COMPLETED", "note": "optional" }

// response
{ "total": 120, "updated": 118, "unchanged": 1, "skipped": 1,
  "failures": [{ "order_id": "...", "detail": "department: You are not currently assigned…" }] }
```

- Counts are always computed server-side; the client never sends a count.
- `ids` is capped at 1000; a selection resolving to more than 1000 orders is rejected with a 400 asking to narrow (`MAX_BULK_STATUS_ORDERS`).
- Each order commits in its own transaction, so one rejected order does not roll back the batch — deliberate partial success, reported explicitly as updated/unchanged/skipped.
- `unchanged` is computed by comparing the locked-in status before the call; the no-op path still returns counts, never a fake "updated".

### 2.9 Frontend component map for orders

| File | Role |
|---|---|
| `pages/orders-list-page.tsx` (627 lines) | URL-driven filters/pagination; table, gallery and mobile views; page/all-matching selection; selection toolbar; bulk dialog |
| `pages/order-create-page.tsx` (596 lines) | Multi-image draft form, per-draft order numbers, sequential creation with progress and partial-failure recovery |
| `pages/order-details-page.tsx` (554 lines) | Images with authenticated preview + download, assignment/status actions gated by permission *and* scope, edit dialog, activity tabs |
| `components/assign-dialog.tsx` | Reassign one department; lists only eligible active members |
| `components/status-dialog.tsx` | Single-order status change with optional note; explains credit/no-op rules |
| `components/bulk-status-dialog.tsx` | One department status across the resolved selection; shows updated/unchanged/skipped |
| `components/selection-toolbar.tsx` | Count, "select all matching", exclusions, clear, bulk action slot |
| `components/order-activity.tsx` | Paginated assignment table, status-history table, notes panel |
| `selection.ts` / `batch.ts` | Pure state/logic modules (unit-tested), deliberately framework-free |
| `hooks.ts` / `api.ts` / `types.ts` | Query keys, invalidations, typed endpoints, API-shaped interfaces |

### 2.10 Full journey of an order

1. **Precondition.** An admin holds `orders.create_order`; the intended Cutting Man and Operator are active users with active `DepartmentMembership` rows in the respective departments (`rbac` seed creates CUTTING and OPERATOR).
2. **Create.** Admin opens `/orders/new`, picks one or more card images, types a base order number, selects both assignees. The client sends one `POST /orders/` multipart request per image. For each: serializer validates number + image + assignees; service writes the `Order` (original stored at `originals/{uuid}/…`), writes two `AssignmentHistory` rows, generates the card (Pillow, overlay names), and stores it at `generated/{uuid}/order_card_<uuid>.png`. Everything commits together; the API responds 201 with endpoint URLs for both images.
3. **Visibility.** The order is immediately visible to all admins (`orders.view_order @ ALL`) and to each assignee (`@ ASSIGNED` with `assignment_types` limited to their department), and to members of the assigned departments if a role grants `DEPARTMENT` scope. Everyone else gets a 404, not a 403, because the row is filtered out of the queryset.
4. **Work.** The Cutting Man sees the order under `/production`, opens the detail page, and marks cutting `COMPLETED` via `PATCH /orders/{id}/status/` (department auto-derived). The service locks the row, appends `ProductionStatusHistory`, recomputes `overall_status` to `IN_PROGRESS`, and — if a target covers today — writes one `CompletionCredit` per matching target. The Operator does the same independently.
5. **Reassignment.** If the Cutting Man leaves, an admin reassigns via `PATCH /orders/{id}/assign/`. A history row is appended, the pointer moves, the card is regenerated with the new name, the status stays as it was, and prior credits stay with the previous employee.
6. **Completion.** Second department marked `COMPLETED` → `overall_status = COMPLETED`. "My work" hides it from the active tab; reports count it as completed (and "completed today" via the status-history join).
7. **Correction / reopen.** An admin sets a department back to `PENDING`; overall returns to `IN_PROGRESS`; the next genuine `→ COMPLETED` is a new event and credits the then-current assignee, but the `UNIQUE(employee, order, target)` rule prevents double credit for the same period.
8. **Reporting.** Dashboard/report caches are invalidated by the frontend after every create/assign/status change, and the backend aggregates straight from the tables.
9. **End of life.** Via API the order is permanent. Via Django admin it can be deleted, cascading assignment history, status history and notes, and failing with a protected-record error if completion credits reference it.

---

## 3. Multiple image upload — the critical area

### 3.1 Direct answer

**Each image creates an independent `Order` record with its own `original_image`. There is no relationship that lets one order own several images.**

The constraint is structural, not incidental:

```python
original_image = models.ImageField(upload_to=original_image_upload_to)   # scalar, required
```

There is exactly **one** `original_image` column on `orders_order`, one `generated_image` column, and no `OrderImage`-style child table, no JSON list of images, no M2M. Consequently "upload multiple images" can only mean "create multiple orders" unless the schema changes.

The current implementation therefore loops over the selected files on the **client** and calls the existing single-order endpoint once per file. The backend is entirely unaware that a batch exists.

### 3.2 Frontend: how images are selected, numbered and submitted

`frontend/src/features/orders/pages/order-create-page.tsx`

**Selection**
- Native `<input type="file" multiple accept="image/jpeg,image/png,image/webp">` (line 514) plus a drag-and-drop zone that accepts `dataTransfer.files`.
- Accepted files become `DraftImage { id: crypto.randomUUID(), file }` in React state; previews are `URL.createObjectURL()` and are revoked on every change (no leaks).
- `addFiles()` (line 93) rejects:
  - duplicates by **name + size + lastModified** (already in the batch or within the same drop);
  - files that are not JPG/PNG/WebP, or exceed 10 MB (`imageFileError` in `batch.ts:81`);
  - anything beyond `MAX_BATCH_IMAGES = 20` per submission (with a message stating how many were dropped).
- Rejections are listed per file above the submit button; they never block valid files.

**Numbering** (`batch.ts`)

| Rule | Implementation |
|---|---|
| Base number is the single "Order number" field | `draftOrderNumber(base, index)` |
| First image keeps the base **verbatim** | `index <= 0 → trimmed` (single-image behaviour unchanged) |
| Later images get `-2`, `-3`, … | `suffix = "-" + (index + 1)` |
| Never exceeds the backend's 64-char limit | truncates base to `64 - suffix.length`, then adds suffix |
| Empty base yields empty strings | form-level Zod error stops submission |

Each draft's number is **individually editable** (inline input per card). Edits are stored in `numberOverrides` and win over the derived value.

**Pre-submit validation** (`validateBatchOrderNumbers`, `batch.ts:44`)
- empty → "Order number is required."
- > 64 chars → length message
- regex mismatch → character message
- duplicates **inside the batch** → flagged on *every* involved row (not just the second), because either row might be the one to change.

**Submission** (`onSubmit`, line 145)
- Zero drafts → inline error, no request.
- Batch validation failure → per-draft inline errors, no request.
- Otherwise, a **sequential** `for…of` loop of `createOrder.mutateAsync(...)` with one `POST /orders/` per draft, and a live progress `{done,total}` driving the button label `Creating X of M…`.
- **Shared-field failures abort** the loop: if the API returns errors on a field other than `order_number` / `original_image` (i.e. `cutting_man` or `operator`), the whole batch is invalid and the loop stops, rendering the message as a form/field error instead of repeating it N times.
- **Per-image failures do not abort**: the failing draft stays on the form with its error, successful drafts are removed, and their numbers are **pinned** in `numberOverrides` so a retry cannot collide with orders that now exist.
- Fully successful: toast `Order X created.` / `N orders created.`; navigate to the detail page for a single order, else `/orders`.
- Partial success: toast `K of M orders created.` plus an alert listing the failures as `number: message`.

**Why sequential, not `Promise.all`:** the backend has no batch transaction and no idempotency key. A concurrent burst would produce unordered partial results, ambiguous progress, and a higher chance of duplicate-number races between two images in the same batch. Sequential also keeps server image-processing load flat.

### 3.3 Backend: how each image is uploaded and stored

- Transport: `multipart/form-data`, field name `original_image`, one file per request (`ordersApi.create`, `api.ts:58-70`).
- DRF `MultiPartParser` + `ImageField` → `validate_image_file()`:
  1. non-empty and ≤ `MAX_ORDER_IMAGE_SIZE_BYTES` (default **10 MB**, env `MAX_ORDER_IMAGE_SIZE_MB`);
  2. declared content type ∈ `ALLOWED_IMAGE_CONTENT_TYPES` (default `image/jpeg,image/png,image/webp` — verified in settings);
  3. extension ∈ `ALLOWED_IMAGE_EXTENSIONS` (default `jpg,jpeg,png,webp`);
  4. real image via Pillow `verify()`, plus header-only dimension caps `10 000 px` per side and `40 000 000` pixels, with decompression-bomb warnings escalated to errors.
- Storage: Django default `FileSystemStorage` under `MEDIA_ROOT = backend/media`.
  - original → `originals/{order.uuid}/{client filename}`
  - generated → `generated/{order.uuid}/order_card_{uuid4 hex}.png`
  - Because the directory is keyed on the immutable UUID, the client filename cannot escape it; on collision (replacing an original) Django appends a random suffix.
- The original file is written **during `order.save()`**, before history rows and card generation, all inside `transaction.atomic`.

### 3.4 Order-card generation pipeline

`apps/orders/images.py` + `services._generate_and_attach_image`

1. Open `order.original_image` (never the generated file).
2. Re-check dimensions (`ImageLimits.check_dimensions`) before decoding pixels.
3. Convert to RGBA; draw two overlays on a transparent layer:
   - Cutting Man name at `(0.50 w, 0.12 h)`
   - Operator name at `(0.50 w, 0.88 h)`
   - font size ≈ 5 % of image height, shrinking to fit 80 % width, max 2 lines with ellipsis, white fill + black stroke.
4. Alpha-composite, convert to RGB, encode **PNG** (`optimize=True`), wrap in `ContentFile`.
5. Save as `order_card_<uuid>.png`, persist with `update_fields=["generated_image","updated_at"]` so concurrent edits are not overwritten.

Triggered on: creation, every assign/reassign, and replacement of the original. Coordinates are explicitly marked as placeholders — no sample card was ever supplied.

Cost: fully synchronous, one decode + one encode per trigger, twice nothing — on create the original is decoded once. No queue, no thumbnailing, no caching.

### 3.5 Delivery of images (why `<img src>` is not enough)

`MEDIA` is never served by `static()`/web server (`config/urls.py` comment); `MEDIA_ROOT` has no public route. Access goes through:

- `GET /orders/{id}/original-image/` and `…/generated-image/`
- permission `orders.view_media`, object scoped by `get_object()` → 404 for out-of-scope orders
- streams via the storage backend (no path building from input), `Content-Type` from the stored name
- `Cache-Control: private, no-store`
- `?download=1` returns an attachment whose filename is `get_valid_filename(f"{order_number}-{kind}")` + extension, because the stored name (`order_card_<uuid>.png`) is meaningless to a user.

Frontend: `AuthenticatedImage` calls `getObjectUrl()` (bearer token, blob → object URL); downloads go through `downloadMedia()` rather than a plain anchor, because a tokenless link would 401.

### 3.6 Limits and behaviour matrix

| Aspect | Current behaviour |
|---|---|
| Images per order | **exactly 1** original (+1 generated) |
| Images per submission | up to **20**, client-enforced only |
| Server-side batch notion | none |
| Per-file size | 10 MB (server env-configurable, mirrored as a constant client-side) |
| Formats | JPEG, PNG, WebP (server env-configurable; client list hardcoded) |
| Atomicity across images | none — partial success is normal and reported |
| Order-number assignment | base, base-2…base-20; each editable; duplicates blocked in-batch |
| Retry semantics | successful drafts removed; failed drafts keep the image, error and pinned number |
| Idempotency | none (no request key); a resubmit with a new number creates a new order |
| Duplicate-image protection | client-side name+size+lastModified only; the server will happily store the same bytes twice under two orders |
| Concurrency | sequential requests; no parallel upload |
| Progress feedback | per-image counter in the submit button |

### 3.7 What does *not* exist today (relevant to the requirement)

1. **No batch endpoint.** `POST /orders/batch/` or a `files[]` field is not implemented. The server cannot see "one submission of N cards".
2. **No server-side cap on batch size.** A script can call `POST /orders/` unboundedly; the only limits are per-file.
3. **No transactional batch and no compensating cleanup.** If image 7 fails, images 1–6 stay.
4. **No idempotency key or client request id**, so a network retry can duplicate an order.
5. **No image gallery per order.** One order cannot present "front, back, close-up".
6. **No server-provided limits endpoint**; the client hardcodes 10 MB / 20 files / the number regex, duplicating backend policy.
7. **No async processing**; large cards slow the request and, in a 20-image batch, 20 sequential Pillow encode/decode cycles.

### 3.8 If "multiple images per order" is the actual requirement

The current design deliberately chose *one order per image* (see §3.9). Should the business rule change, here is the honest gap analysis — **not implemented, recorded only**:

| Option | Schema change | Pros | Cons / work |
|---|---|---|---|
| **A. Keep 1 order = 1 image (today)** | none | Zero migration; every existing feature (card generation, media permissions, reports, credits) is correct by construction | "One job with several photos" cannot be expressed; operators see N orders |
| **B. `OrderImage` child table** (`order` FK, `image`, `sequence`, `is_primary`, `created_by`, timestamps), `Order.original_image` kept for compatibility / backfilled as the primary | new model + migration + backfill | Real 1:N model; existing endpoints keep working if `original_image` remains the canonical card source | Serializer must expose `images[]`; write endpoints become nested/multi-part; which image feeds the generated card must be defined (`is_primary`); delete/reorder rules; permissions for per-image access; ~1 new viewset or nested actions; admin inline; test matrix |
| **C. JSON array of storage keys on `Order`** | new `JSONField` | Smallest migration | No FK integrity, no per-image metadata, no per-image permissions, poor queries; not recommended |
| **D. Client-only grouping convention** (e.g. shared `order_number` prefix) | none | No code change | Nothing is enforceable; duplicates possible; no UI guarantee; not a real data model |

For option B, the minimum coherent contract would be:
- `POST /orders/` accepts one primary image (unchanged) → `OrderImage(is_primary=True)`;
- `POST /orders/{id}/images/` adds extra images, validated by the same `validate_image_file`;
- `GET /orders/{id}/images/` lists them; `PATCH …/images/{image_id}/` sets primary/reorder; `DELETE` removes (except the primary while it is the card source);
- the generated card is always built from `is_primary`, with the existing regeneration triggers;
- `orders.view_media` must be extended to cover the new image objects (object-scoped, same streaming helper);
- backward compatibility: keep `original_image` populated with the primary image so old clients, reports and existing tests keep working, then deprecate it deliberately.

**That is a schema change and is explicitly outside this read-only audit.**

### 3.9 Important state caveat

The batch upload described in §3.2 is **uncommitted working-tree code**. `git log` shows no commit for it, and `frontend/src/features/orders/batch.ts`, `batch.test.ts`, `selection.ts`, `selection.test.ts`, `components/selection-toolbar.tsx`, `components/bulk-status-dialog.tsx` and `frontend/src/test/` are all untracked. The modified `order-create-page.tsx` is uncommitted too. A fresh clone of `HEAD` would show a **single-file** create form (`<input type="file">` without `multiple`).

Anyone reviewing or deploying this feature must treat it as pending review, not shipped.

### 3.10 Evidence index for this section

| Claim | Evidence |
|---|---|
| One image per order | `backend/apps/orders/models.py:51` (scalar `ImageField`), migration `0001` |
| Client loops `POST /orders/` | `frontend/src/features/orders/pages/order-create-page.tsx:145-202` |
| 20-image cap, numbering, validation | `frontend/src/features/orders/batch.ts:12-95` |
| `multiple` file input + drag/drop | `order-create-page.tsx:93-140`, `:506-522` |
| Sequential + progress | `order-create-page.tsx:172-200` |
| Shared-error abort | `order-create-page.tsx:184-194` |
| Failure pinning / partial success | `order-create-page.tsx:204-226` |
| Upload validation | `backend/common/utils/file_validation.py`, `apps/orders/images.py` (`ImageLimits`) |
| Image limits from settings | `config/settings/base.py:293-305` |
| Path keyed on UUID | `apps/orders/models.py:33-41` |
| Generation pipeline | `apps/orders/images.py:143-228`, `services.py:56-70` |
| Secure streaming | `apps/orders/views.py:330-395` |
| No batch endpoint | `config/api_urls.py`, `apps/orders/views.py` (router actions only) |

---

## 4. Authorization matrix for order operations

Derived from `permission_map` + seeded system roles (a custom role can differ; this is the default).

| Operation | Permission key | Default ADMIN | Default CUTTING_MAN | Default OPERATOR |
|---|---|---|---|---|
| List/read orders | `orders.view_order` | ALL | ASSIGNED (cutting only) | ASSIGNED (operator only) |
| Create order | `orders.create_order` | ✅ ALL | — | — |
| Edit number / replace original | `orders.edit_order` | ✅ ALL | — | — |
| Assign / reassign | `orders.assign_order` | ✅ ALL | — | — |
| Update department status | `production.update_status` | ✅ ALL (must name department) | ✅ ASSIGNED cutting | ✅ ASSIGNED operator |
| Bulk status | `production.update_status` | ✅ | ✅ (own orders only) | ✅ (own orders only) |
| View status history | `production.view_status_history` | ✅ | ✅ | ✅ |
| View assignment history | `orders.view_assignments` | ✅ | ✅ | ✅ |
| View notes / add note | `orders.view_notes` / `orders.create_note` | ✅ | ✅ (own dept) | ✅ (own dept) |
| View images | `orders.view_media` | ✅ | ✅ | ✅ |
| Delete order | `orders.delete_order` | declared but **no endpoint** | — | — |

Enforcement layers, all three active: route guard (frontend), `RBACPermission.has_permission` (endpoint), `EffectiveAccess.filter_queryset` + `has_object_permission`/service rules (row).

---

## 5. Consistency and data-integrity guarantees

| Guarantee | Mechanism | Strength |
|---|---|---|
| `overall_status` always matches department statuses | `Order.save()` **and** DB `CheckConstraint` | Strong (DB-enforced) |
| Order numbers unique | serializer pre-check + `unique=True` | Strong, but see §7.1 for the 500 path |
| Every assignment change is recorded | `assign_employee` writes history before pointer, inside `atomic` | Strong |
| Every real status transition is recorded | `update_department_status` writes history in the same transaction | Strong |
| Completion credit not duplicated | `UNIQUE(employee, order, target)` | Strong |
| Concurrent status updates serialised | `SELECT FOR UPDATE` + re-check against locked row | Strong |
| Concurrent reassignments serialised | none | Weak (§7.6) |
| Target periods cannot overlap | service check + `btree_gist` exclusion (per docs), row lock on employee | Strong |
| Upload is a real, bounded image | size + type + extension + Pillow verify + dimension/pixel cap | Strong |
| Images not publicly reachable | no media route + authenticated streaming endpoints + object scoping | Strong |
| Files and DB rows commit together | — | **Not guaranteed** (§7.2) |

---

## 6. How the whole thing fits together (one-paragraph architecture summary)

A React 19 SPA talks JSON/multipart to a single Django 5.2 + DRF service under `/api/v1/`. Every request is authenticated with a short-lived JWT, and authorization is resolved per request from a fully dynamic RBAC graph (roles → permissions → scopes, plus per-user restrictions and department memberships) that compiles into SQL filters, so inaccessible rows never leave the database. Orders are UUID-keyed rows with a human order number, exactly one original card image, one generated card image, two department assignments and two department statuses whose combination is a derived, DB-constrained overall status. Creation, assignment and status changes are service-layer transactions that also append immutable history rows and (for completion) a deduplicated credit ledger. Images are processed synchronously with Pillow and served only through permission-checked, object-scoped streaming endpoints. Multi-image file selection is handled entirely on the client as N sequential single-order creations with client-side numbering, validation and partial-failure recovery — the backend still knows nothing about "batches", and an order still owns exactly one image.

---

## 7. Findings, risks and gaps

Severity is my judgement based on impact × likelihood in the current code.

### 7.1 Order-number race returns HTTP 500 — **Medium**

`OrderCreateSerializer.validate_order_number` / `OrderUpdateSerializer.validate_order_number` do a `SELECT … EXISTS` and then the insert happens later. Two concurrent requests with the same number can both pass validation; the loser hits the DB `unique` constraint and raises an unhandled `IntegrityError` inside `create_order`, surfacing as a 500 instead of a clean 400.

- Evidence: `apps/orders/serializers.py:125-131`, `:171-179`; `apps/orders/services.py:95-99`; `views.create()` has no `IntegrityError` handling.
- Aggravating factor: with the new client-side batch loop, a user can submit up to 20 creates in quick succession — not concurrent, so this is mainly a multi-admin/multi-tab risk.
- Fix direction (not applied): catch `IntegrityError` around the create and re-key it to `order_number`; or rely on the constraint and drop the pre-check; or use `get_or_create` semantics. No schema change needed.

### 7.2 Files survive a rolled-back transaction — **Medium (low likelihood, silent effect)**

`Order.save()` writes the original to storage *before* history rows and card generation complete. If generation raises (e.g. a corrupt-but-`verify()`-passing image, or a disk-full/storage error), `transaction.atomic` rolls the DB back but the file remains under `originals/{uuid}/`. Replacing an original likewise leaves the previous file. No cleanup task, no orphan sweep, no storage reconciliation exists.

- Evidence: `apps/orders/services.py:73-112` (`@transaction.atomic` around `order.save()` + `_generate_and_attach_image`).
- Also true for `generated_image`: a replaced original regenerates a new file and orphans the old one.

### 7.3 The order lifecycle is not audited — **Medium**

`apps/audit` is used by `accounts` and `rbac` services only (verified by grep: `record(` appears in `accounts/services.py`, `accounts/views.py`, `rbac/services.py`). Nothing in `apps/orders` or `apps/production` writes an `AuditLog`. So "who changed this order's status to COMPLETED, and when" is available from `ProductionStatusHistory`, but "who viewed/created/deleted or bulk-updated these 400 orders" is not; bulk updates are particularly opaque (one request, N history rows, no audit event, no actor-level record of the selection).

- Evidence: `apps/audit/models.py` (append-only design), `apps/audit/services.py::record`, absence of imports in `orders`/`production`.
- Note the design is otherwise ideal for it: `record(actor, action, target, before/after, request_id)`.

### 7.4 `orders.delete_order` is declared but unreachable — **Low (dead permission)**

The 42-key catalogue declares `orders.delete_order` with `ALL` scope, which the seeded ADMIN role therefore grants; no endpoint consumes it (`http_method_names` omits `delete`, no `destroy` override). The frontend also exposes no delete action. Net effect: an operator reading the permission matrix will believe orders can be deleted through the API when they cannot; and the only deletion path (Django admin) ignores this permission entirely.

- Evidence: `apps/rbac/constants.py` (`orders.delete_order`), `apps/orders/views.py:82`, `apps/orders/admin.py` (`OrderAdmin` registered).

### 7.5 No API throttling outside login — **Medium**

`REST_FRAMEWORK` has no `DEFAULT_THROTTLE_CLASSES`/`RATES`; only `/auth/login/` is protected (`LoginAttempt`, 15/15 min). `POST /orders/` is the most expensive endpoint in the system (multipart parse + Pillow decode + PNG encode + 3 DB writes + 2 file writes). A single authenticated employee with `orders.create_order`, or a compromised token, can drive sustained CPU/disk load; the 20-image client cap is not a security control.

- Evidence: `config/settings/base.py` `REST_FRAMEWORK` block; `apps/accounts/auth.py` throttling constants.

### 7.6 Concurrent reassignment has no row lock — **Low**

`assign_employee` reads `previous = getattr(order, field)` from the in-memory instance and writes history + pointer without `select_for_update`, unlike `update_department_status`, which locks and re-verifies. Two simultaneous reassignments of the same department can both append history and the pointer ends up as the last writer; the audit trail stays internally plausible but the "previous" of the second row may be stale.

- Evidence: `apps/orders/services.py:115-144` vs `apps/production/services.py:135-140`.

### 7.7 Nothing prevents `cutting_man == operator` on the same order — **Low / business question**

Both FKs are independent and `resolve_assignee` only checks department membership. A user with memberships in both departments (possible via RBAC) can be assigned to both roles on one order, which skews "who completed what" and lets one person finish an order alone.

- Evidence: `apps/orders/services.py:21-53`, `models.py:57-72`; no cross-field check in `OrderCreateSerializer.validate` or `assign_employee`.

### 7.8 Documentation drift — **Low, but misleading for new work**

- `docs/architecture.md` still says *"accounts — custom User, roles (ADMIN / CUTTING_MAN / OPERATOR)"* and *"production — … problem notes"*, and labels permissions *"Role-based + object-level"*, while the code is fully dynamic RBAC and notes are general order notes.
- `docs/business-rules.md` says *"An ADMIN cannot be assigned as Cutting Man or Operator"* and *"an employee's department is always derived from their role"*. The code does **not** forbid an admin (or anyone) from being assigned — it only requires an active membership — and derives departments from `DepartmentMembership`, not from a role.
- `README.md` (root) still claims *"this repository currently contains only the backend & REST API. No web/mobile frontend is included"*, which is false now.
- `docs/business-rules.md` also predates bulk status and multi-image creation; neither is documented there.

### 7.9 "My work" filters only the first 100 orders client-side — **Medium**

`my-work-page.tsx` requests `page_size: 100` sorted by `-updated_at`, then filters by current assignment in JavaScript and paginates in memory. Beyond 100 accessible orders, the counts ("Assigned to you", "Awaiting your action") and the list are wrong; there is an alert, but no server-side `assigned_to=me` filter exists to fix it properly. An employee with `ASSIGNED` scope is naturally bounded, but an admin with `ALL` scope who visits `/production` sees a truncated, misleading slice (and every admin has `production.update_status`).

- Evidence: `frontend/src/features/production/pages/my-work-page.tsx:110-160`; `OrderListParams` has no assignee filter.

### 7.10 Client-side duplication of backend policy — **Low**

The order-number regex, 64-char limit, 10 MB limit and accepted MIME list are re-declared in at least three places: `batch.ts`, `order-details-page.tsx` (`ORDER_NUMBER_PATTERN`, `MAX_IMAGE_BYTES`, `ACCEPTED_TYPES`), and the backend (`serializers.py`, `settings/base.py`). They are currently consistent, but nothing keeps them so, and the 20-image cap exists only on the client.

- Evidence: `frontend/src/features/orders/batch.ts:12-19`, `pages/order-details-page.tsx:66-68`.

### 7.11 Batch creation is not idempotent — **Low/Medium (operational)**

No client request id, no dedupe key. If the network drops after the server created an order but before the response arrived, the client shows a failure, keeps the draft, and a retry with a changed number creates a second order. Numbers are the only natural key, and the user is free to edit them.

- Evidence: `order-create-page.tsx:172-226`; `ordersApi.create` sends no idempotency header.

### 7.12 Image processing is in the request path — **Medium (performance, not correctness)**

Each create/assign/reassign decodes the original, composites and encodes a PNG. With a 10 MB / 40 MP source this can take hundreds of milliseconds to seconds on a modest server; a 20-image batch multiplies it by 20 (sequentially, by client design). No worker, no queue, no size reduction before generation, no caching of the generated card.

- Evidence: `apps/orders/images.py`, `services._generate_and_attach_image` called from three write paths.

### 7.13 Minor / cosmetic

- `order_number` declares both `unique=True` and `db_index=True` (redundant index declaration).
- `OrderSerializer.created_by` is typed `UserRef | null` in TypeScript but is a required FK in the model — the nullable type is defensive, not factual.
- `OrderUpdateSerializer` is a `ModelSerializer` restricted to two fields; `extra_kwargs` marks both optional, which is correct for PATCH but means `PATCH {}` is an accepted no-op request (returns 200, no change).
- `apps/orders/urls.py` is an empty file (routing lives solely in `config/api_urls.py`) — harmless but confusing.
- `_serve_order_image` guesses content type from the *stored filename*, not the file's bytes; a PNG stored with a `.jpg` name would be served as `image/jpeg` (browsers sniff, so low impact).
- Bulk status iterates `resolved.order_by("pk").iterator()` and updates rows during iteration; safe today (pk-ordered, chunked) but worth a comment, since updating a queryset mid-iteration is a known foot-gun.

---

## 8. Recommendations (ordered, no implementation performed)

1. **Decide the business rule explicitly**: "one order per card image" (current, zero migration) vs "one order, many images" (§3.8 option B, real migration). Everything else follows from this.
2. **If keeping N-orders-per-batch**: promote the batch loop into a documented concept — add a server-side batch cap or throttle, an idempotency key, and an audit event per created order; and document the suffix convention in `docs/business-rules.md`.
3. **Fix the 500 path** on duplicate order numbers (catch `IntegrityError` → 400 field error).
4. **Add a cleanup story** for orphaned originals/generated files (management command or storage lifecycle rule).
5. **Wire order lifecycle events into `apps/audit`** (create, assign, status change, bulk update, image replacement) — the infrastructure already exists and is unused here.
6. **Either implement or remove `orders.delete_order`**, so the permission catalogue reflects reality.
7. **Add DRF throttling** for write endpoints, starting with order creation.
8. **Lock the order row in `assign_employee`** to match the status service's concurrency discipline.
9. **Server-side "assigned to me" filter** (or an explicit `assignment=me` query param) so "My work" is correct beyond 100 orders.
10. **Refresh stale docs** (`architecture.md`, `business-rules.md`, root `README.md`) — they are the entry point for anyone extending this system.

---

## 9. Appendix

### 9.1 Order-related file inventory

| Layer | Files |
|---|---|
| Models | `backend/apps/orders/models.py`, `backend/apps/production/models.py`, `backend/apps/targets/models.py` |
| Services | `backend/apps/orders/services.py`, `backend/apps/production/services.py`, `backend/apps/targets/services.py` |
| Selectors | `backend/apps/orders/selectors.py`, `backend/apps/production/selectors.py` |
| Serializers | `backend/apps/orders/serializers.py`, `backend/apps/production/serializers.py` |
| Views | `backend/apps/orders/views.py`, `backend/apps/reports/views.py` |
| Image pipeline | `backend/apps/orders/images.py`, `backend/common/utils/file_validation.py` |
| Routing | `backend/config/api_urls.py`, `backend/config/urls.py` |
| Migrations | `backend/apps/orders/migrations/0001_initial.py`, `0002_order_chk_order_overall_status_consistent.py`, `backend/apps/production/migrations/0001_initial.py`, `backend/apps/targets/migrations/0001_initial.py` |
| Backend tests | `backend/apps/orders/test_api.py` (66 tests, 12 classes), `test_api.py` in `production`, `targets`, `rbac`, `accounts` |
| Frontend | `frontend/src/features/orders/{api,hooks,types,selection,batch}.ts(x)`, `pages/{orders-list,order-create,order-details}-page.tsx`, `components/{assign-dialog,status-dialog,bulk-status-dialog,selection-toolbar,order-activity}.tsx`, `frontend/src/features/production/pages/my-work-page.tsx`, `frontend/src/components/shared/authenticated-image.tsx` |
| Frontend tests | `frontend/src/features/orders/{selection,batch}.test.ts`, `frontend/src/features/orders/components/selection-toolbar.test.tsx` |

### 9.2 Enumerations

- `Department`: `CUTTING`, `OPERATOR`
- `ProductionStatus`: `PENDING`, `COMPLETED`
- `OverallStatus`: `PENDING`, `IN_PROGRESS`, `COMPLETED`
- `PeriodType`: `DAILY`, `WEEKLY`, `MONTHLY`
- `NoteDepartment`: `GENERAL`, `CUTTING`, `OPERATOR`
- Scopes: `ALL`, `ASSIGNED`, `CREATED_BY_ME`, `DEPARTMENT`, `OWN_PROFILE`
- System roles: `ADMIN`, `CUTTING_MAN`, `OPERATOR`

### 9.3 Configuration values that shape order behaviour

| Setting | Default | Source |
|---|---|---|
| `PAGE_SIZE` | 20 (cap 200) | `base.py`, `common/pagination.py` |
| `MAX_ORDER_IMAGE_SIZE_BYTES` | 10 MB | `base.py:293` |
| `MAX_ORDER_IMAGE_PIXELS` | 40 000 000 | `base.py:297` |
| `MAX_ORDER_IMAGE_DIMENSION` | 10 000 px | `base.py:298` |
| `ALLOWED_IMAGE_EXTENSIONS` | jpg, jpeg, png, webp | `base.py:299` |
| `ALLOWED_IMAGE_CONTENT_TYPES` | image/jpeg, image/png, image/webp | `base.py:302` |
| `FILE_UPLOAD_MAX_MEMORY_SIZE` | 5 MB (in-memory threshold, not a limit) | `base.py` |
| Access token / refresh | 60 min / 7 days, rotating | `SIMPLE_JWT` |
| `TIME_ZONE` | Asia/Dhaka | `base.py` |
| `MAX_BATCH_IMAGES` | 20 (client only) | `frontend/src/features/orders/batch.ts:19` |
| `SELECTION_PREVIEW_LIMIT` | 200 ids | `apps/orders/views.py` |
| `MAX_SELECTION_IDS` / `MAX_BULK_STATUS_ORDERS` | 1000 / 1000 | `apps/orders/serializers.py` |
| `BULK_FAILURES_PREVIEW_LIMIT` | 25 | `apps/orders/views.py` |

### 9.4 Reproducing this audit

```bash
# structure & stack
cat README.md frontend/README.md
sed -n 1,220p backend/config/settings/base.py

# order domain
cat backend/apps/orders/models.py backend/apps/orders/serializers.py
cat backend/apps/orders/services.py backend/apps/orders/images.py
cat backend/apps/production/services.py backend/apps/rbac/access.py backend/apps/rbac/scopes.py

# multi-image path
cat frontend/src/features/orders/batch.ts
sed -n 60,240p frontend/src/features/orders/pages/order-create-page.tsx

# verification
cd backend && .venv/bin/python -m pytest -q          # 251 passed
cd frontend && npm test                             # 37 passed
```

---

*End of report. No project source file was modified in the course of this audit.*
