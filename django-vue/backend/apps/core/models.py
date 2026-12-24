# apps/core/models.py
import uuid
from django.conf import settings
from django.db import models


class TimeStampedModel(models.Model):
    """Abstract base model with timestamps"""
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class SoftDeleteManager(models.Manager):
    def get_queryset(self):
        return super().get_queryset().filter(is_deleted=False)


class SoftDeleteModel(TimeStampedModel):
    """Abstract model with soft delete"""
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)

    objects = SoftDeleteManager()
    all_objects = models.Manager()

    def delete(self, *args, **kwargs):
        from django.utils import timezone
        self.is_deleted = True
        self.deleted_at = timezone.now()
        self.save(update_fields=['is_deleted', 'deleted_at'])

    class Meta:
        abstract = True


class MaintenanceSettings(models.Model):
    """One application-wide notice. The first save claims the empty version."""
    enabled = models.BooleanField(default=False)
    title = models.CharField(max_length=120, blank=True)
    description = models.CharField(max_length=2000, blank=True)
    version = models.CharField(max_length=32, blank=True)


class Announcement(TimeStampedModel):
    """An administrator's notice. A new revision requires a fresh acknowledgement."""

    revision = models.UUIDField(default=uuid.uuid4)
    title = models.CharField(max_length=160)
    description = models.TextField(max_length=4000)
    kind = models.CharField(max_length=12)
    audience = models.CharField(max_length=12)
    roles = models.JSONField(default=list)
    users = models.JSONField(default=list)
    frequency = models.CharField(max_length=12)
    starts_at = models.DateTimeField(null=True)
    ends_at = models.DateTimeField(null=True)
    active = models.BooleanField()

    class Meta:
        ordering = ['-created_at', '-pk']


class AnnouncementReceipt(models.Model):
    """Keep only the version and time most recently acknowledged by this account."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    announcement = models.ForeignKey(Announcement, on_delete=models.CASCADE)
    revision = models.UUIDField()
    acknowledged_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'announcement'], name='one_announcement_receipt_per_user'),
        ]


class Feedback(TimeStampedModel):
    """Private submissions. Every management action must claim the current revision."""

    class Kind(models.TextChoices):
        REQUEST = 'request', 'İstek'
        COMPLAINT = 'complaint', 'Şikâyet'
        BUG = 'bug', 'Hata'
        SUGGESTION = 'suggestion', 'Öneri'

    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    revision = models.UUIDField(default=uuid.uuid4)
    kind = models.CharField(max_length=12, choices=Kind.choices)
    message = models.TextField(max_length=2000)
    read = models.BooleanField(default=False)

    class Meta:
        ordering = ['-created_at', '-pk']
        indexes = [
            models.Index(fields=['sender', '-created_at', '-id']),
            models.Index(fields=['-created_at', '-id']),
        ]


class FeedbackReply(TimeStampedModel):
    """The sender's notification lives on the reply and is deleted with it."""

    class Code(models.TextChoices):
        THANKS = 'thanks', 'Teşekkür'
        SEEN = 'seen', 'Görüldü'
        REVIEW = 'review', 'Değerlendirmeye alındı'
        RESOLVED = 'resolved', 'Sorun giderildi'
        DECLINED = 'declined', 'Uygun bulunmadı'

    feedback = models.ForeignKey(Feedback, on_delete=models.CASCADE, related_name='replies')
    code = models.CharField(max_length=12, choices=Code.choices)
    acknowledged = models.BooleanField(default=False)

    class Meta:
        ordering = ['created_at', 'pk']


class Role(models.TextChoices):
    """Initial role keys. Staff access remains independent of editable roles."""
    VIEWER = 'viewer', 'İzleyici'
    OPERATOR = 'operator', 'Operatör'
    FORMAT_MANAGER = 'format_manager', 'Format yöneticisi'
    ADMIN = 'admin', 'Yönetici'


class AccessRole(models.Model):
    code = models.SlugField(max_length=36, primary_key=True)
    name = models.CharField(max_length=80, unique=True)
    permissions = models.JSONField(default=list)
    is_default = models.BooleanField(default=False)

    class Meta:
        ordering = ['-is_default', 'name']
        constraints = [
            models.UniqueConstraint(
                fields=['is_default'], condition=models.Q(is_default=True), name='one_default_access_role',
            ),
        ]


class UserRole(models.Model):
    """Only non-staff privileges are stored here. Django owns staff access."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='app_role')
    role = models.SlugField(max_length=36, default=Role.VIEWER)


class ArchivedAccount(models.Model):
    """Reserve the original identity for history, distinct from a reversible suspension."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, primary_key=True, on_delete=models.CASCADE,
                               related_name='account_archive')
    archived_at = models.DateTimeField(auto_now_add=True)


class Invitation(TimeStampedModel):
    email = models.EmailField()
    role = models.SlugField(max_length=36, default=Role.VIEWER)
    token_hash = models.CharField(max_length=64, unique=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    expires_at = models.DateTimeField()
    accepted_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at', '-pk']
        constraints = [
            models.UniqueConstraint(
                fields=['email'], condition=models.Q(accepted_at=None, revoked_at=None),
                name='one_pending_invitation_per_email',
            ),
        ]
