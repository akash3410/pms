"""Regression tests for Task grouping across one order-creation submission.

One form submission must create exactly ONE Task, no matter how many Separate
Orders it produces. These tests pin that rule, the partial-failure behaviour and
the one-Task/one-Order guarantees of Combined and Single creation.
"""
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient

from apps.orders.models import Order, OrderImage, Task

pytestmark = pytest.mark.django_db

BATCH_URL = "/api/v1/orders/batch/"
COMBINED_URL = "/api/v1/orders/combined/"
SINGLE_URL = "/api/v1/orders/"


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _image_file(name="card.png", color=(10, 120, 200)):
    buffer = io.BytesIO()
    Image.new("RGB", (120, 80), color).save(buffer, format="PNG")
    return SimpleUploadedFile(name, buffer.getvalue(), content_type="image/png")


def _batch(client, numbers, *, cutting, operator, count=None):
    count = len(numbers) if count is None else count
    return client.post(
        BATCH_URL,
        {
            "order_numbers": numbers,
            "images": [_image_file(f"card-{index}.png") for index in range(count)],
            "cutting_man": str(cutting.pk),
            "operator": str(operator.pk),
        },
        format="multipart",
    )


def _existing_order(number, cutting, operator, admin):
    return Order.objects.create(
        order_number=number,
        cutting_man=cutting,
        operator=operator,
        created_by=admin,
    )


class TestSeparateOrdersShareOneTask:
    def test_five_images_create_one_task_and_five_orders(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        numbers = [f"ORD-SEP-{index}" for index in range(5)]

        response = _batch(
            client, numbers, cutting=cutting_user, operator=operator_user
        )

        assert response.status_code == 201, response.data
        assert Task.objects.count() == 1
        task = Task.objects.get()
        assert task.creation_mode == "separate"
        assert task.task_number == "TASK-0001"

        assert Order.objects.count() == 5
        task_ids = set(Order.objects.values_list("task_id", flat=True))
        assert task_ids == {task.id}
        assert len(set(Order.objects.values_list("id", flat=True))) == 5
        assert sorted(Order.objects.values_list("order_number", flat=True)) == sorted(
            numbers
        )

        assert response.data["task"]["id"] == str(task.id)
        assert len(response.data["orders"]) == 5
        assert response.data["failures"] == []
        # Each order keeps its own image and lifecycle.
        assert OrderImage.objects.count() == 5
        assert all(
            order.images.count() == 1 and order.overall_status == "PENDING"
            for order in Order.objects.all()
        )

    def test_response_orders_all_reference_the_task(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        response = _batch(
            client,
            ["ORD-A", "ORD-B"],
            cutting=cutting_user,
            operator=operator_user,
        )

        task_id = response.data["task"]["id"]
        assert {order["task"] for order in response.data["orders"]} == {task_id}


class TestPartialFailure:
    def test_duplicate_number_fails_only_that_item(
        self, admin_user, cutting_user, operator_user
    ):
        _existing_order("ORD-DUP", cutting_user, operator_user, admin_user)
        client = auth_client(admin_user)
        numbers = ["ORD-1", "ORD-2", "ORD-DUP", "ORD-4", "ORD-5"]

        response = _batch(
            client, numbers, cutting=cutting_user, operator=operator_user
        )

        assert response.status_code == 201, response.data
        # The duplicate Task from the pre-existing order is not part of this
        # submission, so exactly one new Task is created.
        assert Task.objects.count() == 1
        task = Task.objects.get()
        created = Order.objects.exclude(order_number="ORD-DUP")
        assert created.count() == 4
        assert set(created.values_list("task_id", flat=True)) == {task.id}
        assert response.data["failures"] == [
            {
                "index": 2,
                "order_number": "ORD-DUP",
                "detail": "An order with this number already exists.",
            }
        ]
        assert len(response.data["orders"]) == 4
        assert Order.objects.get(order_number="ORD-DUP").task_id is None

    def test_fully_failed_submission_creates_no_task(
        self, admin_user, cutting_user, operator_user
    ):
        _existing_order("ORD-1", cutting_user, operator_user, admin_user)
        _existing_order("ORD-2", cutting_user, operator_user, admin_user)
        client = auth_client(admin_user)

        response = _batch(
            client,
            ["ORD-1", "ORD-2"],
            cutting=cutting_user,
            operator=operator_user,
        )

        assert response.status_code == 201, response.data
        assert response.data["task"] is None
        assert response.data["orders"] == []
        assert len(response.data["failures"]) == 2
        assert Task.objects.count() == 0
        assert Order.objects.count() == 2

    def test_mismatched_image_count_is_rejected(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)

        response = _batch(
            client,
            ["ORD-1", "ORD-2"],
            cutting=cutting_user,
            operator=operator_user,
            count=1,
        )

        assert response.status_code == 400
        assert Task.objects.count() == 0
        assert Order.objects.count() == 0


class TestOtherModesKeepOneTask:
    def test_combined_five_images_create_one_task_and_one_order(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        response = client.post(
            COMBINED_URL,
            {
                "order_number": "ORD-COMB",
                "images": [_image_file(f"comb-{index}.png") for index in range(5)],
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )

        assert response.status_code == 201, response.data
        assert Task.objects.count() == 1
        assert Order.objects.count() == 1
        order = Order.objects.get()
        assert order.task_id == Task.objects.get().id
        assert order.images.count() == 5
        assert OrderImage.objects.count() == 5

    def test_single_image_creates_one_task_and_one_order(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        response = client.post(
            SINGLE_URL,
            {
                "order_number": "ORD-SINGLE",
                "original_image": _image_file(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )

        assert response.status_code == 201, response.data
        assert Task.objects.count() == 1
        assert Order.objects.count() == 1
        assert Order.objects.get().task_id == Task.objects.get().id
        assert Task.objects.get().creation_mode == "single"


class TestTaskListPermission:
    """The Task list is gated by the dedicated ``tasks.view_tasks`` permission."""

    def _task_id(self, admin_user, cutting_user, operator_user):
        response = _batch(
            auth_client(admin_user),
            ["ORD-PERM-1"],
            cutting=cutting_user,
            operator=operator_user,
        )
        assert response.status_code == 201, response.data
        return response.data["task"]["id"]

    def test_employee_without_permission_cannot_read_tasks(
        self, admin_user, cutting_user, operator_user
    ):
        task_id = self._task_id(admin_user, cutting_user, operator_user)
        client = auth_client(cutting_user)
        assert client.get("/api/v1/tasks/").status_code == 403
        assert client.get(f"/api/v1/tasks/{task_id}/").status_code == 403

    def test_admin_can_read_tasks(self, admin_user, cutting_user, operator_user):
        task_id = self._task_id(admin_user, cutting_user, operator_user)
        client = auth_client(admin_user)
        listing = client.get("/api/v1/tasks/")
        assert listing.status_code == 200, listing.data
        assert listing.data["count"] == 1
        detail = client.get(f"/api/v1/tasks/{task_id}/")
        assert detail.status_code == 200, detail.data


class TestTaskDetailsReflectsGroupedOrders:
    def test_task_detail_lists_every_order_and_image(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        response = _batch(
            client,
            ["ORD-1", "ORD-2", "ORD-3"],
            cutting=cutting_user,
            operator=operator_user,
        )
        task_id = response.data["task"]["id"]

        detail = client.get(f"/api/v1/tasks/{task_id}/")

        assert detail.status_code == 200
        assert detail.data["order_count"] == 3
        assert detail.data["total_images"] == 3
        assert {order["order_number"] for order in detail.data["orders"]} == {
            "ORD-1",
            "ORD-2",
            "ORD-3",
        }
