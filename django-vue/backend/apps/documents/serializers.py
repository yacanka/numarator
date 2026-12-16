# apps/documents/serializers.py
from rest_framework import serializers
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema_field
from .models import DocumentAttachment, GeneratedDocument


class GeneratedDocumentSerializer(serializers.ModelSerializer):
    format_code = serializers.CharField(source='format.code', read_only=True)
    format_name = serializers.CharField(source='format.name', read_only=True)
    generated_by_username = serializers.CharField(
        source='generated_by.username',
        read_only=True
    )

    class Meta:
        model = GeneratedDocument
        fields = [
            'id', 'document_number', 'format', 'format_code', 'format_name',
            'status', 'sequence_value',
            'context_data', 'metadata',
            'external_reference',
            'generated_by', 'generated_by_username',
            'generated_at', 'used_at', 'cancelled_at', 'cancellation_reason',
        ]
        read_only_fields = ['id', 'document_number', 'sequence_value', 'generated_at']


class DocumentDetailSerializer(GeneratedDocumentSerializer):
    category_name = serializers.CharField(source='format.category.name', allow_null=True, read_only=True)
    format_description = serializers.CharField(source='format.description', read_only=True)
    format_total = serializers.IntegerField(source='format.total_generated', read_only=True)

    class Meta(GeneratedDocumentSerializer.Meta):
        fields = [*GeneratedDocumentSerializer.Meta.fields, 'category_name', 'format_description', 'format_total']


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


class DocumentStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=GeneratedDocument.STATUS_CHOICES)
    expected_status = serializers.ChoiceField(choices=GeneratedDocument.STATUS_CHOICES, required=False)
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)


class DocumentNumberValidationSerializer(serializers.Serializer):
    number = serializers.CharField(max_length=200, trim_whitespace=False)


class SelectedDocumentSerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1, max_value=2**63 - 1)
    expected_status = serializers.ChoiceField(choices=GeneratedDocument.STATUS_CHOICES)


class BulkStatusSerializer(serializers.Serializer):
    documents = SelectedDocumentSerializer(many=True, min_length=1, max_length=100)
    status = serializers.ChoiceField(choices=GeneratedDocument.STATUS_CHOICES)
    reason = serializers.CharField(max_length=500, required=False, allow_blank=True)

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
