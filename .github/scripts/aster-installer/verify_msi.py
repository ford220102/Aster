"""Read-only MSI cabinet inspection: no installation sequences, no payload execution."""
from __future__ import annotations
import argparse
import ctypes
import hashlib
import importlib.util
import json
import mmap
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile

PE32, PE64 = 0x014C, 0x8664
MAX_STREAM = 1024 * 1024 * 1024
FFMPEG_NAME = 'aster-ffmpeg.exe'
FFMPEG_PIN = (110590976, 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07')
SAFE_ID = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}\Z")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def pe_layout(data, machine: int, dll: bool):
    require(data[:2] == b"MZ", "Missing DOS header")
    off, = struct.unpack_from("<I", data, 0x3C)
    require(64 <= off <= len(data) - 24 and data[off:off+4] == b"PE\0\0", "Invalid PE header")
    arch, sections, _, _, _, opt_size, flags = struct.unpack_from("<HHIIIHH", data, off+4)
    opt = off+24
    require(arch == machine and 1 <= sections <= 96 and 96 <= opt_size <= 4096,
            "Unexpected PE architecture or section count")
    require(opt+opt_size+sections*40 <= len(data), "Truncated PE section table")
    require(struct.unpack_from("<H", data, opt)[0] == (0x10B if machine == PE32 else 0x20B), "Wrong PE optional format")
    require(bool(flags & 0x2000) == dll and bool(flags & 2), "Wrong EXE/DLL characteristics")
    require(struct.unpack_from("<I", data, opt+56)[0] > 0, "Invalid PE image size")
    executable_data = False
    for i in range(sections):
        section = opt+opt_size+i*40
        raw_size, raw_at = struct.unpack_from("<II", data, section+16)
        section_flags, = struct.unpack_from("<I", data, section+36)
        require(not raw_size or (raw_at >= opt+opt_size+sections*40 and raw_at+raw_size <= len(data)), "Invalid PE raw section")
        executable_data |= raw_size > 0 and bool(section_flags & 0x20000000)
    require(executable_data, "PE lacks executable section data")


def pe_identity(path: Path, machine: int, dll: bool):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size >= 128, f"Missing/empty PE: {path.name}")
    with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        pe_layout(data, machine, dll)
    return {"name": path.name, "size": path.stat().st_size, "sha256": sha(path),
            "machine": f"0x{machine:04x}", "kind": "DLL" if dll else "EXE"}


def embedded_payloads(aster_exe: Path, library: Path, enter: Path):
    evidence = [pe_identity(library, PE32, True), pe_identity(enter, PE32, False), pe_identity(aster_exe, PE64, False)]
    with aster_exe.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        for path in (library, enter):
            require(data.find(path.read_bytes()) >= 0, f"Packaged Aster executable lacks exact embedded {path.name}")
    return evidence


def long_name(name):
    """MSI DefaultDir: target:source, optional short|long name."""
    return name.split(":", 1)[0].split("|")[-1]


def directory_path(directories, key):
    result, seen = [], set()
    while key:
        require(key in directories and key not in seen and len(seen) < 128, "Malformed MSI directory graph")
        seen.add(key)
        parent, name = directories[key]
        target = long_name(name)
        require(target and target not in ("..",) and not any(c in target for c in "/\\\0"), "Unsafe MSI directory name")
        if target != ".":
            result.append(target)
        key = parent
    return tuple(reversed(result))


def target_rows(files, components, directories, pins, ffmpeg_pin=FFMPEG_PIN):
    selected, selected_folders = {}, {}
    for ident, component, name, size, sequence in files:
        require(component in components, "Missing MSI component")
        folder = directory_path(directories, components[component])
        filename = long_name(name)
        label = None
        if folder and folder[-1].casefold() == "cemuready":
            require(filename in pins, f"Unexpected packaged Cemu file: {filename}")
            label = filename
            require(size == pins[label][0], f"Wrong Cemu File table size: {label}")
        elif ident == "Path" and filename.casefold() == "aster.exe":
            label = "Aster.exe"
        elif filename.casefold() == FFMPEG_NAME:
            label = FFMPEG_NAME
            require(size == ffmpeg_pin[0], "Wrong FFmpeg File table size (LFS pointer or missing real object)")
        if label:
            require(label not in selected and SAFE_ID.fullmatch(ident) and size > 0 and sequence > 0, "Duplicate or invalid target MSI file")
            selected[label] = (ident, size, sequence)
            selected_folders[label] = tuple(part.casefold() for part in folder)
    require(set(selected) == set(pins) | {"Aster.exe", FFMPEG_NAME}, "Incomplete MSI Cemu/aster/FFmpeg roster")
    require(len({record[0] for record in selected.values()}) == len(selected), "Duplicate MSI selected file identity")
    app = selected_folders["Aster.exe"]
    require(selected_folders[FFMPEG_NAME] == app and all(selected_folders[name] == app+("cemuready",) for name in pins), "Wrong packaged resource directory")
    return selected


def media_for(sequence, media):
    previous, selected = 0, None
    for last, cabinet in media:
        require(last > previous and cabinet.startswith("#") and SAFE_ID.fullmatch(cabinet[1:]), "Unexpected external or invalid cabinet")
        if previous < sequence <= last: selected = cabinet[1:]
        previous = last
    require(selected is not None, "Missing embedded cabinet for file sequence")
    return selected


class Database:
    """Windows Installer read-only API. No InstallProduct, DoAction, or msiexec."""
    def __init__(self, path):
        require(os.name == "nt", "Windows MSI API required")
        self.lib = ctypes.WinDLL("msi.dll")
        U, W, P = ctypes.c_uint, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint)
        self.lib.MsiOpenDatabaseW.argtypes = [W, W, P]
        self.lib.MsiDatabaseOpenViewW.argtypes = [U, W, P]
        self.lib.MsiViewExecute.argtypes = [U, U]
        self.lib.MsiViewFetch.argtypes = [U, P]
        self.lib.MsiRecordGetStringW.argtypes = [U, U, W, P]
        self.lib.MsiRecordGetInteger.argtypes = [U, U]
        self.lib.MsiRecordGetInteger.restype = ctypes.c_int
        self.lib.MsiRecordReadStream.argtypes = [U, U, ctypes.c_void_p, P]
        self.lib.MsiCloseHandle.argtypes = [U]
        self.handle = U()
        self.check(self.lib.MsiOpenDatabaseW(str(path), None, ctypes.byref(self.handle)), "OpenDatabase read-only")

    @staticmethod
    def check(code, name):
        require(code == 0, f"{name}: Windows Installer error {code}")

    def close(self):
        if self.handle.value:
            self.lib.MsiCloseHandle(self.handle)
            self.handle.value = 0

    def records(self, sql):
        view = ctypes.c_uint()
        self.check(self.lib.MsiDatabaseOpenViewW(self.handle, sql, ctypes.byref(view)), "OpenView")
        try:
            self.check(self.lib.MsiViewExecute(view, 0), "ViewExecute")
            while True:
                rec = ctypes.c_uint()
                status = self.lib.MsiViewFetch(view, ctypes.byref(rec))
                if status == 259:  # ERROR_NO_MORE_ITEMS
                    break
                self.check(status, "ViewFetch")
                try:
                    yield rec
                finally:
                    self.lib.MsiCloseHandle(rec)
        finally:
            self.lib.MsiCloseHandle(view)

    def string(self, record, field):
        size = ctypes.c_uint(0)
        code = self.lib.MsiRecordGetStringW(record, field, None, ctypes.byref(size))
        require(code in (0, 234) and size.value <= 4096, "Invalid MSI text field")
        buf = ctypes.create_unicode_buffer(size.value+1)
        size = ctypes.c_uint(len(buf))
        self.check(self.lib.MsiRecordGetStringW(record, field, buf, ctypes.byref(size)), "RecordGetString")
        return buf.value

    def rows(self, sql, types):
        return [tuple(self.string(rec, index) if kind == "s" else self.lib.MsiRecordGetInteger(rec, index)
                      for index, kind in enumerate(types, 1)) for rec in self.records(sql)]

    def stream(self, name, path):
        require(SAFE_ID.fullmatch(name) and not path.exists(), "Invalid cabinet name/output")
        with path.open("xb") as out:
            count = 0
            for rec in self.records("SELECT `Data` FROM `_Streams` WHERE `Name`='" + name + "'"):
                count += 1
                require(count == 1, "Duplicate cabinet stream")
                size = ctypes.c_uint(0)
                self.check(self.lib.MsiRecordReadStream(rec, 1, None, ctypes.byref(size)), "RecordReadStream size")
                require(4 <= size.value <= MAX_STREAM, "Invalid cabinet stream size")
                remain = size.value
                buf = ctypes.create_string_buffer(1024 * 1024)
                while remain:
                    amount = ctypes.c_uint(min(remain, len(buf)))
                    self.check(self.lib.MsiRecordReadStream(rec, 1, buf, ctypes.byref(amount)), "RecordReadStream")
                    require(0 < amount.value <= remain, "Truncated cabinet stream")
                    out.write(buf.raw[:amount.value])
                    remain -= amount.value
            require(count == 1, "Missing cabinet stream")
        with path.open("rb") as f:
            require(f.read(4) == b"MSCF", "Not a CAB stream")


def verify(msi, library, enter, source):
    spec = importlib.util.spec_from_file_location("stage_cemu", source / ".github/scripts/cemu-resource/stage_cemu.py")
    stage = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(stage)
    pins = {name: (size, digest) for name, size, digest in stage.PINS.values()}
    require(len(pins) == 5, "Unexpected exact Cemu pin roster")
    db = Database(msi)
    try:
        files = db.rows("SELECT `File`,`Component_`,`FileName`,`FileSize`,`Sequence` FROM `File`", "sssii")
        components = dict(db.rows("SELECT `Component`,`Directory_` FROM `Component`", "ss"))
        directories = {key: (parent, name) for key, parent, name in db.rows("SELECT `Directory`,`Directory_Parent`,`DefaultDir` FROM `Directory`", "sss")}
        media = [(last, cabinet) for _, last, cabinet in sorted(db.rows("SELECT `DiskId`,`LastSequence`,`Cabinet` FROM `Media`", "iis"))]
        selected = target_rows(files, components, directories, pins)
        results = []
        with tempfile.TemporaryDirectory(prefix="aster-msi-readonly-", dir=os.environ["RUNNER_TEMP"]) as folder:
            root = Path(folder)
            cabinets = {}
            payloads = {}
            for name, (ident, size, seq) in selected.items():
                cabinet = media_for(seq, media)
                if cabinet not in cabinets:
                    cab = root / ("cabinet-" + str(len(cabinets)) + ".cab")
                    db.stream(cabinet, cab)
                    cabinets[cabinet] = cab
                dest = root / ("payload-" + str(len(payloads)))
                dest.mkdir()
                subprocess.run([str(Path(os.environ["SystemRoot"]) / "System32/expand.exe"), f"-F:{ident}", str(cabinets[cabinet]), str(dest)], check=True, timeout=180)
                target = dest / ident
                require(target.is_file() and not target.is_symlink() and target.stat().st_size == size, "MSI payload size or roster mismatch")
                require(list(dest.iterdir()) == [target], "Unexpected extracted files")
                payloads[name] = target
                if name in pins:
                    digest = sha(target)
                    require(digest == pins[name][1], f"Cemu MSI payload digest mismatch: {name}")
                    results.append({"name": name, "size": size, "sha256": digest})
            ffmpeg = pe_identity(payloads[FFMPEG_NAME], PE64, False)
            require((ffmpeg["size"], ffmpeg["sha256"]) == FFMPEG_PIN, "Packaged FFmpeg exact object mismatch")
            ffmpeg["name"] = FFMPEG_NAME
            pe = embedded_payloads(payloads["Aster.exe"], library, enter)
            pe[2]["name"] = "Aster.exe"
            manifest_spec = importlib.util.spec_from_file_location("manifest_gate", source / ".github/scripts/aster-loader/manifest_gate.py")
            manifest = importlib.util.module_from_spec(manifest_spec)
            manifest_spec.loader.exec_module(manifest)
            manifest.verify_exe(payloads["Aster.exe"])
            return {"status": "PASS_MSI_CABINET_READONLY", "cemu": results, "ffmpeg": ffmpeg, "pe": pe+[ffmpeg],
                    "packaged_common_controls_manifest": True, "msi_sha256": sha(msi), "windows_install_tested": False, "runtime_tested": False}
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--msi", type=Path, required=True)
    parser.add_argument("--dll32", type=Path, required=True)
    parser.add_argument("--exe32", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_OS") == "Windows"
            and os.environ.get("GITHUB_REPOSITORY") == "ford220102/Aster"
            and os.environ.get("GITHUB_REF") == "refs/heads/qa/windows-qual-a63cbb5-20261230", "CI-only MSI inspection")
    evidence = verify(args.msi, args.dll32, args.exe32, args.source)
    require(not args.out.exists(), "Existing evidence file")
    args.out.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
