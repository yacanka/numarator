"""Serialized Manager actions executed under the selected, installed CPython."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import threading
from dataclasses import replace
from pathlib import Path
from queue import Empty, Queue

from scripts.launcher.dependencies import ensure_virtual_environment
from scripts.launcher.model import LauncherError, Project, Scope, repository_root
from scripts.launcher.process import MANAGER_STOP, environment
from scripts.launcher.production import external_file, prod, require_address, require_port
from scripts.launcher.quickstart import port, require_node
from scripts.launcher.quickstart_state import Paths, checkout_lock, ensure_production_environment, locked_file
from scripts.launcher.readiness import Readiness
from scripts.launcher.runtime import dev, require_runtime_ports
from . import archive, packages
from .settings import PROFILES, python_identity, save

EVENT_PREFIX = "[Numarator Manager] "


class Stopped(Exception):
    pass


def messages():
    # The raw pipe can block in a daemon reader without holding the buffered
    # stdin lock during interpreter shutdown.
    while line := sys.stdin.buffer.raw.readline(65536):
        yield line.decode("utf-8")


def emit(event_type: str, **data) -> None:
    print(EVENT_PREFIX + json.dumps({"type": event_type, **data}, ensure_ascii=False), flush=True)


class Control:
    def __init__(self):
        self.stop = threading.Event()
        self.replies: Queue = Queue()
        self.lines = None

    def start(self, lines):
        self.lines = lines
        threading.Thread(target=self.read_pipe, daemon=True).start()

    def read_pipe(self):
        for line in self.lines:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if message.get("type") == "stop":
                break
            if message.get("type") == "reply":
                self.replies.put(message.get("value"))
        self.stop.set()

    def check(self):
        if self.stop.is_set():
            raise Stopped

    def ask(self, kind: str):
        self.check()
        emit("prompt", kind=kind)
        while not self.stop.is_set():
            try:
                response = self.replies.get(timeout=0.15)
            except Empty:
                continue
            if response:
                return response
            break
        raise Stopped


def settings_env(values: dict, project: Project, paths: Paths) -> tuple[dict, dict]:
    if project.environment == "development":
        local = values["env_file"]
        if local:
            file = Path(local).expanduser()
            if not file.is_absolute() or not file.is_file() or file.is_symlink():
                raise LauncherError("Local ayarları için mevcut bir .env dosyası seçin.")
            os.environ["NUMARATOR_LOCAL_ENV_FILE"] = str(file)
        else:
            os.environ.pop("NUMARATOR_LOCAL_ENV_FILE", None)
        os.environ["NUMARATOR_DEV_NO_WATCH"] = "0" if values["reload"] else "1"
        backend = port(values["backend_port"], "Backend portu")
        frontend = port(values["frontend_port"], "Frontend portu")
        try:
            require_runtime_ports(Scope(), backend, frontend)
        except LauncherError as error:
            raise LauncherError(f"{error}. AW Center açıksa 8100 ve 5174 portlarını deneyin.") from error
        return ({"DJANGO_SETTINGS_MODULE": "config.settings.development", "DEV_FRONTEND_PORT": str(frontend)},
                {"backend_port": backend, "frontend_port": frontend, "no_backend_reload": not values["reload"]})

    host, number = values["host"].strip(), port(values["port"], "HTTPS portu")
    require_address(host, number)
    require_port(host, number)
    for signal_name in ("SECRET_KEY", "NUMARATOR_DATA_DIR"):
        if signal_name in os.environ:
            raise LauncherError(f"{signal_name} ortam değişkenini kaldırın. Prod, seçili .env dosyasını kullanır.")
    cert, key = (absolute(values[name]) for name in ("tls_cert_file", "tls_key_file"))
    with tls_lock(paths):
        if (paths.home / "backups").is_dir():
            recover(project, paths, cert, key)
        cert = existing_tls_file(project, cert, "TLS sertifikası")
        key = existing_tls_file(project, key, "TLS özel anahtarı")
    env_file = absolute(values["env_file"])
    if env_file == paths.env_file:
        ensure_production_environment(project, paths)
    env_file = external_file(project, env_file, "Prod .env")
    return ({"DJANGO_SETTINGS_MODULE": "config.settings.native", "NUMARATOR_ENV_FILE": str(env_file),
             "NUMARATOR_HOST": host, "NUMARATOR_PORT": str(number)},
            {"host": host, "port": number, "env_file": env_file,
             "certificate_file": cert, "private_key_file": key})


def existing_tls_file(project: Project, path: Path, label: str) -> Path:
    if path.is_symlink() or not path.is_file():
        raise LauncherError(f"{label} için geçerli dosya bulunamadı ({path}). "
                            "Mevcut dosyaları seçin veya TLS oluştur / yenile düğmesini kullanın.")
    return external_file(project, path, label)


def absolute(value: str) -> Path:
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise LauncherError("Tam bir dosya yolu seçin.")
    return path


def backend(project: Project, env: dict, *arguments: str | Path, payload: dict | None = None,
            capture: bool = False) -> str:
    options = {"input": json.dumps(payload, ensure_ascii=False) + "\n"} if payload is not None else {
        "stdin": subprocess.DEVNULL}
    result = subprocess.run(
        [project.python, "-B", "-m", "config.manager_setup", *arguments], cwd=project.backend,
        env=environment(env), encoding="utf-8", errors="replace", timeout=600,
        capture_output=capture or payload is not None, **options,
    )
    if result.returncode:
        reason = (result.stderr or "").strip().splitlines()
        message = reason[-1] if reason else "İşlem tamamlanamadı. İşlem çıktısını kontrol edin."
        raise LauncherError(message)
    return result.stdout or ""


def start_server(project: Project, paths: Paths, values: dict, control: Control) -> None:
    ensure_virtual_environment(project, create=False)
    env, arguments = settings_env(values, project, paths)
    production = project.environment == "production"
    status = json.loads(backend(project, env, "inspect", capture=True).splitlines()[-1])
    new = status["fresh"]
    if not production or values["build"] or new:
        require_node(project.root)
        if not (project.frontend / "node_modules" / "vite" / "package.json").is_file():
            raise LauncherError("Frontend paketleri eksik. Paketler sekmesinden kurulum yapın.")

    migrate = new or (values["migrate"] and status["pending"])
    if status["pending"] and not migrate:
        raise LauncherError("Bekleyen migration’lar var. Sunucu ayarından migration seçeneğini işaretleyin.")
    if migrate and not new:
        if not status["sqlite"]:
            raise LauncherError("Bu veritabanını mevcut dağıtım araçlarıyla güncelleyin.")
        control.ask("migrate")
    if new:
        # Ask before creating the database so closing the dialog is a clean cancellation.
        account = control.ask("admin")
    else:
        account = None
    control.check()
    backups = paths.home / "backups"
    if production and (migrate or values["build"]):
        emit("phase", message="Prod hazırlanıyor…")
        prod(project, **arguments, migrate=migrate, build_frontend=bool(values["build"] or new),
             prepare_only=True, manager_backup_dir=backups if migrate and not new else None,
             manager_new_only=new)
    elif migrate:
        flags = ("--new-only",) if new else ("--backups", backups)
        backend(project, env, "migrate", *flags)

    if not status["admin"]:
        while True:
            if account is None:
                account = control.ask("admin")
            try:
                backend(project, env, "admin", payload=account)
            except LauncherError as error:
                emit("log", message=str(error))
                account = None
            else:
                break
    control.check()
    emit("phase", message="Sunucunun hazırlanması bekleniyor…")
    def ready(url):
        emit("ready", url=url)

    if production:
        url = f"https://{arguments['host']}:{arguments['port']}"
        probe = Readiness(url, url, arguments["certificate_file"], on_ready=ready)
        prod(project, **arguments, migrate=False, ready=probe)
    else:
        frontend = f"http://127.0.0.1:{arguments['frontend_port']}"
        backend_url = f"http://127.0.0.1:{arguments['backend_port']}"
        probe = Readiness(frontend, backend_url, on_ready=ready)
        dev(project, Scope(), **arguments, migrate=False, ready=probe)


def tls(project: Project, paths: Paths, values: dict, control: Control) -> None:
    require_address(values["host"].strip(), port(values["port"], "HTTPS portu"))
    ensure_virtual_environment(project, create=False)
    cert, key = (absolute(values[name]) for name in ("tls_cert_file", "tls_key_file"))
    if any(path.resolve().is_relative_to(repository_root(project.root)) for path in (cert, key)):
        raise LauncherError("TLS dosyaları için proje dışında yollar seçin.")
    with tls_lock(paths):
        recover(project, paths, cert, key)
        confirm = ("--replace",) if cert.exists() or key.exists() else ()
        if confirm:
            control.ask("tls")
        control.check()
        output = backend(project, {}, "tls", "--host", values["host"].strip(), "--cert", cert, "--key", key,
                         "--backups", paths.home / "backups", *confirm, capture=True)
        print(output, end="", flush=True)


def tls_lock(paths: Paths):
    return locked_file(paths.home / "tls-operation.lock",
                       "Başka bir Numarator Manager TLS dosyalarını hazırlıyor.")


def recover(project: Project, paths: Paths, cert: Path, key: Path) -> None:
    backend(project, {}, "recover-tls", "--cert", cert, "--key", key, "--backups", paths.home / "backups",
            capture=True)


def select_project(project: Project, paths: Paths, values: dict) -> Project:
    if not values["python"]:
        return project
    selected = Path(sys._base_executable).resolve()
    if project.python.is_file():
        try:
            base, _ = python_identity(project.python)
        except LauncherError:
            pass
        else:
            if base == selected:
                return project
    identifier = hashlib.sha256(os.path.normcase(str(selected)).encode("utf-8")).hexdigest()[:16]
    return replace(project, virtual_environment=paths.checkout / "venvs" / project.environment / identifier)


def execute(request: dict, control: Control) -> None:
    root = Path.cwd()
    profile, values, action = (request[key] for key in ("profile", "values", "action"))
    if profile not in PROFILES:
        raise LauncherError("Geçersiz profil.")
    source = Project.load(root, profile)
    paths = Paths.for_project(source)
    with checkout_lock(paths):
        save(paths, profile, values)
        project = select_project(source, paths, values)
        control.check()
        if action == "start":
            start_server(project, paths, values, control)
        elif action == "tls":
            tls(project, paths, values, control)
        elif action == "check":
            packages.check_packages(project)
        elif action == "install":
            packages.install_packages(project, paths, values)
        elif action == "cache_prepare":
            require_node(project.root)
            packages.prepare_cache(project, paths, values)
            print(packages.cache_summary(paths, profile), flush=True)
        elif action == "cache_verify":
            cache = packages.verify_cache(project, paths, values)
            packages.verify_installation(project, cache)
        elif action == "cache_clear":
            control.ask("cache_clear")
            control.check()
            packages.clear_cache(paths, profile)
        elif action == "project":
            archive.export_project(project, values, absolute(request["output"]), request["packages"])
        elif action == "history":
            head, commits, more = archive.history(root, request["offset"], request.get("head"))
            emit("history", head=head, commits=commits, more=more, offset=request["offset"])
        elif action == "commits":
            archive.export_commits(root, request["head"], request["count"], absolute(request["output"]))
        else:
            raise LauncherError("Geçersiz Manager işlemi.")


def main() -> int:
    try:
        if os.name == "nt":
            from ctypes import windll
            windll.kernel32.SetConsoleCP(65001)
            windll.kernel32.SetConsoleOutputCP(65001)
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        sys.stderr.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        lines = messages()
        request = json.loads(next(lines, ""))
        control = Control()
        control.start(lines)
        os.environ.update(PYTHONUTF8="1", PYTHONUNBUFFERED="1")
        token = MANAGER_STOP.set(control.stop)
        try:
            execute(request, control)
        finally:
            MANAGER_STOP.reset(token)
        emit("done", stopped=control.stop.is_set())
        return 0
    except (Stopped, KeyboardInterrupt):
        emit("done", stopped=True)
        return 0
    except (LauncherError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        emit("error", message=str(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
