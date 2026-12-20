"""Exercise the SSH boundary and local cutover without a server or deployment secrets."""

import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/relay-cd"))
import pack
import receive as cd


class RelayCD(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dir = self.root / ".spark-cd"
        self.dir.mkdir()
        self.config = {"origin": "https://relay.example.com"}
        (self.dir / "config.json").write_text(json.dumps(self.config))
        self.entry = self.dir / "receive.py"
        self.entry.write_bytes(Path(cd.__file__).read_bytes())
        paths = patch.multiple(cd, ROOT=self.root, CD=self.dir, OVERRIDE=self.root / "compose.override.yaml")
        paths.start()
        self.addCleanup(paths.stop)
        self.app = self.root / "app"
        for name in cd.REQUIRED:
            file = self.app / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(name)
        (self.app / "package.json").write_text('{"name":"spark-harness-relay","dependencies":{"zod":"4"}}')
        self.sha = "a" * 40
        self.blob = pack.pack(self.app, self.sha)
        self.digest = hashlib.sha256(self.blob).hexdigest()
        self.release = self.sha + "-" + self.digest

    def call(self, command, data=b""):
        result = subprocess.run([sys.executable, "-I", str(self.entry)], input=data, capture_output=True,
                                env={"SSH_ORIGINAL_COMMAND": command}, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(cd.OVERRIDE.exists())
        return result.stderr

    def test_command_digest_and_lock_fail_before_service_access(self):
        result = self.call("check; private-text")
        self.assertIn(b"Unsupported command", result)
        self.assertNotIn(b"private-text", result)
        command = f"deploy {self.sha} {self.digest}"
        self.assertIn(b"incorrect archive", self.call(command, self.blob[:-1]))
        fd = os.open(self.dir, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.assertIn(b"already in progress", self.call(command, self.blob))
        finally:
            os.close(fd)

    def test_archive_is_bound_to_revision_and_both_pages(self):
        self.assertEqual(self.blob, pack.pack(self.app, self.sha))
        with self.assertRaisesRegex(cd.Failure, "revision"):
            cd.decode(self.blob, "b" * 40)
        for name in ("dist/admin/index.html", "dist/admin/download.js", "src/main.ts"):
            path = self.app / name
            path.unlink()
            with self.assertRaisesRegex(cd.Failure, "Incomplete"):
                pack.pack(self.app, self.sha)
            path.write_text(name)

    def test_archive_rejects_private_files_links_and_escape_paths(self):
        for name, mode in [(".env", stat.S_IFREG), ("src/relay/leak.ts", stat.S_IFLNK),
                           ("node_modules/zod/../../file", stat.S_IFREG)]:
            buf = io.BytesIO(self.blob)
            with zipfile.ZipFile(buf, "a") as z:
                entry = zipfile.ZipInfo(name)
                entry.external_attr = mode << 16
                z.writestr(entry, "fixture", zipfile.ZIP_DEFLATED)
            with self.assertRaisesRegex(cd.Failure, "Invalid application file"):
                cd.decode(buf.getvalue(), self.sha)

    def test_unmanaged_override_is_untouched(self):
        cd.OVERRIDE.write_text('{"services":{}}')
        with self.assertRaisesRegex(cd.Failure, "unmanaged"):
            cd.deploy(self.config, None, None)
        self.assertEqual(cd.OVERRIDE.read_text(), '{"services":{}}')

    def test_first_rollback_repeat_and_later_rollback(self):
        files = cd.decode(self.blob, self.sha)
        snapshot = ({"installers": []}, {"page": "hash"})
        bad = ({"installers": ["changed"]}, {})
        with patch.object(cd, "check_host"), patch.object(cd, "check_container", return_value=("net", "id")), \
             patch.object(cd, "check_web", return_value=snapshot) as web, patch.object(cd, "docker") as docker:
            cd.deploy(self.config, None, None)
            self.assertFalse(cd.OVERRIDE.exists())
            docker.assert_not_called()
            web.side_effect = [snapshot, bad, snapshot]
            with self.assertRaisesRegex(cd.Failure, "previous relay restored"):
                cd.deploy(self.config, self.release, files)
            self.assertFalse(cd.OVERRIDE.exists())
            self.assertEqual(docker.call_count, 2)

            web.side_effect = None
            cd.deploy(self.config, self.release, files)
            saved = cd.OVERRIDE.read_bytes()
            mount, = json.loads(saved)["services"]["relay"]["volumes"]
            self.assertEqual(mount["target"], "/app")
            self.assertTrue(mount["read_only"])
            self.assertEqual((self.root / mount["source"] / "src/main.ts").read_bytes(), files["src/main.ts"])
            cd.deploy(self.config, self.release, files)
            self.assertEqual(docker.call_count, 3)

            web.side_effect = [snapshot, cd.Failure("bad response"), snapshot]
            with self.assertRaisesRegex(cd.Failure, "previous relay restored"):
                cd.deploy(self.config, "b" * 40 + "-" + self.digest, files)
            self.assertEqual(cd.OVERRIDE.read_bytes(), saved)
            self.assertEqual(docker.call_count, 5)
            for call in docker.call_args_list:
                self.assertEqual(call.args[:2], ("compose", "up"))
                self.assertEqual(call.args[-1], "relay")
                self.assertIn("--no-deps", call.args)
                self.assertIn("--no-build", call.args)
                self.assertEqual(call.args[call.args.index("--pull") + 1], "never")


if __name__ == "__main__":
    unittest.main()
