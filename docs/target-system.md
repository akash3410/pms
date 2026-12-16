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
- Supported period types are `DAILY` and `WEEKLY` only. There is no monthly
  target configuration; monthly reporting is built from actual credits.
- A new configuration starts at the next boundary: the next day (daily) and the
  next Monday (weekly). A weekly period is always a complete Monday–Sunday week
  and is never prorated. See section 3.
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

| Period | Boundaries | New configuration | Change to an existing configuration |
| --- | --- | --- | --- |
| Daily | Local calendar day 00:00–23:59 | Starts the next calendar day | Starts the next calendar day |
| Weekly | Monday 00:00 – Sunday 23:59 | Starts the next Monday | Starts the next Monday |

A new configuration **never** starts on the day it is created. Created on
Tuesday 15 December, the daily target starts Wednesday 16 December and the first
weekly period is Monday 21 – Sunday 27 December. The rule is implemented once, in
`apps/targets/services.py::initial_effective_dates` and
`revision_effective_dates`, and the UI reads it from the backend
(`GET /api/v1/target-configurations/schedule-preview/`) instead of calculating it.

| Configuration created | Daily starts | Weekly starts |
| --- | --- | --- |
| Monday | Tuesday | Following Monday |
| Tuesday | Wednesday | Next Monday |
| Wednesday | Thursday | Next Monday |
| Thursday | Friday | Next Monday |
| Friday | Saturday | Next Monday |
| Saturday | Sunday | Next Monday |
| Sunday | Monday | Tomorrow (Monday) |

Consequences that the UI states explicitly:

- The first weekly period is always a **complete Monday–Sunday week**. A partial
  first week is never created and a weekly target is never prorated.
- A weekly change made **on a Monday** keeps the running Monday–Sunday period and
  starts on the **following Monday**.
- Multiple updates on the same day keep the latest pending value; updates on
  consecutive days take effect at their own boundaries; daily and weekly
  revision streams stay independent.
- No period is created before the effective date of its own track.

## 4. Period generation

Period creation is **lazy, deterministic and idempotent**:

- Reading target periods, configurations or reports calls
  `materialize_all()` / `materialize_configuration()`.
- Recording a completion materialises every active configuration of the
  employee and department for the credit date **before** any period is selected,
  so a missing daily period is created even when a weekly period already covers
  the date.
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
- A day or week already covered by a legacy manual target is skipped, never
  duplicated. The cursor only moves over weeks that were processed, so a skipped
  week never hides a later valid week.
- Historical and currently running periods are never rewritten.

### Replacement configuration and department transfer

- The old configuration keeps every period and credit. Its recurrence stops at
  the next boundary; nothing is deleted or rewritten.
- The replacement gets daily periods from the next calendar day and its first
  weekly period on the **next Monday**, so it never overlaps the old week and
  never creates a partial week.
- Historical department attribution is preserved: old credits stay with the old
  department.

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

The current agreed scope is recurring employee targets only:

- No partial-week targets.
- No weekly proration.
- No weekly off-day effect on targets.
- No holiday-based target reduction.
- No automatic holiday adjustment.

What the system still does:

- `Holiday` stores one row per date (`date` is unique), with name, type
  (`GOVERNMENT` / `FACTORY`), description, creator, timestamps and cancellation.
  Cancelling keeps the row; holidays are never deleted through ordinary APIs.
- The shared weekly off-day setting (`targets.weekly_off_day`) and the holiday
  calendar remain readable and manageable, and existing records are preserved.
  They are informational: they no longer change a recurring target.
- Daily periods are created for **every** calendar day, Friday and holidays
  included.

## 6. Weekly target formula

A weekly period is a full Monday–Sunday period that carries the whole configured
weekly target:

- `target_count = base_target = adjusted_target = ` configured weekly target.
- `working_days = 7` and `excluded_dates = []`.
- An existing period is never recalculated, so a holiday added mid-week cannot
  change a running week.

The calendar and rounding helpers in `periods.py` are retained for reading
historical rows and for their unit tests. Legacy periods that were generated
before this rule keep their stored `working_days`, `adjusted_target` and
`excluded_dates` values: historical reporting is not rewritten.

## 6a. Timezone

One business timezone, `Asia/Dhaka` (`TIME_ZONE`), and one clock for every
decision: creation and update effective dates, period materialisation, credit
dates and monthly reporting. All of them call `django.utils.timezone.localdate()`.
There is no per-user timezone and no client-side date calculation; a completion
at 00:30 Dhaka time credits the new Dhaka day.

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
| GET | `/api/v1/target-configurations/schedule-preview/` | view | effective dates a create/update would use now |
| GET | `/api/v1/targets/` | view | period records; materialises due periods |
| GET | `/api/v1/targets/{id}/` | view | one period record |

`/api/v1/targets/` is **read-only** (`get`, `head`, `options`): `POST`, `PUT`,
`PATCH` and `DELETE` return `405` for every role, superusers included. New
periods come only from a recurring configuration, and a correction is a credit
reversal, never a period edit.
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

Backend (`cd pms/backend && .venv/bin/python -m pytest -q`): **454 passed**.
The target suite alone (`apps/targets`) is **142 passed**, including
`apps/targets/test_corrective_regressions.py`, which covers the new effective
dates, the daily-credit fix, replacement configurations, weekly update
boundaries, legacy read-only periods, the Dhaka calendar and monthly reporting.

Web (`cd pms/frontend`): `npm run typecheck` clean; `npm run build` succeeded;
`npx vitest run` **61 passed**; `npm run lint` 0 errors (5 pre-existing
fast-refresh warnings).

Mobile (`cd cpmsapp`): `npx tsc --noEmit` clean; `npx jest --ci` **104 passed**;
`npm run lint` 0 errors. No physical Android device verification was performed.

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
- Period records are read-only through the API and Django Admin: no POST, PUT,
  PATCH or DELETE modifies a generated or legacy period, for any role including
  superusers. Legacy manual rows stay readable for historical reporting.
- Historical daily credits that were lost before the completion fix are **not**
  back-filled. `python manage.py diagnose_missing_daily_credits` reports
  candidate days read-only; correcting them requires an explicitly authorized,
  audited operation.
- Audit history is append-only at the ORM level, not protected by database
  grants.
