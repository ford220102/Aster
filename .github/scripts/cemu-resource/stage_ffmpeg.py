"""Recover the exact LFS object from the existing pinned upstream installer, without LFS or execution."""
import argparse, hashlib, json, os, stat, tempfile
from pathlib import Path
import stage_cemu as cemu

FILE_ID='PathFile_Ief55492076cf4e398b2abc87807362fb'
NAME='aster-ffmpeg.exe'
SIZE=110590976
SHA='ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07'
POINTER=f'version https://git-lfs.github.com/spec/v1\noid sha256:{SHA}\nsize {SIZE}\n'.encode('ascii')
PIN={FILE_ID:(NAME,SIZE,SHA)}

def require(ok,message):
    if not ok: raise ValueError(message)

def plain(path):
    path=Path(path).absolute()
    require('..' not in path.parts,'ambiguous path')
    for node in [*reversed(path.parents),path]:
        st=node.lstat(); require(not stat.S_ISLNK(st.st_mode) and not (getattr(st,'st_file_attributes',0)&0x400),'symlink/reparse refused')
    require(stat.S_ISREG(path.lstat().st_mode),'not regular file')
    return path

def verified_bytes(data):
    require(len(data)==SIZE and hashlib.sha256(data).hexdigest()==SHA,'FFmpeg exact object mismatch (pointer or tampered payload)')
    return data

def verify_payload(path):
    path=plain(path)
    require(path.stat().st_size==SIZE,'FFmpeg exact object size mismatch (LFS pointer or missing data)')
    with path.open('rb') as f: require(hashlib.file_digest(f,'sha256').hexdigest()==SHA,'FFmpeg exact object SHA mismatch')

def recover(installer):
    cab=cemu.extract_cab(plain(installer))
    files=cemu.extract_files(cab,PIN)
    require(set(files)=={NAME},'unexpected FFmpeg output roster')
    return verified_bytes(files[NAME])

def replace_exact(path,data):
    path=plain(path); tmp=None
    try:
        with tempfile.NamedTemporaryFile(prefix='.ffmpeg-verified-',dir=path.parent,delete=False) as f:
            tmp=Path(f.name);f.write(data);f.flush();os.fsync(f.fileno())
        os.replace(tmp,path);tmp=None
    finally:
        if tmp is not None:tmp.unlink(missing_ok=True)

def stage(installer,destination):
    destination=plain(destination);require(destination.name==NAME,'unexpected FFmpeg destination')
    require(destination.stat().st_size==len(POINTER) and destination.read_bytes()==POINTER,'expected exact committed LFS pointer before staging')
    data=recover(installer);replace_exact(destination,data);verify_payload(destination)

def restore(destination):
    destination=plain(destination);require(destination.name==NAME,'unexpected FFmpeg destination')
    if destination.stat().st_size==len(POINTER) and destination.read_bytes()==POINTER:return
    verify_payload(destination);replace_exact(destination,POINTER);require(destination.read_bytes()==POINTER,'pointer restoration failed')

def runner_gate():
    require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_OS')=='Windows' and os.environ.get('GITHUB_REPOSITORY')=='ford220102/Aster' and os.environ.get('GITHUB_REF')=='refs/heads/qa/windows-qual-a63cbb5-20261230','FFmpeg staging only in isolated hosted QA branch')

def main():
    p=argparse.ArgumentParser();p.add_argument('--installer',type=Path);p.add_argument('--destination',type=Path);p.add_argument('--restore',action='store_true');p.add_argument('--verify-only',action='store_true');a=p.parse_args()
    if a.verify_only:
        require(a.installer and not a.destination and not a.restore,'verify-only input only');recover(a.installer)
    else:
        runner_gate();require(a.destination is not None,'known destination required')
        if a.restore:
            require(a.installer is None,'restore needs no installer');restore(a.destination);print('Exact pointer restored');return
        require(a.installer is not None,'pinned installer required');stage(a.installer,a.destination)
    print(json.dumps({'status':'PASS_EXACT_FFMPEG_OBJECT','file_id':FILE_ID,'size':SIZE,'sha256':SHA,'source_installer_sha256':cemu.INSTALLER_SHA256,'source_cab_sha256':cemu.CAB_SHA256,'installer_executed':False,'ffmpeg_executed':False,'lfs_fetched':False}))
if __name__=='__main__':main()
