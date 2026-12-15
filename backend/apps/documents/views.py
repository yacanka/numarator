# apps/documents/views.py
import logging
from rest_framework import viewsets, status
from apps.core.permissions import NumberAccess
from apps.core.exceptions import StatusConflict
from django.db import transaction
from rest_framework.decorators import action
from rest_framework.response import Response
from django.db.models import Count, Q
from django.utils import timezone
from datetime import timedelta

from .statistics import document_counts, midnight
from .models import GeneratedDocument
from .serializers import (
    GeneratedDocumentSerializer,
    CancelDocumentSerializer,
    BulkStatusSerializer,
    DocumentStatusUpdateSerializer,
    DocumentNumberValidationSerializer,
    DocumentStatsSerializer,
)
from .filters import GeneratedDocumentFilter
from django_filters.rest_framework import DjangoFilterBackend
from drf_spectacular.utils import extend_schema, OpenApiParameter

logger = logging.getLogger(__name__)


class GeneratedDocumentViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [NumberAccess]
    serializer_class = GeneratedDocumentSerializer
    filter_backends = [DjangoFilterBackend]
    filterset_class = GeneratedDocumentFilter

    def get_queryset(self):
        return GeneratedDocument.objects.select_related(
            'format', 'generated_by'
        ).order_by('-generated_at')

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = self.get_serializer(queryset, many=True)
        return Response({'success': True, 'data': serializer.data})

    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()
        serializer = self.get_serializer(instance)
        return Response({'success': True, 'data': serializer.data})

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        doc = self.get_object()

        if doc.status != 'active':
            return Response(
                {'success': False, 'error': {'message': f'Document is already {doc.status}'}},
                status=status.HTTP_400_BAD_REQUEST
            )

        serializer = CancelDocumentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        doc.cancel(
            reason=serializer.validated_data.get('reason', ''),
            user=request.user
        )

        return Response({'success': True, 'message': 'Document cancelled'})

    @action(detail=True, methods=['post'], url_path='mark-used')
    def mark_used(self, request, pk=None):
        doc = self.get_object()

        if doc.status != 'active':
            return Response(
                {'success': False, 'error': {'message': f'Document is {doc.status}'}},
                status=status.HTTP_400_BAD_REQUEST
            )

        doc.mark_used()
        return Response({'success': True, 'message': 'Document marked as used'})

    @action(detail=True, methods=['patch'], url_path='status')
    def update_status(self, request, pk=None):
        """Update a generated document number lifecycle status."""
        doc = self.get_object()
        serializer = DocumentStatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        doc.change_status(
            serializer.validated_data['status'],
            reason=serializer.validated_data.get('reason', ''),
            expected_status=serializer.validated_data.get('expected_status'),
        )
        data = self.get_serializer(doc).data
        return Response({'success': True, 'data': data})

    @extend_schema(request=BulkStatusSerializer, responses=GeneratedDocumentSerializer(many=True))
    @action(detail=False, methods=['patch'], url_path='bulk-status', pagination_class=None, filter_backends=[])
    @transaction.atomic
    def bulk_status(self, request):
        """Apply all requested changes or roll back the entire selection."""
        serializer = BulkStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        expected = {item['id']: item['expected_status'] for item in values['documents']}
        target = values['status']
        # A conditional write also protects SQLite. Leave existing target timestamps intact.
        changes = Q(pk__in=[])
        for previous in set(expected.values()) - {target}:
            ids = [pk for pk, state in expected.items() if state == previous]
            changes |= Q(pk__in=ids, status=previous)
        fields = GeneratedDocument.status_fields(target, values.get('reason', ''))
        count = self.get_queryset().filter(changes).update(**fields)
        if count != sum(state != target for state in expected.values()):
            raise StatusConflict()
        result = list(self.get_queryset().filter(pk__in=expected))
        if len(result) != len(expected) or any(doc.status != target for doc in result):
            raise StatusConflict()
        return Response({'success': True, 'data': self.get_serializer(result, many=True).data})

    @extend_schema(parameters=[OpenApiParameter('number', str, OpenApiParameter.PATH)])
    @action(detail=False, methods=['get'], url_path='validate/(?P<number>[^/.]+)')
    def validate_number(self, request, number=None):
        """Validate if a document number exists and is active"""
        return self._number_validation_response(number)

    @extend_schema(
        operation_id='documents_validate_query',
        parameters=[DocumentNumberValidationSerializer],
    )
    @action(detail=False, methods=['get'], url_path='validate')
    def validate_query(self, request):
        """Validate a number containing separators without URL path ambiguity."""
        serializer = DocumentNumberValidationSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        return self._number_validation_response(serializer.validated_data['number'])

    def _number_validation_response(self, number):
        try:
            doc = GeneratedDocument.objects.get(document_number=number)
            return Response({
                'success': True,
                'data': {
                    'valid': doc.is_valid,
                    'exists': True,
                    'status': doc.status,
                    'document': GeneratedDocumentSerializer(doc).data,
                }
            })
        except GeneratedDocument.DoesNotExist:
            return Response({
                'success': True,
                'data': {'valid': False, 'exists': False}
            })

    @action(detail=False, methods=['get'], url_path='stats')
    def stats(self, request):
        today = timezone.localdate()
        qs = GeneratedDocument.objects.filter(generated_at__lt=midnight(today + timedelta(days=1)))

        # By format
        by_format = list(
            qs.values('format__code', 'format__name')
            .annotate(count=Count('id'))
            .order_by('-count')[:10]
        )

        # Daily trend (last 30 days)
        from django.db.models.functions import TruncDate
        daily_trend = list(
            qs.filter(generated_at__gte=midnight(today - timedelta(days=29)))
            .annotate(date=TruncDate('generated_at'))
            .values('date')
            .annotate(count=Count('id'))
            .order_by('date')
        )

        data = {
            **document_counts(qs, today),
            'by_format': by_format,
            'daily_trend': daily_trend,
        }

        return Response({'success': True, 'data': data})
