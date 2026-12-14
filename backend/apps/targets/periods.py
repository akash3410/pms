"""Pure calendar and rounding helpers for the recurring target system.

Kept free of database access so the rules can be unit-tested directly:
* daily periods are the local calendar day;
* weekly periods are Monday 00:00 through Sunday 23:59 (local business date);
* weekly targets are prorated by eligible working days;
* all final figures use ROUND_HALF_UP, never Python's bankers' rounding.
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from common.enums import PeriodType

#: Monday = 0 … Sunday = 6, matching ``date.weekday()``. Friday is the default.
DEFAULT_WEEKLY_OFF_DAY = 4
WEEKDAYS = (
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
)


def round_half_up(numerator: int | float, denominator: int) -> int:
    """Return ``numerator / denominator`` rounded half up to a whole number."""
    if denominator <= 0:
        raise ValueError("denominator must be positive")
    value = Decimal(str(numerator)) / Decimal(denominator)
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def weekly_bounds(on_date: date) -> tuple[date, date]:
    """Inclusive Monday–Sunday bounds of the week containing ``on_date``."""
    start = on_date - timedelta(days=on_date.weekday())
    return start, start + timedelta(days=6)


def next_week_start(on_date: date) -> date:
    """Start of the first weekly period that begins strictly after ``on_date``."""
    return on_date + timedelta(days=7 - on_date.weekday())


def normal_working_days(off_weekday: int) -> int:
    """Working days in a normal week (7 minus the one fixed weekly off-day)."""
    if off_weekday not in range(7):
        raise ValueError("off_weekday must be 0..6")
    return sum(1 for weekday in range(7) if weekday != off_weekday)


def working_days_between(
    start: date, end: date, excluded: set[date], off_weekday: int
) -> int:
    """Eligible working days in the inclusive ``start``–``end`` range.

    A weekly period that starts mid-week (a configuration created on a
    Wednesday) only counts the days it actually covers, so its target is never
    prorated against days that had no target.
    """
    if end < start:
        return 0
    return sum(
        1
        for offset in range((end - start).days + 1)
        if (day := start + timedelta(days=offset)).weekday() != off_weekday
        and day not in excluded
    )


def weekly_working_days(week_start: date, excluded: set[date], off_weekday: int) -> int:
    """Eligible working days in the week, excluding the off-day and holidays."""
    return working_days_between(
        week_start, week_start + timedelta(days=6), excluded, off_weekday
    )


def adjusted_weekly_target(
    base_target: int, working_days: int, normal_days: int
) -> int:
    """Prorate ``base_target`` by eligible working days, ROUND_HALF_UP.

    ``Base Weekly Target × (Actual Working Days / Normal Working Days)``. The
    result is derived from the original base target every time, so repeated
    adjustments never compound rounding error. When every working day is
    excluded the adjusted target is zero.
    """
    if normal_days <= 0:
        return 0
    working_days = max(0, min(working_days, normal_days))
    return round_half_up(base_target * working_days, normal_days)


def period_bounds(period_type: str, on_date: date) -> tuple[date, date]:
    """Inclusive bounds of the period containing ``on_date``."""
    if period_type == PeriodType.DAILY:
        return on_date, on_date
    if period_type == PeriodType.WEEKLY:
        return weekly_bounds(on_date)
    raise ValueError(f"Unsupported recurring period type: {period_type}")
