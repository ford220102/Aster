"""Read the actual EXE manifest as data (never execute the image)."""
import ctypes as C
from xml.etree import ElementTree as ET

ASM = "{urn:schemas-microsoft-com:asm.v1}"
COMPAT = "{urn:schemas-microsoft-com:compatibility.v1}"
COMMON = "Microsoft.Windows.Common-Controls"
COMMON_ATTRS = {
    "type": "win32", "name": COMMON, "version": "6.0.0.0",
    "processorArchitecture": "*", "publicKeyToken": "6595b64144ccf1df", "language": "*",
}

def verify_manifest(raw):
    if not raw or len(raw) > 65536:
        raise ValueError("Missing or oversized embedded manifest")
    root = ET.fromstring(raw.rstrip(b"\x00"))
    if root.tag != ASM + "assembly" or root.get("manifestVersion") != "1.0":
        raise ValueError("Invalid embedded assembly manifest")
    identities = [i for i in root.findall(f"{ASM}dependency/{ASM}dependentAssembly/{ASM}assemblyIdentity")
                  if i.get("name", "").casefold() == COMMON.casefold()]
    if len(identities) != 1 or identities[0].attrib != COMMON_ATTRS:
        raise ValueError("Missing or conflicting Common Controls v6 dependency")
    os_ids = {x.get("Id") for x in root.findall(f"{COMPAT}compatibility/{COMPAT}application/{COMPAT}supportedOS")}
    if "{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" not in os_ids:
        raise ValueError("Windows 10/11 compatibility manifest absent")

def read_windows_manifest(exe):
    k = C.WinDLL("kernel32.dll", winmode=0x800, use_last_error=True)
    def bind(name, args, restype):
        f = getattr(k, name)
        f.argtypes, f.restype = args, restype
        return f
    ptr, dword = C.c_void_p, C.c_uint32
    load = bind("LoadLibraryExW", [C.c_wchar_p, ptr, dword], ptr)
    free = bind("FreeLibrary", [ptr], C.c_int)
    find = bind("FindResourceW", [ptr, ptr, ptr], ptr)
    size = bind("SizeofResource", [ptr, ptr], dword)
    load_res = bind("LoadResource", [ptr, ptr], ptr)
    lock = bind("LockResource", [ptr], ptr)
    # AS_DATAFILE_EXCLUSIVE | AS_IMAGE_RESOURCE: does not run initialization.
    module = load(str(exe), None, 0x40 | 0x20)
    if not module:
        raise C.WinError(C.get_last_error())
    try:
        res = find(module, ptr(1), ptr(24))
        if not res:
            raise ValueError("EXE resource RT_MANIFEST #1 missing")
        count = size(module, res)
        if not 0 < count <= 65536:
            raise ValueError("Invalid EXE manifest resource size")
        loaded = load_res(module, res)
        memory = lock(loaded) if loaded else None
        if not memory:
            raise C.WinError(C.get_last_error())
        return C.string_at(memory, count)
    finally:
        if not free(module):
            raise C.WinError(C.get_last_error())

def verify_exe(exe):
    verify_manifest(read_windows_manifest(exe))
