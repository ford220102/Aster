//! Verify both x86 game helpers before Cargo can embed them. MSI inspection,
//! Authenticode and native execution remain separate qualification gates.
use std::{fs, io, path::Path, process::Command};

pub fn required(target_os: &str, profile: &str, explicit: &str) -> bool {
    (target_os == "windows" && profile == "release") || explicit == "1"
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(offset..offset.checked_add(2)?)?.try_into().ok()?))
}
fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(offset..offset.checked_add(4)?)?.try_into().ok()?))
}

pub fn verify_x86_pe32(path: &Path, is_dll: bool) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let verify = || -> Option<()> {
        if bytes.get(..2)? != b"MZ" { return None; }
        let pe = u32_at(&bytes, 0x3c)? as usize;
        let coff = pe.checked_add(4)?;
        let opt = pe.checked_add(24)?;
        if pe < 64 || bytes.get(pe..coff)? != b"PE\0\0" || u16_at(&bytes, coff)? != 0x014c { return None; }
        let sections = u16_at(&bytes, coff + 2)? as usize;
        let opt_size = u16_at(&bytes, coff + 16)? as usize;
        let flags = u16_at(&bytes, coff + 18)?;
        if !(1..=96).contains(&sections) || !(96..=4096).contains(&opt_size)
            || (flags & 0x2000 != 0) != is_dll || flags & 2 == 0 { return None; }
        let table = opt.checked_add(opt_size)?;
        let table_end = table.checked_add(sections.checked_mul(40)?)?;
        if table_end > bytes.len() || u16_at(&bytes, opt)? != 0x010b
            || u32_at(&bytes, opt + 56)? == 0 { return None; }
        let mut executable_data = false;
        for i in 0..sections {
            let section = table + i * 40;
            let size = u32_at(&bytes, section + 16)? as usize;
            let start = u32_at(&bytes, section + 20)? as usize;
            let flags = u32_at(&bytes, section + 36)?;
            if size > 0 {
                if start < table_end || start.checked_add(size)? > bytes.len() { return None; }
                executable_data |= flags & 0x2000_0000 != 0;
            }
        }
        executable_data.then_some(())
    };
    verify().ok_or_else(|| format!("{} is not a structurally valid x86 PE32 {}", path.display(), if is_dll { "DLL" } else { "EXE" }))
}

fn build_one(compiler: &str, to: &Path, sources: &[&str], is_dll: bool, required: bool) -> Result<bool, String> {
    // Never accept a stale successful-looking output when the compiler did not create one.
    match fs::remove_file(to) {
        Ok(()) => {},
        Err(error) if error.kind() == io::ErrorKind::NotFound => {},
        Err(error) => return Err(format!("cannot clear previous {}: {error}", to.display())),
    }
    let status = Command::new(compiler)
        .args(["-std=c11", "-O2", "-DUNICODE", "-D_UNICODE", "-static", "-s", "-Wl,--kill-at", "-Wl,--no-insert-timestamp"])
        .args(sources).arg("-o").arg(to).args(["-luser32", "-lkernel32"]).status();
    match status {
        Ok(status) if status.success() => {},
        Ok(status) => return Err(format!("{} compiler exit: {status}", to.display())),
        Err(error) if error.kind() == io::ErrorKind::NotFound && !required => return Ok(false),
        Err(error) => return Err(format!("compiler {compiler} could not build {}: {error}", to.display())),
    }
    verify_x86_pe32(to, is_dll)?;
    Ok(true)
}

pub fn build_helpers(out: &Path, compiler: &str, required: bool) -> Result<bool, String> {
    let dll = out.join("aster_in_game_32.dll");
    let exe = out.join("aster_in_game_32.exe");
    // Attempt both independently, including failure of a present compiler.
    let dll_result = build_one(compiler, &dll, &["-shared", "in-game/shared.c", "in-game/direct3d11.c", "in-game/direct3d9.c", "in-game/direct3d8.c", "in-game/screen.c"], true, required);
    let exe_result = build_one(compiler, &exe, &["-municode", "-mwindows", "in-game/enter_32.c"], false, required);
    match (dll_result, exe_result) {
        (Ok(true), Ok(true)) => Ok(true),
        (Ok(_), Ok(_)) if !required => {
            // Preserve a consistent pair of debug-only placeholders, never half a pair.
            for path in [&dll, &exe] {
                fs::write(path, []).map_err(|error| format!("cannot write debug placeholder {}: {error}", path.display()))?;
            }
            Ok(false)
        },
        (dll, exe) => Err(format!("DLL: {dll:?}; EXE: {exe:?}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fn fixture(is_dll: bool) -> Vec<u8> {
        let mut b = vec![0u8; 1024];
        let pe = 128; let opt = pe + 24; let section = opt + 224;
        b[..2].copy_from_slice(b"MZ"); b[0x3c..0x40].copy_from_slice(&(pe as u32).to_le_bytes());
        b[pe..pe+4].copy_from_slice(b"PE\0\0"); b[pe+4..pe+6].copy_from_slice(&0x14cu16.to_le_bytes());
        b[pe+6..pe+8].copy_from_slice(&1u16.to_le_bytes()); b[pe+20..pe+22].copy_from_slice(&224u16.to_le_bytes());
        b[pe+22..pe+24].copy_from_slice(&(2u16 | if is_dll {0x2000} else {0}).to_le_bytes());
        b[opt..opt+2].copy_from_slice(&0x10bu16.to_le_bytes()); b[opt+56..opt+60].copy_from_slice(&4096u32.to_le_bytes());
        b[section+16..section+20].copy_from_slice(&512u32.to_le_bytes()); b[section+20..section+24].copy_from_slice(&512u32.to_le_bytes());
        b[section+36..section+40].copy_from_slice(&0x6000_0020u32.to_le_bytes());
        b[512] = 0xc3; b
    }
    fn check(bytes: &[u8], is_dll: bool, accepted: bool) {
        let path = std::env::temp_dir().join(format!("aster-x86-pe-{}-{}.bin",std::process::id(),NEXT.fetch_add(1,Ordering::Relaxed)));
        fs::write(&path,bytes).unwrap(); let actual = verify_x86_pe32(&path,is_dll).is_ok(); fs::remove_file(path).unwrap(); assert_eq!(actual,accepted);
    }
    #[test] fn exact_target_and_release_gate() {
        assert!(required("windows","release","")); assert!(!required("windows","debug",""));
        assert!(!required("not-windows","release","")); assert!(!required("linux","release",""));
        assert!(required("linux","debug","1")); assert!(required("windows","release","0"));
    }
    #[test] fn both_types_valid() { check(&fixture(true),true,true); check(&fixture(false),false,true); }
    #[test] fn empty_and_truncated() { check(&[],false,false); check(&fixture(false)[..154],false,false); check(&fixture(false)[..513],false,false); }
    #[test] fn wrong_signatures() { let mut b=fixture(false); b[0]=0; check(&b,false,false); let mut b=fixture(false); b[128]=0; check(&b,false,false); }
    #[test] fn x64_and_pe32_plus() { let mut b=fixture(false); b[132..134].copy_from_slice(&0x8664u16.to_le_bytes()); check(&b,false,false); let mut b=fixture(false); b[152..154].copy_from_slice(&0x20bu16.to_le_bytes()); check(&b,false,false); }
    #[test] fn type_swap_and_no_executable_flag() { check(&fixture(false),true,false); check(&fixture(true),false,false); let mut b=fixture(false); b[150..152].fill(0); check(&b,false,false); }
    #[test] fn invalid_offset() { let mut b=fixture(false); b[60..64].copy_from_slice(&u32::MAX.to_le_bytes()); check(&b,false,false); }
    #[test] fn no_section_or_raw_data() { let mut b=fixture(false); b[134..136].fill(0); check(&b,false,false); let mut b=fixture(false); b[392..396].fill(0); check(&b,false,false); }
    #[test] fn missing_file() { let p=std::env::temp_dir().join(format!("aster-x86-no-file-{}",std::process::id())); assert!(verify_x86_pe32(&p,false).is_err()); }
}
