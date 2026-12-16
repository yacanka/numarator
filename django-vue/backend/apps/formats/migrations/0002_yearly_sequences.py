"""Carry legacy global counters forward without renumbering issued documents."""

from django.db import migrations
from django.utils import timezone


def use_yearly_period(apps, schema_editor):
    alias = schema_editor.connection.alias
    formats = apps.get_model('formats', 'DocumentFormat').objects.using(alias)
    sequences = apps.get_model('formats', 'FormatSequence').objects.using(alias)
    for fmt in formats.filter(sequence_reset_period='never', is_deleted=False).iterator():
        if not isinstance(fmt.segments_config, list):
            continue
        if not any(isinstance(s, dict) and s.get('type') == 'yearly_sequence'
                   for s in fmt.segments_config):
            continue
        # Without a rendered year the first reset would repeat issued numbers.
        if not any(
            isinstance(s, dict) and s.get('type') == 'date'
            and isinstance(s.get('config', {}), dict)
            and s.get('config', {}).get('format', 'YYYY') in ('YYYY', 'YY', 'YYYYMMDD', 'DDMMYYYY', 'YYYYMM')
            for s in fmt.segments_config
        ):
            continue
        old = sequences.filter(format_id=fmt.pk, period_key='ALL').first()
        if old:
            year = str(timezone.localdate(old.updated_at).year)
            current, created = sequences.get_or_create(
                format_id=fmt.pk, period_key=year,
                defaults={'current_value': old.current_value, 'step': fmt.sequence_step},
            )
            if not created and current.current_value < old.current_value:
                sequences.filter(pk=current.pk).update(current_value=old.current_value)
        formats.filter(pk=fmt.pk).update(sequence_reset_period='yearly')


class Migration(migrations.Migration):
    dependencies = [('formats', '0001_initial')]
    # Earlier code already supports the yearly period. Keep counters on rollback.
    operations = [migrations.RunPython(use_yearly_period, migrations.RunPython.noop)]
