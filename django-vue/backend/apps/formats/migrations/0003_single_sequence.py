"""Unify live sequence segments without touching counters or historical versions."""
from django.db import migrations


def unify_sequences(apps, schema_editor):
    formats = apps.get_model('formats', 'DocumentFormat')._base_manager.using(schema_editor.connection.alias)
    for fmt in formats.only('pk', 'segments_config').iterator():
        segments = fmt.segments_config
        if not isinstance(segments, list):
            continue
        changed = False
        for segment in segments:
            if isinstance(segment, dict) and segment.get('type') == 'yearly_sequence':
                segment['type'] = 'sequence'
                if segment.get('label') == 'Yearly Sequence':
                    segment['label'] = 'Sequence'
                changed = True
        if changed:
            formats.filter(pk=fmt.pk).update(segments_config=segments)


class Migration(migrations.Migration):
    dependencies = [('formats', '0002_yearly_sequences')]
    operations = [migrations.RunPython(unify_sequences, migrations.RunPython.noop)]
