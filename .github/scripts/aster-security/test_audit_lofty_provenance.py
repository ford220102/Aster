from pathlib import Path
import shutil
import subprocess
import sys
import stat
from types import SimpleNamespace
from unittest.mock import patch
import tempfile
import tomllib
import unittest
from audit_lofty_provenance import verify_lofty, audit_lock, VERSION, REGISTRY, CHECKSUM
from audit_glib_provenance import VERSION as GLIB, CHECKSUM as GLIB_CHECKSUM, audit_output_path, REPARSE_POINT
ROOT = Path(__file__).resolve().parents[3]
VENDOR = ROOT / 'src-tauri/vendor/lofty-0.25.5'
GLIB_VENDOR = ROOT / 'src-tauri/vendor/glib-0.18.5'
LOCK = ROOT / 'src-tauri/Cargo.lock'

class LoftyProvenanceTests(unittest.TestCase):
    def test_exact_source(self):
        verify_lofty(VENDOR)

    def test_mirror_origin_only(self):
        before=LOCK.read_text('utf-8'); mirror=audit_lock(before); data=tomllib.loads(before)
        for name,version,checksum in [('glib',GLIB,GLIB_CHECKSUM),('lofty',VERSION,CHECKSUM)]:
            packages=[p for p in data['package'] if p['name']==name]
            self.assertEqual(len(packages),1); self.assertEqual(packages[0]['version'],version)
            packages[0].update(source=REGISTRY,checksum=checksum)
        self.assertEqual(data,tomllib.loads(mirror)); self.assertEqual(LOCK.read_text('utf-8'),before)
        self.assertEqual(audit_lock(before.replace('\n','\r\n')),mirror)

    def test_paste_reintroduction_rejected(self):
        before=LOCK.read_text('utf-8')
        for bad in [before+'\n[[package]]\nname = "paste"\nversion = "1.0.15"\n',before.replace('name = "lofty"\nversion = "0.25.5"\ndependencies = [','name = "lofty"\nversion = "0.25.5"\ndependencies = [\n "paste",')]:
            with self.assertRaises(ValueError): audit_lock(bad)

    def test_wrong_version_rejected(self):
        before=LOCK.read_text('utf-8')
        with self.assertRaises(ValueError): audit_lock(before.replace('name = "lofty"\nversion = "0.25.5"','name = "lofty"\nversion = "0.25.6"'))

    def test_registry_identity_in_build_rejected(self):
        before=LOCK.read_text('utf-8'); before=before.replace('name = "lofty"\nversion = "0.25.5"\n',f'name = "lofty"\nversion = "0.25.5"\nsource = "{REGISTRY}"\nchecksum = "{CHECKSUM}"\n')
        with self.assertRaises(ValueError): audit_lock(before)

    def test_tampering_fails_closed(self):
        for name in ['Cargo.toml','Cargo.lock','src/tag/item.rs','LICENSE-MIT','ASTER-ORIGINAL-SHA256SUMS','ASTER-PATCHED-SHA256SUMS','ASTER-NATIVE-IDENTIFIERS.patch','ASTER-PROVENANCE.md']:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as td:
                copy=Path(td)/'lofty'; shutil.copytree(VENDOR,copy)
                with (copy/name).open('ab') as f: f.write(b'\nchanged\n')
                with self.assertRaises(ValueError): verify_lofty(copy)

    def test_extra_missing_paths_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            copy=Path(td)/'lofty'; shutil.copytree(VENDOR,copy)
            (copy/'extra.rs').write_text('extra','utf-8')
            with self.assertRaises(ValueError): verify_lofty(copy)
            (copy/'extra.rs').unlink(); (copy/'src/tag/item.rs').unlink()
            with self.assertRaises(ValueError): verify_lofty(copy)


    def run_mirror(self, output):
        return subprocess.run([sys.executable, '-B', str(ROOT / '.github/scripts/aster-security/audit_lofty_provenance.py'),
                               '--glib-vendor', str(GLIB_VENDOR), '--lofty-vendor', str(VENDOR),
                               '--lock', str(LOCK), '--output', str(output)], capture_output=True, text=True)

    def test_output_outside_vendor_is_exclusive_and_exact(self):
        with tempfile.TemporaryDirectory() as td:
            output = Path(td) / 'mirror.lock'
            before = LOCK.read_bytes()
            run = self.run_mirror(output)
            self.assertEqual(run.returncode, 0, run.stderr)
            written = output.read_bytes()
            self.assertEqual(written.decode('utf-8'), audit_lock(before.decode('utf-8')))
            self.assertNotEqual(self.run_mirror(output).returncode, 0)
            self.assertEqual(output.read_bytes(), written)
            self.assertEqual(LOCK.read_bytes(), before)

    def test_output_under_either_vendor_is_rejected_before_creation(self):
        for vendor in (GLIB_VENDOR, VENDOR):
            with self.subTest(vendor=vendor.name):
                output = vendor / 'qa-unexpected-mirror.lock'
                self.assertFalse(output.exists())
                run = self.run_mirror(output)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('cannot replace build lock or vendor files', run.stderr)
                self.assertFalse(output.exists())

    def test_existing_build_lock_and_vendor_inputs_are_preserved(self):
        for target in (LOCK, GLIB_VENDOR / 'ASTER-BACKPORT.patch', VENDOR / 'ASTER-PROVENANCE.md'):
            with self.subTest(target=target):
                before = target.read_bytes()
                run = self.run_mirror(target)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('cannot replace build lock or vendor files', run.stderr)
                self.assertEqual(target.read_bytes(), before)

    def test_linked_final_output_does_not_replace_target(self):
        with tempfile.TemporaryDirectory() as td:
            output = Path(td) / 'mirror.lock'
            target = Path(td) / 'preserved.lock'
            target.write_bytes(b'preserved')
            try:
                output.symlink_to(target)
            except OSError as error:
                if getattr(error, 'winerror', None) != 1314:
                    raise
                # Explicit fallback exercises the real exclusive-alias protection
                # on Windows runners lacking symlink privileges. The reparse check
                # itself is exercised below without requiring that privilege.
                import os
                os.link(target, output)
                print('WinError 1314: testing real hardlink alias instead of symlink')
            run = self.run_mirror(output)
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(target.read_bytes(), b'preserved')

    def test_linked_parent_cannot_redirect_new_output(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            redirected = root / 'linked'
            outside = root / 'outside'
            outside.mkdir()
            try:
                redirected.symlink_to(outside, target_is_directory=True)
            except OSError as error:
                if getattr(error, 'winerror', None) != 1314:
                    raise
                # Use the same deterministic reparse-attribute scenario as below;
                # no claim a real directory symlink was created on this runner.
                redirected.mkdir()
                real_lstat = Path.lstat
                def mocked_lstat(path, *args, **kwargs):
                    if path == redirected:
                        return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=REPARSE_POINT)
                    return real_lstat(path, *args, **kwargs)
                with patch.object(Path, 'lstat', mocked_lstat):
                    with self.assertRaises(ValueError):
                        audit_output_path(redirected / 'mirror.lock', LOCK, (GLIB_VENDOR, VENDOR))
                print('WinError 1314: synthetic directory reparse protection exercised')
            else:
                run = self.run_mirror(redirected / 'mirror.lock')
                self.assertNotEqual(run.returncode, 0)
                self.assertFalse((outside / 'mirror.lock').exists())

    def test_reparse_ancestor_rejected_without_symlink_privilege(self):
        with tempfile.TemporaryDirectory() as td:
            parent = (Path(td) / 'parent').absolute()
            parent.mkdir()
            real_lstat = Path.lstat
            def mocked_lstat(path, *args, **kwargs):
                if path == parent:
                    return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=REPARSE_POINT)
                return real_lstat(path, *args, **kwargs)
            with patch.object(Path, 'lstat', mocked_lstat):
                with self.assertRaisesRegex(ValueError, 'linked'):
                    audit_output_path(parent / 'mirror.lock', LOCK, (GLIB_VENDOR, VENDOR))
            self.assertFalse((parent / 'mirror.lock').exists())

if __name__ == '__main__': unittest.main()
