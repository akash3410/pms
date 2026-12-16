# Business Rules

This document is the single source of truth for business logic. Where the
original specification left a business-critical detail open, the **resolved
decision** is recorded in [Ambiguities & Resolutions](#ambiguities--resolutions).

## Roles

| Role        | Capabilities |
|-------------|--------------|
| **ADMIN**   | Full access: orders, images, employees, assignments, reassignment, targets, reports, notes, deactivation. |
| **CUTTING_MAN** | View only currently-assigned orders; update only cutting status; add cutting problem notes; view history of accessible orders. |
| **OPERATOR** | View only currently-assigned orders; update only operator status; add operator problem notes; view history of accessible orders. |

An ADMIN cannot be assigned as Cutting Man or Operator.

## Order lifecycle

1. **Create** (ADMIN): unique `order_number`, one or more original order-card
   images, Cutting Man, Operator, created_by, timestamp. Images are normal
   multipart uploads; type, size and dimensions are validated server-side.
2. **Assign** (ADMIN): exactly one Cutting Man and one Operator, both validated
   (correct role, active). Initial assignment at creation writes the first
   `AssignmentHistory` rows.
3. **Image processing**: a generated order-card image is produced from each
   **original** image, overlaying the **order number** (the human-readable
   `order_number`, never the UUID), the Cutting Man's name and the Operator's
   name at configurable positions. Rules:
   - Never modify the original image.
   - Always generate from the original, never from a generated image.
   - Regenerate on any assignment/reassignment change, order-number change, and
     when an image is added or replaced.
   - Preserve the exact pixel width/height, aspect ratio and transparency; no
     resizing, cropping or stretching. Handle long names; configuration (font,
     size, colour, alignment, coordinates) lives in one central place
     (`apps/orders/images.py`).
   - The pre-submission preview endpoint uses this same renderer, so a preview
     and the stored card are produced by identical code.

## Task-based Order Grouping

A **Task** is a grouping/container entity that organizes Orders created through
a single order creation operation. It provides centralized access to all
associated Orders and their images.

### Task rules

1. **Task is NOT a production unit.** Order remains the only production entity.
2. **Task does NOT own:** Cutting Man assignment, Operator assignment, production
   status, completion status, production history, assignment history, completion
   credits, or employee targets.
3. **Task aggregate summaries are derived** from associated Orders, not
   independently maintained.
4. **Task must never be counted as an additional Order** in production reports,
   dashboards, employee performance, targets, or My Work.
5. **Task must never generate its own completion credit.**
6. **Task must never independently assign work** to Cutting Man or Operator.

### Task creation rules

- One Task is created automatically per **submission** of the Order Creation
  form, never per image and never inside the per-order loop.
- **Separate Orders mode**: 1 Task → N Orders (each Order is independent). The
  whole batch is submitted in one request and every successfully created Order
  references that one Task.
- Partial failure keeps the rule: one Task, only the successful Orders belong to
  it, and failures are reported per item without creating extra Tasks.
- **Combined Order mode**: 1 Task → 1 Order (with N images).
- **Single Order mode**: 1 Task → 1 Order (with 1 image).
- Empty Tasks are never created (if no Order is successfully created, no Task).

### Task number

- Unique human-readable identifier: `TASK-0001`, `TASK-0002`, etc.
- Auto-generated server-side with concurrency safety (IntegrityError retry).
- Separate from Order Number sequence.

### Historical orders

- Orders created before Task existed have `task = NULL`.
- They remain fully accessible and functional.
- No artificial Tasks are created for historical Orders.

### Navigation

- After successful Order creation, redirect to the Task Details page.
- Task Details provides centralized access to all associated Orders and images.
- Individual Order Details remains fully functional (Task is additional layer).

## Order creation modes

Both modes are available in the same Order Creation form and are equally
supported.

| Mode | Input | Result |
|------|-------|--------|
| **Separate Orders** (existing) | N images | N independent orders, each with its own order number (base number plus a numeric suffix after the first), assignments and lifecycle |
| **Single Combined Order** (new) | N images + one order number | **1 order** owning N images; all share that number and the same Cutting Man/Operator |

### Combined-order business rule

A combined order containing five images is still **one order**. It counts as:

- 1 order / 1 production job,
- 1 Cutting assignment and 1 Operator assignment,
- 1 order-level production lifecycle (`cutting_status`, `operator_status`,
  `overall_status`),
- 1 completion credit per employee/target under the existing order-level rules.

It must **not** count as five orders, five production jobs or five credits.
Production dashboards, My Work, employee performance, targets and reports all
aggregate on `Order` rows, so they count it once. Per-image production tracking
is deliberately not introduced.

Images are stored in `orders.OrderImage` (one row per image). Each row has its
own original, its own generated card and a stable `position`. An order always
keeps at least one image. Editing an order never creates another order, and no
image can be shared between orders.

### Image downloads

Every generated image is downloadable on its own through the authenticated media
endpoint (`?download=1`). "Download all" triggers one separate browser download
per generated image (never a ZIP), sequentially, reports per-file failures and
reports progress.
4. **Work** (employees): each department updates only its own status
   (PENDING ↔ COMPLETED), may add a problem note, and may reopen work.

## Overall status (derived, server-side only)

| Cutting   | Operator  | Overall     |
|-----------|-----------|-------------|
| Pending   | Pending   | PENDING     |
| Completed | Pending   | IN_PROGRESS |
| Pending   | Completed | IN_PROGRESS |
| Completed | Completed | COMPLETED   |

Clients cannot set `overall_status` directly.

## Assignment / reassignment

- Validates new employee's role matches the department and the employee is active.
- Updates the **current** assignment on `Order`.
- Appends an immutable `AssignmentHistory` row (previous, new, assigned_by, time).
- Regenerates the generated image.
- Runs atomically (`transaction.atomic()`).
- Reassignment **never** transfers prior completion credit; history stays with
  the employee who actually performed the work. Reassignment also preserves the
  department's current status (see Rule B above).

## Work sequencing

An order's operator department cannot be set to `COMPLETED` while its cutting
department is still `PENDING`. Operators (every actor without `ALL` scope on
`production.update_status`) receive a `400` explaining that cutting is not
completed yet. In a bulk update such an order is counted as `skipped` with its
reason, and the rest of the selection still proceeds.

Administrators (`ALL` scope) keep the documented override and may complete
either department in any order.

The rule is directional per department and covers both hand-offs:

- Operator `-> COMPLETED` is blocked while cutting is `PENDING`.
- Cutting `-> PENDING` is blocked once the operator is `COMPLETED`, because the
  finished operator work must not be invalidated by reopening the cut.

So if cutting is reopened after the operator already completed, only an
administrator can do it; the operator can still reopen their own department.

## Production status history

Every **real** transition is appended to immutable `ProductionStatusHistory`
(Pending→Completed, Completed→Pending, Pending→Completed again). Only the
currently assigned employee for that department may change it (enforced
server-side; an employee's department is always derived from their role, never
taken from the client). Status update + history creation (+ eligible credit) are
atomic.

### Status transitions & completion credit (confirmed — Batch 2)

- **Rule A — admin completion.** When an **Admin** sets a department to
  `COMPLETED` (a real transition), the employee **currently assigned** to that
  department receives the `CompletionCredit`, subject to the normal target
  eligibility rules. The actor never redirects the credit: an Admin who is not
  the assignee earns nothing (an Admin cannot be an assignee in the first place).
- **Rule B — reassignment after completion (preserve).** Reassignment changes
  only the assignee, never the status. If a department is already `COMPLETED`
  and its assignee changes: it stays `COMPLETED`, no new completion event is
  created, the new assignee receives **no** credit, and the previous assignee's
  historical credit is **not** transferred or deleted. To repeat the work, an
  Admin explicitly sets the department back to `PENDING`; a subsequent genuine
  `PENDING → COMPLETED` transition is a **new** completion event and may credit
  the then-current assignee under the normal target rules.
- **Rule C — no-op request.** If the requested status equals the current status
  (for **any** status, not just `COMPLETED`), the request succeeds but is a
  **no-op**: no `ProductionStatusHistory` row, no `CompletionCredit`, and no
  completion metadata/timestamp changes.

Completion credit is only ever created on a real transition **into** `COMPLETED`;
merely being `COMPLETED` (or re-requesting `COMPLETED`) never creates credit.

## Employee targets

Targets are **employee-level** only (no factory/department aggregate targets)
and are measured in **completed orders** (one eligible department completion =
one `CompletionCredit`). See `docs/target-system.md` for the full architecture.

### Recurring configuration (current model)

- A `TargetConfiguration` is created once per `(employee, department)` and holds
  independent **daily** and **weekly** targets. The weekly target is never
  derived from the daily target.
- It recurs indefinitely until paused/deactivated. Daily periods are the local
  calendar day; weekly periods are Monday 00:00:00 through Sunday 23:59:59.
- Creation starts at the **next boundary**, never on the creation day: the
  daily target starts the next calendar day and the weekly target the next
  Monday (a configuration created on Sunday starts both on Monday). Updates use
  the same boundaries (daily tomorrow, weekly next Monday). No period is ever
  created for a day that has already passed.
- A weekly period is always a **complete Monday–Sunday week** carrying the whole
  configured weekly target. There is no partial-week target and no proration.
  A weekly update made on a Monday therefore applies from the following Monday.
- Periods are materialised lazily and idempotently (reading targets or recording
  a completion); no scheduler is required. Historical and running periods are
  never rewritten.
- **No holiday or off-day adjustment:** holidays and the weekly off-day are
  recorded on a shared calendar but do not reduce, remove or prorate a recurring
  daily or weekly target. Daily periods exist for every calendar day. Legacy
  periods generated under the old rule keep their stored figures.
- **Replacement configuration:** the old configuration keeps its history and
  stops at the next boundary; the replacement keeps nothing of the old week and
  starts its first full weekly period on the next Monday.
- **Pause/resume:** pause stops future periods; resume restarts at the next
  daily/weekly boundary with no backfill.
- **Employee lifecycle:** deactivation pauses configurations, reactivation never
  resumes them automatically, and ending a department membership pauses that
  department's configuration. A new department needs an explicit new
  configuration.

Legacy manually created targets (`configuration = NULL`) remain valid period
records with `period_type` DAILY, WEEKLY or MONTHLY. `MONTHLY` is report-only for
new work: there is no monthly target configuration, and monthly performance is
reported from each credit's actual completion date.

**Periods are read-only:** `GET /api/v1/targets/` and `GET
/api/v1/targets/{id}/` are the only methods. `POST`, `PUT`, `PATCH` and `DELETE`
return `405` for every role, superusers included, and Django Admin exposes no
add/change/delete action. A target changes only through an effective-dated
`TargetConfiguration` operation, and a historical correction is a credit
reversal, never a period edit.

**Completion-date rule:** credit is based on the **actual local completion date**
(the day the employee marked their department Completed), **not** the assignment
date or order creation date. All dates use `Asia/Dhaka` via
`timezone.localdate()`.

**Required periods before credit selection:** a completion materialises the
employee's active configurations for the credit date *before* any period is
selected. The first completion of a new day therefore always writes both its
daily and its weekly credit; an existing weekly period can never hide a missing
daily period. Lost historical credits are never back-filled automatically —
`python manage.py diagnose_missing_daily_credits` reports them read-only.

**Duplicate prevention:** a single order cannot earn more than one credit for
the same employee + department + target period, even after reopen/re-complete.
Enforced by `CompletionCredit UNIQUE(employee, order, target)`.

**Attribution integrity:** a credit's employee, department and credit date must
match the target period it points to. The credit service refuses a mismatch and
`CompletionCredit.clean()` enforces the same rule for admin/ORM writes.

**Reassignment:** prior credits remain with the original employee. A genuine
completion after reassignment credits the **current assignee**; a reassignment
does not award past completions to the new employee or create credits
retroactively.

**Correction:** a credit is never deleted. `POST
/api/v1/target-credits/{id}/reverse/` (permission `targets.correct_credits`)
requires a reason, records actor/timestamp/reason and excludes the row from
achievement.

**Target integrity:** overlapping ranges for the same
`(employee, department, period_type)` are rejected (row lock plus a PostgreSQL
exclusion constraint with `btree_gist`), and generated periods are additionally
unique per `(configuration, period_type, start_date)`. Only one non-deactivated
configuration may exist per `(employee, department)`, so an employee can hold
targets in several departments but never two live configurations in the same
department. Daily and weekly tracks are independent revisions of that
configuration, and deactivated configurations plus superseded revisions are
retained.

**Generated periods are read-only:** changing a configuration is the only way
to change future targets. Legacy manually created periods keep the old
credit-attribution immutability rule: once credited, `employee`, `department`,
`period_type` and the date range are immutable (`400`); `target_count` stays
editable for legacy rows only.

## Data integrity safeguards

- **Overall status consistency:** `overall_status` is always derived from the two
  department statuses and is additionally enforced by a database `CHECK`
  constraint (`chk_order_overall_status_consistent`). Application code never uses
  bulk `UPDATE` for status; the production service layer is authoritative.
- **Order number format:** admin-supplied, required, case-sensitive unique, 1–64
  chars, must start with an alphanumeric and then allow only letters, digits,
  spaces, `-` and `_`. Path separators, traversal sequences, control characters
  and other unsafe filename characters are rejected with a `400`. Upload storage
  paths are keyed on the order's immutable UUID, not `order_number`.
- **Image limits** (size, dimensions, pixels, allowed formats) are centralised in
  `apps/orders/images.py` (`ImageLimits`) and applied to both upload validation
  and generation; decompression-bomb warnings/errors are rejected safely.

## Deployment prerequisite

The target period constraints require the PostgreSQL `btree_gist`
extension (trusted in PostgreSQL 13+). The migration installs it with
`CREATE EXTENSION IF NOT EXISTS btree_gist`; on managed PostgreSQL ensure the
extension is permitted/allow-listed or pre-create it with an administrative role.

## Deactivation

`is_active=False` blocks login and new assignments. Existing assignments and all
history are retained.

## Role changes

An employee's `role` (`ADMIN` / `CUTTING_MAN` / `OPERATOR`) may be changed by an
Admin, but **not** while it would invalidate a current assignment:

- An employee with an **active** (not-yet-completed) Cutting assignment cannot be
  changed to any role other than `CUTTING_MAN`.
- An employee with an **active** Operator assignment cannot be changed to any role
  other than `OPERATOR`.
- Attempts return a `400` validation error; the system never silently reassigns
  orders and never deletes `AssignmentHistory`. Reassign the employee's orders
  first, then change the role. Non-role fields (`full_name`, `employee_code`,
  `email`, `is_active`) remain freely editable.

## Completion-credit protection

`CompletionCredit` is immutable historical attribution and must never be deleted
or rewritten:

- `CompletionCredit.target` uses `on_delete=PROTECT`, so deleting an
  `EmployeeTarget` that has credits raises `ProtectedError` (the credits are
  preserved).
- The Django admin blocks deletion of both `CompletionCredit` records and any
  `EmployeeTarget` that has earned credits.
- Existing credit rows are never modified by any endpoint.

## Ambiguities & Resolutions

| # | Ambiguity | Resolution |
|---|-----------|------------|
| 1 | Order number source | Admin-supplied, required, case-sensitive unique. |
| 2 | Target scope | An employee may hold targets in different departments; for the same `(employee, department, period_type)` date ranges must not overlap and only one live configuration is allowed. |
| 3 | Credit when no target exists in period | Completion still recorded in status history; no `CompletionCredit` (no target to attach). |
| 4 | Note visibility | Admin: all notes. Employee: notes on currently-assigned orders only. |
| 5 | Deactivation effect on assignments | Existing assignments/history kept; login & new assignment blocked. |

> If a future business decision changes any rule above, update this file and
> the corresponding service + tests together.