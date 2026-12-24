"""Editable application roles cannot grant Django staff or integration privileges."""
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import Count
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.views import APIView

from .codes import GRANTS, REQUIRES
from .models import AccessRole, Invitation, UserRole


def normalized_name(name):
    # Treat dotted Turkish İ and i as the same letter.
    return ' '.join(name.casefold().replace('\u0307', '').split())


class RoleSerializer(serializers.ModelSerializer):
    permissions = serializers.ListField(child=serializers.ChoiceField(choices=tuple(GRANTS)))

    class Meta:
        model = AccessRole
        fields = ['code', 'name', 'permissions', 'is_default']
        read_only_fields = ['code', 'is_default']

    def validate_name(self, value):
        normalized = normalized_name(value)
        names = AccessRole.objects.exclude(pk=self.instance.pk) if self.instance else AccessRole.objects
        reserved = ['admin', 'superuser', 'yönetici', 'süper yönetici']
        if normalized in reserved or any(
            normalized_name(name) == normalized for name in names.values_list('name', flat=True)
        ):
            raise ValidationError('Bu rol adı zaten kullanılıyor veya korumalı.')
        return value

    def validate_permissions(self, value):
        for code in value:
            missing = [GRANTS[key] for key in REQUIRES.get(code, []) if key not in value]
            if missing:
                raise ValidationError(f'{GRANTS[code]} için {", ".join(missing)} izni gereklidir.')
        return sorted(set(value))


class RoleSummarySerializer(RoleSerializer):
    user_count = serializers.IntegerField(read_only=True)
    invite_count = serializers.IntegerField(read_only=True)

    class Meta(RoleSerializer.Meta):
        fields = [*RoleSerializer.Meta.fields, 'user_count', 'invite_count']


class RoleCatalogSerializer(serializers.Serializer):
    roles = RoleSummarySerializer(many=True)
    grants = serializers.DictField(child=serializers.CharField())
    requires = serializers.DictField(child=serializers.ListField(child=serializers.CharField()))


def pending_invitations():
    return Invitation.objects.filter(accepted_at=None, revoked_at=None, expires_at__gt=timezone.now())


def save_role(data, role=None):
    serializer = RoleSerializer(role, data=data, partial=role is not None)
    serializer.is_valid(raise_exception=True)
    try:
        with transaction.atomic():
            serializer.save(code=role.pk if role else uuid4().hex)
    except IntegrityError:
        if not AccessRole.objects.filter(name=serializer.validated_data.get('name')).exists():
            raise
        raise ValidationError('Bu rol adı zaten kullanılıyor.') from None
    return Response({'success': True, 'data': serializer.data}, status=200 if role else 201)


class RoleList(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(responses=RoleCatalogSerializer)
    def get(self, request):
        users = get_user_model().objects.filter(is_staff=False, account_archive__isnull=True)
        user_counts = dict(users.values_list('app_role__role').annotate(total=Count('pk')).order_by())
        invites = dict(pending_invitations().values_list('role').annotate(total=Count('pk')).order_by())
        roles = list(AccessRole.objects.all())
        for role in roles:
            role.user_count = user_counts.get(role.pk, 0)
            if role.is_default:
                role.user_count += user_counts.get(None, 0)
            role.invite_count = invites.get(role.pk, 0)
        return Response({'success': True, 'data': {
            'roles': RoleSummarySerializer(roles, many=True).data, 'grants': GRANTS, 'requires': REQUIRES,
        }})

    @extend_schema(request=RoleSerializer, responses={201: RoleSerializer})
    def post(self, request):
        return save_role(request.data)


class RoleDetail(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(request=RoleSerializer, responses=RoleSerializer)
    @transaction.atomic
    def patch(self, request, code):
        role = get_object_or_404(AccessRole.objects.select_for_update(), pk=code)
        return save_role(request.data, role)

    @extend_schema(parameters=[OpenApiParameter('replacement', str)], responses={204: None})
    @transaction.atomic
    def delete(self, request, code):
        # Lock in a stable order before moving any user or pending invitation.
        replacement = request.query_params.get('replacement')
        roles = {r.pk: r for r in AccessRole.objects.select_for_update().order_by('pk')}
        if code not in roles:
            raise serializers.ValidationError('Bu rol kaldırılamaz.')
        role = roles[code]
        if replacement and (replacement not in roles or replacement == code):
            raise ValidationError('Geçerli bir hedef rol seçin.')
        assignments = UserRole.objects.filter(role=code)
        invitations = pending_invitations().filter(role=code)
        if not replacement and (role.is_default or invitations.exists() or assignments.exists()):
            raise ValidationError('Bu rolün kullanıcı ve davetleri için hedef rol seçin.')
        if replacement:
            # A concurrent registration may have claimed the invitation. Move
            # invitations first so any newly created assignment is also moved.
            invitations.update(role=replacement)
            assignments.update(role=replacement)
        role.delete()
        if role.is_default:
            AccessRole.objects.filter(pk=replacement).update(is_default=True)
        return Response(status=204)
