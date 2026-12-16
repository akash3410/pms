"""Serializers for recurring target configurations, periods and holidays."""
from datetime import date

from django.utils import timezone
from rest_framework import serializers

from apps.orders.serializers import UserRefSerializer
from common.enums import Department, PeriodType

from .models import (
    CompletionCredit,
    EmployeeTarget,
    Holiday,
    TargetConfiguration,
    TargetStatus,
)
from .services import current_period

RECURRING_PERIOD_TYPES = [PeriodType.DAILY, PeriodType.WEEKLY]


def _period_payload(period) -> dict | None:
    """Presentation-only summary of a materialised period."""
    if period is None:
        return None
    achieved = period.credits.filter(is_reversed=False).count()
    target = period.target_count
    return {
        "id": str(period.pk),
        "period_type": period.period_type,
        "start_date": period.start_date,
        "end_date": period.end_date,
        "base_target": period.base_target,
        "adjusted_target": period.adjusted_target,
        "target_count": target,
        "working_days": period.working_days,
        "excluded_dates": period.excluded_dates or [],
        "achieved": achieved,
        "remaining": max(0, target - achieved),
        "achievement_percent": (
            round(min(achieved, target) / target * 100, 2) if target else 0.0
        ),
    }


class EmployeeTargetSerializer(serializers.ModelSerializer):
    """Read representation of a target period, including achievement count."""

    employee = UserRefSerializer(read_only=True)
    created_by = UserRefSerializer(read_only=True)
    configuration = serializers.UUIDField(
        source="configuration_id", read_only=True, allow_null=True
    )
    achieved_count = serializers.IntegerField(read_only=True)
    is_managed = serializers.BooleanField(read_only=True)
    overachievement = serializers.SerializerMethodField()

    class Meta:
        model = EmployeeTarget
        fields = [
            "id",
            "employee",
            "configuration",
            "is_managed",
            "department",
            "period_type",
            "start_date",
            "end_date",
            "target_count",
            "base_target",
            "adjusted_target",
            "working_days",
            "excluded_dates",
            "achieved_count",
            "overachievement",
            "created_by",
            "created_at",
        ]
        read_only_fields = fields

    def get_overachievement(self, obj) -> int:
        achieved = getattr(obj, "achieved_count", 0) or 0
        return max(0, achieved - obj.target_count)


class TargetConfigurationSerializer(serializers.ModelSerializer):
    """Read representation of a recurring target configuration.

    The current daily and weekly period payloads are returned by the backend so
    web and mobile never compute authoritative targets themselves.
    """

    employee = UserRefSerializer(read_only=True)
    created_by = UserRefSerializer(read_only=True)
    updated_by = UserRefSerializer(read_only=True)
    current_daily = serializers.SerializerMethodField()
    current_weekly = serializers.SerializerMethodField()
    daily_started = serializers.SerializerMethodField()
    weekly_started = serializers.SerializerMethodField()
    active_daily_target = serializers.SerializerMethodField()
    active_weekly_target = serializers.SerializerMethodField()
    pending_daily_target = serializers.SerializerMethodField()
    pending_weekly_target = serializers.SerializerMethodField()
    next_daily_effective = serializers.SerializerMethodField()
    next_weekly_effective = serializers.SerializerMethodField()

    class Meta:
        model = TargetConfiguration
        fields = [
            "id",
            "employee",
            "department",
            "status",
            "daily_target",
            "weekly_target",
            "daily_periods_from",
            "weekly_periods_from",
            "daily_started",
            "weekly_started",
            "active_daily_target",
            "active_weekly_target",
            "pending_daily_target",
            "pending_weekly_target",
            "next_daily_effective",
            "next_weekly_effective",
            "current_daily",
            "current_weekly",
            "paused_at",
            "deactivated_at",
            "notes",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_current_daily(self, obj) -> dict | None:
        return _period_payload(current_period(obj, PeriodType.DAILY))

    def get_current_weekly(self, obj) -> dict | None:
        return _period_payload(current_period(obj, PeriodType.WEEKLY))

    @property
    def _business_date(self):
        """One Asia/Dhaka business date per serialised payload."""
        cached = getattr(self, "_cached_business_date", None)
        if cached is None:
            cached = timezone.localdate()
            self._cached_business_date = cached
        return cached

    def _boundary(self, obj, period_type: str):
        if period_type == PeriodType.DAILY:
            return obj.daily_periods_from
        return obj.weekly_periods_from

    def _started(self, obj, period_type: str) -> bool:
        """True once the first period boundary of that type has arrived."""
        return self._boundary(obj, period_type) <= self._business_date

    def _pending_revision(self, obj, period_type: str):
        """The next future revision that is a *change*, not the initial start.

        A brand-new configuration already has revisions dated in the future (the
        first daily and weekly boundary). Those describe when the configuration
        starts; they must never be presented as a pending update.
        """
        revisions = obj.revisions.filter(period_type=period_type).order_by(
            "effective_from", "created_at"
        )
        initial = revisions.first()
        if initial is None:
            return None
        return (
            revisions.filter(effective_from__gt=self._business_date)
            .exclude(pk=initial.pk)
            .order_by("effective_from", "created_at")
            .first()
        )

    def _pending(self, obj, period_type: str):
        """Value of the next pending revision, or None when nothing is pending."""
        revision = self._pending_revision(obj, period_type)
        return revision.target_count if revision is not None else None

    def _active_target(self, obj, period_type: str):
        """Target of the period running today, as materialised by the backend."""
        period = current_period(obj, period_type, on_date=self._business_date)
        return period.target_count if period is not None else None

    def _next_effective(self, obj, period_type: str):
        revision = self._pending_revision(obj, period_type)
        return revision.effective_from if revision is not None else None

    def get_daily_started(self, obj) -> bool:
        return self._started(obj, PeriodType.DAILY)

    def get_weekly_started(self, obj) -> bool:
        return self._started(obj, PeriodType.WEEKLY)

    def get_active_daily_target(self, obj):
        return self._active_target(obj, PeriodType.DAILY)

    def get_active_weekly_target(self, obj):
        return self._active_target(obj, PeriodType.WEEKLY)

    def get_pending_daily_target(self, obj):
        return self._pending(obj, PeriodType.DAILY)

    def get_pending_weekly_target(self, obj):
        return self._pending(obj, PeriodType.WEEKLY)

    def get_next_daily_effective(self, obj):
        return self._next_effective(obj, PeriodType.DAILY)

    def get_next_weekly_effective(self, obj):
        return self._next_effective(obj, PeriodType.WEEKLY)


class TargetConfigurationCreateSerializer(serializers.Serializer):
    employee = serializers.UUIDField()
    department = serializers.ChoiceField(choices=Department.choices)
    daily_target = serializers.IntegerField(min_value=1)
    weekly_target = serializers.IntegerField(min_value=1)
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class TargetConfigurationUpdateSerializer(serializers.Serializer):
    daily_target = serializers.IntegerField(min_value=1, required=False)
    weekly_target = serializers.IntegerField(min_value=1, required=False)
    notes = serializers.CharField(required=False, allow_blank=True)


class HolidaySerializer(serializers.ModelSerializer):
    created_by = UserRefSerializer(read_only=True)
    updated_by = UserRefSerializer(read_only=True)
    cancelled_by = UserRefSerializer(read_only=True)

    class Meta:
        model = Holiday
        fields = [
            "id",
            "date",
            "name",
            "holiday_type",
            "description",
            "is_cancelled",
            "cancelled_at",
            "cancelled_by",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class HolidayWriteSerializer(serializers.Serializer):
    date = serializers.DateField()
    name = serializers.CharField(max_length=120)
    holiday_type = serializers.ChoiceField(
        choices=Holiday._meta.get_field("holiday_type").choices,
        required=False,
        default="FACTORY",
    )
    description = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_date(self, value):
        if value < date(1900, 1, 1):
            raise serializers.ValidationError("Enter a valid calendar date.")
        return value


class TargetSettingsSerializer(serializers.Serializer):
    weekly_off_day = serializers.IntegerField(min_value=0, max_value=6)
    weekly_off_day_name = serializers.CharField(read_only=True)


class CompletionCreditSerializer(serializers.ModelSerializer):
    employee = UserRefSerializer(read_only=True)
    target = serializers.PrimaryKeyRelatedField(read_only=True)
    reversed_by = UserRefSerializer(read_only=True)
    period_type = serializers.CharField(source="target.period_type", read_only=True)
    period_start = serializers.DateField(source="target.start_date", read_only=True)
    period_end = serializers.DateField(source="target.end_date", read_only=True)
    period_target = serializers.IntegerField(source="target.target_count", read_only=True)

    class Meta:
        model = CompletionCredit
        fields = [
            "id",
            "employee",
            "order",
            "target",
            "period_type",
            "period_start",
            "period_end",
            "period_target",
            "department",
            "credit_date",
            "is_reversed",
            "reversed_at",
            "reversed_by",
            "reversal_reason",
            "created_at",
        ]
        read_only_fields = fields


class CreditReversalSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=1000)


class TargetConfigurationStatusSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=TargetStatus.choices, read_only=True)
