"""Interactive application availability. Integration API keys have separate scopes."""
import uuid

from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.exceptions import APIException
from rest_framework.permissions import AllowAny, BasePermission, IsAdminUser
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from .models import MaintenanceSettings


class MaintenanceActive(APIException):
    status_code = 503

    def __init__(self, notice):
        super().__init__({'detail': notice['title'], 'maintenance': notice})


class MaintenanceConflict(APIException):
    status_code = 409
    default_detail = 'Bakım ayarı değişti. Ayarları yeniden yükleyin.'


def active_notice():
    return MaintenanceSettings.objects.filter(pk=1, enabled=True).values('title', 'description').first()


def check_availability(user):
    if not user.is_staff and (notice := active_notice()):
        raise MaintenanceActive(notice)


class ApplicationAvailable(BasePermission):
    def has_permission(self, request, view):
        check_availability(request.user)
        return True


class NoticeSerializer(serializers.Serializer):
    enabled = serializers.BooleanField(required=True)
    title = serializers.CharField(max_length=120, required=False, allow_blank=True)
    description = serializers.CharField(max_length=2000, required=False, allow_blank=True)


class SettingsSerializer(NoticeSerializer):
    version = serializers.CharField(max_length=32, allow_blank=True)

    def validate(self, attrs):
        if attrs['enabled'] and not (attrs.get('title') and attrs.get('description')):
            raise serializers.ValidationError('Başlık ve açıklama gereklidir.')
        return attrs


class StatusThrottle(AnonRateThrottle):
    # Polling must not consume the anonymous login/CSRF request budget.
    scope = 'maintenance'
    rate = '300/minute'


class MaintenanceStatus(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [StatusThrottle]

    @extend_schema(responses=NoticeSerializer)
    def get(self, request):
        notice = active_notice()
        return Response({'enabled': bool(notice), **(notice or {})}, headers={'Cache-Control': 'no-store'})


class MaintenanceAdmin(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(responses=SettingsSerializer)
    def get(self, request):
        current = MaintenanceSettings.objects.filter(pk=1).first() or MaintenanceSettings()
        return Response(SettingsSerializer(current).data, headers={'Cache-Control': 'no-store'})

    @extend_schema(request=SettingsSerializer, responses=SettingsSerializer)
    def put(self, request):
        serializer = SettingsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data.copy()
        version = values.pop('version')
        if not version:
            MaintenanceSettings.objects.get_or_create(pk=1)
        values['version'] = uuid.uuid4().hex
        if not MaintenanceSettings.objects.filter(pk=1, version=version).update(**values):
            raise MaintenanceConflict()
        return self.get(request)
