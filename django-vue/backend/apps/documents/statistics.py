"""Statistics use local calendar boundaries, including a Monday-based week."""

from datetime import datetime, time, timedelta

from django.db.models import Count, Q
from django.utils import timezone


def midnight(day):
    return timezone.make_aware(datetime.combine(day, time.min))


def dashboard_documents(today):
    from .models import GeneratedDocument

    # A valid Istanbul document date can fall on tomorrow's server calendar.
    return GeneratedDocument.objects.filter(
        Q(historical_import__isnull=False) | Q(generated_at__lt=midnight(today + timedelta(days=1))),
    )


def document_counts(queryset, today):
    def generated_since(day):
        return Count('pk', filter=Q(historical_import__isnull=True, generated_at__gte=midnight(day)))

    return queryset.aggregate(
        total_generated=Count('pk'),
        active_count=Count('pk', filter=Q(status='active')),
        cancelled_count=Count('pk', filter=Q(status='cancelled')),
        used_count=Count('pk', filter=Q(status='used')),
        today_count=generated_since(today),
        this_week_count=generated_since(today - timedelta(days=today.weekday())),
        this_month_count=generated_since(today.replace(day=1)),
    )


def daily_activity(queryset, today):
    """Return twelve months of local dates, including days without documents."""
    from django.db.models.functions import TruncDate

    previous_year = today.replace(year=today.year - 1, day=28 if (today.month, today.day) == (2, 29) else today.day)
    start = previous_year + timedelta(days=1)
    counts = dict(
        queryset.filter(historical_import__isnull=True, generated_at__gte=midnight(start),
                        generated_at__lt=midnight(today + timedelta(days=1)))
        .annotate(day=TruncDate('generated_at')).values('day').annotate(total=Count('pk'))
        .order_by().values_list('day', 'total')
    )
    days = (start + timedelta(days=i) for i in range((today - start).days + 1))
    return [{'date': day, 'count': counts.get(day, 0)} for day in days]
