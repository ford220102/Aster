//! The local side of cloud saves: what a save folder holds, whether it changed since the last
//! sync, and a copy of it kept aside before anything from the cloud is written over it.
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Copies kept per game; the oldest goes when a new one is made.
const KEPT_BACKUPS: usize = 5;
/// A save folder bigger than this isn't a save folder.
const MAX_FILES: usize = 20_000;
const MAX_ENTRIES: usize = 100_000;

fn unsafe_path() -> io::Error { io::Error::other("unsafe save path") }

fn plain_metadata(path: &Path) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    if crate::replaced_media::reparse_point(&meta) { return Err(unsafe_path()); }
    Ok(meta)
}

fn plain_dir(path: &Path) -> io::Result<()> {
    if !path.is_absolute() || path.components().any(|p| matches!(p, std::path::Component::ParentDir)) {
        return Err(unsafe_path());
    }
    for ancestor in path.ancestors() {
        if !plain_metadata(ancestor)?.is_dir() { return Err(unsafe_path()); }
    }
    Ok(())
}

fn ensure_dir(path: &Path) -> io::Result<()> {
    if !path.is_absolute() || path.components().any(|p| matches!(p, std::path::Component::ParentDir)) {
        return Err(unsafe_path());
    }
    let ancestors: Vec<_> = path.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        match plain_metadata(ancestor) {
            Ok(meta) if meta.is_dir() => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => fs::create_dir(ancestor)?,
            _ => return Err(unsafe_path()),
        }
    }
    plain_dir(path)
}

fn backup_relative(path: &str) -> io::Result<PathBuf> {
    if path.starts_with(['/', '\\']) { return Err(unsafe_path()); }
    safe_relative(path).ok_or_else(unsafe_path)
}

/// A newly created directory, owned by this copy attempt only.
struct BackupStage(PathBuf);
impl BackupStage {
    fn new(folder: &Path) -> io::Result<Self> {
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(|_| io::Error::other("could not create backup name"))?;
        let path = folder.join(format!(".aster-backup-{:032x}.partial", u128::from_le_bytes(nonce)));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}
impl Drop for BackupStage {
    fn drop(&mut self) {
        if plain_dir(&self.0).is_ok() { let _ = fs::remove_dir_all(&self.0); }
    }
}

fn backup_folder(backups: &Path, game: &str) -> io::Result<PathBuf> {
    let name = file_name(game);
    if safe_relative(&name).is_none() { return Err(unsafe_path()); }
    let folder = backups.join(name);
    ensure_dir(&folder)?;
    Ok(folder)
}

fn copy_to_new_backup(root: &Path, folder: &Path, target: &Path, files: &[SaveFile]) -> io::Result<()> {
    if files.len() > MAX_FILES { return Err(io::Error::other("too many save files")); }
    plain_dir(root)?;
    plain_dir(folder)?;
    let relative: Vec<_> = files.iter().map(|file| backup_relative(&file.path)).collect::<io::Result<_>>()?;
    // Check the whole inventory before writing anything, then check each source again before copying.
    for path in &relative {
        let source = root.join(path);
        plain_dir(source.parent().ok_or_else(unsafe_path)?)?;
        if !plain_metadata(&source)?.is_file() { return Err(unsafe_path()); }
    }
    let staging = BackupStage::new(folder)?;
    for path in &relative {
        let source = root.join(path);
        plain_dir(source.parent().ok_or_else(unsafe_path)?)?;
        if !plain_metadata(&source)?.is_file() { return Err(unsafe_path()); }
        let to = staging.0.join(path);
        ensure_dir(to.parent().ok_or_else(unsafe_path)?)?;
        let mut from = fs::File::open(source)?;
        let mut dest = fs::OpenOptions::new().write(true).create_new(true).open(to)?;
        io::copy(&mut from, &mut dest)?;
        dest.sync_all()?;
    }
    // Never delete a previous good backup just to reuse its timestamp.
    match fs::symlink_metadata(target) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
        Ok(_) => return Err(io::Error::new(io::ErrorKind::AlreadyExists, "backup already exists")),
    }
    fs::rename(&staging.0, target)?;
    Ok(())
}

/// A file of a save folder: its path inside it, size and modification time (Unix seconds).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SaveFile {
    pub path: String,
    pub bytes: u64,
    pub modified: i64,
}

/// Every file under `root`, with forward slashes, sorted. Links and junctions are not followed
/// (a save folder never needs them, and following one could copy another folder's files).
pub(crate) fn list(root: &Path) -> io::Result<Vec<SaveFile>> {
    let mut files = Vec::new();
    match fs::symlink_metadata(root) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(files),
        Err(error) => return Err(error),
        Ok(_) => plain_dir(root)?,
    }
    let mut visited = 0usize;
    let mut pending = vec![PathBuf::new()];
    while let Some(relative) = pending.pop() {
        let folder = root.join(&relative);
        plain_dir(&folder)?;
        for entry in fs::read_dir(&folder)? {
            visited += 1;
            if visited > MAX_ENTRIES { return Err(io::Error::other("too many save entries")); }
            let entry = entry?;
            let meta = fs::symlink_metadata(entry.path())?;
            if crate::replaced_media::reparse_point(&meta) { continue; }
            // Aster's own temporary and rollback files (".aster-download-….tmp", ".aster-save-….partial")
            // are never saves: left behind by a crash, they must not reach the cloud.
            if entry.file_name().to_string_lossy().starts_with(".aster-") { continue; }
            let inner = relative.join(entry.file_name());
            if meta.is_dir() {
                pending.push(inner);
            } else if meta.is_file() {
                if files.len() >= MAX_FILES { return Err(io::Error::other("too many files for a save folder")); }
                let modified = meta.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs() as i64);
                let path = inner.components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
                files.push(SaveFile { path, bytes: meta.len(), modified });
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// One value for the folder's state: the same files, sizes and times give the same text.
pub(crate) fn fingerprint(files: &[SaveFile]) -> String {
    let mut hash = Sha256::new();
    for file in files {
        hash.update(file.path.as_bytes());
        hash.update([0]);
        hash.update(file.bytes.to_le_bytes());
        hash.update(file.modified.to_le_bytes());
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// What Aster remembers of each game's last sync, in `Data\cloud_saves.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Synced {
    /// The local folder's fingerprint right after the last sync.
    pub local: String,
    /// The cloud's own marker of its state after the last sync (newest change time, or a manifest id).
    pub cloud: String,
    pub at: i64,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct State(pub BTreeMap<String, Synced>);

impl State {
    pub fn try_read(path: &Path) -> io::Result<Self> {
        match fs::read(path) {
            Ok(data) => Ok(Self(serde_json::from_slice(&data)?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    pub fn read(path: &Path) -> Self {
        Self::try_read(path).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let temp = path.with_extension("json.tmp");
        fs::write(&temp, serde_json::to_vec_pretty(&self.0)?)?;
        fs::rename(temp, path)
    }
}

/// What to do with a game's saves, from what changed on each side since the last sync.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Direction {
    Nothing,
    /// Only the cloud changed: its files replace the local ones (after a backup).
    Download,
    /// Only this PC changed: its files go to the cloud.
    Upload,
    /// Both changed: Aster keeps this PC's files and doesn't upload; the player decides.
    Conflict,
}

/// `last` is None before the first sync of a game: then the cloud wins only when this PC has no
/// saves at all, and this PC's saves go up only when the cloud has none.
pub(crate) fn direction(last: Option<&Synced>, local: &str, local_empty: bool, cloud: &str, cloud_empty: bool) -> Direction {
    match last {
        None => match (local_empty, cloud_empty) {
            (true, true) => Direction::Nothing,
            (true, false) => Direction::Download,
            (false, true) => Direction::Upload,
            (false, false) => Direction::Conflict,
        },
        Some(last) => match (last.local != local, last.cloud != cloud) {
            (false, false) => Direction::Nothing,
            (false, true) => Direction::Download,
            (true, false) => Direction::Upload,
            (true, true) => Direction::Conflict,
        },
    }
}

/// Copies `root` to `<backups>\<game>\<unix time>` before the cloud's files are written over it,
/// and keeps only the newest copies. Returns where the copy is.
pub(crate) fn back_up(root: &Path, backups: &Path, game: &str, at: i64) -> io::Result<Option<PathBuf>> {
    let files = list(root)?;
    back_up_files(root, backups, game, at, &files)
}

/// Backs up the selected cloud-save inventory, without copying unrelated files in the folder.
pub(crate) fn back_up_files(root: &Path, backups: &Path, game: &str, at: i64, files: &[SaveFile]) -> io::Result<Option<PathBuf>> {
    if files.is_empty() { return Ok(None); }
    let folder = backup_folder(backups, game)?;
    let target = folder.join(at.to_string());
    copy_to_new_backup(root, &folder, &target, files)?;
    let mut copies: Vec<(i64, PathBuf)> = fs::read_dir(&folder)?.flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !plain_metadata(&path).is_ok_and(|meta| meta.is_dir()) { return None; }
            Some((entry.file_name().to_str()?.parse().ok()?, path))
        }).collect();
    copies.sort();
    while copies.len() > KEPT_BACKUPS {
        let (_, oldest) = copies.remove(0);
        if plain_dir(&oldest).is_ok() { let _ = fs::remove_dir_all(oldest); }
    }
    Ok(Some(target))
}

/// Copies the save the player chose to write over to `<backups>\<game>\<side>-<unix time>`. Unlike
/// `back_up_files`, Aster never removes these: the player can put them back by hand. Returns where it is.
pub(crate) fn keep_aside(root: &Path, backups: &Path, game: &str, side: &str, at: i64, files: &[SaveFile]) -> io::Result<Option<PathBuf>> {
    if files.is_empty() { return Ok(None); }
    if !matches!(side, "local" | "cloud") { return Err(unsafe_path()); }
    let folder = backup_folder(backups, game)?;
    let mut target = folder.join(format!("{side}-{at}"));
    let mut n = 1u32;
    while target.exists() {
        if n > 10_000 { return Err(io::Error::other("too many backup copies")); }
        target = folder.join(format!("{side}-{at}-{n}"));
        n += 1;
    }
    copy_to_new_backup(root, &folder, &target, files)?;
    Ok(Some(target))
}

/// Size, newest change and number of a save folder's files, for the player's choice.
pub(crate) fn summary(files: &[SaveFile]) -> (u64, Option<i64>, usize) {
    (files.iter().map(|file| file.bytes).sum(), files.iter().map(|file| file.modified).filter(|&time| time > 0).max(), files.len())
}

/// A game id as a folder name.
fn file_name(id: &str) -> String {
    id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

/// A relative path from a store, made safe to join to a save folder: plain names only.
pub(crate) fn safe_relative(path: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.split(['/', '\\']) {
        if part.is_empty() || part == "." { continue; }
        if part == ".." || part.chars().any(|ch| ch.is_control() || "<>:\"|?*".contains(ch)) || part.ends_with(['.', ' ']) { return None; }
        let upper = part.split('.').next().unwrap_or_default().to_ascii_uppercase();
        if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (upper.len() == 4 && (upper.starts_with("COM") || upper.starts_with("LPT")) && upper.as_bytes()[3].is_ascii_digit()) {
            return None;
        }
        out.push(part);
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direction_follows_what_changed_and_never_overwrites_both() {
        let last = Synced { local: "a".into(), cloud: "x".into(), at: 1 };
        assert_eq!(direction(Some(&last), "a", false, "x", false), Direction::Nothing);
        assert_eq!(direction(Some(&last), "a", false, "y", false), Direction::Download);
        assert_eq!(direction(Some(&last), "b", false, "x", false), Direction::Upload);
        assert_eq!(direction(Some(&last), "b", false, "y", false), Direction::Conflict);
        assert_eq!(direction(None, "", true, "y", false), Direction::Download);
        assert_eq!(direction(None, "b", false, "", true), Direction::Upload);
        assert_eq!(direction(None, "b", false, "y", false), Direction::Conflict);
        assert_eq!(direction(None, "", true, "", true), Direction::Nothing);
    }

    #[test]
    fn store_paths_stay_inside_the_save_folder() {
        assert_eq!(safe_relative("Saves/slot1.sav"), Some(PathBuf::from("Saves").join("slot1.sav")));
        assert_eq!(safe_relative("a\\b"), Some(PathBuf::from("a").join("b")));
        for bad in ["../x", "C:/x", "a/../../b", "con.txt", "dir/file.", "", "COM1"] {
            assert_eq!(safe_relative(bad), None, "{bad}");
        }
    }

    #[test]
    fn backups_copy_the_folder_and_keep_the_newest_five() {
        let base = std::env::temp_dir().join(format!("aster-saves-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let saves = base.join("saves");
        fs::create_dir_all(saves.join("slots")).unwrap();
        fs::write(saves.join("slots/one.sav"), b"one").unwrap();
        let files = list(&saves).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "slots/one.sav");
        let backups = base.join("backups");
        for at in 1..=7 { back_up(&saves, &backups, "epic:Game", at).unwrap(); }
        let kept: Vec<_> = fs::read_dir(backups.join("epic_Game")).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        assert_eq!(kept.len(), 5);
        assert!(!kept.contains(&"1".to_string()) && kept.contains(&"7".to_string()));
        assert_eq!(fs::read(backups.join("epic_Game/7/slots/one.sav")).unwrap(), b"one");
        assert_eq!(fingerprint(&files), fingerprint(&list(&saves).unwrap()));
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn backup_rejects_bad_inventory_and_preserves_a_previous_copy() {
        let base = std::env::temp_dir().join(format!("aster-saves-safety-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let saves = base.join("saves");
        fs::create_dir_all(&saves).unwrap();
        fs::write(saves.join("slot.sav"), b"original").unwrap();
        let backups = base.join("backups");
        let original = back_up(&saves, &backups, "game", 1).unwrap().unwrap();
        fs::write(saves.join("slot.sav"), b"changed").unwrap();
        assert!(back_up(&saves, &backups, "game", 1).is_err());
        assert_eq!(fs::read(original.join("slot.sav")).unwrap(), b"original");
        let invalid = SaveFile { path: "..\\invalid.sav".into(), bytes: 0, modified: 0 };
        assert!(back_up_files(&saves, &backups, "game", 2, &[invalid]).is_err());
        assert!(!backups.join("game/2").exists());
        assert_eq!(fs::read_dir(backups.join("game")).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn copies_kept_for_a_choice_are_never_pruned() {
        let base = std::env::temp_dir().join(format!("aster-saves-kept-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let saves = base.join("saves");
        fs::create_dir_all(&saves).unwrap();
        fs::write(saves.join("slot.sav"), b"mine").unwrap();
        let files = list(&saves).unwrap();
        let backups = base.join("backups");
        let first = keep_aside(&saves, &backups, "epic:Game", "local", 9, &files).unwrap().unwrap();
        let second = keep_aside(&saves, &backups, "epic:Game", "local", 9, &files).unwrap().unwrap();
        assert_ne!(first, second);
        for at in 1..=7 { back_up(&saves, &backups, "epic:Game", at).unwrap(); }
        assert_eq!(fs::read(first.join("slot.sav")).unwrap(), b"mine");
        assert!(second.join("slot.sav").is_file());
        let (bytes, _, count) = summary(&files);
        assert_eq!((bytes, count), (4, 1));
        fs::remove_dir_all(&base).unwrap();
    }
}
