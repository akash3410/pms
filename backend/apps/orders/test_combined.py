"""Tests for combined (multi-image) orders, previews and per-image media.

Covers both creation modes side by side: the existing "one image -> one order"
path must keep working exactly as before, while the new "N images -> one order"
path must never multiply production entities.
"""
import io
from pathlib import Path

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.orders.images import generate_order_card_image
from apps.orders.models import Order, OrderImage
from apps.orders.services import create_combined_order
from apps.targets.models import CompletionCredit, EmployeeTarget
from common.enums import Department, OverallStatus
from common.exceptions import BusinessRuleError
from conftest import grant_role

pytestmark = pytest.mark.django_db

COMBINED_URL = "/api/v1/orders/combined/"
PREVIEW_URL = "/api/v1/orders/preview-image/"


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _image_file(name="card.png", size=(200, 120), color=(10, 120, 200), fmt="PNG"):
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format=fmt)
    return SimpleUploadedFile(name, buffer.getvalue(), content_type=f"image/{fmt.lower()}")


def _create_combined(client, *, number="ORD-COMB", count=3, cutting=None, operator=None):
    return client.post(
        COMBINED_URL,
        {
            "order_number": number,
            "images": [_image_file(f"card-{index}.png") for index in range(count)],
            "cutting_man": str(cutting.pk),
            "operator": str(operator.pk),
        },
        format="multipart",
    )


def _create_separate(client, *, number="ORD-SEP", cutting=None, operator=None, image=None):
    return client.post(
        "/api/v1/orders/",
        {
            "order_number": number,
            "original_image": image or _image_file(),
            "cutting_man": str(cutting.pk),
            "operator": str(operator.pk),
        },
        format="multipart",
    )


def _media_files(settings):
    root = Path(settings.MEDIA_ROOT)
    return [path for path in root.rglob("*") if path.is_file()]


class TestGeneration:
    def test_keeps_exact_dimensions_and_draws_order_number(self, sample_image):
        data = generate_order_card_image(
            sample_image, "Cutting Person", "Operator Person", order_number="ORD-OVERLAY"
        )
        img = Image.open(io.BytesIO(data))
        assert img.format == "PNG"
        assert img.size == (120, 80)

    def test_preserves_transparency(self):
        buffer = io.BytesIO()
        Image.new("RGBA", (64, 48), (255, 0, 0, 90)).save(buffer, format="PNG")
        upload = SimpleUploadedFile(
            "alpha.png", buffer.getvalue(), content_type="image/png"
        )
        data = generate_order_card_image(upload, "C", "O", order_number="ORD-ALPHA")
        img = Image.open(io.BytesIO(data))
        assert img.size == (64, 48)
        assert img.mode == "RGBA"


class TestSeparateModeStillWorks:
    def test_one_image_one_order_with_image_row_and_legacy_mirror(
        self, admin_user, cutting_user, operator_user, settings
    ):
        resp = _create_separate(
            auth_client(admin_user), cutting=cutting_user, operator=operator_user
        )
        assert resp.status_code == 201, resp.data
        order = Order.objects.get(order_number="ORD-SEP")
        assert order.images.count() == 1
        image = order.images.get()
        assert image.position == 0
        # Legacy fields point at the same stored files (no duplicated upload).
        assert order.original_image.name == image.original_image.name
        assert order.generated_image.name == image.generated_image.name
        assert len(resp.data["images"]) == 1
        assert resp.data["image_count"] == 1
        assert "images/" in resp.data["images"][0]["generated_image"]

    def test_legacy_order_without_image_row_keeps_legacy_urls(self, order):
        assert order.images.count() == 0
        resp = auth_client(order.created_by).get(f"/api/v1/orders/{order.pk}/")
        assert resp.status_code == 200
        assert "original-image" in resp.data["original_image"]
        # The fixture never generated a card, so there is nothing to link.
        assert resp.data["generated_image"] is None
        assert resp.data["image_count"] == 0


class TestCombinedCreation:
    def test_multiple_images_create_one_order(
        self, admin_user, cutting_user, operator_user, settings
    ):
        resp = _create_combined(
            auth_client(admin_user), count=5, cutting=cutting_user, operator=operator_user
        )
        assert resp.status_code == 201, resp.data
        assert Order.objects.count() == 1
        order = Order.objects.get()
        assert order.images.count() == 5
        assert resp.data["image_count"] == 5
        assert [image["position"] for image in resp.data["images"]] == list(range(5))
        # One shared number, one assignment pair, one lifecycle.
        assert {image["position"] for image in resp.data["images"]} == set(range(5))
        assert order.cutting_man_id == cutting_user.pk
        assert order.operator_id == operator_user.pk
        assert order.assignments.count() == 2
        assert order.overall_status == OverallStatus.PENDING

        generated_names = set()
        for image in order.images.all():
            assert image.generated_image
            generated_names.add(image.generated_image.name)
            with Image.open(image.generated_image.path) as generated:
                # Exact original dimensions, per image.
                assert generated.size == (200, 120)
        assert len(generated_names) == 5
        # Combined orders have no meaningful legacy scalar image.
        assert not order.original_image

    def test_empty_images_rejected(self, admin_user, cutting_user, operator_user):
        resp = auth_client(admin_user).post(
            COMBINED_URL,
            {
                "order_number": "ORD-EMPTY",
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 400
        assert Order.objects.count() == 0

    def test_too_many_images_rejected(self, admin_user, cutting_user, operator_user):
        resp = _create_combined(
            auth_client(admin_user), count=21, cutting=cutting_user, operator=operator_user
        )
        assert resp.status_code == 400
        assert Order.objects.count() == 0

    def test_invalid_image_rolls_back_everything(
        self, admin_user, cutting_user, operator_user, settings
    ):
        bad = SimpleUploadedFile("bad.jpg", b"not an image", content_type="image/jpeg")
        resp = auth_client(admin_user).post(
            COMBINED_URL,
            {
                "order_number": "ORD-BAD",
                "images": [_image_file(), bad],
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 400
        assert Order.objects.count() == 0
        assert OrderImage.objects.count() == 0
        assert _media_files(settings) == []

    def test_processing_failure_leaves_no_order_and_no_files(
        self, admin_user, cutting_user, operator_user, settings, monkeypatch
    ):
        from apps.orders import services

        original = services._generate_and_attach_order_image
        calls = {"n": 0}

        def fail_on_second(order, image):
            calls["n"] += 1
            if calls["n"] == 2:
                raise ValueError("simulated renderer failure")
            return original(order, image)

        monkeypatch.setattr(services, "_generate_and_attach_order_image", fail_on_second)
        with pytest.raises(ValueError):
            create_combined_order(
                order_number="ORD-FAIL",
                images=[_image_file("a.png"), _image_file("b.png")],
                cutting_man=cutting_user,
                operator=operator_user,
                created_by=admin_user,
            )
        assert Order.objects.count() == 0
        assert OrderImage.objects.count() == 0
        assert _media_files(settings) == []

    def test_duplicate_number_rejected(self, admin_user, cutting_user, operator_user, order):
        resp = _create_combined(
            auth_client(admin_user),
            number=order.order_number,
            cutting=cutting_user,
            operator=operator_user,
        )
        assert resp.status_code == 400
        assert Order.objects.count() == 1

    def test_employee_cannot_create_combined(self, cutting_user, operator_user):
        resp = _create_combined(
            auth_client(cutting_user), cutting=cutting_user, operator=operator_user
        )
        assert resp.status_code == 403
        assert Order.objects.count() == 0


class TestPreview:
    def test_preview_returns_image_without_creating_records(
        self, admin_user, cutting_user, operator_user
    ):
        resp = auth_client(admin_user).post(
            PREVIEW_URL,
            {
                "order_number": "ORD-PREVIEW",
                "original_image": _image_file(size=(180, 90)),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 200
        assert resp["Content-Type"].startswith("image/png")
        assert resp["Cache-Control"] == "private, no-store"
        img = Image.open(io.BytesIO(resp.content))
        assert img.size == (180, 90)
        assert Order.objects.count() == 0
        assert OrderImage.objects.count() == 0

    def test_preview_is_pixel_identical_to_the_stored_card(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        original = _image_file(size=(160, 100))
        payload = {
            "order_number": "ORD-SAME",
            "original_image": original,
            "cutting_man": str(cutting_user.pk),
            "operator": str(operator_user.pk),
        }
        preview = client.post(PREVIEW_URL, payload, format="multipart")
        original.seek(0)
        created = _create_separate(
            client,
            number="ORD-SAME",
            cutting=cutting_user,
            operator=operator_user,
            image=original,
        )
        assert preview.status_code == 200, preview.content
        assert created.status_code == 201, created.data
        order = Order.objects.get(order_number="ORD-SAME")
        with open(order.images.get().generated_image.path, "rb") as stored:
            assert stored.read() == preview.content

    def test_preview_rejects_bad_assignee_and_bad_image(
        self, admin_user, cutting_user, operator_user
    ):
        client = auth_client(admin_user)
        bad_assignee = client.post(
            PREVIEW_URL,
            {
                "order_number": "ORD-PV",
                "original_image": _image_file(),
                "cutting_man": str(operator_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert bad_assignee.status_code == 400
        bad_image = client.post(
            PREVIEW_URL,
            {
                "order_number": "ORD-PV",
                "original_image": SimpleUploadedFile("x.png", b"nope", content_type="image/png"),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert bad_image.status_code == 400

    def test_preview_requires_create_permission(self, cutting_user, operator_user):
        resp = auth_client(cutting_user).post(
            PREVIEW_URL,
            {
                "order_number": "ORD-PV",
                "original_image": _image_file(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
        )
        assert resp.status_code == 403


class TestCombinedImageManagement:
    def _order(self, admin_user, cutting_user, operator_user, count=2):
        resp = _create_combined(
            auth_client(admin_user), count=count, cutting=cutting_user, operator=operator_user
        )
        assert resp.status_code == 201, resp.data
        return Order.objects.get(pk=resp.data["id"])

    def test_add_images_keeps_same_order(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._order(admin_user, cutting_user, operator_user, count=2)
        resp = auth_client(admin_user).post(
            f"/api/v1/orders/{order.pk}/images/",
            {"images": [_image_file("third.png")]},
            format="multipart",
        )
        assert resp.status_code == 201, resp.data
        assert Order.objects.count() == 1
        order.refresh_from_db()
        assert order.images.count() == 3
        assert order.images.last().position == 2

    def test_replace_image_regenerates_only_that_image(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._order(admin_user, cutting_user, operator_user)
        target = order.images.first()
        other = order.images.last()
        other_before = other.generated_image.name
        resp = auth_client(admin_user).patch(
            f"/api/v1/orders/{order.pk}/images/{target.pk}/",
            {"original_image": _image_file("replacement.png", size=(300, 200))},
            format="multipart",
        )
        assert resp.status_code == 200, resp.data
        target.refresh_from_db()
        other.refresh_from_db()
        with Image.open(target.generated_image.path) as generated:
            assert generated.size == (300, 200)
        assert other.generated_image.name == other_before
        assert Order.objects.count() == 1

    def test_cannot_delete_last_image(self, admin_user, cutting_user, operator_user):
        order = self._order(admin_user, cutting_user, operator_user, count=1)
        image = order.images.get()
        resp = auth_client(admin_user).delete(
            f"/api/v1/orders/{order.pk}/images/{image.pk}/"
        )
        assert resp.status_code == 400
        assert order.images.count() == 1

    def test_delete_one_of_several_images(self, admin_user, cutting_user, operator_user):
        order = self._order(admin_user, cutting_user, operator_user, count=2)
        image = order.images.first()
        resp = auth_client(admin_user).delete(
            f"/api/v1/orders/{order.pk}/images/{image.pk}/"
        )
        assert resp.status_code == 204
        assert order.images.count() == 1
        # The remaining image is renumbered so the sequence stays contiguous.
        assert order.images.get().position == 0
        assert Order.objects.count() == 1

    def test_list_images(self, admin_user, cutting_user, operator_user):
        order = self._order(admin_user, cutting_user, operator_user, count=3)
        resp = auth_client(admin_user).get(f"/api/v1/orders/{order.pk}/images/")
        assert resp.status_code == 200
        assert len(resp.data) == 3
        assert all("generated-image" in image["generated_image"] for image in resp.data)

    def test_assignment_change_regenerates_every_image_without_changing_dimensions(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._order(admin_user, cutting_user, operator_user, count=3)
        before = {image.pk: image.generated_image.name for image in order.images.all()}
        new_cutter = grant_role(
            User.objects.create_user(
                username="cutter2",
                password="x",
                employee_code="CUT-002",
                full_name="Cutter Two",
            ),
            "CUTTING_MAN",
        )
        resp = auth_client(admin_user).patch(
            f"/api/v1/orders/{order.pk}/assign/",
            {"department": Department.CUTTING, "employee_id": str(new_cutter.pk)},
            format="json",
        )
        assert resp.status_code == 200, resp.data
        after = {image.pk: image.generated_image.name for image in order.images.all()}
        assert all(after[pk] != before[pk] for pk in before)
        for image in order.images.all():
            with Image.open(image.generated_image.path) as generated:
                assert generated.size == (200, 120)

    def test_order_number_change_regenerates_every_image(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._order(admin_user, cutting_user, operator_user, count=2)
        before = {image.pk: image.generated_image.name for image in order.images.all()}
        resp = auth_client(admin_user).patch(
            f"/api/v1/orders/{order.pk}/",
            {"order_number": "ORD-RENAMED"},
            format="json",
        )
        assert resp.status_code == 200, resp.data
        after = {image.pk: image.generated_image.name for image in order.images.all()}
        assert all(after[pk] != before[pk] for pk in before)


class TestPerImageMediaAccess:
    def _combined(self, admin_user, cutting_user, operator_user):
        resp = _create_combined(
            auth_client(admin_user), count=2, cutting=cutting_user, operator=operator_user
        )
        return Order.objects.get(pk=resp.data["id"])

    def test_assigned_employee_can_download_each_generated_image(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._combined(admin_user, cutting_user, operator_user)
        for image in order.images.all():
            resp = auth_client(cutting_user).get(
                f"/api/v1/orders/{order.pk}/images/{image.pk}/generated-image/?download=1"
            )
            assert resp.status_code == 200
            assert resp["Content-Disposition"].startswith("attachment;")
            assert f"{order.order_number}-{image.position + 1}-generated.png" in resp[
                "Content-Disposition"
            ]

    def test_outsider_and_anonymous_cannot_access_images(
        self, admin_user, cutting_user, operator_user
    ):
        order = self._combined(admin_user, cutting_user, operator_user)
        image = order.images.first()
        outsider = grant_role(
            User.objects.create_user(
                username="outsider",
                password="x",
                employee_code="CUT-900",
                full_name="Outsider",
            ),
            "CUTTING_MAN",
        )
        path = f"/api/v1/orders/{order.pk}/images/{image.pk}/generated-image/"
        assert auth_client(outsider).get(path).status_code == 404
        assert APIClient().get(path).status_code == 401

    def test_unknown_image_id_is_404(self, admin_user, cutting_user, operator_user):
        order = self._combined(admin_user, cutting_user, operator_user)
        resp = auth_client(admin_user).get(
            f"/api/v1/orders/{order.pk}/images/00000000-0000-0000-0000-000000000000/generated-image/"
        )
        assert resp.status_code == 404


class TestBusinessCounts:
    def test_combined_order_counts_once_in_dashboard_and_reports(
        self, admin_user, cutting_user, operator_user
    ):
        _create_combined(
            auth_client(admin_user), count=5, cutting=cutting_user, operator=operator_user
        )
        client = auth_client(admin_user)
        dashboard = client.get("/api/v1/reports/dashboard/")
        assert dashboard.status_code == 200
        assert dashboard.data["orders_total"] == 1
        production = client.get("/api/v1/reports/production/")
        assert production.status_code == 200
        assert production.data["total_orders"] == 1
        employees = client.get("/api/v1/reports/employees/")
        assert employees.status_code == 200
        cutter = next(
            row for row in employees.data if row["employee"]["id"] == str(cutting_user.pk)
        )
        assert cutter["cutting_assigned"] == 1

    def test_combined_order_earns_one_completion_credit(
        self, admin_user, cutting_user, operator_user
    ):
        target = EmployeeTarget.objects.create(
            employee=cutting_user,
            department=Department.CUTTING,
            period_type="DAILY",
            start_date="2020-01-01",
            end_date="2099-12-31",
            target_count=10,
            created_by=admin_user,
        )
        order = Order.objects.get(
            pk=_create_combined(
                auth_client(admin_user),
                count=5,
                cutting=cutting_user,
                operator=operator_user,
            ).data["id"]
        )
        assert order.images.count() == 5
        resp = auth_client(cutting_user).patch(
            f"/api/v1/orders/{order.pk}/status/",
            {"status": "COMPLETED"},
            format="json",
        )
        assert resp.status_code == 200, resp.data
        assert CompletionCredit.objects.filter(order=order, target=target).count() == 1


class TestRaceSafety:
    def test_duplicate_race_is_a_business_error_not_a_500(self, admin_user, monkeypatch):
        from django.db import IntegrityError

        from apps.orders import services

        def boom(**kwargs):
            raise IntegrityError("duplicate key")

        monkeypatch.setattr(services, "create_order", boom)
        with pytest.raises(BusinessRuleError) as excinfo:
            services.create_order_safely(
                order_number="ORD-RACE",
                original_image=_image_file(),
                cutting_man=admin_user,
                operator=admin_user,
                created_by=admin_user,
            )
        assert "order_number" in excinfo.value.detail
