"""API views for recurring target configurations, periods, holidays and credits."""
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.permissions import IsActiveUser
from apps.rbac.access import get_access
from apps.rbac.permissions import RBACPermission
from common.exceptions import BusinessRuleError

from .models import (
    CompletionCredit,
    EmployeeTarget,
    Holiday,
    TargetConfiguration,
)
from .periods import WEEKDAYS
from .serializers import (
    CompletionCreditSerializer,
    CreditReversalSerializer,
    EmployeeTargetSerializer,
    EmployeeTargetWriteSerializer,
    HolidaySerializer,
    HolidayWriteSerializer,
    TargetConfigurationCreateSerializer,
    TargetConfigurationSerializer,
    TargetConfigurationUpdateSerializer,
    TargetSettingsSerializer,
)
from .services import (
    create_configuration,
    deactivate_configuration,
    get_weekly_off_day,
    materialize_all,
    pause_configuration,
    resume_configuration,
    reverse_completion_credit,
    set_weekly_off_day,
    update_configuration,
)

_OVERLAP_ERROR = {
    "detail": {
        "period": "An overlapping target already exists for this employee and period type."
    }
}


def _visible_configurations(request, permission_key: str):
    queryset = TargetConfiguration.objects.select_related(
        "employee", "created_by", "updated_by"
    ).prefetch_related("revisions")
    return get_access(request).filter_queryset(permission_key, queryset)


class EmployeeTargetViewSet(viewsets.ModelViewSet):
    """Target period records.

    Listing materialises due periods for the configurations the caller may see,
    so recurrence is correct without a scheduler. Only manually created (legacy)
    periods are writable; generated periods are managed by their configuration.
    """

    queryset = (
        EmployeeTarget.objects.select_related("employee", "created_by", "configuration")
        .annotate(achieved_count=Count("credits", filter=Q(credits__is_reversed=False)))
        .order_by("-start_date")
    )
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    permission_map = {
        "list": "targets.view_targets",
        "retrieve": "targets.view_targets",
        "create": "targets.manage_targets",
        "update": "targets.manage_targets",
        "partial_update": "targets.manage_targets",
    }
    http_method_names = ["get", "post", "patch", "head", "options"]
    filterset_fields = ["employee", "department", "period_type", "configuration"]
    ordering_fields = ["start_date", "end_date", "created_at"]
    ordering = ["-start_date"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if getattr(self, "swagger_fake_view", False):
            return queryset.none()
        key = (
            "targets.view_targets"
            if self.action in {"list", "retrieve"}
            else "targets.manage_targets"
        )
        return get_access(self.request).filter_queryset(key, queryset)

    def get_serializer_class(self):
        if self.action in {"create", "update", "partial_update"}:
            return EmployeeTargetWriteSerializer
        return EmployeeTargetSerializer

    def list(self, request, *args, **kwargs):
        # Lazy, idempotent recurrence: materialise due periods for every visible
        # active configuration before listing.
        materialize_all(configurations=_visible_configurations(request, "targets.view_targets"))
        return super().list(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        try:
            with transaction.atomic():
                serializer = self.get_serializer(data=request.data)
                serializer.is_valid(raise_exception=True)
                data = serializer.validated_data
                target = EmployeeTarget.objects.create(
                    employee=data["employee"],
                    department=data["department"],
                    period_type=data["period_type"],
                    start_date=data["start_date"],
                    end_date=data["end_date"],
                    target_count=data["target_count"],
                    base_target=data["target_count"],
                    adjusted_target=data["target_count"],
                    created_by=request.user,
                )
                target.achieved_count = 0
                return Response(
                    EmployeeTargetSerializer(target, context={"request": request}).data,
                    status=status.HTTP_201_CREATED,
                )
        except IntegrityError:
            return Response(_OVERLAP_ERROR, status=400)

    def partial_update(self, request, *args, **kwargs):
        target = self.get_object()
        if target.configuration_id is not None:
            return Response(
                {
                    "detail": (
                        "This period was generated by a recurring target "
                        "configuration and cannot be edited directly."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            with transaction.atomic():
                serializer = self.get_serializer(target, data=request.data, partial=True)
                serializer.is_valid(raise_exception=True)
                data = serializer.validated_data
                for field in (
                    "department",
                    "period_type",
                    "start_date",
                    "end_date",
                    "target_count",
                ):
                    if field in data:
                        setattr(target, field, data[field])
                if "employee" in data:
                    target.employee = data["employee"]
                if "target_count" in data:
                    target.base_target = data["target_count"]
                    target.adjusted_target = data["target_count"]
                target.save()
                target = (
                    EmployeeTarget.objects.select_related("employee", "created_by")
                    .annotate(
                        achieved_count=Count(
                            "credits", filter=Q(credits__is_reversed=False)
                        )
                    )
                    .get(pk=target.pk)
                )
                return Response(
                    EmployeeTargetSerializer(target, context={"request": request}).data
                )
        except IntegrityError:
            return Response(_OVERLAP_ERROR, status=400)


class TargetConfigurationViewSet(viewsets.ModelViewSet):
    """Recurring target configuration lifecycle (create/update/pause/resume)."""

    queryset = TargetConfiguration.objects.select_related(
        "employee", "created_by", "updated_by"
    ).prefetch_related("revisions")
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    permission_map = {
        "list": "targets.view_targets",
        "retrieve": "targets.view_targets",
        "create": "targets.manage_targets",
        "update": "targets.manage_targets",
        "partial_update": "targets.manage_targets",
        "pause": "targets.manage_targets",
        "resume": "targets.manage_targets",
        "deactivate": "targets.manage_targets",
    }
    http_method_names = ["get", "post", "patch", "head", "options"]
    filterset_fields = ["employee", "department", "status"]
    ordering = ["-created_at"]

    def get_queryset(self):
        queryset = super().get_queryset()
        if getattr(self, "swagger_fake_view", False):
            return queryset.none()
        key = (
            "targets.view_targets"
            if self.action in {"list", "retrieve"}
            else "targets.manage_targets"
        )
        return get_access(self.request).filter_queryset(key, queryset)

    def get_serializer_class(self):
        if self.action == "create":
            return TargetConfigurationCreateSerializer
        if self.action in {"update", "partial_update"}:
            return TargetConfigurationUpdateSerializer
        return TargetConfigurationSerializer

    def list(self, request, *args, **kwargs):
        materialize_all(configurations=self.get_queryset())
        return super().list(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        serializer = TargetConfigurationCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            employee = User.objects.get(pk=data["employee"])
        except (User.DoesNotExist, ValueError, TypeError):
            return Response({"employee": "Employee not found."}, status=400)
        try:
            configuration = create_configuration(
                actor=request.user,
                employee=employee,
                department=data["department"],
                daily_target=data["daily_target"],
                weekly_target=data["weekly_target"],
                notes=data.get("notes", ""),
                request=request,
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=400)
        except IntegrityError:
            return Response(
                {
                    "department": (
                        "A live target configuration already exists for this "
                        "employee and department."
                    )
                },
                status=400,
            )
        return Response(
            TargetConfigurationSerializer(configuration).data,
            status=status.HTTP_201_CREATED,
        )

    def partial_update(self, request, *args, **kwargs):
        configuration = self.get_object()
        serializer = TargetConfigurationUpdateSerializer(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        configuration = update_configuration(
            actor=request.user,
            configuration=configuration,
            daily_target=data.get("daily_target"),
            weekly_target=data.get("weekly_target"),
            notes=data.get("notes"),
            request=request,
        )
        return Response(TargetConfigurationSerializer(configuration).data)

    @action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        configuration = pause_configuration(
            actor=request.user,
            configuration=self.get_object(),
            reason=request.data.get("reason", ""),
            request=request,
        )
        return Response(TargetConfigurationSerializer(configuration).data)

    @action(detail=True, methods=["post"])
    def resume(self, request, pk=None):
        configuration = resume_configuration(
            actor=request.user,
            configuration=self.get_object(),
            request=request,
        )
        return Response(TargetConfigurationSerializer(configuration).data)

    @action(detail=True, methods=["post"])
    def deactivate(self, request, pk=None):
        configuration = deactivate_configuration(
            actor=request.user,
            configuration=self.get_object(),
            reason=request.data.get("reason", ""),
            request=request,
        )
        return Response(TargetConfigurationSerializer(configuration).data)


class HolidayViewSet(viewsets.ModelViewSet):
    """Centralized holiday calendar. Holidays are cancelled, never deleted."""

    queryset = Holiday.objects.select_related(
        "created_by", "updated_by", "cancelled_by"
    )
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    permission_map = {
        "list": "holidays.view_holidays",
        "retrieve": "holidays.view_holidays",
        "create": "holidays.manage_holidays",
        "update": "holidays.manage_holidays",
        "partial_update": "holidays.manage_holidays",
        "cancel": "holidays.manage_holidays",
    }
    http_method_names = ["get", "post", "patch", "head", "options"]
    filterset_fields = ["holiday_type", "is_cancelled"]
    ordering = ["date"]

    def get_serializer_class(self):
        if self.action in {"create", "update", "partial_update"}:
            return HolidayWriteSerializer
        return HolidaySerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        if getattr(self, "swagger_fake_view", False):
            return queryset.none()
        if self.action in {"list", "retrieve"}:
            start = self.request.query_params.get("start_date")
            end = self.request.query_params.get("end_date")
            if start:
                queryset = queryset.filter(date__gte=start)
            if end:
                queryset = queryset.filter(date__lte=end)
            year = self.request.query_params.get("year")
            if year:
                try:
                    queryset = queryset.filter(date__year=int(year))
                except (TypeError, ValueError):
                    pass
        return queryset

    def create(self, request, *args, **kwargs):
        serializer = HolidayWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if Holiday.objects.filter(date=data["date"]).exists():
            return Response(
                {"date": "A holiday already exists on this date."}, status=400
            )
        from apps.audit.services import record

        holiday = Holiday.objects.create(
            **data, created_by=request.user, updated_by=request.user
        )
        record(
            actor=request.user,
            action="target.holiday_created",
            target=holiday,
            after={
                "date": str(holiday.date),
                "name": holiday.name,
                "holiday_type": holiday.holiday_type,
            },
            request=request,
        )
        return Response(HolidaySerializer(holiday).data, status=201)

    def partial_update(self, request, *args, **kwargs):
        holiday = self.get_object()
        serializer = HolidayWriteSerializer(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if "date" in data and Holiday.objects.filter(date=data["date"]).exclude(
            pk=holiday.pk
        ).exists():
            return Response(
                {"date": "A holiday already exists on this date."}, status=400
            )
        before = {
            "date": str(holiday.date),
            "name": holiday.name,
            "holiday_type": holiday.holiday_type,
            "description": holiday.description,
        }
        for field, value in data.items():
            setattr(holiday, field, value)
        holiday.updated_by = request.user
        holiday.save()
        from apps.audit.services import record

        record(
            actor=request.user,
            action="target.holiday_updated",
            target=holiday,
            before=before,
            after={
                "date": str(holiday.date),
                "name": holiday.name,
                "holiday_type": holiday.holiday_type,
                "description": holiday.description,
            },
            request=request,
        )
        return Response(HolidaySerializer(holiday).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        holiday = self.get_object()
        if holiday.is_cancelled:
            return Response({"detail": "Holiday is already cancelled."}, status=400)
        holiday.is_cancelled = True
        holiday.cancelled_at = timezone.now()
        holiday.cancelled_by = request.user
        holiday.updated_by = request.user
        holiday.save(
            update_fields=[
                "is_cancelled",
                "cancelled_at",
                "cancelled_by",
                "updated_by",
                "updated_at",
            ]
        )
        from apps.audit.services import record

        record(
            actor=request.user,
            action="target.holiday_cancelled",
            target=holiday,
            before={"is_cancelled": False},
            after={"is_cancelled": True, "date": str(holiday.date)},
            request=request,
        )
        return Response(HolidaySerializer(holiday).data)


class CompletionCreditViewSet(viewsets.ReadOnlyModelViewSet):
    """Read the completion-credit ledger; reverse a credit with a reason."""

    queryset = CompletionCredit.objects.select_related(
        "employee", "order", "target", "reversed_by"
    )
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    permission_map = {
        "list": "targets.view_targets",
        "retrieve": "targets.view_targets",
        "reverse": "targets.correct_credits",
    }
    http_method_names = ["get", "post", "head", "options"]
    filterset_fields = ["employee", "department", "target", "is_reversed", "credit_date"]
    ordering = ["-created_at"]
    serializer_class = CompletionCreditSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        if getattr(self, "swagger_fake_view", False):
            return queryset.none()
        key = (
            "targets.view_targets"
            if self.action in {"list", "retrieve"}
            else "targets.correct_credits"
        )
        return get_access(self.request).filter_queryset(key, queryset)

    @action(detail=True, methods=["post"])
    def reverse(self, request, pk=None):
        serializer = CreditReversalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        credit = reverse_completion_credit(
            actor=request.user,
            credit=self.get_object(),
            reason=serializer.validated_data["reason"],
            request=request,
        )
        return Response(CompletionCreditSerializer(credit).data)


class TargetSettingsView(APIView):
    """Weekly off-day setting (readable by any target viewer, editable by admins)."""

    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]

    def get_permissions(self):
        return [permission() for permission in self.permission_classes]

    def get(self, request):
        if not get_access(request).has_permission("targets.view_targets"):
            return Response(
                {"detail": "You do not have permission to perform this action."},
                status=403,
            )
        weekday = get_weekly_off_day()
        return Response({"weekly_off_day": weekday, "weekly_off_day_name": WEEKDAYS[weekday]})

    def patch(self, request):
        if not get_access(request).has_permission("targets.manage_targets"):
            return Response(
                {"detail": "You do not have permission to perform this action."},
                status=403,
            )
        serializer = TargetSettingsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        weekday = set_weekly_off_day(
            request.user,
            serializer.validated_data["weekly_off_day"],
            request=request,
        )
        return Response({"weekly_off_day": weekday, "weekly_off_day_name": WEEKDAYS[weekday]})
