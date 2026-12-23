# apps/documents/views.py
import logging
from rest_framework import viewsets, status
from apps.core.catalog import CatalogConflict, CatalogViewSet
from apps.core.maintenance import ApplicationAvailable
from apps.core.permissions import DocumentStatusAccess, NumberAccess, has_permission
from apps.core.exceptions import StatusConflict
from apps.formats.engine.generator import DocumentNumberGenerator
from django.db import IntegrityError, transaction
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from django.db.models import Count, Q
from django.utils import timezone

from .statistics import daily_activity, dashboard_documents, document_counts
from .export import DocumentExportMixin
from .attachment_storage import open_attachment, store_attachment
from .models import DocumentStatus, GeneratedDocument, UnknownDocumentStatus
from .serializers import (
    AttachmentListResponseSerializer,
    AttachmentResponseSerializer,
    AttachmentSerializer,
    AttachmentUploadSerializer,
    DocumentCreatorsResponseSerializer,
    DocumentDetailResponseSerializer,
    DocumentDetailSerializer,
    DocumentNameResponseSerializer,
    DocumentNameUpdateSerializer,
    DocumentNoteResponseSerializer,
    DocumentNoteSerializer,
    DocumentNoteUpdateSerializer,
    GeneratedDocumentSerializer,
    RecentDocumentsResponseSerializer,
    RevisionResponseSerializer,
    CancelDocumentSerializer,
    BulkStatusSerializer,
    DocumentStatusSerializer,
    StatusDeletionSerializer,
    DocumentStatusUpdateSerializer,
    DocumentNumberValidationSerializer,
    DocumentStatsResponseSerializer,
)
from .filters import GeneratedDocumentFilter
from django_filters.rest_framework import DjangoFilterBackend
from drf_spectacular.utils import extend_schema, OpenApiParameter
from drf_spectacular.types import OpenApiTypes

logger = logging.getLogger(__name__)


class DocumentStatusViewSet(CatalogViewSet):
    """Belge durumlarının adını, rengini ve gösterim sırasını yönetin."""

    queryset = DocumentStatus.objects.all()
    serializer_class = DocumentStatusSerializer
    permission_classes = [ApplicationAvailable, DocumentStatusAccess]
    delete_serializer = StatusDeletionSerializer

    def display_queryset(self):
        return self.get_queryset().annotate(document_count=Count('documents')).order_by('order', 'name')

    def save_entry(self, serializer):
        try:
            with transaction.atomic():
                return super().save_entry(serializer)
        except IntegrityError:
            if 'name' in serializer.validated_data:
                serializer.validate_name(serializer.validated_data['name'])
            raise

    def transfer(self, entry, values):
        if entry.system:
            raise ValidationError('Sistem durumu silinemez.')
        target = values.get('replacement')
        if not target and entry.documents.exists():
            raise CatalogConflict('Bağlı belgeler için yeni bir durum seçin.')
        transferred = 0
        if target:
            grant = 'numbers.cancel' if target == 'cancelled' else 'numbers.status'
            if not has_permission(self.request.user, grant):
                raise PermissionDenied('Bu duruma aktarma yetkiniz yok.')
            fields = GeneratedDocument.status_fields(target, values.get('reason', ''))
            transferred = entry.documents.update(**fields)
        if 'expected_document_count' in values and transferred != values['expected_document_count']:
            raise CatalogConflict('Bağlı belge sayısı değişti. Listeyi yenileyin.')


class NoteConflict(APIException):
    status_code = 409
    default_detail = 'Not değişti. Güncel notu kontrol edin.'


class NameConflict(APIException):
    status_code = 409
    default_detail = 'Belge adı değişti. Güncel adı kontrol edin.'


class GeneratedDocumentViewSet(DocumentExportMixin, viewsets.ReadOnlyModelViewSet):
    permission_classes = [ApplicationAvailable, NumberAccess]
    serializer_class = GeneratedDocumentSerializer
    filter_backends = [DjangoFilterBackend]
    filterset_class = GeneratedDocumentFilter

    def get_queryset(self):
        order = '-pk' if self.action in ('list', 'export') else '-generated_at'
        documents = GeneratedDocument.objects.select_related('generated_by', 'historical_import').order_by(order)
        if self.action == 'retrieve':
            return documents.select_related('format__category', 'note_updated_by')
        return documents.select_related('format').defer('note')

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = self.get_serializer(queryset, many=True)
        return Response({'success': True, 'data': serializer.data})

    @extend_schema(
        parameters=[OpenApiParameter('scope', str, enum=['mine', 'all'], required=True)],
        responses=RecentDocumentsResponseSerializer,
    )
    @action(detail=False, methods=['get'], filter_backends=[], pagination_class=None)
    def recent(self, request):
        """Show the latest five documents overall or issued manually by the current user."""
        scope = request.query_params.get('scope')
        queryset = self.get_queryset().filter(historical_import__isnull=True)
        if scope == 'mine':
            queryset = queryset.filter(generated_by=request.user, source_credential__isnull=True)
        elif scope != 'all':
            raise ValidationError({'scope': 'Geçerli bir üretim kapsamı seçin.'})
        documents = queryset.order_by('-generated_at', '-pk')[:5]
        data = self.get_serializer(documents, many=True).data
        return Response({'success': True, 'data': data}, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(responses=DocumentCreatorsResponseSerializer)
    @action(detail=False, methods=['get'], filter_backends=[], pagination_class=None)
    def creators(self, request):
        """List only accounts that appear in accessible documents."""
        creators = self.get_queryset().exclude(generated_by=None).order_by(
            'generated_by__username', 'generated_by_id',
        ).values_list('generated_by_id', 'generated_by__username').distinct()
        data = [{'id': pk, 'username': name} for pk, name in creators]
        return Response({'success': True, 'data': data}, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(responses=DocumentDetailResponseSerializer)
    def retrieve(self, request, *args, **kwargs):
        instance = self.get_object()
        serializer = DocumentDetailSerializer(instance)
        return Response({'success': True, 'data': serializer.data}, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(request=DocumentNameUpdateSerializer, responses=DocumentNameResponseSerializer)
    @action(detail=True, methods=['patch'], url_path='name', filter_backends=[])
    def update_name(self, request, pk=None):
        """Rename this revision without overwriting a concurrent edit."""
        doc = self.get_object()
        serializer = DocumentNameUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        expected = serializer.validated_data['expected_revision']
        changes = {'document_name': serializer.validated_data['document_name'], 'name_revision': expected + 1}
        if not GeneratedDocument.objects.filter(pk=doc.pk, name_revision=expected).update(**changes):
            raise NameConflict()
        return Response({'success': True, 'data': changes}, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(request=None, responses={201: RevisionResponseSerializer})
    @action(detail=True, methods=['post'], filter_backends=[])
    def revise(self, request, pk=None):
        """Create one successor using the supplied document ID as the expected current revision."""
        if not isinstance(request.data, dict) or request.data:
            raise ValidationError('Revizyon için ek alan gönderilemez.')
        with DocumentNumberGenerator.document_write_lock():
            document = self.get_object().create_revision(request.user)
        return Response({'success': True, 'data': self.get_serializer(document).data},
                        status=status.HTTP_201_CREATED, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(responses=RecentDocumentsResponseSerializer)
    @action(detail=True, methods=['get'], filter_backends=[], pagination_class=None)
    def revisions(self, request, pk=None):
        """Show all revisions of the selected number, newest first."""
        doc = self.get_object()
        revisions = self.get_queryset().filter(document_number=doc.document_number).order_by('-revision_number')
        return Response({'success': True, 'data': self.get_serializer(revisions, many=True).data},
                        headers={'Cache-Control': 'private, no-store'})

    @extend_schema(request=DocumentNoteUpdateSerializer, responses=DocumentNoteResponseSerializer)
    @action(detail=True, methods=['patch'], url_path='note', filter_backends=[])
    def update_note(self, request, pk=None):
        """Replace the shared note only if the last viewed revision is still current."""
        doc = self.get_object()
        serializer = DocumentNoteUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        expected = serializer.validated_data['expected_revision']
        changes = {
            'note': serializer.validated_data['note'], 'note_revision': expected + 1,
            'note_updated_at': timezone.now(), 'note_updated_by': request.user,
        }
        if not GeneratedDocument.objects.filter(pk=doc.pk, note_revision=expected).update(**changes):
            raise NoteConflict()
        return Response({'success': True, 'data': DocumentNoteSerializer(changes).data},
                        headers={'Cache-Control': 'private, no-store'})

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

    @extend_schema(request=DocumentStatusUpdateSerializer, responses=GeneratedDocumentSerializer)
    @action(detail=True, methods=['patch'], url_path='status')
    def update_status(self, request, pk=None):
        """Update a generated document number lifecycle status."""
        doc = self.get_object()
        serializer = DocumentStatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            doc.change_status(
                serializer.validated_data['status'],
                reason=serializer.validated_data.get('reason', ''),
                expected_status=serializer.validated_data.get('expected_status'),
            )
        except UnknownDocumentStatus as error:
            raise ValidationError({'status': str(error)}) from error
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
        try:
            fields = GeneratedDocument.status_fields(target, values.get('reason', ''))
        except UnknownDocumentStatus as error:
            raise ValidationError({'status': str(error)}) from error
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
            doc = GeneratedDocument.objects.get(document_number=number, is_latest=True)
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
        qs = dashboard_documents(today)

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
