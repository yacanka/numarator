"""Launch each Manager task as an owned Windows process with private I/O."""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
from pathlib import Path
from queue import Queue

from scripts.launcher.process import environment
from scripts.launcher.windows_process import close_job, start
from .worker import EVENT_PREFIX

ANSI_CONTROL = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


class Session:
    def __init__(self, root: Path, python: Path, request: dict, events: Queue):
        self.events = events
        self.process = None
        self.outgoing: Queue = Queue()
        self.outgoing.put(request)
        threading.Thread(target=self._run, args=(root, python), daemon=True).start()

    def send(self, message: dict) -> None:
        self.outgoing.put(message)

    def _write(self, stream) -> None:
        while (message := self.outgoing.get()) is not None:
            try:
                stream.write((json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8"))
                stream.flush()
            except OSError:
                return

    def _run(self, root: Path, python: Path) -> None:
        result = None
        code = 1
        try:
            env = environment({"PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"})
            env.pop("PYTHONHOME", None)
            env.pop("PYTHONPATH", None)
            # The worker is stdlib-only. Site hooks can replace the PEM trust used by readiness.
            command = [str(python), "-E", "-S", "-B", "-X", "utf8", "-u", "-m", "scripts.manager.worker"]
            if os.name == "nt":
                # PyInstaller's process-wide DLL path must not leak into a
                # different CPython. Workers run from the portable source tree.
                self.process = start(
                    command, root, env=env, hidden_console=True, bootstrap_python=python,
                    bootstrap_file=root / "scripts" / "launcher" / "windows_child.py",
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                )
            else:
                self.process = subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.PIPE,
                                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            threading.Thread(target=self._write, args=(self.process.stdin,), daemon=True).start()
            for data in self.process.stdout:
                line = data.decode("utf-8", errors="replace").rstrip("\r\n")
                if line.startswith(EVENT_PREFIX):
                    message = json.loads(line[len(EVENT_PREFIX):])
                    if message["type"] in {"error", "done"}:
                        result = message
                    else:
                        self.events.put(message)
                else:
                    self.events.put({"type": "log", "message": ANSI_CONTROL.sub("", line)})
            code = self.process.wait()
        except (OSError, RuntimeError, ValueError) as error:
            result = {"type": "error", "message": str(error)}
        finally:
            self.outgoing.put(None)
            if self.process:
                if os.name == "nt":
                    close_job(self.process)
                if self.process.poll() is None:
                    self.process.terminate()
                self.process.wait()
                self.process.stdout.close()
                self.process.stdin.close()
            self.events.put(result or {"type": "error" if code else "done",
                                       "message": f"İşlem beklenmedik şekilde kapandı ({code})."})
