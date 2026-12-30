from pathlib import Path
import unittest
from xml.etree import ElementTree as ET
import manifest_gate as m

ROOT = Path(__file__).resolve().parents[3]
RAW = (ROOT / 'src-tauri/aster.exe.manifest').read_bytes()

class ManifestGateTests(unittest.TestCase):
    def test_exact_application_manifest(self):
        m.verify_manifest(RAW)
    def test_missing_manifest(self):
        with self.assertRaises(ValueError):
            m.verify_manifest(b'')
    def test_version_5_refused(self):
        with self.assertRaises(ValueError):
            m.verify_manifest(RAW.replace(b'6.0.0.0', b'5.82.0.0'))
    def test_missing_compatibility_refused(self):
        with self.assertRaises(ValueError):
            m.verify_manifest(RAW.replace(b'8e0f7a12', b'00000000'))
    def test_conflicting_controls_refused(self):
        root = ET.fromstring(RAW)
        dep = root.find(m.ASM + 'dependency')
        root.append(ET.fromstring(ET.tostring(dep)))
        with self.assertRaises(ValueError):
            m.verify_manifest(ET.tostring(root))
    def test_build_config_single_manifest_all_link_targets(self):
        build = (ROOT / 'src-tauri/build.rs').read_text()
        rc = (ROOT / 'src-tauri/aster-manifest.rc').read_text()
        self.assertIn('embed_resource::compile_for_everything("aster-manifest.rc", embed_resource::NONE)', build)
        self.assertIn('.manifest_required()', build)
        self.assertIn('WindowsAttributes::new_without_app_manifest()', build)
        self.assertNotIn('.app_manifest(', build)
        self.assertEqual(rc.splitlines()[-1], '1 24 "aster.exe.manifest"')
