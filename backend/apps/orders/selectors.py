"""Reusable, optimised read queries for orders."""
from django.db.models import QuerySet

from apps.rbac.access import EffectiveAccess

from .models import Order


def orders_for_user(user) -> QuerySet[Order]:
    """Orders visible to ``user``, according to their ``orders.view_order`` scope.

    - ``ALL``            : every order.
    - ``ASSIGNED``       : orders where the user is the *current* assignee.
    - ``CREATED_BY_ME``  : orders the user created.
    - ``DEPARTMENT``     : orders assigned to members of the user's departments.

    Filtering happens in SQL (never in Python) so pagination and ``get_object()``
    are both safe. A user-level restriction is applied as an additional ``AND``
    filter and can therefore only narrow the result.
    """
    base = Order.objects.select_related(
        "cutting_man", "operator", "created_by"
    ).prefetch_related("images")
    return EffectiveAccess(user).filter_queryset("orders.view_order", base)


def resolve_selection(queryset, *, mode, ids=(), excluded_ids=()):
    """Resolve a validated multi-order selection against a scoped queryset.

    Returns ``(queryset, selected_ids, rejected_ids)``.

    - ``mode="ids"``: the queryset is restricted to the requested ids that both
      exist and are visible to the caller. Ids outside the caller's scope are
      returned as ``rejected_ids``; duplicates are counted once; ``selected_ids``
      preserves the request order. ``excluded_ids`` are then subtracted.
    - ``mode="matching"``: the queryset is returned minus ``excluded_ids``.
      ``selected_ids`` is ``None`` because the caller's filters define the set.

    Both branches start from ``queryset`` — callers must already have applied
    access scoping, so an inaccessible order can never be selected or acted on.
    """
    excluded = set(excluded_ids or ())

    if mode == "ids":
        requested = list(dict.fromkeys(ids or ()))
        accessible = set(
            queryset.filter(pk__in=requested).values_list("pk", flat=True)
        )
        selected = [
            pk for pk in requested if pk in accessible and pk not in excluded
        ]
        rejected = [str(pk) for pk in requested if pk not in accessible]
        return queryset.filter(pk__in=selected), selected, rejected

    if excluded:
        queryset = queryset.exclude(pk__in=excluded)
    return queryset, None, []


def order_assignments(order: Order) -> QuerySet:
    """Assignment history for an order, newest first, with related users."""
    return order.assignments.select_related(
        "previous_employee", "new_employee", "assigned_by"
    ).order_by("-assigned_at")
