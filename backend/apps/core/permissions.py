"""Roles for interactive users. Private integrations use their own API scopes."""
from rest_framework.permissions import BasePermission, SAFE_METHODS

from .models import Role


def user_role(user):
    if user.is_staff:
        return Role.ADMIN
    return getattr(getattr(user, 'app_role', None), 'role', Role.VIEWER)


class NumberAccess(BasePermission):
    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS:
            return True
        return user_role(request.user) in (Role.OPERATOR, Role.FORMAT_MANAGER, Role.ADMIN)


class FormatAccess(NumberAccess):
    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        if request.method in SAFE_METHODS or view.action == 'generate':
            return True
        return user_role(request.user) in (Role.FORMAT_MANAGER, Role.ADMIN)
