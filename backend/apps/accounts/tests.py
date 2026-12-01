"""Model tests for the accounts app."""
import pytest

from apps.accounts.models import User
from apps.rbac.models import UserRole


@pytest.mark.django_db
class TestUserModel:
    def test_user_has_no_legacy_role_field(self):
        assert not hasattr(User, "role")

    def test_creating_a_user_assigns_no_business_role(self, db):
        user = User.objects.create_user(
            username="plain",
            password="x",
            employee_code="PLN-001",
            full_name="Plain User",
        )
        assert not UserRole.objects.filter(user=user).exists()

    def test_employee_code_is_uppercased(self, db):
        user = User.objects.create_user(
            username="mixed",
            password="x",
            employee_code=" cut-009 ",
            full_name="Mixed Case",
        )
        assert user.employee_code == "CUT-009"

    def test_str(self, cutting_user):
        assert "Cutter One" in str(cutting_user)
        assert "CUT-001" in str(cutting_user)

    def test_employee_code_unique(self, db, cutting_user):
        from django.db import IntegrityError, transaction

        with pytest.raises(IntegrityError), transaction.atomic():
            User.objects.create_user(
                username="dup",
                password="x",
                employee_code="CUT-001",
                full_name="Dup",
            )

    def test_inactive_flag(self, operator_user):
        operator_user.is_active = False
        operator_user.save()
        operator_user.refresh_from_db()
        assert operator_user.is_active is False
