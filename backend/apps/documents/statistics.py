"""Statistics use local calendar boundaries, including a Monday-based week."""

from datetime import datetime, time, timedelta

from django.db.models import Count, Q
from django.utils import timezone


def midnight(day):
    return timezone.make_aware(datetime.combine(day, time.min))


def document_counts(queryset, today):
    return queryset.aggregate(
        total_generated=Count('pk'),
        active_count=Count('pk', filter=Q(status='active')),
        cancelled_count=Count('pk', filter=Q(status='cancelled')),
        used_count=Count('pk', filter=Q(status='used')),
        today_count=Count('pk', filter=Q(generated_at__gte=midnight(today))),
        this_week_count=Count('pk', filter=Q(generated_at__gte=midnight(today - timedelta(days=today.weekday())))),
        this_month_count=Count('pk', filter=Q(generated_at__gte=midnight(today.replace(day=1)))),
    )
