"""Preserve legacy role data in Dynamic RBAC, then remove ``User.role``.

Forward steps:

1. Verify every distinct legacy value maps to an existing, active system Role.
   Any discrepancy aborts the migration *before* the column is dropped, so no
   legacy value is ever silently discarded.
2. Create the missing active ``UserRole`` assignment for each user. Existing
   assignments (active or revoked) are never overwritten, revoked, or deleted,
   and existing department memberships are untouched.
3. Remove the redundant index and the legacy column.

Reverse (schema only): re-adds the column with its default (``OPERATOR``).
Individual legacy values cannot be reconstructed from RBAC with certainty, so a
true rollback means restoring the pre-migration database backup.
"""
from django.db import migrations

LEGACY_ROLE_MAP = {
    "ADMIN": "ADMIN",
    "CUTTING_MAN": "CUTTING_MAN",
    "OPERATOR": "OPERATOR",
}


def preserve_legacy_assignments(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    Role = apps.get_model("rbac", "Role")
    UserRole = apps.get_model("rbac", "UserRole")
    db_alias = schema_editor.connection.alias

    roles = {
        role.code: role
        for role in Role.objects.using(db_alias).filter(is_system=True, is_active=True)
    }

    values = sorted(
        set(User.objects.using(db_alias).values_list("role", flat=True))
    )
    unresolved = [
        value for value in values if value not in LEGACY_ROLE_MAP or value not in roles
    ]
    if unresolved:
        raise RuntimeError(
            "Refusing to remove accounts.User.role: these legacy values have no "
            f"active system Role to map to: {unresolved}. Create or re-activate "
            "the matching Dynamic Role and re-run the migration."
        )

    created = 0
    preserved = 0
    for user_id, legacy in (
        User.objects.using(db_alias).values_list("id", "role").iterator()
    ):
        role = roles[LEGACY_ROLE_MAP[legacy]]
        exists = (
            UserRole.objects.using(db_alias)
            .filter(user_id=user_id, role=role, revoked_at__isnull=True)
            .exists()
        )
        if exists:
            preserved += 1
            continue
        UserRole.objects.using(db_alias).create(user_id=user_id, role=role)
        created += 1

    print(
        "\n  Legacy role migration: "
        f"{created} assignment(s) created, {preserved} already present; "
        f"distinct legacy values verified: {values}."
    )


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0003_seed_system_settings"),
        ("rbac", "0004_add_invitation_settings_permission"),
    ]

    operations = [
        migrations.RunPython(
            preserve_legacy_assignments, migrations.RunPython.noop
        ),
        migrations.RemoveIndex(
            model_name="user",
            name="accounts_us_role_2b136f_idx",
        ),
        migrations.RemoveField(
            model_name="user",
            name="role",
        ),
    ]
