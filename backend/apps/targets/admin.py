from django.contrib import admin

from apps.targets.models import (
    CompletionCredit,
    EmployeeTarget,
    Holiday,
    TargetConfiguration,
    TargetConfigurationRevision,
)


@admin.register(TargetConfiguration)
class TargetConfigurationAdmin(admin.ModelAdmin):
    list_display = (
        "employee",
        "department",
        "status",
        "daily_target",
        "weekly_target",
        "daily_periods_from",
        "weekly_periods_from",
    )
    list_filter = ("status", "department")
    search_fields = ("employee__full_name", "employee__employee_code")
    readonly_fields = ("created_at", "updated_at")


@admin.register(TargetConfigurationRevision)
class TargetConfigurationRevisionAdmin(admin.ModelAdmin):
    list_display = ("configuration", "period_type", "target_count", "effective_from")
    list_filter = ("period_type",)
    search_fields = ("configuration__employee__full_name",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        # Effective-dated history is append-only; corrections go through the
        # configuration workflow so they are audited.
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(Holiday)
class HolidayAdmin(admin.ModelAdmin):
    list_display = ("date", "name", "holiday_type", "is_cancelled")
    list_filter = ("holiday_type", "is_cancelled")
    search_fields = ("name",)
    readonly_fields = ("created_at", "updated_at", "cancelled_at", "cancelled_by")


@admin.register(EmployeeTarget)
class EmployeeTargetAdmin(admin.ModelAdmin):
    list_display = (
        "employee",
        "department",
        "period_type",
        "start_date",
        "end_date",
        "target_count",
        "base_target",
        "adjusted_target",
    )
    list_filter = ("period_type", "department")
    search_fields = ("employee__full_name", "employee__employee_code")
    readonly_fields = ("configuration", "base_target", "adjusted_target", "working_days")

    def has_delete_permission(self, request, obj=None):
        # A target that has earned completion credits is historical attribution
        # data and must never be deleted.
        if obj is not None and obj.credits.exists():
            return False
        if obj is not None and obj.configuration_id is not None:
            return False
        return super().has_delete_permission(request, obj)


@admin.register(CompletionCredit)
class CompletionCreditAdmin(admin.ModelAdmin):
    list_display = (
        "employee",
        "order",
        "department",
        "credit_date",
        "target",
        "is_reversed",
    )
    list_filter = ("department", "credit_date", "is_reversed")
    readonly_fields = ("created_at", "updated_at")

    def has_change_permission(self, request, obj=None):
        return False

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
