//! Atomic sibling writes: never truncate predictable temporary files or reuse
//! another writer's output. No cleanup of historical or unknown files.
use std::{fs, io::{self, Write}, path::{Path, PathBuf}};

struct OwnedTemporary(Option<PathBuf>);
impl Drop for OwnedTemporary {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() { let _ = fs::remove_file(path); }
    }
}

fn plain_file(is_file: bool, is_symlink: bool, attributes: u32) -> bool {
    // FILE_ATTRIBUTE_REPARSE_POINT, also on Windows file junction-like redirects.
    is_file && !is_symlink && attributes & 0x400 == 0
}

fn check_destination(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            let attributes = { use std::os::windows::fs::MetadataExt; meta.file_attributes() };
            #[cfg(not(windows))]
            let attributes = 0;
            if !plain_file(meta.is_file(), meta.file_type().is_symlink(), attributes) {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "destination is not a plain file"));
            }
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// The temporary is created exclusively next to its destination. On Windows
/// existing files/links cannot be followed by CREATE_NEW. Other callers may
/// choose to retry only the final replacement, without reopening the temp.
/// This protects the temporary filename, not a hostile concurrent replacement
/// of the destination directory itself.
pub(super) fn write(path: &Path, bytes: &[u8], durable: bool,
    replace: impl FnOnce(&Path, &Path) -> io::Result<()>) -> io::Result<()> {
    if path.file_name().is_none() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "missing output filename"));
    }
    check_destination(path)?;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let (fresh, mut file) = {
        let mut opened = None;
        for _ in 0..8 {
            let mut nonce = [0u8; 16];
            getrandom::getrandom(&mut nonce).map_err(|error| io::Error::other(format!("cannot create private temporary: {error}")))?;
            let fresh = parent.join(format!(".aster-write-{:032x}.tmp", u128::from_le_bytes(nonce)));
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
            match options.open(&fresh) {
                Ok(file) => { opened = Some((fresh, file)); break; }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        opened.ok_or_else(|| io::Error::new(io::ErrorKind::AlreadyExists, "could not reserve unique temporary"))?
    };
    let mut owned = OwnedTemporary(Some(fresh.clone()));
    let written = file.write_all(bytes).and_then(|()| if durable { file.sync_all() } else { Ok(()) });
    // Windows must be able to replace the file once our writing handle is closed.
    drop(file);
    written?;
    // Refuse a newly introduced symlink/reparse point before replacement too.
    // The final operation is still a rename, never an open-for-truncation.
    check_destination(path)?;
    replace(&fresh, path)?;
    owned.0 = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reparse_point_and_nonregular_destination_attributes_are_rejected() {
        assert!(plain_file(true,false,0));
        assert!(!plain_file(true,false,0x400));
        assert!(!plain_file(true,true,0));
        assert!(!plain_file(false,false,0));
    }
}
