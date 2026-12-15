"""Secret-conscious offline ZIP packaging."""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import tempfile
import zipfile
from collections.abc import Callable
from pathlib import Path

from .dependencies import require_files
from .model import LauncherError, Project, Scope
from .offline_manifest import (
    MANIFEST_NAME,
    is_ephemeral_npm_cache_path,
    verify_offline_manifest,
)

EXCLUDED_NAMES = {
    ".env", ".env.local", ".dev-secret-key", ".native-build.json", ".ds_store", "db.sqlite3",
    ".npmrc", "pip.ini", ".pypirc", ".git-credentials",
}
EXCLUDED_PARTS = {
    ".git",
    ".venv",
    "__pycache__",
    "node_modules",
    "dist",
    "logs",
    "media",
    "private_documents",
    "staticfiles",
    ".manager-build",
    ".aws",
    ".agents",
    ".codex",
    "backups",
    "output",
    "offline",
}
EXCLUDED_SUFFIXES = {
    ".7z",
    ".bak",
    ".db",
    ".dump",
    ".env",
    ".crt",
    ".cer",
    ".key",
    ".log",
    ".p12",
    ".pem",
    ".pfx",
    ".pyc",
    ".rar",
    ".sql",
    ".sqlite",
    ".sqlite3",
    ".tar",
    ".tgz",
    ".zip",
}


def package_offline(
    project: Project, scope: Scope, offline_dir: Path, output: Path
) -> None:
    scope.require_any()
    if (output.parent.resolve() / output.name).is_relative_to(offline_dir.resolve()):
        raise LauncherError("offline ZIP output must be outside the offline dependency directory")
    verify_offline_manifest(project, scope, offline_dir)
    source_files = tracked_source_files(project)
    entries = [(path, path.relative_to(project.root)) for path in source_files]
    entries.extend(offline_dependency_entries(scope, offline_dir))
    write_zip(output, entries, allowed_roots=(project.root, offline_dir))
    print(f"[ok] offline package created: {output}")


def offline_dependency_entries(
    scope: Scope, offline_dir: Path
) -> list[tuple[Path, Path]]:
    manifest = offline_dir / MANIFEST_NAME
    if not manifest.is_file():
        raise LauncherError("offline dependency manifest is missing")
    dependencies = [(manifest, Path("offline") / MANIFEST_NAME)]
    if scope.backend:
        wheels = offline_dir / "wheels"
        require_files(wheels, "offline Python wheels")
        dependencies.extend(mapped_tree(wheels, Path("offline/wheels")))
    if scope.frontend:
        cache = offline_dir / "npm-cache"
        require_files(cache, "offline npm cache")
        dependencies.extend(
            mapped_tree(
                cache,
                Path("offline/npm-cache"),
                exclude=lambda path: is_ephemeral_npm_cache_path(path, offline_dir),
            )
        )
    return dependencies


def tracked_source_files(project: Project) -> list[Path]:
    completed = subprocess.run(
        ["git", "-C", str(project.root), "ls-files"],
        check=False,
        capture_output=True,
        text=True,
    )
    if completed.returncode:
        raise LauncherError("Git repository metadata is required for safe packaging")
    files = [project.root / line for line in completed.stdout.splitlines() if line]
    launcher_files = [
        project.root / "launcher.py",
        project.root / "scripts/__init__.py",
        project.root / "scripts/test_launcher.py",
        project.root / "scripts/test_native.py",
        project.root / "scripts/launcher/__init__.py",
        project.root / "scripts/launcher/cli.py",
        project.root / "scripts/launcher/dependencies.py",
        project.root / "scripts/launcher/model.py",
        project.root / "scripts/launcher/offline_manifest.py",
        project.root / "scripts/launcher/packaging.py",
        project.root / "scripts/launcher/parser.py",
        project.root / "scripts/launcher/process.py",
        project.root / "scripts/launcher/runtime.py",
        project.root / "scripts/launcher/production.py",
        project.root / "scripts/launcher/quickstart.py",
        project.root / "scripts/launcher/quickstart_state.py",
        project.root / "scripts/launcher/readiness.py",
        project.root / "scripts/launcher/windows_process.py",
        project.root / "scripts/launcher/windows_child.py",
        project.root / "scripts/test_quickstart.py",
        project.root / "scripts/test_runtime.py",
        project.root / "scripts/test_production_prepare.py",
        project.root / "scripts/test_windows_entrypoints.py",
        project.root / "scripts/test_windows_process.py",
        project.root / "scripts/test_readiness_chain.py",
        project.root / "start-local.bat",
        project.root / "start-prod.bat",
        project.root / "docs/windows-quickstart.md",
        project.backend / "requirements/native.txt",
        project.backend / "config/native_asgi.py",
        project.backend / "config/native_frontend.py",
        project.backend / "config/native_lock.py",
        project.backend / "config/native_runtime.py",
        project.backend / "config/initial_admin.py",
        project.backend / "config/native_serialization.py",
        project.backend / "config/native_tls.py",
        project.backend / "config/native_urls.py",
        project.backend / "config/settings/native.py",
        project.backend / "config/settings/native_environment.py",
        project.root / "docs/launcher-production.md",
        project.root / "docs/production.env.example",
    ]
    for path in launcher_files:
        if path.is_file():
            files.append(path)
    return sorted({path for path in files if path.is_file() and source_path_allowed(path.relative_to(project.root))})


def packageable(path: Path) -> bool:
    return path.is_file() and source_path_allowed(path)


def source_path_allowed(path: Path) -> bool:
    name = path.name.casefold()
    unsafe_env = name.startswith(".env") and not name.endswith(
        (".example", ".sample")
    )
    sqlite_sidecar = any(marker in name for marker in (".sqlite3-", ".sqlite-", ".db-"))
    if unsafe_env or sqlite_sidecar or name in EXCLUDED_NAMES or path.suffix.lower() in EXCLUDED_SUFFIXES:
        return False
    return not {part.casefold() for part in path.parts}.intersection(EXCLUDED_PARTS)


def mapped_tree(
    source: Path,
    destination: Path,
    *,
    exclude: Callable[[Path], bool] | None = None,
) -> list[tuple[Path, Path]]:
    return [
        (path, destination / path.relative_to(source))
        for path in source.rglob("*")
        if path.is_file() and not (exclude and exclude(path))
    ]


def write_zip(
    output: Path,
    entries: list[tuple[Path, Path]],
    *,
    allowed_roots: tuple[Path, ...],
) -> None:
    """Publish a complete ZIP under an unused name, without overwriting a racing writer."""
    output = output.expanduser()
    if output.suffix.lower() != ".zip" or output.exists() or output.is_symlink():
        raise LauncherError("choose an unused .zip output path")
    output = output.parent.resolve() / output.name
    roots = tuple(root.expanduser().resolve() for root in allowed_roots)
    unique: dict[str, Path] = {}
    for source, archive_path in entries:
        archive_name = safe_archive_name(archive_path)
        resolved_source = safe_source_file(source, roots)
        if archive_name in unique and unique[archive_name] != resolved_source:
            raise LauncherError(f"duplicate archive path: {archive_name}")
        unique[archive_name] = resolved_source
    if not unique:
        raise LauncherError("no files were selected for packaging")
    _publish_archive(output, unique)


def _publish_archive(output: Path, entries: dict[str, Path]) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".numarator-zip-", dir=output.parent) as temporary:
        staging = Path(temporary) / "archive.zip"
        _write_archive(staging, entries)
        try:
            if os.name == "nt":
                staging.rename(output)  # Windows rename fails if a destination exists.
            else:
                os.link(staging, output)  # POSIX rename would replace the destination.
        except FileExistsError as error:
            raise LauncherError("choose an unused .zip output path") from error


def _write_archive(staging: Path, entries: dict[str, Path]) -> None:
    with zipfile.ZipFile(staging, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for archive_name, source in sorted(entries.items()):
            info = zipfile.ZipInfo(archive_name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            with source.open("rb") as input_file, archive.open(info, "w") as output_file:
                shutil.copyfileobj(input_file, output_file, length=1024 * 1024)


def safe_archive_name(path: Path) -> str:
    if path.is_absolute() or not path.parts or ".." in path.parts:
        raise LauncherError("archive entries must use safe relative paths")
    return path.as_posix()


def safe_source_file(path: Path, roots: tuple[Path, ...]) -> Path:
    lexical = path.expanduser().absolute()
    matching_root = next((root for root in roots if lexical.is_relative_to(root)), None)
    if matching_root is None:
        raise LauncherError("archive source is outside the allowed roots")
    current = matching_root
    for part in lexical.relative_to(matching_root).parts:
        current = current / part
        try:
            info = current.lstat()
        except OSError as error:
            raise LauncherError("archive source is unavailable") from error
        if current.is_symlink() or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise LauncherError("symbolic links are not allowed in packages")
    try:
        resolved = lexical.resolve(strict=True)
    except OSError as error:
        raise LauncherError("archive source is unavailable") from error
    if not resolved.is_relative_to(matching_root) or not resolved.is_file():
        raise LauncherError("archive source escaped its allowed root")
    return resolved
