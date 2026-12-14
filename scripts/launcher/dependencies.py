"""Backend/frontend installation and offline-cache preparation."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from .model import LauncherError, Project, Scope
from .offline_manifest import (
    ensure_wheels_only,
    https_source_url,
    verify_offline_manifest,
    write_offline_manifest,
)
from .process import required_tool, run

MINIMUM_PYTHON = (3, 11)


def ensure_launcher_python() -> None:
    if sys.version_info[:2] < MINIMUM_PYTHON:
        raise LauncherError("Python 3.11 or newer is required")


def ensure_virtual_environment(project: Project, *, create: bool) -> None:
    ensure_launcher_python()
    if project.python.is_file():
        check_virtual_environment_version(project)
        return
    if not create:
        raise LauncherError("backend/.venv is missing; run `python launcher.py setup`")
    if project.venv.exists():
        raise LauncherError(f"incomplete virtual environment: {project.venv}")
    run([sys.executable, "-m", "venv", project.venv], project.root)
    check_virtual_environment_version(project)


def check_virtual_environment_version(project: Project) -> None:
    script = "import sys; print('.'.join(map(str, sys.version_info[:3])))"
    completed = run([project.python, "-c", script], project.root, capture=True)
    version = tuple(int(part) for part in completed.stdout.strip().split("."))
    if version[:2] < MINIMUM_PYTHON:
        rendered = ".".join(str(part) for part in version)
        raise LauncherError(
            f"backend/.venv uses unsupported Python {rendered}; recreate it with Python 3.11+"
        )


def install(project: Project, scope: Scope, mode: str, offline_dir: Path) -> None:
    scope.require_any()
    registry = None
    if mode == "offline":
        metadata = verify_offline_manifest(project, scope, offline_dir)
        registry = metadata.get("toolchain", {}).get("npm_registry")
        if registry is not None:
            registry = https_source_url(registry)
    if scope.backend:
        install_backend(project, mode, offline_dir)
    if scope.frontend:
        if registry is None:
            install_frontend(project, mode, offline_dir)
        else:
            install_frontend(project, mode, offline_dir, npm_registry=registry)
    print("[ok] selected dependencies installed")


def install_backend(project: Project, mode: str, offline_dir: Path) -> None:
    ensure_virtual_environment(project, create=True)
    command: list[str | Path] = [project.python, "-m", "pip", "install"]
    if mode == "offline":
        wheels = offline_dir / "wheels"
        require_files(wheels, "offline Python wheels")
        command += ["--no-index", "--find-links", wheels]
    command += ["-r", project.requirements]
    run(command, project.root)
    run([project.python, "-m", "pip", "check"], project.root)


def install_frontend(project: Project, mode: str, offline_dir: Path, *,
                     npm_registry: str | None = None) -> None:
    command: list[str | Path] = [
        required_tool("npm"),
        "ci",
        "--no-audit",
        "--no-fund",
    ]
    if mode == "offline":
        cache = offline_dir / "npm-cache"
        require_files(cache, "offline npm cache")
        command += ["--offline", "--include=dev", "--include=optional", "--cache", cache]
    try:
        if npm_registry is None:
            run(command, project.frontend)
        else:
            run(command, project.frontend, extra_env={
                "NPM_CONFIG_REGISTRY": npm_registry, "NPM_CONFIG_REPLACE_REGISTRY_HOST": "npmjs",
            })
    except LauncherError as error:
        if mode == "offline":
            raise LauncherError(
                f"{error}\noffline npm cache is incomplete for this platform; "
                "run `python launcher.py prepare-offline` on a matching online machine"
            ) from error
        raise


def prepare_offline(project: Project, scope: Scope, offline_dir: Path, *,
                    npm_registry: str | None = None) -> None:
    scope.require_any()
    if scope.backend:
        prepare_wheels(project, offline_dir / "wheels")
    if scope.frontend:
        cache = offline_dir / "npm-cache"
        cache.mkdir(parents=True, exist_ok=True)
        populate_npm_cache(project, cache)
        verify_npm_cache(project, cache)
    if npm_registry is None:
        write_offline_manifest(project, scope, offline_dir)
    else:
        write_offline_manifest(project, scope, offline_dir, npm_registry=npm_registry)
    print(f"[ok] offline dependencies prepared and verified at {offline_dir}")


def prepare_wheels(project: Project, wheels: Path, *, reuse: Path | None = None) -> None:
    """Resolve into an empty destination so replaced and unused wheels stay out of the ZIP."""
    wheels.mkdir(parents=True, exist_ok=True)
    command = [sys.executable, "-m", "pip", "wheel", "-r", project.requirements, "--wheel-dir", wheels]
    if reuse is not None:
        command.extend(["--find-links", reuse])
        try:
            run([*command, "--no-index"], project.root, capture=True)
        except LauncherError as error:
            if "No matching distribution found" not in str(error):
                raise
            print("Yerel wheel paketleri eksik. Seçili kaynaktan tamamlanacak.", flush=True)
        else:
            ensure_wheels_only(wheels)
            return
    run(command, project.root)
    ensure_wheels_only(wheels)


def npm_content_paths(project: Project, platform: str, arch: str) -> dict[Path, bytes]:
    """Only lockfile SHA-512 blobs may cross from a shared npm cache into a project."""
    lock = json.loads(project.package_lock.read_text(encoding="utf-8"))
    result = {}
    for name, entry in lock["packages"].items():
        if not name or not npm_matches(entry.get("os", []), platform) or not npm_matches(entry.get("cpu", []), arch):
            continue
        integrity = entry.get("integrity", "")
        if not integrity.startswith("sha512-"):
            raise LauncherError("npm paketinin SHA-512 bilgisi eksik. package-lock.json dosyasını kontrol edin.")
        digest = base64.b64decode(integrity[7:], validate=True)
        if len(digest) != 64:
            raise LauncherError("package-lock.json içinde geçersiz SHA-512 değeri.")
        key = digest.hex()
        # npm's cacache uses a content-addressed store. Never copy HTTP indexes,
        # which can include private registry headers, or unrelated cache entries.
        path = Path("_cacache/content-v2/sha512") / key[:2] / key[2:4] / key[4:]
        result[path] = digest
    return result


def npm_matches(selectors: list[str], target: str) -> bool:
    if "!" + target in selectors:
        return False
    return target in selectors or all(value.startswith("!") for value in selectors)


def copy_npm_content(entries: dict[Path, bytes], sources: list[Path], destination: Path) -> int:
    copied = 0
    for relative, digest in entries.items():
        for root in sources:
            source = root / relative
            if not source.is_file() or not source.resolve().is_relative_to(root.resolve()):
                continue
            with source.open("rb") as stream:
                if hashlib.file_digest(stream, "sha512").digest() != digest:
                    continue
                target = destination / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                stream.seek(0)
                with target.open("xb") as output:
                    shutil.copyfileobj(stream, output)
            copied += 1
            break
    return copied


def npm_pack_specs(project: Project, missing: dict[Path, bytes]) -> dict[bytes, str]:
    """Only exact registry specs from the lock may be passed to npm.cmd."""
    wanted = {base64.b64encode(digest).decode("ascii"): digest for digest in missing.values()}
    specs = {}
    lock = json.loads(project.package_lock.read_text(encoding="utf-8"))
    for key, entry in lock["packages"].items():
        digest = wanted.get(entry.get("integrity", "").removeprefix("sha512-"))
        if digest is None:
            continue
        name = entry.get("name", key.rsplit("node_modules/", 1)[-1])
        version = entry.get("version", "")
        if not (re.fullmatch(r"(?:@[a-zA-Z0-9_~-][\w.~-]*/)?[a-zA-Z0-9~][\w.~-]*", name, re.ASCII)
                and re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?", version, re.ASCII)
                and len(name) <= 214 and len(version) <= 128):
            raise LauncherError("Kilit dosyasındaki npm paket adı veya sürümü geçersiz.")
        specs[digest] = f"{name}@{version}"
    if len(specs) != len(wanted):
        raise LauncherError("Hazırlık sırasında package-lock.json değişti. Tekrar deneyin.")
    return specs


def omit_unused_rollup_variant(project: Project, specs: dict[bytes, str]) -> None:
    # Rollup's two Windows x64 binaries have identical npm os/cpu selectors.
    # Only skip an unavailable alternative if the active binary is already present.
    variants = {"@rollup/rollup-win32-x64-gnu", "@rollup/rollup-win32-x64-msvc"}
    candidates = {digest: spec.rsplit("@", 1)[0] for digest, spec in specs.items()
                  if spec.rsplit("@", 1)[0] in variants}
    if len(candidates) != 1:
        return
    digest, name = next(iter(candidates.items()))
    other = next(iter(variants - {name}))
    lock = json.loads(project.package_lock.read_text(encoding="utf-8"))["packages"]
    if not lock.get("node_modules/" + name, {}).get("optional") or "node_modules/" + other not in lock:
        return
    target = run([required_tool("node"), "-p", "process.report.excludeNetwork=true;process.report.getReport().header.osName"],
                 project.root, capture=True).stdout.strip()
    if (target == "Windows_NT" and name.endswith("-gnu")) or (
            target.startswith("MINGW32_NT") and name.endswith("-msvc")):
        print(f"Bu Node.js kurulumunda kullanılmayan alternatif atlandı. {name}", flush=True)
        del specs[digest]


def pack_missing_npm(project: Project, cache: Path, missing: dict[Path, bytes]) -> None:
    """npm ci may install every package without storing the registry responses."""
    specs = npm_pack_specs(project, missing)
    omit_unused_rollup_variant(project, specs)
    if not specs:
        return
    paths = {digest: path for path, digest in missing.items()}
    print(f"npm kurulumu sonrası {len(specs)} arşiv eksik. npm pack ile alınıyor.", flush=True)
    # Keep batches below the Windows cmd.exe command-line limit even for scoped names.
    items = list(specs.items())
    with npm_staging_tree(project) as staging:
        for start in range(0, len(items), 16):
            batch = dict(items[start:start + 16])
            output = staging / f"pack-{start}"
            output.mkdir()
            run([required_tool("npm"), "pack", "--ignore-scripts", "--no-audit", "--no-fund",
                 "--loglevel=error", "--cache", staging / "cache", "--pack-destination", output,
                 *batch.values()], staging)
            import_npm_archives(output, cache, {key: paths[key] for key in batch})


def import_npm_archives(output: Path, cache: Path, expected: dict[bytes, Path]) -> None:
    for archive in output.glob("*.tgz"):
        if archive.is_symlink() or not archive.is_file():
            raise LauncherError("Geçersiz npm arşivi.")
        with archive.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha512").digest()
            if digest not in expected:
                raise LauncherError("npm arşivinin SHA-512 özeti package-lock.json ile eşleşmiyor.")
            target = cache / expected.pop(digest)
            target.parent.mkdir(parents=True, exist_ok=True)
            stream.seek(0)
            with target.open("xb") as destination:
                shutil.copyfileobj(stream, destination)
    if expected:
        raise LauncherError(f"npm pack {len(expected)} arşivi oluşturamadı. Paket kaynağını kontrol edin.")


def prepare_cached_npm(project: Project, cache: Path, previous: Path) -> None:
    """Seed a private cache and prove npm can install from the portable subset alone."""
    target = run([required_tool("node"), "-p", "JSON.stringify([process.platform,process.arch])"],
                 project.root, capture=True)
    entries = npm_content_paths(project, *json.loads(target.stdout))
    default = Path(os.environ["LOCALAPPDATA"]) / "npm-cache" if os.name == "nt" else Path.home() / ".npm"
    shared = Path(os.environ.get("NPM_CONFIG_CACHE") or default).expanduser()
    cache.mkdir(parents=True, exist_ok=True)
    sources = [previous, shared] if shared.is_absolute() else [previous]
    count = copy_npm_content(entries, sources, cache)
    print(f"Yerel önbellekten {count}/{len(entries)} npm paketi doğrulandı.", flush=True)
    if count < len(entries):
        with tempfile.TemporaryDirectory(prefix="numarator-npm-cache-") as temporary:
            staging = Path(temporary)
            copy_npm_content(entries, [cache], staging)
            populate_npm_cache(project, staging, prefer_offline=True)
            needed = {path: digest for path, digest in entries.items() if not (cache / path).is_file()}
            copy_npm_content(needed, [staging], cache)
        missing = {path: digest for path, digest in needed.items() if not (cache / path).is_file()}
        if missing:
            pack_missing_npm(project, cache, missing)
    verify_npm_cache(project, cache)


def populate_npm_cache(project: Project, cache: Path, *, prefer_offline: bool = False) -> None:
    """Populate the cache from a clean tree without touching workspace node_modules."""
    with npm_staging_tree(project) as staging:
        run(
            [
                required_tool("npm"),
                "ci",
                "--ignore-scripts",
                "--include=dev",
                "--include=optional",
                "--no-audit",
                "--no-fund",
                "--cache",
                cache,
                "--prefer-offline" if prefer_offline else "--prefer-online",
            ],
            staging,
        )


def verify_npm_cache(project: Project, cache: Path) -> None:
    """Prove that a second clean install succeeds with network access disabled."""
    with npm_staging_tree(project) as staging:
        run(
            [
                required_tool("npm"),
                "ci",
                "--ignore-scripts",
                "--include=dev",
                "--include=optional",
                "--no-audit",
                "--no-fund",
                "--offline",
                "--cache",
                cache,
            ],
            staging,
        )


@contextmanager
def npm_staging_tree(project: Project) -> Iterator[Path]:
    with tempfile.TemporaryDirectory(prefix="numarator-npm-") as temporary:
        staging = Path(temporary)
        for name in ("package.json", "package-lock.json", ".npmrc"):
            source = project.frontend / name
            if source.is_file():
                shutil.copy2(source, staging / name)
        yield staging


def require_files(path: Path, label: str) -> None:
    if not path.is_dir() or not any(item.is_file() for item in path.rglob("*")):
        raise LauncherError(f"{label} not found at {path}; run prepare-offline first")
