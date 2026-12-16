"""Regression tests for the corrective target-system implementation.

One class per audit finding of ``TA.md`` (A–G), plus the authoritative business
rules: a new configuration starts at the next boundary, weekly periods are
complete Monday–Sunday weeks, daily periods are plain calendar days, and the
first completion of a new day always writes both its daily and its weekly
credit.

The calendar used here is fixed: Mon 14 Dec 2026 … Sun 20 Dec 2026, next Monday
21 Dec 2026. Only the backend business date is frozen (monkeypatched
``timezone.localdate``), never the database.
"""
from datetime import UTC, date, datetime

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.production.services import update_department_status
from apps.targets.models import (
    CompletionCredit,
    EmployeeTarget,
    TargetConfiguration,
    TargetConfigurationRevision,
    TargetStatus,
)
from apps.targets.services import (
    create_configuration,
    deactivate_configuration,
    materialize_configuration,
    pause_configuration,
    record_completion_credits,
    reverse_completion_credit,
    update_configuration,
)
from common.enums import Department as DepartmentCode
from common.enums import PeriodType, ProductionStatus

pytestmark = pytest.mark.django_db

MON = date(2026, 12, 14)
TUE = date(2026, 12, 15)
WED = date(2026, 12, 16)
THU = date(2026, 12, 17)
FRI = date(2026, 12, 18)
SAT = date(2026, 12, 19)
SUN = date(2026, 12, 20)
NEXT_MON = date(2026, 12, 21)
NEXT_SUN = date(2026, 12, 27)


class Clock:
    """Freeze the backend business date (Asia/Dhaka) inside the test process."""

    def __init__(self, day: date):
        self.day = day

    def __call__(self) -> date:  # pragma: no cover - trivial
        return self.day

    def set(self, day: date) -> date:
        self.day = day
        return day


@pytest.fixture
def business_date(monkeypatch):
    """``business_date(TUE)`` freezes today and returns a mutable clock."""

    def freeze(day: date) -> Clock:
        clock = Clock(day)
        monkeypatch.setattr("apps.targets.services.timezone.localdate", clock)
        return clock

    return freeze


def auth_client(user) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def configure(admin_user, employee, **overrides) -> TargetConfiguration:
    data = {
        "actor": admin_user,
        "employee": employee,
        "department": DepartmentCode.CUTTING,
        "daily_target": 10,
        "weekly_target": 50,
    }
    data.update(overrides)
    return create_configuration(**data)


def backdate(configuration, *, daily_from: date, weekly_from: date):
    """Shift an existing configuration's start back (test setup only)."""
    TargetConfiguration.objects.filter(pk=configuration.pk).update(
        daily_periods_from=daily_from,
        weekly_periods_from=weekly_from,
        daily_materialized_through=None,
        weekly_materialized_through=None,
    )
    TargetConfigurationRevision.objects.filter(
        configuration=configuration, period_type=PeriodType.DAILY
    ).update(effective_from=daily_from)
    TargetConfigurationRevision.objects.filter(
        configuration=configuration, period_type=PeriodType.WEEKLY
    ).update(effective_from=weekly_from)
    configuration.refresh_from_db()
    return configuration


def assert_daily_and_weekly_periods(configuration, on_date: date):
    daily = EmployeeTarget.objects.filter(
        configuration=configuration,
        period_type=PeriodType.DAILY,
        start_date=on_date,
    )
    assert daily.count() == 1, "a daily period must exist for the completion date"
    weekly = EmployeeTarget.objects.get(
        configuration=configuration,
        period_type=PeriodType.WEEKLY,
        start_date__lte=on_date,
        end_date__gte=on_date,
    )
    assert weekly.start_date.weekday() == 0, "a weekly period must start on Monday"
    assert (weekly.end_date - weekly.start_date).days == 6
    return daily.get(), weekly


# --------------------------------------------------------------------------- #
# Section 3.3 / Section 14 — effective dates of a NEW configuration
# --------------------------------------------------------------------------- #
class TestNewConfigurationEffectiveDates:
    @pytest.mark.parametrize(
        "created, expected_daily, expected_weekly",
        [
            (MON, TUE, NEXT_MON),       # Monday → Tuesday / following Monday
            (TUE, WED, NEXT_MON),       # Tuesday → Wednesday / next Monday
            (WED, THU, NEXT_MON),       # Wednesday → Thursday / next Monday
            (THU, FRI, NEXT_MON),       # Thursday → Friday / next Monday
            (FRI, SAT, NEXT_MON),       # Friday → Saturday / next Monday
            (SAT, SUN, NEXT_MON),       # Saturday → Sunday / next Monday
            (SUN, NEXT_MON, NEXT_MON),  # Sunday → Monday / tomorrow (Monday)
        ],
    )
    def test_daily_starts_next_day_and_weekly_starts_next_monday(
        self, business_date, admin_user, cutting_user, created, expected_daily, expected_weekly
    ):
        business_date(created)
        configuration = configure(admin_user, cutting_user)
        assert configuration.daily_periods_from == expected_daily
        assert configuration.weekly_periods_from == expected_weekly

    def test_no_period_exists_on_the_creation_day(
        self, business_date, admin_user, cutting_user
    ):
        business_date(TUE)
        configuration = configure(admin_user, cutting_user)
        assert materialize_configuration(configuration) == {"daily": 0, "weekly": 0}
        assert not EmployeeTarget.objects.filter(configuration=configuration).exists()

    def test_first_weekly_period_is_a_complete_monday_to_sunday_week(
        self, business_date, admin_user, cutting_user
    ):
        clock = business_date(TUE)
        configuration = configure(admin_user, cutting_user)
        clock.set(NEXT_MON)
        materialize_configuration(configuration)

        weekly = EmployeeTarget.objects.get(
            configuration=configuration, period_type=PeriodType.WEEKLY
        )
        assert (weekly.start_date, weekly.end_date) == (NEXT_MON, NEXT_SUN)
        assert weekly.base_target == 50
        assert weekly.adjusted_target == 50  # never prorated
        assert weekly.target_count == 50
        assert weekly.excluded_dates == []

    def test_daily_periods_cover_every_calendar_day(
        self, business_date, admin_user, cutting_user
    ):
        clock = business_date(TUE)
        configuration = configure(admin_user, cutting_user)
        clock.set(SUN)
        materialize_configuration(configuration)

        days = list(
            EmployeeTarget.objects.filter(
                configuration=configuration, period_type=PeriodType.DAILY
            )
            .order_by("start_date")
            .values_list("start_date", flat=True)
        )
        # Wednesday … Sunday, Friday included: no weekday is skipped.
        assert days == [WED, THU, FRI, SAT, SUN]


# --------------------------------------------------------------------------- #
# Findings A + B — daily credit loss on the first completion of a new day
# --------------------------------------------------------------------------- #
class TestDailyCreditMaterialisation:
    def test_first_completion_of_a_new_day_writes_daily_and_weekly_credits(
        self, business_date, admin_user, cutting_user, order
    ):
        # Created on Friday 11 Dec: daily from Sat 12, weekly from Mon 14.
        clock = business_date(date(2026, 12, 11))
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        materialize_configuration(configuration)  # daily 12…15 + week 14…20
        assert_daily_and_weekly_periods(configuration, TUE)

        # Wednesday arrives. No read happens before the completion: exactly the
        # situation that used to write only the weekly credit (finding A).
        clock.set(WED)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=WED,
        )

        period_types = {credit.target.period_type for credit in created}
        assert period_types == {PeriodType.DAILY, PeriodType.WEEKLY}
        credits = CompletionCredit.objects.filter(order=order, employee=cutting_user)
        assert credits.count() == 2
        daily_credit = credits.get(target__period_type=PeriodType.DAILY)
        weekly_credit = credits.get(target__period_type=PeriodType.WEEKLY)
        assert daily_credit.credit_date == WED
        assert daily_credit.target.start_date == WED
        assert weekly_credit.target.start_date == MON

    def test_existing_weekly_period_does_not_hide_the_daily_period(
        self, business_date, admin_user, cutting_user, order
    ):
        clock = business_date(date(2026, 12, 11))
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        materialize_configuration(configuration)

        # The precondition reported by the audit: the running weekly period
        # covers Wednesday while Wednesday's daily period does not exist yet.
        weekly_period = EmployeeTarget.objects.get(
            configuration=configuration, period_type=PeriodType.WEEKLY
        )
        assert (weekly_period.start_date, weekly_period.end_date) == (MON, SUN)
        assert weekly_period.start_date <= WED <= weekly_period.end_date
        assert not EmployeeTarget.objects.filter(
            configuration=configuration,
            period_type=PeriodType.DAILY,
            start_date=WED,
        ).exists()

        clock.set(WED)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=WED,
        )

        assert {credit.target.period_type for credit in created} == {
            PeriodType.DAILY,
            PeriodType.WEEKLY,
        }
        assert EmployeeTarget.objects.filter(
            configuration=configuration,
            period_type=PeriodType.DAILY,
            start_date=WED,
        ).exists()
        assert CompletionCredit.objects.filter(
            target=weekly_period, order=order
        ).exists()

    def test_repeated_completion_creates_no_duplicate_credits(
        self, business_date, admin_user, cutting_user, order
    ):
        clock = business_date(date(2026, 12, 11))
        configure(admin_user, cutting_user)
        clock.set(WED)
        for _ in range(3):
            record_completion_credits(
                order=order,
                employee=cutting_user,
                department=DepartmentCode.CUTTING,
                credit_date=WED,
            )
        assert CompletionCredit.objects.filter(order=order).count() == 2

    def test_paused_configuration_earns_no_credits(
        self, business_date, admin_user, cutting_user, order
    ):
        clock = business_date(MON)
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        pause_configuration(actor=admin_user, configuration=configuration)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=TUE,
        )
        assert created == []
        assert CompletionCredit.objects.filter(order=order).count() == 0

    def test_deactivated_configuration_earns_no_credits(
        self, business_date, admin_user, cutting_user, order
    ):
        clock = business_date(MON)
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        deactivate_configuration(actor=admin_user, configuration=configuration)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=TUE,
        )
        assert created == []
        assert not EmployeeTarget.objects.filter(configuration=configuration).exists()

    def test_not_yet_effective_configuration_earns_no_credits(
        self, business_date, admin_user, cutting_user, order
    ):
        business_date(TUE)  # created Tuesday: daily starts Wednesday
        configure(admin_user, cutting_user)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=TUE,
        )
        assert created == []

    def test_reversed_credit_is_excluded_and_recompletion_stays_deduplicated(
        self, business_date, admin_user, cutting_user, order
    ):
        clock = business_date(date(2026, 12, 11))
        configure(admin_user, cutting_user)
        clock.set(WED)
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=WED,
        )
        daily_credit = next(
            credit
            for credit in created
            if credit.target.period_type == PeriodType.DAILY
        )
        reverse_completion_credit(
            actor=admin_user, credit=daily_credit, reason="Verified duplicate"
        )
        again = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=WED,
        )
        assert again == []
        daily_credit.refresh_from_db()
        assert daily_credit.is_reversed is True
        assert CompletionCredit.objects.filter(order=order).count() == 2

    def test_reassignment_before_completion_credits_the_current_assignee(
        self, business_date, admin_user, cutting_user, operator_user, order
    ):
        from apps.orders.services import assign_employee
        from apps.rbac.models import Department, DepartmentMembership

        DepartmentMembership.objects.create(
            user=operator_user,
            department=Department.objects.get(code=DepartmentCode.CUTTING),
            is_primary=False,
        )
        clock = business_date(date(2026, 12, 11))
        configure(admin_user, operator_user)
        clock.set(TUE)
        assign_employee(
            order=order,
            department=DepartmentCode.CUTTING,
            new_employee=operator_user,
            assigned_by=admin_user,
        )
        update_department_status(
            order=order,
            employee=operator_user,
            department=DepartmentCode.CUTTING,
            new_status=ProductionStatus.COMPLETED,
        )
        assert CompletionCredit.objects.filter(
            employee=operator_user, order=order
        ).count() == 2
        assert not CompletionCredit.objects.filter(
            employee=cutting_user, order=order
        ).exists()


# --------------------------------------------------------------------------- #
# Finding C — replacement configuration mid-week
# --------------------------------------------------------------------------- #
class TestReplacementConfiguration:
    def _old_configuration(self, business_date, admin_user, cutting_user):
        clock = business_date(MON)
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        materialize_configuration(configuration)
        return configuration

    def test_mid_week_replacement_starts_daily_wednesday_and_weekly_next_monday(
        self, business_date, admin_user, cutting_user
    ):
        old = self._old_configuration(business_date, admin_user, cutting_user)
        business_date(TUE)
        deactivate_configuration(actor=admin_user, configuration=old)
        replacement = configure(admin_user, cutting_user)
        assert replacement.daily_periods_from == WED
        assert replacement.weekly_periods_from == NEXT_MON

        clock = business_date(WED)
        materialize_configuration(replacement)
        # No partial week for the replacement, and no overlap with the old week.
        assert not EmployeeTarget.objects.filter(
            configuration=replacement, period_type=PeriodType.WEEKLY
        ).exists()
        assert EmployeeTarget.objects.filter(
            configuration=replacement, period_type=PeriodType.DAILY, start_date=WED
        ).exists()

        clock.set(NEXT_MON)
        materialize_configuration(replacement)
        weekly = EmployeeTarget.objects.get(
            configuration=replacement, period_type=PeriodType.WEEKLY
        )
        assert (weekly.start_date, weekly.end_date) == (NEXT_MON, NEXT_SUN)
        assert weekly.target_count == 50

    def test_replacement_on_sunday_starts_monday(self, business_date, admin_user, cutting_user):
        old = self._old_configuration(business_date, admin_user, cutting_user)
        business_date(SUN)
        deactivate_configuration(actor=admin_user, configuration=old)
        replacement = configure(admin_user, cutting_user)
        assert replacement.daily_periods_from == NEXT_MON
        assert replacement.weekly_periods_from == NEXT_MON

    def test_replacement_on_monday_starts_tuesday_and_following_monday(
        self, business_date, admin_user, cutting_user
    ):
        business_date(date(2026, 12, 7))
        old = configure(admin_user, cutting_user)
        business_date(MON)
        deactivate_configuration(actor=admin_user, configuration=old)
        replacement = configure(admin_user, cutting_user)
        assert replacement.daily_periods_from == TUE
        assert replacement.weekly_periods_from == NEXT_MON

    def test_repeated_materialisation_is_idempotent(
        self, business_date, admin_user, cutting_user
    ):
        old = self._old_configuration(business_date, admin_user, cutting_user)
        clock = business_date(TUE)
        deactivate_configuration(actor=admin_user, configuration=old)
        replacement = configure(admin_user, cutting_user)
        clock.set(NEXT_MON)
        first = materialize_configuration(replacement)
        second = materialize_configuration(replacement)
        assert first["weekly"] == 1
        assert second["weekly"] == 0
        assert (
            EmployeeTarget.objects.filter(
                configuration=replacement, period_type=PeriodType.WEEKLY
            ).count()
            == 1
        )

    def test_old_configuration_history_is_preserved(
        self, business_date, admin_user, cutting_user
    ):
        old = self._old_configuration(business_date, admin_user, cutting_user)
        old_periods = list(
            EmployeeTarget.objects.filter(configuration=old).values_list(
                "pk", "start_date", "target_count"
            )
        )
        business_date(TUE)
        deactivate_configuration(actor=admin_user, configuration=old)
        configure(admin_user, cutting_user)
        assert (
            list(
                EmployeeTarget.objects.filter(configuration=old).values_list(
                    "pk", "start_date", "target_count"
                )
            )
            == old_periods
        )


# --------------------------------------------------------------------------- #
# Finding F — weekly updates never rewrite the running week
# --------------------------------------------------------------------------- #
class TestWeeklyUpdateBoundaries:
    def _running_week(self, business_date, admin_user, cutting_user):
        clock = business_date(date(2026, 12, 7))  # previous Monday
        configuration = configure(admin_user, cutting_user)
        clock.set(MON)
        materialize_configuration(configuration)
        return configuration

    def test_monday_weekly_update_applies_from_the_following_monday(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        business_date(MON)
        update_configuration(
            actor=admin_user, configuration=configuration, weekly_target=60
        )
        revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).order_by("-effective_from").first()
        assert revision.effective_from == NEXT_MON

        materialize_configuration(configuration)
        running = EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=MON,
        )
        assert running.target_count == 50  # unchanged all week

    def test_tuesday_weekly_update_applies_from_next_monday(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        business_date(TUE)
        update_configuration(
            actor=admin_user, configuration=configuration, weekly_target=60
        )
        revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).order_by("-effective_from").first()
        assert revision.effective_from == NEXT_MON
        materialize_configuration(configuration)
        assert EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=MON,
        ).target_count == 50

    def test_sunday_weekly_update_applies_from_tomorrow(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        business_date(SUN)
        update_configuration(
            actor=admin_user, configuration=configuration, weekly_target=60
        )
        revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).order_by("-effective_from").first()
        assert revision.effective_from == NEXT_MON
        materialize_configuration(configuration)
        assert EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=MON,
        ).target_count == 50
        business_date(NEXT_MON)
        materialize_configuration(configuration)
        assert EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=NEXT_MON,
        ).target_count == 60

    def test_tuesday_update_of_both_targets_uses_independent_boundaries(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        business_date(TUE)
        update_configuration(
            actor=admin_user,
            configuration=configuration,
            daily_target=15,
            weekly_target=60,
        )
        daily = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.DAILY
        ).order_by("-effective_from").first()
        weekly = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).order_by("-effective_from").first()
        assert (daily.effective_from, daily.target_count) == (WED, 15)
        assert (weekly.effective_from, weekly.target_count) == (NEXT_MON, 60)

    def test_same_day_repeat_update_keeps_the_latest_value(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        business_date(TUE)
        update_configuration(
            actor=admin_user, configuration=configuration, daily_target=15
        )
        update_configuration(
            actor=admin_user, configuration=configuration, daily_target=20
        )
        revisions = list(
            TargetConfigurationRevision.objects.filter(
                configuration=configuration, period_type=PeriodType.DAILY
            ).order_by("effective_from")
        )
        assert [(r.effective_from, r.target_count) for r in revisions] == [
            (date(2026, 12, 8), 10),  # first daily boundary of the config
            (WED, 20),
        ]

    def test_consecutive_day_updates_keep_their_order(
        self, business_date, admin_user, cutting_user
    ):
        configuration = self._running_week(business_date, admin_user, cutting_user)
        clock = business_date(TUE)
        update_configuration(
            actor=admin_user, configuration=configuration, daily_target=15
        )
        clock.set(WED)
        update_configuration(
            actor=admin_user, configuration=configuration, daily_target=20
        )
        revisions = list(
            TargetConfigurationRevision.objects.filter(
                configuration=configuration, period_type=PeriodType.DAILY
            ).order_by("effective_from")
        )
        assert [(r.effective_from, r.target_count) for r in revisions] == [
            (date(2026, 12, 8), 10),  # first daily boundary of the config
            (WED, 15),
            (THU, 20),
        ]


# --------------------------------------------------------------------------- #
# Section 10 — legacy manual targets stay readable and unwritable
# --------------------------------------------------------------------------- #
class TestLegacyManualTargets:
    def _legacy_period(self, cutting_user, admin_user):
        return EmployeeTarget.objects.create(
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            period_type=PeriodType.DAILY,
            start_date=date(2026, 1, 5),
            end_date=date(2026, 1, 5),
            target_count=9,
            created_by=admin_user,
        )

    def test_legacy_period_remains_readable(self, admin_user, cutting_user):
        period = self._legacy_period(cutting_user, admin_user)
        resp = auth_client(admin_user).get(f"/api/v1/targets/{period.pk}/")
        assert resp.status_code == 200
        assert resp.data["target_count"] == 9
        assert resp.data["is_managed"] is False

    @pytest.mark.parametrize("method", ["post", "put", "patch", "delete"])
    def test_period_endpoint_rejects_every_write(
        self, admin_user, cutting_user, method
    ):
        period = self._legacy_period(cutting_user, admin_user)
        client = auth_client(admin_user)
        collection = getattr(client, method)("/api/v1/targets/", {}, format="json")
        item = getattr(client, method)(
            f"/api/v1/targets/{period.pk}/", {"target_count": 999}, format="json"
        )
        assert collection.status_code == 405
        assert item.status_code == 405
        period.refresh_from_db()
        assert period.target_count == 9

    def test_employee_cannot_write_periods(self, cutting_user, admin_user):
        period = self._legacy_period(cutting_user, admin_user)
        client = auth_client(cutting_user)
        assert client.post("/api/v1/targets/", {}, format="json").status_code == 405
        assert (
            client.patch(
                f"/api/v1/targets/{period.pk}/", {"target_count": 1}, format="json"
            ).status_code
            == 405
        )


# --------------------------------------------------------------------------- #
# Finding G — one Asia/Dhaka business calendar
# --------------------------------------------------------------------------- #
class TestBusinessCalendar:
    def _configured(self, admin_user, cutting_user):
        configuration = configure(admin_user, cutting_user)
        return backdate(configuration, daily_from=MON, weekly_from=MON)

    def test_completion_just_after_dhaka_midnight_credits_the_new_day(
        self, admin_user, cutting_user, order, monkeypatch
    ):
        self._configured(admin_user, cutting_user)
        # 18:30 UTC on 15 Dec is 00:30 on 16 Dec in Asia/Dhaka.
        moment = datetime(2026, 12, 15, 18, 30, tzinfo=UTC)
        monkeypatch.setattr(timezone, "now", lambda: moment)
        with timezone.override("Asia/Dhaka"):
            update_department_status(
                order=order,
                employee=cutting_user,
                department=DepartmentCode.CUTTING,
                new_status=ProductionStatus.COMPLETED,
            )
        daily_credit = CompletionCredit.objects.get(
            order=order, target__period_type=PeriodType.DAILY
        )
        assert daily_credit.credit_date == WED

    def test_completion_just_before_dhaka_midnight_credits_the_old_day(
        self, admin_user, cutting_user, order, monkeypatch
    ):
        self._configured(admin_user, cutting_user)
        # 17:30 UTC on 15 Dec is 23:30 on 15 Dec in Asia/Dhaka.
        moment = datetime(2026, 12, 15, 17, 30, tzinfo=UTC)
        monkeypatch.setattr(timezone, "now", lambda: moment)
        with timezone.override("Asia/Dhaka"):
            update_department_status(
                order=order,
                employee=cutting_user,
                department=DepartmentCode.CUTTING,
                new_status=ProductionStatus.COMPLETED,
            )
        daily_credit = CompletionCredit.objects.get(
            order=order, target__period_type=PeriodType.DAILY
        )
        assert daily_credit.credit_date == TUE

    def test_week_boundary_is_monday_to_sunday(self, admin_user, cutting_user):
        from apps.targets.periods import weekly_bounds

        assert weekly_bounds(SUN) == (MON, SUN)
        assert weekly_bounds(NEXT_MON) == (NEXT_MON, NEXT_SUN)


# --------------------------------------------------------------------------- #
# Section 9 — monthly reporting follows the actual credit dates
# --------------------------------------------------------------------------- #
class TestMonthlyReporting:
    def test_weekly_credits_are_counted_in_the_month_of_their_credit_date(
        self, admin_user, cutting_user, order
    ):
        january_week = EmployeeTarget.objects.create(
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            period_type=PeriodType.WEEKLY,
            start_date=date(2026, 1, 26),
            end_date=date(2026, 2, 1),
            target_count=5,
            base_target=5,
            adjusted_target=5,
            created_by=admin_user,
        )
        february_week = EmployeeTarget.objects.create(
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            period_type=PeriodType.WEEKLY,
            start_date=date(2026, 2, 2),
            end_date=date(2026, 2, 8),
            target_count=5,
            base_target=5,
            adjusted_target=5,
            created_by=admin_user,
        )
        for target, day in (
            (january_week, date(2026, 1, 28)),
            (february_week, date(2026, 2, 2)),
        ):
            CompletionCredit.objects.create(
                employee=cutting_user,
                order=order,
                target=target,
                department=DepartmentCode.CUTTING,
                credit_date=day,
            )
        resp = auth_client(admin_user).get("/api/v1/reports/targets/monthly/?year=2026")
        assert resp.status_code == 200
        months = {row["month"] for row in resp.data}
        assert {"2026-01", "2026-02"} <= months


# --------------------------------------------------------------------------- #
# API contract used by web and mobile
# --------------------------------------------------------------------------- #
class TestConfigurationSerializerContract:
    def test_new_configuration_reports_its_start_dates_and_flags(
        self, business_date, admin_user, cutting_user
    ):
        business_date(TUE)
        configuration = configure(admin_user, cutting_user)
        data = auth_client(admin_user).get(
            f"/api/v1/target-configurations/{configuration.pk}/"
        ).data
        assert data["daily_periods_from"] == str(WED)
        assert data["weekly_periods_from"] == str(NEXT_MON)
        assert data["daily_started"] is False
        assert data["weekly_started"] is False
        assert data["next_daily_effective"] is None
        assert data["next_weekly_effective"] is None
        assert data["active_daily_target"] is None
        assert data["active_weekly_target"] is None

    def test_current_and_pending_values_are_distinct(
        self, business_date, admin_user, cutting_user
    ):
        clock = business_date(MON)
        configuration = configure(admin_user, cutting_user)
        clock.set(TUE)
        materialize_configuration(configuration)
        update_configuration(
            actor=admin_user,
            configuration=configuration,
            daily_target=15,
            weekly_target=60,
        )
        data = auth_client(admin_user).get(
            f"/api/v1/target-configurations/{configuration.pk}/"
        ).data
        assert data["daily_started"] is True
        assert data["weekly_started"] is False
        assert data["active_daily_target"] == 10  # today still uses the old value
        assert data["pending_daily_target"] == 15
        assert str(data["next_daily_effective"]) == str(WED)
        # The weekly value has not started yet, so its only revision is the
        # initial one: it is a start date, never a pending update.
        assert data["pending_weekly_target"] is None
        assert data["next_weekly_effective"] is None
        assert data["weekly_periods_from"] == str(NEXT_MON)

    def test_configuration_status_survives_pause_and_resume(
        self, business_date, admin_user, cutting_user
    ):
        business_date(TUE)
        configuration = configure(admin_user, cutting_user)
        pause_configuration(actor=admin_user, configuration=configuration)
        paused = auth_client(admin_user).get(
            f"/api/v1/target-configurations/{configuration.pk}/"
        ).data
        assert paused["status"] == TargetStatus.PAUSED
        resumed = auth_client(admin_user).post(
            f"/api/v1/target-configurations/{configuration.pk}/resume/",
            {},
            format="json",
        )
        assert resumed.status_code == 200
        assert resumed.data["status"] == TargetStatus.ACTIVE
        # Resume uses the same next-boundary rule as a new configuration.
        assert resumed.data["daily_periods_from"] == str(WED)
