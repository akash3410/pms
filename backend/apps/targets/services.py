"""Business logic for recurring target configurations, periods and credits.

Every date decision uses ``django.utils.timezone.localdate()`` so the business
date is always the backend's local (Asia/Dhaka) date, never a browser date.
Period materialisation is lazy and idempotent: it runs whenever periods are
read or a completion credit is recorded, so correctness does not depend on an
operator running a management command, and no scheduler infrastructure is
required. A management command is provided for explicit pre-warming.
"""
from __future__ import annotations

from datetime import date, timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.accounts.models import SystemSetting, User
from apps.audit.services import record
from apps.orders.models import Order
from apps.rbac.models import DepartmentMembership
from common.enums import Department, PeriodType
from common.exceptions import BusinessRuleError

from .models import (
    CompletionCredit,
    EmployeeTarget,
    Holiday,
    TargetConfiguration,
    TargetConfigurationRevision,
    TargetStatus,
)
from .periods import (
    DEFAULT_WEEKLY_OFF_DAY,
    WEEKDAYS,
    adjusted_weekly_target,
    next_week_start,
    normal_working_days,
    weekly_bounds,
    working_days_between,
)

WEEKLY_OFF_DAY_KEY = "targets.weekly_off_day"


# --------------------------------------------------------------------------- #
# Weekly off-day (system setting)
# --------------------------------------------------------------------------- #
def get_weekly_off_day() -> int:
    """Configured weekly off-day as a Python weekday (Mon=0 … Sun=6)."""
    setting = SystemSetting.objects.filter(key=WEEKLY_OFF_DAY_KEY).first()
    if setting is None:
        return DEFAULT_WEEKLY_OFF_DAY
    raw = setting.value
    if isinstance(raw, dict):
        raw = raw.get("weekday", DEFAULT_WEEKLY_OFF_DAY)
    try:
        weekday = int(raw)
    except (TypeError, ValueError):
        return DEFAULT_WEEKLY_OFF_DAY
    return weekday if weekday in range(7) else DEFAULT_WEEKLY_OFF_DAY


def set_weekly_off_day(actor, weekday: int, *, request=None) -> int:
    """Change the shared weekly off-day; applies from the next weekly period.

    Existing periods keep their ``off_weekday`` snapshot, so a completed or
    in-progress week is never recalculated. The weekly target for weeks that
    start after the change is computed with the new day.
    """
    try:
        weekday = int(weekday)
    except (TypeError, ValueError):
        raise BusinessRuleError({"weekday": "Weekday must be an integer 0–6."}) from None
    if weekday not in range(7):
        raise BusinessRuleError({"weekday": "Weekday must be an integer 0–6."})

    before = get_weekly_off_day()
    if before == weekday:
        return weekday

    SystemSetting.objects.update_or_create(
        key=WEEKLY_OFF_DAY_KEY,
        defaults={"value": {"weekday": weekday}, "updated_by": actor},
    )
    record(
        actor=actor,
        action="target.weekly_off_day_changed",
        target_type="targets.systemsetting",
        target_id=WEEKLY_OFF_DAY_KEY,
        before={"weekday": before, "name": WEEKDAYS[before]},
        after={"weekday": weekday, "name": WEEKDAYS[weekday]},
        request=request,
        # The change only affects weekly periods that start after it.
        effective_from=str(next_week_start(timezone.localdate())),
    )
    return weekday


# --------------------------------------------------------------------------- #
# Validation
# --------------------------------------------------------------------------- #
def validate_target_department(employee, department: str) -> None:
    """A target's department must be one the employee actually belongs to."""
    if department not in Department.values:
        raise BusinessRuleError({"department": "Unknown department."})
    if not DepartmentMembership.objects.filter(
        user=employee,
        department__code=department,
        department__is_active=True,
        ended_at__isnull=True,
    ).exists():
        raise BusinessRuleError(
            {
                "department": (
                    "Targets can only be set for employees who belong to that "
                    "department."
                )
            }
        )


@transaction.atomic
def validate_no_overlap(
    employee,
    department: str,
    period_type: str,
    start: date,
    end: date,
    exclude_pk=None,
) -> None:
    """Reject overlapping targets for one employee, department and period type.

    An employee may hold targets in more than one department, and daily/weekly
    periods are independent, so overlap is only ambiguous inside the same
    ``(employee, department, period_type)`` scope. Concurrent creates/edits for
    the same employee are serialised by taking a row lock on the employee's
    ``User`` row before the existence check.
    """
    User.objects.select_for_update().get(pk=employee.pk)
    qs = EmployeeTarget.objects.filter(
        employee=employee, department=department, period_type=period_type
    )
    if exclude_pk is not None:
        qs = qs.exclude(pk=exclude_pk)
    if qs.filter(start_date__lte=end, end_date__gte=start).exists():
        raise BusinessRuleError(
            {
                "period": (
                    "An overlapping target already exists for this employee, "
                    "department and period type."
                )
            }
        )


# --------------------------------------------------------------------------- #
# Configuration lifecycle
# --------------------------------------------------------------------------- #
def _revision(config, period_type: str, on_date: date):
    return (
        TargetConfigurationRevision.objects.filter(
            configuration=config,
            period_type=period_type,
            effective_from__lte=on_date,
        )
        .order_by("-effective_from", "-created_at")
        .first()
    )


def _store_revision(config, period_type: str, value: int, effective_from: date, actor):
    TargetConfigurationRevision.objects.update_or_create(
        configuration=config,
        period_type=period_type,
        effective_from=effective_from,
        defaults={"target_count": value, "created_by": actor},
    )


@transaction.atomic
def create_configuration(
    *,
    actor,
    employee,
    department: str,
    daily_target: int,
    weekly_target: int,
    notes: str = "",
    request=None,
) -> TargetConfiguration:
    """Create a recurring configuration that starts on the current day.

    The daily target applies to today and the weekly target applies to the rest
    of the current week (prorated by the working days that remain). A
    configuration never applies to a day that has already passed, so the first
    period starts on the creation date and no earlier.
    """
    employee = User.objects.select_for_update().get(pk=employee.pk)
    if not employee.is_active:
        raise BusinessRuleError(
            {"employee": "Cannot configure a target for an inactive employee."}
        )
    validate_target_department(employee, department)

    if daily_target <= 0:
        raise BusinessRuleError({"daily_target": "Daily target must be positive."})
    if weekly_target <= 0:
        raise BusinessRuleError({"weekly_target": "Weekly target must be positive."})

    if TargetConfiguration.objects.filter(
        employee=employee, department=department
    ).exclude(status=TargetStatus.INACTIVE).exists():
        raise BusinessRuleError(
            {
                "department": (
                    "This employee already has a target configuration for this "
                    "department. Pause or deactivate it instead of creating "
                    "another."
                )
            }
        )

    today = timezone.localdate()
    daily_from = today
    weekly_from = today

    configuration = TargetConfiguration.objects.create(
        employee=employee,
        department=department,
        status=TargetStatus.ACTIVE,
        daily_target=daily_target,
        weekly_target=weekly_target,
        daily_periods_from=daily_from,
        weekly_periods_from=weekly_from,
        notes=notes,
        created_by=actor,
        updated_by=actor,
    )
    _store_revision(configuration, PeriodType.DAILY, daily_target, daily_from, actor)
    _store_revision(configuration, PeriodType.WEEKLY, weekly_target, weekly_from, actor)

    record(
        actor=actor,
        action="target.configuration_created",
        target=configuration,
        after={
            "employee": str(employee.pk),
            "department": department,
            "daily_target": daily_target,
            "weekly_target": weekly_target,
            "status": configuration.status,
        },
        request=request,
        daily_effective_from=str(daily_from),
        weekly_effective_from=str(weekly_from),
    )
    return configuration


@transaction.atomic
def update_configuration(
    *,
    actor,
    configuration: TargetConfiguration,
    daily_target: int | None = None,
    weekly_target: int | None = None,
    notes: str | None = None,
    request=None,
) -> TargetConfiguration:
    """Update configured values; each change starts at its own next boundary.

    The currently running daily and weekly periods keep the value they were
    materialised with. Only future periods see the new value.
    """
    configuration = (
        TargetConfiguration.objects.select_for_update()
        .select_related("employee")
        .get(pk=configuration.pk)
    )
    if configuration.status == TargetStatus.INACTIVE:
        raise BusinessRuleError(
            {"detail": "A deactivated target configuration cannot be updated."}
        )

    before = {
        "daily_target": configuration.daily_target,
        "weekly_target": configuration.weekly_target,
        "notes": configuration.notes,
    }
    today = timezone.localdate()
    effective: dict[str, str] = {}

    if daily_target is not None:
        if daily_target <= 0:
            raise BusinessRuleError({"daily_target": "Daily target must be positive."})
        if daily_target != configuration.daily_target:
            effective_date = today + timedelta(days=1)
            configuration.daily_target = daily_target
            _store_revision(
                configuration, PeriodType.DAILY, daily_target, effective_date, actor
            )
            effective["daily_effective_from"] = str(effective_date)

    if weekly_target is not None:
        if weekly_target <= 0:
            raise BusinessRuleError({"weekly_target": "Weekly target must be positive."})
        if weekly_target != configuration.weekly_target:
            effective_date = next_week_start(today)
            configuration.weekly_target = weekly_target
            _store_revision(
                configuration, PeriodType.WEEKLY, weekly_target, effective_date, actor
            )
            effective["weekly_effective_from"] = str(effective_date)

    if notes is not None:
        configuration.notes = notes

    configuration.updated_by = actor
    configuration.save()

    record(
        actor=actor,
        action="target.configuration_updated",
        target=configuration,
        before=before,
        after={
            "daily_target": configuration.daily_target,
            "weekly_target": configuration.weekly_target,
            "notes": configuration.notes,
        },
        request=request,
        **effective,
    )
    return configuration


@transaction.atomic
def pause_configuration(*, actor, configuration, reason: str = "", request=None):
    configuration = TargetConfiguration.objects.select_for_update().get(
        pk=configuration.pk
    )
    if configuration.status == TargetStatus.INACTIVE:
        raise BusinessRuleError(
            {"detail": "A deactivated target configuration cannot be paused."}
        )
    if configuration.status == TargetStatus.PAUSED:
        return configuration

    before = {"status": configuration.status}
    configuration.status = TargetStatus.PAUSED
    configuration.paused_at = timezone.now()
    configuration.updated_by = actor
    configuration.save(
        update_fields=["status", "paused_at", "updated_by", "updated_at"]
    )
    record(
        actor=actor,
        action="target.configuration_paused",
        target=configuration,
        before=before,
        after={"status": configuration.status},
        request=request,
        reason=reason,
    )
    return configuration


@transaction.atomic
def resume_configuration(*, actor, configuration, request=None):
    """Resume from the next daily/weekly boundary, never mid-period."""
    configuration = (
        TargetConfiguration.objects.select_for_update()
        .select_related("employee")
        .get(pk=configuration.pk)
    )
    if configuration.status == TargetStatus.INACTIVE:
        raise BusinessRuleError(
            {"detail": "A deactivated target configuration cannot be resumed."}
        )
    if not configuration.employee.is_active:
        raise BusinessRuleError(
            {"employee": "Reactivate the employee before resuming their target."}
        )
    if configuration.status == TargetStatus.ACTIVE:
        return configuration

    today = timezone.localdate()
    daily_from = today + timedelta(days=1)
    weekly_from = next_week_start(today)

    before = {"status": configuration.status}
    configuration.status = TargetStatus.ACTIVE
    configuration.paused_at = None
    configuration.daily_periods_from = daily_from
    configuration.weekly_periods_from = weekly_from
    configuration.updated_by = actor
    configuration.save()

    # Re-anchor the effective values at the resume boundary. Without this a
    # revision created while paused could look effective for a date already in
    # the past and silently backfill periods.
    _store_revision(
        configuration, PeriodType.DAILY, configuration.daily_target, daily_from, actor
    )
    _store_revision(
        configuration, PeriodType.WEEKLY, configuration.weekly_target, weekly_from, actor
    )

    record(
        actor=actor,
        action="target.configuration_resumed",
        target=configuration,
        before=before,
        after={"status": configuration.status},
        request=request,
        daily_effective_from=str(daily_from),
        weekly_effective_from=str(weekly_from),
    )
    return configuration


@transaction.atomic
def deactivate_configuration(*, actor, configuration, reason: str = "", request=None):
    """Stop recurrence permanently; preserve configuration and all history."""
    configuration = TargetConfiguration.objects.select_for_update().get(
        pk=configuration.pk
    )
    if configuration.status == TargetStatus.INACTIVE:
        return configuration

    before = {"status": configuration.status}
    configuration.status = TargetStatus.INACTIVE
    configuration.deactivated_at = timezone.now()
    configuration.updated_by = actor
    configuration.save(
        update_fields=["status", "deactivated_at", "updated_by", "updated_at"]
    )
    record(
        actor=actor,
        action="target.configuration_deactivated",
        target=configuration,
        before=before,
        after={"status": configuration.status},
        request=request,
        reason=reason,
    )
    return configuration


@transaction.atomic
def pause_configurations_for_employee(
    employee, *, department: str | None = None, actor=None, reason: str = ""
) -> int:
    """Pause every live configuration when recurrence must stop.

    Used when an employee is deactivated or leaves a department. Reactivation
    never resumes automatically: an administrator must resume the configuration.
    """
    configurations = TargetConfiguration.objects.filter(
        employee=employee, status=TargetStatus.ACTIVE
    )
    if department is not None:
        configurations = configurations.filter(department=department)
    paused = 0
    for configuration in configurations:
        pause_configuration(
            actor=actor, configuration=configuration, reason=reason
        )
        paused += 1
    return paused


# --------------------------------------------------------------------------- #
# Period materialisation (idempotent, lazy)
# --------------------------------------------------------------------------- #
def _local_date(value) -> date:
    return timezone.localtime(value).date()


@transaction.atomic
def materialize_configuration(
    configuration, *, through_date: date | None = None
) -> dict[str, int]:
    """Create (and adjust) every period up to ``through_date``.

    Idempotent: existing periods are never duplicated, historical periods are
    never rewritten, and the configuration's high-water marks make repeated
    calls cheap. Returns ``{"daily": created, "weekly": created}``.
    """
    configuration = (
        TargetConfiguration.objects.select_for_update()
        .select_related("employee")
        .get(pk=configuration.pk)
    )
    empty = {"daily": 0, "weekly": 0}
    if configuration.status != TargetStatus.ACTIVE:
        return empty
    if not configuration.employee.is_active:
        return empty
    if not DepartmentMembership.objects.filter(
        user=configuration.employee,
        department__code=configuration.department,
        department__is_active=True,
        ended_at__isnull=True,
    ).exists():
        return empty

    today = timezone.localdate()
    through = min(through_date or today, today)
    off_weekday = get_weekly_off_day()

    created = {
        "daily": _materialize_daily(configuration, through, off_weekday),
        "weekly": _materialize_weekly(configuration, through, off_weekday),
    }
    return created


def materialize_all(*, through_date: date | None = None, configurations=None) -> dict[str, int]:
    """Materialise every active configuration (or ``configurations``)."""
    queryset = configurations
    if queryset is None:
        queryset = TargetConfiguration.objects.filter(status=TargetStatus.ACTIVE)
    totals = {"daily": 0, "weekly": 0}
    for configuration in list(queryset):
        result = materialize_configuration(configuration, through_date=through_date)
        for key in totals:
            totals[key] += result[key]
    return totals


def _materialize_daily(configuration, through: date, off_weekday: int) -> int:
    first_revision = (
        TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.DAILY
        )
        .order_by("effective_from")
        .values_list("effective_from", flat=True)
        .first()
    )
    if first_revision is None:
        return 0

    start = max(configuration.daily_periods_from, first_revision)
    if configuration.daily_materialized_through:
        start = max(
            start, configuration.daily_materialized_through + timedelta(days=1)
        )
    if start > through:
        return 0

    holidays = set(
        Holiday.objects.filter(
            date__range=(start, through), is_cancelled=False
        ).values_list("date", flat=True)
    )
    existing_days = set(
        EmployeeTarget.objects.filter(
            configuration=configuration,
            period_type=PeriodType.DAILY,
            start_date__range=(start, through),
        ).values_list("start_date", flat=True)
    )

    created = 0
    day = start
    while day <= through:
        if (
            day.weekday() != off_weekday
            and day not in holidays
            and day not in existing_days
            and not EmployeeTarget.objects.filter(
                employee_id=configuration.employee_id,
                department=configuration.department,
                period_type=PeriodType.DAILY,
                start_date=day,
            ).exists()
        ):
            revision = _revision(configuration, PeriodType.DAILY, day)
            if revision is not None:
                try:
                    with transaction.atomic():
                        EmployeeTarget.objects.create(
                            employee_id=configuration.employee_id,
                            configuration=configuration,
                            department=configuration.department,
                            period_type=PeriodType.DAILY,
                            start_date=day,
                            end_date=day,
                            target_count=revision.target_count,
                            base_target=revision.target_count,
                            adjusted_target=revision.target_count,
                            working_days=1,
                            excluded_dates=[],
                            off_weekday=off_weekday,
                            created_by=configuration.created_by,
                        )
                    created += 1
                except IntegrityError:
                    # A concurrent request materialised the same day first.
                    pass
        day += timedelta(days=1)

    TargetConfiguration.objects.filter(pk=configuration.pk).update(
        daily_materialized_through=through
    )
    configuration.daily_materialized_through = through
    return created


def _eligible_exclusions(
    configuration, period_start: date, week_end: date, existing, today: date
) -> set[date]:
    """Holiday dates that may reduce this weekly target.

    Future holidays always apply. A holiday announced before the period began
    applies to the whole period. A holiday announced during the period only
    applies to dates still in the future; an already-elapsed day is never
    removed. The same rule is re-applied to stored exclusions so a cancelled
    *future* holiday restores its allocation while a cancelled past one stays
    applied.
    """
    stored: set[date] = set()
    if existing is not None:
        for raw in existing.excluded_dates or []:
            try:
                stored.add(date.fromisoformat(raw))
            except (TypeError, ValueError):
                continue

    holidays = list(Holiday.objects.filter(date__range=(period_start, week_end)))
    cancelled = {holiday.date for holiday in holidays if holiday.is_cancelled}

    excluded: set[date] = set()
    for day in stored:
        if day > today and day in cancelled:
            continue  # cancelled future holiday: restore the allocation
        excluded.add(day)

    for holiday in holidays:
        if holiday.is_cancelled:
            continue
        if holiday.date > today:
            excluded.add(holiday.date)
        elif _local_date(holiday.created_at) < period_start:
            excluded.add(holiday.date)
        # Otherwise: announced during this week for an elapsed/current day.
        # Historical protection — do not add it.

    return excluded


def _upsert_weekly(
    configuration, period_start: date, today: date, off_weekday: int
) -> int:
    """Create or refresh the weekly period that begins on ``period_start``.

    ``period_start`` is the Monday of the week, or the creation date when the
    configuration started mid-week. The period always ends on that week's
    Sunday, and a partial first week is prorated by the days it covers.
    """
    revision = _revision(configuration, PeriodType.WEEKLY, period_start)
    if revision is None:
        return 0

    week_end = weekly_bounds(period_start)[1]
    existing = EmployeeTarget.objects.filter(
        configuration=configuration,
        period_type=PeriodType.WEEKLY,
        start_date=period_start,
    ).first()

    if existing is None:
        if EmployeeTarget.objects.filter(
            employee_id=configuration.employee_id,
            department=configuration.department,
            period_type=PeriodType.WEEKLY,
            start_date__lte=week_end,
            end_date__gte=period_start,
        ).exists():
            # A legacy weekly target already covers this week in this
            # department; never overlap it. Periods in another department are
            # independent and must still be materialised.
            return 0
        excluded = _eligible_exclusions(
            configuration, period_start, week_end, None, today
        )
        base = revision.target_count
        normal = normal_working_days(off_weekday)
        working = working_days_between(
            period_start, week_end, excluded, off_weekday
        )
        adjusted = adjusted_weekly_target(base, working, normal)
        try:
            with transaction.atomic():
                EmployeeTarget.objects.create(
                    employee_id=configuration.employee_id,
                    configuration=configuration,
                    department=configuration.department,
                    period_type=PeriodType.WEEKLY,
                    start_date=period_start,
                    end_date=week_end,
                    target_count=adjusted,
                    base_target=base,
                    adjusted_target=adjusted,
                    working_days=working,
                    excluded_dates=sorted(day.isoformat() for day in excluded),
                    off_weekday=off_weekday,
                    created_by=configuration.created_by,
                )
            return 1
        except IntegrityError:
            return 0

    # Historical weeks are immutable. Only the current (or a future) week may be
    # adjusted, and only via future/known-before-start holidays.
    if week_end < today:
        return 0

    week_off = existing.off_weekday if existing.off_weekday is not None else off_weekday
    excluded = _eligible_exclusions(
        configuration, period_start, week_end, existing, today
    )
    base = existing.base_target if existing.base_target is not None else revision.target_count
    normal = normal_working_days(week_off)
    working = working_days_between(period_start, week_end, excluded, week_off)
    adjusted = adjusted_weekly_target(base, working, normal)
    serialized = sorted(day.isoformat() for day in excluded)

    changed = (
        existing.base_target != base
        or existing.target_count != adjusted
        or existing.adjusted_target != adjusted
        or existing.working_days != working
        or (existing.excluded_dates or []) != serialized
    )
    if changed:
        existing.base_target = base
        existing.target_count = adjusted
        existing.adjusted_target = adjusted
        existing.working_days = working
        existing.excluded_dates = serialized
        existing.off_weekday = week_off
        existing.save(
            update_fields=[
                "base_target",
                "target_count",
                "adjusted_target",
                "working_days",
                "excluded_dates",
                "off_weekday",
                "updated_at",
            ]
        )
    return 0


def _materialize_weekly(configuration, through: date, off_weekday: int) -> int:
    first_revision = (
        TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        )
        .order_by("effective_from")
        .values_list("effective_from", flat=True)
        .first()
    )
    if first_revision is None:
        return 0

    floor = max(configuration.weekly_periods_from, first_revision)
    first_week = weekly_bounds(floor)[0]
    current_week = weekly_bounds(through)[0]
    if first_week > current_week:
        return 0

    def period_start(week_start: date) -> date:
        """Monday of the week, unless the configuration started later."""
        return max(week_start, floor)

    start_week = first_week
    if configuration.weekly_materialized_through:
        last_week = weekly_bounds(configuration.weekly_materialized_through)[0]
        start_week = max(start_week, last_week + timedelta(days=7))

    today = timezone.localdate()
    created = 0
    week_start = start_week
    while week_start <= current_week:
        created += _upsert_weekly(
            configuration, period_start(week_start), today, off_weekday
        )
        week_start += timedelta(days=7)

    # Always refresh the current week: a holiday announced mid-week must reduce
    # only its remaining working days.
    if current_week >= first_week:
        _upsert_weekly(
            configuration, period_start(current_week), today, off_weekday
        )

    TargetConfiguration.objects.filter(pk=configuration.pk).update(
        weekly_materialized_through=current_week
    )
    configuration.weekly_materialized_through = current_week
    return created


def current_period(configuration, period_type: str, *, on_date: date | None = None):
    """Return the materialised period containing ``on_date`` (or None)."""
    on_date = on_date or timezone.localdate()
    if period_type == PeriodType.WEEKLY:
        start, end = weekly_bounds(on_date)
        return EmployeeTarget.objects.filter(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date__lte=end,
            end_date__gte=start,
        ).first()
    return EmployeeTarget.objects.filter(
        configuration=configuration,
        period_type=PeriodType.DAILY,
        start_date=on_date,
        end_date=on_date,
    ).first()


# --------------------------------------------------------------------------- #
# Completion credits
# --------------------------------------------------------------------------- #
def record_completion_credits(
    *, order: Order, employee, department: str, credit_date: date
) -> list[CompletionCredit]:
    """Create deduplicated credits for a genuine department completion.

    One completion can contribute one credit to the employee's daily period and
    one to the applicable weekly period. If a recurring configuration's period
    has not been materialised yet (for example the first completion of the day
    arrives before any read), it is materialised first. ``UNIQUE(employee,
    order, target)`` makes the operation idempotent.
    """
    targets = EmployeeTarget.objects.filter(
        employee=employee,
        department=department,
        start_date__lte=credit_date,
        end_date__gte=credit_date,
    )

    if not targets.exists():
        configurations = TargetConfiguration.objects.filter(
            employee=employee, department=department, status=TargetStatus.ACTIVE
        )
        for configuration in configurations:
            materialize_configuration(configuration, through_date=credit_date)
        targets = EmployeeTarget.objects.filter(
            employee=employee,
            department=department,
            start_date__lte=credit_date,
            end_date__gte=credit_date,
        )

    targets = list(targets)
    for target in targets:
        # The ledger is only unambiguous when the period describes the same
        # employee and department and contains the completion date.
        if (
            target.employee_id != employee.pk
            or target.department != department
            or not (target.start_date <= credit_date <= target.end_date)
        ):
            raise BusinessRuleError(
                {
                    "target": (
                        "The target period does not belong to this employee, "
                        "department and completion date."
                    )
                }
            )

    created: list[CompletionCredit] = []
    for target in targets:
        credit, was_created = CompletionCredit.objects.get_or_create(
            employee=employee,
            order=order,
            target=target,
            defaults={"department": department, "credit_date": credit_date},
        )
        if was_created:
            created.append(credit)
    return created


@transaction.atomic
def reverse_completion_credit(*, actor, credit, reason: str, request=None):
    """Reverse one credit with a mandatory reason; never deletes history."""
    reason = (reason or "").strip()
    if not reason:
        raise BusinessRuleError(
            {"reason": "A reason is required to reverse a completion credit."}
        )

    credit = (
        CompletionCredit.objects.select_for_update()
        .select_related("employee", "order", "target")
        .get(pk=credit.pk)
    )
    if credit.is_reversed:
        raise BusinessRuleError(
            {"detail": "This completion credit has already been reversed."}
        )

    credit.is_reversed = True
    credit.reversed_at = timezone.now()
    credit.reversed_by = actor if getattr(actor, "pk", None) else None
    credit.reversal_reason = reason
    credit.save(
        update_fields=[
            "is_reversed",
            "reversed_at",
            "reversed_by",
            "reversal_reason",
            "updated_at",
        ]
    )

    record(
        actor=actor,
        action="target.completion_credit_reversed",
        target=credit,
        before={"is_reversed": False},
        after={"is_reversed": True, "reason": reason},
        request=request,
        employee=str(credit.employee_id),
        order=str(credit.order_id),
        target_period=str(credit.target_id),
        credit_date=str(credit.credit_date),
    )
    return credit
