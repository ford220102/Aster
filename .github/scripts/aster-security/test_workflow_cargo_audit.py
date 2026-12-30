"""Guard the Windows Cargo audit policy against missing-index and false-PASS regressions.

Static policy tests are complementary to the real cargo audit and must never
be counted as evidence that the remote registry was checked successfully.
"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[3]
WORKFLOW = ROOT / ".github/workflows/dot-elevated-security-qa.yml"


class CargoAuditPolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = WORKFLOW.read_text(encoding="utf-8")

    def test_build_lock_audit_keeps_yanked_denial(self):
        self.assertIn("cargo audit --file src-tauri/Cargo.lock --deny yanked", self.workflow)
        self.assertIn("if ($auditRC -ne 0) { throw", self.workflow)
        self.assertIn("yanked package check incomplete after bounded retry", self.workflow)

    def test_glib_mirror_fetches_missing_sparse_index_record(self):
        self.assertIn('cargo audit --file "$mirror" --deny yanked', self.workflow)
        self.assertNotIn('cargo audit --file "$mirror" --no-fetch', self.workflow)

    def test_glib_mirror_keeps_failure_and_timeout_guards(self):
        self.assertIn('if ($mirrorRC -ne 0) { throw', self.workflow)
        self.assertIn('GLib/Lofty upstream provenance yanked check incomplete after bounded retry', self.workflow)
        self.assertIn('Remove-Item -LiteralPath "$mirror" -ErrorAction SilentlyContinue', self.workflow)

    def test_provenance_and_tests_are_not_skipped(self):
        self.assertIn('audit_lofty_provenance.py --glib-vendor', self.workflow)
        self.assertIn("-p test_audit_glib_provenance.py -v", self.workflow)
        self.assertIn("-p test_audit_lofty_provenance.py -v", self.workflow)
        self.assertIn('if ($LASTEXITCODE -ne 0) { throw \'GLib provenance self-tests failed\' }', self.workflow)

    def test_security_and_installer_gate_cannot_claim_release(self):
        self.assertIn('deployment_ready=false', self.workflow)
        self.assertIn('MSI build remains NOT TESTED.', self.workflow)
        self.assertNotIn('--ignore RUSTSEC-2024-0429', self.workflow)
        self.assertNotIn('--deny none', self.workflow)


if __name__ == "__main__":
    unittest.main()
