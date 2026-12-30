//! Explicit manual SharpEmu profile. No download, installation, firmware, or guest execution here.
//! Header checks reject unrelated files; they do not prove package authenticity or game compatibility.
use std::{fs, io::Read, path::Path};
use super::rom_discovery;

pub(super) fn plain_local(path: &Path) -> bool {
    path.is_absolute() && !rom_discovery::network_rom_path(path) &&
        path.ancestors().filter(|part| !part.as_os_str().is_empty()).all(rom_discovery::plain_path)
}

pub(super) fn profile_contract(kind: &str, extensions: &[String], arguments: &[String], managed: bool) -> bool {
    kind == "files" && !managed && extensions == ["bin"] && arguments == ["{rom}", "--log-file"]
}

pub(super) fn executable(path: &Path) -> bool {
    if !plain_local(path) || !path.is_file() || !path.file_name().is_some_and(|name| name.eq_ignore_ascii_case("SharpEmu.exe")) { return false; }
    let Ok(mut file) = fs::File::open(path) else { return false; };
    let mut dos = [0u8; 64];
    if file.read_exact(&mut dos).is_err() || &dos[..2] != b"MZ" { return false; }
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    if !(64..=1024*1024).contains(&offset) { return false; }
    use std::io::{Seek, SeekFrom};
    let mut pe = [0u8; 26];
    if file.seek(SeekFrom::Start(offset)).is_err() || file.read_exact(&mut pe).is_err() { return false; }
    let sections = u16::from_le_bytes([pe[6],pe[7]]) as usize;
    let optional = u16::from_le_bytes([pe[20],pe[21]]) as u64;
    if &pe[..4] != b"PE\0\0" || u16::from_le_bytes([pe[4],pe[5]]) != 0x8664 ||
        !(1..=96).contains(&sections) || !(112..=4096).contains(&optional) ||
        u16::from_le_bytes([pe[22],pe[23]]) & 0x2002 != 2 || u16::from_le_bytes([pe[24],pe[25]]) != 0x020b { return false; }
    let table = offset + 24 + optional;
    let mut headers = vec![0u8; sections * 40];
    if file.seek(SeekFrom::Start(table)).is_err() || file.read_exact(&mut headers).is_err() { return false; }
    let Ok(meta) = file.metadata() else { return false; };
    let mut code = false;
    for section in headers.chunks_exact(40) {
        let size = u32::from_le_bytes(section[16..20].try_into().unwrap()) as u64;
        let start = u32::from_le_bytes(section[20..24].try_into().unwrap()) as u64;
        let flags = u32::from_le_bytes(section[36..40].try_into().unwrap());
        if size > 0 {
            if start < table + headers.len() as u64 || start + size > meta.len() { return false; }
            code |= flags & 0x2000_0000 != 0;
        }
    }
    code
}

/// Restrict this first adapter to extracted local PS5-layout folders with a plain
/// x86-64 ELF boot image. It deliberately does not unpack/decrypt packages or
/// recognize PS4, PS3, loose .bin files, system firmware, or unknown metadata.
pub(super) fn title(path: &Path) -> Option<String> {
    if !plain_local(path) || !path.is_file() || !path.file_name()?.eq_ignore_ascii_case("eboot.bin") { return None; }
    let mut boot = [0u8;64];
    fs::File::open(path).ok()?.read_exact(&mut boot).ok()?;
    if boot[..7] != [0x7f,b'E',b'L',b'F',2,1,1] || u16::from_le_bytes([boot[18],boot[19]]) != 62 { return None; }
    let metadata = path.parent()?.join("sce_sys").join("param.json");
    if !plain_local(&metadata) || !metadata.is_file() { return None; }
    let mut bytes = Vec::new();
    fs::File::open(&metadata).ok()?.take(128*1024+1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 128*1024 { return None; }
    let param: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let id = param.get("titleId")?.as_str()?;
    if id.len() != 9 || !id.starts_with("PPSA") || !id.as_bytes()[4..].iter().all(u8::is_ascii_digit) { return None; }
    let title = param.get("localizedParameters").and_then(|v| v.get("en-US")).and_then(|v|v.get("titleName")).and_then(|v|v.as_str());
    let title = title.map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= 180 && !s.chars().any(char::is_control)).unwrap_or(id);
    Some(title.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, sync::atomic::{AtomicUsize, Ordering}};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("sharpemu-qa-{}-{nonce}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&path).unwrap(); Self(path.canonicalize().unwrap())
        }
        fn boot(&self) -> PathBuf {
            let dir = self.0.join("Game Name"); fs::create_dir_all(dir.join("sce_sys")).unwrap();
            let mut elf = [0u8;64]; elf[..7].copy_from_slice(&[0x7f,b'E',b'L',b'F',2,1,1]); elf[18]=62;
            let path = dir.join("eboot.bin"); fs::write(&path,elf).unwrap();
            fs::write(dir.join("sce_sys/param.json"), br#"{"titleId":"PPSA99999","localizedParameters":{"en-US":{"titleName":"Synthetic Test"}}}"#).unwrap(); path
        }
        fn exe(&self) -> PathBuf {
            let mut b=vec![0u8;1024]; let pe=128; let opt=pe+24; let section=opt+240;
            b[..2].copy_from_slice(b"MZ"); b[60..64].copy_from_slice(&(pe as u32).to_le_bytes());
            b[pe..pe+4].copy_from_slice(b"PE\0\0"); b[pe+4..pe+6].copy_from_slice(&0x8664u16.to_le_bytes());
            b[pe+6..pe+8].copy_from_slice(&1u16.to_le_bytes()); b[pe+20..pe+22].copy_from_slice(&240u16.to_le_bytes());
            b[pe+22..pe+24].copy_from_slice(&2u16.to_le_bytes()); b[opt..opt+2].copy_from_slice(&0x20bu16.to_le_bytes());
            b[section+16..section+20].copy_from_slice(&512u32.to_le_bytes()); b[section+20..section+24].copy_from_slice(&512u32.to_le_bytes());
            b[section+36..section+40].copy_from_slice(&0x6000_0020u32.to_le_bytes());
            let path=self.0.join("SharpEmu.exe"); fs::write(&path,b).unwrap(); path
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); } }
    #[test] fn exact_profile_contract() {
        let ext=["bin".to_owned()];let args=["{rom}".to_owned(),"--log-file".to_owned()];
        assert!(profile_contract("files",&ext,&args,false)); assert!(!profile_contract("files",&ext,&args,true));
        assert!(!profile_contract("rpcs3",&ext,&args,false)); assert!(!profile_contract("files",&["pkg".into()],&args,false));
        assert!(!profile_contract("files",&ext,&["{rom}".into(),"--no-sandbox".into()],false));
    }
    #[test] fn exact_local_boot_title() { let f=Fixture::new(); assert_eq!(title(&f.boot()).as_deref(),Some("Synthetic Test")); }
    #[test] fn generic_bin_and_ps4_metadata_refused() {
        let f=Fixture::new(); let p=f.boot(); let other=p.with_file_name("other.bin"); fs::copy(&p,&other).unwrap(); assert!(title(&other).is_none());
        fs::write(p.parent().unwrap().join("sce_sys/param.json"),br#"{"titleId":"CUSA99999"}"#).unwrap(); assert!(title(&p).is_none());
    }
    #[test] fn missing_oversized_and_invalid_metadata_refused() {
        let f=Fixture::new(); let p=f.boot(); let meta=p.parent().unwrap().join("sce_sys/param.json");
        fs::remove_file(&meta).unwrap(); assert!(title(&p).is_none()); fs::write(&meta,b"{}").unwrap(); assert!(title(&p).is_none());
        fs::write(&meta,vec![b' ';128*1024+1]).unwrap(); assert!(title(&p).is_none());
    }
    #[test] fn invalid_guest_header_refused() {
        let f=Fixture::new(); let p=f.boot(); let mut b=fs::read(&p).unwrap(); b[18]=3;fs::write(&p,&b).unwrap(); assert!(title(&p).is_none());
        fs::write(&p,b"not an ELF").unwrap(); assert!(title(&p).is_none());
    }
    #[test] fn executable_name_architecture_and_section_checked() {
        let f=Fixture::new(); let p=f.exe(); assert!(executable(&p)); let other=p.with_file_name("shadPS4.exe");fs::copy(&p,&other).unwrap();assert!(!executable(&other));
        let mut b=fs::read(&p).unwrap();b[132..134].copy_from_slice(&0x14cu16.to_le_bytes());fs::write(&p,&b).unwrap();assert!(!executable(&p));
        fs::write(&p,b"MZ").unwrap();assert!(!executable(&p));
    }
    #[test] fn relative_paths_refused() { assert!(!executable(Path::new("SharpEmu.exe"))); assert!(title(Path::new("eboot.bin")).is_none()); }
    #[cfg(unix)]
    #[test] fn explicit_links_refused() {
        use std::os::unix::fs::symlink;
        let f=Fixture::new(); let p=f.boot(); let linked=f.0.join("linked");symlink(p.parent().unwrap(),&linked).unwrap(); assert!(title(&linked.join("eboot.bin")).is_none());
        let e=f.exe();let dir=f.0.join("external");fs::create_dir(&dir).unwrap();symlink(&e,dir.join("SharpEmu.exe")).unwrap();assert!(!executable(&dir.join("SharpEmu.exe")));
        let meta=p.parent().unwrap().join("sce_sys/param.json"); let replacement=f.0.join("param.json");fs::rename(&meta,&replacement).unwrap();symlink(replacement,&meta).unwrap();assert!(title(&p).is_none());
    }
}
