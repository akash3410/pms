"""Tests for the recurring employee target system.

Covers activation boundaries, idempotent materialisation, weekly working-day
adjustment (including mid-period holidays and HALF_UP rounding), pause/resume,
employee lifecycle, completion credits and report scoping.
"""
from datetime import date, datetime, time, timedelta
from datetime import timezone as dt_timezone

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.rbac.models import (
    Department,
    DepartmentMembership,
    Permission,
    Role,
    RolePermission,
    UserRole,
)
from apps.rbac.services import end_department_membership
from apps.targets.models import (
    CompletionCredit,
    EmployeeTarget,
    Holiday,
    TargetConfiguration,
    TargetConfigurationRevision,
    TargetStatus,
)
from apps.targets.periods import (
    adjusted_weekly_target,
    next_week_start,
    round_half_up,
    weekly_bounds,
)
from apps.targets.services import (
    create_configuration,
    deactivate_configuration,
    get_weekly_off_day,
    materialize_configuration,
    pause_configuration,
    record_completion_credits,
    resume_configuration,
    reverse_completion_credit,
    set_weekly_off_day,
    update_configuration,
)
from common.enums import Department as DepartmentCode
from common.enums import PeriodType, ProductionStatus
from common.exceptions import BusinessRuleError
pytestmark = pytest.mark.django_db


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def make_configuration(admin_user, employee, **overrides):
    data = {
        "actor": admin_user,
        "employee": employee,
        "department": DepartmentCode.CUTTING,
        "daily_target": 10,
        "weekly_target": 50,
    }
    data.update(overrides)
    return create_configuration(**data)


def anchor_to_today(configuration, *, weekly_week_start: date | None = None):
    """Move a configuration's start back to the current period (test setup)."""
    today = timezone.localdate()
    week_start = weekly_week_start or weekly_bounds(today)[0]
    TargetConfiguration.objects.filter(pk=configuration.pk).update(
        daily_periods_from=today,
        weekly_periods_from=week_start,
        daily_materialized_through=None,
        weekly_materialized_through=None,
    )
    TargetConfigurationRevision.objects.filter(
        configuration=configuration, period_type=PeriodType.DAILY
    ).update(effective_from=today)
    TargetConfigurationRevision.objects.filter(
        configuration=configuration, period_type=PeriodType.WEEKLY
    ).update(effective_from=week_start)
    configuration.refresh_from_db()
    return configuration


def make_holiday(name, day, *, created_before: date | None = None, created_by=None):
    if created_by is None:
        from apps.accounts.models import User

        created_by = User.objects.first()
    holiday = Holiday.objects.create(
        date=day,
        name=name,
        holiday_type="FACTORY",
        created_by=created_by,
    )
    if created_before is not None:
        Holiday.objects.filter(pk=holiday.pk).update(
            created_at=timezone.make_aware(
                datetime.combine(created_before, time(9, 0)),
                timezone.get_current_timezone(),
            )
        )
        holiday.refresh_from_db()
    return holiday


# --------------------------------------------------------------------------- #
# Pure calendar / rounding rules
# --------------------------------------------------------------------------- #
class TestPeriodMath:
    def test_round_half_up_examples(self):
        assert round_half_up(50 * 5, 6) == 42  # 41.666…
        assert round_half_up(50 * 4, 6) == 33  # 33.333…
        assert round_half_up(414, 10) == 41  # 41.4
        assert round_half_up(415, 10) == 42  # 41.5
        assert round_half_up(416, 10) == 42  # 41.6

    def test_weekly_is_monday_to_sunday(self):
        start, end = weekly_bounds(date(2026, 12, 16))  # Wednesday
        assert start == date(2026, 12, 14)
        assert end == date(2026, 12, 20)

    def test_next_week_start_from_sunday_is_tomorrow(self):
        assert next_week_start(date(2026, 12, 13)) == date(2026, 12, 14)

    def test_next_week_start_from_monday_is_next_week(self):
        assert next_week_start(date(2026, 12, 14)) == date(2026, 12, 21)

    def test_all_days_excluded_gives_zero(self):
        assert adjusted_weekly_target(50, 0, 6) == 0


# --------------------------------------------------------------------------- #
# Activation and materialisation
# --------------------------------------------------------------------------- #
class TestActivation:
    def test_starts_at_next_daily_and_weekly_boundaries(self, admin_user, cutting_user):
        configuration = make_configuration(admin_user, cutting_user)
        today = timezone.localdate()
        assert configuration.daily_periods_from == today + timedelta(days=1)
        assert configuration.weekly_periods_from == next_week_start(today)
        assert configuration.status == TargetStatus.ACTIVE

    def test_materialising_today_creates_nothing(self, admin_user, cutting_user):
        configuration = make_configuration(admin_user, cutting_user)
        created = materialize_configuration(configuration)
        assert created == {"daily": 0, "weekly": 0}
        assert EmployeeTarget.objects.filter(configuration=configuration).count() == 0

    def test_daily_materialisation_is_idempotent(self, admin_user, cutting_user):
        configuration = anchor_to_today(
            make_configuration(admin_user, cutting_user)
        )
        first = materialize_configuration(configuration)
        second = materialize_configuration(configuration)
        periods = EmployeeTarget.objects.filter(
            configuration=configuration, period_type=PeriodType.DAILY
        )
        # Today may be the weekly off-day (Friday), in which case no daily period
        # is applicable; otherwise exactly one period exists after both calls.
        assert periods.count() in {0, 1}
        assert first["daily"] + second["daily"] == periods.count()

    def test_weekly_materialisation_is_idempotent(self, admin_user, cutting_user):
        configuration = anchor_to_today(
            make_configuration(admin_user, cutting_user)
        )
        materialize_configuration(configuration)
        materialize_configuration(configuration)
        assert (
            EmployeeTarget.objects.filter(
                configuration=configuration, period_type=PeriodType.WEEKLY
            ).count()
            == 1
        )

    def test_duplicate_live_configuration_rejected(self, admin_user, cutting_user):
        make_configuration(admin_user, cutting_user)
        with pytest.raises(BusinessRuleError):
            make_configuration(admin_user, cutting_user)

    def test_same_employee_in_two_departments_gets_independent_periods(
        self, admin_user, cutting_user
    ):
        DepartmentMembership.objects.create(
            user=cutting_user,
            department=Department.objects.get(code=DepartmentCode.OPERATOR),
            is_primary=False,
        )
        cutting = anchor_to_today(make_configuration(admin_user, cutting_user))
        operator = anchor_to_today(
            make_configuration(
                admin_user, cutting_user, department=DepartmentCode.OPERATOR
            )
        )

        materialize_configuration(cutting)
        materialize_configuration(operator)

        today = timezone.localdate()
        daily = EmployeeTarget.objects.filter(
            employee=cutting_user, period_type=PeriodType.DAILY, start_date=today
        )
        if today.weekday() != get_weekly_off_day():
            assert daily.count() == 2
            assert {period.department for period in daily} == {
                DepartmentCode.CUTTING,
                DepartmentCode.OPERATOR,
            }
        weekly = EmployeeTarget.objects.filter(
            employee=cutting_user, period_type=PeriodType.WEEKLY
        )
        assert weekly.count() == 2
        assert {period.department for period in weekly} == {
            DepartmentCode.CUTTING,
            DepartmentCode.OPERATOR,
        }

    def test_inactive_employee_cannot_be_configured(self, admin_user, cutting_user):
        cutting_user.is_active = False
        cutting_user.save(update_fields=["is_active"])
        with pytest.raises(BusinessRuleError):
            make_configuration(admin_user, cutting_user)


class TestWeeklyAdjustment:
    def _past_week_with_holiday(self, admin_user, cutting_user, holiday_offset, *, friday=False):
        today = timezone.localdate()
        week_start = today - timedelta(days=today.weekday() + 14)  # two Mondays ago
        configuration = make_configuration(admin_user, cutting_user)
        TargetConfiguration.objects.filter(pk=configuration.pk).update(
            weekly_periods_from=week_start
        )
        TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).update(effective_from=week_start)
        configuration.refresh_from_db()
        make_holiday(
            "Declared earlier",
            week_start + timedelta(days=holiday_offset),
            created_before=week_start - timedelta(days=5),
            created_by=admin_user,
        )
        materialize_configuration(configuration)
        period = EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=week_start,
        )
        return configuration, period

    def test_holiday_reduces_weekly_target(self, admin_user, cutting_user):
        _, period = self._past_week_with_holiday(
            admin_user, cutting_user, 2  # Wednesday
        )
        assert period.base_target == 50
        assert period.working_days == 5
        assert period.target_count == 42  # 50 × 5/6 = 41.66 → 42
        assert period.adjusted_target == 42

    def test_holiday_on_weekly_off_day_is_not_double_counted(self, admin_user, cutting_user):
        _, period = self._past_week_with_holiday(
            admin_user, cutting_user, 4  # Friday is the default off-day
        )
        assert period.working_days == 6
        assert period.target_count == 50

    def test_adjustment_uses_base_not_previous_adjusted_value(self, admin_user, cutting_user):
        configuration, period = self._past_week_with_holiday(
            admin_user, cutting_user, 2
        )
        # Change the base weekly target; the current period is historical and
        # must not be rewritten.
        update_configuration(
            actor=admin_user, configuration=configuration, weekly_target=60
        )
        period.refresh_from_db()
        assert period.target_count == 42

    def test_mid_period_holiday_only_reduces_future_days(
        self, admin_user, cutting_user, monkeypatch
    ):
        # Wednesday 16 Dec 2026; week runs Mon 14 – Sun 20.
        fixed_today = date(2026, 12, 16)
        monkeypatch.setattr(
            "apps.targets.services.timezone.localdate", lambda: fixed_today
        )
        configuration = make_configuration(admin_user, cutting_user)
        week_start = date(2026, 12, 14)
        TargetConfiguration.objects.filter(pk=configuration.pk).update(
            weekly_periods_from=week_start
        )
        TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).update(effective_from=week_start)
        configuration.refresh_from_db()

        # An elapsed Tuesday holiday declared today must not change the target.
        past = make_holiday(
            "Past Tuesday", date(2026, 12, 15), created_by=admin_user
        )
        Holiday.objects.filter(pk=past.pk).update(
            created_at=timezone.make_aware(
                datetime(2026, 12, 16, 12, 0), timezone.get_current_timezone()
            )
        )
        materialize_configuration(configuration, through_date=fixed_today)
        period = EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=week_start,
        )
        assert period.target_count == 50
        assert period.working_days == 6

        # A future Thursday holiday reduces exactly one working day.
        future = make_holiday(
            "Future Thursday", date(2026, 12, 17), created_by=admin_user
        )
        Holiday.objects.filter(pk=future.pk).update(
            created_at=timezone.make_aware(
                datetime(2026, 12, 16, 12, 5), timezone.get_current_timezone()
            )
        )
        materialize_configuration(configuration, through_date=fixed_today)
        period.refresh_from_db()
        assert period.target_count == 42
        assert period.working_days == 5

    def test_all_working_days_excluded_gives_zero(self, admin_user, cutting_user):
        today = timezone.localdate()
        week_start = today - timedelta(days=today.weekday() + 14)
        configuration = make_configuration(admin_user, cutting_user)
        TargetConfiguration.objects.filter(pk=configuration.pk).update(
            weekly_periods_from=week_start
        )
        TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).update(effective_from=week_start)
        configuration.refresh_from_db()
        off = get_weekly_off_day()
        for offset in range(7):
            day = week_start + timedelta(days=offset)
            if day.weekday() == off:
                continue
            make_holiday(
                f"Holiday {offset}",
                day,
                created_before=week_start - timedelta(days=3),
                created_by=admin_user,
            )
        materialize_configuration(configuration)
        period = EmployeeTarget.objects.get(
            configuration=configuration,
            period_type=PeriodType.WEEKLY,
            start_date=week_start,
        )
        assert period.target_count == 0
        assert period.working_days == 0


class TestConfigurationLifecycle:
    def test_update_daily_and_weekly_have_independent_effective_dates(
        self, admin_user, cutting_user
    ):
        configuration = make_configuration(admin_user, cutting_user)
        today = timezone.localdate()
        update_configuration(
            actor=admin_user,
            configuration=configuration,
            daily_target=15,
            weekly_target=60,
        )
        daily_revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.DAILY
        ).order_by("-effective_from").first()
        weekly_revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration, period_type=PeriodType.WEEKLY
        ).order_by("-effective_from").first()
        assert daily_revision.effective_from == today + timedelta(days=1)
        assert weekly_revision.effective_from == next_week_start(today)

    def test_update_appends_revision_and_keeps_superseded_one(
        self, admin_user, cutting_user
    ):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        today = timezone.localdate()
        update_configuration(
            actor=admin_user, configuration=configuration, daily_target=15
        )
        revisions = list(
            TargetConfigurationRevision.objects.filter(
                configuration=configuration, period_type=PeriodType.DAILY
            ).order_by("effective_from")
        )
        assert [(r.effective_from, r.target_count) for r in revisions] == [
            (today, 10),
            (today + timedelta(days=1), 15),
        ]

    def test_pause_stops_periods_and_resume_restarts_at_next_boundary(
        self, admin_user, cutting_user
    ):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        before = EmployeeTarget.objects.filter(configuration=configuration).count()

        configuration = pause_configuration(
            actor=admin_user, configuration=configuration
        )
        assert configuration.status == TargetStatus.PAUSED
        materialize_configuration(configuration)
        assert EmployeeTarget.objects.filter(configuration=configuration).count() == before

        resume_configuration(actor=admin_user, configuration=configuration)
        configuration.refresh_from_db()
        today = timezone.localdate()
        assert configuration.status == TargetStatus.ACTIVE
        assert configuration.daily_periods_from == today + timedelta(days=1)
        assert configuration.weekly_periods_from == next_week_start(today)
        # No retroactive backfill for the paused interval.
        materialize_configuration(configuration)
        assert EmployeeTarget.objects.filter(configuration=configuration).count() == before

    def test_deactivate_stops_recurrence_and_preserves_history(
        self, admin_user, cutting_user
    ):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        periods = EmployeeTarget.objects.filter(configuration=configuration).count()
        configuration = deactivate_configuration(
            actor=admin_user, configuration=configuration
        )
        materialize_configuration(configuration)
        assert configuration.status == TargetStatus.INACTIVE
        assert EmployeeTarget.objects.filter(configuration=configuration).count() == periods
        assert TargetConfiguration.objects.filter(pk=configuration.pk).exists()

    def test_department_transfer_pauses_old_configuration(self, admin_user, cutting_user):
        configuration = make_configuration(admin_user, cutting_user)
        membership = DepartmentMembership.objects.get(
            user=cutting_user, department__code=DepartmentCode.CUTTING, ended_at__isnull=True
        )
        end_department_membership(admin_user, membership)
        configuration.refresh_from_db()
        assert configuration.status == TargetStatus.PAUSED

    def test_inactive_employee_has_no_new_periods(self, admin_user, cutting_user):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        cutting_user.is_active = False
        cutting_user.save(update_fields=["is_active"])
        assert materialize_configuration(configuration) == {"daily": 0, "weekly": 0}
        cutting_user.is_active = True
        cutting_user.save(update_fields=["is_active"])
        # Reactivation alone does not resume anything; the configuration is still
        # ACTIVE here only because we bypassed the RBAC deactivation service.
        assert configuration.status == TargetStatus.ACTIVE


class TestWeeklyOffDay:
    def test_default_is_friday(self):
        assert get_weekly_off_day() == 4

    def test_change_is_audited(self, admin_user):
        set_weekly_off_day(admin_user, 5)
        assert get_weekly_off_day() == 5
        assert AuditLog.objects.filter(action="target.weekly_off_day_changed").exists()

    def test_employee_can_read_but_not_change_setting(self, cutting_user, admin_user):
        client = auth_client(cutting_user)
        assert client.get("/api/v1/targets/settings/").status_code == 200
        assert (
            client.patch(
                "/api/v1/targets/settings/", {"weekly_off_day": 5}, format="json"
            ).status_code
            == 403
        )
        admin = auth_client(admin_user)
        resp = admin.patch(
            "/api/v1/targets/settings/", {"weekly_off_day": 5}, format="json"
        )
        assert resp.status_code == 200
        assert resp.data["weekly_off_day_name"] == "Saturday"


# --------------------------------------------------------------------------- #
# Completion credits
# --------------------------------------------------------------------------- #
class TestCompletionCredits:
    def _configured(self, admin_user, employee):
        configuration = anchor_to_today(make_configuration(admin_user, employee))
        materialize_configuration(configuration)
        return configuration

    def test_daily_and_weekly_receive_one_credit_each(
        self, admin_user, cutting_user, order
    ):
        self._configured(admin_user, cutting_user)
        today = timezone.localdate()
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=today,
        )
        period_types = {credit.target.period_type for credit in created}
        assert PeriodType.WEEKLY in period_types
        if today.weekday() != get_weekly_off_day():
            assert len(created) == 2
            assert PeriodType.DAILY in period_types
        else:
            assert len(created) == 1

    def test_repeated_completion_is_idempotent(self, admin_user, cutting_user, order):
        self._configured(admin_user, cutting_user)
        today = timezone.localdate()
        record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=today,
        )
        again = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=today,
        )
        assert again == []
        assert CompletionCredit.objects.filter(order=order).count() == 2

    def test_lazy_materialisation_credits_first_completion(
        self, admin_user, cutting_user, order
    ):
        # No read happened before completion: the credit path must materialise.
        anchor_to_today(make_configuration(admin_user, cutting_user))
        today = timezone.localdate()
        created = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=today,
        )
        assert any(
            credit.target.period_type == PeriodType.WEEKLY for credit in created
        )

    def test_completion_credits_current_assignee_after_reassignment(
        self, admin_user, cutting_user, operator_user, order
    ):
        from apps.orders.services import assign_employee
        from apps.production.services import update_department_status

        # Make operator a Cutting member and give them a Cutting target.
        DepartmentMembership.objects.create(
            user=operator_user,
            department=Department.objects.get(code="CUTTING"),
            is_primary=False,
        )
        self._configured(admin_user, operator_user)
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
            employee=operator_user, order=order, department=DepartmentCode.CUTTING
        ).exists()
        assert not CompletionCredit.objects.filter(
            employee=cutting_user, order=order, department=DepartmentCode.CUTTING
        ).exists()

    def test_reversal_requires_reason_and_excludes_achievement(
        self, admin_user, cutting_user, order
    ):
        self._configured(admin_user, cutting_user)
        today = timezone.localdate()
        credit = record_completion_credits(
            order=order,
            employee=cutting_user,
            department=DepartmentCode.CUTTING,
            credit_date=today,
        )[0]
        with pytest.raises(BusinessRuleError):
            reverse_completion_credit(actor=admin_user, credit=credit, reason="  ")
        reverse_completion_credit(
            actor=admin_user, credit=credit, reason="Duplicate verification"
        )
        credit.refresh_from_db()
        assert credit.is_reversed is True
        assert credit.reversal_reason == "Duplicate verification"
        assert AuditLog.objects.filter(
            action="target.completion_credit_reversed"
        ).exists()
        with pytest.raises(BusinessRuleError):
            reverse_completion_credit(actor=admin_user, credit=credit, reason="again")


# --------------------------------------------------------------------------- #
# Reporting and permissions
# --------------------------------------------------------------------------- #
class TestReporting:
    def _report_user(self, user):
        role = Role.objects.create(code="DEPT_REPORT", name="Department report")
        RolePermission.objects.create(
            role=role,
            permission=Permission.objects.get(key="reports.view_reports"),
            scope="DEPARTMENT",
        )
        UserRole.objects.create(user=user, role=role)
        return user

    def test_department_scoped_report_does_not_leak_other_departments(
        self, admin_user, cutting_user, operator_user
    ):
        for employee, department in (
            (cutting_user, DepartmentCode.CUTTING),
            (operator_user, DepartmentCode.OPERATOR),
        ):
            configuration = make_configuration(
                admin_user,
                employee,
                department=department,
                daily_target=5,
                weekly_target=20,
            )
            anchor_to_today(configuration)
            materialize_configuration(configuration)

        user = self._report_user(cutting_user)
        resp = auth_client(user).get("/api/v1/reports/targets/")
        assert resp.status_code == 200
        employees = {row["employee"]["id"] for row in resp.data}
        assert str(cutting_user.pk) in employees
        assert str(operator_user.pk) not in employees

    def test_monthly_report_splits_credits_by_actual_completion_date(
        self, admin_user, cutting_user, order
    ):
        for day in (date(2026, 1, 31), date(2026, 2, 1)):
            target = EmployeeTarget.objects.create(
                employee=cutting_user,
                department=DepartmentCode.CUTTING,
                period_type=PeriodType.DAILY,
                start_date=day,
                end_date=day,
                target_count=5,
                base_target=5,
                adjusted_target=5,
                created_by=admin_user,
            )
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

    def test_targets_report_returns_adjusted_weekly_fields(
        self, admin_user, cutting_user
    ):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        resp = auth_client(admin_user).get("/api/v1/reports/targets/?period_type=WEEKLY")
        assert resp.status_code == 200
        weekly = next(row for row in resp.data if row["period_type"] == "WEEKLY")
        assert weekly["base_target"] == 50
        assert weekly["adjusted_target"] == weekly["target_count"]
        assert "overachievement" in weekly


class TestConfigurationAPI:
    def test_create_configuration_via_api(self, admin_user, cutting_user):
        resp = auth_client(admin_user).post(
            "/api/v1/target-configurations/",
            {
                "employee": str(cutting_user.pk),
                "department": "CUTTING",
                "daily_target": 10,
                "weekly_target": 50,
            },
            format="json",
        )
        assert resp.status_code == 201, resp.data
        assert resp.data["daily_target"] == 10
        assert resp.data["weekly_target"] == 50
        assert resp.data["status"] == "ACTIVE"

    def test_employee_cannot_create_configuration(self, cutting_user):
        resp = auth_client(cutting_user).post(
            "/api/v1/target-configurations/",
            {
                "employee": str(cutting_user.pk),
                "department": "CUTTING",
                "daily_target": 10,
                "weekly_target": 50,
            },
            format="json",
        )
        assert resp.status_code == 403

    def test_pause_and_resume_actions(self, admin_user, cutting_user):
        configuration = make_configuration(admin_user, cutting_user)
        client = auth_client(admin_user)
        paused = client.post(
            f"/api/v1/target-configurations/{configuration.pk}/pause/", {}, format="json"
        )
        assert paused.status_code == 200, paused.data
        assert paused.data["status"] == "PAUSED"
        resumed = client.post(
            f"/api/v1/target-configurations/{configuration.pk}/resume/", {}, format="json"
        )
        assert resumed.status_code == 200, resumed.data
        assert resumed.data["status"] == "ACTIVE"

    def test_generated_period_cannot_be_edited_via_api(self, admin_user, cutting_user):
        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        period = EmployeeTarget.objects.filter(configuration=configuration).first()
        if period is None:
            pytest.skip("Today is the weekly off-day and no period exists.")
        resp = auth_client(admin_user).patch(
            f"/api/v1/targets/{period.pk}/", {"target_count": 999}, format="json"
        )
        assert resp.status_code == 400


class TestHolidayAPI:
    def test_admin_creates_and_employee_reads_only(self, admin_user, cutting_user):
        admin = auth_client(admin_user)
        resp = admin.post(
            "/api/v1/holidays/",
            {
                "date": "2026-12-25",
                "name": "Christmas",
                "holiday_type": "GOVERNMENT",
            },
            format="json",
        )
        assert resp.status_code == 201, resp.data
        employee = auth_client(cutting_user)
        listed = employee.get("/api/v1/holidays/")
        assert listed.status_code == 200
        assert listed.data["count"] == 1
        forbidden = employee.post(
            "/api/v1/holidays/",
            {"date": "2026-12-26", "name": "Boxing Day"},
            format="json",
        )
        assert forbidden.status_code == 403

    def test_cancel_keeps_row(self, admin_user):
        admin = auth_client(admin_user)
        created = admin.post(
            "/api/v1/holidays/",
            {"date": "2026-12-25", "name": "Christmas"},
            format="json",
        )
        holiday_id = created.data["id"]
        resp = admin.post(f"/api/v1/holidays/{holiday_id}/cancel/", {}, format="json")
        assert resp.status_code == 200
        assert resp.data["is_cancelled"] is True
        assert Holiday.objects.filter(pk=holiday_id).exists()


class TestTimezone:
    def test_local_business_date_uses_asia_dhaka(self, settings, monkeypatch):
        settings.TIME_ZONE = "Asia/Dhaka"
        # 18:30 UTC on 13 Dec is 00:30 on 14 Dec in Dhaka.
        moment = datetime(2026, 12, 13, 18, 30, tzinfo=dt_timezone.utc)
        monkeypatch.setattr(timezone, "now", lambda: moment)
        with timezone.override("Asia/Dhaka"):
            assert timezone.localdate() == date(2026, 12, 14)
