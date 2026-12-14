"""Manager package-source configuration and installed-package checks."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

from scripts.launcher.dependencies import (
    ensure_virtual_environment, install, prepare_cached_npm, prepare_wheels, verify_npm_cache,
)
from scripts.launcher.model import LauncherError, Project, Scope
from scripts.launcher.offline_manifest import (
    file_sha256, https_source_url as source_url, lock_metadata, requirement_files, target_metadata,
    verify_offline_manifest, write_offline_manifest,
)
from scripts.launcher.process import required_tool, run
from scripts.launcher.quickstart import require_node
from scripts.launcher.quickstart_state import Paths, directory, read_json, save_json

PUBLIC_NPM = "https://registry.npmjs.org/"
PUBLIC_PYPI = "https://pypi.org/simple/"


def set_source(values: dict) -> str | None:
    source = values["source"]
    if source not in {"online", "corporate", "offline"}:
        raise LauncherError("Geçersiz paket kaynağı.")
    for key in ("PIP_EXTRA_INDEX_URL", "PIP_FIND_LINKS", "PIP_NO_INDEX", "PIP_TRUSTED_HOST",
                "NPM_CONFIG_REGISTRY", "NPM_CONFIG_OFFLINE", "NPM_CONFIG_STRICT_SSL",
                "NPM_CONFIG_REPLACE_REGISTRY_HOST"):
        os.environ.pop(key, None)
    registry = source_url(values["npm_registry"]) if source == "corporate" else PUBLIC_NPM
    # Package process configuration only. The worker has its own environment.
    os.environ.update(
        PIP_CONFIG_FILE=os.devnull,
        PIP_DISABLE_PIP_VERSION_CHECK="1",
        PIP_INDEX_URL=source_url(values["pip_index"]) if source == "corporate" else PUBLIC_PYPI,
        NPM_CONFIG_REGISTRY=registry,
        NPM_CONFIG_UPDATE_NOTIFIER="false",
        NPM_CONFIG_REPLACE_REGISTRY_HOST="npmjs",
        NPM_CONFIG_STRICT_SSL="true",
    )
    if source == "offline":
        os.environ["NPM_CONFIG_OFFLINE"] = "true"
    return registry if source == "corporate" else None


def offline_source(project: Project, values: dict) -> Path:
    path = Path(values["offline_dir"]).expanduser() if values["offline_dir"] else project.root / "offline"
    if not path.is_absolute():
        raise LauncherError("Offline paket klasörü için tam bir yol seçin.")
    return path


def install_packages(project: Project, paths: Paths, values: dict) -> None:
    """Keep normal pip/npm installs independent of the optional ZIP preparation."""
    require_node(project.root)
    set_source(values)
    mode = "offline" if values["source"] == "offline" else "online"
    offline = offline_source(project, values) if mode == "offline" else project.root / "offline"
    # npm ci replaces the shared node_modules used by both profiles and CLI shortcuts.
    for profile in ("development", "production"):
        receipt = paths.receipt(profile)
        if receipt.exists():
            save_json(receipt, {"version": 1, "status": "preparing"})
    install(project, Scope(), mode, offline)


def cache_path(paths: Paths, profile: str) -> Path:
    """Only Manager-owned profile directories are eligible for replacement or clearing."""
    if profile not in {"development", "production"}:
        raise LauncherError("Geçersiz önbellek profili.")
    path = paths.checkout / "packages" / profile
    for part in (paths.checkout, path.parent, path):
        reject_link(part)
    if path.resolve() != path.absolute():
        raise LauncherError("Paket önbelleği yolu güvenli değil.")
    return path


def cache_storage(paths: Paths, profile: str) -> Path:
    """Use extended Windows paths for the long SHA-512 filenames, after path checks."""
    path = cache_path(paths, profile)
    if os.name != "nt" or str(path).startswith("\\\\?\\"):
        return path
    if str(path).startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + str(path)[2:])
    return Path("\\\\?\\" + str(path))


def reject_link(path: Path) -> None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise LauncherError("Paket önbelleğinde dosya veya klasör bağlantısı kullanılamaz.")


def cache_files(root: Path) -> Iterator[Path]:
    if not root.exists():
        return
    for item in root.iterdir():
        reject_link(item)
        if item.is_dir():
            yield from cache_files(item)
        elif item.is_file():
            yield item


def cache_summary(paths: Paths, profile: str) -> str:
    root = cache_storage(paths, profile)
    wheels = npm = size = 0
    for file in cache_files(root):
        size += file.stat().st_size
        parts = file.relative_to(root).parts
        if parts[0] == "wheels" and file.suffix == ".whl":
            wheels += 1
        elif parts[:3] == ("npm-cache", "_cacache", "content-v2"):
            npm += 1
    return f"{wheels} Python, {npm} npm paketi · {size / 1024**2:.1f} MiB"


def clear_cache(paths: Paths, profile: str) -> None:
    """Called only after confirmation, under the checkout lock. Never follow an offline_dir."""
    root = cache_storage(paths, profile)
    if root.exists():
        check_owned_cache(root)
        shutil.rmtree(root)
    print("Seçili profilin paket önbelleği temizlendi.", flush=True)


def check_owned_cache(root: Path) -> None:
    if not root.exists():
        raise LauncherError("Bu profil için henüz paket hazırlanmadı.")
    for file in cache_files(root):
        relative = file.relative_to(root)
        if relative.parts[0] not in {"wheels", "npm-cache", "manager-cache.json", "manifest.json"}:
            raise LauncherError("Önbellekte başka dosyalar var. Kişisel dosyaları ayrı bir klasöre taşıyın.")
        if file.suffix.lower() == ".zip" or (file.name == "manifest.json" and len(relative.parts) > 1):
            raise LauncherError("Önbellek içinde başka bir arşiv veya manifest bulundu.")
    if not (root / "manager-cache.json").is_file():
        raise LauncherError("Klasör Manager önbelleği olarak tanınmadı. Klasör içeriğini kontrol edin.")


def cache_settings(project: Project, registry: str | None) -> dict:
    # Never persist the PyPI URL. A source change invalidates wheel reuse.
    index = os.environ["PIP_INDEX_URL"].encode("utf-8")
    return {"version": 1, "index": hashlib.sha256(index).hexdigest(), "registry": registry,
            "package_json": file_sha256(project.package_json), "target": target_metadata()}


def verify_cache(project: Project, paths: Paths, values: dict) -> Path:
    """Validate the selected bundle locally. Export must never start a download."""
    registry = set_source(values)
    if values["source"] == "offline":
        root = offline_source(project, values)
        verify_offline_manifest(project, Scope(), root)
        return root
    root = cache_storage(paths, project.environment)
    try:
        check_owned_cache(root)
        if read_json(root / "manager-cache.json") != cache_settings(project, registry):
            raise LauncherError("Paket kaynağı, Python sürümü veya package.json değişti.")
        manifest = verify_offline_manifest(project, Scope(), root)
        if manifest["toolchain"].get("npm_registry") != registry:
            raise LauncherError("npm kaynağı değişti.")
    except LauncherError as error:
        raise LauncherError(f"Önbellek eksik veya geçersiz. «Eksik paketleri indir» seçeneğini kullanın. {error}") from error
    return root


def verify_installation(project: Project, cache: Path) -> None:
    """Exercise both resolvers without changing the installed application."""
    run([sys.executable, "-m", "pip", "install", "--dry-run", "--ignore-installed", "--no-index",
         "--find-links", cache / "wheels", "-r", project.requirements], project.root)
    verify_npm_cache(project, cache / "npm-cache")
    print("Çevrimdışı kurulum için paketler doğrulandı.", flush=True)


def reusable_wheels(previous: Path, settings: dict, destination: Path) -> Path | None:
    try:
        old = read_json(previous / "manager-cache.json") or {}
        manifest = read_json(previous / "manifest.json") or {}
    except LauncherError:
        return None
    if any(old.get(key) != settings[key] for key in ("version", "index", "target")):
        return None
    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, list):
        return None
    hashes = {item.get("path"): item.get("sha256") for item in artifacts
              if isinstance(item, dict) and isinstance(item.get("path"), str)}
    for wheel in (previous / "wheels").glob("*.whl"):
        if wheel.is_file() and hashes.get("wheels/" + wheel.name) == file_sha256(wheel):
            destination.mkdir(exist_ok=True)
            shutil.copyfile(wheel, destination / wheel.name)
    return destination if destination.exists() else None


def prepare_cache(project: Project, paths: Paths, values: dict) -> Path:
    """Build privately and keep the last good cache until both dependency sets pass."""
    if values["source"] == "offline":
        raise LauncherError("İndirme için Online veya Kurumsal kaynağını seçin.")
    root = cache_storage(paths, project.environment)
    if root.exists():
        try:
            return verify_cache(project, paths, values)
        except LauncherError:
            check_owned_cache(root)
            print("Önbellek güncelleniyor. Kullanılabilir paketler korunacak.", flush=True)
    registry = set_source(values)
    settings = cache_settings(project, registry)
    locks = lock_metadata(project, Scope())
    directory(root.parent)
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".prepare-") as temporary:
        work = Path(temporary)
        stage = work / "new"
        reuse = reusable_wheels(root, settings, work / "reuse")
        prepare_wheels(project, stage / "wheels", reuse=reuse)
        prepare_cached_npm(project, stage / "npm-cache", root / "npm-cache")
        # The portable Manager also installs packages outside a Git checkout.
        commit = None if (project.root / ".git").exists() and shutil.which("git") else "unversioned"
        write_offline_manifest(project, Scope(), stage, npm_registry=registry, commit=commit)
        if settings != cache_settings(project, registry) or locks != lock_metadata(project, Scope()):
            raise LauncherError("Hazırlık sırasında bağımlılıklar değişti. Tekrar deneyin.")
        verify_offline_manifest(project, Scope(), stage)
        save_json(stage / "manager-cache.json", settings)
        replace_cache(stage, root)
    print("Paket önbelleği hazır.", flush=True)
    return root


def replace_cache(stage: Path, root: Path) -> None:
    # Keep the fallback outside TemporaryDirectory so even a failed rollback
    # cannot cause cleanup to remove the last complete cache.
    previous = root.with_suffix(".previous")
    if previous.exists() or previous.is_symlink():
        raise LauncherError(f"Önceki önbelleği kontrol edin. {previous}")
    if root.exists():
        reject_link(root)
        check_owned_cache(root)
        root.rename(previous)
    try:
        stage.rename(root)
    except OSError:
        if previous.exists():
            previous.rename(root)
        raise
    if previous.exists():
        reject_link(previous)
        check_owned_cache(previous)
        shutil.rmtree(previous)


def canonical_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def mismatched_python_pins(project: Project, versions: dict[str, str]) -> list[str]:
    """Constraints restrict installed versions without requiring a package to be present."""
    required = set(requirement_files(project.requirements, project.root, include_constraints=False))
    mismatches = []
    for file in requirement_files(project.requirements, project.root):
        for line in file.read_text(encoding="utf-8").splitlines():
            entry = re.fullmatch(r"\s*([\w.-]+)==([^\s#]+)\s*(?:#.*)?", line)
            if not entry:
                continue
            name, expected = entry.groups()
            installed = versions.get(canonical_name(name))
            if installed is None and file not in required:
                continue
            if installed != expected:
                mismatches.append(f"{name}=={expected}")
    return mismatches


def check_packages(project: Project) -> None:
    ensure_virtual_environment(project, create=False)
    result = run([project.python, "-m", "pip", "list", "--format=json", "--disable-pip-version-check"],
                 project.root, capture=True)
    versions = {canonical_name(row["name"]): row["version"] for row in json.loads(result.stdout)}
    missing = mismatched_python_pins(project, versions)
    if missing:
        print("Eksik veya farklı sürümde Python paketleri. " + ", ".join(missing), flush=True)
    try:
        run([project.python, "-m", "pip", "check"], project.root)
    except LauncherError:
        missing.append("pip check")
    require_node(project.root)
    try:
        run([required_tool("npm"), "ls", "--all"], project.frontend, capture=True)
    except LauncherError as error:
        print(f"Frontend paket denetimi başarısız. {error}", flush=True)
        missing.append("npm ls")
    lock = json.loads(project.package_lock.read_text(encoding="utf-8"))["packages"]
    for name in (*lock[""].get("dependencies", {}), *lock[""].get("devDependencies", {})):
        try:
            installed = json.loads((project.frontend / "node_modules" / name / "package.json").read_text("utf-8"))
        except (OSError, ValueError):
            installed = {}
        if installed.get("version") != lock["node_modules/" + name]["version"]:
            missing.append(name)
    if missing:
        raise LauncherError("Paket denetimi eksik veya uyuşmayan paketler buldu. Paketleri kurun.")
    print("Python ve frontend paketleri doğrulandı.", flush=True)
