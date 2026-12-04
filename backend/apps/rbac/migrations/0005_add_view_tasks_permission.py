"""Add the ``tasks.view_tasks`` permission gating the Task list.

The Task list is a grouping view over submissions, so it is no longer implied by
``orders.view_order``: a role only sees Tasks when an administrator grants it.
"""
from django.db import migrations


def add_permission(apps, schema_editor):
    Permission = apps.get_model("rbac", "Permission")
    Role = apps.get_model("rbac", "Role")
    RolePermission = apps.get_model("rbac", "RolePermission")

    permission, _ = Permission.objects.get_or_create(
        key="tasks.view_tasks",
        defaults={
            "module": "tasks",
            "action": "view_tasks",
            "name": "View task list",
            "supported_scopes": ["ALL"],
            "is_active": True,
            "is_system": True,
        },
    )
    admin = Role.objects.filter(code="ADMIN", is_system=True).first()
    if admin is not None:
        RolePermission.objects.get_or_create(
            role=admin,
            permission=permission,
            defaults={"scope": "ALL", "options": {}},
        )


def remove_permission(apps, schema_editor):
    Permission = apps.get_model("rbac", "Permission")
    Permission.objects.filter(key="tasks.view_tasks").delete()


class Migration(migrations.Migration):
    dependencies = [
        ("rbac", "0004_add_invitation_settings_permission"),
    ]

    operations = [
        migrations.RunPython(add_permission, remove_permission),
    ]
