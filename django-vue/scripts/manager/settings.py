"""Per-checkout Manager preferences and installed Python discovery."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from scripts.launcher.model import LauncherError
from scripts.launcher.offline_manifest import https_source_url
from scripts.launcher.quickstart_state import Paths, read_json, save_json

PROFILES = {"development": "Local", "production": "Prod"}
SOURCES = {"online": "Online", "corporate": "Kurumsal", "offline": "Offline"}
DEFAULTS = {
    "env_file": "", "python": "", "source": "online", "pip_index": "",
    "npm_registry": "", "offline_dir": "", "migrate": False,
}
LOCAL = {"backend_port": 8000, "frontend_port": 5173, "reload": True}
PROD = {"host": "", "port": 443, "tls_cert_file": "", "tls_key_file": "", "build": False}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def load(paths: Paths) -> dict:
    quickstart = read_json(paths.settings) or {}
    manager = read_json(paths.checkout / "manager.json") or {}
    if manager and manager.get("version") != 1:
        raise LauncherError("Manager ayar dosyası sürümü desteklenmiyor.")
    result = {"last": manager.get("last")}
    for name, fields in (("development", LOCAL), ("production", PROD)):
        profile = {**DEFAULTS, **fields}
        if name == "production":
            profile.update(env_file=str(paths.env_file),
                           tls_cert_file=str(paths.home / "tls" / "server.crt"),
                           tls_key_file=str(paths.home / "tls" / "server.key"))
        for candidate in (quickstart.get(name), manager.get(name)):
            if isinstance(candidate, dict):
                profile.update((key, candidate[key]) for key in profile if key in candidate)
        result[name] = profile
    return result


def save(paths: Paths, profile: str, values: dict) -> None:
    path = paths.checkout / "manager.json"
    stored = read_json(path) or {"version": 1}
    fields = {**DEFAULTS, **(LOCAL if profile == "development" else PROD)}
    stored[profile] = {key: values[key] for key in fields if key in values}
    for field in ("pip_index", "npm_registry"):
        if stored[profile].get(field):
            try:
                stored[profile][field] = https_source_url(stored[profile][field])
            except LauncherError:
                stored[profile][field] = ""
    stored["last"] = profile
    save_json(path, stored)


def python_identity(executable: Path) -> tuple[Path, str]:
    if not executable.is_file() or executable.name.lower() not in {"python.exe", "python3.exe", "python"}:
        raise LauncherError("Geçerli bir CPython çalıştırılabilir dosyası seçin.")
    script = ("import json,sys; print(json.dumps([sys.implementation.name,"
              "list(sys.version_info[:3]),sys._base_executable]))")
    try:
        completed = subprocess.run(
            [executable, "-I", "-B", "-c", script], check=True, capture_output=True,
            encoding="utf-8", timeout=4, creationflags=NO_WINDOW, stdin=subprocess.DEVNULL,
        )
        implementation, version, base = json.loads(completed.stdout)
        if implementation == "cpython" and tuple(version[:2]) >= (3, 11):
            return Path(base).resolve(), ".".join(map(str, version))
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    raise LauncherError("CPython 3.11 veya üstü gerekiyor.")


def discover_python(preferred: Path) -> list[Path]:
    candidates = [preferred]
    if not getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).with_name("python.exe" if os.name == "nt" else "python"))
    if os.name == "nt":
        # The launcher and the registry cover per-user and system installs
        # whose python.exe is not on PATH.
        py = shutil.which("py.exe")
        if py and "windowsapps" not in py.casefold():
            try:
                result = subprocess.run([py, "-0p"], capture_output=True, encoding="utf-8",
                                        errors="replace", timeout=4, creationflags=NO_WINDOW,
                                        stdin=subprocess.DEVNULL)
                for line in result.stdout.splitlines():
                    if line.lstrip().startswith("-"):
                        parts = line.strip().split(maxsplit=1)
                        if len(parts) == 2:
                            candidates.append(Path(parts[1].lstrip("* ").strip('"')))
            except (OSError, subprocess.SubprocessError):
                pass
        import winreg

        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(hive, r"SOFTWARE\Python\PythonCore") as registry:
                    for index in range(winreg.QueryInfoKey(registry)[0]):
                        name = winreg.EnumKey(registry, index)
                        try:
                            with winreg.OpenKey(registry, name + r"\InstallPath") as installation:
                                candidates.append(Path(winreg.QueryValue(installation, None)) / "python.exe")
                        except OSError:
                            continue
            except OSError:
                continue
        for variable in ("LOCALAPPDATA", "APPDATA"):
            if folder := os.environ.get(variable):
                candidates.extend(sorted((Path(folder) / "uv" / "python").glob("cpython-*/python.exe"),
                                         reverse=True))
    for executable in ("python", "python3"):
        if value := shutil.which(executable):
            candidates.append(Path(value))
    return list(dict.fromkeys(path for path in candidates
                              if path.is_file() and "windowsapps" not in str(path).casefold()))
