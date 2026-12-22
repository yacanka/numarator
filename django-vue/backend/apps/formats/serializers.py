# apps/formats/serializers.py
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import serializers
from drf_spectacular.utils import extend_schema_field
from apps.core.catalog import CatalogConflict, normalized_name
from .models import DocumentFormat, FormatCategory, FormatSequence, FormatVersion, SavedList
from .engine.segments import SEGMENT_REGISTRY, DateSegment, SegmentConfig, SelectSegment, get_segment_class, grouped_keys


def validate_format_segments(segments, period):
    """Ensure choice keys are distinct and dates distinguish successive periods."""
    if not isinstance(segments, list) or any(
        not isinstance(s, dict) or not isinstance(s.get('config', {}), dict) for s in segments
    ):
        raise serializers.ValidationError({'segments_config': 'Geçersiz segment yapılandırması.'})
    keys = set()
    selections = set()
    dates = set()
    for segment in segments:
        config = segment.get('config', {})
        kind = segment.get('type')
        if 'group_sequence' in config and (kind != 'select' or type(config['group_sequence']) is not bool):
            raise serializers.ValidationError({
                'segments_config': 'Sayaç gruplandırması yalnızca seçim listelerinde açılıp kapatılabilir.',
            })
        if kind == 'date':
            pattern = config.get('format', 'YYYY')
            if not isinstance(pattern, str):
                raise serializers.ValidationError({'segments_config': 'Geçersiz tarih biçimi.'})
            dates.add(pattern)
        if kind in ('select', 'context'):
            key = config.get('key')
            if not isinstance(key, str) or not key:
                raise serializers.ValidationError({'segments_config': 'Alan anahtarı gereklidir.'})
            if key in selections or (kind == 'select' and key in keys):
                raise serializers.ValidationError({'segments_config': 'Seçim anahtarı başka bir alanla aynı olamaz.'})
            keys.add(key)
            if kind == 'select':
                selections.add(key)

    has_sequence = any(segment.get('type') == 'sequence' for segment in segments)
    if grouped_keys(segments) and not has_sequence:
        raise serializers.ValidationError({'segments_config': 'Gruplandırma için sıra numarası ekleyin.'})
    if period != 'never' and has_sequence:
        validate_period_dates(dates, period)


def validate_period_dates(dates, period):
    year = bool(dates & {'YYYY', 'YY', 'YYYYMMDD', 'DDMMYYYY', 'YYYYMM'})
    month = bool(dates & {'MM', 'YYYYMMDD', 'DDMMYYYY', 'YYYYMM'})
    day = bool(dates & {'DD', 'YYYYMMDD', 'DDMMYYYY'})
    week = 'IYYYWW' in dates or {'IYYY', 'WW'} <= dates
    rules = {
        'yearly': (year, 'yıl (YYYY veya YY)'),
        'quarterly': (year and (month or 'Q' in dates), 'yıl ve çeyrek (YYYY + Q) veya ay'),
        'monthly': (year and month, 'yıl ve ay (YYYYMM)'),
        'weekly': (week or (year and month and day), 'ISO hafta yılı ve hafta (IYYYWW) veya tam tarih'),
        'daily': (year and month and day, 'yıl, ay ve gün (YYYYMMDD)'),
    }
    valid, required = rules[period]
    if not valid:
        raise serializers.ValidationError({'segments_config': f'Sıfırlama için {required} ekleyin.'})


class SegmentConfigSerializer(serializers.Serializer):
    """Validates individual segment configuration"""
    type = serializers.ChoiceField(choices=list(SEGMENT_REGISTRY.keys()))
    config = serializers.DictField(default=dict)
    order = serializers.IntegerField(default=0)
    label = serializers.CharField(max_length=100, required=False, allow_blank=True)
    description = serializers.CharField(max_length=200, required=False, allow_blank=True)

    def validate(self, attrs):
        seg_type = attrs['type']
        config = attrs.get('config', {})

        try:
            cls = get_segment_class(seg_type)
            cls(SegmentConfig(**config))
        except (ValueError, TypeError) as e:
            raise serializers.ValidationError(
                {'config': str(e)}
            )

        return attrs


class FormatCategorySerializer(serializers.ModelSerializer):
    code = serializers.SlugField(max_length=50)
    icon = serializers.CharField(max_length=50, required=False, allow_blank=True)
    color = serializers.RegexField(r'^#[0-9a-fA-F]{6}\Z', required=False)
    order = serializers.IntegerField(min_value=0, max_value=2**31 - 1, required=False)
    format_count = serializers.IntegerField(read_only=True)
    document_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = FormatCategory
        fields = ['id', 'name', 'code', 'color', 'icon', 'order', 'revision', 'format_count', 'document_count']

    def validate_code(self, value):
        """Reject duplicate generated category codes with clear feedback."""
        queryset = FormatCategory.objects.filter(code=value)
        if self.instance is not None:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError(
                'A category with this generated code already exists. Use a different name.'
            )
        return value


class CategoryDeletionSerializer(serializers.Serializer):
    revision = serializers.IntegerField(min_value=1, required=False)
    replacement = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False, allow_null=True)
    expected_format_count = serializers.IntegerField(min_value=0, required=False)
    expected_document_count = serializers.IntegerField(min_value=0, required=False)


class SavedListOptionSerializer(serializers.Serializer):
    label = serializers.CharField(max_length=100)
    code = serializers.RegexField(r'^[A-Z0-9_-]{1,20}\Z')


@extend_schema_field(SavedListOptionSerializer(many=True))
class SavedListOptionsField(serializers.JSONField):
    def to_internal_value(self, data):
        options = super().to_internal_value(data)
        try:
            SelectSegment.validate_options(options)
        except ValueError as error:
            raise serializers.ValidationError(str(error)) from error
        return options


class SavedListSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=100, required=False)
    options = SavedListOptionsField()

    class Meta:
        model = SavedList
        fields = ['id', 'name', 'options', 'revision']

    def validate(self, attrs):
        if not self.instance and not attrs.get('name'):
            raise serializers.ValidationError({'name': 'Liste adı gerekli.'})
        if self.instance and attrs.get('name', self.instance.name) != self.instance.name:
            raise serializers.ValidationError({'name': 'Farklı bir ad için yeni liste oluşturun.'})
        return attrs

    def update(self, instance, validated_data):
        # Check after matching the revision so stale clients still get a conflict.
        if instance.options == validated_data['options']:
            raise serializers.ValidationError('Liste değişmedi.')
        return super().update(instance, validated_data)

    def create(self, validated_data):
        owner = self.context['request'].user
        key = normalized_name(validated_data['name'])
        try:
            with transaction.atomic():
                return SavedList.objects.create(owner=owner, normalized_name=key, **validated_data)
        except IntegrityError:
            if SavedList.objects.filter(owner=owner, normalized_name=key).exists():
                raise CatalogConflict('Aynı isimde bir listeniz var. Farklı bir ad girin.')
            raise


class DocumentFormatOptionSerializer(serializers.ModelSerializer):
    is_favorite = serializers.BooleanField(required=False, help_text='Only present in the production catalog.')

    class Meta:
        model = DocumentFormat
        fields = ['id', 'code', 'name', 'status', 'is_favorite']


class DocumentFormatListSerializer(DocumentFormatOptionSerializer):
    category_name = serializers.CharField(source='category.name', read_only=True)
    category_color = serializers.CharField(source='category.color', read_only=True)
    total_generated = serializers.IntegerField(read_only=True)
    preview = serializers.SerializerMethodField()

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_preview(self, obj):
        """Keep historical invalid segment data from hiding the format list."""
        try:
            return obj.generate_preview(user=getattr(self.context.get('request'), 'user', None))
        except (TypeError, ValueError, AttributeError):
            return None

    class Meta:
        model = DocumentFormat
        fields = [
            'id', 'code', 'name', 'description', 'status',
            'category', 'category_name', 'category_color',
            'sequence_reset_period', 'example_output',
            'total_generated', 'preview', 'tags', 'is_favorite',
            'created_at', 'updated_at',
        ]


class FormatOrderSerializer(serializers.Serializer):
    expected_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)
    ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)

    def validate(self, attrs):
        old, new = attrs['expected_ids'], attrs['ids']
        if len(old) != len(new) or len(set(new)) != len(new) or set(old) != set(new):
            raise serializers.ValidationError('Her formatı tam bir kez seçin.')
        return attrs


class FormatFavoriteSerializer(serializers.Serializer):
    favorite = serializers.BooleanField()

    def validate_favorite(self, value):
        if type(self.initial_data.get('favorite')) is not bool:
            raise serializers.ValidationError('Favori seçimi geçersiz.')
        return value


class FormatFavoriteStateSerializer(serializers.Serializer):
    is_favorite = serializers.BooleanField()


class FormatFavoriteResponseSerializer(serializers.Serializer):
    success = serializers.BooleanField()
    data = FormatFavoriteStateSerializer()


class DocumentFormatDetailSerializer(serializers.ModelSerializer):
    segments_config = SegmentConfigSerializer(many=True)
    category_detail = FormatCategorySerializer(source='category', read_only=True)
    total_generated = serializers.IntegerField(read_only=True)
    preview = serializers.SerializerMethodField()
    current_sequence = serializers.SerializerMethodField()
    preview_dates = serializers.SerializerMethodField()
    revision = serializers.CharField(read_only=True)

    class Meta:
        model = DocumentFormat
        fields = [
            'id', 'code', 'name', 'description', 'status',
            'category', 'category_detail',
            'segments_config',
            'sequence_reset_period', 'sequence_start', 'sequence_step',
            'validation_regex', 'example_output',
            'total_generated', 'preview', 'current_sequence', 'preview_dates', 'revision',
            'tags', 'created_at', 'updated_at', 'created_by',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at', 'created_by']

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_preview(self, obj):
        try:
            return obj.generate_preview(user=getattr(self.context.get('request'), 'user', None))
        except Exception:
            return None

    @extend_schema_field(serializers.DictField(child=serializers.CharField()))
    def get_preview_dates(self, obj):
        """Resolve date tokens on one server clock without issuing a number."""
        context = {'timestamp': timezone.now()}
        values = {}
        for segment in obj.segments_config:
            if segment.get('type') != 'date':
                continue
            pattern = segment.get('config', {}).get('format', 'YYYY')
            if isinstance(pattern, str) and pattern in DateSegment.formats:
                values[pattern] = DateSegment(SegmentConfig(format=pattern)).generate(context)
        return values

    @extend_schema_field(serializers.IntegerField(allow_null=True))
    def get_current_sequence(self, obj):
        from .engine.generator import DocumentNumberGenerator
        from .models import FormatSequence

        if grouped_keys(obj.segments_config):
            return None
        period_key = DocumentNumberGenerator._get_period_key(timezone.now(), obj.sequence_reset_period)

        seq = FormatSequence.objects.filter(
            format=obj,
            period_key=period_key, group_key='',
        ).first()

        return seq.current_value if seq else obj.sequence_start

    def validate_code(self, value):
        code = value.upper()
        existing = DocumentFormat.all_objects.filter(code=code)
        if self.instance:
            existing = existing.exclude(pk=self.instance.pk)
        if existing.exists():
            raise serializers.ValidationError('Bu kod daha önce kullanıldı. Farklı bir kod seçin.')
        return code

    def validate(self, attrs):
        if self.instance and attrs.get('status') != 'active' and not {'segments_config', 'sequence_reset_period'} & attrs.keys():
            return attrs
        segments = attrs.get('segments_config', getattr(self.instance, 'segments_config', []))
        period = attrs.get('sequence_reset_period', getattr(self.instance, 'sequence_reset_period', 'never'))
        if self.instance and 'segments_config' in attrs:
            # Updates and first issuance hold the same format lock. Ignore client-supplied totals.
            previous = grouped_keys(self.instance.segments_config)
            removed_sequence = previous and not any(s['type'] == 'sequence' for s in segments)
            if (previous != grouped_keys(segments) or removed_sequence) and self.instance.generated_documents.exists():
                raise CatalogConflict('Bu formatla numara üretildiği için sayaç gruplandırması değiştirilemez. '
                                      'Farklı bir yapılandırma için formatı kopyalayabilirsiniz.')
        validate_format_segments(segments, period)
        return attrs

    def save(self, **kwargs):
        # A concurrent creator can reserve the code after the uniqueness check.
        try:
            with transaction.atomic():
                return super().save(**kwargs)
        except IntegrityError:
            code = self.validated_data.get('code')
            if code:
                self.validate_code(code)
            raise

    def validate_sequence_step(self, value):
        if value < 1:
            raise serializers.ValidationError('Sequence step must be at least 1')
        return value

    def validate_segments_config(self, value):
        if not value:
            raise serializers.ValidationError("At least one segment is required")
        if len(value) > 20:
            raise serializers.ValidationError("Maximum 20 segments allowed")
        return value

    def create(self, validated_data):
        validated_data['created_by'] = self.context['request'].user
        return super().create(validated_data)

    def update(self, instance, validated_data):
        previous_period = instance.sequence_reset_period
        # Save version before update
        if 'segments_config' in validated_data:
            self._save_version(instance)
        instance = super().update(instance, validated_data)
        if previous_period != instance.sequence_reset_period:
            instance.get_generator().resume_current_period()
        return instance

    def _save_version(self, instance):
        last_version = instance.versions.first()
        version_number = (last_version.version_number + 1) if last_version else 1

        FormatVersion.objects.create(
            format=instance,
            version_number=version_number,
            segments_config=instance.segments_config,
            changed_by=self.context['request'].user,
        )


def validate_required_format_context(document_format, context_data):
    """Reject generation when a context segment has no value or configured default."""
    missing_keys = []
    for segment in document_format.segments_config:
        if segment.get('type') == 'select':
            config = segment['config']
            key = config['key']
            if context_data.get(key) not in [option['code'] for option in config['options']]:
                raise serializers.ValidationError({'context_data': {key: 'Listeden geçerli bir seçenek belirleyin.'}})
            continue
        if segment.get('type') != 'context':
            continue
        config = segment.get('config', {})
        key = config.get('key')
        if key and 'default' not in config and not str(context_data.get(key, '')).strip():
            missing_keys.append(key)
    if missing_keys:
        raise serializers.ValidationError({
            'context_data': {
                key: 'This context value is required by the selected format.'
                for key in missing_keys
            }
        })


class GenerateDocumentSerializer(serializers.Serializer):
    """Input for generating a document number"""
    expected_revision = serializers.CharField(
        required=False, max_length=64, help_text='Reject generation if the selected format definition has changed.'
    )
    context_data = serializers.DictField(
        required=False,
        default=dict,
        help_text='Dynamic context values (department, category, etc.)'
    )
    metadata = serializers.DictField(
        required=False,
        default=dict,
        help_text='Additional metadata to store'
    )
    count = serializers.IntegerField(
        required=False,
        default=1,
        min_value=1,
        max_value=100,
        help_text='Number of documents to generate (bulk)'
    )

    def validate_context_data(self, value):
        # Validate context data values are strings or numbers
        for k, v in value.items():
            if not isinstance(v, (str, int, float, bool)):
                raise serializers.ValidationError(
                    f"Context value for '{k}' must be string or number"
                )
        return value


class BulkGenerateSerializer(serializers.Serializer):
    count = serializers.IntegerField(min_value=1, max_value=1000)
    context_data = serializers.DictField(required=False, default=dict)
    metadata = serializers.DictField(required=False, default=dict)
