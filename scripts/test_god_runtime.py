"""Exercise the first-use installer without network access or runtime dependencies."""

import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import god_runtime as runtime


class RuntimeInstallTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / "runtime"
        self.archive = Path(tmp.name) / "mirror" / "runtime.zip"
        self.archive.parent.mkdir()
        self.primary = Path(tmp.name) / "primary"
        self.primary.mkdir()
        mirror = patch.object(runtime, "MIRRORS", [p.as_uri() + "/" for p in (self.primary, self.archive.parent)])
        mirror.start()
        self.addCleanup(mirror.stop)

    def package(self, extra=None):
        with zipfile.ZipFile(self.archive, "w") as out:
            for name in runtime.REQUIRED:
                out.writestr(name, "fixture")
            if extra:
                out.writestr(extra, "unsafe")
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def test_mirror_repair_and_offline_restart(self):
        digest = self.package()
        (self.primary / self.archive.name).write_bytes(b"interrupted download")
        runtime.install(self.dest, digest, self.archive.name)
        for name in ("uv.lock", "jiuwenswarm/start_services.py", "jiuwenswarm/channels/web/frontend/package.json"):
            with self.subTest(missing=name):
                path = self.dest / name
                path.unlink()
                runtime.install(self.dest, digest, self.archive.name)
                self.assertEqual(path.read_text(), "fixture")
        with patch.object(runtime, "urlopen", side_effect=AssertionError("unexpected download")):
            runtime.install(self.dest, digest, self.archive.name)

    @patch("god_runtime.time.sleep")
    @patch("god_runtime.subprocess.run")
    def test_interrupted_git_fetch_retries_same_lock(self, run, sleep):
        run.side_effect = [
            subprocess.CompletedProcess([], 1, stderr="error: RPC failed; curl 18 transfer closed"),
            subprocess.CompletedProcess([], 0, stderr=""),
        ]
        runtime.sync_dependencies(self.dest)
        self.assertEqual(run.call_count, 2)
        self.assertEqual(run.call_args_list[0], run.call_args_list[1])
        self.assertIn("--locked", run.call_args.args[0])
        self.assertEqual(run.call_args.kwargs["cwd"], self.dest)
        sleep.assert_called_once()

    @patch("god_runtime.time.sleep")
    @patch("god_runtime.subprocess.run")
    def test_sync_stops_on_permanent_error_or_after_three_attempts(self, run, sleep):
        for error, count in [("lockfile needs to be updated", 1), ("fatal: early EOF", 3)]:
            with self.subTest(error=error):
                run.reset_mock()
                run.return_value = subprocess.CompletedProcess([], 1, stderr=error)
                with self.assertRaisesRegex(SystemExit, "JiuwenSwarm"):
                    runtime.sync_dependencies(self.dest)
                self.assertEqual(run.call_count, count)

    def test_untrusted_download_is_never_extracted(self):
        self.package()
        with self.assertRaises(SystemExit):
            runtime.install(self.dest, "0" * 64, self.archive.name)
        self.assertFalse(self.dest.exists())

    def test_unsafe_archive_is_not_published(self):
        for path in ("../outside", "/outside", "C:/outside", "..\\outside"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                runtime.install(self.dest, self.package(path), self.archive.name)
            self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()
