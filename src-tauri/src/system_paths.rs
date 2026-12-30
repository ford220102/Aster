//! Resolve Windows system tools through the OS, not the inherited process environment.
use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows_sys::Win32::System::SystemInformation::{GetSystemDirectoryW, GetSystemWindowsDirectoryW};

fn from_os_path(buffer: &[u16], length: usize) -> Option<PathBuf> {
    if length == 0 || length >= buffer.len() || buffer[..length].contains(&0) { return None; }
    let path = PathBuf::from(OsString::from_wide(&buffer[..length]));
    crate::gog_move::plain_folder(&path).then_some(path)
}

pub(crate) fn windows_directory() -> Option<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let length = unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    from_os_path(&buffer, length)
}

pub(crate) fn system_executable(name: &str) -> Option<PathBuf> {
    // Only the two system tools required by the controller/task helpers are allowed.
    if !matches!(name, "schtasks.exe" | "pnputil.exe") { return None; }
    let mut buffer = vec![0u16; 32768];
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    Some(from_os_path(&buffer, length)?.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuse_invalid_os_path_and_tool() {
        let path: Vec<u16> = r"C:\Windows\System32".encode_utf16().chain([0]).collect();
        assert_eq!(from_os_path(&path, path.len() - 1), Some(PathBuf::from(r"C:\Windows\System32")));
        assert!(from_os_path(&path, 0).is_none());
        assert!(from_os_path(&path, path.len()).is_none());
        assert!(from_os_path(&[65, 0, 66, 0], 3).is_none());
        let relative: Vec<u16> = "relative".encode_utf16().chain([0]).collect();
        assert!(from_os_path(&relative, relative.len() - 1).is_none());
        assert!(system_executable("other.exe").is_none());
    }

    #[test]
    fn system_tools_are_absolute() {
        for name in ["schtasks.exe", "pnputil.exe"] {
            let path = system_executable(name).expect("Windows system directory");
            assert!(path.is_absolute());
            assert_eq!(path.file_name().unwrap(), name);
            assert!(path.is_file());
        }
        assert!(windows_directory().unwrap().is_dir());
    }
}
