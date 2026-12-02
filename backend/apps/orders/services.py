"""Business logic for orders, images, and assignments.

All multi-step operations are wrapped in ``transaction.atomic`` so the order
update, the immutable assignment history, and the regenerated images succeed or
fail together. Image files are written by ``FieldFile.save`` outside the
database transaction, so every path that generates a file records it and
removes it if the transaction does not commit.
"""
import contextlib
import uuid

from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.db.models import Max

from apps.accounts.models import User
from apps.rbac.models import DepartmentMembership
from common.enums import Department
from common.exceptions import BusinessRuleError

from .images import generate_order_card_image
from .models import AssignmentHistory, Order, OrderImage, Task


def resolve_assignee(user_id, department: str) -> User:
    """Resolve and validate an employee for a department assignment.

    Department eligibility is data-driven: the employee must have an active
    membership in an active department. Raises ``BusinessRuleError`` if the user
    is missing, is inactive, or does not belong to the department. This is the
    single source of truth for assignment validation.
    """
    if department not in Department.values:
        raise BusinessRuleError({"department": "Unknown department."})

    try:
        user = User.objects.get(pk=user_id)
    except (User.DoesNotExist, ValueError, TypeError):
        raise BusinessRuleError({"employee": "Selected employee does not exist."}) from None

    if not user.is_active:
        raise BusinessRuleError({"employee": "Cannot assign an inactive employee."})
    if not DepartmentMembership.objects.filter(
        user=user,
        department__code=department,
        department__is_active=True,
        ended_at__isnull=True,
    ).exists():
        raise BusinessRuleError(
            {
                "employee": (
                    f"Employee must belong to the {department.title()} department "
                    "to be assigned to it."
                )
            }
        )
    return user


def _assignee_names(order: Order) -> tuple[str, str]:
    cutting_name = order.cutting_man.full_name if order.cutting_man_id else ""
    operator_name = order.operator.full_name if order.operator_id else ""
    return cutting_name, operator_name


def render_order_card(order: Order, source) -> bytes:
    """Render one generated card from ``source`` with the order's details.

    The same renderer is used by persistence and by the pre-submission preview
    endpoint, so a preview is pixel-identical to what gets stored.
    """
    cutting_name, operator_name = _assignee_names(order)
    return generate_order_card_image(
        source,
        cutting_name,
        operator_name,
        order_number=order.order_number,
    )


def _delete_files_now(names: list[str]) -> None:
    """Best-effort deletion for a transaction that is being rolled back.

    Called only on failure paths: the rows referencing these files will never
    commit, so the files are already unreachable.
    """
    from django.core.files.storage import default_storage

    for name in names:
        if not name:
            continue
        with contextlib.suppress(Exception):
            default_storage.delete(name)


def _delete_files_later(names: list[str]) -> None:
    """Delete storage files only after the surrounding transaction commits.

    A rolled-back transaction must never leave a live row pointing at a file that
    was already deleted, so deletion is deferred. Failures are ignored: a stale
    file is harmless, a broken commit is not.
    """
    from django.core.files.storage import default_storage

    live = [name for name in names if name]

    def _cleanup() -> None:
        for name in live:
            with contextlib.suppress(Exception):
                default_storage.delete(name)

    transaction.on_commit(_cleanup)


def _generate_and_attach_image(order: Order, image: OrderImage | None = None) -> None:
    """(Re)generate one order image, or the legacy scalar image when no row exists."""
    if image is None:
        image = order.images.first()

    if image is not None:
        _generate_and_attach_order_image(order, image)
        return

    # Legacy-only row (created before the image table, or directly in tests):
    # keep the scalar field behaviour intact.
    if not order.original_image:
        return
    old_generated = order.generated_image.name
    order.original_image.open("rb")
    try:
        data = render_order_card(order, order.original_image)
    finally:
        order.original_image.close()

    filename = f"order_card_{uuid.uuid4().hex}.png"
    order.generated_image.save(filename, ContentFile(data), save=False)
    order.save(update_fields=["generated_image", "updated_at"])
    _delete_files_later([old_generated])


def _generate_and_attach_order_image(order: Order, image: OrderImage) -> None:
    """Render and store the generated card for one ``OrderImage``."""
    old_generated = image.generated_image.name
    image.original_image.open("rb")
    try:
        data = render_order_card(order, image.original_image)
    finally:
        image.original_image.close()

    filename = f"order_card_{uuid.uuid4().hex}.png"
    image.generated_image.save(filename, ContentFile(data), save=False)
    image.save(update_fields=["generated_image", "updated_at"])
    _delete_files_later([old_generated])


def _sync_legacy_image_fields(order: Order) -> None:
    """Keep the legacy scalar image fields in step for single-image orders.

    Historical rows and existing API consumers still read
    ``Order.original_image`` / ``generated_image``. Those fields remain the
    compatibility mirror of the *first* image and point at the same stored file,
    never a copy, so there is still one file per image.
    """
    images = list(order.images.all())
    if len(images) != 1:
        # A combined order has no meaningful "the" image; legacy fields stay
        # untouched (they are null for orders created as combined).
        return
    image = images[0]
    updates = []
    if order.original_image.name != image.original_image.name:
        order.original_image.name = image.original_image.name
        updates.append("original_image")
    if order.generated_image.name != image.generated_image.name:
        order.generated_image.name = image.generated_image.name
        updates.append("generated_image")
    if updates:
        order.save(update_fields=[*updates, "updated_at"])


def regenerate_order_images(order: Order) -> None:
    """Regenerate every generated card after order-level details change.

    Called when the order number or an assignee changes: each image embeds the
    order number and both names, so a combined order must refresh all of them
    together and never keep an outdated card.
    """
    images = list(order.images.all())
    if not images:
        _generate_and_attach_image(order)
        return
    for image in images:
        _generate_and_attach_order_image(order, image)
    _sync_legacy_image_fields(order)


def _next_task_number() -> str:
    """Return the next Task Number in the TASK-XXXX format."""
    max_task = Task.objects.aggregate(max_num=Max("task_number"))["max_num"]
    next_num = 1
    if max_task:
        try:
            next_num = int(max_task.rsplit("-", 1)[1]) + 1
        except (IndexError, ValueError):
            next_num = Task.objects.count() + 1
    return f"TASK-{next_num:04d}"


def create_task(
    *,
    creation_mode: str,
    created_by: User,
) -> Task:
    """Create the single Task that groups one order-creation submission.

    The number is generated server-side. Two concurrent submissions can compute
    the same next number, so the insert is retried on the unique constraint
    instead of failing the request. Each attempt uses its own savepoint so a
    losing insert does not poison an enclosing transaction.
    """
    for _attempt in range(10):
        try:
            with transaction.atomic():
                return Task.objects.create(
                    task_number=_next_task_number(),
                    creation_mode=creation_mode,
                    created_by=created_by,
                )
        except IntegrityError:
            continue
    raise BusinessRuleError({"task_number": "Failed to generate a unique Task number."})


def _persist_order(
    *,
    task: Task | None,
    order_number: str,
    upload,
    cutting_man: User,
    operator: User,
    created_by: User,
    file_sink: list[str] | None = None,
) -> Order:
    """Insert one order, its image row and its initial assignment history.

    Must run inside a transaction. Files are written before the transaction
    commits, so a failure removes the files belonging to this order only; a
    savepoint rollback cannot undo storage writes. Names are appended to
    ``file_sink`` on success so a caller spanning several orders can clean up
    after an outer rollback.
    """
    created_files: list[str] = []
    try:
        order = Order(
            order_number=order_number,
            original_image=upload,
            cutting_man=cutting_man,
            operator=operator,
            created_by=created_by,
            task=task,
        )
        order.save()
        created_files.append(order.original_image.name)

        image = OrderImage(
            order=order,
            original_filename=getattr(upload, "name", "") or "",
            position=0,
        )
        # Reuse the already-stored legacy upload path instead of writing the file
        # a second time: both references point at the same bytes on disk.
        image.original_image.name = order.original_image.name
        image.save()

        AssignmentHistory.objects.create(
            order=order,
            department=Department.CUTTING,
            previous_employee=None,
            new_employee=cutting_man,
            assigned_by=created_by,
        )
        AssignmentHistory.objects.create(
            order=order,
            department=Department.OPERATOR,
            previous_employee=None,
            new_employee=operator,
            assigned_by=created_by,
        )

        _generate_and_attach_order_image(order, image)
        created_files.append(image.generated_image.name)
        _sync_legacy_image_fields(order)
    except Exception:
        _delete_files_now(created_files)
        raise

    if file_sink is not None:
        file_sink.extend(created_files)
    return order


@transaction.atomic
def create_order(
    *,
    order_number: str,
    original_image,
    cutting_man: User,
    operator: User,
    created_by: User,
) -> Order:
    """Create a separate (single-image) order with its initial assignment.

    The order stores its image in the ``OrderImage`` table and keeps the legacy
    scalar fields pointing at the same file, so old rows, old API consumers and
    the single-image UI all keep working unchanged. Whenever several orders are
    created by one submission, use :func:`create_batch_orders` instead: it
    creates exactly one Task for the whole submission.
    """
    # Defensive re-validation (serializer already validated, but never trust).
    resolve_assignee(cutting_man.pk, Department.CUTTING)
    resolve_assignee(operator.pk, Department.OPERATOR)

    task = create_task(creation_mode="single", created_by=created_by)
    return _persist_order(
        task=task,
        order_number=order_number,
        upload=original_image,
        cutting_man=cutting_man,
        operator=operator,
        created_by=created_by,
    )


@transaction.atomic
def create_combined_order(
    *,
    order_number: str,
    images,
    cutting_man: User,
    operator: User,
    created_by: User,
) -> Order:
    """Create ONE order owning every supplied image.

    All images share the order number, the two assignees, and the single
    order-level production lifecycle. Each image still gets its own generated
    card. If any image cannot be processed the whole order is rolled back and the
    files already written for it are removed — never a partially-created order.
    """
    resolve_assignee(cutting_man.pk, Department.CUTTING)
    resolve_assignee(operator.pk, Department.OPERATOR)

    # Auto-create a Task for this combined order.
    task = create_task(creation_mode="combined", created_by=created_by)

    order = Order(
        order_number=order_number,
        cutting_man=cutting_man,
        operator=operator,
        created_by=created_by,
        task=task,
    )
    order.save()

    created_files: list[str] = []
    try:
        AssignmentHistory.objects.create(
            order=order,
            department=Department.CUTTING,
            previous_employee=None,
            new_employee=cutting_man,
            assigned_by=created_by,
        )
        AssignmentHistory.objects.create(
            order=order,
            department=Department.OPERATOR,
            previous_employee=None,
            new_employee=operator,
            assigned_by=created_by,
        )

        for position, upload in enumerate(images):
            image = OrderImage(
                order=order,
                position=position,
                original_filename=getattr(upload, "name", "") or "",
            )
            image.original_image.save(upload.name, upload, save=False)
            created_files.append(image.original_image.name)
            image.save()
            _generate_and_attach_order_image(order, image)
            created_files.append(image.generated_image.name)
    except Exception:
        _delete_files_now(created_files)
        raise
    return order



def _failure_detail(exc: Exception) -> str:
    """Flatten a service/DB failure into one human-readable message."""
    detail = getattr(exc, "detail", None)
    if isinstance(detail, dict):
        first = next(iter(detail.values()), None)
        if isinstance(first, list) and first:
            return str(first[0])
        if first is not None:
            return str(first)
    return str(detail or exc)


@transaction.atomic
def create_batch_orders(
    *,
    order_numbers: list[str],
    images: list,
    cutting_man: User,
    operator: User,
    created_by: User,
) -> tuple[Task | None, list[Order], list[dict]]:
    """Create independent Separate Orders grouped under exactly ONE Task.

    One submission produces one Task, never one per image. Each order is
    attempted in its own savepoint, so a failure (for example a duplicate order
    number) only rejects that item and the successful ones still belong to the
    shared Task. The Task is created only after at least one order succeeds, so
    a fully failed submission never leaves an empty Task behind.

    Returns ``(task, orders, failures)``; ``task`` is ``None`` when no order was
    created.
    """
    resolve_assignee(cutting_man.pk, Department.CUTTING)
    resolve_assignee(operator.pk, Department.OPERATOR)

    if len(order_numbers) != len(images):
        raise BusinessRuleError(
            {"images": "Each order number needs exactly one image."}
        )

    orders: list[Order] = []
    failures: list[dict] = []
    all_files: list[str] = []
    seen_numbers: set[str] = set()

    try:
        for index, (raw_number, upload) in enumerate(zip(order_numbers, images, strict=True)):
            order_number = (raw_number or "").strip()
            if not order_number:
                failures.append(
                    {
                        "index": index,
                        "order_number": order_number,
                        "detail": "Order number is required.",
                    }
                )
                continue
            if order_number in seen_numbers or Order.objects.filter(
                order_number=order_number
            ).exists():
                failures.append(
                    {
                        "index": index,
                        "order_number": order_number,
                        "detail": "An order with this number already exists.",
                    }
                )
                continue
            seen_numbers.add(order_number)

            try:
                with transaction.atomic():
                    order = _persist_order(
                        task=None,
                        order_number=order_number,
                        upload=upload,
                        cutting_man=cutting_man,
                        operator=operator,
                        created_by=created_by,
                        file_sink=all_files,
                    )
            except IntegrityError:
                failures.append(
                    {
                        "index": index,
                        "order_number": order_number,
                        "detail": "An order with this number already exists.",
                    }
                )
                continue
            except Exception as exc:  # noqa: BLE001 - reported per item, not swallowed
                failures.append(
                    {
                        "index": index,
                        "order_number": order_number,
                        "detail": _failure_detail(exc),
                    }
                )
                continue
            orders.append(order)

        if not orders:
            return None, [], failures

        # Exactly one Task for the whole submission, created after the first
        # successful order so a fully failed batch never leaves an empty Task.
        task = create_task(creation_mode="separate", created_by=created_by)
        Order.objects.filter(pk__in=[order.pk for order in orders]).update(task=task)
        for order in orders:
            order.task = task
        return task, orders, failures
    except Exception:
        _delete_files_now(all_files)
        raise


def add_order_images(order: Order, uploads) -> list[OrderImage]:
    """Append images to an existing order after it was created.

    Always regenerates from the shared order number and assignments. Rolls back
    and cleans up when any upload fails, so the order keeps exactly the images it
    had before the request.
    """
    with transaction.atomic():
        start = (
            order.images.aggregate(max_position=Max("position"))["max_position"]
            or 0
        )
        if order.images.exists():
            start += 1

        created: list[OrderImage] = []
        created_files: list[str] = []
        try:
            for offset, upload in enumerate(uploads):
                image = OrderImage(
                    order=order,
                    position=start + offset,
                    original_filename=getattr(upload, "name", "") or "",
                )
                image.original_image.save(upload.name, upload, save=False)
                created_files.append(image.original_image.name)
                image.save()
                _generate_and_attach_order_image(order, image)
                created_files.append(image.generated_image.name)
                created.append(image)
        except Exception:
            _delete_files_now(created_files)
            raise

        _sync_legacy_image_fields(order)
        order.save(update_fields=["updated_at"])
        return created


def replace_order_image(order: Order, image: OrderImage, upload) -> OrderImage:
    """Replace one image's original and regenerate its card."""
    with transaction.atomic():
        old_files = [image.original_image.name, image.generated_image.name]
        image.original_image.save(upload.name, upload, save=False)
        image.original_filename = getattr(upload, "name", "") or ""
        image.generated_image = None
        image.save(update_fields=["original_image", "original_filename", "generated_image", "updated_at"])
        _generate_and_attach_order_image(order, image)
        _sync_legacy_image_fields(order)
        _delete_files_later(old_files)
    return image


def delete_order_image(order: Order, image: OrderImage) -> None:
    """Remove one image from an order, refusing to leave the order imageless."""
    with transaction.atomic():
        if order.images.count() <= 1:
            raise BusinessRuleError(
                {"images": "An order must keep at least one image."}
            )
        files = [image.original_image.name, image.generated_image.name]
        image.delete()
        # Keep the visible sequence contiguous after a removal.
        for position, remaining in enumerate(
            order.images.order_by("position", "created_at", "id")
        ):
            if remaining.position != position:
                remaining.position = position
                remaining.save(update_fields=["position", "updated_at"])
        _sync_legacy_image_fields(order)
        order.save(update_fields=["updated_at"])
        _delete_files_later(files)


@transaction.atomic
def assign_employee(*, order: Order, department: str, new_employee: User, assigned_by: User) -> Order:
    """Assign or reassign an employee to a department on an order.

    Completion credit is preserved with the employee who did the work: the
    status is never changed here, only the current assignee pointer.
    """
    resolve_assignee(new_employee.pk, department)

    if department == Department.CUTTING:
        current_field = "cutting_man"
    elif department == Department.OPERATOR:
        current_field = "operator"
    else:
        raise BusinessRuleError({"department": "Unknown department."})

    previous = getattr(order, current_field)
    if previous is not None and previous.pk == new_employee.pk:
        raise BusinessRuleError(
            {"employee": "This employee is already assigned to this department."}
        )

    # Immutable history first (previous + new), then current pointer.
    AssignmentHistory.objects.create(
        order=order,
        department=department,
        previous_employee=previous,
        new_employee=new_employee,
        assigned_by=assigned_by,
    )
    setattr(order, current_field, new_employee)
    order.save(update_fields=[current_field, "updated_at"])

    regenerate_order_images(order)
    return order


def create_order_safely(**kwargs) -> Order:
    """``create_order`` with a uniqueness race converted to a validation error.

    The serializer pre-checks the order number, but two concurrent requests can
    both pass that check. The database constraint then raises ``IntegrityError``,
    which used to surface as a 500; callers now get a clean field error.
    """
    try:
        return create_order(**kwargs)
    except IntegrityError:
        raise BusinessRuleError(
            {"order_number": "An order with this number already exists."}
        ) from None



def create_task_safely(**kwargs) -> Task:
    """``create_task`` with a uniqueness race converted to a validation error.

    The task number is generated and checked for uniqueness by the database.
    """
    try:
        return create_task(**kwargs)
    except IntegrityError:
        raise BusinessRuleError(
            {"task_number": "A task with this number already exists."}
        ) from None


def create_combined_order_safely(**kwargs) -> Order:
    """Same race handling as :func:`create_order_safely` for combined orders."""
    try:
        return create_combined_order(**kwargs)
    except IntegrityError:
        raise BusinessRuleError(
            {"order_number": "An order with this number already exists."}
        ) from None


def create_batch_orders_safely(**kwargs) -> tuple[Task | None, list[Order], list[dict]]:
    """``create_batch_orders`` with task-number races converted to a field error.

    Per-order duplicate numbers are already reported as item failures inside the
    service; only an unexpected Task uniqueness race reaches this wrapper.
    """
    try:
        return create_batch_orders(**kwargs)
    except IntegrityError:
        raise BusinessRuleError(
            {"task_number": "Failed to generate a unique Task number."}
        ) from None
