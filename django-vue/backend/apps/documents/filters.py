# apps/documents/filters.py
import json

import django_filters
from django.db.models import Q
from django.db.models.fields.json import KeyTransform
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.core.permissions import has_permission
from apps.formats.models import DocumentFormat
from .models import GeneratedDocument


class GeneratedDocumentFilter(django_filters.FilterSet):
    """Filter generated documents without using DRF reserved query names."""

    format_id = django_filters.UUIDFilter(field_name='format_id')
    segment_filters = django_filters.CharFilter(
        method='filter_segments', max_length=4096,
        help_text='JSON object mapping select segment keys to option codes for the chosen format_id.',
    )
    category = django_filters.NumberFilter(field_name='format__category_id')
    status = django_filters.CharFilter(lookup_expr='exact')
    search = django_filters.CharFilter(method='filter_search')
    date_from = django_filters.DateFilter(field_name='generated_at', lookup_expr='date__gte')
    date_to = django_filters.DateFilter(field_name='generated_at', lookup_expr='date__lte')
    generated_by = django_filters.NumberFilter(field_name='generated_by__id')

    class Meta:
        model = GeneratedDocument
        fields = ['format_id', 'category', 'status', 'generated_by']

    def filter_search(self, queryset, name, value):
        return queryset.filter(Q(document_number__icontains=value) | Q(document_name__icontains=value))

    def filter_segments(self, queryset, name, value):
        if not has_permission(self.request.user, 'formats.view'):
            raise PermissionDenied()
        invalid = ValidationError({name: 'Seçilen formatın liste filtrelerini kontrol edin.'})
        try:
            codes = json.loads(value)
        except (ValueError, RecursionError):
            raise invalid from None
        format_id = self.form.cleaned_data.get('format_id')
        if not format_id or not isinstance(codes, dict) or not codes:
            raise invalid
        segments = DocumentFormat.objects.filter(pk=format_id).values_list('segments_config', flat=True).first()
        selections = {
            segment['config']['key']: {option['code'] for option in segment['config']['options']}
            for segment in segments or [] if segment['type'] == 'select'
        }
        for key, code in codes.items():
            if not isinstance(code, str) or code not in selections.get(key, ()):
                raise invalid
            # Treat even "contains" and keys containing "__" as literal JSON keys.
            queryset = queryset.alias(selected_code=KeyTransform(key, 'context_data')).filter(selected_code=code)
        return queryset
