"""Order and assignment-history models."""
from django.conf import settings
from django.db import models

from common.enums import Department, OverallStatus, ProductionStatus
from common.models import TimeStampedUUIDModel


def original_image_upload_to(instance, filename: str) -> str:
    # Path is keyed on the order's immutable UUID, never the client-supplied
    # ``order_number`` — so upload paths cannot be influenced by untrusted input
    # even if a value slips past validation (POMS-AUDIT-004).
    return f"originals/{instance.pk}/{filename}"


def generated_image_upload_to(instance, filename: str) -> str:
    return f"generated/{instance.pk}/{filename}"


def order_image_upload_to(instance, filename: str) -> str:
    return f"originals/{instance.order_id}/{instance.pk}/{filename}"


def order_image_generated_upload_to(instance, filename: str) -> str:
    return f"generated/{instance.order_id}/{instance.pk}/{filename}"


def compute_overall_status(cutting_status: str, operator_status: str) -> str:
    """Derive overall order status from the two department statuses.

    | Cutting   | Operator  | Overall     |
    |-----------|-----------|-------------|
    | Pending   | Pending   | PENDING     |
    | Completed | Pending   | IN_PROGRESS |
    | Pending   | Completed | IN_PROGRESS |
    | Completed | Completed | COMPLETED   |
    """
    if (
        cutting_status == ProductionStatus.COMPLETED
        and operator_status == ProductionStatus.COMPLETED
    ):
        return OverallStatus.COMPLETED
    if (
        cutting_status == ProductionStatus.PENDING
        and operator_status == ProductionStatus.PENDING
    ):
        return OverallStatus.PENDING
    return OverallStatus.IN_PROGRESS


class Task(TimeStampedUUIDModel):
    """A grouping/container entity for Orders created through the same creation operation.

    Task is NOT a production unit. It does not own Cutting Man assignments,
    Operator assignments, production statuses, completion records, or employee targets.
    All existing production-related business logic remains at the Order level.

    It provides a centralized Task Details page where admins can access and manage
    all Orders created under that Task, while preserving existing individual Order
    management functionality.

    One Task Number per creation operation. Task Numbers are separate from Order
    Numbers — they use their own numbering sequence.
    """

    task_number = models.CharField(
        max_length=64, unique=True, db_index=True
    )
    creation_mode = models.CharField(
        max_length=20,
        choices=[
            ("separate", "Bulk Images → Separate Orders"),
            ("combined", "Bulk Images → Single Combined Order"),
            ("single", "Single Image → Single Order"),
        ],
        default="separate",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_tasks",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["creation_mode"]),
            models.Index(fields=["created_by", "created_at"]),
        ]

    def __str__(self) -> str:
        return f"Task {self.task_number}"

    @property
    def order_count(self) -> int:
        return self.orders.count()

    @property
    def total_images(self) -> int:
        return sum(order.images.count() for order in self.orders.all())

    def get_aggregate_status(self) -> str:
        """Derive aggregate status from associated Orders."""
        from common.enums import OverallStatus
        statuses = self.orders.values_list("overall_status", flat=True)
        if not statuses:
            return OverallStatus.PENDING.value
        if all(s == OverallStatus.COMPLETED.value for s in statuses):
            return OverallStatus.COMPLETED.value
        if all(s == OverallStatus.PENDING.value for s in statuses):
            return OverallStatus.PENDING.value
        return OverallStatus.IN_PROGRESS.value


class Order(TimeStampedUUIDModel):
    """A production order.

    Holds the *current* assignment (one Cutting Man, one Operator) and the two
    department statuses. Overall status is derived and never set by clients.

    Images live in the :class:`OrderImage` child table (one row per image, so a
    combined order can own several). ``original_image`` / ``generated_image``
    are the pre-combined-order scalar fields: they are retained so historical
    rows and existing API consumers keep working, and are only populated for
    single-image orders. New code always reads ``images`` and falls back to the
    legacy fields for old rows (see ``OrderSerializer`` / ``primary_image``).
    """

    order_number = models.CharField(max_length=64, unique=True, db_index=True)
    # Nullable now that combined orders store every image in ``OrderImage``.
    # Historical rows keep their value; it is never cleared by a migration.
    original_image = models.ImageField(
        upload_to=original_image_upload_to, max_length=255, null=True, blank=True
    )
    generated_image = models.ImageField(
        upload_to=generated_image_upload_to, max_length=255, null=True, blank=True
    )

    task = models.ForeignKey(
        "Task",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="orders",
    )

    cutting_man = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="cutting_orders",
        null=True,
        blank=True,
    )
    operator = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="operator_orders",
        null=True,
        blank=True,
    )

    cutting_status = models.CharField(
        max_length=20, choices=ProductionStatus.choices, default=ProductionStatus.PENDING
    )
    operator_status = models.CharField(
        max_length=20, choices=ProductionStatus.choices, default=ProductionStatus.PENDING
    )
    overall_status = models.CharField(
        max_length=20,
        choices=OverallStatus.choices,
        default=OverallStatus.PENDING,
        editable=False,
        db_index=True,
    )

    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_orders",
    )

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["cutting_status", "operator_status"]),
            models.Index(fields=["created_by", "created_at"]),
        ]
        constraints = [
            # DB-level safeguard (POMS-AUDIT-009): overall_status must always
            # equal the value derived from the two department statuses. This
            # makes a stale overall_status impossible even if a future code path
            # (e.g. a bulk ``QuerySet.update``) forgets to recompute it.
            models.CheckConstraint(
                condition=(
                    models.Q(
                        cutting_status=ProductionStatus.PENDING,
                        operator_status=ProductionStatus.PENDING,
                        overall_status=OverallStatus.PENDING,
                    )
                    | models.Q(
                        cutting_status=ProductionStatus.COMPLETED,
                        operator_status=ProductionStatus.PENDING,
                        overall_status=OverallStatus.IN_PROGRESS,
                    )
                    | models.Q(
                        cutting_status=ProductionStatus.PENDING,
                        operator_status=ProductionStatus.COMPLETED,
                        overall_status=OverallStatus.IN_PROGRESS,
                    )
                    | models.Q(
                        cutting_status=ProductionStatus.COMPLETED,
                        operator_status=ProductionStatus.COMPLETED,
                        overall_status=OverallStatus.COMPLETED,
                    )
                ),
                name="chk_order_overall_status_consistent",
            )
        ]

    def __str__(self) -> str:
        return f"Order {self.order_number}"

    def save(self, *args, **kwargs) -> None:
        # Overall status is always derived, never trusted from input.
        self.overall_status = compute_overall_status(
            self.cutting_status, self.operator_status
        )
        super().save(*args, **kwargs)

    @property
    def is_completed(self) -> bool:
        return self.overall_status == OverallStatus.COMPLETED


class OrderImage(TimeStampedUUIDModel):
    """One image belonging to an order.

    A separate order has exactly one row; a combined order has one row per
    uploaded image. Each row owns its own generated card, derived from its own
    original with the order's shared order number and assignees, so every image
    is individually downloadable and independently regenerable.

    ``position`` is a stable, zero-based display order. ``original_filename``
    keeps the client's filename for display/download context; the stored path
    is keyed on the immutable order/image UUIDs, never on client input.
    """

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="images")
    original_image = models.ImageField(
        upload_to=order_image_upload_to, max_length=255
    )
    generated_image = models.ImageField(
        upload_to=order_image_generated_upload_to,
        max_length=255,
        null=True,
        blank=True,
    )
    position = models.PositiveIntegerField(default=0)
    original_filename = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        ordering = ["position", "created_at", "id"]
        indexes = [
            models.Index(fields=["order", "position"]),
        ]

    def __str__(self) -> str:
        return f"{self.order_id} image {self.position}"


class AssignmentHistory(models.Model):
    """Immutable record of every assignment / reassignment event."""

    id = models.BigAutoField(primary_key=True)
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="assignments")
    department = models.CharField(max_length=20, choices=Department.choices)
    previous_employee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="assignment_previously",
        null=True,
        blank=True,
    )
    new_employee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="assignment_assigned",
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="assignment_events",
    )
    assigned_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-assigned_at"]
        indexes = [
            models.Index(fields=["order", "department"]),
        ]

    def __str__(self) -> str:
        return (
            f"{self.order.order_number} {self.department} "
            f"-> {self.new_employee_id} @ {self.assigned_at:%Y-%m-%d %H:%M}"
        )
