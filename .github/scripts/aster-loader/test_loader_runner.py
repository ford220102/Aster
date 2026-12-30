import contextlib
import ctypes
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import loader_runner as lr


class LoaderRunnerTests(unittest.TestCase):
    def test_windows_abi_layout(self):
        if ctypes.sizeof(ctypes.c_void_p) != 8:
            self.skipTest("x64 layout test")
        self.assertEqual(ctypes.sizeof(lr.ExceptionRecord), 152)
        self.assertEqual(ctypes.sizeof(lr.ExceptionInfo), 160)
        self.assertEqual(ctypes.sizeof(lr.CreateProcessInfo), 72)
        self.assertEqual(ctypes.sizeof(lr.LoadDllInfo), 40)
        self.assertEqual(ctypes.sizeof(lr.OutputStringInfo), 16)
        self.assertEqual(lr.DebugEvent.data.offset, 16)
        self.assertEqual(ctypes.sizeof(lr.DebugEvent), 176)

    def test_status_signed_unsigned(self):
        self.assertEqual(lr.u32(-1073741511), lr.ENTRYPOINT_NOT_FOUND)
        self.assertEqual(lr.signed_exit(0xC0000139), -1073741511)
        self.assertEqual(lr.signed_exit(1), 1)
        self.assertEqual(lr.signed_exit(0), 0)

    def test_success_and_other_failure_not_retried(self):
        for rc in [0, 1, 101, 0xC0000005]:
            invoke = Mock(return_value=Mock(returncode=rc))
            diagnose = Mock()
            args = ["a.exe", "--test-threads", "1"]
            self.assertEqual(lr.run(args, {}, invoke, diagnose), lr.signed_exit(rc))
            invoke.assert_called_once_with(args, check=False)
            diagnose.assert_not_called()

    def test_matching_failure_preserved_even_if_diagnostics_fail(self):
        for rc in [0xC0000139, -1073741511]:
            for failure in [None, RuntimeError("trace blocked")]:
                invoke = Mock(return_value=Mock(returncode=rc))
                diagnose = Mock(side_effect=failure)
                with patch.object(lr, "checked_target", return_value=Path("a.exe")), \
                     patch.object(lr, "report_context"), contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(lr.run(["a.exe", "--nocapture"], {}, invoke, diagnose), -1073741511)
                invoke.assert_called_once()
                diagnose.assert_called_once_with(Path("a.exe"), ["--nocapture"])

    def test_actual_fault_not_swallowed(self):
        self.assertEqual(lr.event_disposition(lr.EVENT_EXCEPTION, lr.ENTRYPOINT_NOT_FOUND, 1),
                         lr.DBG_EXCEPTION_NOT_HANDLED)
        self.assertEqual(lr.event_disposition(lr.EVENT_EXCEPTION, lr.ENTRYPOINT_NOT_FOUND, 0),
                         lr.DBG_EXCEPTION_NOT_HANDLED)
        self.assertEqual(lr.event_disposition(lr.EVENT_EXCEPTION, lr.STATUS_BREAKPOINT, 1),
                         lr.DBG_CONTINUE)
        self.assertEqual(lr.event_disposition(lr.EVENT_EXCEPTION, lr.STATUS_BREAKPOINT, 1, False),
                         lr.DBG_EXCEPTION_NOT_HANDLED)

    def test_guard_rejects_non_ci_and_wrong_exe(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            output = root / "src-tauri" / "target" / "debug"
            output.mkdir(parents=True)
            valid = output / "aster_lib-3f3517b36d75d18d.exe"
            valid.touch()
            env = dict(GITHUB_ACTIONS="true", RUNNER_OS="Windows", GITHUB_REPOSITORY="ford220102/Aster",
                       GITHUB_REF="refs/heads/qa/dot-elevated-security-20261230", GITHUB_WORKSPACE=td)
            # Windows TEMP may contain an 8.3 alias (RUNNER~1). The guard
            # deliberately returns the canonical full path, not the input spelling.
            checked = lr.checked_target([str(valid)], env, "win32")
            self.assertEqual(checked, valid.resolve(strict=True))
            self.assertTrue(checked.samefile(valid))
            for k in ["GITHUB_ACTIONS", "RUNNER_OS", "GITHUB_REPOSITORY", "GITHUB_REF"]:
                with self.assertRaises(RuntimeError):
                    lr.checked_target([str(valid)], {**env, k: "wrong"}, "win32")
            with self.assertRaises(RuntimeError):
                lr.checked_target([str(valid)], env, "linux")
            for bad in [output / "not-aster.exe", root / valid.name]:
                bad.touch()
                with self.assertRaises(ValueError):
                    lr.checked_target([str(bad)], env, "win32")

    def test_exact_qualification_branch_only(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            output = root / "src-tauri" / "target" / "debug"
            output.mkdir(parents=True)
            valid = output / "aster_lib-3f3517b36d75d18d.exe"
            valid.touch()
            env = dict(GITHUB_ACTIONS="true", RUNNER_OS="Windows",
                       GITHUB_REPOSITORY="ford220102/Aster", GITHUB_WORKSPACE=td)
            allowed = ("refs/heads/qa/dot-elevated-security-20261230",
                       "refs/heads/qa/windows-qual-a63cbb5-20261230")
            for ref in allowed:
                with self.subTest(ref=ref):
                    actual = lr.checked_target([str(valid)], {**env, "GITHUB_REF": ref}, "win32")
                    self.assertTrue(actual.samefile(valid))
            for ref in (None, "refs/heads/main", "refs/heads/qa/windows-qual",
                        allowed[1] + "-extra", allowed[0] + "/extra",
                        "refs/heads/qa/windows-qual-other-20261230",
                        "refs/tags/qa/windows-qual-a63cbb5-20261230",
                        "refs/pull/1/merge"):
                with self.subTest(ref=ref), self.assertRaises(RuntimeError):
                    lr.checked_target([str(valid)], {**env, "GITHUB_REF": ref}, "win32")
            for ref in allowed:
                selected = {**env, "GITHUB_REF": ref}
                for name in ("GITHUB_ACTIONS", "RUNNER_OS", "GITHUB_REPOSITORY"):
                    with self.subTest(ref=ref, name=name), self.assertRaises(RuntimeError):
                        lr.checked_target([str(valid)], {**selected, name: "wrong"}, "win32")
                with self.assertRaises(RuntimeError):
                    lr.checked_target([str(valid)], selected, "linux")
                outside = root / valid.name
                outside.touch()
                wrong_name = output / "untrusted.exe"
                wrong_name.touch()
                for path in (outside, wrong_name):
                    with self.subTest(ref=ref, path=path), self.assertRaises(ValueError):
                        lr.checked_target([str(path)], selected, "win32")

    def test_failed_guard_does_not_replace_original_failure(self):
        invoke = Mock(return_value=Mock(returncode=lr.ENTRYPOINT_NOT_FOUND))
        diagnose = Mock()
        with contextlib.redirect_stdout(io.StringIO()) as captured:
            self.assertEqual(lr.run(["bad.exe"], {}, invoke, diagnose), -1073741511)
        self.assertIn("LOADER_TRACE_INCOMPLETE", captured.getvalue())
        diagnose.assert_not_called()

    def test_per_image_registry_cleanup_even_after_failure(self):
        import sys
        from types import SimpleNamespace
        parent = Mock()
        parent.__enter__ = Mock(return_value=parent)
        parent.__exit__ = Mock(return_value=False)
        key = Mock()
        key.__enter__ = Mock(return_value=key)
        key.__exit__ = Mock(return_value=False)
        reg = SimpleNamespace(KEY_READ=1, KEY_WRITE=2, KEY_WOW64_64KEY=256,
            HKEY_LOCAL_MACHINE=object(), REG_SZ=1,
            OpenKey=Mock(side_effect=[parent, FileNotFoundError(), key]),
            CreateKeyEx=Mock(return_value=key), SetValueEx=Mock(),
            QueryValueEx=Mock(return_value=("0x00000002", 1)),
            DeleteValue=Mock(), QueryInfoKey=Mock(return_value=(0, 0, 0)),
            DeleteKeyEx=Mock())
        with patch.dict(sys.modules, {"winreg": reg}), \
             patch.object(lr, "capture_trace", side_effect=RuntimeError("trace")), \
             patch.object(lr, "capture_cdb", side_effect=RuntimeError("test")), \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "test"):
                lr.with_loader_snaps(Path("aster-0123456789abcdef.exe"), [])
        reg.SetValueEx.assert_called_once_with(key, "GlobalFlag", 0, 1, "0x00000002")
        reg.DeleteValue.assert_called_once_with(key, "GlobalFlag")
        reg.DeleteKeyEx.assert_called_once_with(parent, "aster-0123456789abcdef.exe", 256, 0)

    def test_preexisting_registry_key_untouched(self):
        import sys
        from types import SimpleNamespace
        parent = Mock()
        parent.__enter__ = Mock(return_value=parent)
        parent.__exit__ = Mock(return_value=False)
        reg = SimpleNamespace(KEY_READ=1, KEY_WRITE=2, KEY_WOW64_64KEY=256,
            HKEY_LOCAL_MACHINE=object(),
            OpenKey=Mock(side_effect=[parent, parent]),
            CreateKeyEx=Mock(), SetValueEx=Mock(), DeleteValue=Mock(), DeleteKeyEx=Mock())
        with patch.dict(sys.modules, {"winreg": reg}):
            with self.assertRaisesRegex(RuntimeError, "pre-existing"):
                lr.with_loader_snaps(Path("aster-0123456789abcdef.exe"), [])
        reg.CreateKeyEx.assert_not_called()
        reg.SetValueEx.assert_not_called()
        reg.DeleteValue.assert_not_called()
        reg.DeleteKeyEx.assert_not_called()


if __name__ == "__main__":
    unittest.main()
