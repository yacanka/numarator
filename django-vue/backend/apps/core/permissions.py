"""Role grants for interactive users. Private integrations use separate scopes."""
from rest_framework.permissions import BasePermission, SAFE_METHODS

from .codes import GRANTS
from .models import AccessRole, Role


def seed_roles(sender, using, apps=None, **kwargs):
    """Bootstrap an empty installation only. Never reinstate a removed role."""
    try:
        model = apps.get_model('core', 'AccessRole') if apps else AccessRole
    except LookupError:  # Downgrading the schema to before role management.
        return
    roles = model.objects.using(using)
    if roles.exists():
        return
    viewer = ['dashboard.view', 'documents.view', 'formats.view', 'categories.view']
    operator = viewer + ['numbers.generate', 'numbers.status', 'numbers.cancel', 'documents.export',
                         'files.view', 'files.download', 'files.upload']
    roles.bulk_create([
        model(code=key, name=key.label, is_default=key == Role.VIEWER, permissions=grants)
        for key, grants in ((Role.VIEWER, viewer), (Role.OPERATOR, operator), (Role.FORMAT_MANAGER, list(GRANTS)))
    ])


def default_role():
    return AccessRole.objects.get(is_default=True).code


def user_role(user):
    if user.is_staff:
        return Role.ADMIN
    return getattr(getattr(user, 'app_role', None), 'role', None) or default_role()


def has_any_permission(user, *codes):
    allowed = set(codes).intersection(GRANTS)
    if not user.is_authenticated or not user.is_active or not allowed:
        return False
    if user.is_staff:
        return True
    grants = AccessRole.objects.filter(pk=user_role(user)).values_list('permissions', flat=True).first()
    return bool(allowed.intersection(grants or []))


def has_permission(user, code):
    return has_any_permission(user, code)


class SavedListAccess(BasePermission):
    def has_permission(self, request, view):
        return has_any_permission(request.user, 'formats.create', 'formats.edit')


class DocumentStatusAccess(BasePermission):
    def has_permission(self, request, view):
        if request.method in SAFE_METHODS:
            return has_any_permission(
                request.user, 'categories.view', 'documents.view', 'dashboard.view', 'numbers.generate'
            )
        return has_permission(request.user, 'categories.manage')


class NumberAccess(BasePermission):
    def has_permission(self, request, view):
        action = view.action
        if action == 'recent':
            return has_permission(request.user, 'dashboard.view') and has_permission(request.user, 'documents.view')
        if action in ('update_note', 'update_name'):
            return has_permission(request.user, 'documents.view') and has_permission(request.user, 'numbers.status')
        if action == 'revise':
            return has_permission(request.user, 'documents.view') and has_permission(request.user, 'numbers.generate')
        if action == 'attachments':
            grant = 'files.view' if request.method in SAFE_METHODS else 'files.upload'
        elif action in ('bulk_status', 'update_status'):
            target = request.data.get('status') if isinstance(request.data, dict) else None
            grant = 'numbers.cancel' if target == 'cancelled' else 'numbers.status'
        else:
            grant = {
                'stats': 'dashboard.view', 'export': 'documents.export',
                'download_attachment': 'files.download', 'cancel': 'numbers.cancel',
                'mark_used': 'numbers.status',
            }.get(action, 'documents.view' if request.method in SAFE_METHODS else None)
        return has_permission(request.user, grant)


class FormatAccess(BasePermission):
    def has_permission(self, request, view):
        if view.basename == 'category':
            grant = 'categories.view' if request.method in SAFE_METHODS else 'categories.manage'
            return has_permission(request.user, grant)
        if view.action == 'favorite' or (view.action == 'list' and request.query_params.get('production') == '1'):
            return has_permission(request.user, 'formats.view') and has_permission(request.user, 'numbers.generate')
        grant = {
            'stats': 'dashboard.view', 'generate': 'numbers.generate',
            'create': 'formats.create', 'duplicate': 'formats.create',
            'update': 'formats.edit', 'partial_update': 'formats.edit', 'reorder': 'formats.edit',
            'activate': 'formats.activate', 'deactivate': 'formats.activate',
            'destroy': 'formats.delete',
        }.get(view.action, 'formats.view' if request.method in SAFE_METHODS else None)
        if not has_permission(request.user, grant):
            return False
        if view.action in ('create', 'update', 'partial_update') and isinstance(request.data, dict):
            if 'status' in request.data and not (view.action == 'create' and request.data['status'] == 'draft'):
                return has_permission(request.user, 'formats.activate')
        return True
