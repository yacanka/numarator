# apps/formats/views.py
from contextlib import contextmanager
from itertools import count
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets, status
from apps.core.catalog import CatalogConflict, CatalogViewSet
from apps.core.maintenance import ApplicationAvailable
from apps.core.permissions import FormatAccess, SavedListAccess, has_permission
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from django.db.models import Count, F, FilteredRelation, Q
from django_filters.rest_framework import DjangoFilterBackend
from drf_spectacular.utils import extend_schema, OpenApiParameter

from .models import DocumentFormat, FormatCategory, FormatFavorite, SavedList
from .serializers import (
    CategoryDeletionSerializer,
    DocumentFormatListSerializer,
    DocumentFormatOptionSerializer,
    DocumentFormatDetailSerializer,
    FormatCategorySerializer,
    FormatFavoriteResponseSerializer,
    FormatFavoriteSerializer,
    FormatOrderSerializer,
    GenerateDocumentSerializer,
    SavedListSerializer,
    validate_required_format_context,
    validate_format_segments,
)
from .filters import DocumentFormatFilter
from apps.documents.models import GeneratedDocument
from apps.documents.serializers import GeneratedDocumentSerializer
from apps.core.throttles import GenerateRateThrottle


class SavedListViewSet(CatalogViewSet):
    """Yalnızca oturum açan kullanıcıya ait seçim listelerini yönetin."""

    queryset = SavedList.objects.all()
    serializer_class = SavedListSerializer
    permission_classes = [ApplicationAvailable, SavedListAccess]
    http_method_names = ['get', 'post', 'put', 'delete', 'head', 'options']

    def get_queryset(self):
        if getattr(self, 'swagger_fake_view', False):
            return self.queryset.none()
        return self.queryset.filter(owner=self.request.user)


class FormatCategoryViewSet(CatalogViewSet):
    """Kategorileri yönetin. Silme işleminde boş hedef, Kategorisiz anlamına gelir."""

    queryset = FormatCategory.objects.all()
    serializer_class = FormatCategorySerializer
    permission_classes = [ApplicationAvailable, FormatAccess]
    delete_serializer = CategoryDeletionSerializer
    # Existing category clients do not send revision tokens.
    require_revision = False

    def display_queryset(self):
        return self.get_queryset().annotate(
            format_count=Count('formats', filter=Q(formats__is_deleted=False), distinct=True),
            document_count=Count('formats__generated_documents'),
        ).order_by('order', 'name')

    def save_entry(self, serializer):
        try:
            with transaction.atomic():
                return super().save_entry(serializer)
        except IntegrityError:
            if 'code' in serializer.validated_data:
                serializer.validate_code(serializer.validated_data['code'])
            raise

    def transfer(self, entry, values):
        formats = DocumentFormat.all_objects.filter(category=entry)
        # Generation also locks its format. Keep the reviewed counts stable through transfer.
        linked = formats.select_for_update().order_by('pk').values_list('is_deleted', flat=True)
        count = sum(not deleted for deleted in linked.iterator(chunk_size=500))
        if 'expected_format_count' in values and count != values['expected_format_count']:
            raise CatalogConflict('Bağlı format sayısı değişti. Listeyi yenileyin.')
        if 'expected_document_count' in values:
            documents = GeneratedDocument.objects.filter(format__category=entry)
            if documents.count() != values['expected_document_count']:
                raise CatalogConflict('Bağlı belge sayısı değişti. Listeyi yenileyin.')
        if 'replacement' in values:
            formats.update(category_id=values['replacement'])
        elif count:
            raise CatalogConflict('Bağlı formatlar için bir kategori veya Kategorisiz seçin.')


class DocumentFormatViewSet(viewsets.ModelViewSet):
    catalog_order = (F('display_order').asc(nulls_last=True), 'created_at', 'pk')
    permission_classes = [ApplicationAvailable, FormatAccess]
    filter_backends = [DjangoFilterBackend]
    filterset_class = DocumentFormatFilter

    def production_list(self):
        return self.action == 'list' and self.request.query_params.get('production') == '1'

    def compact_list(self):
        return self.action == 'list' and self.request.query_params.get('compact') == '1'

    def get_queryset(self):
        if self.action == 'favorite':
            return DocumentFormat.objects.filter(status='active').only('id')
        if self.compact_list():
            queryset = DocumentFormat.objects.only('id', 'code', 'name', 'status')
        else:
            queryset = DocumentFormat.objects.select_related('category', 'created_by').annotate(
                _total_generated=Count('generated_documents')
            )
        if self.production_list():
            # A unique owner/format pair keeps the document count unchanged.
            return queryset.filter(status='active').alias(
                mine=FilteredRelation('favorites', condition=Q(favorites__owner=self.request.user)),
            ).annotate(is_favorite=Q(mine__isnull=False)).order_by(
                F('mine__pk').desc(nulls_last=True), *self.catalog_order,
            )
        return queryset.order_by(*self.catalog_order)

    @extend_schema(request=FormatOrderSerializer, responses={204: None})
    @action(detail=False, methods=['post'], filter_backends=[], pagination_class=None)
    @transaction.atomic
    def reorder(self, request):
        """Apply a permutation of the complete visible catalog without changing format revisions."""
        serializer = FormatOrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        # Lock in a stable order, then read the latest positions after waiting for other editors.
        rows = {row.pk: row for row in DocumentFormat.objects.select_for_update().only(
            'pk', 'display_order'
        ).order_by('pk')}
        current = list(DocumentFormat.objects.order_by(*self.catalog_order).values_list('pk', flat=True))
        if current != values['expected_ids'] or len(current) != len(rows):
            raise CatalogConflict('Format sırası değişti. Listeyi yeniden yükleyin.')
        changed = []
        for index, pk in enumerate(values['ids'], start=1):
            row = rows[pk]
            if row.display_order != index:
                row.display_order = index
                changed.append(row)
        DocumentFormat.objects.bulk_update(changed, ['display_order'], batch_size=500)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def get_serializer_class(self):
        if self.compact_list():
            return DocumentFormatOptionSerializer
        if self.action == 'list':
            return DocumentFormatListSerializer
        return DocumentFormatDetailSerializer

    @extend_schema(parameters=[
        OpenApiParameter('compact', str, enum=['1'], description='Return only id, code, name and status for selectors.'),
        OpenApiParameter('production', str, enum=['1'], description='Active formats with personal favorites first.'),
    ])
    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        page = self.paginate_queryset(queryset)
        data = self.get_serializer(page if page is not None else queryset, many=True).data
        response = self.get_paginated_response(data) if page is not None else Response({'success': True, 'data': data})
        if self.production_list():
            response['Cache-Control'] = 'private, no-store'
        return response

    @extend_schema(request=FormatFavoriteSerializer, responses=FormatFavoriteResponseSerializer)
    @action(detail=True, methods=['post'], filter_backends=[])
    def favorite(self, request, pk=None):
        """Set the current user's preference. Retrying a request preserves the original order."""
        serializer = FormatFavoriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        selected = serializer.validated_data['favorite']
        if selected:
            FormatFavorite.objects.get_or_create(owner=request.user, format=self.get_object())
        else:
            # A stale card can still be removed after the format was archived.
            format_id = serializers.UUIDField().run_validation(pk)
            FormatFavorite.objects.filter(owner=request.user, format_id=format_id).delete()
        return Response({'success': True, 'data': {'is_favorite': selected}})

    def create(self, request, *args, **kwargs):
        """Create a category and wrap the 201 response payload."""
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        instance = serializer.save()
        return Response(
            {'success': True, 'data': serializer.data, 'message': 'Format created successfully'},
            status=status.HTTP_201_CREATED
        )

    @contextmanager
    def locked_instance(self):
        """Lock before starting a transaction, then re-read without joins or aggregates."""
        snapshot = self.get_object()
        with snapshot.get_generator().generation_lock(), transaction.atomic():
            yield get_object_or_404(DocumentFormat.objects.select_for_update(), pk=snapshot.pk)

    def update(self, request, *args, **kwargs):
        with self.locked_instance() as instance:
            serializer = self.get_serializer(instance, data=request.data, partial=kwargs.get('partial', False))
            serializer.is_valid(raise_exception=True)
            serializer.save()
            return Response({'success': True, 'data': serializer.data})

    def destroy(self, request, *args, **kwargs):
        with self.locked_instance() as instance:
            if instance.generated_documents.exists():
                return Response(
                    {'success': False, 'error': {'message': 'Cannot delete format with generated documents'}},
                    status=status.HTTP_400_BAD_REQUEST
                )
            instance.delete()
        return Response({'success': True, 'message': 'Format deleted'})

    @extend_schema(request=GenerateDocumentSerializer)
    @action(
        detail=True,
        methods=['post'],
        url_path='generate',
        throttle_classes=[GenerateRateThrottle]
    )
    def generate(self, request, pk=None):
        """Generate a document number using this format"""
        serializer = GenerateDocumentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        count = serializer.validated_data['count']
        if count > 1 and not has_permission(request.user, 'numbers.bulk_generate'):
            raise PermissionDenied('Toplu numara üretme yetkiniz yok.')

        try:
            with self.locked_instance() as fmt:
                expected = serializer.validated_data.get('expected_revision')
                if expected is not None and expected != fmt.revision:
                    return Response(
                        {'success': False, 'error': {'message': 'Format değişti. Formatı yeniden seçin.'}},
                        status=status.HTTP_409_CONFLICT,
                    )
                if not fmt.is_active:
                    return Response(
                        {'success': False, 'error': {'message': f'Format is {fmt.status}, not active'}},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                validate_required_format_context(fmt, serializer.validated_data['context_data'])
                generator = fmt.get_generator()
                docs = generator.bulk_generate_locked(
                    count, context_data=serializer.validated_data['context_data'],
                    metadata=serializer.validated_data['metadata'], user=request.user,
                )
            if count == 1:
                return Response({'success': True, 'data': GeneratedDocumentSerializer(docs[0]).data})
            return Response({'success': True, 'data': GeneratedDocumentSerializer(docs, many=True).data,
                             'count': len(docs)})
        except (ValueError, TypeError, RuntimeError) as e:
            return Response(
                {'success': False, 'error': {'message': str(e)}},
                status=status.HTTP_422_UNPROCESSABLE_ENTITY
            )

    @action(detail=True, methods=['get'], url_path='preview')
    def preview(self, request, pk=None):
        """Get format preview without generating"""
        fmt = self.get_object()
        context_data = request.query_params.dict()

        try:
            preview = fmt.generate_preview(context_data=context_data, user=request.user)
            return Response({'success': True, 'data': {'preview': preview}})
        except Exception as e:
            return Response(
                {'success': False, 'error': {'message': str(e)}},
                status=status.HTTP_422_UNPROCESSABLE_ENTITY
            )

    @action(detail=True, methods=['post'], url_path='activate')
    def activate(self, request, pk=None):
        with self.locked_instance() as fmt:
            validate_format_segments(fmt.segments_config, fmt.sequence_reset_period)
            fmt.status = 'active'
            fmt.save(update_fields=['status'])
        return Response({'success': True, 'message': 'Format activated'})

    @action(detail=True, methods=['post'], url_path='deactivate')
    def deactivate(self, request, pk=None):
        with self.locked_instance() as fmt:
            fmt.status = 'deprecated'
            fmt.save(update_fields=['status'])
        return Response({'success': True, 'message': 'Format deactivated'})

    @action(detail=True, methods=['post'], url_path='duplicate')
    def duplicate(self, request, pk=None):
        fmt = self.get_object()
        code_limit = DocumentFormat._meta.get_field('code').max_length
        name_limit = DocumentFormat._meta.get_field('name').max_length
        name_suffix = ' (Kopya)'
        copied_values = {
            'name': f'{fmt.name[:name_limit - len(name_suffix)]}{name_suffix}',
            'description': fmt.description,
            'segments_config': fmt.segments_config,
            'sequence_reset_period': fmt.sequence_reset_period,
            'sequence_start': fmt.sequence_start,
            'sequence_step': fmt.sequence_step,
            'validation_regex': fmt.validation_regex,
            'category': fmt.category,
            'tags': fmt.tags,
            'created_by': request.user,
            'status': 'draft',
        }
        validate_format_segments(fmt.segments_config, fmt.sequence_reset_period)
        for copy_number in count(1):
            suffix = '_COPY' if copy_number == 1 else f'_COPY_{copy_number}'
            code = f'{fmt.code[:code_limit - len(suffix)]}{suffix}'
            # Deleted formats retain their unique codes. get_or_create also
            # handles another request claiming the same candidate concurrently.
            new_fmt, created = DocumentFormat.all_objects.get_or_create(
                code=code, defaults=copied_values,
            )
            if created:
                break
        serializer = DocumentFormatDetailSerializer(new_fmt, context={'request': request})
        return Response(
            {'success': True, 'data': serializer.data},
            status=status.HTTP_201_CREATED
        )

    @action(detail=True, methods=['get'], url_path='versions')
    def versions(self, request, pk=None):
        fmt = self.get_object()
        versions = fmt.versions.select_related('changed_by').all()
        return Response({
            'success': True,
            'data': [
                {
                    'id': str(v.id) if hasattr(v, 'id') else v.version_number,
                    'version_number': v.version_number,
                    'segments_config': v.segments_config,
                    'changed_by': v.changed_by.username if v.changed_by else None,
                    'change_note': v.change_note,
                    'created_at': v.created_at,
                }
                for v in versions
            ]
        })

    @action(detail=False, methods=['get'], url_path='segment-types')
    def segment_types(self, request):
        """List all available segment types"""
        from .engine.segments import get_available_segments
        return Response({'success': True, 'data': get_available_segments()})

    @action(detail=False, methods=['get'], url_path='stats')
    def stats(self, request):
        from django.utils import timezone
        from datetime import timedelta
        from apps.documents.models import GeneratedDocument
        from apps.documents.statistics import document_counts, midnight

        today = timezone.localdate()
        counts = document_counts(
            GeneratedDocument.objects.filter(generated_at__lt=midnight(today + timedelta(days=1))), today,
        )
        data = {
            'total_formats': DocumentFormat.objects.count(),
            'active_formats': DocumentFormat.objects.filter(status='active').count(),
            'total_documents': counts['total_generated'],
            'today_documents': counts['today_count'],
            'month_documents': counts['this_month_count'],
        }

        return Response({'success': True, 'data': data})
