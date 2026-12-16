"""Read-only diagnostic: days where a daily target period was never created.

Before the completion-credit fix, the first completion of a new day could write
only its weekly credit and permanently lose the daily one. That happens when no
daily period exists for the day.

This command **never writes**. It lists the dates on which an active recurring
configuration should have a daily period but none exists, together with the
number of department completions recorded on that date, so an administrator can
decide whether an authorized, audited reconciliation is required.
"""
from datetime import date, timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.production.models import ProductionStatusHistory
from apps.targets.models import (
    EmployeeTarget,
    TargetConfiguration,
    TargetConfigurationRevision,
    TargetStatus,
)
from common.enums import PeriodType, ProductionStatus


class Command(BaseCommand):
    help = "List dates with a missing daily target period (read-only)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--since",
            type=date.fromisoformat,
            default=None,
            help="First date to inspect (YYYY-MM-DD). Default: 30 days ago.",
        )
        parser.add_argument(
            "--through",
            type=date.fromisoformat,
            default=None,
            help="Last date to inspect (YYYY-MM-DD). Default: today.",
        )
        parser.add_argument(
            "--limit",
            type=int,
            default=50,
            help="Maximum number of days to print per configuration.",
        )

    def handle(self, *args, **options):
        today = timezone.localdate()
        through = min(options["through"] or today, today)
        since = options["since"] or (through - timedelta(days=30))
        if since > through:
            self.stderr.write("--since must not be after --through.")
            return

        configurations = (
            TargetConfiguration.objects.filter(status=TargetStatus.ACTIVE)
            .select_related("employee")
            .order_by("employee__employee_code")
        )

        findings = 0
        for configuration in configurations:
            first_revision = (
                TargetConfigurationRevision.objects.filter(
                    configuration=configuration, period_type=PeriodType.DAILY
                )
                .order_by("effective_from")
                .values_list("effective_from", flat=True)
                .first()
            )
            if first_revision is None:
                continue
            start = max(configuration.daily_periods_from, first_revision, since)
            if start > through:
                continue

            existing = set(
                EmployeeTarget.objects.filter(
                    configuration=configuration,
                    period_type=PeriodType.DAILY,
                    start_date__range=(start, through),
                ).values_list("start_date", flat=True)
            )
            owners = set(
                EmployeeTarget.objects.filter(
                    employee_id=configuration.employee_id,
                    department=configuration.department,
                    period_type=PeriodType.DAILY,
                    start_date__range=(start, through),
                )
                .exclude(configuration=configuration)
                .values_list("start_date", flat=True)
            )

            missing = [
                day
                for day in (
                    start + timedelta(days=offset)
                    for offset in range((through - start).days + 1)
                )
                if day not in existing and day not in owners
            ]
            if not missing:
                continue

            findings += len(missing)
            self.stdout.write(
                self.style.WARNING(
                    f"{configuration.employee.employee_code} "
                    f"{configuration.employee.full_name} "
                    f"({configuration.department}) — {len(missing)} day(s) "
                    f"without a daily period"
                )
            )
            for day in missing[: options["limit"]]:
                completions = ProductionStatusHistory.objects.filter(
                    department=configuration.department,
                    new_status=ProductionStatus.COMPLETED,
                    created_at__date=day,
                ).count()
                self.stdout.write(
                    f"  {day.isoformat()}  department completions: {completions}"
                )

        if findings == 0:
            self.stdout.write(
                self.style.SUCCESS(
                    f"No missing daily periods between {since} and {through}."
                )
            )
        else:
            self.stdout.write(
                self.style.WARNING(
                    f"{findings} candidate day(s) found. No data was changed. "
                    "Correcting credits requires an authorized, audited "
                    "reconciliation."
                )
            )
