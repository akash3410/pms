"""Serializers for accounts, authentication, invitations and system settings."""
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from rest_framework import serializers
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts import auth as auth_services
from apps.accounts.models import (
    EmailConfiguration,
    Invitation,
    User,
    UserManager,  # noqa: F401  (kept importable for backwards compatibility)
)
from apps.accounts.role_compat import (
    active_department_codes,
    active_role_codes,
    legacy_role_code,
    legacy_role_name,
)
from apps.rbac.constants import SYSTEM_ROLE_CODES


class UserSerializer(serializers.ModelSerializer):
    """Read representation of a user/employee.

    ``role``/``role_display`` are deprecated, read-only compatibility values
    derived from live Dynamic Role assignments. They are never stored and never
    used for authorization. A user with no system role, several system roles, or
    only custom roles gets ``null`` (the documented representation).
    """

    role = serializers.SerializerMethodField()
    role_display = serializers.SerializerMethodField()
    roles = serializers.SerializerMethodField()
    departments = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "full_name",
            "employee_code",
            "role",
            "role_display",
            "roles",
            "departments",
            "email",
            "email_verified_at",
            "is_active",
            "date_joined",
        ]
        read_only_fields = fields

    def get_role(self, obj) -> str | None:
        return legacy_role_code(obj)

    def get_role_display(self, obj) -> str | None:
        return legacy_role_name(obj)

    def get_roles(self, obj) -> list[str]:
        return sorted(active_role_codes(obj))

    def get_departments(self, obj) -> list[str]:
        return sorted(active_department_codes(obj))


class EmployeeCreateSerializer(serializers.Serializer):
    """Admin input for creating an employee (validated in the service layer)."""

    username = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, min_length=8)
    full_name = serializers.CharField(max_length=150)
    employee_code = serializers.CharField(max_length=40)
    roles = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        default=list,
        help_text="Active Dynamic Role ids to assign. Supports multiple roles.",
    )
    role = serializers.ChoiceField(
        choices=[(code, code) for code in SYSTEM_ROLE_CODES],
        required=False,
        allow_null=True,
        write_only=True,
        help_text=(
            "Deprecated single-role adapter for old clients. Resolved to the "
            "matching Dynamic Role; ignored when `roles` is provided."
        ),
    )
    email = serializers.EmailField(required=False, allow_blank=True, default="")
    is_active = serializers.BooleanField(required=False, default=True)

    def validate_username(self, value: str) -> str:
        if User.objects.filter(username__iexact=value).exists():
            raise serializers.ValidationError("A user with this username already exists.")
        return value

    def validate_employee_code(self, value: str) -> str:
        value = value.strip().upper()
        if User.objects.filter(employee_code__iexact=value).exists():
            raise serializers.ValidationError("An employee with this code already exists.")
        return value

    def validate_email(self, value: str) -> str:
        value = (value or "").strip()
        if value and User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("A user with this email already exists.")
        return value


class EmployeeUpdateSerializer(serializers.ModelSerializer):
    """Admin-only partial update of an employee (never the password).

    ``roles`` is optional: when present it replaces the active Dynamic Role
    assignments (revocations preserve history). Omitting it leaves the role
    assignments untouched.
    """

    roles = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        write_only=True,
        help_text="Active Dynamic Role ids; when provided, replaces active roles.",
    )

    class Meta:
        model = User
        # ``is_active`` is deliberately excluded: deactivation/reactivation must go
        # through the guarded, audited actions (role revocation, last-superuser and
        # self-lockout checks), never a plain field write.
        fields = ["full_name", "employee_code", "email", "roles"]
        extra_kwargs = {
            field: {"required": False}
            for field in ["full_name", "employee_code", "email"]
        }

    def validate_employee_code(self, value: str) -> str:
        value = value.strip().upper()
        qs = User.objects.filter(employee_code__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("An employee with this code already exists.")
        return value

    def validate_email(self, value: str) -> str:
        value = (value or "").strip()
        qs = User.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if value and qs.exists():
            raise serializers.ValidationError("A user with this email already exists.")
        return value

    @transaction.atomic
    def update(self, instance, validated_data):
        roles = validated_data.pop("roles", None)
        email_changed = (
            "email" in validated_data
            and (validated_data["email"] or "").strip().lower()
            != (instance.email or "").strip().lower()
        )
        instance = super().update(instance, validated_data)
        if roles is not None:
            self._replace_roles(instance, roles)
        if email_changed and instance.email:
            instance.email_verified_at = None
            instance.requires_email_verification = True
            instance.save(
                update_fields=[
                    "email_verified_at",
                    "requires_email_verification",
                    "updated_at",
                ]
            )
        return instance

    def _replace_roles(self, instance, role_ids) -> None:
        from apps.rbac.access import get_access
        from apps.rbac.models import Role, UserRole

        request = self.context.get("request")
        actor = getattr(request, "user", None)
        if request is not None:
            access = get_access(request)
            if not (
                access.has_permission("users.manage_users")
                and access.has_scope("users.manage_users", "ALL")
            ):
                raise serializers.ValidationError(
                    {
                        "roles": (
                            "Changing an employee's role assignments requires "
                            "user-management permission."
                        )
                    }
                )

        wanted = {str(value) for value in role_ids}
        roles = {str(role.pk): role for role in Role.objects.filter(pk__in=wanted)}
        missing = sorted(wanted - set(roles))
        if missing:
            raise serializers.ValidationError(
                {"roles": "One or more selected roles do not exist."}
            )
        inactive = sorted(role.code for role in roles.values() if not role.is_active)
        if inactive:
            raise serializers.ValidationError(
                {"roles": f"Inactive roles cannot be assigned: {', '.join(inactive)}."}
            )

        from apps.rbac import services as rbac_services

        current = list(
            UserRole.objects.filter(user=instance, revoked_at__isnull=True).select_related(
                "role"
            )
        )
        for assignment in current:
            if str(assignment.role_id) not in wanted:
                rbac_services.revoke_role(actor, assignment, request=request)
        assigned = {str(assignment.role_id) for assignment in current}
        for role_id, role in roles.items():
            if role_id not in assigned:
                rbac_services.assign_role(actor, instance, role, request=request)


class ProfileSerializer(serializers.ModelSerializer):
    """Self-service profile read/update for the authenticated user."""

    role = serializers.SerializerMethodField()
    role_display = serializers.SerializerMethodField()
    roles = serializers.SerializerMethodField()
    departments = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "full_name",
            "employee_code",
            "role",
            "role_display",
            "roles",
            "departments",
            "email",
            "email_verified_at",
            "is_active",
            "date_joined",
        ]
        read_only_fields = [
            "id",
            "username",
            "employee_code",
            "role",
            "role_display",
            "roles",
            "departments",
            "email",
            "email_verified_at",
            "is_active",
            "date_joined",
        ]

    def get_role(self, obj) -> str | None:
        return legacy_role_code(obj)

    def get_role_display(self, obj) -> str | None:
        return legacy_role_name(obj)

    def get_roles(self, obj) -> list[str]:
        return sorted(active_role_codes(obj))

    def get_departments(self, obj) -> list[str]:
        return sorted(active_department_codes(obj))


class TokenPairSerializer(serializers.Serializer):
    """Email-or-username login.

    No authorization claims are embedded in the token: permissions are always
    resolved from the database per request, so a token cannot carry stale access.
    """

    email = serializers.CharField(required=False, allow_blank=True, write_only=True)
    username = serializers.CharField(required=False, allow_blank=True, write_only=True)
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        identifier = (attrs.get("email") or attrs.get("username") or "").strip()
        if not identifier:
            raise serializers.ValidationError(
                {"email": "Provide an email address (or username) and password."}
            )
        user = auth_services.authenticate_credentials(
            identifier,
            attrs["password"],
            request=self.context.get("request"),
        )
        refresh = RefreshToken.for_user(user)
        return {
            "refresh": str(refresh),
            "access": str(refresh.access_token),
            "user": UserSerializer(user).data,
        }


class LogoutSerializer(serializers.Serializer):
    refresh = serializers.CharField()


class ChangePasswordSerializer(serializers.Serializer):
    current_password = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True, min_length=8)

    def validate_new_password(self, value: str) -> str:
        try:
            validate_password(value, user=self.context.get("user"))
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages)) from None
        return value


class ForgotPasswordSerializer(serializers.Serializer):
    email = serializers.EmailField()


class ResetPasswordSerializer(serializers.Serializer):
    token = serializers.CharField()
    new_password = serializers.CharField(write_only=True, min_length=8)

    def validate_new_password(self, value: str) -> str:
        try:
            validate_password(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages)) from None
        return value


class VerifyEmailSerializer(serializers.Serializer):
    token = serializers.CharField()


class InvitationSerializer(serializers.ModelSerializer):
    roles = serializers.SerializerMethodField()
    created_by_label = serializers.SerializerMethodField()

    class Meta:
        model = Invitation
        fields = [
            "id",
            "email",
            "full_name",
            "employee_code",
            "user",
            "roles",
            "status",
            "expires_at",
            "accepted_at",
            "cancelled_at",
            "last_sent_at",
            "send_count",
            "created_by_label",
            "created_at",
        ]
        read_only_fields = fields

    def get_roles(self, obj) -> list:
        return [
            {"id": str(role.pk), "code": role.code, "name": role.name}
            for role in obj.roles.all()
        ]

    def get_created_by_label(self, obj) -> str:
        actor = obj.created_by
        if actor is None:
            return ""
        return getattr(actor, "employee_code", "") or getattr(actor, "username", "")


class InvitationCreateSerializer(serializers.Serializer):
    email = serializers.EmailField()
    full_name = serializers.CharField(required=False, allow_blank=True, default="")
    employee_code = serializers.CharField(
        required=False, allow_blank=True, default="", max_length=40
    )
    roles = serializers.ListField(
        child=serializers.UUIDField(), required=False, default=list
    )


class AcceptInvitationSerializer(serializers.Serializer):
    token = serializers.CharField()
    password = serializers.CharField(write_only=True, min_length=8)

    def validate_password(self, value: str) -> str:
        try:
            validate_password(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages)) from None
        return value


class EmailConfigurationSerializer(serializers.ModelSerializer):
    has_password = serializers.SerializerMethodField()
    smtp_password = serializers.CharField(
        write_only=True, required=False, allow_blank=True
    )

    class Meta:
        model = EmailConfiguration
        fields = [
            "host",
            "port",
            "username",
            "from_email",
            "use_tls",
            "use_ssl",
            "timeout",
            "is_active",
            "password_env_var",
            "has_password",
            "smtp_password",
        ]

    def get_has_password(self, obj) -> bool:
        import os

        return bool(os.environ.get(obj.password_env_var))

    def validate(self, attrs):
        if attrs.get("smtp_password"):
            raise serializers.ValidationError(
                {
                    "smtp_password": (
                        "SMTP credentials are never stored by the application. "
                        "Set the environment variable named in password_env_var "
                        "through your secret manager."
                    )
                }
            )
        attrs.pop("smtp_password", None)
        return super().validate(attrs)


class SystemSettingsSerializer(serializers.Serializer):
    invitation_expiry_hours = serializers.IntegerField(min_value=1, max_value=168)
    require_email_verification = serializers.BooleanField(required=False)


class EmailTestSerializer(serializers.Serializer):
    email = serializers.EmailField(required=False)


class InvitationSettingsSerializer(serializers.Serializer):
    """Business-level invitation configuration (Admin-grantable)."""

    invitation_expiry_hours = serializers.IntegerField(min_value=1, max_value=168)
