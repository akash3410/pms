"""Media URL origin resolution and nested serializer context (RC-1 / RC-6).

The mobile client rebases internal `/api` links onto its own configured origin,
and the backend can additionally be given an authoritative public origin. These
tests cover the backend half of that contract, plus the guarantee that the
authenticated, object-scoped media endpoints are unchanged.
"""
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIClient, APIRequestFactory

from apps.orders.models import OrderImage, Task
from apps.orders.serializers import OrderSerializer, TaskSerializer
from conftest import make_image_bytes

pytestmark = pytest.mark.django_db

PUBLIC = "https://poms.example.com"


def _request(host: str):
    return APIRequestFactory().get("/api/v1/orders/", HTTP_HOST=host)


def _order_data(order, host="127.0.0.1:8000"):
    return OrderSerializer(order, context={"request": _request(host)}).data


@pytest.fixture
def image_entry(order):
    """An OrderImage with both files named, so every URL field is populated."""
    entry = OrderImage.objects.create(
        order=order,
        original_image=SimpleUploadedFile(
            "card.png", make_image_bytes(), content_type="image/png"
        ),
        position=0,
    )
    # Only the URL shape matters here; the generated card normally arrives from
    # the image service, which is covered by the existing API tests.
    entry.generated_image.name = entry.original_image.name
    entry.save(update_fields=["generated_image"])
    return entry


class TestConfiguredPublicOrigin:
    def test_order_and_image_urls_use_the_public_origin(
        self, order, image_entry, settings
    ):
        settings.POMS_PUBLIC_BASE_URL = PUBLIC
        data = _order_data(order)
        assert data["original_image"].startswith(f"{PUBLIC}/api/v1/")
        assert data["generated_image"].startswith(f"{PUBLIC}/api/v1/")
        assert data["images"][0]["original_image"].startswith(f"{PUBLIC}/api/v1/")
        assert data["images"][0]["generated_image"].startswith(f"{PUBLIC}/api/v1/")

    def test_incoming_host_is_ignored(self, order, settings):
        settings.POMS_PUBLIC_BASE_URL = PUBLIC
        left = _order_data(order, host="127.0.0.1:8000")["original_image"]
        right = _order_data(order, host="10.1.2.3:8000")["original_image"]
        assert left == right
        assert "127.0.0.1" not in left
        assert "10.1.2.3" not in left

    def test_deployment_path_prefix_is_preserved(self, order, settings):
        settings.POMS_PUBLIC_BASE_URL = f"{PUBLIC}/poms"
        url = _order_data(order)["original_image"]
        assert url.startswith(f"{PUBLIC}/poms/api/v1/")
        assert "/poms/poms/" not in url

    def test_public_media_path_is_never_used(self, order, image_entry, settings):
        settings.POMS_PUBLIC_BASE_URL = PUBLIC
        data = _order_data(order)
        assert "/media/" not in data["original_image"]
        assert "/media/" not in data["images"][0]["generated_image"]


class TestRequestHostFallback:
    def test_url_uses_the_request_host(self, order, settings):
        settings.POMS_PUBLIC_BASE_URL = ""
        url = _order_data(order, host="192.168.1.50:8000")["original_image"]
        assert url.startswith("http://192.168.1.50:8000/api/v1/orders/")

    def test_different_hosts_produce_different_origins(self, order, settings):
        settings.POMS_PUBLIC_BASE_URL = ""
        first = _order_data(order, host="poms-a.example")["original_image"]
        second = _order_data(order, host="poms-b.example")["original_image"]
        assert first.startswith("http://poms-a.example/")
        assert second.startswith("http://poms-b.example/")

    def test_without_request_context_the_url_is_relative(self, order, settings):
        settings.POMS_PUBLIC_BASE_URL = ""
        data = OrderSerializer(order).data
        assert data["original_image"].startswith("/api/v1/orders/")
        assert data["original_image"].endswith("/original-image/")


class TestNestedTaskOrders:
    def _task(self, order, admin_user) -> Task:
        task = Task.objects.create(task_number="TASK-9001", created_by=admin_user)
        order.task = task
        order.save(update_fields=["task", "updated_at"])
        return task

    def test_nested_orders_share_the_top_level_url_shape(
        self, order, admin_user, settings
    ):
        settings.POMS_PUBLIC_BASE_URL = ""
        task = self._task(order, admin_user)
        request = _request("192.168.1.50:8000")
        nested = TaskSerializer(task, context={"request": request}).data["orders"][0]
        top = OrderSerializer(order, context={"request": request}).data
        assert nested["original_image"] == top["original_image"]
        assert nested["generated_image"] == top["generated_image"]

    def test_nested_orders_use_the_configured_public_origin(
        self, order, admin_user, settings
    ):
        settings.POMS_PUBLIC_BASE_URL = PUBLIC
        task = self._task(order, admin_user)
        data = TaskSerializer(
            task, context={"request": _request("10.0.0.5:8000")}
        ).data
        assert data["orders"][0]["original_image"].startswith(f"{PUBLIC}/api/v1/")


class TestMediaEndpointsRemainProtected:
    def test_anonymous_is_rejected(self, order):
        endpoint = f"/api/v1/orders/{order.pk}/original-image/"
        assert APIClient().get(endpoint).status_code == 401

    def test_media_directory_is_not_routed(self, client, order):
        assert client.get(f"/media/{order.original_image.name}").status_code == 404
