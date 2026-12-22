# apps/formats/models.py
import hashlib
import json
import uuid

from django.db import models
from django.contrib.auth import get_user_model
from django.core.validators import RegexValidator
from apps.core.models import SoftDeleteModel

User = get_user_model()


class DocumentFormat(SoftDeleteModel):
    """Document number format definition"""

    RESET_PERIOD_CHOICES = [
        ('never', 'Hiçbir Zaman'),
        ('daily', 'Günlük'),
        ('weekly', 'Haftalık'),
        ('monthly', 'Aylık'),
        ('quarterly', 'Çeyreklik'),
        ('yearly', 'Yıllık'),
    ]

    STATUS_CHOICES = [
        ('draft', 'Taslak'),
        ('active', 'Aktif'),
        ('deprecated', 'Kullanım Dışı'),
        ('archived', 'Arşivlendi'),
    ]

    code = models.SlugField(
        max_length=50,
        unique=True,
        validators=[RegexValidator(r'^[A-Z0-9_]+$', 'Only uppercase letters, numbers, underscore')]
    )
    name = models.CharField(max_length=100)
    description = models.TextField(blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='draft')
    category = models.ForeignKey(
        'FormatCategory',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='formats'
    )

    # Segment configuration (JSON)
    segments_config = models.JSONField(
        default=list,
        help_text='List of segment configurations'
    )

    # Sequence settings
    sequence_reset_period = models.CharField(
        max_length=20,
        choices=RESET_PERIOD_CHOICES,
        default='never'
    )
    sequence_start = models.PositiveIntegerField(default=1)
    sequence_step = models.PositiveIntegerField(default=1)

    # Validation
    validation_regex = models.CharField(max_length=500, blank=True)
    example_output = models.CharField(max_length=200, blank=True)

    # Metadata
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        related_name='created_formats'
    )
    tags = models.JSONField(default=list)
    # New formats follow the manually positioned catalog in creation order.
    display_order = models.PositiveIntegerField(null=True, editable=False)

    class Meta:
        ordering = ['-created_at']
        verbose_name = 'Document Format'
        verbose_name_plural = 'Document Formats'

    def __str__(self):
        return f"{self.code} - {self.name}"

    def get_generator(self):
        from .engine.generator import DocumentNumberGenerator
        return DocumentNumberGenerator(self)

    @property
    def revision(self):
        """Identify the definition shown to an operator even if two saves share a timestamp."""
        definition = [
            self.code, self.name, self.segments_config, self.sequence_reset_period,
            self.sequence_start, self.sequence_step, self.validation_regex,
        ]
        return hashlib.sha256(json.dumps(definition, sort_keys=True).encode()).hexdigest()

    def generate_preview(self, context_data=None, user=None):
        return self.get_generator().preview(context_data, user=user)

    @property
    def total_generated(self):
        """Return generated document count without extra queries when annotated."""
        cached_count = getattr(self, '_total_generated', None)
        if cached_count is not None:
            return cached_count
        return self.generated_documents.count()

    @property
    def is_active(self):
        return self.status == 'active'


class FormatFavorite(models.Model):
    """The generated integer key records favorite order without modifying the format."""

    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name='format_favorites')
    format = models.ForeignKey(DocumentFormat, on_delete=models.CASCADE, related_name='favorites')

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['owner', 'format'], name='one_favorite_per_owner_format'),
        ]


class SegmentFavorite(models.Model):
    """The primary key preserves first-star-first order independently of format favorites."""

    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name='segment_favorites')
    segment_type = models.CharField(max_length=32)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['owner', 'segment_type'], name='one_favorite_per_owner_segment'),
        ]


class FormatCategory(models.Model):
    name = models.CharField(max_length=100)
    code = models.SlugField(max_length=50, unique=True)
    color = models.CharField(max_length=7, default='#1890ff')
    icon = models.CharField(max_length=50, default='document')
    order = models.PositiveIntegerField(default=0)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['order', 'name']
        verbose_name = 'Format Category'
        verbose_name_plural = 'Format Categories'

    def __str__(self):
        return self.name


class SavedList(models.Model):
    """A user's reusable choices. A format stores its own copy of the options."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(User, on_delete=models.CASCADE, related_name='saved_lists')
    name = models.CharField(max_length=100)
    normalized_name = models.CharField(max_length=300, editable=False)
    options = models.JSONField()
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['name', 'pk']
        constraints = [
            models.UniqueConstraint(fields=('owner', 'normalized_name'), name='unique_saved_list_name_per_owner'),
        ]


class FormatSequence(models.Model):
    """One counter per format, reset period and selected code combination."""
    format = models.ForeignKey(
        DocumentFormat,
        on_delete=models.CASCADE,
        related_name='sequences'
    )
    period_key = models.CharField(max_length=20)
    group_key = models.CharField(max_length=64, blank=True, default='')
    current_value = models.BigIntegerField(default=1)
    step = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = [('format', 'period_key', 'group_key')]
        verbose_name = 'Format Sequence'

    def __str__(self):
        return f"{self.format.code} [{self.period_key}]: {self.current_value}"


class FormatVersion(models.Model):
    """Immutable version history of formats"""
    format = models.ForeignKey(
        DocumentFormat,
        on_delete=models.CASCADE,
        related_name='versions'
    )
    version_number = models.PositiveIntegerField()
    segments_config = models.JSONField()
    changed_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True
    )
    change_note = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [('format', 'version_number')]
        ordering = ['-version_number']

    def __str__(self):
        return f"{self.format.code} v{self.version_number}"
