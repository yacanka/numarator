"""Numarator Manager's Turkish Windows UI."""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from queue import Empty, Queue
from tkinter import filedialog, messagebox, ttk

from scripts.launcher.model import LauncherError, Project
from scripts.launcher.quickstart_state import Paths, checkout_lock
from .archive import available as git_available
from .packages import cache_path, cache_summary
from .session import Session
from .settings import PROFILES, SOURCES, discover_python, load, python_identity, save


class Manager:
    def __init__(self, window: tk.Tk, root: Path):
        self.window, self.root = window, root
        self.project = Project.load(root)
        self.paths = Paths.for_project(self.project)
        self.profiles = load(self.paths)
        self.profile = None
        self.events: Queue = Queue()
        self.session = None
        self.action = None
        self.review = None
        self.url = None
        self.closing = False
        self.closed = False
        self.stop_requested = False
        self.controls = []
        self.python_choices = []
        self.has_git = git_available(root)
        self.body = ttk.Frame(window, padding=(24, 18))
        self.body.pack(expand=True, fill="both")
        self.window.title("Numarator Manager")
        self.window.minsize(680, 570)
        self.window.geometry("780x655")
        self.window.protocol("WM_DELETE_WINDOW", self.close)
        self.poll()
        self.show(self.profiles["last"] if self.profiles["last"] in PROFILES else None)
        self.find_pythons()

    def show(self, profile):
        if self.profile and self.profile != profile:
            self.persist()
        self.profile = profile
        self.controls = []
        for widget in self.body.winfo_children():
            widget.destroy()
        ttk.Label(self.body, text="Numarator Manager", font=("Segoe UI", 21, "bold")).pack(anchor="w")
        if profile is None:
            self.window.geometry("680x570")
            ttk.Label(self.body, text="Çalışma profilini seçin.").pack(anchor="w", pady=(6, 24))
            for value, title in (("development", "Local  ·  Yerel geliştirme"),
                                 ("production", "Prod  ·  SQLite ve HTTPS")):
                ttk.Button(self.body, text=title, width=30,
                           command=lambda name=value: self.show(name)).pack(anchor="w", pady=(0, 8))
            return
        self.window.geometry("780x655")
        header = ttk.Frame(self.body)
        header.pack(fill="x", pady=(5, 13))
        ttk.Label(header, text=f"{PROFILES[profile]}  ·  {self.root.name}").pack(side="left")
        back = ttk.Button(header, text="Profil değiştir", command=lambda: self.show(None))
        back.pack(side="right")
        self.controls.append(back)
        self.variables = {
            name: (tk.BooleanVar(value=value) if isinstance(value, bool) else tk.StringVar(value=value))
            for name, value in self.profiles[profile].items()
        }
        # A localized label is displayed independently of the internal source key.
        source_key = self.variables["source"].get()
        self.variables["source"].set(SOURCES.get(source_key, SOURCES["online"]))
        main = ttk.Notebook(self.body)
        main.pack(fill="both", expand=True)
        self.server_tab = ttk.Frame(main, padding=(14, 10))
        self.packages_tab = ttk.Frame(main, padding=(14, 10))
        main.add(self.server_tab, text="Sunucu")
        main.add(self.packages_tab, text="Paketler ve Arşivler" if self.has_git else "Paketler")
        self.server()
        self.packages()
        output = ttk.Frame(self.body)
        output.pack(fill="both", pady=(10, 8))
        ttk.Label(output, text="İşlem çıktısı").pack(anchor="w")
        pane = ttk.Frame(output)
        pane.pack(fill="both", expand=True, pady=(3, 0))
        self.output = tk.Text(pane, height=6, wrap="word", state="disabled",
                              font=("Consolas", 9), padx=6, pady=4)
        scrollbar = ttk.Scrollbar(pane, command=self.output.yview)
        self.output.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.output.pack(side="left", fill="both", expand=True)
        footer = ttk.Frame(self.body)
        footer.pack(fill="x")
        self.status = tk.StringVar(value="Hazır")
        ttk.Label(footer, textvariable=self.status).pack(side="left")
        self.browser = ttk.Button(footer, text="Tarayıcıda aç", state="disabled", command=self.open_browser)
        self.browser.pack(side="right", padx=(6, 0))
        self.stop_button = ttk.Button(footer, text="Durdur", state="disabled", command=self.stop)
        self.stop_button.pack(side="right", padx=(6, 0))
        self.button(footer, "Çalıştır", lambda: self.run("start")).pack(side="right")

    def button(self, parent, text, command):
        button = ttk.Button(parent, text=text, command=command)
        self.controls.append(button)
        return button

    def field(self, frame, row, name, label, picker=None, *, choices=None):
        ttk.Label(frame, text=label).grid(row=row, column=0, sticky="w", pady=3, padx=(0, 14))
        if choices is None:
            entry = ttk.Entry(frame, textvariable=self.variables[name])
        else:
            entry = ttk.Combobox(frame, textvariable=self.variables[name], values=choices)
        entry.grid(row=row, column=1, sticky="ew", pady=3)
        self.controls.append(entry)
        if picker:
            self.button(frame, "Seç…", lambda: self.pick(name, picker)).grid(
                row=row, column=2, padx=(8, 0), sticky="ew")
        return entry

    def check(self, parent, name, title):
        button = ttk.Checkbutton(parent, text=title, variable=self.variables[name])
        self.controls.append(button)
        button.pack(side="left", padx=(0, 14))

    def server(self):
        parent = self.server_tab
        host = ttk.Frame(parent)
        host.pack(fill="x")
        host.columnconfigure(1, weight=1)
        self.python = self.field(host, 0, "python", "Python", "python",
                                 choices=self.python_choices)
        self.button(host, "Yenile", self.find_pythons).grid(row=0, column=3, padx=(8, 0))
        self.field(host, 1, "env_file", ".env dosyası", "file")
        if self.profile == "development":
            self.field(host, 2, "backend_port", "Backend portu")
            self.field(host, 3, "frontend_port", "Frontend portu")
            ttk.Label(parent, text="Local adresi 127.0.0.1. AW Center açıksa 8100 ve 5174 kullanabilirsiniz.").pack(
                anchor="w", pady=(5, 0))
        else:
            self.field(host, 2, "host", "IPv4 adresi")
            self.field(host, 3, "port", "HTTPS portu")
            self.field(host, 4, "tls_cert_file", "TLS sertifikası", "tls")
            self.field(host, 5, "tls_key_file", "TLS özel anahtarı", "tls")
            self.button(parent, "TLS oluştur / yenile", lambda: self.run("tls")).pack(anchor="w", pady=(5, 0))
        options = ttk.Frame(parent)
        options.pack(fill="x", pady=(8, 0))
        self.check(options, "migrate", "Bekleyen migration’ları uygula")
        if self.profile == "development":
            self.check(options, "reload", "Canlı yenileme")
        else:
            self.check(options, "build", "Frontend’i derle")

    def packages(self):
        parent = self.packages_tab
        sources = ttk.Frame(parent)
        sources.pack(fill="x")
        sources.columnconfigure(1, weight=1)
        mode = self.field(sources, 0, "source", "Paket kaynağı", choices=tuple(SOURCES.values()))
        mode.configure(state="readonly")
        self.mode = mode
        mode.bind("<<ComboboxSelected>>", self.source_fields)
        self.corporate = ttk.Frame(sources)
        self.corporate.columnconfigure(1, weight=1)
        self.corporate.grid(row=1, column=0, columnspan=3, sticky="ew")
        self.field(self.corporate, 0, "pip_index", "PyPI indeks adresi")
        self.field(self.corporate, 1, "npm_registry", "npm registry adresi")
        self.offline = ttk.Frame(sources)
        self.offline.columnconfigure(1, weight=1)
        self.offline.grid(row=2, column=0, columnspan=3, sticky="ew")
        self.field(self.offline, 0, "offline_dir", "Offline paket klasörü", "directory")
        row = ttk.Frame(parent)
        row.pack(fill="x", pady=(12, 0))
        self.button(row, "Paketleri denetle", lambda: self.run("check")).pack(side="left", padx=(0, 6))
        self.button(row, "Paketleri kur", lambda: self.run("install")).pack(side="left")
        cache_area = ttk.Frame(parent)
        cache_area.pack(fill="x")
        self.cache_panel = ttk.LabelFrame(cache_area, text="Çevrimdışı ZIP hazırlığı (isteğe bağlı)", padding=(8, 5))
        self.cache_request = None
        self.cache_info = tk.StringVar(value="Önbellek okunuyor…")
        ttk.Label(self.cache_panel, textvariable=self.cache_info).pack(anchor="w")
        actions = ttk.Frame(self.cache_panel)
        actions.pack(fill="x", pady=(4, 0))
        for label, command in (
            ("Önbelleği doğrula", lambda: self.run("cache_verify")),
            ("Eksik paketleri indir", lambda: self.run("cache_prepare")),
            ("Klasörü aç", self.open_cache),
            ("Önbelleği temizle…", lambda: self.run("cache_clear")),
        ):
            self.button(actions, label, command).pack(side="left", padx=(0, 6))
        self.source_fields()
        if self.has_git:
            exports = ttk.Frame(parent)
            exports.pack(fill="x", pady=(10, 0))
            self.button(exports, "Proje ZIP’i oluştur", self.project_zip).pack(side="left", padx=(0, 6))
            self.button(exports, "Git değişikliklerini paketle", self.git_dialog).pack(side="left")

    def source_fields(self, _event=None):
        for frame, source in ((self.corporate, SOURCES["corporate"]), (self.offline, SOURCES["offline"])):
            if self.variables["source"].get() == source:
                frame.grid()
            else:
                frame.grid_remove()
        if self.variables["source"].get() == SOURCES["offline"]:
            self.cache_panel.pack_forget()
        else:
            self.cache_panel.pack(fill="x", pady=(10, 0))
            self.refresh_cache()

    def refresh_cache(self):
        profile = self.profile
        self.cache_request = object()
        token = self.cache_request

        def inspect():
            try:
                summary = cache_summary(self.paths, profile)
            except (OSError, LauncherError):
                summary = "Önbellek okunamadı. Klasör izinlerini ve bağlantıları kontrol edin."
            self.events.put({"type": "cache_summary", "token": token, "summary": summary})

        threading.Thread(target=inspect, daemon=True).start()

    def open_cache(self):
        try:
            folder = cache_path(self.paths, self.profile)
            if not folder.is_dir():
                self.append("Henüz önbellek yok. Önce «Eksik paketleri indir» seçeneğini kullanın.")
                return
            os.startfile(folder)
        except (LauncherError, OSError) as error:
            self.append(str(error))

    def pick(self, name, picker):
        if picker == "directory":
            value = filedialog.askdirectory(parent=self.window)
        elif picker == "tls":
            current = Path(self.variables[name].get())
            value = filedialog.asksaveasfilename(parent=self.window, initialfile=current.name,
                                                  title="TLS dosyasını seçin", confirmoverwrite=False)
        else:
            types = [("Python", "python.exe"), ("Tüm dosyalar", "*")] if picker == "python" else [
                ("Ortam dosyası", "*.env"), ("Tüm dosyalar", "*")]
            value = filedialog.askopenfilename(parent=self.window, filetypes=types)
        if value:
            self.variables[name].set(value)

    def find_pythons(self):
        def search():
            choices = []
            for candidate in discover_python(self.project.python):
                try:
                    python_identity(candidate)
                except LauncherError:
                    continue
                choices.append(str(candidate))
            self.events.put({"type": "pythons", "choices": choices})

        threading.Thread(target=search, daemon=True).start()

    def values(self):
        values = {key: var.get() for key, var in self.variables.items()}
        values["source"] = next(key for key, title in SOURCES.items() if title == values["source"])
        return values

    def persist(self):
        if self.profile is None:
            return
        self.profiles[self.profile] = self.values()
        try:
            with checkout_lock(self.paths):
                save(self.paths, self.profile, self.profiles[self.profile])
        except (OSError, LauncherError):
            # Another Manager or the CLI already holds the checkout lock.
            pass

    def run(self, action, **details):
        if self.session or self.action:
            return
        self.action = action
        self.stop_requested = False
        self.url = None
        self.browser.configure(state="disabled")
        values = self.values()
        self.status.set("Hazırlanıyor…")
        self.set_busy(True)
        if action not in {"history", "commits"}:
            self.clear_log()

        def launch():
            try:
                selected = values["python"].strip()
                if selected:
                    candidate = Path(selected).expanduser()
                    if not candidate.is_absolute():
                        raise LauncherError("Python için tam bir dosya yolu seçin.")
                    python, _ = python_identity(candidate)
                else:
                    python = None
                    for candidate in discover_python(self.project.python):
                        try:
                            python_identity(candidate)
                        except LauncherError:
                            continue
                        python = candidate
                        break
                    if python is None:
                        raise LauncherError("CPython 3.11+ bulunamadı. Python kurun veya Python dosyasını seçin.")
                request = {"action": action, "profile": self.profile, "values": values, **details}
                self.events.put({"type": "launch", "python": python, "request": request})
            except (LauncherError, OSError) as error:
                self.events.put({"type": "error", "message": str(error)})

        threading.Thread(target=launch, daemon=True).start()

    def set_busy(self, busy):
        for control in self.controls:
            control.configure(state="disabled" if busy else "normal")
        if not busy:
            self.mode.configure(state="readonly")
        self.stop_button.configure(state="normal" if busy and self.action == "start" else "disabled")
        if self.review:
            for widget in (self.review["export"], self.review["refresh"], self.review["next"]):
                widget.configure(state="disabled" if busy else "normal")
            if not busy and not self.review["more"]:
                self.review["next"].configure(state="disabled")

    def append(self, text):
        self.output.configure(state="normal")
        self.output.insert("end", text + "\n")
        lines = int(self.output.index("end-1c").split(".")[0])
        if lines > 1000:
            self.output.delete("1.0", f"{lines - 999}.0")
        self.output.see("end")
        self.output.configure(state="disabled")

    def clear_log(self):
        self.output.configure(state="normal")
        self.output.delete("1.0", "end")
        self.output.configure(state="disabled")

    def poll(self):
        try:
            for _ in range(75):
                self.handle_event(self.events.get_nowait())
        except Empty:
            pass
        if not self.closed:
            self.window.after(70, self.poll)

    def handle_event(self, event):
        kind = event["type"]
        if kind == "cache_summary":
            if self.profile and event["token"] is self.cache_request:
                self.cache_info.set(event["summary"])
        elif kind == "pythons":
            self.python_choices = event["choices"]
            if self.profile:
                self.python.configure(values=self.python_choices)
        elif kind == "launch":
            if self.closing or self.stop_requested:
                self.handle_event({"type": "done", "stopped": True})
            else:
                self.session = Session(self.root, event["python"], event["request"], self.events)
        elif kind == "log":
            self.append(event["message"])
        elif kind == "phase" and not self.stop_requested:
            self.status.set(event["message"])
        elif kind == "ready" and not self.closing and not self.stop_requested:
            self.url = event["url"]
            self.status.set("Sunucu çalışıyor")
            self.browser.configure(state="normal")
            self.open_browser()
        elif kind == "prompt":
            value = None if self.closing or self.stop_requested else self.prompt(event["kind"])
            self.session.send({"type": "reply", "value": value})
        elif kind == "history" and self.review:
            self.update_history(event)
        elif kind in {"done", "error"}:
            if not self.closing and self.action in {"cache_prepare", "cache_clear", "cache_verify", "project"}:
                self.refresh_cache()
            self.session, self.action, self.url = None, None, None
            if self.closing:
                self.persist()
                self.closed = True
                self.window.destroy()
                return
            self.set_busy(False)
            self.browser.configure(state="disabled")
            self.status.set("İşlem başarısız" if kind == "error" else (
                "Durduruldu" if event.get("stopped") else "Tamamlandı"))
            if kind == "error":
                self.append(event["message"])
                if self.review:
                    messagebox.showerror("Numarator Manager", event["message"], parent=self.review["window"])

    def open_browser(self):
        if self.url:
            try:
                if webbrowser.open(self.url):
                    return
            except (OSError, webbrowser.Error):
                pass
            self.append(f"Tarayıcı adresi: {self.url}")

    def stop(self):
        self.stop_requested = True
        self.status.set("Durduruluyor…")
        self.stop_button.configure(state="disabled")
        if self.session:
            self.session.send({"type": "stop"})

    def close(self):
        if self.action:
            self.closing = True
            if self.action == "start":
                self.stop()
            else:
                self.status.set("İşlem tamamlanınca kapanacak…")
            return
        self.persist()
        self.closed = True
        self.window.destroy()

    def prompt(self, kind):
        if kind == "cache_clear":
            return messagebox.askyesno(
                "Paket önbelleğini temizle",
                f"{PROFILES[self.profile]} profilinin saklanan kurulum paketleri silinecek. "
                "Kurulu paketler ve mevcut ZIP dosyaları korunacak. Devam edilsin mi?",
                default="no", parent=self.window)
        if kind == "migrate":
            return messagebox.askyesno("SQLite migration",
                                       "Mevcut veritabanı yedeklenip doğrulandıktan sonra migration uygulanacak. "
                                       "Devam edilsin mi?", parent=self.window)
        if kind == "tls":
            return messagebox.askyesno("TLS yenileme",
                                       "Seçili sertifika ve anahtar yedeklenip aynı yollarda yenilenecek. "
                                       "İstemcilerin yeni sertifikaya güvenmesi gerekecek. Devam edilsin mi?",
                                       parent=self.window)
        return self.admin_dialog()

    def admin_dialog(self):
        dialog = tk.Toplevel(self.window)
        dialog.title("İlk yönetici")
        dialog.transient(self.window)
        dialog.resizable(False, False)
        dialog.grab_set()
        box = ttk.Frame(dialog, padding=18)
        box.pack(fill="both", expand=True)
        values = {name: tk.StringVar() for name in ("username", "email", "password", "confirmation")}
        result = None
        entry = None
        for row, (key, label) in enumerate(zip(values, ("Kullanıcı adı", "E-posta (isteğe bağlı)",
                                                       "Parola", "Parola tekrar"))):
            ttk.Label(box, text=label).grid(row=row, column=0, sticky="w", pady=4, padx=(0, 10))
            field = ttk.Entry(box, textvariable=values[key], width=30, show="*" if row >= 2 else "")
            field.grid(row=row, column=1, sticky="ew")
            entry = entry or field
        feedback = tk.StringVar()
        ttk.Label(box, textvariable=feedback).grid(row=4, columnspan=2, sticky="w")

        def submit(_event=None):
            nonlocal result
            if not values["username"].get().strip() or not values["password"].get():
                feedback.set("Kullanıcı adı ve parola gerekli.")
            elif values["password"].get() != values["confirmation"].get():
                feedback.set("Parolalar eşleşmiyor.")
            else:
                result = {key: values[key].get() for key in ("username", "email", "password")}
                dialog.destroy()

        ttk.Button(box, text="Vazgeç", command=dialog.destroy).grid(row=5, column=0, sticky="w", pady=(12, 0))
        ttk.Button(box, text="Hesap oluştur", command=submit).grid(row=5, column=1, sticky="e", pady=(12, 0))
        dialog.bind("<Return>", submit)
        dialog.bind("<Escape>", lambda _event: dialog.destroy())
        entry.focus_set()
        self.window.wait_window(dialog)
        return result

    def save_zip_dialog(self, title, filename, parent=None):
        return filedialog.asksaveasfilename(parent=parent or self.window, title=title,
                                            defaultextension=".zip", initialfile=filename,
                                            filetypes=[("ZIP arşivi", "*.zip")], confirmoverwrite=False)

    def project_zip(self):
        include = messagebox.askyesnocancel("Proje ZIP’i",
                                             "Seçili profilin offline bağımlılıkları da eklensin mi?",
                                             parent=self.window)
        if include is None:
            return
        output = self.save_zip_dialog("Proje ZIP’i oluştur", f"numarator-{PROFILES[self.profile].lower()}.zip")
        if output:
            self.run("project", output=output, packages=include)

    def git_dialog(self):
        if self.review:
            self.review["window"].lift()
            self.review["window"].focus_set()
            return
        dialog = tk.Toplevel(self.window)
        dialog.title("Git değişikliklerini paketle")
        dialog.geometry("640x370")
        dialog.transient(self.window)
        body = ttk.Frame(dialog, padding=12)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="En yeni commit’ten başlayarak paketlenecek commit sayısını seçin.").pack(anchor="w")
        list_box = ttk.Treeview(body, columns=("date", "id", "subject"), show="headings", height=10)
        for name, title, width in (("date", "Tarih", 128), ("id", "Commit", 76), ("subject", "Açıklama", 350)):
            list_box.heading(name, text=title, anchor="w")
            list_box.column(name, width=width, stretch=name == "subject")
        list_box.pack(fill="both", expand=True, pady=8)
        controls = ttk.Frame(body)
        controls.pack(fill="x")
        count = ttk.Spinbox(controls, from_=1, to=1, width=5)
        count.set("1")
        count.pack(side="left", padx=(0, 8))
        refresh = ttk.Button(controls, text="Yenile", command=lambda: self.run("history", offset=0))
        refresh.pack(side="left")
        show_more = ttk.Button(controls, text="Daha fazla göster", command=lambda: self.run(
            "history", offset=len(list_box.get_children()), head=self.review["head"]))
        show_more.pack(side="left", padx=6)
        export = ttk.Button(controls, text="ZIP oluştur…", command=self.commit_zip)
        export.pack(side="right")
        self.review = {"window": dialog, "list": list_box, "count": count, "export": export,
                       "refresh": refresh, "next": show_more, "head": "", "more": False}

        def dismiss():
            self.review = None
            dialog.destroy()

        dialog.protocol("WM_DELETE_WINDOW", dismiss)
        self.run("history", offset=0)

    def update_history(self, event):
        listing = self.review["list"]
        if not event["offset"]:
            listing.delete(*listing.get_children())
        for commit in event["commits"]:
            listing.insert("", "end", values=(commit["date"], commit["id"][:8], commit["subject"]))
        self.review.update(head=event["head"], more=event["more"])
        self.review["count"].configure(to=max(1, len(listing.get_children())))

    def commit_zip(self):
        view = self.review
        try:
            count = int(view["count"].get())
            if not 1 <= count <= len(view["list"].get_children()):
                raise ValueError
        except ValueError:
            messagebox.showerror("Commit seçimi", "Listede bulunan geçerli bir commit sayısı seçin.",
                                 parent=view["window"])
            return
        output = self.save_zip_dialog("Git ZIP’i oluştur", "numarator-git.zip", view["window"])
        if output:
            self.run("commits", output=output, head=view["head"], count=count)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke-test", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    root = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve()
    source = root.parent if getattr(sys, "frozen", False) else root.parents[2]
    window = None
    try:
        if os.name == "nt":
            import ctypes
            ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        window = tk.Tk()
        if os.name == "nt":
            window.iconbitmap(default=str(source / "packaging/numarator.ico"))
        if os.name == "nt" and getattr(sys, "frozen", False):
            # Keep the bundle available to this process without changing the
            # DLL search path inherited by the operator's Python installation.
            dll_directory = os.add_dll_directory(sys._MEIPASS)
            ctypes.windll.kernel32.SetDllDirectoryW(None)
        style = ttk.Style(window)
        if "vista" in style.theme_names():
            style.theme_use("vista")
        manager = Manager(window, source)
        if args.smoke_test:
            def smoke():
                window.update_idletasks()
                args.smoke_test.write_text(json.dumps({"ready": bool(window.winfo_viewable()),
                                                       "title": window.title(),
                                                       "tk": tk.TkVersion}), encoding="utf-8")
                window.destroy()
            window.after(250, smoke)
        window.mainloop()
        if os.name == "nt" and getattr(sys, "frozen", False):
            dll_directory.close()
        return 0
    except (tk.TclError, OSError, LauncherError) as error:
        if window is not None:
            messagebox.showerror("Numarator Manager", str(error), parent=window)
            window.destroy()
        elif os.name == "nt":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, str(error), "Numarator Manager", 0x10)
        return 1
