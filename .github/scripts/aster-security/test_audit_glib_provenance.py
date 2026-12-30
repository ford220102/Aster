from pathlib import Path
import shutil
import tempfile
import tomllib
import unittest
from audit_glib_provenance import verify_vendor, audit_lock, VERSION, REGISTRY, CHECKSUM

ROOT = Path(__file__).resolve().parents[3]
VENDOR = ROOT / "src-tauri/vendor/glib-0.18.5"
LOCK = ROOT / "src-tauri/Cargo.lock"


class ProvenanceTests(unittest.TestCase):
    def test_exact_published_files_and_backport(self):
        verify_vendor(VENDOR)

    def test_mirror_changes_only_origin_fields(self):
        before = LOCK.read_text("utf-8")
        mirror = audit_lock(before)
        original = tomllib.loads(before)
        glib = [p for p in original["package"] if p["name"] == "glib"][0]
        self.assertEqual(glib["version"], VERSION)
        glib.update(source=REGISTRY, checksum=CHECKSUM)
        self.assertEqual(original, tomllib.loads(mirror))
        self.assertEqual(LOCK.read_text("utf-8"), before)
        self.assertEqual(audit_lock(before.replace("\n", "\r\n")), mirror)

    def test_other_version_or_registry_glib_is_rejected(self):
        before = LOCK.read_text("utf-8")
        marker = f'[[package]]\nname = "glib"\nversion = "{VERSION}"\n'
        with self.assertRaises(ValueError):
            audit_lock(before.replace(marker, marker.replace(VERSION, "0.18.6")))
        with self.assertRaises(ValueError):
            audit_lock(audit_lock(before))

    def test_tampered_source_or_manifest_fails_closed(self):
        for name in ("src/variant_iter.rs", "ASTER-ORIGINAL-SHA256SUMS", "LICENSE"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as td:
                copy = Path(td) / "glib"
                shutil.copytree(VENDOR, copy)
                with (copy / name).open("ab") as stream:
                    stream.write(b"\nchanged\n")
                with self.assertRaises(ValueError):
                    verify_vendor(copy)

    def test_standalone_mirror_obeys_same_output_guard(self):
        import subprocess
        import sys
        script = ROOT / ".github/scripts/aster-security/audit_glib_provenance.py"
        base = [sys.executable, "-B", str(script), "--vendor", str(VENDOR), "--lock", str(LOCK), "--output"]
        before = LOCK.read_bytes()
        forbidden = VENDOR / "qa-unexpected-mirror.lock"
        self.assertFalse(forbidden.exists())
        run = subprocess.run(base + [str(forbidden)], capture_output=True, text=True)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("cannot replace build lock or vendor files", run.stderr)
        self.assertFalse(forbidden.exists())
        with tempfile.TemporaryDirectory() as td:
            output = Path(td) / "mirror.lock"
            run = subprocess.run(base + [str(output)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(output.read_bytes(), audit_lock(before.decode("utf-8")).encode("utf-8"))
        self.assertEqual(LOCK.read_bytes(), before)

    def test_unexpected_vendor_path_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            copy = Path(td) / "glib"
            shutil.copytree(VENDOR, copy)
            (copy / "unexpected.rs").write_text("extra", "utf-8")
            with self.assertRaises(ValueError):
                verify_vendor(copy)


    def test_audit_mirror_refuses_build_lock_and_vendor_paths(self):
        import subprocess
        import sys
        script = ROOT / ".github/scripts/aster-security/audit_glib_provenance.py"
        with tempfile.TemporaryDirectory() as td:
            for forbidden in (LOCK, VENDOR / "ASTER-BACKPORT.patch"):
                before = forbidden.read_bytes()
                run = subprocess.run(
                    [sys.executable, "-B", str(script), "--vendor", str(VENDOR),
                     "--lock", str(LOCK), "--output", str(forbidden)],
                    capture_output=True, text=True, check=False,
                )
                self.assertNotEqual(run.returncode, 0)
                self.assertIn("cannot replace build lock or vendor files", run.stderr)
                self.assertEqual(forbidden.read_bytes(), before)

    def test_audit_mirror_rejects_symlink_output(self):
        import subprocess
        import sys
        script = ROOT / ".github/scripts/aster-security/audit_glib_provenance.py"
        with tempfile.TemporaryDirectory() as td:
            redirected = Path(td) / "mirror.lock"
            try:
                redirected.symlink_to(LOCK)
            except OSError as error:
                # Windows hosted runners may prohibit unprivileged symlinks.
                if getattr(error, "winerror", None) != 1314:
                    raise
                # A Windows runner may lack symlink privileges. Exercise a
                # real existing hardlink alias as well; neither may be replaced.
                import os
                os.link(LOCK, redirected)
            before = LOCK.read_bytes()
            run = subprocess.run(
                [sys.executable, "-B", str(script), "--vendor", str(VENDOR),
                 "--lock", str(LOCK), "--output", str(redirected)],
                capture_output=True, text=True, check=False,
            )
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(LOCK.read_bytes(), before)

if __name__ == "__main__":
    unittest.main()
