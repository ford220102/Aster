"""Probe named/ordinal PE imports in the actual Windows runner's System32 loader.
No imported function is called; loading is restricted to system DLLs. A successful
probe is not a successful application startup (transitive/activation issues remain).
"""
import argparse
import ctypes
import json
import re
import struct
import subprocess
import sys

DLL = re.compile(r'^\s{4}([A-Za-z0-9_.-]+\.dll)\s*$', re.I)
NAME = re.compile(r'^\s+[0-9A-Fa-f]+\s+([A-Za-z_?@$][A-Za-z0-9_?@$.-]*)\s*$')
ORDINAL = re.compile(r'^\s+Ordinal\s+(\d+)\s*$', re.I)
META = ('Import Address Table','Import Name Table','time date stamp','Index of first forwarder reference')

def parse_imports(output):
    found = False
    current = None
    result = {}
    for line in output.splitlines():
        if 'Section contains the following imports:' in line:
            if found: raise ValueError('multiple import sections')
            found = True
            continue
        if not found: continue
        if line.strip() == 'Summary': break
        if not line.strip(): continue
        dll = DLL.fullmatch(line)
        if dll:
            current = dll.group(1).lower()
            if current.startswith('.') or '..' in current: raise ValueError('invalid DLL name')
            result.setdefault(current, [])
            continue
        if any(line.endswith(x) for x in META): continue
        name = NAME.fullmatch(line)
        ordinal = ORDINAL.fullmatch(line)
        if current is None or not (name or ordinal):
            raise ValueError('unrecognized import row: '+line[:180])
        symbol = name.group(1) if name else int(ordinal.group(1))
        if isinstance(symbol,int) and not 1 <= symbol <= 65535: raise ValueError('invalid ordinal')
        if symbol not in result[current]: result[current].append(symbol)
    if not found or not result or any(not v for v in result.values()):
        raise ValueError('missing or empty import data')
    return result

def probe(imports, loader, lookup):
    errors=[]; total=0
    for dll, symbols in imports.items():
        try: module=loader(dll)
        except OSError as exc:
            errors.append({'dll':dll,'symbol':None,'error':str(exc)}); continue
        for symbol in symbols:
            total+=1
            if not lookup(module,symbol): errors.append({'dll':dll,'symbol':symbol,'error':'GetProcAddress returned NULL'})
    return {'libraries':len(imports),'symbols_checked':total,'errors':errors,'status':'FAIL' if errors else 'PASS_DIRECT_IMPORTS_ONLY'}

def windows_probe(imports):
    if sys.platform!='win32' or struct.calcsize('P')!=8: raise RuntimeError('requires native 64-bit Windows')
    k32=ctypes.WinDLL('kernel32.dll',winmode=0x800,use_last_error=True)
    get=k32.GetProcAddress
    get.argtypes=[ctypes.c_void_p,ctypes.c_void_p]; get.restype=ctypes.c_void_p
    def load(dll): return ctypes.WinDLL(dll,winmode=0x800,use_last_error=True)
    def lookup(module,symbol):
        if isinstance(symbol,int): return get(module._handle,ctypes.c_void_p(symbol))
        buf=ctypes.create_string_buffer(symbol.encode('ascii'))
        return get(module._handle,ctypes.cast(buf,ctypes.c_void_p))
    return probe(imports,load,lookup)

def main():
    p=argparse.ArgumentParser(); p.add_argument('--dumpbin',required=True); p.add_argument('--exe',required=True); a=p.parse_args()
    r=subprocess.run([a.dumpbin,'/IMPORTS',a.exe],capture_output=True,encoding='utf-8',errors='replace',timeout=90,check=True)
    result=windows_probe(parse_imports(r.stdout)); print(json.dumps(result,indent=2)); return 1 if result['errors'] else 0
if __name__=='__main__': raise SystemExit(main())
