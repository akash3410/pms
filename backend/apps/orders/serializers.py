"""Serializers for orders, assignments, and assignment history."""
import re

from django.conf import settings
from rest_framework import serializers
from rest_framework.reverse import reverse

from apps.accounts.models import User
from apps.accounts.role_compat import active_role_codes, legacy_role_code
from common.enums import Department, ProductionStatus
from common.utils.file_validation import validate_image_file

from .models import AssignmentHistory, Order, OrderImage, Task
from .services import resolve_assignee

# ``order_number`` is the human-facing business identifier. The allowed format
# is intentionally strict and documented here (POMS-AUDIT-004):
#
#   * 1–64 characters, must start with an alphanumeric character;
#   * may then contain letters, digits, spaces, hyphens and underscores only;
#   * rejects path separators (``/`` ``\\``), traversal sequences (``.``),
#     control characters and any other unsafe filename characters.
#
# This rejects unsafe input with a 400 serializer error instead of letting it
# reach filesystem storage (which would raise ``SuspiciousFileOperation`` -> 500).
# Upload paths no longer depend on ``order_number`` (they key on the order UUID),
# so validation here is defence in depth, not the only safeguard.
_ORDER_NUMBER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _-]*$")
_ORDER_NUMBER_MAX_LEN = 64


#: Upper bound on images in one combined-order create request. Each image is
#: decoded synchronously, so the batch stays bounded.
MAX_COMBINED_IMAGES = 20


def _api_url(url_name: str, args: list, request) -> str:
    """Absolute URL for one API route.

    ``POMS_PUBLIC_BASE_URL`` is authoritative when configured: links then point
    at the public origin regardless of the incoming ``Host`` header, which is
    what a phone (or any client behind a proxy/tunnel) needs. When it is unset,
    the previous behaviour is preserved exactly — an absolute URL built from the
    request, or a path when no request context is available.

    ``args`` are route arguments (order id, image id); the returned path always
    starts with ``/api/v1/`` so a configured path prefix is preserved.
    """
    path = reverse(f"v1:{url_name}", args=args)
    base = (getattr(settings, "POMS_PUBLIC_BASE_URL", "") or "").strip().rstrip("/")
    if base:
        return f"{base}{path}"
    if request is not None:
        return request.build_absolute_uri(path)
    return path


def _validate_order_number_format(value: str) -> str:
    value = (value or "").strip()
    if not value:
        raise serializers.ValidationError("Order number is required.")
    if len(value) > _ORDER_NUMBER_MAX_LEN:
        raise serializers.ValidationError(
            f"Order number must be at most {_ORDER_NUMBER_MAX_LEN} characters."
        )
    if not _ORDER_NUMBER_RE.match(value):
        raise serializers.ValidationError(
            "Order number may contain only letters, digits, spaces, hyphens "
            "and underscores (no path separators)."
        )
    return value


def _validate_unique_order_number(value: str, instance: Order | None = None) -> str:
    value = _validate_order_number_format(value)
    qs = Order.objects.filter(order_number=value)
    if instance is not None:
        qs = qs.exclude(pk=instance.pk)
    if qs.exists():
        raise serializers.ValidationError("An order with this number already exists.")
    return value


def _resolve_assignee_field(value, department, field_name):
    """Resolve an assignee UUID, re-keying service errors onto one field."""
    from common.exceptions import BusinessRuleError

    try:
        return resolve_assignee(value, department)
    except BusinessRuleError as exc:
        detail = exc.detail
        message = (
            detail.get("employee")
            or detail.get("department")
            or "Invalid assignment."
            if isinstance(detail, dict)
            else str(detail)
        )
        raise serializers.ValidationError({field_name: message}) from None


class UserRefSerializer(serializers.ModelSerializer):
    """Compact user reference embedded in order payloads.

    ``role`` is the deprecated, read-only value derived from active system role
    assignments (``null`` when it cannot be represented safely); ``roles`` lists
    every active role code.
    """

    role = serializers.SerializerMethodField()
    roles = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ["id", "full_name", "employee_code", "role", "roles"]

    def get_role(self, obj) -> str | None:
        return legacy_role_code(obj)

    def get_roles(self, obj) -> list[str]:
        return sorted(active_role_codes(obj))


class OrderImageSerializer(serializers.ModelSerializer):
    """One image of an order, with authenticated (not public) URLs."""

    original_image = serializers.SerializerMethodField()
    generated_image = serializers.SerializerMethodField()

    class Meta:
        model = OrderImage
        fields = [
            "id",
            "position",
            "original_filename",
            "original_image",
            "generated_image",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def _url(self, obj, kind):
        return _api_url(
            f"order-image-{kind}",
            [obj.order_id, obj.pk],
            self.context.get("request"),
        )

    def get_original_image(self, obj) -> str | None:
        return self._url(obj, "original") if obj.original_image else None

    def get_generated_image(self, obj) -> str | None:
        return self._url(obj, "generated") if obj.generated_image else None


class TaskSerializer(serializers.ModelSerializer):
    """Read representation of a Task (grouping container)."""

    created_by = UserRefSerializer(read_only=True)
    orders = serializers.SerializerMethodField()
    order_count = serializers.SerializerMethodField()
    total_images = serializers.SerializerMethodField()
    aggregate_status = serializers.SerializerMethodField()

    class Meta:
        model = Task
        fields = [
            "id",
            "task_number",
            "creation_mode",
            "created_by",
            "order_count",
            "total_images",
            "aggregate_status",
            "orders",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_order_count(self, obj) -> int:
        return obj.orders.count()

    def get_orders(self, obj) -> list:
        # Share the parent's context so nested order payloads carry the same
        # absolute image URLs as top-level order endpoints.
        return OrderSerializer(
            obj.orders, many=True, read_only=True, context=self.context
        ).data

    def get_total_images(self, obj) -> int:
        return sum(order.images.count() for order in obj.orders.all())

    def get_aggregate_status(self, obj) -> str:
        return obj.get_aggregate_status()


class OrderSerializer(serializers.ModelSerializer):
    """Read representation of an order.

    ``images`` is the authoritative list (one row for a separate order, several
    for a combined order). ``original_image`` / ``generated_image`` keep their
    historical meaning — the first image — for existing consumers, and remain
    populated only for single-image orders. All values are URLs to
    authenticated, object-scoped endpoints, never public ``/media/`` paths.
    """

    cutting_man = UserRefSerializer(read_only=True)
    operator = UserRefSerializer(read_only=True)
    created_by = UserRefSerializer(read_only=True)
    task = serializers.UUIDField(read_only=True, source="task.id")
    original_image = serializers.SerializerMethodField()
    generated_image = serializers.SerializerMethodField()
    images = OrderImageSerializer(many=True, read_only=True)
    image_count = serializers.SerializerMethodField()

    class Meta:
        model = Order
        fields = [
            "id",
            "order_number",
            "original_image",
            "generated_image",
            "images",
            "image_count",
            "cutting_man",
            "operator",
            "task",
            "cutting_status",
            "operator_status",
            "overall_status",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    @staticmethod
    def _primary_image(obj):
        # Prefetched ``images`` are already ordered by position.
        images = list(obj.images.all())
        return images[0] if images else None

    def _image_url(self, obj, url_name):
        return _api_url(f"order-{url_name}", [obj.pk], self.context.get("request"))

    def _image_ref_url(self, obj, image, kind) -> str:
        if image is not None and getattr(image, f"{kind}_image"):
            return _api_url(
                f"order-image-{kind}",
                [obj.pk, image.pk],
                self.context.get("request"),
            )
        # Historical row without an OrderImage row: use the legacy endpoint.
        if getattr(obj, f"{kind}_image"):
            return self._image_url(obj, f"{kind}-image")
        return None

    def get_original_image(self, obj) -> str | None:
        return self._image_ref_url(obj, self._primary_image(obj), "original")

    def get_generated_image(self, obj) -> str | None:
        return self._image_ref_url(obj, self._primary_image(obj), "generated")

    def get_image_count(self, obj) -> int:
        return len(obj.images.all())


class OrderCreateSerializer(serializers.Serializer):
    """Admin input for creating an order (multipart)."""

    order_number = serializers.CharField(max_length=64)
    original_image = serializers.ImageField()
    cutting_man = serializers.UUIDField()
    operator = serializers.UUIDField()

    def validate_original_image(self, value):
        validate_image_file(value)
        return value

    def validate_order_number(self, value: str) -> str:
        return _validate_unique_order_number(value)

    def validate(self, attrs):
        attrs["cutting_man"] = _resolve_assignee_field(
            attrs["cutting_man"], Department.CUTTING, "cutting_man"
        )
        attrs["operator"] = _resolve_assignee_field(
            attrs["operator"], Department.OPERATOR, "operator"
        )
        return attrs


class CombinedOrderCreateSerializer(serializers.Serializer):
    """Admin input for ONE order owning several images (multipart).

    Every image shares the submitted order number and the two assignees. Each
    upload is validated with the same rules as a single-image create, and the
    batch size is bounded because images are processed synchronously.
    """

    order_number = serializers.CharField(max_length=64)
    images = serializers.ListField(
        child=serializers.ImageField(),
        allow_empty=False,
        max_length=MAX_COMBINED_IMAGES,
    )
    cutting_man = serializers.UUIDField()
    operator = serializers.UUIDField()

    def validate_images(self, value):
        for upload in value:
            validate_image_file(upload)
        return value

    def validate_order_number(self, value: str) -> str:
        return _validate_unique_order_number(value)

    def validate(self, attrs):
        attrs["cutting_man"] = _resolve_assignee_field(
            attrs["cutting_man"], Department.CUTTING, "cutting_man"
        )
        attrs["operator"] = _resolve_assignee_field(
            attrs["operator"], Department.OPERATOR, "operator"
        )
        return attrs


class BatchOrderCreateSerializer(serializers.Serializer):
    """Admin input for several independent Orders created by ONE submission.

    ``order_numbers[i]`` belongs to ``images[i]``. Exactly one Task is created
    for the whole submission; the orders stay independent (own number, own
    assignment history, own production lifecycle). Only the number format is
    validated here. Uniqueness is checked per item by the service so one bad
    number does not reject the rest of the batch.
    """

    order_numbers = serializers.ListField(
        child=serializers.CharField(max_length=64),
        allow_empty=False,
        max_length=MAX_COMBINED_IMAGES,
    )
    images = serializers.ListField(
        child=serializers.ImageField(),
        allow_empty=False,
        max_length=MAX_COMBINED_IMAGES,
    )
    cutting_man = serializers.UUIDField()
    operator = serializers.UUIDField()

    def validate_images(self, value):
        for upload in value:
            validate_image_file(upload)
        return value

    def validate_order_numbers(self, value):
        return [_validate_order_number_format(number) for number in value]

    def validate(self, attrs):
        if len(attrs["order_numbers"]) != len(attrs["images"]):
            raise serializers.ValidationError(
                {"images": "Each order number needs exactly one image."}
            )
        attrs["cutting_man"] = _resolve_assignee_field(
            attrs["cutting_man"], Department.CUTTING, "cutting_man"
        )
        attrs["operator"] = _resolve_assignee_field(
            attrs["operator"], Department.OPERATOR, "operator"
        )
        return attrs


class OrderImagesAddSerializer(serializers.Serializer):
    """Admin input to append images to an existing order (multipart)."""

    images = serializers.ListField(
        child=serializers.ImageField(),
        allow_empty=False,
        max_length=MAX_COMBINED_IMAGES,
    )

    def validate_images(self, value):
        for upload in value:
            validate_image_file(upload)
        return value


class OrderImageUpdateSerializer(serializers.Serializer):
    """Admin input to replace one image's original (multipart)."""

    original_image = serializers.ImageField()

    def validate_original_image(self, value):
        validate_image_file(value)
        return value


class OrderPreviewSerializer(serializers.Serializer):
    """Input for a generated-card preview. Creates nothing.

    The order number is format-checked but not uniqueness-checked: a preview is
    shown before the order exists, so an already-used number must not block it.
    """

    order_number = serializers.CharField(max_length=64)
    original_image = serializers.ImageField()
    cutting_man = serializers.UUIDField()
    operator = serializers.UUIDField()

    def validate_original_image(self, value):
        validate_image_file(value)
        return value

    def validate_order_number(self, value: str) -> str:
        return _validate_order_number_format(value)

    def validate(self, attrs):
        attrs["cutting_man"] = _resolve_assignee_field(
            attrs["cutting_man"], Department.CUTTING, "cutting_man"
        )
        attrs["operator"] = _resolve_assignee_field(
            attrs["operator"], Department.OPERATOR, "operator"
        )
        return attrs


class OrderUpdateSerializer(serializers.ModelSerializer):
    """Admin partial update of non-status order fields."""

    original_image = serializers.ImageField(required=False)

    class Meta:
        model = Order
        fields = ["order_number", "original_image"]
        extra_kwargs = {field: {"required": False} for field in fields}

    def validate_original_image(self, value):
        validate_image_file(value)
        return value

    def validate_order_number(self, value: str) -> str:
        return _validate_unique_order_number(value, self.instance)


#: Upper bound on explicitly selected ids in one request. Larger selections
#: must use ``mode="matching"`` so the server resolves them in SQL instead of
#: receiving a giant id list.
MAX_SELECTION_IDS = 1000


#: Upper bound on orders a single bulk action may touch. A larger selection
#: must be narrowed with filters; a synchronous request is not the place to
#: update an unbounded number of rows.
MAX_BULK_STATUS_ORDERS = 1000

#: Upper bound on orders a single bulk assignment may touch.
MAX_BULK_ASSIGN_ORDERS = 1000


class SelectionInputSerializer(serializers.Serializer):
    """Validated, deduplicated multi-order selection input.

    ``mode="ids"`` is an explicit set of order ids. ``mode="matching"`` is
    every order matching the caller's filters, minus ``excluded_ids`` — the
    scalable "select all matching orders" strategy that never sends thousands
    of ids over the wire.
    """

    mode = serializers.ChoiceField(choices=["ids", "matching"], default="ids")
    ids = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        max_length=MAX_SELECTION_IDS,
    )
    excluded_ids = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        max_length=MAX_SELECTION_IDS,
    )

    def validate_ids(self, value):
        # Preserve request order but count each order at most once.
        return list(dict.fromkeys(value))

    def validate_excluded_ids(self, value):
        return list(dict.fromkeys(value))


class OrderSelectionRequestSerializer(SelectionInputSerializer):
    """Input for resolving a multi-order selection (counts only by default)."""

    include_ids = serializers.BooleanField(required=False, default=False)


class OrderSelectionSerializer(serializers.Serializer):
    """Authoritative result of resolving a selection.

    ``count`` is always computed by the server. ``ids`` is a bounded preview
    (only present when ``include_ids`` is requested) — future bulk actions are
    expected to resolve their own queryset from the same input instead of
    reading this list back.
    """

    mode = serializers.ChoiceField(choices=["ids", "matching"])
    count = serializers.IntegerField()
    ids = serializers.ListField(child=serializers.CharField(), required=False)
    rejected_ids = serializers.ListField(child=serializers.CharField(), required=False)
    truncated = serializers.BooleanField()


class OrderBulkStatusSerializer(serializers.Serializer):
    """Input for updating one department's status on many orders at once.

    The selection is resolved server-side against the caller's access scope, so
    only orders they can see are considered; per-order authorization (assignee
    or department membership) is still enforced by the status service.
    """

    selection = SelectionInputSerializer()
    department = serializers.ChoiceField(choices=Department.choices)
    status = serializers.ChoiceField(choices=ProductionStatus.choices)
    note = serializers.CharField(required=False, allow_blank=True, max_length=1000)


class OrderBulkStatusFailureSerializer(serializers.Serializer):
    """One order a bulk status update skipped, with the reason."""

    order_id = serializers.CharField()
    detail = serializers.CharField()


class OrderBulkStatusResultSerializer(serializers.Serializer):
    """Outcome of a bulk status update.

    ``updated`` counts genuine transitions; ``unchanged`` counts orders already
    at the requested status (accepted no-ops); ``skipped`` counts orders the
    caller could not act on (never silently ignored). ``failures`` is a bounded
    preview of the skipped orders, ordered by id.
    """

    total = serializers.IntegerField()
    updated = serializers.IntegerField()
    unchanged = serializers.IntegerField()
    skipped = serializers.IntegerField()
    failures = OrderBulkStatusFailureSerializer(many=True)


class OrderBulkAssignSerializer(serializers.Serializer):
    """Input for assigning one employee to a department on many orders at once.

    The selection is resolved server-side against the caller's access scope, and
    the employee is validated once with the same rules as a single assignment
    (active user with an active membership in that department). Per-order
    history is still appended by ``assign_employee``.
    """

    selection = SelectionInputSerializer()
    department = serializers.ChoiceField(choices=Department.choices)
    employee_id = serializers.UUIDField()

    def validate(self, attrs):
        from common.exceptions import BusinessRuleError

        try:
            attrs["employee_id"] = resolve_assignee(
                attrs["employee_id"], attrs["department"]
            )
        except BusinessRuleError as exc:
            detail = exc.detail
            message = (
                (detail.get("employee") or detail.get("department"))
                if isinstance(detail, dict)
                else str(detail)
            )
            raise serializers.ValidationError({"employee_id": message}) from None
        return attrs


class OrderBulkAssignResultSerializer(OrderBulkStatusResultSerializer):
    """Outcome of a bulk assignment.

    ``updated`` counts orders whose assignee changed; ``unchanged`` counts orders
    already assigned to the requested employee (accepted no-ops, no history
    row); ``skipped`` counts orders the caller could not change, with a bounded
    ``failures`` preview.
    """


class AssignmentSerializer(serializers.Serializer):
    """Admin input to (re)assign an employee to a department."""

    department = serializers.ChoiceField(choices=Department.choices)
    employee_id = serializers.UUIDField()

    def validate(self, attrs):
        user = self._resolve(attrs["employee_id"], attrs["department"], "employee_id")
        attrs["employee_id"] = user
        return attrs

    @staticmethod
    def _resolve(value, department, field_name):
        from common.exceptions import BusinessRuleError

        try:
            return resolve_assignee(value, department)
        except BusinessRuleError as exc:
            detail = exc.detail
            message = (
                (detail.get("employee") or detail.get("department"))
                if isinstance(detail, dict)
                else str(detail)
            )
            raise serializers.ValidationError({field_name: message}) from None


class AssignmentHistorySerializer(serializers.ModelSerializer):
    """Read representation of an assignment-history record."""

    previous_employee = UserRefSerializer(read_only=True)
    new_employee = UserRefSerializer(read_only=True)
    assigned_by = UserRefSerializer(read_only=True)

    class Meta:
        model = AssignmentHistory
        fields = [
            "id",
            "department",
            "previous_employee",
            "new_employee",
            "assigned_by",
            "assigned_at",
        ]