"""Recover only the five pinned Cemu files from the exact published Aster 1.3.6
installer using read-only CFB/MSZIP decoding. Do not execute the installer or Cemu.
"""
import argparse
import hashlib
import json
import mmap
import struct
import tempfile
import zlib
from pathlib import Path

INSTALLER_SIZE = 162557952
INSTALLER_SHA256 = '87aa236dd6d725a7b334a6bca6db33eee484debd07d9295969096a93651ca66a'
CAB_SIZE = 160907317
CAB_SHA256 = '578bfec2e4abb76d816fa81f9177a17290aa73fb7faec4f37044164255a971ef'
# Exact File-table identities in the verified released MSI cabinet. Never extract arbitrary names.
PINS = {
    'PathFile_I392a3100c68145939282050d712b6224': ('Cemu-Aster-FrameReady-2.6.exe', 24850432, '093fd1a9c3acf1802b7d21d3a5f27d95b9ba9bbb8c8cc202f2abd19f5937de1f'),
    'PathFile_I7c1801a535d54dfe88aa31d9a1cd35f3': ('cemu-2.6-guest-tv-frame.patch', 11275, '52accce85102e17073b6cddc592e5cae41c8a2671a4d3eb68364b12ffaaa8a96'),
    'PathFile_I89dc70ec365f463f83a1c5e385b0fa66': ('LICENSE.txt', 17098, '2684de17300e0a434686f1ec7f8af6045207a4b457a3fe04b2b9ce655e7c5d50'),
    'PathFile_I07a02e5d28d3476590d19ed4faaf2bcd': ('NOTICE.txt', 1252, '617f60be7af9ecf8b7ad105b6b05bce09ea986ea7909538f966f9b165ca3233d'),
    'PathFile_If3966e23d8974652be37475b6a574618': ('Third-Party-Notices.txt', 273183, 'abe4f37846380f48bef1dc0240c8df0eaddfd9ce0fe94ebea67a2e972a4f699a'),
}
END, FREE = 0xfffffffe, 0xffffffff


def require(ok, message):
    if not ok: raise ValueError(message)


def digest(data): return hashlib.sha256(data).hexdigest()


def verify_installer(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size == INSTALLER_SIZE, 'wrong installer size/type')
    with path.open('rb') as f: require(hashlib.file_digest(f, 'sha256').hexdigest() == INSTALLER_SHA256, 'wrong installer SHA-256')


def extract_cab(path):
    verify_installer(path)
    with path.open('rb') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
        start = m.find(bytes.fromhex('d0cf11e0a1b11ae1'))
        require(start == 225044, 'unexpected MSI CFB offset')
        h = m[start:start+512]; sec = 1 << struct.unpack_from('<H', h, 30)[0]
        nfat, directory = struct.unpack_from('<II', h, 44); cutoff = struct.unpack_from('<I', h, 56)[0]
        _, ndifat = struct.unpack_from('<II', h, 68)
        require(sec == 4096 and 0 < nfat <= 109 and ndifat == 0, 'unexpected CFB structure')
        maxsid = (len(m)-start)//sec-1
        def sector(i):
            require(0 <= i < maxsid, 'invalid CFB sector')
            pos = start+(i+1)*sec; return m[pos:pos+sec]
        ids = [i for i in struct.unpack_from('<109I', h, 76) if i != FREE]
        require(len(ids)==nfat and len(set(ids))==nfat, 'invalid CFB FAT')
        fat = [x for i in ids for x in struct.unpack(f'<{sec//4}I',sector(i))]
        def chain(i,limit):
            seen=set(); result=[]
            while i!=END:
                require(i not in seen and 0<=i<min(len(fat),maxsid) and len(result)<limit, 'invalid CFB chain')
                seen.add(i); result.append(i); i=fat[i]
            return result
        directory_bytes=b''.join(sector(i) for i in chain(directory,100))
        candidates=[]
        for pos in range(0,len(directory_bytes),128):
            e=directory_bytes[pos:pos+128]; size=struct.unpack_from('<Q',e,120)[0]
            if e[66]!=2 or size!=CAB_SIZE or size<cutoff: continue
            first=struct.unpack_from('<I',e,116)[0]; sectors=chain(first,(size+sec-1)//sec+1)
            if len(sectors)==(size+sec-1)//sec and sector(sectors[0])[:4]==b'MSCF':
                candidates.append(b''.join(sector(i) for i in sectors)[:size])
        require(len(candidates)==1 and digest(candidates[0])==CAB_SHA256,'CAB identity not verified')
        return candidates[0]


def extract_files(cab, pins=None):
    pins=PINS if pins is None else pins
    require(bool(pins), 'empty pinned roster')
    require(len(cab)==CAB_SIZE and digest(cab)==CAB_SHA256, 'wrong cabinet')
    h=struct.unpack_from('<4sIIIII BBHHHHH',cab)
    require(h[0]==b'MSCF' and h[2]==len(cab) and h[10]==0 and h[8:10]==(12,82),'invalid CAB structure')
    folders=[struct.unpack_from('<IHH',cab,36+8*i) for i in range(h[8])]; boundary=min(v[0] for v in folders)
    pos=h[4]; items={}; found=set()
    for _ in range(h[9]):
        require(pos+16<=boundary,'invalid CAB file entry')
        size,uoff,folder,*_=struct.unpack_from('<IIHHHH',cab,pos); end=cab.find(b'\0',pos+16,boundary)
        require(end>=0,'unterminated CAB name'); name=cab[pos+16:end].decode('ascii'); pos=end+1
        if name not in pins: continue
        label,expected,_=pins[name]; require(name not in found and size==expected and folder<len(folders),'wrong pinned file table entry')
        found.add(name); items.setdefault(folder,[]).append((label,size,uoff))
    require(pos==boundary and found==set(pins),'incomplete file roster')
    outputs={}
    for folder,files in items.items():
        pos,num,method=folders[folder]; require(method==1,'wrong CAB compression')
        hist=b'';offset=0;out={label:bytearray() for label,*_ in files}; maxend=max(u+s for _,s,u in files)
        for _ in range(num):
            require(pos+8<=len(cab),'truncated CAB block'); _,c,u=struct.unpack_from('<IHH',cab,pos);pos+=8
            require(c>=2 and 0<u<=32768 and pos+c<=len(cab),'invalid CAB block size'); block=cab[pos:pos+c];pos+=c
            require(block[:2]==b'CK','wrong MSZIP block'); z=zlib.decompressobj(wbits=-15,zdict=hist) if hist else zlib.decompressobj(wbits=-15)
            raw=z.decompress(block[2:],u+1); require(len(raw)==u and z.eof and not z.unconsumed_tail and not z.unused_data,'invalid MSZIP output')
            for label,size,uoff in files:
                a=max(uoff,offset); b=min(uoff+size,offset+len(raw))
                if b>a:out[label].extend(raw[a-offset:b-offset])
            hist=(hist+raw)[-32768:];offset+=len(raw)
            if offset>=maxend:break
        outputs.update({name:bytes(data) for name,data in out.items()})
    for label,size,sha in pins.values():
        require(label in outputs and len(outputs[label])==size and digest(outputs[label])==sha,f'wrong extracted file {label}')
    return outputs


def validate_manifest(manifest, files, notice):
    require(manifest.get('version')=='2.6','unexpected Cemu version')
    for key in ('candidate','license','patch'):
        item=manifest[key]; data=files[item['filename']]
        require(len(data)==item['size'] and digest(data)==item['sha256'],f'manifest mismatch {key}')
    require(files['NOTICE.txt']==notice.replace(b'\r\n',b'\n').replace(b'\n',b'\r\n'),'notice text mismatch')
    sections=[line[2:] for line in files['Third-Party-Notices.txt'].decode('utf-8-sig').splitlines() if line.startswith('# ')]
    require(len(sections)==110 and all(x['component'] in sections for x in manifest['vendored_notices']),'third-party notice mismatch')


def verify_directory(dest):
    require(dest.is_dir() and not dest.is_symlink(),'resource directory missing or symlinked')
    require(set(p.name for p in dest.iterdir())=={x[0] for x in PINS.values()},'unexpected resource roster')
    for name,size,sha in PINS.values():
        p=dest/name
        require(p.is_file() and not p.is_symlink() and p.stat().st_size==size and digest(p.read_bytes())==sha,f'wrong staged resource {name}')


def stage(installer, dest, manifest_path, notice_path):
    files=extract_files(extract_cab(installer)); validate_manifest(json.loads(manifest_path.read_text(encoding='utf-8')),files,notice_path.read_bytes())
    if dest.exists() or dest.is_symlink(): verify_directory(dest)
    else:
        dest.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='cemu-verified-',dir=dest.parent) as tmp:
            temporary=Path(tmp)/'resources';temporary.mkdir()
            for name,data in files.items(): (temporary/name).write_bytes(data)
            verify_directory(temporary); require(not dest.exists() and not dest.is_symlink(),'resource destination changed'); temporary.rename(dest)
    verify_directory(dest)
    return {'status':'PASS_EXACT_RESOURCES','files':[{'name':name,'size':size,'sha256':sha} for name,size,sha in PINS.values()],'installer_executed':False,'msi_build_tested':False}


def main():
    p=argparse.ArgumentParser();p.add_argument('--installer',type=Path,required=True);p.add_argument('--destination',type=Path,required=True);p.add_argument('--manifest',type=Path,required=True);p.add_argument('--notice',type=Path,required=True);a=p.parse_args()
    print(json.dumps(stage(a.installer,a.destination,a.manifest,a.notice),indent=2))
if __name__=='__main__':main()
