"""Real Git worktree regression tests; not a native Windows build."""
from pathlib import Path
import contextlib
import io
import os
import subprocess
import tempfile
import unittest

from verify_checkout import identity, compare_restore, safe_file, METADATA, PREFIX, COMMAND_PATHS, exact_command_template, normalized_command


class Checkout(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "source"
        self.root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.git("config", "core.safecrlf", "false")
        for rel in (*METADATA, *COMMAND_PATHS, "src/main.rs"):
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            if rel in COMMAND_PATHS:
                p.write_bytes(exact_command_template(COMMAND_PATHS[rel]).encode())
            else:
                p.write_bytes(b"original\n")
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        self.sha = self.git("rev-parse", "HEAD").strip()
        self.package = Path(self.temp.name) / "package"
        self.git("worktree", "add", "--detach", str(self.package), self.sha)

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], text=True, stderr=subprocess.STDOUT)

    def write(self, root, rel, content="generated\n"):
        (root / rel).write_text(content, encoding="utf-8")

    def test_fresh_same_commit_and_matching_generated_metadata(self):
        identity(self.package, self.sha, clean=True)
        for rel in METADATA:
            self.write(self.root, rel)
            self.write(self.package, rel)
        receipt = identity(self.root, self.sha)
        self.assertEqual(len(receipt["dirty"]), 2)
        compare_restore(self.package, self.sha, receipt)
        identity(self.package, self.sha, clean=True)
        self.assertEqual((self.root / METADATA[0]).read_text(), "generated\n")
        self.assertEqual((self.package / METADATA[0]).read_text(), "original\n")

    def test_all_six_original_committed_blobs_match_official_template(self):
        expected = {
            "init": "9cbfb9f827ed9c10da5184d9fbe1586c2e045669",
            "destroy": "79580619e50d5042c058d89ec16c6eff8d002170",
            "command": "f9b5a01d091693458f533a4fac4267bea8363966",
            "set_property": "711b0c0821935f2b46ee5719e24dc8974c670a43",
            "get_property": "335d3199838b21275c002d27f8f305f0265134c7",
            "set_video_margin_ratio": "4338922019211bc9cb4b754388fb5018a5ea281e",
        }
        for rel, command in COMMAND_PATHS.items():
            with self.subTest(command=command):
                self.assertEqual(self.git("rev-parse","HEAD:"+rel).strip(), expected[command])
                self.assertEqual(normalized_command((self.root/rel).read_bytes(),command), normalized_command((self.package/rel).read_bytes(),command))

    def test_actual_eight_changed_paths_with_crlf_and_exact_bytes(self):
        for root in (self.root,self.package):
            for rel in METADATA:
                self.write(root,rel)
            for rel, command in COMMAND_PATHS.items():
                (root/rel).write_bytes(exact_command_template(command).replace("\n","\r\n").encode())
        receipt=identity(self.root,self.sha)
        self.assertEqual(len(receipt["dirty"]),8)
        compare_restore(self.package,self.sha,receipt)
        identity(self.package,self.sha,clean=True)
        for rel,command in COMMAND_PATHS.items():
            self.assertIn(b"\r\n",(self.root/rel).read_bytes())
            self.assertEqual((self.package/rel).read_bytes(),exact_command_template(command).encode())

    def test_equal_semantics_but_raw_drift_refused(self):
        rel, command=next(iter(COMMAND_PATHS.items()))
        (self.root/rel).write_bytes(exact_command_template(command).replace("\n","\r\n").encode())
        with self.assertRaisesRegex(ValueError,"differs"):
            compare_restore(self.package,self.sha,identity(self.root,self.sha))

    def test_runtime_changes_are_refused_in_every_field(self):
        command="init"
        expected=exact_command_template(command)
        cases=[
            ('allow-init','allow-untrusted'),
            ('deny-init','allow-denied'),
            ('commands.allow = ["init"]','commands.allow = ["init", "destroy"]'),
            ('commands.deny = ["init"]','commands.deny = []'),
            ('Enables the init command','Enables privileged command'),
            ('Denies the init command','Denies unrelated command'),
            ('commands.allow = ["init"]','commands.allow = ["init"]\nscope.allow = ["*"]'),
            ('../../schemas/schema.json','../../../schemas/schema.json'),
            ('# Automatically generated - DO NOT EDIT!','# arbitrary comment'),
            ('[[permission]]','[[permission]]\ncustom = true'),
        ]
        for old,new in cases:
            with self.subTest(old=old):
                self.assertIn(old,expected)
                changed=expected.replace(old,new,1).encode()
                with self.assertRaises(ValueError):
                    normalized_command(changed,command)

    def test_drift_refused_without_restore(self):
        self.write(self.root, METADATA[0])
        self.write(self.package, METADATA[0], "different\n")
        with self.assertRaisesRegex(ValueError, "differs"):
            compare_restore(self.package, self.sha, identity(self.root, self.sha))
        self.assertEqual((self.package / METADATA[0]).read_text(), "different\n")

    def test_missing_receipt(self):
        with self.assertRaisesRegex(ValueError, "differs"):
            compare_restore(self.package, self.sha, {})

    def test_changed_runtime_acl_toml_refused(self):
        self.write(self.root, PREFIX + "autogenerated/commands/init.toml")
        with self.assertRaisesRegex(ValueError, "TOML parse mismatch"):
            identity(self.root, self.sha)

    def test_unknown_tracked_edit_refused(self):
        self.write(self.package, "src/main.rs")
        with self.assertRaisesRegex(ValueError, "runtime ACL"):
            compare_restore(self.package, self.sha, identity(self.root, self.sha))

    def test_wrong_commit_refused(self):
        with self.assertRaisesRegex(ValueError, "commit"):
            identity(self.package, "0" * 40)

    def test_clean_gate_rejects_even_metadata_dirty(self):
        self.write(self.package, METADATA[1])
        with self.assertRaisesRegex(ValueError, "completely clean"):
            identity(self.package, self.sha, clean=True)

    def test_symlink_refused(self):
        # Windows symlinks may require a privilege; do not make that a passing test.
        p = self.root / METADATA[0]
        target = self.root / "src/main.rs"
        p.unlink()
        try:
            p.symlink_to(target)
        except OSError:
            # No Windows symlink privilege: exercise actual admission on a missing
            # path, plus the same reparse-attribute predicate without privileges.
            with self.assertRaises(OSError):
                safe_file(self.root, METADATA[0])
            p.write_text("original\n", encoding="utf-8")
            from unittest.mock import patch
            from types import SimpleNamespace
            original = Path.lstat
            def mock_lstat(path):
                st = original(path)
                if path == p:
                    return SimpleNamespace(st_mode=st.st_mode, st_size=st.st_size, st_file_attributes=0x400)
                return st
            with patch.object(Path, "lstat", mock_lstat), self.assertRaisesRegex(ValueError, "Reparse"):
                safe_file(self.root, METADATA[0])
            return
        with self.assertRaisesRegex(ValueError, "Reparse"):
            safe_file(self.root, METADATA[0])
        with self.assertRaises(ValueError):
            identity(self.root, self.sha)

    def test_untracked_acl_input_refused_even_when_ignored(self):
        for rel in (PREFIX + "extra.toml", PREFIX + "ignored.log"):
            p = self.root / rel
            p.write_text("unknown\n", encoding="utf-8")
            if rel.endswith(".log"):
                self.git("config", "core.excludesFile", str(self.root / ".git/info/exclude"))
                (self.root / ".git/info/exclude").write_text("*.log\n")
            with self.assertRaisesRegex(ValueError, "untracked permission"):
                identity(self.root, self.sha)
            p.unlink()

    def test_index_edit_refused(self):
        self.write(self.root, METADATA[0])
        self.git("add", METADATA[0])
        with self.assertRaisesRegex(ValueError, "runtime ACL"):
            identity(self.root, self.sha)


if __name__ == "__main__":
    unittest.main()
