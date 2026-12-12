"""Numarator Manager tests that do not depend on a desktop or real project data."""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock
from zipfile import ZipFile


class ManagerPackageTests(unittest.TestCase):
    def setUp(self):
        from scripts.test_launcher import create_project

        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.project = create_project(Path(temporary.name))
        requirements = self.project.requirements.parent
        (requirements / "base.txt").write_text("Django==5.2.19\n-c constraints.txt\n", encoding="utf-8")
        (requirements / "constraints.txt").write_text(
            "asgiref==3.13.0\nasync-timeout==5.0.1\n", encoding="utf-8",
        )
        self.project.package_lock.write_text('{"packages": {"": {}}}', encoding="utf-8")

    def check(self, **versions):
        from scripts.manager import packages

        installed = [{"name": name, "version": version} for name, version in versions.items()]
        result = subprocess.CompletedProcess([], 0, stdout=json.dumps(installed))
        with (
            mock.patch.object(packages, "ensure_virtual_environment"),
            mock.patch.object(packages, "require_node"),
            mock.patch.object(packages, "required_tool", return_value="npm"),
            mock.patch.object(packages, "run", return_value=result),
        ):
            packages.check_packages(self.project)

    def test_compatible_installed_dependency_must_match_constraint(self):
        from scripts.launcher.model import LauncherError

        with redirect_stdout(StringIO()) as output, self.assertRaises(LauncherError):
            self.check(Django="5.2.19", asgiref="3.8.1")
        self.assertIn("asgiref==3.13.0", output.getvalue())
        self.assertNotIn("async-timeout", output.getvalue())

    def test_constraint_does_not_require_absent_platform_dependency(self):
        with redirect_stdout(StringIO()):
            self.check(Django="5.2.19", asgiref="3.13.0")

    def test_missing_direct_requirement_still_fails(self):
        from scripts.launcher.model import LauncherError

        with redirect_stdout(StringIO()) as output, self.assertRaises(LauncherError):
            self.check(asgiref="3.13.0", async_timeout="5.0.1")
        self.assertIn("Django==5.2.19", output.getvalue())


class ManagerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_profile_uses_quickstart_defaults_and_only_saves_public_fields(self):
        from scripts.manager.settings import load, save
        from scripts.launcher.quickstart_state import Paths, save_json

        paths = Paths(self.root, self.root / "checkout")
        save_json(paths.settings, {"version": 1, "development": {"backend_port": 8100}})
        self.assertEqual(load(paths)["development"]["backend_port"], 8100)
        save(paths, "development", {"backend_port": "8200", "password": "never store this"})
        self.assertEqual(load(paths)["development"]["backend_port"], "8200")
        self.assertNotIn("never store this", (paths.checkout / "manager.json").read_text())
        self.assertEqual(json.loads(paths.settings.read_text())["development"]["backend_port"], 8100)

    def test_admin_prompt_asks_for_credentials_over_the_private_pipe(self):
        from scripts.manager.worker import Control, EVENT_PREFIX

        control = Control()
        control.replies.put({"username": "operator", "password": "private"})
        with redirect_stdout(StringIO()) as output:
            reply = control.ask("admin")
        self.assertEqual(reply["username"], "operator")
        self.assertEqual(json.loads(output.getvalue().removeprefix(EVENT_PREFIX)),
                         {"type": "prompt", "kind": "admin"})

    def test_sqlite_backup_copies_committed_wal_data(self):
        from backend.config.manager_data import backup_sqlite

        database = self.root / "data.sqlite3"
        with sqlite3.connect(database) as connection:
            self.addCleanup(connection.close)
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("CREATE TABLE example (value TEXT)")
            connection.execute("INSERT INTO example VALUES ('kept')")
            connection.commit()
            backup = backup_sqlite(database, self.root / "backups")
        with sqlite3.connect(backup) as connection:
            self.addCleanup(connection.close)
            self.assertEqual(connection.execute("SELECT value FROM example").fetchone(), ("kept",))

    def test_first_run_allows_only_the_empty_database_created_by_django_checks(self):
        from django.core.management.base import CommandError
        from backend.config import manager_setup

        database = self.root / "data.sqlite3"
        database.touch()
        with mock.patch.object(manager_setup, "sqlite_path", return_value=database), \
                mock.patch.object(manager_setup, "call_command") as command:
            manager_setup.manager_migrate(None, new_only=True)
            command.assert_called_once_with("migrate", interactive=False)
            with sqlite3.connect(database) as connection:
                self.addCleanup(connection.close)
                connection.execute("CREATE TABLE existing_data (value TEXT)")
            with self.assertRaises(CommandError):
                manager_setup.manager_migrate(None, new_only=True)

    def test_prod_start_identifies_missing_tls_file_and_offers_generation(self):
        from scripts.launcher.model import LauncherError, Project
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager.settings import load
        from scripts.manager.worker import settings_env

        paths = Paths(self.root / "account", self.root / "account" / "checkout")
        project = Project(self.root / "source", "production")
        values = load(paths)["production"]
        values.update(host="127.0.0.1", port="443")
        with mock.patch("scripts.manager.worker.require_port"), mock.patch.dict(os.environ, clear=True):
            for field in ("tls_cert_file", "tls_key_file"):
                path = Path(values[field])
                with self.subTest(field=field):
                    with self.assertRaises(LauncherError) as failure:
                        settings_env(values, project, paths)
                    self.assertIn(str(path), str(failure.exception))
                    self.assertIn("TLS oluştur / yenile", str(failure.exception))
                path.parent.mkdir(exist_ok=True)
                path.touch()
        self.assertFalse(paths.env_file.exists())

    @unittest.skipUnless(os.name == "nt", "Windows open files cannot be replaced")
    def test_tls_renewal_reports_locked_key_and_can_retry(self):
        from scripts.launcher.model import LauncherError, Project
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager.settings import load
        from scripts.manager.worker import Control, tls

        project = Project(Path(__file__).resolve().parents[1], "production")
        paths = Paths(self.root / "account", self.root / "account" / "checkout")
        values = load(paths)["production"]
        values.update(host="127.0.0.1", port="443")
        cert, key = (Path(values[name]) for name in ("tls_cert_file", "tls_key_file"))
        control = Control()
        with mock.patch.object(Project, "python", Path(sys.executable)), redirect_stdout(StringIO()):
            tls(project, paths, values, control)
            original = (cert.read_bytes(), key.read_bytes())
            control.replies.put(True)
            with key.open("rb"), self.assertRaises(LauncherError) as failure:
                tls(project, paths, values, control)
            self.assertIn(str(key), str(failure.exception))
            self.assertEqual((cert.read_bytes(), key.read_bytes()), original)
            control.replies.put(True)
            tls(project, paths, values, control)
        self.assertNotEqual(cert.read_bytes(), original[0])
        self.assertNotEqual(key.read_bytes(), original[1])

    @unittest.skipUnless(os.name == "nt", "Windows TLS directory permissions")
    def test_tls_creation_and_renewal_work_when_icacls_times_out(self):
        from types import SimpleNamespace

        from backend.config.manager_setup import generate_tls
        from backend.config.native_tls import validate_tls

        cert, key = self.root / "tls" / "server.crt", self.root / "tls" / "server.key"
        backups = self.root / "backups"
        args = SimpleNamespace(host="127.0.0.1", cert=cert, key=key, backups=backups, replace=False)
        run = subprocess.run

        def timeout_icacls(command, *arguments, **options):
            if Path(command[0]).name.lower() == "icacls.exe":
                raise subprocess.TimeoutExpired(command, 10)
            return run(command, *arguments, **options)

        with mock.patch("subprocess.run", side_effect=timeout_icacls), redirect_stdout(StringIO()):
            generate_tls(args)
            original = (cert.read_bytes(), key.read_bytes())
            args.replace = True
            generate_tls(args)

        validate_tls(cert, key, args.host)
        backup, = backups.glob("tls-*")
        self.assertEqual((backup / "certificate.pem").read_bytes(), original[0])
        self.assertEqual((backup / "private-key.pem").read_bytes(), original[1])
        self.assertNotEqual(key.read_bytes(), original[1])

    def test_tls_publish_restores_first_target_if_second_replace_fails(self):
        from backend.config.manager_data import publish_tls

        cert, key = self.root / "server.crt", self.root / "server.key"
        cert.write_bytes(b"previous cert")
        key.write_bytes(b"previous key")
        from os import replace

        def replace_pair(source, target):
            if target == key:
                raise PermissionError("locked key")
            return replace(source, target)

        with mock.patch("backend.config.manager_data.os.replace", side_effect=replace_pair):
            with self.assertRaises(PermissionError):
                publish_tls(cert, key, b"new cert", b"new key", self.root / "backups", replace_existing=True)
        self.assertEqual(cert.read_bytes(), b"previous cert")
        self.assertEqual(key.read_bytes(), b"previous key")

    def test_retry_recovers_an_interrupted_tls_publish(self):
        from backend.config.manager_data import publish_tls, recover_tls

        cert, key = self.root / "server.crt", self.root / "server.key"
        cert.write_bytes(b"previous cert")
        key.write_bytes(b"previous key")
        real_replace = os.replace

        def interrupt(source, target):
            if target == key:
                raise KeyboardInterrupt
            return real_replace(source, target)

        backups = self.root / "backups"
        with mock.patch("backend.config.manager_data.os.replace", side_effect=interrupt):
            with self.assertRaises(KeyboardInterrupt):
                publish_tls(cert, key, b"new cert", b"new key", backups, replace_existing=True)
        self.assertEqual(cert.read_bytes(), b"new cert")
        recover_tls(cert, key, backups)
        self.assertEqual(cert.read_bytes(), b"previous cert")
        self.assertEqual(key.read_bytes(), b"previous key")
        self.assertEqual(list(backups.glob("tls-*/pending.json")), [])

    @unittest.skipUnless(os.name == "nt", "Windows checkout locking")
    def test_cli_package_setup_obeys_checkout_lock(self):
        from scripts.launcher import cli
        from scripts.launcher.model import Project
        from scripts.launcher.quickstart_state import Paths, checkout_lock

        project = Project(self.root / "source")
        paths = Paths(self.root / "account", self.root / "account" / "checkout")
        with mock.patch.object(cli.Paths, "for_project", return_value=paths), \
                mock.patch.object(cli.Project, "load", return_value=project), \
                mock.patch.object(cli, "dispatch") as dispatch, \
                checkout_lock(paths), redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            self.assertEqual(cli.main(["setup"]), 1)
            dispatch.assert_not_called()

    def test_corporate_sources_reject_urls_with_credentials(self):
        from scripts.manager.packages import source_url
        from scripts.launcher.model import LauncherError

        self.assertEqual(source_url("https://mirror.example/npm/"), "https://mirror.example/npm/")
        for url in ("http://mirror.example/npm/", "https://user:secret@mirror.example/npm/", "https://site/?token=x"):
            with self.subTest(url=url), self.assertRaises(LauncherError):
                source_url(url)

    def test_offline_manifest_probes_do_not_read_the_manager_control_pipe(self):
        from scripts.launcher import offline_manifest

        with mock.patch.object(offline_manifest, "required_tool", return_value="npm.cmd"), \
                mock.patch.object(offline_manifest.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = "fixture"
            offline_manifest.git_commit(self.root)
            offline_manifest.command_version("npm")
        for call in run.call_args_list:
            self.assertEqual(call.kwargs.get("stdin"), subprocess.DEVNULL)

    def test_git_archive_uses_commit_bytes_and_records_deletions(self):
        from scripts.manager.archive import export_commits, history

        def git(*args):
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
            subprocess.run(["git", "-C", str(self.root), *args], env=env, check=True, capture_output=True)

        git("init", "--template=")
        git("config", "user.name", "Manager Test")
        git("config", "user.email", "manager@example.test")
        name = "belge-ş.txt"
        (self.root / name).write_text("first")
        (self.root / "old.txt").write_text("remove")
        (self.root / "Title.txt").write_text("case-only rename")
        git("add", ".")
        git("commit", "-m", "first")
        (self.root / name).write_text("committed")
        (self.root / "old.txt").unlink()
        (self.root / "server.key").write_text("private")
        git("mv", "Title.txt", "rename-stage.txt")
        git("mv", "rename-stage.txt", "title.txt")
        git("add", "-A")
        git("commit", "-m", "second")
        (self.root / name).write_text("working copy")
        head, commits, more = history(self.root)
        self.assertEqual(len(commits), 2)
        self.assertFalse(more)
        output = self.root / "change.zip"
        export_commits(self.root, head, 1, output)
        with ZipFile(output) as archive:
            self.assertEqual(archive.read("files/" + name), b"committed")
            self.assertEqual(archive.read("files/title.txt"), b"case-only rename")
            self.assertEqual(json.loads(archive.read("changes.json"))["deleted"], ["Title.txt", "old.txt"])
            self.assertNotIn("files/server.key", archive.namelist())
