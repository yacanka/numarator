"""Read-only Git exports with Windows-safe paths and atomic ZIP publication."""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PureWindowsPath

from scripts.launcher.model import LauncherError, Project, Scope, repository_root
from scripts.launcher.model import git_available as available
from scripts.launcher.packaging import offline_dependency_entries, source_path_allowed, write_zip
from scripts.launcher.quickstart_state import Paths
from .packages import verify_cache, verify_installation

PAGE_SIZE = 25
ISTANBUL = timezone(timedelta(hours=3))


def git(root: Path, *arguments: str, allow_failure: bool = False, output=None) -> bytes:
    executable = shutil.which("git.exe" if os.name == "nt" else "git")
    if not executable:
        raise LauncherError("Git bulunamadı.")
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1", GIT_OPTIONAL_LOCKS="0")
    result = subprocess.run([executable, "--no-pager", "--no-replace-objects", "-C", str(root), *arguments],
                            stdout=output if output is not None else subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, timeout=90, stdin=subprocess.DEVNULL)
    if result.returncode and not allow_failure:
        raise LauncherError("Git geçmişi okunamadı. Projenin tam Git kopyasını kontrol edin.")
    return result.stdout or b""


def source_path(name: bytes) -> Path | None:
    text = name.decode("utf-8")
    parts = text.split("/")
    if any(not part or part in {".", ".."} or part[-1:] in {" ", "."}
           or PureWindowsPath(part).is_reserved() or any(char in '<>:"\\|?*' or ord(char) < 32 for char in part)
           for part in parts):
        raise LauncherError("Git arşivi Windows’ta geçersiz bir dosya yolu içeriyor.")
    path = Path(*parts)
    return path if source_path_allowed(path) else None


def distinct_paths(paths) -> None:
    seen = set()
    for path in paths:
        folded = tuple(part.casefold() for part in path.parts)
        if folded in seen:
            raise LauncherError("Arşivde Windows’ta çakışan dosya adları var.")
        seen.add(folded)
    if any(path[:size] in seen for path in seen for size in range(1, len(path))):
        raise LauncherError("Arşivde Windows’ta çakışan dosya ve klasör adları var.")


def regular_source(path: Path, root: Path) -> bool:
    current = root
    for part in path.relative_to(root).parts:
        current /= part
        try:
            metadata = current.lstat()
        except FileNotFoundError:
            return False
        if current.is_symlink() or getattr(metadata, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise LauncherError("Arşiv için dosya bağlantılarına izin verilmez.")
    return path.is_file()


def working_sources(root: Path) -> list[Path]:
    sources = set()
    for name in git(root, "ls-files", "-z", "--cached").split(b"\0"):
        if name and (path := source_path(name)) and regular_source(root / path, root):
            sources.add(path.as_posix())
    paths = [Path(name) for name in sorted(sources)]
    distinct_paths(paths)
    return paths


def commit_list(root: Path, head: str, offset: int, count: int) -> list[dict]:
    raw = git(root, "log", "-z", "--first-parent", "--encoding=UTF-8", "--format=%H%x00%cI%x00%s",
              f"--skip={offset}", f"--max-count={count}", head, "--")
    fields = raw.decode("utf-8", errors="replace").split("\0")[:-1]
    return [{"id": sha, "date": datetime.fromisoformat(date).astimezone(ISTANBUL).strftime("%d.%m.%Y %H:%M"),
             "subject": " ".join(subject.split())[:240]}
            for sha, date, subject in zip(fields[::3], fields[1::3], fields[2::3])]


def history(root: Path, offset: int = 0, expected_head: str | None = None) -> tuple[str, list[dict], bool]:
    head = git(root, "rev-parse", "--verify", "HEAD", allow_failure=True).decode("ascii").strip()
    if expected_head is not None and head != expected_head:
        raise LauncherError("Git geçmişi değişti. Listeyi yenileyin.")
    commits = commit_list(root, head, offset, PAGE_SIZE + 1) if head else []
    return head, commits[:PAGE_SIZE], len(commits) > PAGE_SIZE


def tree(root: Path, commit: str | None) -> dict[str, tuple[bytes, bytes]]:
    entries = {}
    if commit is None:
        return entries
    # Pre-split commits store the same application at the repository root.
    checkout = repository_root(root)
    items = git(checkout, "ls-tree", "-r", "-z", commit).split(b"\0")
    prefix = b""
    if checkout != root:
        app_dir = root.name.encode() + b"/"
        if any(item.partition(b"\t")[2].startswith(app_dir) for item in items):
            prefix = app_dir
    for item in items:
        if item:
            raw, name = item.split(b"\t", 1)
            if not name.startswith(prefix):
                continue
            mode, _, object_id = raw.split()
            if path := source_path(name.removeprefix(prefix)):
                entries[path.as_posix()] = (mode, object_id)
    distinct_paths(Path(name) for name in entries)
    return entries


def publish(output: Path, entries, allowed_roots: tuple[Path, ...]) -> None:
    if output.suffix.lower() != ".zip" or output.exists() or output.is_symlink():
        raise LauncherError("Kullanılmayan bir .zip dosya adı seçin.")
    write_zip(output, entries, allowed_roots=allowed_roots)


def export_project(project: Project, values: dict, output: Path, include_packages: bool) -> None:
    entries = [(project.root / path, path) for path in working_sources(project.root)]
    required = (project.manage_py, project.package_json, project.package_lock, project.requirements,
                project.root / "launcher.py")
    if not set(required) <= {source for source, _ in entries}:
        raise LauncherError("Önce proje kaynaklarını ve kilit dosyalarını Git takibine alın.")
    if not include_packages:
        publish(output, entries, (project.root,))
        return
    cache = verify_cache(project, Paths.for_project(project), values)
    if values["source"] != "offline":
        verify_installation(project, cache)
    entries.extend(offline_dependency_entries(Scope(), cache))
    publish(output, entries, (project.root, cache))


def export_commits(root: Path, expected_head: str, count: int, output: Path) -> None:
    head, _, _ = history(root, expected_head=expected_head)
    if not head or count < 1:
        raise LauncherError("Paketlemek için commit seçin.")
    commits = commit_list(root, head, 0, count)
    if len(commits) != count:
        raise LauncherError("Seçilen commit sayısı mevcut geçmişi aşıyor.")
    header = git(root, "cat-file", "commit", commits[-1]["id"]).partition(b"\n\n")[0]
    base = next((line[7:].decode("ascii") for line in header.splitlines() if line.startswith(b"parent ")), None)
    old, new = tree(root, base), tree(root, head)
    changed = sorted(path for path in new if new[path] != old.get(path))
    deleted = sorted(old.keys() - new.keys())
    if not (changed or deleted):
        raise LauncherError("Seçilen commit’lerde paketlenebilir bir net değişiklik yok.")
    for snapshot, paths in ((old, changed + deleted), (new, changed)):
        if any(path in snapshot and snapshot[path][0] not in {b"100644", b"100755"} for path in paths):
            raise LauncherError("Seçilen değişiklikler bir bağlantı veya Git alt deposu içeriyor.")
    with tempfile.TemporaryDirectory(prefix="numarator-git-") as temporary:
        stage = Path(temporary)
        entries = []
        contents = {}
        for path in changed:
            content = new[path][1].decode("ascii")
            if content not in contents:
                blob = stage / content
                with blob.open("wb") as stream:
                    git(root, "cat-file", "blob", content, output=stream)
                contents[content] = blob
            entries.append((contents[content], Path("files") / path))
        metadata = {"base": base, "head": head, "commits": commits,
                    "changed": changed, "deleted": deleted}
        (stage / "changes.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", "utf-8")
        start = f"Başlangıç commit’i {base}." if base else "Boş bir proje klasörüyle başlayın."
        (stage / "UYGULAMA.txt").write_text(
            f"{start}\nHedef commit {head}.\n\n"
            "ZIP’i ayrı bir klasöre çıkarın. Aşağıdaki yolları başlangıç kopyasında kaldırın. "
            "Yeni bir dosyanın önünde boş klasör varsa kaldırın. "
            "files klasörü varsa içeriğini yolları koruyarak proje köküne kopyalayın.\n\n"
            + "\n".join(deleted) + "\n", "utf-8")
        entries.extend((stage / name, Path(name)) for name in ("changes.json", "UYGULAMA.txt"))
        publish(output, entries, (stage,))
