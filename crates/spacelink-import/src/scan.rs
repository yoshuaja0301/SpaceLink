//! Looking through the folder the notes come from. It is only read: no file is
//! opened to be written, no lock is taken, and what the system lets us leave alone,
//! such as the time a file was last read, stays as it is.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use spacelink_server::common::rules::{is_hidden, is_skipped};
use spacelink_server::vault::MAX_FILE_BYTES;

use crate::Refusal;
use crate::names::composed;

/// More than anybody has. It ends a look into a folder that is no notes folder.
const MOST_ENTRIES: usize = 100_000;
const MOST_BYTES: u64 = 20 * 1024 * 1024 * 1024;
/// Folders in folders: a system lets a path be some 4,000 characters long.
const DEEPEST: usize = 1000;

/// Why something in the folder does not come.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Left {
    /// Its name begins with a dot, or it is one the server passes over.
    ByName,
    /// More than the server takes.
    TooLarge,
    /// It is a link in the file system.
    Link,
    /// It is a pipe or a device, or could not be read.
    Unreadable(String),
    /// SpaceLink did not take it, in its words.
    Refused(String),
}

/// A file that was found.
#[derive(Debug, Clone)]
pub(crate) struct Source {
    pub(crate) file: PathBuf,
    /// From the top of the folder, with `/`, composed.
    pub(crate) path: String,
    pub(crate) bytes: u64,
    pub(crate) left: Option<Left>,
}

/// All there is in a folder.
#[derive(Debug, Default)]
pub(crate) struct Scan {
    pub(crate) files: Vec<Source>,
    /// Folders that do not come, and with them what is in them.
    pub(crate) folders: Vec<(String, Left)>,
}

pub(crate) fn scan(root: &Path, stop: &dyn Fn() -> bool) -> Result<Scan, Refusal> {
    let mut found = Scan::default();
    let mut bytes = 0;
    let mut entries = 0;
    let mut open = vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((folder, path, depth)) = open.pop() {
        let listed = match fs::read_dir(&folder) {
            Ok(listed) => listed,
            Err(error) if path.is_empty() => {
                return Err(Refusal(format!("This folder cannot be read: {error}. Choose another.")));
            }
            Err(error) => {
                found.folders.push((path, Left::Unreadable(error.to_string())));
                continue;
            }
        };
        let mut here = Vec::new();
        for entry in listed {
            match entry {
                Ok(entry) => here.push((composed(&entry.file_name().to_string_lossy()), entry.path())),
                Err(error) => {
                    found.folders.push((path.clone(), Left::Unreadable(error.to_string())));
                    break;
                }
            }
        }
        here.sort();
        entries += here.len();
        if stop() {
            return Err(Refusal::stopped());
        }
        if entries > MOST_ENTRIES {
            return Err(Refusal("There are more than 100,000 files in this folder. Choose a smaller one.".into()));
        }
        for (name, file) in here {
            let inside = |name: &str| if path.is_empty() { name.to_string() } else { format!("{path}/{name}") };
            // What an older Mac leaves in the place of `Plan.md` when that is only in
            // the cloud: `.Plan.md.icloud`. It is a note, and links lead to it.
            if let Some(real) = name.strip_prefix('.').and_then(|name| name.strip_suffix(".icloud"))
                && !real.is_empty()
            {
                let why = "it is in iCloud and not on this PC. Let it download, then bring the notes in again";
                let left = Some(Left::Unreadable(why.into()));
                found.files.push(Source { file, path: inside(real), bytes: 0, left });
                continue;
            }
            let path = inside(&name);
            // Of the link itself, never of what it leads to.
            let info = fs::symlink_metadata(&file);
            let is_folder = info.as_ref().is_ok_and(|info| info.is_dir());
            let size = info.as_ref().map_or(0, |info| info.len());
            // `Library` at the top of a vault is left out, but this is no longer the top.
            let left = if is_hidden(&name) || is_skipped(&name, false) {
                Some(Left::ByName)
            } else {
                match &info {
                    Err(error) => Some(Left::Unreadable(error.to_string())),
                    Ok(info) if info.file_type().is_symlink() => Some(Left::Link),
                    Ok(info) if info.is_dir() => (depth >= DEEPEST).then(|| Left::Unreadable("it is too deep".into())),
                    Ok(info) if !info.is_file() => Some(Left::Unreadable("it is no ordinary file".into())),
                    Ok(_) => (size > MAX_FILE_BYTES as u64).then_some(Left::TooLarge),
                }
            };
            match (is_folder, left) {
                (true, None) => open.push((file, path, depth + 1)),
                (true, Some(left)) => found.folders.push((path, left)),
                (false, left) => {
                    bytes += if left.is_none() { size } else { 0 };
                    found.files.push(Source { file, path, bytes: size, left });
                }
            }
        }
        if bytes > MOST_BYTES {
            return Err(Refusal("There is more than 20 GB in this folder. Choose a smaller one.".into()));
        }
    }
    found.files.sort_by(|a, b| a.path.cmp(&b.path));
    found.folders.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(found)
}

/// The whole file, or why not. It may have grown or gone since it was found.
pub(crate) fn read(file: &Path) -> Result<Vec<u8>, Left> {
    let failed = |error: io::Error| Left::Unreadable(error.to_string());
    // It may be a pipe by now, and opening one waits for ever.
    if !fs::symlink_metadata(file).map_err(failed)?.is_file() {
        return Err(Left::Unreadable("it is no ordinary file".into()));
    }
    let mut bytes = Vec::new();
    open_quietly(file).map_err(failed)?.take(MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(failed)?;
    if bytes.len() > MAX_FILE_BYTES { Err(Left::TooLarge) } else { Ok(bytes) }
}

/// Without a new time of reading, which Linux lets the owner of a file ask for.
#[cfg(target_os = "linux")]
fn open_quietly(file: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    let open = |flags| OpenOptions::new().read(true).custom_flags(flags | libc::O_NOFOLLOW).open(file);
    match open(libc::O_NOATIME) {
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => open(0),
        opened => opened,
    }
}

#[cfg(not(target_os = "linux"))]
fn open_quietly(file: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).open(file)
}
