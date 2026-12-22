"""Admin analysis. A generated number counts once, regardless of its current status."""
from collections import Counter
from datetime import datetime, time

from django.db import connection, transaction
from django.db.models import Count, Max, Q
from django.db.models.functions import ExtractHour, TruncDate
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response
from rest_framework.views import APIView

from .export import REPORT_ZONE
from .models import DocumentStatus, GeneratedDocument


class AnalysisFilters(serializers.Serializer):
    date_from = serializers.DateField(required=False, input_formats=['%Y-%m-%d'])
    date_to = serializers.DateField(required=False, input_formats=['%Y-%m-%d'])
    category = serializers.IntegerField(required=False, min_value=1, max_value=2**63 - 1)
    format_id = serializers.UUIDField(required=False)
    generated_by = serializers.IntegerField(required=False, min_value=1, max_value=2**63 - 1)
    source = serializers.ChoiceField(required=False, choices=['manual', 'integration'])

    def validate(self, attrs):
        start, end = attrs.get('date_from'), attrs.get('date_to')
        for field in ('date_from', 'date_to'):
            if field in attrs and attrs[field].isoformat() != self.initial_data[field]:
                raise serializers.ValidationError('Tarihi YYYY-AA-GG biçiminde girin.')
        if start and end and start > end:
            raise serializers.ValidationError('Başlangıç tarihi bitiş tarihinden sonra olamaz.')
        return attrs


class DayCount(serializers.Serializer):
    date = serializers.DateField()
    count = serializers.IntegerField()


class HourCount(serializers.Serializer):
    weekday = serializers.IntegerField()
    hour = serializers.IntegerField()
    count = serializers.IntegerField()


class StatusCount(serializers.Serializer):
    code = serializers.CharField()
    name = serializers.CharField()
    color = serializers.CharField()
    count = serializers.IntegerField()


class FormatCount(serializers.Serializer):
    id = serializers.UUIDField()
    code = serializers.CharField()
    name = serializers.CharField()
    count = serializers.IntegerField()


class UserCount(serializers.Serializer):
    id = serializers.IntegerField()
    username = serializers.CharField()
    last_at = serializers.DateTimeField()
    count = serializers.IntegerField()


class AnalysisReport(serializers.Serializer):
    total = serializers.IntegerField()
    manual = serializers.IntegerField()
    integration = serializers.IntegerField()
    first_day = serializers.DateField(allow_null=True)
    days = DayCount(many=True)
    hours = HourCount(many=True)
    statuses = StatusCount(many=True)
    formats = FormatCount(many=True)
    users = UserCount(many=True)


def matching_documents(filters):
    documents = GeneratedDocument.objects.filter(historical_import__isnull=True)
    start, end = filters.get('date_from'), filters.get('date_to')
    if start and start != start.min:
        documents = documents.filter(generated_at__gte=datetime.combine(start, time.min, REPORT_ZONE))
    if end:
        documents = documents.filter(generated_at__lte=datetime.combine(end, time.max, REPORT_ZONE))
    if 'category' in filters:
        documents = documents.filter(format__category_id=filters['category'])
    if 'format_id' in filters:
        documents = documents.filter(format_id=filters['format_id'])
    if 'source' in filters:
        documents = documents.filter(source_credential__isnull=filters['source'] == 'manual')
    if 'generated_by' in filters:
        if filters.get('source') == 'integration':
            return documents.none()
        documents = documents.filter(generated_by_id=filters['generated_by'], source_credential__isnull=True)
    return documents


def time_counts(documents):
    # Aggregate at most 24 buckets per local day before combining matching weekdays.
    buckets = documents.values(
        day=TruncDate('generated_at', tzinfo=REPORT_ZONE), hour=ExtractHour('generated_at', tzinfo=REPORT_ZONE),
    ).annotate(count=Count('pk')).order_by('day')
    days, hours = Counter(), Counter()
    for row in buckets.iterator():
        days[row['day']] += row['count']
        hours[row['day'].weekday(), row['hour']] += row['count']
    return {
        'first_day': next(iter(days), None),
        'days': [{'date': date, 'count': count} for date, count in days.items()],
        'hours': [{'weekday': day, 'hour': hour, 'count': count} for (day, hour), count in sorted(hours.items())],
    }


def status_counts(documents):
    rows = documents.values('status').annotate(
        count=Count('pk'), integration=Count('pk', filter=Q(source_credential__isnull=False)),
    ).order_by()
    counts = {row['status']: row['count'] for row in rows}
    statuses = [
        {**status, 'count': counts.get(status['code'], 0)}
        for status in DocumentStatus.objects.values('code', 'name', 'color')
    ]
    total = sum(counts.values())
    integration = sum(row['integration'] for row in rows)
    return {
        'total': total, 'integration': integration, 'manual': total - integration,
        'statuses': sorted(statuses, key=lambda item: (-item['count'], item['code'])),
    }


def format_counts(documents):
    rows = documents.values('format_id', 'format__code', 'format__name').annotate(
        count=Count('pk'),
    ).order_by('-count', 'format__code')
    return [
        {'id': row['format_id'], 'code': row['format__code'], 'name': row['format__name'], 'count': row['count']}
        for row in rows
    ]


def user_counts(documents):
    rows = documents.filter(source_credential__isnull=True, generated_by__isnull=False).values(
        'generated_by_id', 'generated_by__username',
    ).annotate(count=Count('pk'), last_at=Max('generated_at')).order_by(
        '-count', 'generated_by__username', 'generated_by_id',
    )
    return [
        {'id': row['generated_by_id'], 'username': row['generated_by__username'],
         'count': row['count'], 'last_at': row['last_at']}
        for row in rows
    ]


class Analytics(APIView):
    permission_classes = [IsAdminUser]

    @extend_schema(parameters=[AnalysisFilters], responses=AnalysisReport)
    def get(self, request):
        filters = AnalysisFilters(data=request.query_params)
        filters.is_valid(raise_exception=True)
        documents = matching_documents(filters.validated_data)
        # Keep the different aggregates on a single snapshot during concurrent generation.
        start_snapshot = connection.vendor == 'postgresql' and not connection.in_atomic_block
        with transaction.atomic():
            if start_snapshot:
                with connection.cursor() as cursor:
                    cursor.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            report = {
                **status_counts(documents), **time_counts(documents),
                'formats': format_counts(documents), 'users': user_counts(documents),
            }
        return Response(AnalysisReport(report).data, headers={'Cache-Control': 'private, no-store'})
