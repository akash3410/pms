"""Explicitly materialise recurring target periods.

Recurrence is already lazy (reading targets or recording a credit materialises
what is due), so this command is optional. It is useful for pre-warming a new
deployment or verifying the scheduler-independent path.
"""
from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.targets.services import materialize_all


class Command(BaseCommand):
    help = "Create any due daily/weekly target periods (idempotent)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--through",
            help="Materialise up to this ISO date (default: today, never future).",
        )

    def handle(self, *args, **options):
        through = None
        if options.get("through"):
            from datetime import date

            through = date.fromisoformat(options["through"])
        result = materialize_all(through_date=through)
        self.stdout.write(
            self.style.SUCCESS(
                f"Materialised {result['daily']} daily and {result['weekly']} "
                f"weekly periods through {through or timezone.localdate()}."
            )
        )
