from django.apps import AppConfig
from django.db.models.signals import post_migrate


class CoreConfig(AppConfig):
    """Application configuration for shared core utilities."""

    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.core'

    def ready(self):
        from .permissions import seed_roles
        post_migrate.connect(seed_roles, sender=self)
