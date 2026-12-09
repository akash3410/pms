"""API tests for the optional date window on the report endpoints."""
from datetime import datetime

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.orders.models import Order

pytestmark = pytest.mark.django_db


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def make_order(admin_user, cutting_user, operator_user, sample_image, *,
               number, created_at, cutting_status="PENDING"):
    order = Order.objects.create(
        order_number=number,
        original_image=sample_image,
        cutting_man=cutting_user,
        operator=operator_user,
        created_by=admin_user,
        cutting_status=cutting_status,
    )
    Order.objects.filter(pk=order.pk).update(created_at=timezone.make_aware(created_at))
    return order


@pytest.fixture
def windowed_orders(db, admin_user, cutting_user, operator_user, sample_image):
    """Two orders inside a December window and one well outside it."""
    make_order(
        admin_user, cutting_user, operator_user, sample_image,
        number="ORD-IN-1", created_at=datetime(2026, 12, 4, 9),
        cutting_status="COMPLETED",
    )
    make_order(
        admin_user, cutting_user, operator_user, sample_image,
        number="ORD-IN-2", created_at=datetime(2026, 12, 10, 9),
    )
    make_order(
        admin_user, cutting_user, operator_user, sample_image,
        number="ORD-OUT-1", created_at=datetime(2026, 1, 15, 9),
    )


class TestDashboardDateWindow:
    def test_without_a_window_every_order_is_counted(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get("/api/v1/reports/dashboard/")

        assert resp.status_code == 200, resp.data
        assert resp.data["orders_total"] == 3

    def test_window_scopes_the_order_figures(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/",
            {"start_date": "2026-12-04", "end_date": "2026-12-10"},
        )

        assert resp.status_code == 200, resp.data
        assert resp.data["orders_total"] == 2
        # One order is only cut, the other is pending in both departments.
        assert resp.data["orders_by_status"] == {"PENDING": 1, "IN_PROGRESS": 1}
        assert sorted(row["order_number"] for row in resp.data["recent_orders"]) == [
            "ORD-IN-1",
            "ORD-IN-2",
        ]

    def test_single_day_window_is_inclusive(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/",
            {"start_date": "2026-12-10", "end_date": "2026-12-10"},
        )

        assert resp.status_code == 200, resp.data
        assert resp.data["orders_total"] == 1

    def test_malformed_window_is_rejected(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/",
            {"start_date": "10-12-2026"},
        )

        assert resp.status_code == 400
        assert "start_date" in resp.data["detail"]

    def test_inverted_window_is_rejected(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/dashboard/",
            {"start_date": "2026-12-10", "end_date": "2026-12-04"},
        )

        assert resp.status_code == 400
        assert "end_date" in resp.data["detail"]


class TestProductionDateWindow:
    def test_window_scopes_breakdown_and_rate(self, admin_user, windowed_orders):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/production/",
            {"start_date": "2026-12-04", "end_date": "2026-12-10"},
        )

        assert resp.status_code == 200, resp.data
        assert resp.data["total_orders"] == 2
        assert resp.data["cutting"] == {"PENDING": 1, "COMPLETED": 1}
        assert resp.data["completion_rate_percent"] == 0.0

    def test_window_with_no_matching_orders_is_empty_not_an_error(
        self, admin_user, windowed_orders
    ):
        resp = auth_client(admin_user).get(
            "/api/v1/reports/production/",
            {"start_date": "2026-11-01", "end_date": "2026-11-02"},
        )

        assert resp.status_code == 200, resp.data
        assert resp.data["total_orders"] == 0
        assert resp.data["cutting"] == {}
        assert resp.data["completion_rate_percent"] == 0.0
