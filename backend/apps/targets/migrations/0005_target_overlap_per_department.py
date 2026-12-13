"""Scope the target-overlap guard to a single department.

An employee may hold one configuration per department, so daily and weekly
periods for two different departments may legitimately cover the same dates.
Overlap is only ambiguous inside ``(employee, department, period_type)``;
``0002`` omitted ``department`` and therefore blocked the second department's
period. Recreate the exclusion constraint with the department included.

The old constraint made cross-department overlap impossible, so no existing row
can violate the new, narrower key.
"""
from django.db import migrations

NEW_CONSTRAINT_SQL = """
ALTER TABLE targets_employeetarget
    DROP CONSTRAINT IF EXISTS uniq_target_no_overlap;
ALTER TABLE targets_employeetarget
    ADD CONSTRAINT uniq_target_no_overlap
    EXCLUDE USING gist (
        employee_id WITH =,
        department WITH =,
        period_type WITH =,
        daterange(start_date, end_date, '[]') WITH &&
    );
"""

OLD_CONSTRAINT_SQL = """
ALTER TABLE targets_employeetarget
    DROP CONSTRAINT IF EXISTS uniq_target_no_overlap;
ALTER TABLE targets_employeetarget
    ADD CONSTRAINT uniq_target_no_overlap
    EXCLUDE USING gist (
        employee_id WITH =,
        period_type WITH =,
        daterange(start_date, end_date, '[]') WITH &&
    );
"""


class Migration(migrations.Migration):
    dependencies = [
        ("targets", "0004_holiday_targetconfiguration_and_more"),
    ]

    operations = [
        migrations.RunSQL(NEW_CONSTRAINT_SQL, reverse_sql=OLD_CONSTRAINT_SQL),
    ]
