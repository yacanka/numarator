# apps/documents/serializers.py
from secrets import token_hex

from rest_framework import serializers
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema_field
from apps.core.catalog import DeleteRevision, normalized_name
from .models import DocumentAttachment, DocumentStatus, GeneratedDocument


class DocumentStatusSerializer(serializers.ModelSerializer):
    color = serializers.RegexField(r'^#[0-9a-fA-F]{6}\Z', required=False)
    order = serializers.IntegerField(min_value=0, max_value=2**31 - 1, required=False)
    system = serializers.BooleanField(read_only=True)
    document_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = DocumentStatus
        fields = ['code', 'name', 'color', 'order', 'system', 'revision', 'document_count']
        read_only_fields = ['code']

    def validate_name(self, value):
        candidates = DocumentStatus.objects.all()
        if self.instance:
            candidates = candidates.exclude(pk=self.instance.pk)
        key = normalized_name(value)
        if any(normalized_name(name) == key for name in candidates.values_list('name', flat=True)):
            raise serializers.ValidationError('Bu durum adı zaten kullanılıyor.')
        return value

    def create(self, validated_data):
        return DocumentStatus.objects.create(code='custom_' + token_hex(6), **validated_data)


class StatusDeletionSerializer(DeleteRevision):
    replacement = serializers.SlugField(max_length=20, trim_whitespace=False, required=False)
    expected_document_count = serializers.IntegerField(min_value=0, required=False)
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)


class GeneratedDocumentSerializer(serializers.ModelSerializer):
    status = serializers.CharField(read_only=True)
    format_code = serializers.CharField(source='format.code', read_only=True)
    format_name = serializers.CharField(source='format.name', read_only=True)
    generated_by_username = serializers.CharField(source='generated_by.username', read_only=True, default='')
    is_historical = serializers.BooleanField(read_only=True)
    imported_by = serializers.IntegerField(source='historical_import.imported_by_id', read_only=True, allow_null=True)
    imported_by_username = serializers.CharField(
        source='historical_import.imported_by_username', read_only=True, default='',
    )
    imported_at = serializers.DateTimeField(source='historical_import.imported_at', read_only=True, allow_null=True)

    class Meta:
        model = GeneratedDocument
        fields = [
            'id', 'document_number', 'format', 'format_code', 'format_name',
            'document_name', 'name_revision', 'revision_number', 'is_latest',
            'status', 'sequence_value',
            'context_data', 'metadata',
            'external_reference',
            'generated_by', 'generated_by_username',
            'is_historical', 'imported_by', 'imported_by_username', 'imported_at',
            'generated_at', 'used_at', 'cancelled_at', 'cancellation_reason',
        ]
        read_only_fields = ['id', 'document_number', 'sequence_value', 'generated_at',
                            'document_name', 'name_revision', 'revision_number', 'is_latest']


class RevisionResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = GeneratedDocumentSerializer()


class DocumentNameSerializer(serializers.Serializer):
    document_name = serializers.CharField(max_length=200, allow_blank=True)
    name_revision = serializers.IntegerField()


class DocumentNameResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = DocumentNameSerializer()


class DocumentNameUpdateSerializer(serializers.Serializer):
    document_name = serializers.CharField(max_length=200, allow_blank=True)
    expected_revision = serializers.IntegerField(min_value=0, max_value=2**31 - 2)

    def to_internal_value(self, data):
        if (not isinstance(data, dict) or set(data) != set(self.fields)
                or not isinstance(data.get('document_name'), str) or type(data.get('expected_revision')) is not int
                or any(c in data['document_name'] for c in '\r\n\0')):
            raise serializers.ValidationError({'detail': 'Belge adını ve sürüm bilgilerini kontrol edin.'})
        return super().to_internal_value(data)


class RecentDocumentsResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = GeneratedDocumentSerializer(many=True)


class DocumentCreatorSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    username = serializers.CharField()


class DocumentCreatorsResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = DocumentCreatorSerializer(many=True)


class DocumentNoteSerializer(serializers.ModelSerializer):
    note_updated_by_username = serializers.CharField(source='note_updated_by.username', allow_null=True, read_only=True)

    class Meta:
        model = GeneratedDocument
        fields = ['note', 'note_revision', 'note_updated_at', 'note_updated_by_username']
        read_only_fields = fields


class DocumentNoteResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = DocumentNoteSerializer()


class DocumentNoteUpdateSerializer(serializers.Serializer):
    note = serializers.CharField(max_length=2000, allow_blank=True, trim_whitespace=False)
    expected_revision = serializers.IntegerField(min_value=0, max_value=2**31 - 2)

    def to_internal_value(self, data):
        # DRF normally coerces numbers into strings and ignores extra fields.
        if (not isinstance(data, dict) or set(data) != set(self.fields)
                or not isinstance(data.get('note'), str) or type(data.get('expected_revision')) is not int):
            raise serializers.ValidationError({'detail': 'Not ve sürüm bilgilerini kontrol edin.'})
        return super().to_internal_value(data)


class DocumentDetailSerializer(GeneratedDocumentSerializer, DocumentNoteSerializer):
    category_name = serializers.CharField(source='format.category.name', allow_null=True, read_only=True)
    format_description = serializers.CharField(source='format.description', read_only=True)
    format_total = serializers.IntegerField(source='format.total_generated', read_only=True)

    class Meta(GeneratedDocumentSerializer.Meta):
        fields = [*GeneratedDocumentSerializer.Meta.fields, 'category_name', 'format_description', 'format_total',
                  *DocumentNoteSerializer.Meta.fields]
        read_only_fields = fields


class AttachmentSerializer(serializers.ModelSerializer):
    uploaded_by_username = serializers.CharField(source='uploaded_by.username', allow_null=True, read_only=True)

    class Meta:
        model = DocumentAttachment
        fields = ['id', 'original_name', 'size', 'uploaded_at', 'uploaded_by_username']
        read_only_fields = fields


@extend_schema_field(OpenApiTypes.BINARY)
class AttachmentFileField(serializers.FileField):
    """The multipart body contains file bytes, not a public URL."""


class AttachmentUploadSerializer(serializers.Serializer):
    file = AttachmentFileField(max_length=255)


class AttachmentResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = AttachmentSerializer()


class AttachmentListResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = AttachmentSerializer(many=True)
    pagination = serializers.DictField()


class DocumentDetailResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = DocumentDetailSerializer()


class CancelDocumentSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)


class StatusInputSerializer(serializers.Serializer):
    # NumberAccess checks the exact incoming code to enforce the cancellation grant.
    status = serializers.SlugField(max_length=20, trim_whitespace=False)
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)


class DocumentStatusUpdateSerializer(StatusInputSerializer):
    expected_status = serializers.SlugField(max_length=20, trim_whitespace=False, required=False)


class DocumentNumberValidationSerializer(serializers.Serializer):
    number = serializers.CharField(max_length=200, trim_whitespace=False)


class SelectedDocumentSerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1, max_value=2**63 - 1)
    expected_status = serializers.SlugField(max_length=20, trim_whitespace=False)


class BulkStatusSerializer(StatusInputSerializer):
    documents = SelectedDocumentSerializer(many=True, min_length=1, max_length=100)

    def validate_documents(self, documents):
        if len({item['id'] for item in documents}) != len(documents):
            raise serializers.ValidationError('Aynı belge birden fazla kez seçilemez.')
        return documents


class DailyCountSerializer(serializers.Serializer):
    date = serializers.DateField()
    count = serializers.IntegerField()


class DocumentStatsSerializer(serializers.Serializer):
    total_generated = serializers.IntegerField()
    active_count = serializers.IntegerField()
    cancelled_count = serializers.IntegerField()
    used_count = serializers.IntegerField()
    today_count = serializers.IntegerField()
    this_month_count = serializers.IntegerField()
    by_format = serializers.ListField()
    this_week_count = serializers.IntegerField()
    daily_trend = DailyCountSerializer(many=True)
    activity = DailyCountSerializer(many=True)


class DocumentStatsResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = DocumentStatsSerializer()
