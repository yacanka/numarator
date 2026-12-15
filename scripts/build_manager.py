"""Build the self-contained Windows x64 Manager and its portable source ZIP."""

from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.launcher.model import LauncherError
from scripts.launcher.offline_manifest import file_sha256
from scripts.manager.archive import distinct_paths, publish, working_sources

ROOT = Path(__file__).resolve().parents[1]
NAME = "NumaratorManager"


def source_files(root: Path) -> set[Path]:
    sources = set(working_sources(root))
    # Include the implementation before staging its first Git commit.
    sources.update(Path(name) for name in (
        "NumaratorManager.pyw", "backend/config/manager_data.py", "backend/config/manager_setup.py",
        "scripts/build_manager.py", "scripts/test_manager.py", "packaging/manager-requirements.txt",
        "docs/windows-manager.md", "packaging/numarator.ico", "frontend/src/assets/numarator.svg",
    ))
    sources.update(path.relative_to(root) for path in (root / "scripts" / "manager").glob("*.py"))
    return sources


def build(output: Path) -> None:
    if os.name != "nt" or platform.machine().lower() not in {"amd64", "x86_64"} or sys.maxsize <= 2**32:
        raise LauncherError("Numarator Manager dağıtımı için Windows x64 ve 64 bit CPython gerekir.")
    import tkinter
    if tkinter.TkVersion < 8.6:
        raise LauncherError("Tk 8.6 veya üstü gerekir.")
    checksum = output.with_suffix(output.suffix + ".sha256")
    if output.exists() or checksum.exists() or output.is_symlink() or checksum.is_symlink():
        raise LauncherError("Yeni bir dağıtım ZIP adı seçin.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="numarator-manager-") as temporary:
        work = Path(temporary)
        subprocess.run(
            [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir", "--windowed",
             "--icon", str(ROOT / "packaging/numarator.ico"),
             "--name", NAME, "--paths", str(ROOT), "--distpath", str(work / "dist"),
             "--workpath", str(work / "work"), "--specpath", str(work), str(ROOT / f"{NAME}.pyw")],
            cwd=ROOT, check=True,
        )
        bundle = work / "dist" / NAME
        executable = bundle / f"{NAME}.exe"
        if not executable.is_file() or not (bundle / "_internal").is_dir():
            raise LauncherError("EXE veya _internal klasörü oluşturulamadı.")
        entries = [(path, path.relative_to(bundle)) for path in bundle.rglob("*") if path.is_file()]
        entries.extend((ROOT / path, path) for path in source_files(ROOT))
        distinct_paths(relative for _, relative in entries)
        inventory = [{"path": relative.as_posix(), "size": path.stat().st_size, "sha256": file_sha256(path)}
                     for path, relative in sorted(entries, key=lambda entry: entry[1].as_posix())]
        manifest = work / "manager-manifest.json"
        manifest.write_text(json.dumps({"format": 1, "files": inventory}, indent=2, ensure_ascii=False) + "\n",
                            encoding="utf-8")
        publish(output, [*entries, (manifest, Path(manifest.name))], (ROOT, work))
        with ZipFile(output) as archive:
            invalid = archive.testzip()
            if invalid:
                raise LauncherError(f"Dağıtım ZIP’i doğrulanamadı. {invalid}")
        with checksum.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(f"{file_sha256(output)}  {output.name}\n")
    print(output)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "output" / "NumaratorManager-windows-x64.zip")
    args = parser.parse_args()
    try:
        build(args.output.expanduser().absolute())
    except (LauncherError, OSError, subprocess.SubprocessError) as error:
        print(f"[error] {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
