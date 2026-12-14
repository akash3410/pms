# Recurring Employee Target System

This document describes the employee-level recurring target system implemented in
`apps.targets`, the web client (`frontend`) and the mobile client (`cpmsapp`).

## 1. Business requirements

- Targets are **employee-level** only. There are no factory, department or
  production-line aggregate targets.
- The measurement unit is **completed orders**: one eligible department
  completion equals one `CompletionCredit`.
- Daily and weekly targets are configured **independently**. The weekly target is
  never derived as `daily × working days`.
- A target is configured once and recurs automatically until it is paused,
  deactivated, or the employee becomes inactive.
- All business dates use the backend timezone (`Asia/Dhaka` by default) and
  `timezone.localdate()`; browser UTC dates are never authoritative.

## 2. Target configuration architecture

```
TargetConfiguration (employee, department, status,
                      daily_target, weekly_target, boundaries)
        │
        ├── TargetConfigurationRevision (period_type, target_count, effective_from)
        │
        └── EmployeeTarget (period record: start/end, base/adjusted target,
                            working days, excluded dates)
                    │
                    └── CompletionCredit (employee, order, credit_date,
                                          is_reversed, reversal_reason)
```

- `TargetConfiguration` is the persistent setting for one employee and one
  department. A partial unique constraint allows only one non-deactivated
  configuration per `(employee, department)`.
- `EmployeeTarget` remains the **period record** and the target of every
  completion credit. Legacy manual targets have `configuration = NULL` and keep
  working unchanged.
- `TargetConfigurationRevision` stores effective-dated values. Materialisation
  picks the newest revision whose `effective_from` is on or before the period
  date, so a change today never rewrites a period that already exists.
- `TargetStatus`: `ACTIVE`, `PAUSED`, `INACTIVE` (deactivated). Deactivation
  preserves the row and all history.

## 3. Daily and weekly recurrence

| Period | Boundaries | Activation/update rule |
| --- | --- | --- |
| Daily | Local calendar day 00:00–23:59 | Starts today on creation; a change starts tomorrow |
| Weekly | Monday 00:00 – Sunday 23:59 | Starts today (rest of the week, prorated) on creation; a change starts next Monday |

A configuration created on Wednesday 16 December starts the daily target that
day and opens a weekly period for 16–20 December, prorated by the working days
that remain (50 × 4/6 = 33). A change made on Wednesday starts the daily value on
Thursday and the weekly value the following Monday. A period is never created
for a day that has already passed.

## 4. Period generation

Period creation is **lazy, deterministic and idempotent**:

- Reading target periods, configurations or reports calls
  `materialize_all()` / `materialize_configuration()`.
- Recording a completion materialises the period first if it is missing.
- `python manage.py materialize_targets` is available for explicit pre-warming,
  but correctness never depends on it and no cron/Celery/Redis is required.
- Materialisation stops at the local today; future periods are never created.
- `daily_materialized_through` / `weekly_materialized_through` high-water marks
  avoid rescanning history.
- `UNIQUE(configuration, period_type, start_date)` prevents duplicate periods.
- A PostgreSQL exclusion constraint rejects overlapping periods for the same
  `(employee, department, period_type)`. An employee may hold configurations in
  different departments, and daily/weekly periods are independent, so only that
  scope is treated as ambiguous.
- Historical periods (`end_date < today`) are never rewritten.

### Uniqueness policy

- Only one live (`ACTIVE` or `PAUSED`) `TargetConfiguration` may exist per
  `(employee, department)`, enforced by the service layer (under a row lock) and
  by the database constraint `uniq_live_target_configuration`.
- A configuration carries both tracks; daily and weekly values are independent
  effective-dated revisions, so changing one never rewrites the other.
- Deactivated configurations and every superseded revision remain stored and
  readable. An update appends a revision for the next boundary instead of
  overwriting history; no existing configuration is deleted or merged.
- A completion credit is validated against the period it points to: employee,
  department and credit date must match, in addition to
  `UNIQUE(employee, order, target)` deduplication.

## 5. Holidays and the weekly off-day

- `Holiday` stores one row per date (`date` is unique), with name, type
  (`GOVERNMENT` / `FACTORY`), description, creator, timestamps and cancellation.
  Cancelling keeps the row; holidays are never deleted through ordinary APIs.
- The shared weekly off-day is a `SystemSetting` (`targets.weekly_off_day`,
  default Friday, Python weekday `4`). It applies from the next weekly period;
  existing periods keep an `off_weekday` snapshot.
- Daily targets are not generated on the off-day or on a holiday.
- A holiday that falls on the off-day is counted once: the working-day count
  excludes the off-day first and then the holiday set, measured as unique dates.
- Weekly periods remain Monday–Sunday regardless of off-days.

## 6. Weekly adjustment formula

```
Normal Working Days = 7 − 1 (fixed weekly off-day) = 6
Actual Working Days = Normal Working Days − unique excluded working dates
Adjusted Weekly Target = ROUND_HALF_UP(Base Weekly Target × Actual / Normal)
```

Examples: `50 × 5/6 = 41.666… → 42`; `50 × 4/6 = 33.333… → 33`;
`41.5 → 42`; `41.4 → 41`. When every working day is excluded the adjusted
target is `0`. The calculation always starts from the original base target, so
repeated adjustments never compound rounding error.

### Mid-period holiday protection

- A holiday known **before** the week starts adjusts the full week.
- A holiday declared **during** the week only excludes dates that are still in
  the future.
- An elapsed day (including the current day) is never removed from an existing
  weekly target; existing achievement is unchanged.
- A cancelled **future** holiday restores its allocation. A cancelled past
  holiday stays applied.
- Changing the weekly off-day never recalculates the current week.

## 7. Completion credit lifecycle

1. `production.update_department_status` observes a genuine
   `PENDING → COMPLETED` transition inside a row-locked transaction.
2. `_record_completion` resolves the **current assignee** at that instant (never
   the actor) and calls `record_completion_credits`.
3. One credit is created for the applicable daily period and one for the
   applicable weekly period. Both are separate period records for one production
   completion.
4. `UNIQUE(employee, order, target)` makes the operation idempotent. Repeated
   requests, reopen/re-complete by the same employee and concurrent requests
   cannot duplicate a credit.
5. Reopening an order does **not** delete an earned credit.

## 8. Reassignment rules

Reassignment changes only the current assignee. If Cutting is reassigned from
Rahim to Karim before completion, Karim receives the credit when Cutting
completes; Rahim receives nothing for that completion. If Karim later completes
the same order in a genuinely different period, he may receive a credit for that
period; the unique constraint still prevents duplicates per period.

## 9. Pause and resume

- **Pause** stops future period generation. Existing periods and credits are
  untouched. No target is generated for the paused interval.
- **Resume** re-anchors both period floors to the next boundary (tomorrow /
  next Monday) and writes fresh revisions at those dates. It never backfills.
- Deactivation (`INACTIVE`) is permanent for that configuration. A replacement
  configuration may then be created.

## 10. Employee inactive / reactivated / transferred

- `rbac.services.deactivate_user` pauses every live target configuration after
  marking the account inactive. Nothing is deleted.
- `rbac.services.reactivate_user` does **not** resume targets. An administrator
  must review and resume the configuration, which follows the next-boundary rule.
- Ending a department membership (including role-driven membership release)
  pauses the configuration for that department. A new department requires an
  explicit new configuration.
- New employees never receive a target automatically.

## 11. Audit history

Audit rows are append-only (`apps.audit`). The target system records:

| Action | Written by |
| --- | --- |
| `target.configuration_created` | create configuration |
| `target.configuration_updated` | update daily/weekly/notes (with effective dates) |
| `target.configuration_paused` / `_resumed` / `_deactivated` | lifecycle actions |
| `target.holiday_created` / `_updated` / `_cancelled` | holiday calendar |
| `target.weekly_off_day_changed` | off-day setting |
| `target.completion_credit_reversed` | credit correction |
| `user.deactivated` / `user.reactivated` | RBAC account lifecycle |
| `department.member_removed` | department transfer/removal |

Each configuration/holiday audit entry includes the actor, affected ids, before
and after values and the effective date where relevant. Audit rows cannot be
edited or deleted through the application.

## 12. Permissions

| Permission | Supported scopes | Used for |
| --- | --- | --- |
| `targets.view_targets` | ALL, DEPARTMENT, OWN_PROFILE | periods, configurations, credits, settings read |
| `targets.manage_targets` | ALL, DEPARTMENT | configuration CRUD, pause/resume/deactivate, off-day |
| `targets.correct_credits` | ALL | reverse a completion credit |
| `holidays.view_holidays` | ALL, DEPARTMENT, OWN_PROFILE | holiday calendar read |
| `holidays.manage_holidays` | ALL, DEPARTMENT | holiday create/update/cancel |
| `reports.view_reports` | ALL, DEPARTMENT | target/monthly reports |

Production roles receive `targets.view_targets` (`OWN_PROFILE`) and
`holidays.view_holidays` (`ALL`). Department-scoped report viewers are filtered
to targets of employees in their own departments; the report endpoint no longer
returns unrestricted data for a `DEPARTMENT` grant.

## 13. API documentation

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET/POST | `/api/v1/target-configurations/` | view / manage | recurring configuration list/create |
| GET/PATCH | `/api/v1/target-configurations/{id}/` | view / manage | read/update; values start at next boundary |
| POST | `/api/v1/target-configurations/{id}/pause/` | manage | pause |
| POST | `/api/v1/target-configurations/{id}/resume/` | manage | resume at next boundary |
| POST | `/api/v1/target-configurations/{id}/deactivate/` | manage | permanent stop, history preserved |
| GET | `/api/v1/targets/` | view | period records; materialises due periods |
| POST | `/api/v1/targets/` | manage | legacy manual period (compatibility) |
| PATCH | `/api/v1/targets/{id}/` | manage | legacy manual edit; generated periods are read-only |
| GET | `/api/v1/target-credits/` | view | credit ledger |
| POST | `/api/v1/target-credits/{id}/reverse/` | correct | body `{ "reason": "..." }` |
| GET/POST | `/api/v1/holidays/` | view / manage | calendar; filter by `year`, `start_date`, `end_date` |
| PATCH | `/api/v1/holidays/{id}/` | manage | edit |
| POST | `/api/v1/holidays/{id}/cancel/` | manage | soft cancel |
| GET/PATCH | `/api/v1/targets/settings/` | view / manage | weekly off-day |
| GET | `/api/v1/reports/targets/` | reports | base/adjusted target, working days, overachievement |
| GET | `/api/v1/reports/targets/monthly/` | reports | report-only monthly credits by completion date |

Every period/configuration payload exposes backend-computed dates, base target,
adjusted target, working days, achievement, remaining and percentage. Clients do
not compute authoritative targets.

## 14. Migration strategy

Migration `targets.0004_holiday_targetconfiguration_and_more` is additive:

- creates `Holiday`, `TargetConfiguration`, `TargetConfigurationRevision`;
- adds nullable configuration/base/adjusted/working-day/excluded-date fields and
  a reversal flag to existing tables;
- adds indexes and constraints;
- **deletes no rows**, keeps every legacy target and credit, and generates no
  historical credits.

Legacy periods keep `configuration = NULL` and continue to appear in the period
list and reports as "Manual". Recurring configurations are created explicitly by
an administrator; arbitrary historical date ranges are never reinterpreted.

## 15. Testing results

Backend (`cd pms/backend && ./venv/bin/python -m pytest -q`): **392 passed**.
The target suite alone (`apps/targets`) is **80 passed**, covering activation
boundaries, idempotent materialisation, weekly holiday/off-day adjustment,
mid-period protection, HALF_UP rounding, zero target, pause/resume, employee and
department lifecycle, credits/reversal, report scoping, monthly reporting,
holiday permissions and the Asia/Dhaka date boundary.

Web (`cd pms/frontend`): `npm run typecheck` clean; `npm run build` succeeded;
`npm test` **53 passed**; `npm run lint` 0 errors (5 pre-existing fast-refresh
warnings).

Mobile (`cd cpmsapp`): `npm run typecheck` clean; Jest full suite 94 passed with
one `TextField` timeout that passes in isolation (4/4). No physical Android
device verification was performed.

## 16. Known limitations

- Credit reversal has an API but no dedicated web/mobile correction screen yet;
  it is available to `targets.manage_targets`-level administrators through the
  API (requires `targets.correct_credits`).
- Mobile configuration management remains web-first; mobile shows periods,
  adjusted weekly targets and the holiday calendar read-only.
- Period generation is request-driven (lazy). A deployment that receives no
  target reads and no completions generates nothing until the next request; this
  is intentional (no scheduler dependency) and the management command can
  pre-warm.
- The legacy manual target endpoints remain for compatibility; new UI flows use
  configurations.
- Audit history is append-only at the ORM level, not protected by database
  grants.
