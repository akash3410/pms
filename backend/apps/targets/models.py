"""Employee target configuration, recurring periods and completion credits.

Architecture
------------
``TargetConfiguration`` is the persistent, recurring setting for one employee in
one department (daily target + weekly target). ``TargetConfigurationRevision``
stores the effective-dated values, so a change made today only applies from the
next period boundary and every historical period keeps the value it was
materialised with.

``EmployeeTarget`` is the *period record*. It predates the recurring
configuration and is retained as the period/achievement table: every legacy
(manually created) target has ``configuration = NULL`` and keeps working exactly
as before, while a recurring configuration materialises one row per daily or
weekly period. Completion credits still point at ``EmployeeTarget``, so existing
credits and reports remain valid.
"""
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models

from apps.orders.models import Order
from common.enums import Department, PeriodType
from common.models import TimeStampedUUIDModel


class TargetStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    PAUSED = "PAUSED", "Paused"
    INACTIVE = "INACTIVE", "Deactivated"


class HolidayType(models.TextChoices):
    GOVERNMENT = "GOVERNMENT", "Government holiday"
    FACTORY = "FACTORY", "Factory holiday"


class TargetConfiguration(TimeStampedUUIDModel):
    """Recurring daily/weekly target settings for one employee and department.

    Validity is indefinite: a configuration keeps producing periods until it is
    paused or deactivated. Only one non-deactivated configuration may exist per
    ``(employee, department)``; deactivating one allows a replacement without
    touching any historical period or credit.
    """

    employee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="target_configurations",
    )
    department = models.CharField(max_length=20, choices=Department.choices)
    status = models.CharField(
        max_length=10, choices=TargetStatus.choices, default=TargetStatus.ACTIVE
    )
    daily_target = models.PositiveIntegerField()
    weekly_target = models.PositiveIntegerField()

    # Earliest date a period may start: the next calendar day for daily periods
    # and the next Monday for weekly periods (also used on resume). Storing the
    # boundary is what makes "never applies to a past day" and "weekly periods
    # are complete Monday–Sunday weeks" deterministic even when materialisation
    # happens days later.
    daily_periods_from = models.DateField()
    weekly_periods_from = models.DateField()

    # Materialisation high-water marks (avoid rescanning every past day/week).
    daily_materialized_through = models.DateField(null=True, blank=True)
    weekly_materialized_through = models.DateField(null=True, blank=True)

    paused_at = models.DateTimeField(null=True, blank=True)
    deactivated_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_target_configurations",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_target_configurations",
    )

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Target configuration"
        verbose_name_plural = "Target configurations"
        constraints = [
            models.UniqueConstraint(
                fields=["employee", "department"],
                condition=~models.Q(status=TargetStatus.INACTIVE),
                name="uniq_live_target_configuration",
            ),
        ]
        indexes = [
            models.Index(fields=["status", "employee"]),
            models.Index(fields=["department", "status"]),
        ]

    def __str__(self) -> str:
        return (
            f"{self.employee_id} {self.department} "
            f"daily={self.daily_target} weekly={self.weekly_target} ({self.status})"
        )

    def clean(self) -> None:
        super().clean()
        if self.daily_target is not None and self.daily_target <= 0:
            raise ValidationError({"daily_target": "Daily target must be positive."})
        if self.weekly_target is not None and self.weekly_target <= 0:
            raise ValidationError({"weekly_target": "Weekly target must be positive."})


class TargetConfigurationRevision(models.Model):
    """Effective-dated target value for one configuration and period type.

    Daily and weekly changes take effect independently (next day / next Monday),
    so a revision is keyed by period type rather than versioning the whole
    configuration. A new configuration writes its first revision on the creation
    date. Materialisation always picks the newest revision whose
    ``effective_from`` is on or before the period date.
    """

    id = models.BigAutoField(primary_key=True)
    configuration = models.ForeignKey(
        TargetConfiguration,
        on_delete=models.CASCADE,
        related_name="revisions",
    )
    period_type = models.CharField(
        max_length=10,
        choices=[(PeriodType.DAILY, "Daily"), (PeriodType.WEEKLY, "Weekly")],
    )
    target_count = models.PositiveIntegerField()
    effective_from = models.DateField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_target_revisions",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-effective_from", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["configuration", "period_type", "effective_from"],
                name="uniq_target_revision_config_type_effective",
            ),
        ]
        indexes = [
            models.Index(fields=["configuration", "period_type", "effective_from"]),
        ]

    def __str__(self) -> str:
        return (
            f"{self.configuration_id} {self.period_type} "
            f"={self.target_count} from {self.effective_from}"
        )


class Holiday(TimeStampedUUIDModel):
    """One date on the centralized holiday calendar.

    A date can hold at most one holiday: a government and a factory holiday on
    the same day must never be deducted twice from a weekly target, and the
    unique date is the simplest structural guarantee of that rule. Cancelling
    keeps the row (and its audit trail); it is never deleted.
    """

    date = models.DateField(unique=True, db_index=True)
    name = models.CharField(max_length=120)
    holiday_type = models.CharField(
        max_length=20, choices=HolidayType.choices, default=HolidayType.FACTORY
    )
    description = models.TextField(blank=True, default="")
    is_cancelled = models.BooleanField(default=False, db_index=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="cancelled_holidays",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_holidays",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_holidays",
    )

    class Meta:
        ordering = ["-date"]
        verbose_name = "Holiday"
        verbose_name_plural = "Holidays"
        indexes = [models.Index(fields=["date", "is_cancelled"])]

    def __str__(self) -> str:
        return f"{self.date} {self.name}"


class EmployeeTarget(TimeStampedUUIDModel):
    """One daily/weekly target period.

    ``target_count`` is the effective target for the period (the adjusted value
    for a weekly period). ``base_target``/``adjusted_target`` record the
    configured weekly target and the working-day-adjusted value so historical
    reporting never has to recompute them. Legacy rows keep these fields NULL and
    behave exactly as before.
    """

    employee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="targets",
    )
    configuration = models.ForeignKey(
        TargetConfiguration,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="periods",
        help_text="NULL for legacy manually-created targets.",
    )
    department = models.CharField(max_length=20, choices=Department.choices)
    period_type = models.CharField(max_length=10, choices=PeriodType.choices)
    start_date = models.DateField()
    end_date = models.DateField()
    target_count = models.PositiveIntegerField()

    base_target = models.PositiveIntegerField(null=True, blank=True)
    adjusted_target = models.PositiveIntegerField(null=True, blank=True)
    working_days = models.PositiveSmallIntegerField(null=True, blank=True)
    excluded_dates = models.JSONField(default=list, blank=True)
    off_weekday = models.PositiveSmallIntegerField(null=True, blank=True)

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_targets",
    )

    class Meta:
        ordering = ["-start_date"]
        indexes = [
            models.Index(fields=["employee", "period_type", "start_date"]),
            models.Index(fields=["configuration", "period_type", "start_date"]),
            models.Index(fields=["employee", "department", "start_date"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["configuration", "period_type", "start_date"],
                condition=models.Q(configuration__isnull=False),
                name="uniq_target_period_config_type_start",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.employee_id} {self.period_type} {self.start_date}..{self.end_date}"

    def clean(self) -> None:
        super().clean()
        if self.start_date and self.end_date and self.end_date < self.start_date:
            raise ValidationError({"end_date": "End date must be on or after start date."})
        # A generated weekly period may legitimately be zero when every working
        # day is excluded by holidays. Manually created targets stay positive.
        if self.target_count is not None and (
            self.target_count < 0
            or (
                self.target_count == 0
                and not (
                    self.period_type == PeriodType.WEEKLY
                    and self.configuration_id is not None
                )
            )
        ):
            raise ValidationError({"target_count": "Target count must be positive."})

    @property
    def periods_overlap(self) -> bool:  # pragma: no cover - trivial helper
        return self.start_date <= self.end_date

    @property
    def is_managed(self) -> bool:
        """True when the period is generated by a recurring configuration."""
        return self.configuration_id is not None


class CompletionCredit(TimeStampedUUIDModel):
    """Immutable, deduplicated completion credit for target achievement.

    A row is created the first time an employee completes a department on an
    order within the target period. The ``UNIQUE(employee, order, target)``
    constraint guarantees a single order cannot be credited twice for the same
    target period, even after reopen/re-complete cycles.

    A credit is never deleted. An authorised correction marks it reversed (with
    actor, timestamp and mandatory reason); reversed rows stay in the ledger and
    are excluded from achievement counts.
    """

    employee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="completion_credits",
    )
    order = models.ForeignKey(
        Order,
        on_delete=models.PROTECT,
        related_name="completion_credits",
    )
    target = models.ForeignKey(
        EmployeeTarget,
        on_delete=models.PROTECT,
        related_name="credits",
    )
    department = models.CharField(max_length=20, choices=Department.choices)
    credit_date = models.DateField(db_index=True)
    notes = models.TextField(blank=True, default="")

    is_reversed = models.BooleanField(default=False, db_index=True)
    reversed_at = models.DateTimeField(null=True, blank=True)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reversed_completion_credits",
    )
    reversal_reason = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["employee", "order", "target"],
                name="uniq_completion_credit_employee_order_target",
            ),
        ]
        indexes = [
            models.Index(fields=["employee", "department", "credit_date"]),
            models.Index(fields=["target"]),
            models.Index(fields=["target", "is_reversed"]),
        ]

    def __str__(self) -> str:
        return f"Credit {self.employee_id}/{self.order_id} on {self.credit_date}"

    def clean(self) -> None:
        """A credit must describe exactly the period it is attached to."""
        super().clean()
        if not self.target_id:
            return
        target = self.target
        if self.employee_id and target.employee_id != self.employee_id:
            raise ValidationError(
                {"employee": "The credit employee must own the target period."}
            )
        if self.department and target.department != self.department:
            raise ValidationError(
                {"department": "The credit department must match the target period."}
            )
        if self.credit_date and not (
            target.start_date <= self.credit_date <= target.end_date
        ):
            raise ValidationError(
                {"credit_date": "The credit date must fall inside the target period."}
            )
