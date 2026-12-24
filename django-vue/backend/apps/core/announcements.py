"""Targeted notices. Reading or dismissing a slide does not acknowledge it."""
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Exists, OuterRef, Q
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .maintenance import ApplicationAvailable
from .models import AccessRole, Announcement, AnnouncementReceipt, Role
from .permissions import user_role

LOCAL_ZONE = ZoneInfo('Europe/Istanbul')
PRIVATE = {'Cache-Control': 'private, no-store'}


class AnnouncementConflict(APIException):
    status_code = 409
    default_detail = 'Duyurular değişti. Lütfen yeniden yükleyin.'


class AnnouncementInput(serializers.ModelSerializer):
    kind = serializers.ChoiceField(choices=['info', 'success', 'warning', 'error'])
    audience = serializers.ChoiceField(choices=['all', 'roles', 'users'])
    roles = serializers.ListField(child=serializers.SlugField(max_length=36))
    users = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=2**63 - 1))
    frequency = serializers.ChoiceField(choices=['once', 'daily', 'always'])
    starts_at = serializers.DateTimeField(allow_null=True, default_timezone=LOCAL_ZONE)
    ends_at = serializers.DateTimeField(allow_null=True, default_timezone=LOCAL_ZONE)

    class Meta:
        model = Announcement
        fields = ['title', 'description', 'kind', 'audience', 'roles', 'users', 'frequency',
                  'starts_at', 'ends_at', 'active']

    def validate_active(self, value):
        if type(self.initial_data.get('active')) is not bool:
            raise serializers.ValidationError('Geçersiz etkinlik durumu.')
        return value

    def validate(self, attrs):
        if attrs['starts_at'] and attrs['ends_at'] and attrs['starts_at'] >= attrs['ends_at']:
            raise serializers.ValidationError('Bitiş zamanı başlangıçtan sonra olmalıdır.')
        audience = attrs['audience']
        for field in ('roles', 'users'):
            attrs[field] = list(dict.fromkeys(attrs[field])) if field == audience else []
        if audience != 'all' and not attrs[audience]:
            raise serializers.ValidationError('En az bir hedef seçin.')
        # An administrator must still be able to retire a notice after a target was deleted.
        if attrs['active'] and audience == 'roles':
            codes = set(attrs['roles']) - {Role.ADMIN}
            if AccessRole.objects.filter(pk__in=codes).count() != len(codes):
                raise serializers.ValidationError('Seçilen rollerden biri bulunamadı.')
        if attrs['active'] and audience == 'users':
            ids = attrs['users']
            if get_user_model().objects.filter(pk__in=ids, account_archive__isnull=True).count() != len(ids):
                raise serializers.ValidationError('Seçilen kullanıcılardan biri bulunamadı.')
        return attrs


class AnnouncementUpdate(AnnouncementInput):
    revision = serializers.UUIDField()

    class Meta(AnnouncementInput.Meta):
        fields = [*AnnouncementInput.Meta.fields, 'revision']


class AnnouncementSerializer(AnnouncementUpdate):
    class Meta(AnnouncementUpdate.Meta):
        fields = ['id', *AnnouncementUpdate.Meta.fields]


class AnnouncementSlide(serializers.ModelSerializer):
    class Meta:
        model = Announcement
        fields = ['id', 'revision', 'title', 'description', 'kind']


class ReceiptSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    revision = serializers.UUIDField()


class AcknowledgeSerializer(serializers.Serializer):
    receipts = ReceiptSerializer(many=True, allow_empty=False)

    def validate_receipts(self, value):
        if len({item['id'] for item in value}) != len(value):
            raise serializers.ValidationError('Aynı duyuru birden fazla kez gönderilemez.')
        return value


class AnnouncementList(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(responses=AnnouncementSerializer(many=True))
    def get(self, request):
        return Response(AnnouncementSerializer(Announcement.objects.all(), many=True).data, headers=PRIVATE)

    @extend_schema(request=AnnouncementInput, responses={201: AnnouncementSerializer})
    def post(self, request):
        serializer = AnnouncementInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(AnnouncementSerializer(serializer.save()).data, status=201, headers=PRIVATE)


class AnnouncementDetail(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(request=AnnouncementUpdate, responses=AnnouncementSerializer)
    @transaction.atomic
    def put(self, request, pk):
        serializer = AnnouncementUpdate(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data.copy()
        expected = values.pop('revision')
        changed = Announcement.objects.filter(pk=pk, revision=expected).update(
            **values, revision=uuid4(), updated_at=timezone.now(),
        )
        if not changed:
            if not Announcement.objects.filter(pk=pk).exists():
                raise NotFound('Duyuru bulunamadı.')
            raise AnnouncementConflict()
        return Response(AnnouncementSerializer(Announcement.objects.get(pk=pk)).data, headers=PRIVATE)


def active_notices(now):
    return Announcement.objects.filter(
        Q(starts_at=None) | Q(starts_at__lte=now),
        Q(ends_at=None) | Q(ends_at__gt=now),
        active=True,
    )


def targeted(notices, user):
    # SQLite does not support JSON array containment. Resolve the role once per request.
    role = user_role(user)
    for notice in notices:
        if notice.audience == 'all' or (notice.audience == 'roles' and role in notice.roles):
            yield notice
        elif notice.audience == 'users' and user.pk in notice.users:
            yield notice


class PendingAnnouncements(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable]

    @extend_schema(responses=AnnouncementSlide(many=True))
    def get(self, request):
        now = timezone.now()
        midnight = now.astimezone(LOCAL_ZONE).replace(hour=0, minute=0, second=0, microsecond=0)
        read = AnnouncementReceipt.objects.filter(
            user=request.user, announcement=OuterRef('pk'), revision=OuterRef('revision'),
        )
        notices = active_notices(now).filter(
            Q(frequency='always')
            | (Q(frequency='once') & ~Exists(read))
            | (Q(frequency='daily') & ~Exists(read.filter(acknowledged_at__gte=midnight)))
        )
        slides = AnnouncementSlide(targeted(notices, request.user), many=True).data
        return Response(slides, headers=PRIVATE)


class AcknowledgeAnnouncements(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable]

    @extend_schema(request=AcknowledgeSerializer, responses={204: None})
    @transaction.atomic
    def post(self, request):
        serializer = AcknowledgeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        expected = {row['id']: row['revision'] for row in serializer.validated_data['receipts']}
        now = timezone.now()
        # Lock in a stable order so overlapping acknowledgements and edits cannot interleave.
        rows = active_notices(now).filter(pk__in=expected).select_for_update().order_by('pk')
        current = {notice.pk: notice.revision for notice in targeted(rows, request.user)}
        if current != expected:
            raise AnnouncementConflict()
        AnnouncementReceipt.objects.bulk_create([
            AnnouncementReceipt(user=request.user, announcement_id=pk, revision=revision, acknowledged_at=now)
            for pk, revision in current.items()
        ], update_conflicts=True, unique_fields=['user', 'announcement'],
            update_fields=['revision', 'acknowledged_at'])
        return Response(status=204)
