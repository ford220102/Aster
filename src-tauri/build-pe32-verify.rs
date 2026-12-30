//! Validate 32-bit Windows game helper artifacts before any release packaging.
//! Standalone std-only QA: rustc --edition=2021 --test src-tauri/build-pe32-verify.rs
use std::path::Path;

/// Choose the fail-closed 32-bit build policy using inputs provided by Cargo.
///
/// An explicit QA requirement forces validation independently of profile.
pub fn require_x86_helpers(target: &str, profile: &str, qa_required: bool) -> bool {
    qa_required || (target.contains("-windows-") && profile == "release")
}

/// A structurally valid PE32 x86 image is necessary (not sufficient) for release.
/// Native execution, Authenticode and dependency checks remain separate gates.
pub fn verify_x86_pe32(path: &Path, is_dll: bool) {
    let bytes = std::fs::read(path)
        .unwrap_or_else(|error| panic!("cannot read 32-bit output {}: {error}", path.display()));
    assert!(bytes.len() >= 0x40 && &bytes[..2] == b"MZ",
        "32-bit output {} has no DOS/PE header", path.display());
    let offset = u32::from_le_bytes(bytes[0x3c..0x40].try_into().unwrap()) as usize;
    let end = offset.checked_add(26)
        .expect("32-bit PE header offset overflow");
    assert!(end <= bytes.len() && &bytes[offset..offset + 4] == b"PE\0\0",
        "32-bit output {} has no PE signature", path.display());
    let machine = u16::from_le_bytes(bytes[offset + 4..offset + 6].try_into().unwrap());
    assert_eq!(machine, 0x014c, "32-bit output {} is not x86", path.display());
    let sections = u16::from_le_bytes(bytes[offset + 6..offset + 8].try_into().unwrap()) as usize;
    assert!((1..=96).contains(&sections), "32-bit output {} has invalid section count", path.display());
    let optional_size = u16::from_le_bytes(bytes[offset + 20..offset + 22].try_into().unwrap()) as usize;
    assert!(optional_size >= 0xe0, "32-bit output {} has a truncated PE32 optional header", path.display());
    let header_end = offset.checked_add(24)
        .and_then(|position| position.checked_add(optional_size))
        .and_then(|position| position.checked_add(sections * 40))
        .expect("32-bit PE section table offset overflow");
    assert!(header_end <= bytes.len(), "32-bit output {} has a truncated section table", path.display());
    let characteristics = u16::from_le_bytes(bytes[offset + 22..offset + 24].try_into().unwrap());
    assert_eq!(characteristics & 0x2000 != 0, is_dll,
        "32-bit output {} has the wrong DLL/EXE type", path.display());
    let optional = u16::from_le_bytes(bytes[offset + 24..offset + 26].try_into().unwrap());
    assert_eq!(optional, 0x010b, "32-bit output {} is not PE32", path.display());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn fixture(is_dll: bool) -> Vec<u8> {
        let mut bytes = vec![0u8; 512];
        bytes[..2].copy_from_slice(b"MZ");
        bytes[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        bytes[0x80..0x84].copy_from_slice(b"PE\0\0");
        bytes[0x84..0x86].copy_from_slice(&0x014cu16.to_le_bytes());
        bytes[0x86..0x88].copy_from_slice(&1u16.to_le_bytes());
        bytes[0x94..0x96].copy_from_slice(&0xe0u16.to_le_bytes());
        bytes[0x96..0x98].copy_from_slice(&(if is_dll {0x2000u16} else {0u16}).to_le_bytes());
        bytes[0x98..0x9a].copy_from_slice(&0x010bu16.to_le_bytes());
        bytes
    }

    fn check(bytes: &[u8], is_dll: bool, expect_success: bool) {
        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "aster-pe32-qa-{}-{sequence}.bin", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let succeeded = std::panic::catch_unwind(|| verify_x86_pe32(&path, is_dll)).is_ok();
        std::fs::remove_file(path).unwrap();
        assert_eq!(succeeded, expect_success);
    }

    #[test]
    fn valid_x86_executable_and_dll_accepted() {
        check(&fixture(false), false, true);
        check(&fixture(true), true, true);
    }

    #[test]
    fn empty_truncated_and_dos_only_rejected() {
        check(&[], false, false);
        check(&[0u8; 63], false, false);
        check(&fixture(false)[..0x82], false, false);
    }

    #[test]
    fn fake_signatures_rejected() {
        let mut bytes = fixture(false);
        bytes[0] = b'X';
        check(&bytes, false, false);
        let mut bytes = fixture(false);
        bytes[0x80] = b'X';
        check(&bytes, false, false);
    }

    #[test]
    fn x64_and_pe32_plus_rejected() {
        let mut bytes = fixture(false);
        bytes[0x84..0x86].copy_from_slice(&0x8664u16.to_le_bytes());
        check(&bytes, false, false);
        let mut bytes = fixture(false);
        bytes[0x98..0x9a].copy_from_slice(&0x020bu16.to_le_bytes());
        check(&bytes, false, false);
    }

    #[test]
    fn missing_sections_truncated_optional_header_and_table_rejected() {
        let mut bytes = fixture(false);
        bytes[0x86..0x88].copy_from_slice(&0u16.to_le_bytes());
        check(&bytes, false, false);
        let mut bytes = fixture(false);
        bytes[0x94..0x96].copy_from_slice(&0u16.to_le_bytes());
        check(&bytes, false, false);
        let bytes = fixture(false);
        // PE header at 0x80 + signature/COFF(24) + optional(0xe0) + one section(40) ends at 0x1A0 (416).
        check(&bytes[..407], false, false);
    }

    #[test]
    fn swapped_exe_and_dll_rejected() {
        check(&fixture(false), true, false);
        check(&fixture(true), false, false);
    }

    #[test]
    fn impossible_pe_offsets_rejected() {
        let mut bytes = fixture(false);
        bytes[0x3c..0x40].copy_from_slice(&u32::MAX.to_le_bytes());
        check(&bytes, false, false);
    }

    #[test]
    fn release_windows_requires_real_x86_helpers() {
        for target in ["x86_64-pc-windows-msvc", "x86_64-pc-windows-gnu", "aarch64-pc-windows-msvc"] {
            assert!(require_x86_helpers(target, "release", false));
            assert!(!require_x86_helpers(target, "debug", false));
        }
    }

    #[test]
    fn non_windows_release_can_use_placeholder_fallback() {
        for target in ["x86_64-unknown-linux-gnu", "aarch64-apple-darwin"] {
            assert!(!require_x86_helpers(target, "release", false));
        }
    }

    #[test]
    fn explicit_qa_gate_requires_x86_helpers_on_any_profile() {
        assert!(require_x86_helpers("x86_64-pc-windows-msvc", "debug", true));
        assert!(require_x86_helpers("x86_64-unknown-linux-gnu", "debug", true));
    }

    #[test]
    fn nonexistent_file_rejected() {
        let path = std::env::temp_dir().join(format!(
            "aster-pe32-definitely-missing-{}.exe", std::process::id()));
        assert!(std::panic::catch_unwind(|| verify_x86_pe32(&path, false)).is_err());
    }
}
