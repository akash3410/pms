"""Read-only, derived compatibility values for the removed ``User.role`` field.

The legacy ``role`` value on API responses is **derived** from live Dynamic RBAC
assignments. It is never stored, never used for authorization, and returns
``None`` when a single legacy-compatible value cannot be represented safely
(zero assignments, multiple system roles, or custom roles only).

Results are cached on the user instance for the duration of one request so a
serialized list of employees does not issue a query per row.
"""
from __future__ import annotations

from apps.rbac.constants import SYSTEM_ROLE_CODES, SYSTEM_ROLES
from apps.rbac.models import DepartmentMembership, UserRole

_SYSTEM_ROLE_CODE_SET = frozenset(SYSTEM_ROLE_CODES)


def active_role_codes(user) -> frozenset[str]:
    """Codes of every active role assignment (system and custom)."""
    cached = getattr(user, "_active_role_codes", None)
    if cached is None:
        cached = frozenset(
            UserRole.objects.filter(
                user=user,
                revoked_at__isnull=True,
                role__is_active=True,
            ).values_list("role__code", flat=True)
        )
        user._active_role_codes = cached
    return cached


def active_department_codes(user) -> frozenset[str]:
    """Codes of the user's active department memberships."""
    cached = getattr(user, "_active_department_codes", None)
    if cached is None:
        cached = frozenset(
            DepartmentMembership.objects.filter(
                user=user,
                ended_at__isnull=True,
                department__is_active=True,
            ).values_list("department__code", flat=True)
        )
        user._active_department_codes = cached
    return cached


def legacy_role_code(user) -> str | None:
    """Single legacy-compatible system role code, or ``None``.

    ``None`` is the documented representation whenever the assignment set cannot
    be expressed as one of the three legacy values.
    """
    codes = active_role_codes(user) & _SYSTEM_ROLE_CODE_SET
    return next(iter(codes)) if len(codes) == 1 else None


def legacy_role_name(user) -> str | None:
    code = legacy_role_code(user)
    if code is None:
        return None
    return SYSTEM_ROLES.get(code, {}).get("name", code.replace("_", " ").title())
