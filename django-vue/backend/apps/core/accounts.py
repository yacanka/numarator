"""Interactive account management and one-time registration."""
import hashlib
import secrets
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as PasswordError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.crypto import salted_hmac
from django.utils.http import urlsafe_base64_encode
from drf_spectacular.utils import OpenApiParameter, extend_schema, extend_schema_view
from rest_framework import generics, serializers
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from .auth_urls import AuthSuccessSerializer, CurrentUserSerializer, enforce_csrf
from .maintenance import ApplicationAvailable
from .models import AccessRole, ArchivedAccount, Invitation, Role, UserRole
from .permissions import default_role

User = get_user_model()
INVALID_INVITATION = 'Davet bağlantısı geçersiz veya süresi dolmuş.'


class AccountSerializer(CurrentUserSerializer):
    class Meta(CurrentUserSerializer.Meta):
        fields = [*CurrentUserSerializer.Meta.fields, 'is_active', 'last_login']


class AccountUpdateSerializer(serializers.Serializer):
    role = serializers.SlugField(max_length=36, required=False)
    is_active = serializers.BooleanField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise ValidationError('Rol veya hesap durumu seçin.')
        return attrs


def require_role_access(actor, role):
    if role == Role.ADMIN and not actor.is_superuser:
        raise PermissionDenied('Yönetici rolünü yalnızca süper yönetici yönetebilir.')


def lock_role(actor, role):
    require_role_access(actor, role)
    if role != Role.ADMIN and not AccessRole.objects.select_for_update().filter(pk=role).exists():
        raise ValidationError('Rol bulunamadı. Listeyi yenileyin.')


@extend_schema_view(get=extend_schema(parameters=[OpenApiParameter('search', str)]))
class AccountList(generics.ListAPIView):
    permission_classes = [IsAdminUser]
    serializer_class = AccountSerializer
    queryset = User.objects.filter(account_archive__isnull=True).select_related('app_role').order_by('username', 'pk')

    def get_queryset(self):
        users = super().get_queryset()
        term = self.request.query_params.get('search', '').strip()
        if not term:
            return users
        return users.filter(
            Q(username__icontains=term) | Q(email__icontains=term) |
            Q(first_name__icontains=term) | Q(last_name__icontains=term)
        )


class AccountDetail(APIView):
    permission_classes = [IsAdminUser]

    def editable_account(self, request, pk):
        account = get_object_or_404(User.objects.select_for_update(), pk=pk)
        if ArchivedAccount.objects.filter(user=account).exists():
            raise NotFound('Kullanıcı bulunamadı.')
        if account.pk == request.user.pk or account.is_superuser:
            raise PermissionDenied('Bu hesap değiştirilemez.')
        if account.is_staff:
            require_role_access(request.user, Role.ADMIN)
        return account

    @extend_schema(responses={204: None})
    @transaction.atomic
    def delete(self, request, pk):
        """Remove interactive access without reassigning documents or private data."""
        account = self.editable_account(request, pk)
        account.is_active = False
        account.is_staff = False
        account.set_unusable_password()
        account.save(update_fields=['is_active', 'is_staff', 'password'])
        ArchivedAccount.objects.create(user=account)
        UserRole.objects.filter(user=account).delete()
        now = timezone.now()
        account.api_credentials.filter(revoked_at=None).update(revoked_at=now)
        Invitation.objects.filter(created_by=account, accepted_at=None, revoked_at=None).update(revoked_at=now)
        return Response(status=204)

    @extend_schema(request=AccountUpdateSerializer, responses=AccountSerializer)
    @transaction.atomic
    def patch(self, request, pk):
        account = self.editable_account(request, pk)
        serializer = AccountUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        was_staff = account.is_staff
        if 'role' in values:
            role = values['role']
            lock_role(request.user, role)
            account.is_staff = role == Role.ADMIN
            if account.is_staff:
                UserRole.objects.filter(user=account).delete()
            else:
                UserRole.objects.update_or_create(user=account, defaults={'role': role})
        account.is_active = values.get('is_active', account.is_active)
        account.save(update_fields=['is_active', 'is_staff'])
        if was_staff and (not account.is_staff or not account.is_active):
            Invitation.objects.filter(
                created_by=account, accepted_at=None, revoked_at=None,
            ).update(revoked_at=timezone.now())
        return Response({'success': True, 'data': AccountSerializer(account).data})


class InvitationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Invitation
        fields = ['id', 'email', 'role', 'created_at', 'expires_at', 'revoked_at', 'accepted_at']
        read_only_fields = fields


class InviteRequest(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    role = serializers.SlugField(max_length=36, default=default_role)

    def validate_email(self, value):
        email = value.lower()
        if User.objects.filter(account_archive__isnull=True, email__iexact=email).exists():
            raise ValidationError('Bu e-posta adresi zaten kayıtlı.')
        return email


class CreatedInvitation(InvitationSerializer):
    token = serializers.CharField(read_only=True)

    class Meta(InvitationSerializer.Meta):
        fields = [*InvitationSerializer.Meta.fields, 'token']


def token_digest(token):
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def invitation_token(invitation):
    """Reproduce a random UUID's secret only on the server. Store just its digest."""
    digest = salted_hmac('core.invitation.v1', invitation.pk.hex, algorithm='sha256').digest()
    return urlsafe_base64_encode(digest)


class InvitationList(generics.ListAPIView):
    permission_classes = [IsAdminUser]
    serializer_class = InvitationSerializer
    queryset = Invitation.objects.all()

    @extend_schema(request=InviteRequest, responses={201: CreatedInvitation})
    def post(self, request):
        serializer = InviteRequest(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        now = timezone.now()
        try:
            with transaction.atomic():
                lock_role(request.user, values['role'])
                Invitation.objects.filter(
                    email=values['email'], accepted_at=None, revoked_at=None, expires_at__lte=now,
                ).update(revoked_at=now)
                invitation = Invitation(**values, created_by=request.user, expires_at=now + timedelta(hours=48))
                token = invitation_token(invitation)
                invitation.token_hash = token_digest(token)
                invitation.save(force_insert=True)
        except IntegrityError:
            if not Invitation.objects.filter(email=values['email'], accepted_at=None, revoked_at=None).exists():
                raise
            raise ValidationError('Bu adres için bekleyen bir davet var.') from None
        data = {**InvitationSerializer(invitation).data, 'token': token}
        return Response({'success': True, 'data': data}, status=201, headers={'Cache-Control': 'no-store'})


class RevealInvitation(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(request=None, responses=CreatedInvitation)
    def post(self, request, pk):
        invitation = get_object_or_404(Invitation, pk=pk)
        require_role_access(request.user, invitation.role)
        if invitation.accepted_at or invitation.revoked_at or invitation.expires_at <= timezone.now():
            raise ValidationError(INVALID_INVITATION)
        token = invitation_token(invitation)
        if not secrets.compare_digest(token_digest(token), invitation.token_hash):
            raise ValidationError('Bu bağlantı tekrar gösterilemiyor. Daveti iptal edip yenisini oluşturun.')
        data = {**InvitationSerializer(invitation).data, 'token': token}
        return Response({'success': True, 'data': data}, headers={'Cache-Control': 'no-store'})


class RevokeInvitation(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(request=None, responses=AuthSuccessSerializer)
    def post(self, request, pk):
        invitation = get_object_or_404(Invitation, pk=pk)
        require_role_access(request.user, invitation.role)
        updated = Invitation.objects.filter(
            pk=pk, accepted_at=None, revoked_at=None, expires_at__gt=timezone.now(),
        ).update(revoked_at=timezone.now())
        if not updated:
            raise ValidationError('Davet artık beklemede değil.')
        return Response({'success': True})


class RegistrationSerializer(serializers.Serializer):
    token = serializers.CharField(write_only=True, max_length=100)
    username = serializers.CharField(max_length=150)
    first_name = serializers.CharField(max_length=150)
    last_name = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=1024)

    def validate_username(self, value):
        return User._meta.get_field('username').clean(User.normalize_username(value), None)


class RegistrationThrottle(AnonRateThrottle):
    scope = 'register'


class Register(APIView):
    authentication_classes = []
    permission_classes = [ApplicationAvailable]
    throttle_classes = [RegistrationThrottle]

    @extend_schema(request=RegistrationSerializer, responses={201: AuthSuccessSerializer})
    def post(self, request):
        enforce_csrf(request)
        serializer = RegistrationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        invitation = Invitation.objects.filter(
            token_hash=token_digest(values.pop('token')), accepted_at=None,
            revoked_at=None, expires_at__gt=timezone.now(),
        ).first()
        if not invitation:
            raise ValidationError(INVALID_INVITATION)
        password = values.pop('password')
        account = User(**values, email=invitation.email, is_staff=invitation.role == Role.ADMIN)
        try:
            validate_password(password, user=account)
        except PasswordError as error:
            raise ValidationError({'password': error.messages}) from error
        account.set_password(password)
        try:
            self.accept(invitation, account)
        except IntegrityError:
            if not User.objects.filter(username=account.username).exists():
                raise
            raise ValidationError('Bu kullanıcı adı zaten kayıtlı.') from None
        return Response({'success': True}, status=201, headers={'Cache-Control': 'no-store'})

    @staticmethod
    @transaction.atomic
    def accept(invitation, account):
        # Claim with a single conditional write even on SQLite, where row locks are unavailable.
        now = timezone.now()
        claimed = Invitation.objects.filter(
            pk=invitation.pk, role=invitation.role, revoked_at=None, accepted_at=None, expires_at__gt=now,
        ).update(accepted_at=now)
        if not claimed:
            raise ValidationError(INVALID_INVITATION)
        issuer = invitation.created_by
        if not issuer or not issuer.is_active or not issuer.is_staff:
            raise ValidationError(INVALID_INVITATION)
        require_role_access(issuer, invitation.role)
        if User.objects.filter(account_archive__isnull=True, email__iexact=account.email).exists():
            raise ValidationError('Bu e-posta adresi zaten kayıtlı.')
        account.save(force_insert=True)
        if not account.is_staff:
            UserRole.objects.create(user=account, role=invitation.role)
