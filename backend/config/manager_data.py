"""Verified backups and rollback for Manager-owned deployment changes."""

import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import tempfile
import time
from contextlib import ExitStack, closing
from datetime import datetime, timezone
from pathlib import Path


def unlinked(path: Path) -> None:
    for item in (path, *path.parents):
        try:
            metadata = item.lstat()
        except FileNotFoundError:
            continue
        if item.is_symlink() or getattr(metadata, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise OSError(f"Bağlantı veya yönlendirme kullanılamaz: {item}")


def restrict(directory: Path) -> None:
    if os.name != "nt":
        directory.chmod(0o700)
        return
    system = Path(os.environ["SystemRoot"]) / "System32"
    result = subprocess.run([system / "whoami.exe", "/user", "/fo", "csv", "/nh"],
                            capture_output=True, text=True, check=True, timeout=10)
    sid = re.search(r"S-1-(?:\d+-)*\d+", result.stdout)
    if sid is None:
        raise OSError("Geçerli Windows hesabı belirlenemedi.")
    subprocess.run([system / "icacls.exe", directory, "/inheritance:r", "/grant:r",
                    f"*{sid.group()}:(OI)(CI)F"],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)


def backup_directory(root: Path, prefix: str) -> Path:
    unlinked(root)
    root.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    directory = Path(tempfile.mkdtemp(prefix=f"{prefix}-{timestamp}-", dir=root))
    restrict(directory)
    return directory


def backup_sqlite(database: Path, root: Path) -> Path:
    unlinked(database)
    if not database.is_file():
        raise OSError("Yedeklenecek SQLite dosyası bulunamadı.")
    directory = backup_directory(root, "sqlite")
    target = directory / database.name
    temporary = directory / "backup.tmp"
    deadline = time.monotonic() + 120

    def progress(_status, _remaining, _total):
        if time.monotonic() >= deadline:
            raise OSError("SQLite yedeği zaman aşımına uğradı.")

    try:
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as source, \
                closing(sqlite3.connect(temporary)) as destination:
            source.backup(destination, pages=256, progress=progress)
            if destination.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise OSError("SQLite yedeği bütünlük kontrolünden geçemedi.")
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return target


TLS_BACKUP_NAMES = ("certificate.pem", "private-key.pem")


def digest(data: bytes | None) -> str | None:
    return hashlib.sha256(data).hexdigest() if data is not None else None


def durable_write(path: Path, data: bytes) -> None:
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def recover_tls(cert: Path, key: Path, backups: Path) -> None:
    """Undo a previous publication if it did not reach the commit point."""
    unlinked(cert)
    unlinked(key)
    targets = (cert.resolve(), key.resolve())
    unlinked(backups)
    for journal in backups.glob("tls-*/pending.json"):
        unlinked(journal)
        record = json.loads(journal.read_text(encoding="utf-8"))
        stored_paths = tuple(Path(value) for value in record["targets"])
        if stored_paths != targets:
            if set(stored_paths).intersection(targets):
                raise OSError(f"Bu dosya başka bir yarım kalan TLS işlemine ait. Yedek: {journal.parent}")
            continue
        restore = {}
        for target, name, old, new in zip(targets, TLS_BACKUP_NAMES, record["old"], record["new"], strict=True):
            unlinked(target)
            current = digest(target.read_bytes() if target.exists() else None)
            if current == old:
                continue
            if current != new:
                raise OSError(f"TLS dosyası işlem dışında değişti. Yedek: {journal.parent}")
            previous = journal.parent / name
            unlinked(previous)
            data = previous.read_bytes() if old is not None else None
            if digest(data) != old:
                raise OSError(f"TLS yedeği doğrulanamadı. Yedek: {journal.parent}")
            restore[target] = data
        for target, contents in restore.items():
            if contents is None:
                target.unlink()
            else:
                with tempfile.TemporaryDirectory(prefix=".numarator-tls-", dir=target.parent) as temporary:
                    directory = Path(temporary)
                    restrict(directory)
                    staged = directory / "previous.pem"
                    durable_write(staged, contents)
                    os.replace(staged, target)
        journal.unlink()


def publish_tls(cert: Path, key: Path, certificate: bytes, private_key: bytes,
                backups: Path, *, replace_existing: bool) -> Path | None:
    targets = (cert, key)
    for target in targets:
        unlinked(target)
        if target.exists() and not target.is_file():
            raise OSError("TLS hedefi dosya olmalı.")
    if cert.resolve() == key.resolve() or (cert.exists() and key.exists() and cert.samefile(key)):
        raise OSError("Sertifika ve anahtar için farklı yollar seçin.")
    recover_tls(cert, key, backups)
    previous = {target: target.read_bytes() for target in targets if target.exists()}
    if previous and not replace_existing:
        raise OSError("Seçili TLS dosyalarını değiştirmek için onay gerekir.")
    backup = backup_directory(backups, "tls")
    for target, name in zip(targets, TLS_BACKUP_NAMES):
        if target in previous:
            copy = backup / name
            durable_write(copy, previous[target])
            if copy.read_bytes() != previous[target]:
                raise OSError("TLS yedeği doğrulanamadı.")
    with ExitStack() as stack:
        staged = {}
        next_pair = (certificate, private_key)
        for target, contents in zip(targets, next_pair):
            target.parent.mkdir(parents=True, exist_ok=True)
            directory = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix=".numarator-tls-",
                                                                             dir=target.parent)))
            restrict(directory)
            staged[target] = staged_file = directory / "new.pem"
            durable_write(staged_file, contents)
        record = {"targets": [str(target.resolve()) for target in targets],
                  "old": [digest(previous.get(target)) for target in targets],
                  "new": [digest(contents) for contents in next_pair]}
        pending = backup / "pending.json"
        record_file = backup / "record.tmp"
        durable_write(record_file, json.dumps(record).encode("utf-8"))
        os.replace(record_file, pending)
        try:
            for target in targets:
                if target.exists() != (target in previous) or (
                        target in previous and target.read_bytes() != previous[target]):
                    raise OSError("TLS dosyası işlem sırasında değişti.")
                try:
                    os.replace(staged[target], target)
                except PermissionError as error:
                    raise PermissionError(
                        f"TLS dosyası değiştirilemedi ({target}). Dosyayı kullanan uygulamaları kapatın, "
                        "yazma izinlerini kontrol edip yeniden deneyin."
                    ) from error
            pending.unlink()
        except OSError:
            try:
                recover_tls(cert, key, backups)
            except OSError as error:
                raise OSError(f"TLS geri yüklenemedi. Yedek: {backup}") from error
            raise
    if not previous:
        try:
            backup.rmdir()
        except OSError:
            pass
        return None
    return backup
