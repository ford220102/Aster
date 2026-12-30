"""Both live Windows audit gates must fetch missing registry entries."""
import pathlib
import re
import unittest

WORKFLOW = pathlib.Path(__file__).resolve().parents[2] / "workflows/dot-elevated-security-qa.yml"


class OnlineAuditGateTests(unittest.TestCase):
    def setUp(self):
        self.workflow = WORKFLOW.read_text(encoding="utf-8")
        self.block = self.workflow.split("Audit locked Rust dependencies (warnings remain visible)", 1)[1].split(
            "- name: Restore and verify exact published Cemu resources", 1
        )[0]

    def test_both_audits_fetch_registry_and_deny_yanked(self):
        lines = [line.strip() for line in self.block.splitlines() if "@(cargo audit --file " in line]
        self.assertEqual(len(lines), 2)
        self.assertTrue(any("src-tauri/Cargo.lock" in line for line in lines))
        self.assertTrue(any('"$mirror"' in line for line in lines))
        for line in lines:
            self.assertIn("--deny yanked", line)
            self.assertNotRegex(line, r"--no-fetch|--no-yanked|--ignore(?:\s|=)")

    def test_both_audits_fail_closed_on_incomplete_index(self):
        self.assertEqual(len(re.findall(r"for \(\$attempt = 1; \$attempt -le 2; \$attempt\+\+\)", self.block)), 2)
        for prefix in ("audit", "mirror"):
            self.assertIn(f"if (${prefix}RC -ne 0) {{ throw", self.block)
        patterns = re.findall(r'Lines -match "([^"]+)"', self.block)
        self.assertEqual(len(patterns), 2)
        for pattern in patterns:
            for failure in (
                "error: couldn't check if the package is yanked: not found: No such crate in crates.io index: glib",
                "warning: couldn't open crates.io index: registry: No such file or directory (os error 2)",
                "warning: couldn't update crates.io index: timeout",
            ):
                self.assertRegex(failure, pattern)
            self.assertNotRegex("warning: 6 allowed warnings found", pattern)
        self.assertEqual(self.block.count("if ($attempt -eq 2) { throw"), 2)
