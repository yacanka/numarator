# apps/documents/models.py
import uuid

from django.db import models
from django.contrib.auth import get_user_model

User = get_user_model()


class GeneratedDocument(models.Model):
    """Record of every generated document number"""

    STATUS_CHOICES = [
        ('active', 'Aktif'),
        ('cancelled', 'İptal Edildi'),
        ('used', 'Kullanıldı'),
        ('expired', 'Süresi Doldu'),
    ]

    format = models.ForeignKey(
        'formats.DocumentFormat',
        on_delete=models.PROTECT,
        related_name='generated_documents'
    )
    document_number = models.CharField(max_length=200, unique=True, db_index=True)
    sequence_value = models.BigIntegerField()
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='active')

    # Context and metadata
    context_data = models.JSONField(default=dict)
    metadata = models.JSONField(default=dict)
    external_reference = models.CharField(max_length=200, blank=True, db_index=True)

    # Generation info
    generated_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='generated_documents'
    )
    source_credential = models.ForeignKey(
        'integrations.ApiCredential',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='generated_documents',
    )
    generated_at = models.DateTimeField()

    # Usage tracking
    used_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancellation_reason = models.TextField(blank=True)

    class Meta:
        ordering = ['-generated_at']
        verbose_name = 'Generated Document'
        verbose_name_plural = 'Generated Documents'
        indexes = [
            models.Index(
                fields=['format', 'generated_at'],
                name='documents_g_format_75a5e9_idx',
            ),
            models.Index(
                fields=['status', 'generated_at'],
                name='documents_g_status_613c1e_idx',
            ),
            models.Index(
                fields=['document_number'],
                name='documents_g_documen_cfa8b0_idx',
            ),
        ]

    def __str__(self):
        return self.document_number

    def cancel(self, reason='', user=None):
        """Cancel this document number and store an optional reason."""
        self.change_status('cancelled', reason=reason)

    def mark_used(self):
        """Mark this document number as used."""
        self.change_status('used')

    @classmethod
    def status_fields(cls, new_status, reason=''):
        """Build consistent lifecycle fields for single and bulk writes."""
        if new_status not in dict(cls.STATUS_CHOICES):
            raise ValueError(f'Unsupported document status: {new_status}')
        from django.utils import timezone
        now = timezone.now()
        return {
            'status': new_status,
            'used_at': now if new_status == 'used' else None,
            'cancelled_at': now if new_status == 'cancelled' else None,
            'cancellation_reason': reason if new_status == 'cancelled' else '',
        }

    def change_status(self, new_status, reason='', *, expected_status=None):
        """Change lifecycle status while keeping audit timestamps consistent."""
        fields = self.status_fields(new_status, reason)
        previous = self.status if expected_status is None else expected_status
        if not GeneratedDocument.objects.filter(pk=self.pk, status=previous).update(**fields):
            from apps.core.exceptions import StatusConflict
            raise StatusConflict()
        for field, value in fields.items():
            setattr(self, field, value)

    @property
    def is_valid(self):
        return self.status == 'active'


class DocumentAttachment(models.Model):
    """Private storage paths are fixed at upload and never exposed via the API."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    document = models.ForeignKey(GeneratedDocument, related_name='attachments', on_delete=models.PROTECT)
    original_name = models.CharField(max_length=255)
    relative_path = models.CharField(max_length=512, unique=True)
    size = models.PositiveIntegerField()
    uploaded_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True)
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-uploaded_at', '-pk']
