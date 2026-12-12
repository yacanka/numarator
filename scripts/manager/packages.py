"""Manager package-source configuration and installed-package checks."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from scripts.launcher.dependencies import ensure_virtual_environment, install
from scripts.launcher.model import LauncherError, Project, Scope
from scripts.launcher.offline_manifest import https_source_url as source_url, requirement_files
from scripts.launcher.process import required_tool, run
from scripts.launcher.quickstart import require_node
from scripts.launcher.quickstart_state import Paths, save_json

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
        PIP_INDEX_URL=source_url(values["pip_index"]) if source == "corporate" else PUBLIC_PYPI,
        NPM_CONFIG_REGISTRY=registry,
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
    require_node(project.root)
    offline = offline_source(project, values)
    set_source(values)
    # npm ci replaces the shared node_modules used by both profiles and CLI shortcuts.
    for profile in ("development", "production"):
        receipt = paths.receipt(profile)
        if receipt.exists():
            save_json(receipt, {"version": 1, "status": "preparing"})
    install(project, Scope(), "offline" if values["source"] == "offline" else "online", offline)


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
