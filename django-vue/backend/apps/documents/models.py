# apps/documents/models.py
import uuid

from django.db import models, transaction
from django.contrib.auth import get_user_model

User = get_user_model()

SYSTEM_STATUSES = (
    ('active', 'Aktif', '#18a058'),
    ('used', 'Kullanıldı', '#2080f0'),
    ('cancelled', 'İptal Edildi', '#d03050'),
    ('expired', 'Süresi Doldu', '#f0a020'),
)
SYSTEM_CODES = frozenset(code for code, _, _ in SYSTEM_STATUSES)


class UnknownDocumentStatus(ValueError):
    """The requested custom status does not exist or was just removed."""


class DocumentStatus(models.Model):
    """The immutable code carries lifecycle semantics independently of the caption."""

    code = models.SlugField(primary_key=True, max_length=20)
    name = models.CharField(max_length=100, unique=True)
    color = models.CharField(max_length=7, default='#2080f0')
    order = models.PositiveIntegerField(default=0)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['order', 'name']

    @property
    def system(self):
        return self.code in SYSTEM_CODES

    def __str__(self):
        return self.name

    @classmethod
    @transaction.atomic
    def lock_custom_status(cls, code):
        """Serialize assignment to a custom status with its removal and transfer."""
        if not cls.objects.select_for_update().filter(pk=code).exists():
            raise UnknownDocumentStatus('Geçerli bir belge durumu seçin.')


class StatusReference(models.ForeignKey):
    """Keep document.status (and filters on it) as the existing string code."""

    def get_attname(self):
        return 'status'


class HistoricalImport(models.Model):
    """One committed upload. Retries are scoped to the importing administrator."""

    request_id = models.UUIDField()
    request_hash = models.CharField(max_length=64)
    imported_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, related_name='+')
    imported_by_username = models.CharField(max_length=150)
    imported_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['imported_by', 'request_id'], name='unique_historical_request_per_user'),
        ]


class GeneratedDocument(models.Model):
    """Revision 1 reserves a number. Only its current revision can have a successor."""

    # Kept for callers enumerating built-in codes. Labels come from the catalog.
    STATUS_CHOICES = [(code, name) for code, name, _ in SYSTEM_STATUSES]

    format = models.ForeignKey(
        'formats.DocumentFormat',
        on_delete=models.PROTECT,
        related_name='generated_documents'
    )
    document_number = models.CharField(max_length=200)
    revision_number = models.PositiveIntegerField(default=1)
    is_latest = models.BooleanField(default=True)
    document_name = models.CharField(max_length=200, blank=True)
    name_revision = models.PositiveIntegerField(default=0)
    sequence_value = models.BigIntegerField(null=True)
    historical_import = models.ForeignKey(HistoricalImport, null=True, on_delete=models.PROTECT)
    status_definition = StatusReference(
        DocumentStatus, default='active', db_index=False, related_name='documents', on_delete=models.PROTECT,
    )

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

    # One shared note. Its revision is independent of lifecycle changes.
    note = models.TextField(blank=True, max_length=2000)
    note_revision = models.PositiveIntegerField(default=0)
    note_updated_at = models.DateTimeField(null=True, blank=True)
    note_updated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, related_name='+')

    class Meta:
        ordering = ['-generated_at']
        verbose_name = 'Generated Document'
        verbose_name_plural = 'Generated Documents'
        constraints = [
            models.UniqueConstraint(fields=['document_number', 'revision_number'], name='unique_document_revision'),
            models.UniqueConstraint(fields=['document_number'], condition=models.Q(is_latest=True),
                                    name='unique_latest_document'),
            models.CheckConstraint(
                condition=(
                    models.Q(revision_number=1, historical_import__isnull=True, sequence_value__isnull=False)
                    | models.Q(revision_number=1, historical_import__isnull=False, sequence_value__isnull=True,
                               generated_by__isnull=True, source_credential__isnull=True)
                    # A new revision of an import is manual activity with no allocated sequence.
                    | models.Q(revision_number__gt=1, historical_import__isnull=True, source_credential__isnull=True)
                ),
                name='document_origin_matches_sequence',
            )
        ]
        indexes = [
            models.Index(
                fields=['format', 'generated_at'],
                name='documents_g_format_75a5e9_idx',
            ),
            models.Index(
                fields=['status_definition', 'generated_at'],
                name='documents_g_status_613c1e_idx',
            ),
            models.Index(
                fields=['document_number'],
                name='documents_g_documen_cfa8b0_idx',
            ),
        ]

    def __str__(self):
        return self.document_number

    @property
    def is_historical(self) -> bool:
        return self.historical_import_id is not None

    def get_status_display(self):
        return self.status_definition.name

    @transaction.atomic
    def create_revision(self, user):
        """Claim this head atomically and snapshot its number, name and lifecycle."""
        from apps.core.exceptions import RevisionConflict
        from django.utils import timezone

        if not self.is_latest or self.status == 'cancelled':
            raise RevisionConflict()
        # Match the custom-status transfer lock order before writing the document.
        if self.status not in SYSTEM_CODES:
            try:
                DocumentStatus.lock_custom_status(self.status)
            except UnknownDocumentStatus as error:
                raise RevisionConflict() from error
        claimed = GeneratedDocument.objects.filter(pk=self.pk, is_latest=True, status=self.status)
        if not claimed.update(is_latest=False):
            raise RevisionConflict()
        # The update holds the row lock. Include any rename that committed before it.
        current = GeneratedDocument.objects.defer('note').get(pk=self.pk)
        return GeneratedDocument.objects.create(
            document_number=current.document_number, revision_number=current.revision_number + 1,
            document_name=current.document_name, format=self.format, sequence_value=current.sequence_value,
            context_data=current.context_data, metadata=current.metadata, external_reference=current.external_reference,
            status=current.status, used_at=current.used_at, generated_by=user, generated_at=timezone.now(),
        )

    def cancel(self, reason='', user=None):
        """Cancel this document number and store an optional reason."""
        self.change_status('cancelled', reason=reason)

    def mark_used(self):
        """Mark this document number as used."""
        self.change_status('used')

    @classmethod
    def status_fields(cls, new_status, reason=''):
        """Build consistent lifecycle fields for single and bulk writes."""
        if new_status not in SYSTEM_CODES:
            DocumentStatus.lock_custom_status(new_status)
        from django.utils import timezone
        now = timezone.now()
        return {
            'status': new_status,
            'used_at': now if new_status == 'used' else None,
            'cancelled_at': now if new_status == 'cancelled' else None,
            'cancellation_reason': reason if new_status == 'cancelled' else '',
        }

    @transaction.atomic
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
