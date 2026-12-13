"""Read-only reporting endpoints, gated by ``reports.view_reports``.

Reporting aggregates are derived from data (department memberships and role
assignments) rather than from a fixed role constant, so new roles and
departments appear automatically.
"""
import uuid
from collections import defaultdict
from datetime import date

from django.db.models import Count, Q
from django.db.models.functions import TruncMonth
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.permissions import IsActiveUser
from apps.accounts.role_compat import active_role_codes, legacy_role_code
from apps.orders.models import Order
from apps.orders.serializers import OrderSerializer
from apps.rbac.access import get_access
from apps.rbac.models import DepartmentMembership, UserRole
from apps.rbac.permissions import RBACPermission
from apps.targets.models import CompletionCredit, EmployeeTarget
from apps.targets.services import materialize_all
from common.enums import OverallStatus, ProductionStatus

DEFAULT_REPORT_LIMIT = 100
MAX_REPORT_LIMIT = 500

# Optional inclusive window on the order's creation date. Both bounds are
# optional so the existing snapshot behaviour remains the default.
DATE_RANGE_PARAMETERS = [
    OpenApiParameter(
        "start_date",
        OpenApiTypes.DATE,
        OpenApiParameter.QUERY,
        required=False,
        description="Inclusive start (YYYY-MM-DD) of the order-creation window.",
    ),
    OpenApiParameter(
        "end_date",
        OpenApiTypes.DATE,
        OpenApiParameter.QUERY,
        required=False,
        description="Inclusive end (YYYY-MM-DD) of the order-creation window.",
    ),
]


def _apply_limit(queryset, request):
    try:
        limit = int(request.query_params.get("limit", DEFAULT_REPORT_LIMIT))
    except (TypeError, ValueError):
        limit = DEFAULT_REPORT_LIMIT
    try:
        offset = int(request.query_params.get("offset", 0))
    except (TypeError, ValueError):
        offset = 0
    limit = max(1, min(limit, MAX_REPORT_LIMIT))
    offset = max(0, offset)
    return queryset[offset : offset + limit]


def _parse_iso_date(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _date_window(request):
    """Optional inclusive ``(start, end)`` window from the query string.

    Returns ``None`` when neither bound is supplied (the full snapshot, which
    is the behaviour of every report before this filter existed). A malformed
    or inverted window is a client error, never silently ignored, so a wrong
    range can never be mistaken for real figures.
    """
    raw_start = request.query_params.get("start_date")
    raw_end = request.query_params.get("end_date")
    if not raw_start and not raw_end:
        return None

    start = _parse_iso_date(raw_start) if raw_start else None
    end = _parse_iso_date(raw_end) if raw_end else None
    if (raw_start and start is None) or (raw_end and end is None):
        raise ValidationError(
            {"detail": "start_date and end_date must be ISO dates (YYYY-MM-DD)."}
        )
    if start and end and end < start:
        raise ValidationError(
            {"detail": "end_date must be on or after start_date."}
        )
    return start, end


def _employee_filter(request):
    """Optional ``employee_id`` narrowing a report to a single employee."""
    raw = request.query_params.get("employee_id")
    if not raw:
        return None
    try:
        return uuid.UUID(raw)
    except (AttributeError, TypeError, ValueError):
        raise ValidationError({"detail": "employee_id must be a UUID."})


def _orders_in_window(window):
    """Orders created inside the inclusive window (all orders when omitted)."""
    queryset = Order.objects.all()
    if window is None:
        return queryset
    start, end = window
    if start:
        queryset = queryset.filter(created_at__date__gte=start)
    if end:
        queryset = queryset.filter(created_at__date__lte=end)
    return queryset


def _employee_order_counts(orders):
    """Assigned/completed counts per assignee for an order queryset.

    Each order counts once per assignee, even when one person holds both the
    cutting and the operator slot. ``pending`` is derived as everything that is
    not completed, so ``assigned == completed + pending`` always holds.
    """
    assigned: dict = defaultdict(int)
    completed: dict = defaultdict(int)
    for cutting_id, operator_id, status in orders.values_list(
        "cutting_man_id", "operator_id", "overall_status"
    ):
        for user_id in {cutting_id, operator_id}:
            if user_id is None:
                continue
            assigned[user_id] += 1
            if status == OverallStatus.COMPLETED:
                completed[user_id] += 1
    return assigned, completed


def _production_employee_ids():
    """Users with a live membership in an active production department."""
    return DepartmentMembership.objects.filter(
        ended_at__isnull=True,
        department__is_active=True,
        department__is_production=True,
    ).values("user_id")


def _production_employees():
    return User.objects.filter(pk__in=_production_employee_ids())


def _role_counts() -> dict:
    rows = (
        UserRole.objects.filter(
            revoked_at__isnull=True,
            role__is_active=True,
            user__is_active=True,
        )
        .values("role__code")
        .annotate(count=Count("user_id", distinct=True))
    )
    return {row["role__code"]: row["count"] for row in rows}


class ReportBaseView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    required_permission = "reports.view_reports"


class DashboardView(ReportBaseView):
    """High-level dashboard statistics.

    ``start_date``/``end_date`` scope every order-derived figure to orders
    created inside that inclusive window. ``orders_completed_today`` keeps its
    literal meaning and is always measured against the current day.
    """

    @extend_schema(
        parameters=DATE_RANGE_PARAMETERS,
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request):
        orders = _orders_in_window(_date_window(request))
        by_status = {
            row["overall_status"]: row["count"]
            for row in orders.values("overall_status").annotate(count=Count("id"))
        }
        today = timezone.localdate()
        orders_completed_today = (
            Order.objects.filter(
                overall_status=OverallStatus.COMPLETED,
                status_history__new_status=ProductionStatus.COMPLETED,
                status_history__created_at__date=today,
            )
            .distinct()
            .count()
        )
        employees_by_department = {
            row["department__code"]: row["count"]
            for row in DepartmentMembership.objects.filter(
                ended_at__isnull=True,
                department__is_active=True,
                user__is_active=True,
            )
            .values("department__code")
            .annotate(count=Count("user_id", distinct=True))
        }
        # Target KPIs obey the caller's target data scope, so a department-scoped
        # report viewer never sees plant-wide target/credit totals.
        target_scope = get_access(request).filter_queryset(
            "targets.view_targets", EmployeeTarget.objects.all()
        )
        return Response(
            {
                "orders_total": orders.count(),
                "orders_by_status": by_status,
                "orders_completed_today": orders_completed_today,
                "active_employees": _production_employees()
                .filter(is_active=True)
                .distinct()
                .count(),
                # Data-driven counts (key retained for API compatibility).
                "employees_by_role": _role_counts(),
                "employees_by_department": employees_by_department,
                "targets_total": target_scope.count(),
                "completion_credits_total": CompletionCredit.objects.filter(
                    target__in=target_scope, is_reversed=False
                ).count(),
                "recent_orders": OrderSerializer(
                    orders.select_related(
                        "cutting_man", "operator", "created_by"
                    )[:5],
                    many=True,
                    context={"request": request},
                ).data,
            }
        )


class EmployeePerformanceView(ReportBaseView):
    """Per-employee order load.

    ``assigned_orders``/``completed_orders``/``pending_orders`` are scoped to
    the optional ``start_date``/``end_date`` window (orders created inside it,
    currently assigned to the employee), which is what the dashboard's date
    filter controls. The counters that predate the filter — ``cutting_assigned``,
    ``operator_assigned``, ``completion_credits`` — stay all-time totals so the
    existing contract keeps its meaning.
    """

    @extend_schema(
        parameters=DATE_RANGE_PARAMETERS,
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request):
        assigned, completed = _employee_order_counts(
            _orders_in_window(_date_window(request))
        )
        employees = _apply_limit(
            _production_employees()
            .annotate(
                cutting_assigned=Count("cutting_orders", distinct=True),
                operator_assigned=Count("operator_orders", distinct=True),
                credits=Count(
                    "completion_credits",
                    filter=Q(completion_credits__is_reversed=False),
                    distinct=True,
                ),
            )
            .order_by("full_name"),
            request,
        )
        data = []
        for emp in employees:
            assigned_count = assigned.get(emp.pk, 0)
            completed_count = completed.get(emp.pk, 0)
            data.append(
                {
                    "employee": {
                        "id": str(emp.id),
                        "full_name": emp.full_name,
                        "employee_code": emp.employee_code,
                        "role": legacy_role_code(emp),
                        "roles": sorted(active_role_codes(emp)),
                        "is_active": emp.is_active,
                    },
                    "cutting_assigned": emp.cutting_assigned,
                    "operator_assigned": emp.operator_assigned,
                    "completion_credits": emp.credits,
                    "assigned_orders": assigned_count,
                    "completed_orders": completed_count,
                    "pending_orders": assigned_count - completed_count,
                }
            )
        return Response(data)


class ProductionReportView(ReportBaseView):
    """Production status distribution and throughput.

    Shipping the same optional ``start_date``/``end_date`` window so the
    production figures always describe the same order set as the dashboard.
    """

    @extend_schema(
        parameters=DATE_RANGE_PARAMETERS,
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request):
        orders = _orders_in_window(_date_window(request))
        cutting_breakdown = {
            row["cutting_status"]: row["count"]
            for row in orders.values("cutting_status").annotate(count=Count("id"))
        }
        operator_breakdown = {
            row["operator_status"]: row["count"]
            for row in orders.values("operator_status").annotate(count=Count("id"))
        }
        total = orders.count() or 1
        completed = orders.filter(overall_status="COMPLETED").count()
        return Response(
            {
                "total_orders": orders.count(),
                "cutting": cutting_breakdown,
                "operator": operator_breakdown,
                "completed_orders": completed,
                "completion_rate_percent": round(completed / total * 100, 2),
            }
        )


class TargetsReportView(ReportBaseView):
    """Target achievement, optionally narrowed to one employee and a window.

    ``employee_id`` limits the list to that employee's targets. The optional
    ``start_date``/``end_date`` window keeps the targets whose inclusive period
    overlaps it, so a single-day window lists the targets running that day.

    ``achieved`` and ``achievement_percent`` stay whole-period figures — they
    describe progress against the configured target. ``achieved_in_window``
    counts only the credits earned inside the window (identical to ``achieved``
    when no window is supplied), which is what the dashboard date filter shows.
    """

    @extend_schema(
        parameters=[
            OpenApiParameter(
                "employee_id",
                OpenApiTypes.UUID,
                OpenApiParameter.QUERY,
                required=False,
                description="Only the targets of this employee.",
            ),
            *DATE_RANGE_PARAMETERS,
        ],
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request):
        window = _date_window(request)
        employee_id = _employee_filter(request)

        # Ensure due periods exist before reporting (idempotent, never future).
        materialize_all()

        targets = EmployeeTarget.objects.select_related("employee")
        # Enforce the caller's report data scope in SQL: a DEPARTMENT-scoped
        # report role sees only its own departments, never every target.
        targets = get_access(request).filter_queryset(
            "reports.view_reports", targets
        )
        if employee_id:
            targets = targets.filter(employee_id=employee_id)

        annotations = {
            "achieved": Count("credits", filter=Q(credits__is_reversed=False))
        }
        if window:
            start, end = window
            # A target is relevant when its period overlaps the window.
            if start:
                targets = targets.filter(end_date__gte=start)
            if end:
                targets = targets.filter(start_date__lte=end)

            credit_filter = Q(credits__is_reversed=False)
            if start:
                credit_filter &= Q(credits__credit_date__gte=start)
            if end:
                credit_filter &= Q(credits__credit_date__lte=end)
            annotations["achieved_in_window"] = Count("credits", filter=credit_filter)

        targets = _apply_limit(targets.annotate(**annotations), request)
        data = [
            {
                "target_id": str(t.id),
                "employee": {
                    "id": str(t.employee.id),
                    "full_name": t.employee.full_name,
                    "employee_code": t.employee.employee_code,
                },
                "department": t.department,
                "period_type": t.period_type,
                "start_date": t.start_date,
                "end_date": t.end_date,
                "target_count": t.target_count,
                "base_target": t.base_target,
                "adjusted_target": t.adjusted_target,
                "working_days": t.working_days,
                "excluded_dates": t.excluded_dates or [],
                "is_adjusted": (
                    t.base_target is not None
                    and t.adjusted_target is not None
                    and t.base_target != t.adjusted_target
                ),
                "achieved": t.achieved,
                "achieved_in_window": (
                    t.achieved_in_window if window else t.achieved
                ),
                "remaining": max(0, t.target_count - t.achieved),
                "overachievement": max(0, t.achieved - t.target_count),
                "achievement_percent": (
                    round(min(t.achieved, t.target_count) / t.target_count * 100, 2)
                    if t.target_count
                    else 0.0
                ),
                "raw_achievement_percent": (
                    round(t.achieved / t.target_count * 100, 2)
                    if t.target_count
                    else 0.0
                ),
                "configuration_id": str(t.configuration_id) if t.configuration_id else None,
            }
            for t in targets
        ]
        return Response(data)


class TargetsMonthlyReportView(ReportBaseView):
    """Report-only monthly performance from actual completion dates.

    There is no monthly target configuration. A weekly period that spans two
    months contributes each credit to the month of the credit's own local
    ``credit_date``, so the split is always correct.
    """

    @extend_schema(
        parameters=[
            OpenApiParameter(
                "employee_id",
                OpenApiTypes.UUID,
                OpenApiParameter.QUERY,
                required=False,
                description="Only this employee's monthly credits.",
            ),
            OpenApiParameter(
                "year",
                OpenApiTypes.INT,
                OpenApiParameter.QUERY,
                required=False,
                description="Calendar year (default: current local year).",
            ),
            OpenApiParameter(
                "month",
                OpenApiTypes.INT,
                OpenApiParameter.QUERY,
                required=False,
                description="Month 1–12 (default: all months of the year).",
            ),
        ],
        responses={200: OpenApiTypes.OBJECT},
    )
    def get(self, request):
        today = timezone.localdate()
        try:
            year = int(request.query_params.get("year", today.year))
        except (TypeError, ValueError):
            raise ValidationError({"detail": "year must be an integer."}) from None
        raw_month = request.query_params.get("month")
        month = None
        if raw_month:
            try:
                month = int(raw_month)
            except (TypeError, ValueError):
                raise ValidationError({"detail": "month must be 1–12."}) from None
            if month not in range(1, 13):
                raise ValidationError({"detail": "month must be 1–12."})

        employee_id = _employee_filter(request)
        credits = CompletionCredit.objects.filter(is_reversed=False)
        credits = get_access(request).filter_queryset(
            "reports.view_reports", credits
        )
        credits = credits.filter(credit_date__year=year)
        if month is not None:
            credits = credits.filter(credit_date__month=month)
        if employee_id:
            credits = credits.filter(employee_id=employee_id)

        rows = (
            credits.annotate(month=TruncMonth("credit_date"))
            .values(
                "month",
                "employee_id",
                "employee__full_name",
                "employee__employee_code",
                "department",
            )
            .annotate(achieved=Count("id"))
            .order_by("month", "employee__full_name", "department")
        )
        return Response(
            [
                {
                    "month": row["month"].isoformat()[:7],
                    "employee": {
                        "id": str(row["employee_id"]),
                        "full_name": row["employee__full_name"],
                        "employee_code": row["employee__employee_code"],
                    },
                    "department": row["department"],
                    "achieved": row["achieved"],
                }
                for row in rows
            ]
        )
