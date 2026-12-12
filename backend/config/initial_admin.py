"""Create the first active administrator through the terminal or Manager."""

import getpass
import sys

from django.contrib.auth import get_user_model, password_validation
from django.contrib.auth.management import get_default_username
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.core.management.base import CommandError
from django.db import transaction


def has_active_admin() -> bool:
    return get_user_model()._default_manager.filter(is_active=True, is_superuser=True).exists()


@transaction.atomic
def create_initial_admin(username: str, email: str, password: str) -> None:
    """Validate both bootstrap paths without Django's optional password override."""
    if has_active_admin():
        return
    if not isinstance(password, str) or not password.strip():
        raise ValidationError('Parola gerekli.')
    users = get_user_model()
    admin = users(
        username=username, email=users._default_manager.normalize_email(email),
        is_active=True, is_staff=True, is_superuser=True,
    )
    admin.full_clean(exclude=['password'])
    password_validation.validate_password(password, admin)
    admin.set_password(password)
    admin.save(force_insert=True)


def ensure_initial_admin() -> None:
    """Prompt outside the transaction and never silently skip setup without a TTY."""
    if has_active_admin():
        return
    if not sys.stdin.isatty():
        raise CommandError('An active superuser is required; rerun setup in an interactive terminal')
    default = get_default_username()
    prompt = f'Username [{default}]: ' if default else 'Username: '
    while True:
        try:
            username = input(prompt) or default
            email = input('Email address: ')
            password = getpass.getpass()
            if password != getpass.getpass('Password (again): '):
                raise ValidationError('Passwords do not match.')
            create_initial_admin(username, email, password)
            return
        except EOFError:
            raise CommandError('Administrator setup cancelled.') from None
        except ValidationError as error:
            print('\n'.join(error.messages), file=sys.stderr)


def main() -> int:
    """Initialize Django with the settings selected by the calling launcher."""
    import django

    try:
        django.setup()
        ensure_initial_admin()
        return 0
    except (CommandError, ImproperlyConfigured) as error:
        print(f'[error] {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
