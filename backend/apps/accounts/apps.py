from django.apps import AppConfig


class AccountsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.accounts"
    label = "accounts"
    verbose_name = "Accounts"

    def ready(self) -> None:
        # No legacy role-mirroring signals: business roles are assigned only
        # through the Dynamic RBAC service layer (apps.rbac.services).
        return None
