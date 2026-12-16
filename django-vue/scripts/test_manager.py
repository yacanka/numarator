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


class ManagerCacheTests(unittest.TestCase):
    def setUp(self):
        from scripts.launcher.quickstart_state import Paths
        from scripts.test_launcher import create_project

        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.paths = Paths(self.root, self.root / "checkout")
        self.project = create_project(self.root / "project")
        self.values = {"source": "online", "offline_dir": ""}
        self.enterContext(mock.patch.dict(os.environ))
        self.enterContext(mock.patch("scripts.launcher.offline_manifest.toolchain_metadata", return_value={}))

    def test_zip_never_downloads_dependencies_when_cache_is_missing(self):
        from scripts.launcher.model import LauncherError
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager import archive

        project = self.project
        sources = [p.relative_to(project.root) for p in
                   (project.manage_py, project.package_json, project.package_lock, project.requirements)]
        sources.append(Path("launcher.py"))
        with mock.patch.object(archive, "working_sources", return_value=sources), \
                mock.patch.object(Paths, "for_project", return_value=self.paths), \
                mock.patch("scripts.launcher.dependencies.run", side_effect=AssertionError("download")), \
                self.assertRaisesRegex(LauncherError, "Eksik paketleri indir"):
            archive.export_project(project, self.values, self.root / "export.zip", True)
        self.assertFalse((self.root / "export.zip").exists())

    def make_cache(self):
        from scripts.manager import packages

        def wheels(project, path, **kwargs):
            path.mkdir(parents=True)
            (path / "valid.whl").write_bytes(b"wheel")

        def npm(project, path, previous):
            path.mkdir(parents=True)
            (path / "blob").write_bytes(b"content")

        self.wheels = self.enterContext(mock.patch.object(packages, "prepare_wheels", side_effect=wheels))
        self.npm = self.enterContext(mock.patch.object(packages, "prepare_cached_npm", side_effect=npm))
        return packages.prepare_cache(self.project, self.paths, self.values)

    def test_network_installs_do_not_depend_on_offline_preparation(self):
        from scripts.manager import packages

        corporate = dict(source="corporate", pip_index="https://example.org/pypi/simple/",
                         npm_registry="https://example.org/repository/npm/")
        for values in (self.values, corporate):
            with self.subTest(source=values["source"]), \
                    mock.patch.object(packages, "require_node"), \
                    mock.patch.object(packages, "prepare_cache", side_effect=FileNotFoundError(2, "cache")), \
                    mock.patch.object(packages, "verify_cache", side_effect=AssertionError("cache read")), \
                    mock.patch.object(packages, "install") as install:
                packages.install_packages(self.project, self.paths, values)
                self.assertEqual(install.call_args.args[2], "online")
                self.assertEqual(os.environ["PIP_INDEX_URL"], values.get("pip_index", packages.PUBLIC_PYPI))
                self.assertEqual(os.environ["NPM_CONFIG_REGISTRY"], values.get("npm_registry", packages.PUBLIC_NPM))
                self.assertNotIn("NPM_CONFIG_OFFLINE", os.environ)

    def test_offline_install_uses_verified_cache_without_downloading_again(self):
        from scripts.manager import packages

        cache = self.make_cache()
        values = dict(source="offline", offline_dir=str(cache))
        with mock.patch.object(packages, "require_node"), mock.patch.object(packages, "install") as install:
            packages.install_packages(self.project, self.paths, values)
        self.assertEqual(install.call_args.args[2:], ("offline", cache))
        self.assertEqual(os.environ["NPM_CONFIG_OFFLINE"], "true")
        self.wheels.assert_called_once()
        self.npm.assert_called_once()
        self.assertIn("1 Python", packages.cache_summary(self.paths, self.project.environment))

    def test_long_npm_digest_paths_survive_staging_and_verification(self):
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager import packages

        home = self.root / ("profile-" + "x" * 50)
        paths = Paths(home, home / "launcher" / "0123456789abcdef")
        relative = Path("_cacache/content-v2/sha512/aa/bb") / ("c" * 124)

        def stage_npm(project, path, previous):
            file = path / relative
            self.assertGreater(len(str(file)), 260)
            if os.name == "nt":
                self.assertTrue(str(file).startswith("\\\\?\\"))
            file.parent.mkdir(parents=True)
            file.write_bytes(b"fixture")

        with mock.patch.object(packages, "prepare_cached_npm", side_effect=stage_npm), \
                mock.patch.object(packages, "prepare_wheels"):
            cache = packages.prepare_cache(self.project, paths, self.values)
        self.assertEqual(packages.verify_cache(self.project, paths, self.values), cache)
        self.assertEqual((cache / "npm-cache" / relative).read_bytes(), b"fixture")
        self.assertIn("1 npm", packages.cache_summary(paths, "development"))
        packages.clear_cache(paths, "development")
        self.assertFalse(cache.exists())

    def test_changed_source_or_inputs_require_refresh(self):
        from scripts.launcher.model import LauncherError
        from scripts.manager import packages

        self.make_cache()
        mirrors = dict(source="corporate", pip_index="https://example.org/pypi/",
                       npm_registry="https://example.org/npm/")
        with self.assertRaises(LauncherError):
            packages.verify_cache(self.project, self.paths, mirrors)
        for path in (self.project.package_json, self.project.package_lock, self.project.requirements):
            original = path.read_bytes()
            path.write_bytes(original + b"\n")
            with self.subTest(path=path), self.assertRaises(LauncherError):
                packages.verify_cache(self.project, self.paths, self.values)
            path.write_bytes(original)

    def test_failed_refresh_preserves_cache_and_reuses_only_verified_wheels(self):
        from scripts.launcher.model import LauncherError
        from scripts.manager import packages

        cache = self.make_cache()
        (cache / "wheels" / "extra.whl").write_bytes(b"not in manifest")
        with self.assertRaises(LauncherError):
            packages.verify_cache(self.project, self.paths, self.values)

        def fail(project, wheels, *, reuse):
            self.assertEqual([p.name for p in reuse.iterdir()], ["valid.whl"])
            raise LauncherError("download failed")

        self.wheels.side_effect = fail
        with self.assertRaisesRegex(LauncherError, "download failed"):
            packages.prepare_cache(self.project, self.paths, self.values)
        self.assertEqual((cache / "wheels" / "valid.whl").read_bytes(), b"wheel")

    def test_corrupt_wheels_are_not_reused(self):
        from scripts.manager import packages

        cache = self.make_cache()
        (cache / "wheels" / "valid.whl").write_bytes(b"bad")
        packages.prepare_cache(self.project, self.paths, self.values)
        self.assertIsNone(self.wheels.call_args.kwargs["reuse"])
        self.assertEqual((cache / "wheels" / "valid.whl").read_bytes(), b"wheel")

    def test_clear_is_scoped_and_refuses_unowned_or_linked_directories(self):
        from scripts.launcher.model import LauncherError
        from scripts.manager import packages

        cache = self.make_cache()
        other = packages.cache_path(self.paths, "production")
        other.mkdir()
        (other / "data").write_bytes(b"keep")
        with self.assertRaises(LauncherError):
            packages.clear_cache(self.paths, "production")
        with self.assertRaises(LauncherError):
            packages.clear_cache(self.paths, "../")
        with mock.patch.object(packages.stat, "S_ISLNK", return_value=True), self.assertRaises(LauncherError):
            packages.clear_cache(self.paths, "development")
        packages.clear_cache(self.paths, "development")
        self.assertFalse(cache.exists())
        self.assertEqual((other / "data").read_bytes(), b"keep")

    def test_npm_seed_filters_unrelated_and_corrupt_content(self):
        import base64
        import hashlib
        from scripts.launcher import dependencies

        sha = hashlib.sha512(b"package").digest()
        integrity = "sha512-" + base64.b64encode(sha).decode()
        self.project.package_lock.write_text(json.dumps({"packages": {"node_modules/test": {
            "integrity": integrity,
        }}}), encoding="utf-8")
        entries = dependencies.npm_content_paths(self.project, "win32", "x64")
        relative = next(iter(entries))
        source = self.root / "shared" / relative
        source.parent.mkdir(parents=True)
        source.with_name("unrelated").write_bytes(b"other")
        source.write_bytes(b"corrupt")
        destination = self.root / "seed"
        self.assertEqual(dependencies.copy_npm_content(entries, [self.root / "shared"], destination), 0)
        source.write_bytes(b"package")
        self.assertEqual(dependencies.copy_npm_content(entries, [self.root / "shared"], destination), 1)
        self.assertEqual([p for p in destination.rglob("*") if p.is_file()], [destination / relative])

    def test_windows_seed_uses_only_compatible_packages_and_skips_network(self):
        import base64
        import hashlib
        from scripts.launcher import dependencies

        blob = b"win32"
        digest = base64.b64encode(hashlib.sha512(blob).digest()).decode()
        self.project.package_lock.write_text(json.dumps({"packages": {
            "node_modules/bin": {"os": ["win32"], "cpu": ["x64"], "integrity": "sha512-" + digest},
            "node_modules/linux": {"os": ["linux"]},
            "node_modules/other": {"cpu": ["!x64"]},
        }}), encoding="utf-8")
        entries = dependencies.npm_content_paths(self.project, "win32", "x64")
        self.assertEqual(len(entries), 1)
        relative = next(iter(entries))
        shared = self.root / "shared"
        (shared / relative).parent.mkdir(parents=True)
        (shared / relative).write_bytes(blob)
        target = self.root / "target"
        with mock.patch.dict(os.environ, NPM_CONFIG_CACHE=str(shared)), \
                mock.patch.object(dependencies, "required_tool", return_value="node"), \
                mock.patch.object(dependencies, "run", return_value=mock.Mock(stdout='["win32","x64"]')), \
                mock.patch.object(dependencies, "populate_npm_cache") as download, \
                mock.patch.object(dependencies, "verify_npm_cache") as verify:
            dependencies.prepare_cached_npm(self.project, target, self.root / "previous")
        download.assert_not_called()
        verify.assert_called_once_with(self.project, target)
        self.assertEqual((target / relative).read_bytes(), blob)

    def test_ci_can_install_without_persisting_any_tarballs(self):
        import base64
        import hashlib
        from scripts.launcher import dependencies

        blob = b"original tarball"
        digest = base64.b64encode(hashlib.sha512(blob).digest()).decode()
        self.project.package_lock.write_text(json.dumps({"packages": {
            "node_modules/@example/lib": {"version": "1.2.3", "integrity": "sha512-" + digest},
        }}), encoding="utf-8")
        target = self.root / "target"
        relative = next(iter(dependencies.npm_content_paths(self.project, "win32", "x64")))
        self.enterContext(mock.patch.dict(os.environ, NPM_CONFIG_CACHE=str(self.root / "empty")))
        self.enterContext(mock.patch.object(dependencies, "required_tool", side_effect=lambda name: name))

        def simulate(command, cwd, **kwargs):
            if command[1] == "pack":
                self.assertIn("--ignore-scripts", command)
                self.assertIn("@example/lib@1.2.3", command)
                destination = Path(command[command.index("--pack-destination") + 1])
                (destination / "example-lib-1.2.3.tgz").write_bytes(blob)
            return mock.Mock(stdout='["win32","x64"]')

        with mock.patch.object(dependencies, "run", side_effect=simulate) as run:
            dependencies.prepare_cached_npm(self.project, target, self.root / "old")
        self.assertEqual((target / relative).read_bytes(), blob)
        self.assertIn("--offline", run.call_args.args[0])
        self.assertEqual([p for p in target.rglob("*") if p.is_file()], [target / relative])

    def test_pack_rejects_tampered_outputs_and_missing_archives(self):
        import hashlib
        from scripts.launcher.dependencies import import_npm_archives
        from scripts.launcher.model import LauncherError

        cache = self.root / "cache"
        expected = {hashlib.sha512(b"original").digest(): Path("blob")}
        with self.assertRaisesRegex(LauncherError, "npm pack"):
            import_npm_archives(self.root, cache, expected)
        (self.root / "wrong.tgz").write_bytes(b"tampered")
        with self.assertRaisesRegex(LauncherError, "SHA-512"):
            import_npm_archives(self.root, cache, expected)
        self.assertFalse(cache.exists())

    def test_pack_never_passes_untrusted_commands_or_urls_to_npm(self):
        import base64
        from scripts.launcher.dependencies import npm_pack_specs
        from scripts.launcher.model import LauncherError

        digest = bytes(64)
        integrity = "sha512-" + base64.b64encode(digest).decode()
        for name, version in (("test&other", "1.0.0"), ("--option", "1.0.0"),
                              ("test", "https://example.org/"), ("test", "^1.0.0")):
            self.project.package_lock.write_text(json.dumps({"packages": {
                "node_modules/" + name: {"integrity": integrity, "version": version},
            }}), encoding="utf-8")
            with self.subTest(name=name, version=version), self.assertRaises(LauncherError):
                npm_pack_specs(self.project, {Path("blob"): digest})

    def test_missing_native_rollup_for_active_runtime_is_not_ignored(self):
        from scripts.launcher import dependencies

        prefix = "@rollup/rollup-win32-x64-"
        self.project.package_lock.write_text(json.dumps({"packages": {
            "node_modules/" + prefix + suffix: {"optional": True} for suffix in ("gnu", "msvc")
        }}), encoding="utf-8")
        for runtime, active in (("Windows_NT", "msvc"), ("MINGW32_NT-10", "gnu")):
            for variant in ("msvc", "gnu"):
                specs = {b"key": prefix + variant + "@4.61.1"}
                with mock.patch.object(dependencies, "required_tool", return_value="node"), \
                        mock.patch.object(dependencies, "run", return_value=mock.Mock(stdout=runtime)):
                    dependencies.omit_unused_rollup_variant(self.project, specs)
                self.assertEqual(bool(specs), variant == active)

    def test_refresh_rollback_restores_previous_cache_on_publish_failure(self):
        from scripts.manager import packages

        cache = self.make_cache()
        with self.assertRaises(FileNotFoundError):
            packages.replace_cache(self.root / "unavailable", cache)
        self.assertEqual(packages.verify_cache(self.project, self.paths, self.values), cache)

    def test_offline_source_does_not_prepare_or_clear_the_external_folder(self):
        from scripts.launcher.model import LauncherError
        from scripts.manager import packages

        original = self.make_cache()
        external = self.root / "external"
        original.rename(external)
        values = dict(source="offline", offline_dir=str(external))
        self.assertEqual(packages.verify_cache(self.project, self.paths, values), external)
        with self.assertRaises(LauncherError):
            packages.prepare_cache(self.project, self.paths, values)
        packages.clear_cache(self.paths, self.project.environment)
        self.assertTrue((external / "manifest.json").exists())

    def test_export_verifies_cached_payload_and_omits_local_metadata(self):
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager import archive

        cache = self.make_cache()
        project = self.project
        (project.root / "launcher.py").write_bytes(b"")
        sources = [p.relative_to(project.root) for p in project.root.rglob("*") if p.is_file()]
        output = self.root / "project.zip"
        with mock.patch.object(archive, "working_sources", return_value=sources), \
                mock.patch.object(Paths, "for_project", return_value=self.paths), \
                mock.patch.object(archive, "verify_installation") as verify:
            archive.export_project(project, self.values, output, True)
        verify.assert_called_once_with(project, cache)
        with ZipFile(output) as bundle:
            self.assertIn("offline/manifest.json", bundle.namelist())
            self.assertIn("offline/wheels/valid.whl", bundle.namelist())
            self.assertNotIn("offline/manager-cache.json", bundle.namelist())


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

    def test_split_checkout_preserves_settings_and_exports_only_application_changes(self):
        from scripts.launcher.model import LauncherError, Project
        from scripts.launcher.production import external_file
        from scripts.launcher.quickstart_state import Paths
        from scripts.manager import archive

        def git(*args):
            env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
            subprocess.run(["git", "-C", str(self.root), *args], env=env, check=True, capture_output=True)

        git("init", "--template=")
        git("config", "user.name", "Manager Test")
        git("config", "user.email", "manager@example.test")
        (self.root / "launcher.py").write_text("original")
        (self.root / "unchanged.txt").write_text("same")
        git("add", ".")
        git("commit", "-m", "original")
        app = self.root / "django-vue"
        app.mkdir()
        git("mv", "launcher.py", "unchanged.txt", "django-vue/")
        (app / "launcher.py").write_text("updated")
        (self.root / "launcher.py").write_text("wrapper")
        (self.root / "vue-sharepoint").mkdir()
        (self.root / "vue-sharepoint" / ".gitkeep").touch()
        git("add", ".")
        git("commit", "-m", "split")

        self.assertTrue(archive.available(app))
        self.assertEqual(archive.working_sources(app), [Path("launcher.py"), Path("unchanged.txt")])
        with mock.patch.dict(os.environ, LOCALAPPDATA=str(self.root.parent)):
            self.assertEqual(Paths.for_project(Project(app)), Paths.for_project(Project(self.root)))
        with self.assertRaises(LauncherError):
            external_file(Project(app), self.root / "launcher.py", "env")
        head, _, _ = archive.history(app)
        output = self.root / "update.zip"
        archive.export_commits(app, head, 1, output)
        with ZipFile(output) as bundle:
            self.assertEqual(bundle.read("files/launcher.py"), b"updated")
            changes = json.loads(bundle.read("changes.json"))
            self.assertEqual(changes["changed"], ["launcher.py"])
            self.assertEqual(changes["deleted"], [])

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
