"""Import existing numbers without allocating a sequence or replaying a format."""
import hashlib
import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime, time

from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema, extend_schema_field
from rest_framework import serializers
from rest_framework.exceptions import APIException
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.maintenance import ApplicationAvailable
from apps.formats.models import DocumentFormat
from .export import REPORT_ZONE
from .models import GeneratedDocument, HistoricalImport

INVALID_NUMBER = re.compile(r'[\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]')
# Match JavaScript trim() for non-control whitespace, including the Excel BOM.
EDGE_SPACE = ' \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'


class HistoricalRow(serializers.Serializer):
    number = serializers.CharField(max_length=200)
    date = serializers.DateField()


@extend_schema_field(HistoricalRow(many=True))
class HistoricalRows(serializers.ListField):
    """Keep invalid rows in place so the preview can report every row number."""

    child = serializers.JSONField(allow_null=True)


class HistoricalPreviewInput(serializers.Serializer):
    format_id = serializers.UUIDField()
    rows = HistoricalRows(min_length=1, max_length=100)

    def to_internal_value(self, data):
        if (not isinstance(data, dict) or set(data) != set(self.fields)
                or not isinstance(data['format_id'], str) or not isinstance(data.get('request_id', ''), str)):
            raise serializers.ValidationError({'detail': 'Aktarım bilgilerini kontrol edin.'})
        values = super().to_internal_value(data)
        for key in ('format_id', 'request_id'):
            if key in values and str(values[key]) != data[key].lower():
                raise serializers.ValidationError({key: 'Geçerli bir UUID girin.'})
        return values


class HistoricalImportInput(HistoricalPreviewInput):
    request_id = serializers.UUIDField()


class RowError(serializers.Serializer):
    row = serializers.IntegerField()
    message = serializers.CharField()


class HistoricalResult(serializers.Serializer):
    errors = RowError(many=True)
    created = serializers.IntegerField()


class ImportConflict(APIException):
    status_code = 409
    default_detail = 'Bu istek kimliği farklı bir aktarım için kullanıldı.'


def parse_date(value, today):
    try:
        day = date.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    if day.isoformat() == value and date(1900, 1, 1) <= day <= today:
        return day
    return None


def parse_rows(rows):
    today = timezone.localdate(timezone=REPORT_ZONE)
    parsed, errors = [], defaultdict(list)
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict) or set(row) != {'number', 'date'}:
            errors[index].append('Yalnızca belge numarası ve tarihi girin.')
            row = row if isinstance(row, dict) else {}
        raw = row.get('number')
        number = raw.strip(EDGE_SPACE) if isinstance(raw, str) and not INVALID_NUMBER.search(raw) else ''
        if not 1 <= len(number) <= 200:
            errors[index].append('Numara 1–200 karakter olmalı ve denetim karakteri içermemeli.')
            number = ''
        day = parse_date(row.get('date'), today)
        if day is None:
            errors[index].append('1900-01-01 ile bugün arasında geçerli bir tarih girin.')
        parsed.append((number, day))
    return parsed, errors


def row_errors(rows, errors):
    """Check exact numbers globally, including cancelled and other formats' records."""
    counts = Counter(number for number, _ in rows if number)
    occupied = set(GeneratedDocument.objects.filter(document_number__in=counts).order_by().values_list(
        'document_number', flat=True,
    ))
    for index, (number, _) in enumerate(rows, 1):
        if number in occupied:
            errors[index].insert(0, 'Numara zaten kayıtlı.')
        if counts[number] > 1:
            errors[index].insert(0, 'Numara bu listede tekrarlanıyor.')
    return [{'row': index, 'message': ' '.join(errors[index])} for index in sorted(errors)]


def save_rows(snapshot, rows, user, request_id):
    """Revalidate under the generation lock. The unique index also arbitrates other formats."""
    payload = [str(snapshot.pk), [(number, day.isoformat()) for number, day in rows]]
    digest = hashlib.sha256(json.dumps(payload).encode()).hexdigest()
    with snapshot.get_generator().generation_lock(), transaction.atomic():
        fmt = get_object_or_404(DocumentFormat.objects.select_for_update(), pk=snapshot.pk)
        batch, created = HistoricalImport.objects.get_or_create(
            imported_by=user, request_id=request_id,
            defaults={'imported_by_username': user.get_username(), 'request_hash': digest},
        )
        if not created:
            if batch.request_hash != digest:
                raise ImportConflict()
            return []
        errors = row_errors(rows, defaultdict(list))
        if errors:
            transaction.set_rollback(True)
            return errors
        # The list displays the most recently registered row first, independent of date.
        documents = [
            GeneratedDocument(format=fmt, historical_import=batch, document_number=number,
                              generated_at=datetime.combine(day, time(12), REPORT_ZONE))
            for number, day in rows
        ]
        try:
            with transaction.atomic():
                GeneratedDocument.objects.bulk_create(documents)
        except IntegrityError:
            errors = row_errors(rows, defaultdict(list))
            if not errors:
                raise
            transaction.set_rollback(True)
            return errors
        return []


def process(request, serializer_class):
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = serializer.validated_data
    fmt = get_object_or_404(DocumentFormat.objects.only('pk'), pk=data['format_id'])
    rows, invalid = parse_rows(data['rows'])
    if invalid or 'request_id' not in data:
        errors = row_errors(rows, invalid)
        created = 0
    else:
        errors = save_rows(fmt, rows, request.user, data['request_id'])
        created = 0 if errors else len(rows)
    return Response({'errors': errors, 'created': created}, headers={'Cache-Control': 'private, no-store'})


class HistoricalPreview(APIView):
    permission_classes = [IsAdminUser, ApplicationAvailable]

    @extend_schema(request=HistoricalPreviewInput, responses=HistoricalResult)
    def post(self, request):
        """Validate 1–100 rows without reserving any numbers. Errors are one-based."""
        return process(request, HistoricalPreviewInput)


class HistoricalCreate(APIView):
    permission_classes = [IsAdminUser, ApplicationAvailable]

    @extend_schema(request=HistoricalImportInput, responses=HistoricalResult)
    def post(self, request):
        """Import the entire batch once for this administrator and request UUID."""
        return process(request, HistoricalImportInput)
