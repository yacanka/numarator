"""Private backend commands invoked by the desktop Manager over pipes."""

import argparse
import ipaddress
import json
import os
import sqlite3
import sys
import tempfile
from contextlib import closing, nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path

from django.contrib.auth import get_user_model, password_validation
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import DatabaseError, connection, transaction
from django.db.migrations.executor import MigrationExecutor

from .manager_data import backup_sqlite, publish_tls, recover_tls, unlinked


def sqlite_path() -> Path | None:
    if connection.vendor != "sqlite":
        return None
    name = str(connection.settings_dict["NAME"])
    if name == ":memory:" or name.startswith("file:"):
        raise CommandError("Manager kalıcı bir SQLite dosyası gerektirir.")
    path = Path(name).absolute()
    unlinked(path)
    return path


def pending_migrations() -> bool:
    executor = MigrationExecutor(connection)
    return bool(executor.migration_plan(executor.loader.graph.leaf_nodes()))


def require_new_database() -> None:
    path = sqlite_path()
    if path is None or path.exists():
        raise CommandError("Veritabanı bu sırada oluşturuldu. Ayarları kontrol edip tekrar deneyin.")


def inspect() -> None:
    path = sqlite_path()
    fresh = path is not None and not path.exists()
    pending = fresh or pending_migrations()
    users = get_user_model()
    active_admin = (not fresh and users._meta.db_table in connection.introspection.table_names()
                    and users._default_manager.filter(is_active=True, is_superuser=True).exists())
    print(json.dumps({"fresh": fresh, "pending": pending, "admin": active_admin,
                      "sqlite": path is not None}, ensure_ascii=False))


def manager_migrate(backups: Path | None, *, new_only: bool = False) -> None:
    path = sqlite_path()
    if path is None:
        raise CommandError("Bu veritabanını mevcut dağıtım araçlarıyla güncelleyin.")
    exists = path.exists()
    if exists and new_only:
        # The preceding Django checks can open and create an empty SQLite
        # file. Schema or data appearing during the checks is never migrated
        # on the authority of the first-run prompt.
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as existing:
            if existing.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
                raise CommandError("Veritabanı bu sırada oluşturuldu. Ayarları kontrol edip tekrar deneyin.")
        exists = False
    # MigrationExecutor creates an empty SQLite file if the database is new.
    if exists and pending_migrations():
        if backups is None:
            raise CommandError("Migration öncesi doğrulanmış bir SQLite yedeği gerekir.")
        backup = backup_sqlite(path, backups)
        print(f"[ok] SQLite yedeği doğrulandı. {backup}", flush=True)
    call_command("migrate", interactive=False)


def create_admin() -> None:
    payload = json.loads(sys.stdin.readline(16384))
    username, email, password = (payload.get(key, "") for key in ("username", "email", "password"))
    if not isinstance(password, str) or not password:
        raise CommandError("Parola gerekli.")
    users = get_user_model()
    with transaction.atomic():
        if users._default_manager.filter(is_active=True, is_superuser=True).exists():
            return
        admin = users(username=username, email=users._default_manager.normalize_email(email),
                      is_active=True, is_staff=True, is_superuser=True)
        try:
            # Exclude password from model validation. It is validated separately
            # and the clear-text value is never assigned to the model.
            admin.full_clean(exclude=["password"])
            password_validation.validate_password(password, admin)
        except ValidationError as error:
            raise CommandError(" ".join(error.messages)) from None
        admin.set_password(password)
        admin.save(force_insert=True)


def generate_tls(args) -> None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    from .manager_data import restrict
    from .native_tls import validate_tls

    address = ipaddress.IPv4Address(args.host)
    now = datetime.now(timezone.utc)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, str(address))])
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                   .public_key(key.public_key()).serial_number(x509.random_serial_number())
                   .not_valid_before(now - timedelta(minutes=5))
                   .not_valid_after(now + timedelta(days=365))
                   .add_extension(x509.SubjectAlternativeName([x509.IPAddress(address)]), critical=False)
                   .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                   .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                   .sign(key, hashes.SHA256()))
    pem = certificate.public_bytes(serialization.Encoding.PEM)
    private_key = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption())
    with tempfile.TemporaryDirectory(prefix="numarator-tls-") as temporary:
        directory = Path(temporary)
        restrict(directory)
        certificate_file, key_file = directory / "certificate.pem", directory / "private-key.pem"
        certificate_file.write_bytes(pem)
        key_file.write_bytes(private_key)
        validate_tls(certificate_file, key_file, args.host)
    backup = publish_tls(args.cert, args.key, pem, private_key, args.backups,
                         replace_existing=args.replace)
    if backup:
        print(f"TLS yedeği doğrulandı. {backup}")
    print("TLS dosyaları hazır. İstemcilerin yeni sertifikaya güvenmesi gerekir.")


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("inspect")
    sub.add_parser("admin")
    migrate = sub.add_parser("migrate")
    migrate.add_argument("--backups", type=Path)
    migrate.add_argument("--new-only", action="store_true")
    tls = sub.add_parser("tls")
    tls.add_argument("--host", required=True)
    tls.add_argument("--cert", type=Path, required=True)
    tls.add_argument("--key", type=Path, required=True)
    tls.add_argument("--backups", type=Path, required=True)
    tls.add_argument("--replace", action="store_true")
    recover = sub.add_parser("recover-tls")
    recover.add_argument("--cert", type=Path, required=True)
    recover.add_argument("--key", type=Path, required=True)
    recover.add_argument("--backups", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == "tls":
            generate_tls(args)
            return 0
        if args.action == "recover-tls":
            recover_tls(args.cert, args.key, args.backups)
            return 0
        import django
        django.setup()
        lock = nullcontext()
        if os.environ.get("DJANGO_SETTINGS_MODULE") == "config.settings.native":
            from .native_lock import instance_lock
            from .settings.native_environment import data_dir
            lock = instance_lock(data_dir)
        with lock:
            if args.action == "inspect":
                inspect()
            elif args.action == "admin":
                create_admin()
            else:
                if args.new_only:
                    require_new_database()
                call_command("check")
                manager_migrate(args.backups, new_only=args.new_only)
        return 0
    except (CommandError, ImproperlyConfigured, DatabaseError, OSError, ValueError) as error:
        print(f"[error] {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
