"""Content negotiation for the binary order image endpoints.

Regression cover for the POMS Mobile HTTP 406: DRF negotiated the request
``Accept`` header *before* authentication, so ``Accept: image/*`` was rejected
even though the body is a Django ``FileResponse`` that no renderer touches.

The endpoints are expected to ignore ``Accept`` (the bytes are fixed by
storage), to keep returning JSON for permission / not-found errors, and to leave
every non-image action negotiating exactly as before. See ``MIFix.md``.
"""
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.orders.models import OrderImage
from apps.orders.views import BINARY_IMAGE_ACTIONS, OrderViewSet
from conftest import grant_role, make_image_bytes

pytestmark = pytest.mark.django_db

PREVIEW_URL = "/api/v1/orders/preview-image/"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
WILDCARD = "image/*"


def auth_client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _image_file(name="card.png"):
    buffer = io.BytesIO()
    Image.new("RGB", (120, 80), (10, 120, 200)).save(buffer, format="PNG")
    return SimpleUploadedFile(name, buffer.getvalue(), content_type="image/png")


@pytest.fixture
def image_entry(order):
    """An OrderImage with both files present, so all four media URLs resolve."""
    entry = OrderImage.objects.create(
        order=order,
        original_image=SimpleUploadedFile(
            "card.png", make_image_bytes(), content_type="image/png"
        ),
        position=0,
    )
    entry.generated_image.name = entry.original_image.name
    entry.save(update_fields=["generated_image"])
    return entry


def _image_urls(order, image):
    return {
        "original_image": f"/api/v1/orders/{order.pk}/original-image/",
        "generated_image": f"/api/v1/orders/{order.pk}/generated-image/",
        "image_original": (
            f"/api/v1/orders/{order.pk}/images/{image.pk}/original-image/"
        ),
        "image_generated": (
            f"/api/v1/orders/{order.pk}/images/{image.pk}/generated-image/"
        ),
    }


def _body(response):
    if getattr(response, "streaming", False):
        return b"".join(response.streaming_content)
    return response.content


class TestImageWildcardAccepted:
    def test_anonymous_gets_401_not_406(self, order, image_entry):
        """The reported bug: 406 used to win before authentication ran."""
        for name, url in _image_urls(order, image_entry).items():
            response = APIClient().get(url, HTTP_ACCEPT=WILDCARD)
            assert response.status_code == 401, (name, response.status_code)
            assert response["Content-Type"].startswith("application/json")
            assert response.json()["detail"]

    def test_authenticated_request_streams_the_png(self, admin_user, order, image_entry):
        client = auth_client(admin_user)
        for name, url in _image_urls(order, image_entry).items():
            response = client.get(url, HTTP_ACCEPT=WILDCARD)
            assert response.status_code == 200, (name, response.status_code)
            assert response["Content-Type"] == "image/png", name
            assert _body(response).startswith(PNG_MAGIC), name
            assert response["Cache-Control"] == "private, no-store", name

    @pytest.mark.parametrize(
        "accept",
        [
            "image/jpeg",
            "image/webp",
            "image/png",
            "application/octet-stream",
            "text/html",
            "application/xml",
            "*/*",
        ],
    )
    def test_other_accept_values_do_not_block_the_image(
        self, admin_user, order, image_entry, accept
    ):
        response = auth_client(admin_user).get(
            f"/api/v1/orders/{order.pk}/generated-image/", HTTP_ACCEPT=accept
        )
        assert response.status_code == 200
        assert response["Content-Type"] == "image/png"

    def test_head_request_is_not_rejected(self, admin_user, order, image_entry):
        response = auth_client(admin_user).head(
            f"/api/v1/orders/{order.pk}/original-image/", HTTP_ACCEPT=WILDCARD
        )
        assert response.status_code == 200


class TestErrorsStayJson:
    def test_out_of_scope_image_is_a_json_404(self, admin_user, order, image_entry):
        outsider = grant_role(
            User.objects.create_user(
                username="negotiation-outsider",
                password="x",
                employee_code="CUT-861",
                full_name="Negotiation Outsider",
            ),
            "CUTTING_MAN",
        )
        response = auth_client(outsider).get(
            f"/api/v1/orders/{order.pk}/generated-image/", HTTP_ACCEPT=WILDCARD
        )
        assert response.status_code == 404
        assert response["Content-Type"].startswith("application/json")
        assert response.json()["detail"]

    def test_missing_generated_image_is_a_json_404(self, admin_user, order):
        # The fixture order has an original but no generated card and no
        # OrderImage row, so the generated endpoint resolves to nothing.
        response = auth_client(admin_user).get(
            f"/api/v1/orders/{order.pk}/generated-image/", HTTP_ACCEPT=WILDCARD
        )
        assert response.status_code == 404
        assert response.json()["detail"]

    def test_inactive_user_is_still_rejected(self, admin_user, order, image_entry):
        inactive = grant_role(
            User.objects.create_user(
                username="negotiation-inactive",
                password="x",
                employee_code="CUT-862",
                full_name="Negotiation Inactive",
                is_active=False,
            ),
            "ADMIN",
        )
        response = auth_client(inactive).get(
            f"/api/v1/orders/{order.pk}/original-image/", HTTP_ACCEPT=WILDCARD
        )
        assert response.status_code == 403


class TestContractPreserved:
    def test_download_flag_still_attaches_a_readable_filename(
        self, admin_user, order, image_entry
    ):
        response = auth_client(admin_user).get(
            f"/api/v1/orders/{order.pk}/generated-image/?download=1",
            HTTP_ACCEPT=WILDCARD,
        )
        assert response.status_code == 200
        assert response["Content-Disposition"].startswith("attachment;")
        assert "ORD-0001-generated.png" in response["Content-Disposition"]

    def test_preview_accepts_the_wildcard(
        self, admin_user, cutting_user, operator_user
    ):
        response = auth_client(admin_user).post(
            PREVIEW_URL,
            {
                "order_number": "ORD-PREVIEW-NEG",
                "original_image": _image_file(),
                "cutting_man": str(cutting_user.pk),
                "operator": str(operator_user.pk),
            },
            format="multipart",
            HTTP_ACCEPT=WILDCARD,
        )
        assert response.status_code == 200, response.content
        assert response["Content-Type"] == "image/png"
        assert response.content.startswith(PNG_MAGIC)

    def test_json_endpoints_still_reject_unsupported_accept(self, admin_user, order):
        """The bypass must not leak into the rest of the API / global settings."""
        client = auth_client(admin_user)
        assert client.get("/api/v1/orders/", HTTP_ACCEPT="application/xml").status_code == 406
        assert client.get("/api/v1/orders/", HTTP_ACCEPT="application/json").status_code == 200


class TestActionSetCoverage:
    def test_every_binary_action_is_listed(self):
        expected = {
            "preview_image",
            "original_image",
            "generated_image",
            "image_original",
            "image_generated",
        }
        assert BINARY_IMAGE_ACTIONS == frozenset(expected)

        action_names = {action.__name__ for action in OrderViewSet.get_extra_actions()}
        assert expected <= action_names
