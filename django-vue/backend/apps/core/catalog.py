"""Small editable catalogs with optimistic revisions and atomic removal."""
import unicodedata

from django.db import transaction
from drf_spectacular.openapi import AutoSchema
from rest_framework import serializers, viewsets
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response


class CatalogConflict(APIException):
    status_code = 409
    default_detail = 'Kayıt değişti. Listeyi yenileyin.'


class DeleteRevision(serializers.Serializer):
    revision = serializers.IntegerField(min_value=1)


def normalized_name(value):
    """Compare Turkish dotted İ and i consistently across SQLite and PostgreSQL."""
    return ' '.join(unicodedata.normalize('NFC', value).casefold().replace('\u0307', '').split())


class CatalogSchema(AutoSchema):
    """Describe the API envelope and the DELETE payload omitted by default."""

    def get_operation(self, *args, **kwargs):
        operation = super().get_operation(*args, **kwargs)
        if not operation:
            return operation
        if self.view.action == 'destroy':
            payload = self.resolve_serializer(self.view.delete_serializer(), 'request')
            operation['requestBody'] = {
                'required': self.view.require_revision,
                'content': {'application/json': {'schema': payload.ref}},
            }
        elif self.view.action in ('list', 'create', 'update', 'partial_update'):
            code = '201' if self.view.action == 'create' else '200'
            response = operation['responses'][code]
            for media in response['content'].values():
                media['schema'] = {
                    'type': 'object', 'required': ['success', 'data'],
                    'properties': {'success': {'type': 'boolean'}, 'data': media['schema']},
                }
        return operation


class CatalogViewSet(viewsets.ModelViewSet):
    """Keep reads and locks inside the same access-scoped queryset."""

    pagination_class = None
    filter_backends = []
    schema = CatalogSchema()
    delete_serializer = DeleteRevision
    require_revision = True

    def display_queryset(self):
        return self.get_queryset()

    def finalize_response(self, *args, **kwargs):
        response = super().finalize_response(*args, **kwargs)
        response['Cache-Control'] = 'private, no-store'
        return response

    def list(self, request, *args, **kwargs):
        data = self.get_serializer(self.display_queryset(), many=True).data
        return Response({'success': True, 'data': data})

    def check_revision(self, instance, values):
        if not self.require_revision and 'revision' not in values:
            return
        if 'revision' not in values:
            raise ValidationError({'revision': 'Kayıt sürümü gerekli.'})
        if instance.revision != values['revision']:
            raise CatalogConflict()

    def save_entry(self, serializer):
        creating = serializer.instance is None
        revision = 1 if creating else serializer.instance.revision + 1
        entry = serializer.save(revision=revision)
        saved = self.get_serializer(self.display_queryset().get(pk=entry.pk))
        return Response({'success': True, 'data': saved.data}, status=201 if creating else 200)

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self.save_entry(serializer)

    @transaction.atomic
    def update(self, request, pk=None, **kwargs):
        entry = get_object_or_404(self.get_queryset().select_for_update(), pk=pk)
        self.check_object_permissions(request, entry)
        serializer = self.get_serializer(entry, data=request.data, partial=kwargs.get('partial', False))
        serializer.is_valid(raise_exception=True)
        self.check_revision(entry, serializer.validated_data)
        return self.save_entry(serializer)

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        key = self.get_object().pk
        serializer = self.delete_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        replacement = values.get('replacement')
        # Concurrent transfers in opposite directions must acquire locks in the same order.
        keys = [key, replacement] if replacement is not None else [key]
        locked = self.get_queryset().select_for_update().filter(pk__in=keys).order_by('pk')
        entries = {item.pk: item for item in locked}
        if key not in entries:
            raise NotFound()
        entry = entries[key]
        self.check_revision(entry, values)
        if replacement is not None and (replacement == key or replacement not in entries):
            raise ValidationError({'replacement': 'Geçerli bir hedef seçin.'})
        self.transfer(entry, values)
        entry.delete()
        return Response(status=204)

    def transfer(self, entry, values):
        """Reassign dependents if this catalog has any."""
