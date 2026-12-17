from django.apps import AppConfig
from django.db.models.signals import post_migrate


def seed_system_statuses(sender, using, apps=None, **kwargs):
    """Restore built-ins on an empty database, e.g. after a test database flush."""
    from .models import DocumentStatus, SYSTEM_STATUSES

    try:
        model = apps.get_model('documents', 'DocumentStatus') if apps else DocumentStatus
    except LookupError:
        return
    rows = model.objects.using(using)
    if not rows.exists():
        rows.bulk_create([
            model(code=code, name=name, color=color, order=order)
            for order, (code, name, color) in enumerate(SYSTEM_STATUSES)
        ])


class DocumentsConfig(AppConfig):
    """Application configuration for generated document records."""

    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.documents'

    def ready(self):
        post_migrate.connect(seed_system_statuses, sender=self)
