# apps/documents/views.py
import logging
from rest_framework import viewsets, status
from apps.core.permissions import NumberAccess
from apps.core.exceptions import StatusConflict
from django.db import transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from django.db.models import Count, Q
from django.utils import timezone
from datetime import timedelta

from .statistics import daily_activity, document_counts, midnight
from .export import DocumentExportMixin
from .attachment_storage import open_attachment, store_attachment
from .models import GeneratedDocument
from .serializers import (
    AttachmentListResponseSerializer,
    AttachmentResponseSerializer,
    AttachmentSerializer,
    AttachmentUploadSerializer,
    DocumentDetailResponseSerializer,
    DocumentDetailSerializer,
    GeneratedDocumentSerializer,
    CancelDocumentSerializer,
    BulkStatusSerializer,
    DocumentStatusUpdateSerializer,
    DocumentNumberValidationSerializer,
    DocumentStatsResponseSerializer,
)
from .filters import GeneratedDocumentFilter
from django_filters.rest_framework import DjangoFilterBackend
from drf_spectacular.utils import extend_schema, OpenApiParameter
from drf_spectacular.types import OpenApiTypes

logger = logging.getLogger(__name__)


class GeneratedDocumentViewSet(DocumentExportMixin, viewsets.ReadOnlyModelViewSet):
    permission_classes = [NumberAccess]
    serializer_class = GeneratedDocumentSerializer
    filter_backends = [DjangoFilterBackend]
    filterset_class = GeneratedDocumentFilter

    def get_queryset(self):
        fmt = 'format__category' if self.action == 'retrieve' else 'format'
        return GeneratedDocument.objects.select_related(fmt, 'generated_by').order_by('-generated_at')

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = self.get_serializer(queryset, many=True)
        return Response({'success': True, 'data': serializer.data})

    @extend_schema(responses=DocumentDetailResponseSerializer)
    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()
        serializer = DocumentDetailSerializer(instance)
        return Response({'success': True, 'data': serializer.data})

    @extend_schema(methods=['GET'], responses=AttachmentListResponseSerializer,
                   parameters=[OpenApiParameter('page', int), OpenApiParameter('page_size', int)])
    @extend_schema(methods=['POST'], request=AttachmentUploadSerializer, responses={201: AttachmentResponseSerializer})
    @action(detail=True, methods=['get', 'post'], parser_classes=[MultiPartParser], filter_backends=[])
    def attachments(self, request, pk=None):
        """List private attachments or store one upload per request."""
        document = self.get_object()
        if request.method == 'POST':
            if list(request.FILES) != ['file'] or len(request.FILES.getlist('file')) != 1:
                raise ValidationError('Her istekte tek dosya gönderin.')
            upload = AttachmentUploadSerializer(data=request.data)
            upload.is_valid(raise_exception=True)
            record = store_attachment(document, request.user, upload.validated_data['file'])
            return Response({'success': True, 'data': AttachmentSerializer(record).data}, status=201)

        page = self.paginate_queryset(document.attachments.select_related('uploaded_by'))
        return self.get_paginated_response(AttachmentSerializer(page, many=True).data)

    @extend_schema(
        parameters=[OpenApiParameter('attachment_id', OpenApiTypes.UUID, OpenApiParameter.PATH)],
        responses={(200, 'application/octet-stream'): OpenApiTypes.BINARY},
    )
    @action(detail=True, methods=['get'], filter_backends=[],
            url_path=r'attachments/(?P<attachment_id>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/download')
    def download_attachment(self, request, pk=None, attachment_id=None):
        record = get_object_or_404(self.get_object().attachments, pk=attachment_id)
        response = FileResponse(open_attachment(record), as_attachment=True,
                                filename=record.original_name, content_type='application/octet-stream')
        response['Cache-Control'] = 'private, no-store'
        response['X-Content-Type-Options'] = 'nosniff'
        return response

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

    @extend_schema(responses=DocumentStatsResponseSerializer)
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

        activity = daily_activity(qs, today)
        data = {
            **document_counts(qs, today),
            'by_format': by_format,
            'daily_trend': [day for day in activity[-30:] if day['count']],
            'activity': activity,
        }

        return Response({'success': True, 'data': data})
