# Legacy `User.role` removal — migration and compatibility notes

Dynamic RBAC (`rbac.Role` + `rbac.UserRole`) is now the **only** source of
business role assignment. The fixed-choice `accounts.User.role` column, the
`Role` `TextChoices` enum, and the post-save signal that mirrored the legacy
value onto roles and department memberships have been removed.

`is_superuser` remains the separate system-level privilege mechanism and is
untouched: it still bypasses every RBAC check.

## What changed

| Area | Before | After |
|---|---|---|
| Role assignment | `User.role` + signal | `UserRole` through `apps.rbac.services.assign_role` |
| Department membership | created/ended by the signal | created/ended by explicit role assignment + department workflows |
| Order assignment eligibility | legacy role equality | active `DepartmentMembership` in the target department |
| Employee create/update API | single legacy `role` | `roles: [Role UUID, …]` (multi-role) |
| Frontend employee form | hardcoded ADMIN/CUTTING_MAN/OPERATOR | active Dynamic Roles fetched from `GET /rbac/roles/?is_active=true` |

Every user save no longer creates or changes role assignments. Reactivation
still does not restore roles, and role revocation still preserves history
(`revoked_at`), ending a system role's department membership (with `ended_at`)
only when no other active system role grants that department.

## API compatibility (transitional, read-only)

`UserSerializer`, `ProfileSerializer` and the order payload `UserRefSerializer`
keep the old response keys:

```json
{
  "role": "CUTTING_MAN",
  "role_display": "Cutting Man",
  "roles": ["CUTTING_MAN", "VELIT"],
  "departments": ["CUTTING"]
}
```

* `role` / `role_display` are **derived** from active system-role assignments.
  They are never stored and never used for authorization.
* They are `null` when a single legacy value cannot be represented safely:
  no system role, more than one system role, or custom roles only.
* `roles` lists every active role code (system and custom).
* `departments` lists active department codes (used by the UI pickers).

For old clients that **submit** a single `role` on employee creation, an
adapter resolves recognised codes (`ADMIN`, `CUTTING_MAN`, `OPERATOR`) to the
real, active Dynamic Role and creates a normal `UserRole`. Unknown or inactive
values are rejected with `400`. The field is ignored when `roles` is present.
Deprecation plan: remove the `role` request field once no client sends it; the
read-only response keys stay while the documented compatibility window lasts.

## Migration

`accounts.0004_remove_legacy_user_role` (depends on `rbac.0004`):

1. Verifies every distinct legacy value maps to an existing **active** system
   Role. If any value is unmapped, the migration raises and stops **before** the
   column is dropped.
2. Creates the missing active `UserRole` for each user. Existing active and
   revoked assignments are never overwritten, reactivated or deleted, and
   department memberships are untouched.
3. Removes the `(role, is_active)` index and the column.

Reverse re-adds the column with its default (`OPERATOR`); it cannot reconstruct
per-user values. A true rollback is a database restore.

### Runbook

```bash
cd backend
source .venv/bin/activate

# 1. Back up before the destructive step (production).
pg_dump -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" "$POSTGRES_DB" \
  > poms_pre_role_removal.sql

# 2. Apply, then confirm no schema drift.
python manage.py migrate
python manage.py makemigrations --check --dry-run

# 3. Verify data.
python manage.py shell -c "
from apps.accounts.models import User
from apps.rbac.models import UserRole, DepartmentMembership
print('users', User.objects.count())
print('active assignments', UserRole.objects.filter(revoked_at__isnull=True).count())
print('history rows', UserRole.objects.filter(revoked_at__isnull=False).count())
print('active memberships', DepartmentMembership.objects.filter(ended_at__isnull=True).count())
"
```

Verified on a scratch PostgreSQL database:

* forward migration removes the column and maps legacy values to `UserRole`;
* reverse (`migrate accounts 0003`) restores the column and keeps assignments;
* re-applying with an unmapped value (`BOGUS`) aborts and leaves the column in
  place;
* after correcting the data, re-applying succeeds and creates the missing
  assignment exactly once.
