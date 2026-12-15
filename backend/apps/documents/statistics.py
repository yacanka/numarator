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


def daily_activity(queryset, today):
    """Return twelve months of local dates, including days without documents."""
    from django.db.models.functions import TruncDate

    previous_year = today.replace(year=today.year - 1, day=28 if (today.month, today.day) == (2, 29) else today.day)
    start = previous_year + timedelta(days=1)
    counts = dict(
        queryset.filter(generated_at__gte=midnight(start), generated_at__lt=midnight(today + timedelta(days=1)))
        .annotate(day=TruncDate('generated_at')).values('day').annotate(total=Count('pk'))
        .order_by().values_list('day', 'total')
    )
    days = (start + timedelta(days=i) for i in range((today - start).days + 1))
    return [{'date': day, 'count': counts.get(day, 0)} for day in days]
