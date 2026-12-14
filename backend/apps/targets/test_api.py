"""API tests for target periods, completion credits and reports.

Recurring-only policy (POMS rule 2.1): the period endpoint is read-only. No
new ``EmployeeTarget`` may be created through a normal API workflow — not by an
admin and not by a superuser — and neither legacy nor generated periods can be
edited there. Those tests are paired with model-level coverage that keeps the
underlying integrity rules (overlap, credit protection, deletion safety)
verified for rows that already exist.
"""
import io
import threading
from datetime import timedelta

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient

from apps.targets.models import (
    CompletionCredit,
    EmployeeTarget,
    TargetConfiguration,
    TargetConfigurationRevision,
)
from common.enums import Department, PeriodType, ProductionStatus

pytestmark = pytest.mark.django_db


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _img():
    buf = io.BytesIO()
    Image.new("RGB", (120, 80), (1, 2, 3)).save(buf, format="PNG")
    return SimpleUploadedFile("c.png", buf.getvalue(), content_type="image/png")


def _period_payload(employee, **over):
    today = timezone.localdate()
    payload = {
        "employee": str(employee.pk),
        "department": Department.CUTTING,
        "period_type": PeriodType.DAILY,
        "start_date": today.isoformat(),
        "end_date": today.isoformat(),
        "target_count": 10,
    }
    payload.update(over)
    return payload


def make_legacy_target(employee, created_by, *, day=None, target_count=10, **over):
    """Create a pre-existing (configuration-less) period directly.

    The API no longer writes periods, so historical rows are set up the way
    they exist in production: straight into the table, which is exactly what
    the read endpoints must keep serving.
    """
    day = day or timezone.localdate()
    data = {
        "employee": employee,
        "department": Department.CUTTING,
        "period_type": PeriodType.DAILY,
        "start_date": day,
        "end_date": day,
        "target_count": target_count,
        "base_target": target_count,
        "adjusted_target": target_count,
        "created_by": created_by,
    }
    data.update(over)
    return EmployeeTarget.objects.create(**data)


class TestTargetPeriodsAreReadOnly:
    """The period endpoint never creates or mutates a target (rule 2.1)."""

    def test_admin_cannot_create_target(self, admin_user, cutting_user):
        resp = auth_client(admin_user).post(
            "/api/v1/targets/", _period_payload(cutting_user), format="json"
        )
        assert resp.status_code == 405
        assert EmployeeTarget.objects.count() == 0

    def test_employee_cannot_create_target(self, cutting_user):
        resp = auth_client(cutting_user).post(
            "/api/v1/targets/", _period_payload(cutting_user), format="json"
        )
        assert resp.status_code == 405
        assert EmployeeTarget.objects.count() == 0

    def test_superuser_gets_no_manual_creation_exception(self, cutting_user):
        root = get_user_model().objects.create_superuser(
            username="root-targets", password="R00t-Pass-9x!"
        )
        resp = auth_client(root).post(
            "/api/v1/targets/", _period_payload(cutting_user), format="json"
        )
        assert resp.status_code == 405
        assert EmployeeTarget.objects.count() == 0

    def test_legacy_period_cannot_be_edited(self, admin_user, cutting_user):
        target = make_legacy_target(cutting_user, admin_user)
        resp = auth_client(admin_user).patch(
            f"/api/v1/targets/{target.pk}/", {"target_count": 999}, format="json"
        )
        assert resp.status_code == 405
        target.refresh_from_db()
        assert target.target_count == 10

    def test_generated_period_cannot_be_edited(self, admin_user, cutting_user):
        from apps.targets.services import materialize_configuration
        from apps.targets.test_recurring import anchor_to_today, make_configuration

        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        generated = EmployeeTarget.objects.filter(configuration=configuration).first()
        if generated is None:
            pytest.skip("Today is the weekly off-day and no period exists.")
        resp = auth_client(admin_user).patch(
            f"/api/v1/targets/{generated.pk}/", {"target_count": 999}, format="json"
        )
        assert resp.status_code == 405
        generated.refresh_from_db()
        assert generated.target_count != 999

    def test_period_cannot_be_deleted(self, admin_user, cutting_user):
        target = make_legacy_target(cutting_user, admin_user)
        resp = auth_client(admin_user).delete(f"/api/v1/targets/{target.pk}/")
        assert resp.status_code == 405
        assert EmployeeTarget.objects.filter(pk=target.pk).exists()


class TestTargetPeriodReadCompatibility:
    """Legacy and generated periods stay fully readable (rule 2.1)."""

    def test_admin_can_list_targets(self, admin_user, cutting_user):
        make_legacy_target(cutting_user, admin_user)
        resp = auth_client(admin_user).get("/api/v1/targets/")
        assert resp.status_code == 200
        assert resp.data["count"] == 1
        row = resp.data["results"][0]
        assert row["target_count"] == 10
        assert row["is_managed"] is False

    def test_generated_period_is_flagged_managed(self, admin_user, cutting_user):
        from apps.targets.services import materialize_configuration
        from apps.targets.test_recurring import anchor_to_today, make_configuration

        configuration = anchor_to_today(make_configuration(admin_user, cutting_user))
        materialize_configuration(configuration)
        generated = EmployeeTarget.objects.filter(configuration=configuration).first()
        if generated is None:
            pytest.skip("Today is the weekly off-day and no period exists.")
        resp = auth_client(admin_user).get(f"/api/v1/targets/{generated.pk}/")
        assert resp.status_code == 200
        assert resp.data["is_managed"] is True
        assert resp.data["configuration"] == str(configuration.pk)

    def test_employee_only_sees_own_periods(self, admin_user, cutting_user, operator_user):
        make_legacy_target(cutting_user, admin_user)
        make_legacy_target(operator_user, admin_user, department=Department.OPERATOR)
        resp = auth_client(cutting_user).get("/api/v1/targets/")
        assert resp.status_code == 200
        assert resp.data["count"] == 1
        assert resp.data["results"][0]["employee"]["id"] == str(cutting_user.pk)


class TestCompletionIntegration:
    def _create_order(self, admin_user, cutting_user, operator_user):
        client = auth_client(admin_user)
        resp = client.post(
            "/api/v1/orders/",
            {
                "order_number": "ORD-TGT-1",
                "original_image": _img(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 201, resp.data
        return resp.data["id"]

    def test_completion_creates_credit(self, admin_user, cutting_user, operator_user):
        make_legacy_target(cutting_user, admin_user)
        order_id = self._create_order(admin_user, cutting_user, operator_user)
        resp = auth_client(cutting_user).patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED},
            format="json",
        )
        assert resp.status_code == 200
        assert CompletionCredit.objects.filter(
            employee=cutting_user, order_id=order_id, department=Department.CUTTING
        ).count() == 1

    def test_reopen_and_recomplete_no_double_credit(
        self, admin_user, cutting_user, operator_user
    ):
        make_legacy_target(cutting_user, admin_user)
        order_id = self._create_order(admin_user, cutting_user, operator_user)
        client = auth_client(cutting_user)
        client.patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED},
            format="json",
        )
        client.patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.PENDING},
            format="json",
        )
        client.patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED},
            format="json",
        )
        assert (
            CompletionCredit.objects.filter(
                employee=cutting_user, order_id=order_id
            ).count()
            == 1
        )


class TestTargetImmutability:
    """POMS-AUDIT-006: identity fields are immutable once credits exist.

    The endpoint no longer writes at all, so immutability is structural; these
    tests prove that a credited period survives an attempted rewrite and that
    its credits are untouched.
    """

    def _create_order(self, admin_user, cutting_user, operator_user, number="ORD-TGT-2"):
        resp = auth_client(admin_user).post(
            "/api/v1/orders/",
            {
                "order_number": number,
                "original_image": _img(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 201, resp.data
        return resp.data["id"]

    def _target_with_credit(self, admin_user, cutting_user, operator_user):
        target = make_legacy_target(cutting_user, admin_user)
        order_id = self._create_order(admin_user, cutting_user, operator_user)
        auth_client(cutting_user).patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED},
            format="json",
        )
        return target

    def test_period_with_credit_is_read_only(self, admin_user, cutting_user, operator_user):
        target = self._target_with_credit(admin_user, cutting_user, operator_user)
        client = auth_client(admin_user)
        for payload in (
            {"employee": str(operator_user.pk)},
            {"period_type": PeriodType.WEEKLY},
            {"start_date": "2030-01-01", "end_date": "2030-01-01"},
            {"target_count": 25},
        ):
            resp = client.patch(f"/api/v1/targets/{target.pk}/", payload, format="json")
            assert resp.status_code == 405, payload
        target.refresh_from_db()
        assert target.target_count == 10
        assert target.employee_id == cutting_user.pk

    def test_credit_survives_attempted_period_edit(self, admin_user, cutting_user, operator_user):
        target = self._target_with_credit(admin_user, cutting_user, operator_user)
        auth_client(admin_user).patch(
            f"/api/v1/targets/{target.pk}/", {"target_count": 25}, format="json"
        )
        assert CompletionCredit.objects.filter(target=target).count() == 1


class TestTargetOverlapIntegrity:
    """POMS-AUDIT-006: overlap prevention is safe under concurrency."""

    def test_db_constraint_rejects_overlapping_targets(self, admin_user, cutting_user):
        make_legacy_target(cutting_user, admin_user)
        # Bypass every application-level check and insert an overlapping row
        # directly; the PostgreSQL exclusion constraint must reject it.
        with pytest.raises(IntegrityError), transaction.atomic():
            make_legacy_target(cutting_user, admin_user, target_count=5)

    def test_same_day_in_another_department_is_allowed(
        self, admin_user, cutting_user
    ):
        make_legacy_target(cutting_user, admin_user)
        make_legacy_target(
            cutting_user, admin_user, department=Department.OPERATOR
        )
        assert EmployeeTarget.objects.filter(employee=cutting_user).count() == 2

    @pytest.mark.django_db(transaction=True)
    def test_concurrent_overlapping_targets_only_one_wins(self, admin_user, cutting_user):
        """Two racing inserts can only ever produce one row.

        PostgreSQL arbitrates the exclusion constraint; when it detects the
        cross-transaction wait it aborts one participant instead of both, so
        either a clean ``IntegrityError`` or a deadlock victim counts as the
        rejected attempt.
        """
        from django.db import DatabaseError, OperationalError

        barrier = threading.Barrier(2)
        results = []

        def worker():
            from django.db import connection

            try:
                barrier.wait(timeout=5)
                with transaction.atomic():
                    make_legacy_target(cutting_user, admin_user, target_count=7)
                results.append("created")
            except (IntegrityError, OperationalError, DatabaseError):
                results.append("rejected")
            except Exception as exc:  # noqa: BLE001
                results.append(exc)
            finally:
                connection.close()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=20)

        from django.db import connections

        connections.close_all()

        assert not any(isinstance(r, Exception) for r in results), results
        assert results.count("created") == 1, results
        assert results.count("rejected") == 1, results
        assert EmployeeTarget.objects.filter(employee=cutting_user).count() == 1


class TestCompletionCreditProtection:
    """POMS-AUDIT-019: CompletionCredit is immutable historical attribution."""

    def _target_with_credit(self, admin_user, cutting_user, operator_user):
        target = make_legacy_target(cutting_user, admin_user)
        resp = auth_client(admin_user).post(
            "/api/v1/orders/",
            {
                "order_number": "ORD-CR-19",
                "original_image": _img(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 201, resp.data
        order_id = resp.data["id"]
        auth_client(cutting_user).patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED},
            format="json",
        )
        return target

    def test_target_with_credits_cannot_be_deleted(self, admin_user, cutting_user, operator_user):
        from django.db.models.deletion import ProtectedError

        target = self._target_with_credit(admin_user, cutting_user, operator_user)
        with pytest.raises(ProtectedError):
            target.delete()
        # The credit (and its target) survive the attempted delete.
        assert CompletionCredit.objects.filter(target=target).exists()
        assert EmployeeTarget.objects.filter(pk=target.pk).exists()

    def test_admin_blocks_deleting_any_target(self, admin_user, cutting_user, operator_user):
        from django.contrib.admin.sites import AdminSite

        from apps.targets.admin import EmployeeTargetAdmin

        yesterday = timezone.localdate() - timedelta(days=1)
        plain = make_legacy_target(cutting_user, admin_user, day=yesterday)
        credited = self._target_with_credit(admin_user, cutting_user, operator_user)
        admin = EmployeeTargetAdmin(EmployeeTarget, AdminSite())
        assert admin.has_delete_permission(None, plain) is False
        assert admin.has_delete_permission(None, credited) is False
        assert admin.has_add_permission(None) is False
        assert admin.has_change_permission(None, plain) is False

    def test_admin_blocks_deleting_completion_credit(self, admin_user, cutting_user, operator_user):
        from django.contrib.admin.sites import AdminSite

        from apps.targets.admin import CompletionCreditAdmin

        self._target_with_credit(admin_user, cutting_user, operator_user)
        admin = CompletionCreditAdmin(CompletionCredit, AdminSite())
        assert admin.has_delete_permission(None) is False
        assert admin.has_delete_permission(None, CompletionCredit.objects.first()) is False
        assert admin.has_add_permission(None) is False
        assert admin.has_change_permission(None) is False

    def test_admin_blocks_deleting_configuration_and_revision(
        self, admin_user, cutting_user
    ):
        from django.contrib.admin.sites import AdminSite

        from apps.targets.admin import (
            HolidayAdmin,
            TargetConfigurationAdmin,
            TargetConfigurationRevisionAdmin,
        )
        from apps.targets.models import Holiday
        from apps.targets.test_recurring import make_configuration

        configuration = make_configuration(admin_user, cutting_user)
        site = AdminSite()
        assert (
            TargetConfigurationAdmin(TargetConfiguration, site).has_delete_permission(
                None, configuration
            )
            is False
        )
        revision = TargetConfigurationRevision.objects.filter(
            configuration=configuration
        ).first()
        assert (
            TargetConfigurationRevisionAdmin(TargetConfigurationRevision, site)
            .has_delete_permission(None, revision)
            is False
        )
        assert HolidayAdmin(Holiday, site).has_delete_permission(None) is False


class TestReports:
    def test_dashboard_admin(self, admin_user):
        resp = auth_client(admin_user).get("/api/v1/reports/dashboard/")
        assert resp.status_code == 200
        for key in ("orders_total", "orders_by_status", "active_employees", "recent_orders"):
            assert key in resp.data

    def test_dashboard_forbidden_for_employee(self, cutting_user):
        resp = auth_client(cutting_user).get("/api/v1/reports/dashboard/")
        assert resp.status_code == 403

    def test_employee_report(self, admin_user, cutting_user, operator_user):
        resp = auth_client(admin_user).get("/api/v1/reports/employees/")
        assert resp.status_code == 200
        assert isinstance(resp.data, list)

    def test_production_report(self, admin_user):
        resp = auth_client(admin_user).get("/api/v1/reports/production/")
        assert resp.status_code == 200
        assert "cutting" in resp.data and "operator" in resp.data

    def test_targets_report(self, admin_user, cutting_user):
        make_legacy_target(cutting_user, admin_user)
        resp = auth_client(admin_user).get("/api/v1/reports/targets/")
        assert resp.status_code == 200
        assert isinstance(resp.data, list)
        assert resp.data[0]["target_count"] == 10


class TestReportsHardening:
    """POMS-AUDIT-013 / 017: real completion dates + bounded reports."""

    def _complete_order(self, admin_user, cutting_user, operator_user, number):
        resp = auth_client(admin_user).post(
            "/api/v1/orders/",
            {
                "order_number": number,
                "original_image": _img(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 201, resp.data
        order_id = resp.data["id"]
        auth_client(cutting_user).patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED}, format="json",
        )
        auth_client(operator_user).patch(
            f"/api/v1/orders/{order_id}/status/",
            {"status": ProductionStatus.COMPLETED}, format="json",
        )
        return order_id

    def test_dashboard_counts_completed_today_from_history(
        self, admin_user, cutting_user, operator_user
    ):
        before = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/"
        ).data["orders_completed_today"]
        self._complete_order(admin_user, cutting_user, operator_user, "ORD-TODAY")
        after = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/"
        ).data["orders_completed_today"]
        assert after == before + 1

    def test_dashboard_ignores_updated_at_only_changes(
        self, admin_user, cutting_user, operator_user
    ):
        # A non-completion update (order_number edit) changes updated_at but is not
        # a completion; the count must not move.
        order_id = self._complete_order(admin_user, cutting_user, operator_user, "ORD-TODAY2")
        before = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/"
        ).data["orders_completed_today"]
        auth_client(admin_user).patch(
            f"/api/v1/orders/{order_id}/",
            {"order_number": "ORD-TODAY2-RENAMED"},
            format="json",
        )
        after = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/"
        ).data["orders_completed_today"]
        assert after == before

    def test_targets_report_respects_limit(self, admin_user, cutting_user, operator_user):
        make_legacy_target(cutting_user, admin_user)
        make_legacy_target(
            operator_user, admin_user, department=Department.OPERATOR
        )
        resp = auth_client(admin_user).get("/api/v1/reports/targets/?limit=1")
        assert resp.status_code == 200
        assert len(resp.data) == 1

    def test_employees_report_respects_limit(self, admin_user, cutting_user, operator_user):
        resp = auth_client(admin_user).get("/api/v1/reports/employees/?limit=1")
        assert resp.status_code == 200
        assert len(resp.data) == 1
