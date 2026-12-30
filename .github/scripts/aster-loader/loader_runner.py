"""Preserve Cargo's exact runtime environment and failure; trace only 0xc0000139.

Windows CI only. No external debugger download, no symbol server, no user-host
changes. A temporary per-image IFEO GlobalFlag enables official loader snaps;
Win32 debug events report actual recursively loaded DLL paths and loader text.
Microsoft docs: WaitForDebugEventEx, DEBUG_EVENT, Show Loader Snaps, GFlags Details.
"""
import ctypes as C
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import time

ENTRYPOINT_NOT_FOUND = 0xC0000139
DWORD = C.c_uint32
WORD = C.c_uint16
PTR = C.c_void_p
SIZE_T = C.c_size_t
STATUS_BREAKPOINT = 0x80000003
DBG_CONTINUE = 0x00010002
DBG_EXCEPTION_NOT_HANDLED = 0x80010001
DEBUG_ONLY_THIS_PROCESS = 0x00000002
EVENT_EXCEPTION, EVENT_CREATE_PROCESS, EVENT_EXIT_PROCESS = 1, 3, 5
EVENT_LOAD_DLL, EVENT_DEBUG_STRING = 6, 8
TRACE_SECONDS = 75
TRACE_BYTES = 2 * 1024 * 1024
IFEO = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options"


class ExceptionRecord(C.Structure):
    _fields_ = [("code", DWORD), ("flags", DWORD), ("record", PTR),
                ("address", PTR), ("count", DWORD), ("info", SIZE_T * 15)]


class ExceptionInfo(C.Structure):
    _fields_ = [("record", ExceptionRecord), ("first_chance", DWORD)]


class CreateProcessInfo(C.Structure):
    _fields_ = [("file", PTR), ("process", PTR), ("thread", PTR), ("base", PTR),
                ("offset", DWORD), ("size", DWORD), ("tls", PTR), ("start", PTR),
                ("name", PTR), ("unicode", WORD)]


class LoadDllInfo(C.Structure):
    _fields_ = [("file", PTR), ("base", PTR), ("offset", DWORD), ("size", DWORD),
                ("name", PTR), ("unicode", WORD)]


class OutputStringInfo(C.Structure):
    _fields_ = [("address", PTR), ("unicode", WORD), ("size", WORD)]


class EventData(C.Union):
    _fields_ = [("exception", ExceptionInfo), ("create_process", CreateProcessInfo),
                ("load_dll", LoadDllInfo), ("debug_string", OutputStringInfo),
                ("exit_code", DWORD)]


class DebugEvent(C.Structure):
    _fields_ = [("code", DWORD), ("pid", DWORD), ("tid", DWORD), ("data", EventData)]


def u32(code):
    return code & 0xFFFFFFFF


def signed_exit(code):
    return C.c_int32(u32(code)).value


def checked_target(args, environ, platform=sys.platform):
    if (platform != "win32" or environ.get("GITHUB_ACTIONS") != "true"
            or environ.get("RUNNER_OS") != "Windows"
            or environ.get("GITHUB_REPOSITORY") != "ford220102/Aster"
            or environ.get("GITHUB_REF") not in (
                "refs/heads/qa/dot-elevated-security-20261230",
                "refs/heads/qa/windows-qual-a63cbb5-20261230",
            )):
        raise RuntimeError("loader snaps are restricted to the isolated Aster CI")
    if len(args) == 0:
        raise ValueError("missing Cargo test executable")
    root = Path(environ["GITHUB_WORKSPACE"]).resolve() / "src-tauri" / "target"
    exe = Path(args[0]).resolve(strict=True)
    if not exe.is_file() or not exe.is_relative_to(root.resolve()):
        raise ValueError("test executable is outside the exact Cargo target tree")
    if not re.fullmatch(r"aster(?:_lib)?-[0-9a-f]{16,32}\.exe", exe.name, re.I):
        raise ValueError("unexpected test executable basename")
    return exe


def report_context(exe, environ):
    print("LOADER_CONTEXT " + json.dumps({
        "exe": str(exe), "cwd": str(Path.cwd()),
        "path": environ.get("PATH", "").split(os.pathsep),
        "system_root": environ.get("SystemRoot", ""),
        "vs_install": environ.get("VSINSTALLDIR", ""),
        "vc_tools": environ.get("VCToolsInstallDir", ""),
        "windows_sdk": environ.get("WindowsSdkDir", ""),
        "windows_sdk_version": environ.get("WindowsSDKVersion", ""),
        "exe_dir_dlls": sorted(p.name for p in exe.parent.glob("*.dll")),
    }), flush=True)


def event_disposition(code, exception_code=0, first_chance=0, initial_break=True):
    # Consume only the debugger's initial breakpoint; do not make real faults handled.
    if code != EVENT_EXCEPTION or (exception_code == STATUS_BREAKPOINT and first_chance and initial_break):
        return DBG_CONTINUE
    return DBG_EXCEPTION_NOT_HANDLED


def bind(k32, name, args, result):
    fn = getattr(k32, name)
    fn.argtypes = args
    fn.restype = result
    return fn


def capture_trace(exe, args):
    if C.sizeof(PTR) != 8 or C.sizeof(DebugEvent) != 176 or DebugEvent.data.offset != 16:
        raise RuntimeError("requires native x64 Python and Windows DEBUG_EVENT layout")
    k = C.WinDLL("kernel32.dll", winmode=0x800, use_last_error=True)
    wait = bind(k, "WaitForDebugEventEx", [C.POINTER(DebugEvent), DWORD], C.c_int)
    cont = bind(k, "ContinueDebugEvent", [DWORD, DWORD, DWORD], C.c_int)
    close = bind(k, "CloseHandle", [PTR], C.c_int)
    read = bind(k, "ReadProcessMemory", [PTR, PTR, PTR, SIZE_T, C.POINTER(SIZE_T)], C.c_int)
    path_for = bind(k, "GetFinalPathNameByHandleW", [PTR, C.c_wchar_p, DWORD, DWORD], DWORD)
    kill_on_exit = bind(k, "DebugSetProcessKillOnExit", [C.c_int], C.c_int)
    emitted = 0
    loader_lines = 0
    entrypoint_lines = 0
    modules = 0
    omitted = 0

    def emit(msg):
        nonlocal emitted, loader_lines, entrypoint_lines, omitted
        # JSON encoding prevents debuggee text from being interpreted as CI commands.
        line = "LOADER_EVENT " + json.dumps(msg, ensure_ascii=True)
        size = len(line.encode("ascii"))
        text = msg.get("text", "")
        if msg.get("event") == "debug_string" and ("Ldr" in text or "loader" in text.lower()):
            loader_lines += 1
        if msg.get("event") == "debug_string" and re.search(r"LdrpSnapThunk|entry.?point|procedure|c0000139", text, re.I) and re.search(r"error|fail|not found|could not|c0000139", text, re.I):
            entrypoint_lines += 1
        # Reserve 256 KiB for DLL locations, error messages and process exit.
        # Continue debug events if ordinary text hits the bound; the decisive late
        # loader error must not be discarded merely because verbose snaps came first.
        important = msg.get("event") != "debug_string" or re.search(
            r"error|fail|c0000139|entry.?point|procedure|LdrpSnapThunk|not found", text, re.I)
        limit = TRACE_BYTES if important else TRACE_BYTES - 256 * 1024
        if emitted + size > limit:
            omitted += 1
            return
        emitted += size
        print(line, flush=True)

    def file_name(handle):
        if not handle:
            return None
        try:
            buf = C.create_unicode_buffer(32768)
            n = path_for(handle, buf, len(buf), 0)
            return buf.value if 0 < n < len(buf) else None
        finally:
            close(handle)

    deadline = time.monotonic() + TRACE_SECONDS
    child = subprocess.Popen([str(exe), *args], creationflags=DEBUG_ONLY_THIS_PROCESS,
                             stdin=subprocess.DEVNULL)
    process = None
    outcome = None
    initial_break = True
    try:
        if not kill_on_exit(1):
            raise C.WinError(C.get_last_error())
        while time.monotonic() < deadline:
            event = DebugEvent()
            if not wait(C.byref(event), 250):
                err = C.get_last_error()
                if err in (121, 258):  # ERROR_SEM_TIMEOUT / WAIT_TIMEOUT
                    continue
                raise C.WinError(err)
            disposition = DBG_CONTINUE
            try:
                if event.pid != child.pid:
                    raise RuntimeError("unexpected debug child")
                if event.code == EVENT_CREATE_PROCESS:
                    process = event.data.create_process.process
                    emit({"event": "process", "path": file_name(event.data.create_process.file)})
                elif event.code == EVENT_LOAD_DLL:
                    modules += 1
                    emit({"event": "load_dll", "path": file_name(event.data.load_dll.file),
                          "base": hex(event.data.load_dll.base or 0)})
                elif event.code == EVENT_DEBUG_STRING:
                    data = event.data.debug_string
                    if process and data.address and data.size:
                        buf = C.create_string_buffer(data.size)  # nDebugStringLength is BYTES, even for Unicode
                        got = SIZE_T()
                        if read(process, data.address, buf, data.size, C.byref(got)):
                            text = buf.raw[:got.value].decode("utf-16-le" if data.unicode else "mbcs", errors="replace").rstrip("\0")
                            emit({"event": "debug_string", "text": text})
                        else:
                            emit({"event": "debug_string_read_failed", "winerror": C.get_last_error()})
                elif event.code == EVENT_EXCEPTION:
                    record = event.data.exception
                    disposition = event_disposition(event.code, record.record.code, record.first_chance, initial_break)
                    if record.record.code == STATUS_BREAKPOINT and record.first_chance:
                        initial_break = False
                    emit({"event": "exception", "code": hex(record.record.code),
                          "address": hex(record.record.address or 0),
                          "first_chance": bool(record.first_chance)})
                elif event.code == EVENT_EXIT_PROCESS:
                    outcome = event.data.exit_code
                    emit({"event": "exit_process", "code": hex(outcome)})
            finally:
                if not cont(event.pid, event.tid, disposition):
                    raise C.WinError(C.get_last_error())
            if outcome is not None:
                child.wait(timeout=5)
                break
        if outcome is None:
            raise TimeoutError("loader debugger reached 75 second limit")
        print("LOADER_TRACE_SUMMARY " + json.dumps({"exit": hex(outcome), "modules": modules,
              "loader_lines": loader_lines, "entrypoint_lines": entrypoint_lines, "trace_bytes": emitted, "omitted_events": omitted,
              "status": "DIAGNOSTIC_ONLY" if entrypoint_lines else "INCOMPLETE_NO_ENTRYPOINT_TEXT"}), flush=True)
        return bool(loader_lines and entrypoint_lines)
    finally:
        if child.poll() is None:
            child.kill()  # only this exact diagnostic child
            child.wait(timeout=5)


def find_sdk_cdb(environ=os.environ):
    """Use only the official installed Windows SDK debugger; never install/download."""
    for name in ("ProgramFiles(x86)", "ProgramFiles"):
        if not environ.get(name):
            continue
        sdk = Path(environ[name]) / "Windows Kits" / "10" / "Debuggers" / "x64"
        cdb = sdk / "cdb.exe"
        if not cdb.is_file():
            continue
        if not cdb.resolve().is_relative_to(sdk.resolve()):
            continue
        powershell = Path(environ["SystemRoot"]) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        quoted = str(cdb).replace("'", "''")
        script = ("$s = Get-AuthenticodeSignature -LiteralPath '" + quoted +
                  "'; if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match "
                  r"'(^|,\s*)O=Microsoft Corporation(,|$)') { exit 0 }; exit 1")
        verified = subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", script],
                                  capture_output=True, check=False, timeout=15)
        if verified.returncode == 0:
            return cdb
    return None


def capture_cdb(exe, args):
    cdb = find_sdk_cdb()
    if cdb is None:
        print("LOADER_CDB_UNAVAILABLE no verified installed x64 Windows SDK cdb.exe", flush=True)
        return False
    print("LOADER_CDB_FALLBACK " + json.dumps({"path": str(cdb)}), flush=True)
    # IFEO loader snaps remains active for the same hashed image. The debugger
    # runs under the same Cargo PATH/cwd, with no external symbols/network.
    with tempfile.TemporaryDirectory(prefix="aster-loader-") as directory:
        root = Path(directory)
        logfile = root / "cdb.log"
        env = os.environ.copy()
        env["_NT_SYMBOL_PATH"] = str(root)
        env["_NT_ALT_SYMBOL_PATH"] = ""
        env["_NT_EXECUTABLE_IMAGE_PATH"] = ""
        rc = None
        try:
            with logfile.open("wb") as stream:
                done = subprocess.run([str(cdb), "-g", "-G", "-y", str(root), str(exe), *args],
                    input=b"q\n", stdout=stream, stderr=subprocess.STDOUT, env=env,
                    check=False, timeout=60)
                rc = done.returncode
        except subprocess.TimeoutExpired:
            # Debuggers terminate debuggee by default on debugger exit.
            print("LOADER_CDB_TIMEOUT 60 seconds", flush=True)
        # Retain the tail, where loader errors are reported, even for verbose logs.
        with logfile.open("rb") as stream:
            size = logfile.stat().st_size
            stream.seek(max(0, size - TRACE_BYTES))
            raw = stream.read(TRACE_BYTES)
        text = raw.decode("utf-8", errors="replace")
        for line in text.splitlines():
            print("LOADER_CDB " + json.dumps(line, ensure_ascii=True), flush=True)
        found = bool(re.search(r"Ldrp|LdrLoadDll|loader snaps", text, re.I))
        print("LOADER_CDB_SUMMARY " + json.dumps({"debugger_rc": rc, "bytes": size,
              "tail_only": size > TRACE_BYTES, "loader_text": found,
              "status": "DIAGNOSTIC_ONLY" if found else "INCOMPLETE_NO_LOADER_TEXT"}), flush=True)
        return found


def with_loader_snaps(exe, args):
    import winreg
    access = winreg.KEY_READ | winreg.KEY_WRITE | winreg.KEY_WOW64_64KEY
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, IFEO, 0, access) as parent:
        try:
            with winreg.OpenKey(parent, exe.name, 0, access):
                raise RuntimeError("pre-existing per-image IFEO key; refusing modification")
        except FileNotFoundError:
            pass
        created = False
        try:
            with winreg.CreateKeyEx(parent, exe.name, 0, access) as key:
                created = True
                winreg.SetValueEx(key, "GlobalFlag", 0, winreg.REG_SZ, "0x00000002")
                if winreg.QueryValueEx(key, "GlobalFlag") != ("0x00000002", winreg.REG_SZ):
                    raise RuntimeError("loader snaps setting not verified")
            traced = False
            try:
                traced = capture_trace(exe, args)
            except Exception as exc:
                print("LOADER_WIN32_TRACE_INCOMPLETE " + json.dumps({"error": str(exc)}), flush=True)
            if not traced:
                capture_cdb(exe, args)
        finally:
            if created:
                # The key belonged only to this hashed test image; clear the flag even if
                # capture timed out or raised; refuse to delete unexpected other values.
                with winreg.OpenKey(parent, exe.name, 0, access) as key:
                    try:
                        winreg.DeleteValue(key, "GlobalFlag")
                    except FileNotFoundError:
                        pass
                    subkeys, values, _ = winreg.QueryInfoKey(key)
                if subkeys == 0 and values == 0:
                    winreg.DeleteKeyEx(parent, exe.name, winreg.KEY_WOW64_64KEY, 0)
                else:
                    print("LOADER_TRACE_CLEANUP_WARNING non-diagnostic IFEO values preserved", flush=True)


def run(args, environ=os.environ, invoke=subprocess.run, diagnose=with_loader_snaps):
    if not args:
        raise ValueError("missing Cargo test executable")
    # First invocation is the real, unmodified native test binary. Preserve Cargo's
    # actual working directory, PATH, stdout/stderr, and test harness arguments.
    rc = invoke(args, check=False).returncode
    if u32(rc) == ENTRYPOINT_NOT_FOUND:
        try:
            exe = checked_target(args, environ)
            report_context(exe, environ)
            diagnose(exe, args[1:])
        except Exception as exc:
            print("LOADER_TRACE_INCOMPLETE " + json.dumps({"error": str(exc)}), flush=True)
    return signed_exit(rc)


if __name__ == "__main__":
    # Qualify the actual linked image, not merely the checked-in XML.
    from manifest_gate import verify_exe
    exe = checked_target(sys.argv[1:], os.environ)
    verify_exe(exe)
    print("ASTER_EMBEDDED_MANIFEST_PASS " + json.dumps({"exe": str(exe), "common_controls": "6.0.0.0"}), flush=True)
    # Windows accepts a signed int as the process exit status modulo 2**32.
    raise SystemExit(run(sys.argv[1:]))
