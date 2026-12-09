"""ViewSets for orders and assignments."""
import mimetypes
import os
import uuid
from datetime import date

from django.db.models import Q
from django.http import FileResponse, Http404, HttpResponse
from django.utils.text import get_valid_filename
from drf_spectacular.utils import OpenApiParameter, OpenApiTypes, extend_schema
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response

from apps.accounts.permissions import IsActiveUser
from apps.production.selectors import order_notes, order_status_history
from apps.production.serializers import (
    OrderNoteCreateSerializer,
    OrderNoteSerializer,
    ProductionStatusHistorySerializer,
    StatusUpdateSerializer,
)
from apps.production.services import (
    add_order_note,
    departments_for_user_on_order,
    update_department_status,
)
from apps.rbac.access import get_access
from apps.rbac.permissions import RBACPermission
from common.enums import Department, OverallStatus
from common.exceptions import BusinessRuleError

from .models import Order, OrderImage, Task
from .selectors import order_assignments, orders_for_user, resolve_selection
from .serializers import (
    MAX_BULK_ASSIGN_ORDERS,
    MAX_BULK_STATUS_ORDERS,
    AssignmentHistorySerializer,
    AssignmentSerializer,
    BatchOrderCreateSerializer,
    CombinedOrderCreateSerializer,
    OrderBulkAssignResultSerializer,
    OrderBulkAssignSerializer,
    OrderBulkStatusResultSerializer,
    OrderBulkStatusSerializer,
    OrderCreateSerializer,
    OrderImagesAddSerializer,
    OrderImageSerializer,
    OrderImageUpdateSerializer,
    OrderPreviewSerializer,
    OrderSelectionRequestSerializer,
    OrderSelectionSerializer,
    OrderSerializer,
    OrderUpdateSerializer,
    TaskSerializer,
)
from .services import (
    _generate_and_attach_image,
    add_order_images,
    assign_employee,
    create_batch_orders_safely,
    create_combined_order_safely,
    create_order_safely,
    delete_order_image,
    regenerate_order_images,
    render_order_card,
    replace_order_image,
)

#: Largest id list returned by the selection resolver. Counts are never truncated.
SELECTION_PREVIEW_LIMIT = 200

#: Most failures echoed back by a bulk action. The counts are never truncated.
BULK_FAILURES_PREVIEW_LIMIT = 25

#: Buckets the employee drill-down may request on the orders list. ``assigned``
#: is every order currently assigned to the employee; ``pending`` is assigned but
#: not yet overall-completed, matching the employee card's pending figure.
STATUS_BUCKETS = frozenset({"assigned", "completed", "pending"})


def _parse_iso_date(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _apply_drilldown_filters(queryset, request):
    """Optional employee, creation-window and bucket filters on the list.

    The dashboard's employee card opens this list with ``employee_id`` and the
    active date window, then lets the caller switch between the three buckets the
    card shows. The filters narrow the already access-scoped queryset, so they
    can never reveal an order the caller is not allowed to see. A malformed
    value is a client error rather than being silently ignored.
    """
    raw_employee = request.query_params.get("employee_id")
    if raw_employee:
        try:
            employee_id = uuid.UUID(raw_employee)
        except (AttributeError, TypeError, ValueError):
            raise ValidationError({"detail": "employee_id must be a UUID."})
        queryset = queryset.filter(
            Q(cutting_man_id=employee_id) | Q(operator_id=employee_id)
        )

    bucket = request.query_params.get("status_bucket")
    if bucket:
        if bucket not in STATUS_BUCKETS:
            raise ValidationError(
                {
                    "detail": "status_bucket must be one of "
                    "assigned, completed, pending."
                }
            )
        if bucket == "completed":
            queryset = queryset.filter(overall_status=OverallStatus.COMPLETED)
        elif bucket == "pending":
            queryset = queryset.exclude(overall_status=OverallStatus.COMPLETED)

    raw_start = request.query_params.get("start_date")
    raw_end = request.query_params.get("end_date")
    if not raw_start and not raw_end:
        return queryset
    start = _parse_iso_date(raw_start) if raw_start else None
    end = _parse_iso_date(raw_end) if raw_end else None
    if (raw_start and start is None) or (raw_end and end is None):
        raise ValidationError(
            {"detail": "start_date and end_date must be ISO dates (YYYY-MM-DD)."}
        )
    if start and end and end < start:
        raise ValidationError(
            {"detail": "end_date must be on or after start_date."}
        )
    if start:
        queryset = queryset.filter(created_at__date__gte=start)
    if end:
        queryset = queryset.filter(created_at__date__lte=end)
    return queryset


#: Actions whose body is produced by Django (``FileResponse`` / ``HttpResponse``)
#: rather than by a DRF renderer. The request ``Accept`` header does not describe
#: these bodies, so content negotiation is bypassed for them; JSON stays the
#: accepted renderer so 401/403/404 responses are still JSON. Keep this in sync
#: when a new binary image action is added (covered by
#: ``test_media_negotiation.py``).
BINARY_IMAGE_ACTIONS = frozenset(
    {
        "preview_image",
        "original_image",
        "generated_image",
        "image_original",
        "image_generated",
    }
)


class OrderViewSet(viewsets.ModelViewSet):
    """Order management.

    - List/retrieve: scoped by ``orders_for_user`` (admins: all; employees:
      currently assigned only).
    - Create/update/assign: admin only.
    """

    serializer_class = OrderSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    # NOTE on media authorization scope (audit RC-4, unchanged by design):
    # image actions require ``orders.view_media`` while visibility uses
    # ``orders.view_order``. Both default to ASSIGNED for production roles, so
    # they agree today. A custom role that widens ``orders.view_order`` to
    # DEPARTMENT without widening ``orders.view_media`` sees an order but gets
    # 404 for its images — an out-of-scope object is answered as 404, never 403,
    # so its existence is not leaked. Changing that scope is a business-policy
    # decision; it is deliberately not widened here.
    permission_map = {
        "list": "orders.view_order",
        "retrieve": "orders.view_order",
        "create": "orders.create_order",
        "create_batch": "orders.create_order",
        "create_combined": "orders.create_order",
        "preview_image": "orders.create_order",
        "update": "orders.edit_order",
        "partial_update": "orders.edit_order",
        "assign": "orders.assign_order",
        "assignments": "orders.view_assignments",
        "images": {"GET": "orders.view_media", "POST": "orders.edit_order"},
        "image_detail": "orders.edit_order",
        "image_original": "orders.view_media",
        "image_generated": "orders.view_media",
        "selection": "orders.view_order",
        "bulk_status": "production.update_status",
        "bulk_assign": "orders.assign_order",
        "original_image": "orders.view_media",
        "generated_image": "orders.view_media",
        "order_status": "production.update_status",
        "history": "production.view_status_history",
        "notes": {"GET": "orders.view_notes", "POST": "orders.create_note"},
    }
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]
    filterset_fields = ["overall_status", "cutting_status", "operator_status"]
    search_fields = [
        "order_number",
        "cutting_man__full_name",
        "cutting_man__employee_code",
        "operator__full_name",
        "operator__employee_code",
    ]
    ordering_fields = ["created_at", "order_number", "overall_status"]
    ordering = ["-created_at"]

    def perform_content_negotiation(self, request, force=False):
        """Skip ``Accept`` negotiation for endpoints that stream raw image bytes.

        ``image_original`` / ``image_generated`` / ``original_image`` /
        ``generated_image`` answer with a Django ``FileResponse`` and
        ``preview_image`` with an ``HttpResponse``, so no DRF renderer ever
        touches their body. Negotiating anyway made DRF reject
        ``Accept: image/*`` with 406 *before* authentication ran. JSON is
        returned as the accepted renderer so error responses (401/403/404)
        still render as JSON, and every non-image action keeps the global
        renderer behaviour untouched.
        """
        if self.action in BINARY_IMAGE_ACTIONS:
            return JSONRenderer(), "application/json"
        return super().perform_content_negotiation(request, force)

    def get_queryset(self):
        # During OpenAPI schema generation there is no real user.
        if getattr(self, "swagger_fake_view", False):
            return Order.objects.none()
        queryset = orders_for_user(self.request.user)
        if self.action == "list":
            queryset = _apply_drilldown_filters(queryset, self.request)
        return queryset

    def destroy(self, request, *args, **kwargs):
        """Orders are never deleted; only individual images can be removed.

        ``delete`` is enabled for the nested image route, so this explicit guard
        keeps the long-standing ``405`` on the order detail itself.
        """
        from rest_framework.exceptions import MethodNotAllowed

        raise MethodNotAllowed("DELETE")

    def get_serializer_class(self):
        if self.action == "create":
            return OrderCreateSerializer
        if self.action == "create_batch":
            return BatchOrderCreateSerializer
        if self.action == "create_combined":
            return CombinedOrderCreateSerializer
        if self.action in {"update", "partial_update"}:
            return OrderUpdateSerializer
        return OrderSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            order = create_order_safely(
                order_number=data["order_number"],
                original_image=data["original_image"],
                cutting_man=data["cutting_man"],
                operator=data["operator"],
                created_by=request.user,
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            OrderSerializer(order, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(request=BatchOrderCreateSerializer, responses={201: OpenApiTypes.OBJECT})
    @action(detail=False, methods=["post"], url_path="batch")
    def create_batch(self, request):
        """Create several independent Orders under exactly ONE Task.

        One form submission is one Task, regardless of how many Separate Orders
        it produces. Each item is attempted independently: duplicates and other
        per-item errors are reported in ``failures`` while still returning the
        orders that succeeded under the shared Task. When nothing succeeds no
        Task is created (``task`` is ``null``).
        """
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            task, orders, failures = create_batch_orders_safely(
                order_numbers=data["order_numbers"],
                images=data["images"],
                cutting_man=data["cutting_man"],
                operator=data["operator"],
                created_by=request.user,
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {
                "task": TaskSerializer(task, context={"request": request}).data
                if task is not None
                else None,
                "orders": OrderSerializer(
                    orders, many=True, context={"request": request}
                ).data,
                "failures": failures,
            },
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(
        request=CombinedOrderCreateSerializer, responses={201: OrderSerializer}
    )
    @action(detail=False, methods=["post"], url_path="combined")
    def create_combined(self, request):
        """Create ONE order that owns every uploaded image.

        Unlike the plain create endpoint (one image -> one order), all images
        here share one order number, one Cutting Man, one Operator and one
        order-level production lifecycle. Production, targets and reports count
        the resulting row once.
        """
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            order = create_combined_order_safely(
                order_number=data["order_number"],
                images=data["images"],
                cutting_man=data["cutting_man"],
                operator=data["operator"],
                created_by=request.user,
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        except ValueError as exc:
            return Response(
                {"detail": {"images": str(exc)}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(
            OrderSerializer(order, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(
        request=OrderPreviewSerializer, responses={(200, "image/png"): OpenApiTypes.BINARY}
    )
    @action(detail=False, methods=["post"], url_path="preview-image")
    def preview_image(self, request):
        """Render a generated card without creating anything.

        Reuses the exact renderer used for persistence, so the preview matches
        the stored card. No Order, OrderImage, assignment or status row is
        written, and the result is kept in memory (no media file).
        """
        serializer = OrderPreviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        # Unsaved instance: only used to read the number and assignee names.
        draft = Order(
            order_number=data["order_number"],
            cutting_man=data["cutting_man"],
            operator=data["operator"],
        )
        upload = data["original_image"]
        try:
            upload.seek(0)
            content = render_order_card(draft, upload)
        except ValueError as exc:
            return Response(
                {"detail": {"original_image": str(exc)}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        response = HttpResponse(content, content_type="image/png")
        response["Cache-Control"] = "private, no-store"
        response["Content-Disposition"] = 'inline; filename="order-card-preview.png"'
        return response

    def partial_update(self, request, *args, **kwargs):
        order = self.get_object()
        serializer = self.get_serializer(order, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        # Pull the upload out before saving: for image-backed orders the new
        # original belongs to the first OrderImage, not the legacy scalar field.
        original_upload = serializer.validated_data.pop("original_image", None)
        number_changed = "order_number" in serializer.validated_data
        order = serializer.save()

        try:
            if original_upload is not None:
                primary = order.images.first()
                if primary is not None:
                    replace_order_image(order, primary, original_upload)
                else:
                    # Legacy row without an image table entry: keep old behaviour.
                    order.original_image = original_upload
                    order.save(update_fields=["original_image", "updated_at"])
                    _generate_and_attach_image(order)
            elif number_changed:
                # Every generated card embeds the order number.
                regenerate_order_images(order)
        except ValueError as exc:
            return Response(
                {"detail": {"original_image": str(exc)}},
                status=status.HTTP_400_BAD_REQUEST,
            )

        order.refresh_from_db()
        return Response(OrderSerializer(order, context={"request": request}).data)

    @extend_schema(request=AssignmentSerializer, responses={200: OrderSerializer})
    @action(
        detail=True,
        methods=["patch"],
        url_path="assign",
    )
    def assign(self, request, pk=None):
        order = self.get_object()
        serializer = AssignmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            order = assign_employee(
                order=order,
                department=data["department"],
                new_employee=data["employee_id"],
                assigned_by=request.user,
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        order.refresh_from_db()
        return Response(OrderSerializer(order, context={"request": request}).data)

    @extend_schema(
        request=OrderBulkAssignSerializer,
        responses={200: OrderBulkAssignResultSerializer},
    )
    @action(detail=False, methods=["post"], url_path="bulk-assign")
    def bulk_assign(self, request):
        """Assign one employee to a department across a resolved selection.

        The selection is resolved against ``get_queryset()`` (``orders.view_order``
        scoping) exactly like ``selection`` / ``bulk_status``, so the set acted on
        can never include an order the caller cannot see. The employee is
        validated once by the serializer; each order is then reassigned through
        ``assign_employee``, which appends immutable history and keeps the
        department's current status (completion credit never moves).

        Orders already assigned to the requested employee are accepted no-ops and
        reported as ``unchanged``; orders that cannot be changed are ``skipped``
        with their reason rather than silently dropped. Each order commits in its
        own transaction.
        """
        serializer = OrderBulkAssignSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        selection = data["selection"]
        mode = selection["mode"]
        department = data["department"]
        employee = data["employee_id"]

        scoped = self.get_queryset()
        source = scoped if mode == "ids" else self.filter_queryset(scoped)
        resolved, _, _ = resolve_selection(
            source,
            mode=mode,
            ids=selection.get("ids"),
            excluded_ids=selection.get("excluded_ids"),
        )

        total = resolved.count()
        if total > MAX_BULK_ASSIGN_ORDERS:
            return Response(
                {
                    "detail": {
                        "selection": (
                            f"This selection covers {total} orders; a bulk "
                            f"assignment is limited to {MAX_BULK_ASSIGN_ORDERS}. "
                            "Narrow the selection and try again."
                        )
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        assignee_field = (
            "cutting_man_id" if department == Department.CUTTING else "operator_id"
        )
        updated = unchanged = 0
        failures: list[dict[str, str]] = []

        for order in resolved.order_by("pk").iterator(chunk_size=200):
            if getattr(order, assignee_field) == employee.pk:
                # Accepted no-op: no history row, no image regeneration.
                unchanged += 1
                continue
            try:
                assign_employee(
                    order=order,
                    department=department,
                    new_employee=employee,
                    assigned_by=request.user,
                )
            except BusinessRuleError as exc:
                detail = exc.detail
                message = (
                    detail
                    if isinstance(detail, str)
                    else "; ".join(f"{key}: {value}" for key, value in detail.items())
                )
                failures.append({"order_id": str(order.pk), "detail": message})
                continue
            updated += 1

        return Response(
            {
                "total": total,
                "updated": updated,
                "unchanged": unchanged,
                "skipped": len(failures),
                "failures": failures[:BULK_FAILURES_PREVIEW_LIMIT],
            }
        )

    @extend_schema(responses={200: AssignmentHistorySerializer(many=True)})
    @action(detail=True, methods=["get"], url_path="assignments")
    def assignments(self, request, pk=None):
        order = self.get_object()
        queryset = order_assignments(order)
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = AssignmentHistorySerializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = AssignmentHistorySerializer(queryset, many=True)
        return Response(serializer.data)

    # ------------------------------------------------------------------ #
    # Multi-order selection resolution
    # ------------------------------------------------------------------ #
    @extend_schema(
        request=OrderSelectionRequestSerializer,
        responses={200: OrderSelectionSerializer},
    )
    @action(detail=False, methods=["post"], url_path="selection")
    def selection(self, request):
        """Resolve a selection into an authoritative, access-scoped set.

        The client never decides how many orders a selection covers. Both modes
        start from ``get_queryset()`` (``orders.view_order`` scoped: role scopes
        and user-level restrictions in SQL) so an inaccessible order can never
        be selected, counted, or later acted on.

        - ``mode="ids"``: explicit ids. Ids outside the caller's scope (or
          nonexistent ones) are echoed in ``rejected_ids`` — no information about
          them is disclosed beyond what the client already sent. Duplicates are
          counted once.
        - ``mode="matching"``: every order matching the request's filters,
          search and ordering, minus ``excluded_ids``. The frontend stores only
          the exclusions, so "select all" over thousands of orders stays small.
        """
        serializer = OrderSelectionRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = serializer.validated_data
        mode = payload["mode"]
        include_ids = payload.get("include_ids", False)

        scoped = self.get_queryset()
        source = scoped if mode == "ids" else self.filter_queryset(scoped)
        resolved, selected, rejected_ids = resolve_selection(
            source,
            mode=mode,
            ids=payload.get("ids"),
            excluded_ids=payload.get("excluded_ids"),
        )

        count = len(selected) if selected is not None else resolved.count()
        if not include_ids:
            ids = []
        elif selected is not None:
            # Explicit selections keep the request order.
            ids = [str(pk) for pk in selected[:SELECTION_PREVIEW_LIMIT]]
        else:
            ids = [
                str(pk)
                for pk in resolved.values_list("pk", flat=True)[
                    :SELECTION_PREVIEW_LIMIT
                ]
            ]

        return Response(
            {
                "mode": mode,
                "count": count,
                "ids": ids,
                "rejected_ids": rejected_ids,
                "truncated": include_ids and count > len(ids),
            }
        )

    @extend_schema(
        request=OrderBulkStatusSerializer,
        responses={200: OrderBulkStatusResultSerializer},
    )
    @action(detail=False, methods=["post"], url_path="bulk-status")
    def bulk_status(self, request):
        """Update one department's status across a resolved selection.

        The selection is resolved against ``get_queryset()`` (``orders.view_order``
        scoping) exactly like ``selection``, so the preview count the user saw and
        the set acted on cannot diverge. Each order is then updated by
        ``update_department_status``, which enforces ``production.update_status``
        and the per-order assignee/department rules.

        Orders the caller cannot act on are skipped and reported — never silently
        dropped. Each order commits in its own transaction, so one rejected order
        does not roll back the rest of the batch.
        """
        serializer = OrderBulkStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        selection = data["selection"]
        mode = selection["mode"]
        department = data["department"]
        new_status = data["status"]
        note = data.get("note", "")

        scoped = self.get_queryset()
        source = scoped if mode == "ids" else self.filter_queryset(scoped)
        resolved, _, _ = resolve_selection(
            source,
            mode=mode,
            ids=selection.get("ids"),
            excluded_ids=selection.get("excluded_ids"),
        )

        total = resolved.count()
        if total > MAX_BULK_STATUS_ORDERS:
            return Response(
                {
                    "detail": {
                        "selection": (
                            f"This selection covers {total} orders; a bulk update "
                            f"is limited to {MAX_BULK_STATUS_ORDERS}. Narrow the "
                            "filters and try again."
                        )
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        status_field = (
            "cutting_status" if department == Department.CUTTING else "operator_status"
        )
        updated = unchanged = 0
        failures: list[dict[str, str]] = []

        for order in resolved.order_by("pk").iterator(chunk_size=200):
            already = getattr(order, status_field) == new_status
            try:
                update_department_status(
                    order=order,
                    employee=request.user,
                    department=department,
                    new_status=new_status,
                    note=note,
                )
            except BusinessRuleError as exc:
                detail = exc.detail
                message = (
                    detail
                    if isinstance(detail, str)
                    else "; ".join(f"{key}: {value}" for key, value in detail.items())
                )
                failures.append({"order_id": str(order.pk), "detail": message})
                continue
            if already:
                unchanged += 1
            else:
                updated += 1

        return Response(
            {
                "total": total,
                "updated": updated,
                "unchanged": unchanged,
                "skipped": len(failures),
                "failures": failures[:BULK_FAILURES_PREVIEW_LIMIT],
            }
        )

    # ------------------------------------------------------------------ #
    # Per-image management (combined orders)
    # ------------------------------------------------------------------ #
    @staticmethod
    def _order_image(order: Order, image_id) -> OrderImage:
        try:
            return order.images.get(pk=image_id)
        except (OrderImage.DoesNotExist, ValueError, TypeError):
            raise Http404("Image not found.") from None

    @extend_schema(
        request=OrderImagesAddSerializer,
        responses={200: OrderImageSerializer(many=True), 201: OrderImageSerializer(many=True)},
    )
    @action(detail=True, methods=["get", "post"], url_path="images")
    def images(self, request, pk=None):
        """List, or append to, the images belonging to this order.

        Appending never creates another order: the order keeps its number, its
        assignees and its single production lifecycle.
        """
        order = self.get_object()
        if request.method == "GET":
            serializer = OrderImageSerializer(
                order.images.all(), many=True, context={"request": request}
            )
            return Response(serializer.data)

        serializer = OrderImagesAddSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            created = add_order_images(order, serializer.validated_data["images"])
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        except ValueError as exc:
            return Response(
                {"detail": {"images": str(exc)}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(
            OrderImageSerializer(created, many=True, context={"request": request}).data,
            status=status.HTTP_201_CREATED,
        )

    @extend_schema(
        request=OrderImageUpdateSerializer,
        responses={200: OrderImageSerializer},
        parameters=[OpenApiParameter("image_id", str, OpenApiParameter.PATH)],
    )
    @action(
        detail=True,
        methods=["patch", "delete"],
        url_path=r"images/(?P<image_id>[^/.]+)",
    )
    def image_detail(self, request, pk=None, image_id=None):
        """Replace one image's original (PATCH) or remove it (DELETE).

        The last remaining image cannot be removed: an order always has at least
        one image. Replacing regenerates only that image from the order's current
        number and assignees.
        """
        order = self.get_object()
        image = self._order_image(order, image_id)

        if request.method == "DELETE":
            try:
                delete_order_image(order, image)
            except BusinessRuleError as exc:
                return Response(
                    {"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST
                )
            return Response(status=status.HTTP_204_NO_CONTENT)

        serializer = OrderImageUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            image = replace_order_image(
                order, image, serializer.validated_data["original_image"]
            )
        except ValueError as exc:
            return Response(
                {"detail": {"original_image": str(exc)}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(
            OrderImageSerializer(image, context={"request": request}).data
        )

    # ------------------------------------------------------------------ #
    # Secure media delivery — authenticated + object-scoped (Batch 1)
    # ------------------------------------------------------------------ #
    @staticmethod
    def _serve_order_image(field_file, request, *, order, kind, base_name=None):
        """Stream an order image from storage to an authorized requester.

        The file is read via the configured storage backend (never by building a
        filesystem path from client input), so path traversal is impossible and
        filesystem paths are never exposed. Access is already scoped by
        ``get_object()`` (admin or currently-assigned employee only).

        Renders inline by default (the UI draws it from an object URL).
        ``?download=1`` instead answers with an attachment and a readable
        filename, because a downloaded blob carries the opaque storage name
        (``order_card_<uuid>.png``) and no context about which order it belongs
        to.
        """
        if not field_file:
            raise Http404("Image not found.")
        try:
            field_file.open("rb")
        except (FileNotFoundError, OSError):
            raise Http404("Image file is missing.") from None

        stored_name = os.path.basename(field_file.name)
        content_type = mimetypes.guess_type(stored_name)[0] or "application/octet-stream"
        as_download = request.query_params.get("download", "").lower() in {
            "1",
            "true",
            "yes",
        }

        if as_download:
            extension = mimetypes.guess_extension(content_type) or os.path.splitext(
                stored_name
            )[1]
            stem = get_valid_filename(base_name or f"{order.order_number}-{kind}")
            response = FileResponse(
                field_file,
                content_type=content_type,
                as_attachment=True,
                filename=f"{stem}{extension}",
            )
        else:
            response = FileResponse(field_file, content_type=content_type)
            response["Content-Disposition"] = f'inline; filename="{stored_name}"'
        # Authenticated, order-scoped resource: never cache on shared caches.
        response["Cache-Control"] = "private, no-store"
        return response

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    @action(detail=True, methods=["get"], url_path="original-image")
    def original_image(self, request, pk=None):
        """Primary image of the order (legacy-compatible endpoint)."""
        order = self.get_object()
        primary = order.images.first()
        field_file = order.original_image or (
            primary.original_image if primary is not None else None
        )
        return self._serve_order_image(
            field_file, request, order=order, kind="original"
        )

    @extend_schema(responses={(200, "image/*"): OpenApiTypes.BINARY})
    @action(detail=True, methods=["get"], url_path="generated-image")
    def generated_image(self, request, pk=None):
        """Primary generated card of the order (legacy-compatible endpoint)."""
        order = self.get_object()
        primary = order.images.first()
        field_file = order.generated_image or (
            primary.generated_image if primary is not None else None
        )
        return self._serve_order_image(
            field_file, request, order=order, kind="generated"
        )

    @extend_schema(
        responses={(200, "image/*"): OpenApiTypes.BINARY},
        parameters=[OpenApiParameter("image_id", str, OpenApiParameter.PATH)],
    )
    @action(
        detail=True,
        methods=["get"],
        url_path=r"images/(?P<image_id>[^/.]+)/original-image",
    )
    def image_original(self, request, pk=None, image_id=None):
        order = self.get_object()
        image = self._order_image(order, image_id)
        return self._serve_order_image(
            image.original_image,
            request,
            order=order,
            kind="original",
            base_name=f"{order.order_number}-{image.position + 1}-original",
        )

    @extend_schema(
        responses={(200, "image/*"): OpenApiTypes.BINARY},
        parameters=[OpenApiParameter("image_id", str, OpenApiParameter.PATH)],
    )
    @action(
        detail=True,
        methods=["get"],
        url_path=r"images/(?P<image_id>[^/.]+)/generated-image",
    )
    def image_generated(self, request, pk=None, image_id=None):
        order = self.get_object()
        image = self._order_image(order, image_id)
        return self._serve_order_image(
            image.generated_image,
            request,
            order=order,
            kind="generated",
            base_name=f"{order.order_number}-{image.position + 1}-generated",
        )

    # ------------------------------------------------------------------ #
    # Production (status / history / notes) — Phase 5
    # ------------------------------------------------------------------ #
    @extend_schema(request=StatusUpdateSerializer, responses={200: OrderSerializer})
    @action(detail=True, methods=["patch"], url_path="status")
    def order_status(self, request, pk=None):
        order = self.get_object()
        serializer = StatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        user = request.user
        access = get_access(request)
        department = data.get("department")

        if access.has_scope("production.update_status", "ALL"):
            # Administrators may act on either department but must say which.
            if not department:
                return Response(
                    {"detail": {"department": "Admin must specify a department."}},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            # Employees act only on departments they are currently assigned to.
            owned = departments_for_user_on_order(order, user)
            if not owned:
                return Response(
                    {"detail": "Your role cannot update production status."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            department = department if department in owned else owned[0]

        try:
            order = update_department_status(
                order=order,
                employee=user,
                department=department,
                new_status=data["status"],
                note=data.get("note", ""),
            )
        except BusinessRuleError as exc:
            return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
        order.refresh_from_db()
        return Response(OrderSerializer(order, context={"request": request}).data)

    @extend_schema(responses={200: ProductionStatusHistorySerializer(many=True)})
    @action(detail=True, methods=["get"], url_path="history")
    def history(self, request, pk=None):
        order = self.get_object()
        queryset = order_status_history(order)
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = ProductionStatusHistorySerializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = ProductionStatusHistorySerializer(queryset, many=True)
        return Response(serializer.data)

    @extend_schema(
        request=OrderNoteCreateSerializer,
        responses={200: OrderNoteSerializer(many=True), 201: OrderNoteSerializer},
    )
    @action(detail=True, methods=["get", "post"], url_path="notes")
    def notes(self, request, pk=None):
        order = self.get_object()
        if request.method == "POST":
            serializer = OrderNoteCreateSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            try:
                note = add_order_note(
                    order=order,
                    author=request.user,
                    department=data["department"],
                    body=data["body"],
                )
            except BusinessRuleError as exc:
                return Response({"detail": exc.detail}, status=status.HTTP_400_BAD_REQUEST)
            return Response(OrderNoteSerializer(note).data, status=status.HTTP_201_CREATED)

        queryset = order_notes(order)
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = OrderNoteSerializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = OrderNoteSerializer(queryset, many=True)
        return Response(serializer.data)

class TaskViewSet(viewsets.ReadOnlyModelViewSet):
    """Task management.

    Tasks are grouping/container entities for Orders. They do NOT own production
    assignments, production statuses, completion records, or employee targets.
    All production-related business logic remains at the Order level.
    """

    serializer_class = TaskSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RBACPermission]
    permission_map = {
        "list": "tasks.view_tasks",
        "retrieve": "tasks.view_tasks",
    }
    http_method_names = ["get", "head", "options"]
    filterset_fields = ["creation_mode"]
    search_fields = ["task_number", "orders__order_number"]
    ordering_fields = ["created_at", "task_number"]
    ordering = ["-created_at"]

    def get_queryset(self):
        # During OpenAPI schema generation there is no real user.
        if getattr(self, "swagger_fake_view", False):
            return Task.objects.none()
        return Task.objects.select_related("created_by").prefetch_related("orders__images").order_by("-created_at")
