//! The vault on disk: path rules, listing and hashing, reads, conditional writes
//! and deletes, renames, per-file serialisation. The Rust form of
//! `server/vaultStore.mjs`.
//!
//! Owner: **vault**. Spec: docs/rust-port/vault.md (all of it).
//!
//! Threading: every method that touches the disk is `async` and does its file
//! work on a blocking thread (`tokio::task::spawn_blocking` with `std::fs`).
//! Writes, removes and renames hold the per-file locks of §10 for the whole
//! check-and-change, across that blocking work. `resolve_on_disk` runs outside
//! the locks, as in Node.
//!
//! The names rules (`is_skipped`, `is_hidden`, `TEMP_PREFIX`) are in
//! [`crate::common::rules`], shared with the feed's watchers.
//!
//! Where this port differs from Node on purpose, it is one of the fixes listed in
//! vault.md §13, and the comment at that spot says which:
//! - the temp file is synced before it replaces the note, and the folder after;
//! - the link check walks the path with `lstat` rather than comparing realpath
//!   strings, so a wrong-case spelling on a case-insensitive disk is not taken for
//!   a link (and a symlink loop is refused as a link, where Node answers 500);
//! - on Windows, names the system would read as something else are refused;
//! - a rename that only changes the case of a name works on case-insensitive disks;
//! - on Windows, a rename blocked for a moment by another program is retried;
//! - a name that is not UTF-8 is left out of the listing and logged once.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};

use bytes::Bytes;
use icu_collator::options::CollatorOptions;
use icu_collator::{Collator, CollatorBorrowed};
use serde::Serialize;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::common::VaultError;
use crate::common::js::{js_trim, math_round};
use crate::common::rules::{TEMP_PREFIX, is_hidden, is_skipped};
use crate::common::util::{path_text, sha256_hex, uuid_v4};

/// Called with `(relative path, new hash)` just before a change lands on disk:
/// after a write's temp file is written and before its rename, before a
/// remove's `rm` (hash `""`), and before a rename's move (`from` with `""`, then
/// `to` with the source's hash). The feed's echo filter is the only hook
/// (feed.md §4.2). It must be quick and must not block on anything async: it is
/// called on whatever thread does the file work.
pub type BeforeChange = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// A path that passed validation (vault.md §2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedPath {
    /// The canonical relative path, `/`-separated: what responses and events carry.
    pub relative: String,
    /// The lexical absolute path under the root.
    pub absolute: PathBuf,
}

/// One file of the listing (vault.md §3.1). Serialises as
/// `{"path","size","mtime","hash","isMarkdown"}`, in that order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VaultEntry {
    pub path: String,
    pub size: u64,
    /// `Math.round(mtimeMs)`.
    pub mtime: i64,
    /// The content hash for Markdown; `sha256("<size>:<mtime>")` for anything else (§3.4).
    pub hash: String,
    #[serde(rename = "isMarkdown")]
    pub is_markdown: bool,
}

/// A file read through one handle (`readWithStats`): bytes, hash and mtime all
/// describe the same inode (vault.md §0, §5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileContents {
    pub relative: String,
    pub body: Bytes,
    pub hash: String,
    pub mtime: i64,
}

/// What `write` did (vault.md §6.2). `changed` is false for a same-content save,
/// which is answered 200 and not broadcast.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteOutcome {
    pub path: String,
    pub hash: String,
    pub mtime: i64,
    pub changed: bool,
}

/// What `remove` did (vault.md §8).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveOutcome {
    pub path: String,
}

/// What `rename` did (vault.md §9.2). `hash` is the moved file's hash (or `""`);
/// the route answers and announces only `from` and `to`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenameOutcome {
    pub hash: String,
    pub from: String,
    pub to: String,
}

/// One note of the bundle, read fresh (vault.md §4.2). `mtime` and `hash`
/// describe the bytes just read; `text` is them decoded as lossy UTF-8.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BundleNote {
    pub path: String,
    pub mtime: i64,
    pub hash: String,
    pub text: String,
}

// The sentences of vault.md §1 that do not name a path.
const PATH_REQUIRED: &str = "A path is required.";
const PATH_NOT_VALID: &str = "That path is not valid.";
const TOO_LONG: &str = "That path, or a name in it, is too long for the disk the vault is on.";
const ROOT_NOT_A_FOLDER: &str = "The path this vault points at is not a folder.";
pub(crate) const ROOT_MISSING: &str =
    "The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.";
const ALREADY_EXISTS: &str = "That file already exists.";
const CHANGED: &str = "The file changed since you last read it.";

/// Node sorts the listing with `localeCompare`, which is ICU collation for the
/// process locale (vault.md §3.3). The root locale orders paths as Node does
/// under English, and every client sees the same order whatever the machine's
/// language. Names that collate as equal fall back to code point order, so the
/// listing never depends on the order the folders were walked in.
static COLLATOR: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
    Collator::try_new(Default::default(), CollatorOptions::default())
        .expect("the root collation is compiled into the program")
});

fn locale_compare(a: &str, b: &str) -> std::cmp::Ordering {
    COLLATOR.compare(a, b).then_with(|| a.cmp(b))
}

fn not_in_vault(rel: &str) -> VaultError {
    VaultError::NotFound(format!("\"{rel}\" is not in the vault."))
}

fn is_a_folder(rel: &str) -> VaultError {
    VaultError::Path(format!("\"{rel}\" is a folder, not a file."))
}

fn cannot_be_created(rel: &str) -> VaultError {
    VaultError::Path(format!("\"{rel}\" cannot be created: a file sits where one of its folders would be."))
}

fn too_long() -> VaultError {
    VaultError::Path(TOO_LONG.to_string())
}

fn conflict(message: &str, current_hash: &str) -> VaultError {
    VaultError::Conflict { message: message.to_string(), current_hash: current_hash.to_string() }
}

/// An accident, for stderr only. It names the path on disk, which helps whoever
/// reads the log and never reaches a client (`VaultError::Internal`).
fn internal(what: &str, path: &Path, error: io::Error) -> VaultError {
    VaultError::Internal(format!("could not {what} {}: {error}", path.display()))
}

/// ENAMETOOLONG, or what Windows says for a path past its limits. Both are the
/// caller's mistake, not the server's.
fn is_too_long(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::InvalidFilename
}

/// `pathRefusal` (VS:80-89): a disk refusal of a name, which a person can act
/// on, or `None` for a real fault.
fn path_refusal(error: &io::Error, rel: &str) -> Option<VaultError> {
    if is_too_long(error) {
        return Some(too_long());
    }
    match error.kind() {
        io::ErrorKind::IsADirectory => Some(is_a_folder(rel)),
        io::ErrorKind::NotADirectory => Some(cannot_be_created(rel)),
        _ => None,
    }
}

/// `pathRefusal(error, rel) ?? error`.
fn refuse(what: &str, path: &Path, error: io::Error, rel: &str) -> VaultError {
    match path_refusal(&error, rel) {
        Some(refusal) => refusal,
        None => internal(what, path, error),
    }
}

/// A modification time exactly as the disk reports it. Node keeps a float
/// (`mtimeMs`), which only ever meets an exact-equality check in the hash cache,
/// so the pair it was computed from does the same job without rounding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mtime {
    sec: i64,
    nsec: i64,
}

impl Mtime {
    fn of(info: &Metadata) -> Mtime {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Mtime { sec: info.mtime(), nsec: info.mtime_nsec() }
        }
        #[cfg(not(unix))]
        {
            use std::time::UNIX_EPOCH;
            match info.modified() {
                Ok(time) => match time.duration_since(UNIX_EPOCH) {
                    Ok(after) => Mtime { sec: after.as_secs() as i64, nsec: i64::from(after.subsec_nanos()) },
                    Err(before) => {
                        // Before 1970: a negative second and a positive fraction, as
                        // a timespec has it, so the arithmetic below matches Node.
                        let total = -(before.duration().as_nanos() as i128);
                        let sec = total.div_euclid(1_000_000_000) as i64;
                        Mtime { sec, nsec: total.rem_euclid(1_000_000_000) as i64 }
                    }
                },
                Err(_) => Mtime { sec: 0, nsec: 0 },
            }
        }
    }

    /// `Math.round(mtimeMs)`, with `mtimeMs` computed as Node does,
    /// `sec * 1000 + nsec / 1e6` in doubles. This is the mtime on the wire.
    fn millis(self) -> i64 {
        math_round(self.sec as f64 * 1000.0 + self.nsec as f64 / 1e6)
    }
}

/// One remembered hash (vault.md §3.5), valid while size and mtime both match.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Remembered {
    size: u64,
    mtime: Mtime,
    hash: String,
}

/// `readWithStats` (VS:105-114): open once, stat the handle, read through the
/// same handle. The bytes, size and mtime then describe one inode, even when an
/// atomic save replaces the file at that moment.
///
/// Anything but a regular file is refused before it is opened: opening a FIFO
/// waits for a writer, which would hold a blocking thread for good. Node waits
/// there too; every caller treats the refusal as "cannot be read", which is
/// what Node answers for a folder.
///
/// A file larger than Node's `readFile` will read (2 GiB) is refused too, as
/// Node refuses it: whole files are held in memory, and one allocation that
/// large could take the process down with it.
fn read_with_stats(absolute: &Path) -> io::Result<(Vec<u8>, Metadata)> {
    let (mut file, info) = open_regular(absolute)?;
    let mut body = Vec::with_capacity(usize::try_from(info.len()).unwrap_or(0));
    file.read_to_end(&mut body)?;
    Ok((body, info))
}

/// The most `readFile` reads (`kIoMaxLength`, 2 GiB - 1). Node refuses anything
/// larger with ERR_FS_FILE_TOO_LARGE, which every caller treats as unreadable.
const MAX_READ_BYTES: u64 = (1 << 31) - 1;

/// Opens a regular file for reading and stats the handle, refusing anything
/// else and anything too large to read whole.
fn open_regular(absolute: &Path) -> io::Result<(File, Metadata)> {
    if !fs::metadata(absolute)?.is_file() {
        return Err(io::Error::from(io::ErrorKind::IsADirectory));
    }
    let file = File::open(absolute)?;
    let info = file.metadata()?;
    if info.len() > MAX_READ_BYTES {
        return Err(io::Error::from(io::ErrorKind::FileTooLarge));
    }
    Ok((file, info))
}

/// `readWithStats` for a caller that only needs the hash: the same one handle,
/// hashed as it is read, so a large attachment is never held in memory just to
/// compare it.
fn hash_with_stats(absolute: &Path) -> io::Result<(String, Metadata)> {
    use sha2::{Digest, Sha256};
    let (mut file, info) = open_regular(absolute)?;
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => hasher.update(&chunk[..n]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok((hex::encode(hasher.finalize()), info))
}

/// The hash a listing gives an attachment: its size and mtime, never its bytes.
pub(crate) fn attachment_listing_hash(info: &Metadata) -> String {
    sha256_hex(format!("{}:{}", info.len(), Mtime::of(info).millis()).as_bytes())
}

/// The biggest file the API takes, and the biggest attachment read to be told apart.
pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;

/// `tooBigToRead(rel, info)`: whether a file goes by its
/// [`attachment_listing_hash`] wherever it changes, too. A recording of a few
/// GiB takes seconds to read, every time it changes, and everything else in the
/// vault waited its turn behind that.
pub(crate) fn too_big_to_read(rel: &str, info: &Metadata) -> bool {
    info.len() > MAX_FILE_BYTES as u64 && !is_markdown_name(rel)
}

/// `/\.md$/i`: `.MD` counts; `.markdown` and `.mdx` do not.
pub(crate) fn is_markdown_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md")
}

/// The names Windows reads as something other than a file of that name: an
/// alternate data stream (`Home.md:x`), a device (`CON`, `nul.md`, `COM1`), and
/// a trailing dot or space, which Windows drops (`Home.md.` is `Home.md`).
/// vault.md §13 item 3. The characters Windows forbids outright are refused here
/// too: the system would refuse them anyway, with an error that would otherwise
/// read as "too long".
///
/// Compiled everywhere: the tests run on every platform, and the AI memory gives
/// no note such a name on any.
pub fn windows_refuses(segment: &str) -> bool {
    if segment.ends_with('.') || segment.ends_with(' ') {
        return true;
    }
    if segment.chars().any(|c| matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*') || u32::from(c) < 0x20) {
        return true;
    }
    // A device name is reserved with any extension, and with spaces before it.
    let stem = segment.split('.').next().unwrap_or("").trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let chars: Vec<char> = upper.chars().collect();
    chars.len() == 4
        && (upper.starts_with("COM") || upper.starts_with("LPT"))
        && matches!(chars[3], '1'..='9' | '\u{00B9}' | '\u{00B2}' | '\u{00B3}')
}

/// The refusal for a name that is on disk as `stored` but was asked for as
/// `typed`, or `None` when the two are one name in two letter cases.
///
/// Windows answers to more than one name for a file: an NTFS volume that keeps
/// 8.3 names (the system drive, by default) finds `.git` as `GIT~1`, `.obsidian`
/// as `OBSIDI~1` and `node_modules` as `NODE_M~1`. Checked only as typed, those
/// spellings got round the hidden and skipped-folder rules, so a device could
/// plant a git hook or an Obsidian plugin that runs on the owner's machine. The
/// rules are applied to the stored name, and any other spelling than a change of
/// case is refused, so one file is never reached by two names.
///
/// Compiled everywhere so its tests run on every platform; only Windows calls it.
#[cfg_attr(not(windows), allow(dead_code))]
fn stored_name_refusal(input: &str, typed: &str, stored: &str, top_level: bool) -> Option<VaultError> {
    if is_skipped(stored, top_level) {
        return Some(VaultError::Path(format!("\"{input}\" is in a directory the vault does not sync.")));
    }
    if is_hidden(stored) {
        return Some(VaultError::Path(format!("\"{input}\" is hidden, and hidden files are not part of the vault.")));
    }
    if crate::common::rules::fold_name(stored) != crate::common::rules::fold_name(typed) {
        return Some(VaultError::Path(PATH_NOT_VALID.to_string()));
    }
    None
}

/// The long name a Windows folder stores for the last component of `path`, which
/// may have been reached by its 8.3 alias (`FindFirstFileW`'s `cFileName`).
#[cfg(windows)]
fn windows_stored_name(path: &Path) -> io::Result<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW};
    // The `\\?\` form, so a path past MAX_PATH works as it does for std. The
    // root is absolute and has no `.` or `..` in it, which that form needs.
    let text = path.as_os_str().to_string_lossy().replace('/', "\\");
    let verbatim = if text.starts_with("\\\\?\\") {
        text
    } else if let Some(share) = text.strip_prefix("\\\\") {
        format!("\\\\?\\UNC\\{share}")
    } else {
        format!("\\\\?\\{text}")
    };
    let wide: Vec<u16> = std::ffi::OsStr::new(&verbatim).encode_wide().chain(Some(0)).collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call,
    // and `data` is plain data the call fills in. The handle is closed at once.
    let mut data: WIN32_FIND_DATAW = unsafe { std::mem::zeroed() };
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    unsafe { FindClose(handle) };
    let length = data.cFileName.iter().position(|&unit| unit == 0).unwrap_or(data.cFileName.len());
    Ok(String::from_utf16_lossy(&data.cFileName[..length]))
}

/// `rename`, retried on Windows while another program (an antivirus scanner, an
/// editor holding the file without delete sharing) blocks it for a moment.
/// Node gives up at once and answers 500 (vault.md §13 item 5).
fn rename_retrying(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        const ERROR_ACCESS_DENIED: i32 = 5;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        let mut tries = 1;
        loop {
            match fs::rename(from, to) {
                Err(error)
                    if tries < 5
                        && matches!(error.raw_os_error(), Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)) =>
                {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                other => return other,
            }
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(from, to)
    }
}

/// Makes what was just renamed in `folder` survive a power cut. A folder
/// cannot be synced on Windows, and a failure here changes nothing the caller
/// can act on: the rename itself has happened.
fn sync_folder(folder: &Path) {
    #[cfg(unix)]
    {
        if let Ok(handle) = File::open(folder) {
            let _ = handle.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = folder;
    }
}

/// A file to take the place of `old`, open to nobody `old` is closed to: a note
/// its owner alone could read must not become everyone's with the next save.
fn create_as(path: &Path, old: Option<&Metadata>) -> io::Result<File> {
    #[cfg(unix)]
    if let Some(old) = old {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt, fchown};
        let mut mode = old.permissions().mode() & 0o777;
        let file = fs::OpenOptions::new().write(true).create_new(true).mode(mode & 0o600).open(path)?;
        let new = file.metadata()?;
        // The group of a shared folder keeps its note, and so does its owner
        // when the server may give it back (root). Each alone: anyone may give a
        // file to a group of theirs, and only root to a user.
        if new.gid() != old.gid() && fchown(&file, None, Some(old.gid())).is_err() {
            // What the group could do was not meant for this other one.
            mode = (mode & 0o707) | ((mode & 0o007) << 3);
        }
        if new.uid() != old.uid() {
            let _ = fchown(&file, Some(old.uid()), None);
        }
        // Some disks know no modes.
        if new.permissions().mode() & 0o777 != mode {
            let _ = file.set_permissions(fs::Permissions::from_mode(mode));
        }
        return Ok(file);
    }
    #[cfg(not(unix))]
    let _ = old;
    File::create(path)
}

/// Whether two paths name one file: the same `(dev, ino)`, or on Windows the
/// same volume serial and file index. False when either cannot be looked at.
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
            _ => false,
        }
    }
    #[cfg(windows)]
    {
        match (windows_file_identity(a), windows_file_identity(b)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (a, b);
        false
    }
}

/// Whether the folder `path` is in holds an entry spelled exactly like its last
/// name. On a case-insensitive disk `A.md` is found when only `a.md` is there,
/// but the folder's listing shows the stored spelling, so this tells a second
/// name for one file (a hard link) from the same name in another case.
fn has_entry_named(path: &Path) -> bool {
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else { return false };
    match fs::read_dir(folder) {
        Ok(entries) => entries.filter_map(Result::ok).any(|entry| entry.file_name() == name),
        // Unknown: the safe answer is that the name is taken.
        Err(_) => true,
    }
}

/// A file's volume serial number and file index, which std does not expose on
/// Windows.
#[cfg(windows)]
fn windows_file_identity(path: &Path) -> io::Result<(u32, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        GetFileInformationByHandle,
    };
    // No access rights are needed to read a file's identity, so this opens
    // files other programs hold, and folders too (backup semantics).
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    // SAFETY: the structure is plain data that the call fills in, and the
    // handle stays open for the duration of the call.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((info.dwVolumeSerialNumber, (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)))
}

/// `locks` (VS:239): one async mutex per lock key, dropped when nobody holds it.
///
/// One table for the whole process, not one per store. Two accounts can have
/// folders inside one another, or one folder and a link to it: that is two
/// stores and one file, and with a table each, two devices saving it at the
/// same moment were both let through.
static LOCKS: LazyLock<Mutex<HashMap<String, Arc<AsyncMutex<()>>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// What a store keeps, shared with the blocking threads that do its file work.
struct Disk {
    root: PathBuf,
    before_change: Option<BeforeChange>,
    after_change: Option<BeforeChange>,
    /// `hashes` (VS:210): absolute lexical path to the last hash seen there.
    hashes: Mutex<HashMap<PathBuf, Remembered>>,
    /// Names that are not UTF-8, already logged once.
    logged_names: Mutex<HashSet<PathBuf>>,
    /// How many times `hash_for` has read a file, for the cache tests.
    #[cfg(test)]
    hash_reads: std::sync::atomic::AtomicUsize,
    /// Files the tests pretend cannot be read. The tests run as root, which
    /// reads a mode-000 file anyway.
    #[cfg(test)]
    unreadable: Mutex<HashSet<PathBuf>>,
}

/// A poisoned lock means another thread panicked while holding it. The maps
/// behind these locks hold nothing a half-finished update can corrupt, so the
/// store goes on with them.
fn unpoisoned<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Runs file work on a blocking thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, VaultError> + Send + 'static,
) -> Result<T, VaultError> {
    match tokio::task::spawn_blocking(work).await {
        Ok(result) => result,
        Err(error) => Err(VaultError::Internal(format!("the vault's file work stopped: {error}"))),
    }
}

impl Disk {
    fn note(&self, rel: &str, hash: &str) {
        if let Some(hook) = &self.before_change {
            hook(rel, hash);
        }
    }

    /// The change told to [`Self::note`] is on disk, or failed.
    fn landed(&self, rel: &str, hash: &str) {
        if let Some(hook) = &self.after_change {
            hook(rel, hash);
        }
    }

    fn remember(&self, absolute: &Path, info: &Metadata, hash: &str) {
        let remembered = Remembered { size: info.len(), mtime: Mtime::of(info), hash: hash.to_string() };
        unpoisoned(&self.hashes).insert(absolute.to_path_buf(), remembered);
    }

    fn forget(&self, absolute: &Path) {
        unpoisoned(&self.hashes).remove(absolute);
    }

    /// [`hash_with_stats`], through the tests' list of unreadable files.
    fn hash_file(&self, absolute: &Path) -> io::Result<(String, Metadata)> {
        #[cfg(test)]
        if unpoisoned(&self.unreadable).contains(absolute) {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        hash_with_stats(absolute)
    }

    /// `hashFor` (VS:237-253): the remembered hash when size and mtime say the
    /// file cannot have changed, else a fresh read. `None` when it cannot be read.
    fn hash_for(&self, absolute: &Path, info: &Metadata) -> Option<String> {
        if let Some(remembered) = unpoisoned(&self.hashes).get(absolute)
            && remembered.size == info.len()
            && remembered.mtime == Mtime::of(info)
        {
            return Some(remembered.hash.clone());
        }
        #[cfg(test)]
        self.hash_reads.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        match self.hash_file(absolute) {
            Ok((hash, read_info)) => {
                // Filed under the size and mtime of the bytes actually hashed, not
                // the `info` the listing stat-ed a moment earlier: a save in between
                // would otherwise pair one version's hash with another's size and mtime.
                self.remember(absolute, &read_info, &hash);
                Some(hash)
            }
            Err(_) => {
                self.forget(absolute);
                None
            }
        }
    }

    /// `resolvePath` (VS:269-301), vault.md §2.1. The first failing step wins.
    fn resolve_path(&self, input: &str) -> Result<ResolvedPath, VaultError> {
        // JavaScript's trim, not Rust's: they disagree about U+0085 and U+FEFF.
        // Only this test uses the trimmed text; " a.md" names a file whose name
        // starts with a space.
        if js_trim(input).is_empty() {
            return Err(VaultError::Path(PATH_REQUIRED.to_string()));
        }
        if input.contains('\0') {
            return Err(VaultError::Path(PATH_NOT_VALID.to_string()));
        }

        let mut cleaned = String::with_capacity(input.len());
        for c in input.chars() {
            let c = if c == '\\' { '/' } else { c };
            if c == '/' && cleaned.ends_with('/') {
                continue;
            }
            cleaned.push(c);
        }
        if cleaned.starts_with('/') {
            return Err(VaultError::Path(format!("\"{input}\" must be relative to the vault.")));
        }
        if cleaned.is_empty() || cleaned == "." {
            return Err(VaultError::Path(PATH_REQUIRED.to_string()));
        }
        let outside = || VaultError::Path(format!("\"{input}\" is outside the vault."));

        // On Windows `C:/x.md` names another drive's root and `C:x.md` a path on
        // that drive, and joining either onto the root would replace the root.
        // Node's win32 `resolve` lands outside the vault for both, so they are
        // refused as outside here. On Unix no component is a prefix or a root
        // after the cleaning above, and `C:x.md` is an ordinary name there.
        if Path::new(&cleaned).components().any(|c| matches!(c, Component::Prefix(_) | Component::RootDir)) {
            return Err(outside());
        }

        // `relative(root, resolve(root, cleaned))`, worked out on the names alone.
        // `..` climbs above the root and may come back down into it, as in
        // `../Notes/a.md` for a vault called Notes, which Node accepts.
        let root_names: Vec<&std::ffi::OsStr> = self
            .root
            .components()
            .filter_map(|c| match c {
                Component::Normal(name) => Some(name),
                _ => None,
            })
            .collect();
        let mut names: Vec<&std::ffi::OsStr> = root_names.clone();
        for segment in cleaned.split('/') {
            match segment {
                "" | "." => {}
                // Never above the filesystem's root, which is what Node does.
                ".." => {
                    names.pop();
                }
                name => names.push(std::ffi::OsStr::new(name)),
            }
        }
        if names.len() <= root_names.len() || names[..root_names.len()] != root_names[..] {
            return Err(outside());
        }
        // Everything past the root came from the input, so it is valid UTF-8.
        let inside: Vec<&str> =
            names[root_names.len()..].iter().map(|name| name.to_str().unwrap_or("\u{FFFD}")).collect();
        let relative = inside.join("/");
        // A string test, as in Node: a top-level `..foo.md` is "outside", not hidden.
        if relative.starts_with("..") {
            return Err(outside());
        }

        for (index, segment) in inside.iter().enumerate() {
            if is_skipped(segment, index == 0) {
                return Err(VaultError::Path(format!("\"{input}\" is in a directory the vault does not sync.")));
            }
            if is_hidden(segment) {
                return Err(VaultError::Path(format!(
                    "\"{input}\" is hidden, and hidden files are not part of the vault."
                )));
            }
            if cfg!(windows) && windows_refuses(segment) {
                return Err(VaultError::Path(PATH_NOT_VALID.to_string()));
            }
        }

        let mut absolute = self.root.clone();
        for segment in &inside {
            absolute.push(segment);
        }
        Ok(ResolvedPath { relative, absolute })
    }

    /// `realRootPath` (VS:391-407), blocking. Asked every time, since the answer
    /// changes: remembered, a folder that had gone was still said to be there,
    /// and one moved away with a link left in its place kept its old locks.
    fn real_root(&self) -> Result<PathBuf, VaultError> {
        #[cfg(test)]
        crate::feed::tests::wait_for_the_drive(&self.root);
        match fs::canonicalize(&self.root) {
            Ok(real) => Ok(real),
            Err(error) => match error.kind() {
                io::ErrorKind::NotADirectory => Err(VaultError::Unreachable(ROOT_NOT_A_FOLDER.to_string())),
                io::ErrorKind::NotFound => Err(VaultError::Unreachable(ROOT_MISSING.to_string())),
                _ => Err(internal("find the real path of", &self.root, error)),
            },
        }
    }

    /// The link check of `resolveOnDisk` (VS:342-364), blocking.
    ///
    /// Node compares the deepest existing ancestor's realpath with its lexical
    /// path re-rooted at the real root. That string comparison takes a
    /// wrong-case or differently normalised spelling on a case-insensitive disk
    /// for a link. So this walks down from the root instead, `lstat`ing each
    /// name, refuses at the first link (on Windows, any name-surrogate reparse
    /// point, junctions included, which is what std calls a symlink there), and
    /// stops at the first name that is not there (vault.md §13 item 2). On a
    /// case-sensitive disk the two give the same answers, except that a symlink
    /// loop is refused as a link rather than failing with a 500. The root itself
    /// may be a link.
    ///
    /// On Windows each name that is there is also checked as the disk stores it
    /// ([`stored_name_refusal`]), so an 8.3 alias such as `GIT~1` cannot reach
    /// `.git`.
    fn check_links(&self, input: &str, entry: &ResolvedPath) -> Result<(), VaultError> {
        let mut probe = self.root.clone();
        for (index, segment) in entry.relative.split('/').enumerate() {
            let _ = index; // Only the Windows check below reads it.
            probe.push(segment);
            match fs::symlink_metadata(&probe) {
                Ok(info) if info.file_type().is_symlink() => {
                    // A link to nothing leads nowhere, so it is judged as a name
                    // that is not there, which is what Node's realpath makes of
                    // it: a read or delete finds nothing (404) and a save renames
                    // onto the link itself, never its target.
                    match fs::metadata(&probe) {
                        Err(error)
                            if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) =>
                        {
                            return Ok(());
                        }
                        _ => {
                            return Err(VaultError::Path(format!(
                                "\"{input}\" goes through a link, and the vault does not follow links."
                            )));
                        }
                    }
                }
                Ok(_) => {
                    #[cfg(windows)]
                    {
                        let stored = windows_stored_name(&probe)
                            .map_err(|error| internal("find the stored name of", &probe, error))?;
                        if let Some(refusal) = stored_name_refusal(input, segment, &stored, index == 0) {
                            return Err(refusal);
                        }
                    }
                }
                Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {
                    return Ok(());
                }
                Err(error) if is_too_long(&error) => return Err(too_long()),
                Err(error) => return Err(internal("look at", &probe, error)),
            }
        }
        Ok(())
    }

    /// `stat(…).catch(() => null)`, except that a name too long for the disk is
    /// said so. Node finds that out in `resolveOnDisk`'s realpath; the walk above
    /// stops at the first missing folder, so a long name under it surfaces here.
    fn stat_or_absent(&self, absolute: &Path) -> Result<Option<Metadata>, VaultError> {
        match fs::metadata(absolute) {
            Ok(info) => Ok(Some(info)),
            Err(error) if is_too_long(&error) => Err(too_long()),
            Err(_) => Ok(None),
        }
    }

    /// `list` (VS:402-478), blocking.
    fn list(&self) -> Result<Vec<VaultEntry>, VaultError> {
        #[cfg(test)]
        crate::feed::tests::wait_for_the_drive(&self.root);
        // The root is read directly, so a symlinked root is followed. Any failure
        // is a 503: "I cannot see your notes" must never read as "you have none".
        let top = fs::read_dir(&self.root).map_err(|error| {
            VaultError::Unreachable(
                if error.kind() == io::ErrorKind::NotADirectory { ROOT_NOT_A_FOLDER } else { ROOT_MISSING }.to_string(),
            )
        })?;
        let mut entries = Vec::new();
        // A stack rather than recursion, so a very deep tree cannot exhaust the
        // thread's stack. The order of the walk does not matter: the result is sorted.
        let mut pending = vec![(top, self.root.clone(), String::new(), true)];
        while let Some((contents, folder, prefix, is_root)) = pending.pop() {
            for item in contents {
                // An entry that cannot be read mid-walk is not in this listing.
                let Ok(item) = item else { continue };
                let raw_name = item.file_name();
                let Some(name) = raw_name.to_str() else {
                    self.log_unreadable_name(&folder.join(&raw_name));
                    continue;
                };
                if is_hidden(name) || is_skipped(name, is_root) {
                    continue;
                }
                let child = folder.join(name);
                let child_path = if prefix.is_empty() { name.to_string() } else { format!("{prefix}/{name}") };
                // The entry's own type: a link is neither a folder nor a file here.
                let Ok(kind) = item.file_type() else { continue };
                if kind.is_dir() {
                    // A folder that went away or cannot be read is silently left out.
                    if let Ok(contents) = fs::read_dir(&child) {
                        pending.push((contents, child, child_path, false));
                    }
                    continue;
                }
                if !kind.is_file() {
                    continue;
                }
                let Ok(info) = fs::metadata(&child) else { continue };
                let mtime = Mtime::of(&info).millis();
                let is_markdown = is_markdown_name(name);
                let hash = if is_markdown {
                    // Notes are read and content-hashed (through the cache).
                    match self.hash_for(&child, &info) {
                        Some(hash) => hash,
                        None => continue,
                    }
                } else {
                    // Attachments are never read for a listing: size and mtime
                    // identify a change well enough, and cost nothing.
                    attachment_listing_hash(&info)
                };
                entries.push(VaultEntry { path: child_path, size: info.len(), mtime, hash, is_markdown });
            }
        }
        entries.sort_by(|a, b| locale_compare(&a.path, &b.path));
        Ok(entries)
    }

    /// Node would list a name that is not UTF-8 with U+FFFD in it, a path that
    /// then 404s on every read. It is left out instead, and said once
    /// (vault.md §13 item 6).
    fn log_unreadable_name(&self, path: &Path) {
        if unpoisoned(&self.logged_names).insert(path.to_path_buf()) {
            eprintln!("SpaceLink: leaving out {}, whose name is not valid UTF-8.", path.display());
        }
    }

    /// [`VaultStore::check_root`], blocking.
    fn check_root(&self) -> Result<(), VaultError> {
        match fs::metadata(self.real_root()?) {
            Ok(info) if !info.is_dir() => Err(VaultError::Unreachable(ROOT_NOT_A_FOLDER.to_string())),
            Ok(_) => Ok(()),
            Err(_) => Err(VaultError::Unreachable(ROOT_MISSING.to_string())),
        }
    }

    /// `checkRootAfter(error)`: says so when a change found something missing
    /// because the vault's own folder went away after it had been seen.
    fn check_root_after(&self, error: &io::Error) -> Result<(), VaultError> {
        if error.kind() == io::ErrorKind::NotFound { self.check_root() } else { Ok(()) }
    }

    /// `makeFolderFor` (VS:637-646): makes the folder `absolute` lives in, and
    /// those above it, but never the vault's own. That one was there a moment
    /// ago; made anew after it had been moved away or its drive had gone, it was
    /// an empty vault that took every save from then on.
    fn make_folder_for(&self, absolute: &Path, rel: &str) -> Result<(), VaultError> {
        let Some(folder) = absolute.parent() else { return Ok(()) };
        let Err(error) = self.make_folder(folder) else { return Ok(()) };
        self.check_root_after(&error)?;
        match error.kind() {
            io::ErrorKind::AlreadyExists | io::ErrorKind::NotADirectory => Err(cannot_be_created(rel)),
            _ => Err(refuse("make the folder", folder, error, rel)),
        }
    }

    /// `makeFolder(path, root)`: `mkdir -p`, as far up as the vault's own folder.
    fn make_folder(&self, folder: &Path) -> io::Result<()> {
        if folder == self.root {
            return fs::metadata(folder).map(drop);
        }
        let mut made = fs::create_dir(folder);
        if let Err(error) = &made
            && error.kind() == io::ErrorKind::NotFound
            && let Some(above) = folder.parent()
        {
            self.make_folder(above)?;
            made = fs::create_dir(folder);
        }
        match made {
            Err(_) if folder.is_dir() => Ok(()),
            made => made,
        }
    }

    /// `writeNow` (VS:579-628), blocking, holding the lock on `entry.absolute`.
    fn write_now(&self, entry: &ResolvedPath, body: &[u8], expected: Option<&str>) -> Result<WriteOutcome, VaultError> {
        let (absolute, rel) = (&entry.absolute, entry.relative.as_str());
        let target = self.stat_or_absent(absolute)?;
        if let Some(target) = &target
            && !target.is_file()
        {
            return Err(is_a_folder(rel));
        }
        // Whether something is there is the stat's answer, not the read's. A note
        // the server cannot read (locked by another program, permissions, too
        // large) is still there: Node took it for absent (vault.md §12 quirk 3),
        // so `If-Match: *`, whose whole point is never to replace anything,
        // replaced it, and so did `If-Match: ""` (§13 item 7).
        let (existing, unreadable) = match self.hash_file(absolute) {
            Ok(found) => (Some(found), false),
            Err(error) => (None, target.is_some() && error.kind() != io::ErrorKind::NotFound),
        };
        let current = existing.as_ref().map(|(hash, _)| hash.clone()).unwrap_or_default();
        let incoming = sha256_hex(body);

        // Same content: answered before the precondition. A save whose 200 was lost
        // is retried with the same body, and by then the file holds exactly that
        // body; refusing it would make the device write a conflict copy of its own
        // text. Nothing on disk is touched, so the mtime stays.
        if let Some((_, info)) = &existing
            && current == incoming
        {
            self.remember(absolute, info, &current);
            return Ok(WriteOutcome {
                path: rel.to_string(),
                hash: current,
                mtime: Mtime::of(info).millis(),
                changed: false,
            });
        }

        match expected {
            Some("*") if existing.is_some() || unreadable => return Err(conflict(ALREADY_EXISTS, &current)),
            Some("*") | None => {}
            // A precondition about bytes that cannot be read cannot be shown to
            // hold, so it does not.
            Some(_) if unreadable => return Err(conflict(CHANGED, &current)),
            Some(expected) if current != expected => return Err(conflict(CHANGED, &current)),
            Some(_) => {}
        }

        self.make_folder_for(absolute, rel)?;
        let folder = absolute.parent().unwrap_or(&self.root);
        let temporary = folder.join(format!("{TEMP_PREFIX}{}", uuid_v4()));
        let replaced = (|| {
            let mut file = create_as(&temporary, target.as_ref())?;
            file.write_all(body)?;
            // Node does not sync, and a power cut can then leave an empty note under
            // the real name (vault.md §13 item 1). The bytes reach the disk first.
            file.sync_all()?;
            drop(file);
            self.note(rel, &incoming);
            let moved = rename_retrying(&temporary, absolute);
            self.landed(rel, &incoming);
            moved
        })();
        if let Err(error) = replaced {
            let _ = fs::remove_file(&temporary);
            // Another device turning this path into a folder, or one of its folders
            // into a file, between the checks above and here.
            self.check_root_after(&error)?;
            return Err(refuse("save", absolute, error, rel));
        }
        sync_folder(folder);

        let info = fs::metadata(absolute).map_err(|error| internal("look at the saved file", absolute, error))?;
        self.remember(absolute, &info, &incoming);
        Ok(WriteOutcome { path: rel.to_string(), hash: incoming, mtime: Mtime::of(&info).millis(), changed: true })
    }

    /// `remove` once it holds the file (VS:664-678), blocking.
    fn remove_now(&self, entry: &ResolvedPath, expected: Option<&str>) -> Result<RemoveOutcome, VaultError> {
        let (absolute, rel) = (&entry.absolute, entry.relative.as_str());
        let Some(info) = self.stat_or_absent(absolute)? else { return Err(not_in_vault(rel)) };
        if !info.is_file() {
            return Err(is_a_folder(rel));
        }
        // A delete leaves nothing behind, no conflict copy and no trash, so a device
        // that has not seen another device's save is refused rather than destroy it.
        if let Some(expected) = expected
            && expected != "*"
        {
            // A note that is there but cannot be read cannot be shown to be the
            // one the device saw, so it is kept. Node answered 404 for it, as if
            // it were not there at all (§13 item 7).
            let Ok((current, _)) = self.hash_file(absolute) else { return Err(conflict(CHANGED, "")) };
            if current != expected {
                return Err(conflict(CHANGED, &current));
            }
        }
        self.note(rel, "");
        let removed = fs::remove_file(absolute);
        self.landed(rel, "");
        match removed {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(internal("delete", absolute, error)),
        }
        self.forget(absolute);
        Ok(RemoveOutcome { path: rel.to_string() })
    }

    /// `rename` once it holds both files (VS:690-712), blocking.
    fn rename_now(&self, source: &ResolvedPath, target: &ResolvedPath) -> Result<RenameOutcome, VaultError> {
        let Some(info) = self.stat_or_absent(&source.absolute)? else {
            return Err(not_in_vault(&source.relative));
        };
        if !info.is_file() {
            return Err(is_a_folder(&source.relative));
        }
        if self.stat_or_absent(&target.absolute)?.is_some() {
            // On a case-insensitive disk `A.md` finds `a.md` itself. A rename that
            // only changes case is then let through, and the disk stores the new
            // spelling; Node refuses it (vault.md §13 item 4). Hard links to one
            // file under two different names are still a clash.
            let case_only = source.relative != target.relative
                && source.relative.to_lowercase() == target.relative.to_lowercase()
                && same_file(&source.absolute, &target.absolute)
                && !has_entry_named(&target.absolute);
            if !case_only {
                return Err(conflict(&format!("\"{}\" already exists.", target.relative), ""));
            }
        }
        self.make_folder_for(&target.absolute, &target.relative)?;
        // Known before the move, so the watcher can be told what the new name will
        // hold before it can see it.
        let hash = if too_big_to_read(&source.relative, &info) {
            attachment_listing_hash(&info) // a rename keeps the mtime
        } else {
            self.hash_for(&source.absolute, &info).unwrap_or_default()
        };
        self.note(&source.relative, "");
        self.note(&target.relative, &hash);
        let moved = rename_retrying(&source.absolute, &target.absolute);
        self.landed(&source.relative, "");
        self.landed(&target.relative, &hash);
        if let Err(error) = moved {
            self.check_root_after(&error)?;
            return Err(refuse("rename", &source.absolute, error, &target.relative));
        }
        if let Some(folder) = target.absolute.parent() {
            sync_folder(folder);
        }
        // The hash travels with the bytes; only the key it is filed under changes.
        {
            let mut hashes = unpoisoned(&self.hashes);
            if let Some(moved) = hashes.remove(&source.absolute) {
                hashes.insert(target.absolute.clone(), moved);
            }
        }
        Ok(RenameOutcome { hash, from: source.relative.clone(), to: target.relative.clone() })
    }
}

/// The per-file locks one operation holds (vault.md §10). Dropping it releases
/// them and takes each key out of the table when nobody else wants it.
struct FileLocks {
    held: Vec<(String, OwnedMutexGuard<()>)>,
}

impl Drop for FileLocks {
    fn drop(&mut self) {
        for (key, guard) in self.held.drain(..).rev() {
            let mutex = Arc::clone(OwnedMutexGuard::mutex(&guard));
            drop(guard);
            let mut table = unpoisoned(&LOCKS);
            // Two references are the table's and this one: nobody is waiting.
            if Arc::strong_count(&mutex) == 2 && table.get(&key).is_some_and(|entry| Arc::ptr_eq(entry, &mutex)) {
                table.remove(&key);
            }
        }
    }
}

/// One vault folder's files. One store per folder, owned by that folder's
/// [`crate::feed::VaultContext`]. `Send + Sync`; share it by reference.
pub struct VaultStore {
    disk: Arc<Disk>,
}

impl VaultStore {
    /// A store for `root`, which must already be absolute and lexically resolved.
    /// Nothing is touched on disk.
    pub fn new(root: PathBuf, before_change: Option<BeforeChange>) -> Self {
        VaultStore::with_hooks(root, before_change, None)
    }

    /// [`Self::new`], with a second hook told the same as the first once that
    /// change has landed, or has failed to: from then on, what the disk holds
    /// instead is newer than it.
    pub fn with_hooks(root: PathBuf, before_change: Option<BeforeChange>, after_change: Option<BeforeChange>) -> Self {
        VaultStore {
            disk: Arc::new(Disk {
                root,
                before_change,
                after_change,
                hashes: Mutex::new(HashMap::new()),
                logged_names: Mutex::new(HashSet::new()),
                #[cfg(test)]
                hash_reads: std::sync::atomic::AtomicUsize::new(0),
                #[cfg(test)]
                unreadable: Mutex::new(HashSet::new()),
            }),
        }
    }

    /// The root as given (lexical, not the realpath).
    pub fn root(&self) -> &Path {
        &self.disk.root
    }

    /// `ensureRoot`: `mkdir -p` the root. Called once at start-up; an error stops
    /// the server (cli.md §6 step 8).
    pub async fn ensure_root(&self) -> io::Result<()> {
        let root = self.disk.root.clone();
        match tokio::task::spawn_blocking(move || fs::create_dir_all(root)).await {
            Ok(result) => result,
            Err(error) => Err(io::Error::other(error)),
        }
    }

    /// `resolvePath`: validation only, never the disk (vault.md §2.1). Windows
    /// refusals of §13 item 3 included.
    pub fn resolve_path(&self, input: &str) -> Result<ResolvedPath, VaultError> {
        self.disk.resolve_path(input)
    }

    /// `resolveOnDisk`: [`Self::resolve_path`], then the link check (vault.md
    /// §2.2, with the component walk of §13 item 2).
    pub async fn resolve_on_disk(&self, input: &str) -> Result<ResolvedPath, VaultError> {
        self.resolve_to_change(input).await.map(|(entry, _)| entry)
    }

    /// [`Self::resolve_on_disk`], and where the file is, or would be, whatever
    /// path the vault goes by: what its lock is kept under.
    async fn resolve_to_change(&self, input: &str) -> Result<(ResolvedPath, PathBuf), VaultError> {
        // Validation errors come first, before any disk access.
        let entry = self.disk.resolve_path(input)?;
        let disk = Arc::clone(&self.disk);
        let input = input.to_string();
        blocking(move || {
            let mut real = disk.real_root()?;
            disk.check_links(&input, &entry)?;
            real.extend(entry.relative.split('/'));
            Ok((entry, real))
        })
        .await
    }

    /// `realRootPath`: the root's realpath as it is now (vault.md §2.4). 503
    /// when the root is missing.
    pub async fn real_root(&self) -> Result<PathBuf, VaultError> {
        let disk = Arc::clone(&self.disk);
        blocking(move || disk.real_root()).await
    }

    /// Whether the root is there now, and a folder: the same 503 as
    /// [`Self::list`] when not. `GET /api/vault` asks, so a device about to pair
    /// is told what it would find out from its first listing.
    pub async fn check_root(&self) -> Result<(), VaultError> {
        let disk = Arc::clone(&self.disk);
        blocking(move || disk.check_root()).await
    }

    /// `vaultId` (http.md §6.5): which folder this vault is, whatever address
    /// or sign-in it is reached by: its inode and the time it was made, hashed.
    /// `None` where the disk keeps no such time, since a new folder there could
    /// have the old one's inode.
    pub async fn id(&self) -> Option<String> {
        let root = self.root().to_path_buf();
        tokio::task::spawn_blocking(move || {
            let meta = fs::metadata(&root).ok()?;
            let (_, ino) = crate::feed::file_id(&root, &meta, true);
            let born = meta.created().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
            (ino != 0 && born != 0).then(|| sha256_hex(format!("{ino}:{born}").as_bytes()))
        })
        .await
        .ok()
        .flatten()
    }

    /// `list`: every synced file, hashed (vault.md §3). 503 when the root cannot
    /// be read.
    pub async fn list(&self) -> Result<Vec<VaultEntry>, VaultError> {
        let disk = Arc::clone(&self.disk);
        blocking(move || disk.list()).await
    }

    /// `read`: `GET /api/file` (vault.md §5). Updates the hash cache.
    pub async fn read(&self, input: &str) -> Result<FileContents, VaultError> {
        let entry = self.resolve_on_disk(input).await?;
        let disk = Arc::clone(&self.disk);
        blocking(move || match read_with_stats(&entry.absolute) {
            Ok((body, info)) => {
                let hash = sha256_hex(&body);
                disk.remember(&entry.absolute, &info, &hash);
                Ok(FileContents {
                    relative: entry.relative,
                    body: Bytes::from(body),
                    hash,
                    mtime: Mtime::of(&info).millis(),
                })
            }
            Err(error) if is_too_long(&error) => Err(too_long()),
            // Missing, a folder, unreadable: all "not in the vault".
            Err(_) => Err(not_in_vault(&entry.relative)),
        })
        .await
    }

    /// One note for the bundle (vault.md §4.2): `entry` comes from the listing the
    /// bundle was started with. `None` when the note cannot be read now (it is
    /// then left out silently). Updates the hash cache.
    ///
    /// The path is resolved lexically only, as in Node. A listed name that does
    /// not resolve (a Linux name holding `\` and `..`, vault.md §12 quirk 7) is
    /// left out too; Node would end the bundle there instead.
    pub async fn read_bundle_note(&self, entry: &VaultEntry) -> Option<BundleNote> {
        let resolved = self.disk.resolve_path(&entry.path).ok()?;
        let disk = Arc::clone(&self.disk);
        let path = entry.path.clone();
        blocking(move || {
            let Ok((body, info)) = read_with_stats(&resolved.absolute) else {
                // Gone since the listing: the change feed tells every device.
                return Ok(None);
            };
            // The hash of the bytes just read, not the listing's, so a note saved
            // while the bundle is under way goes out with the hash of its text.
            let hash = sha256_hex(&body);
            disk.remember(&resolved.absolute, &info, &hash);
            let text = String::from_utf8_lossy(&body).into_owned();
            Ok(Some(BundleNote { path, mtime: Mtime::of(&info).millis(), hash, text }))
        })
        .await
        .ok()
        .flatten()
    }

    /// `write`: `PUT /api/file` (vault.md §6). `expected` is the `If-Match` value
    /// after `ifMatchOf` (one quote stripped from each end), or `None` when the
    /// header was absent.
    pub async fn write(&self, input: &str, body: Bytes, expected: Option<&str>) -> Result<WriteOutcome, VaultError> {
        let (entry, real) = self.resolve_to_change(input).await?;
        let locks = lock_files(&[&real]).await;
        let disk = Arc::clone(&self.disk);
        let expected = expected.map(str::to_string);
        // The locks travel with the work, so they are held until the disk is done
        // even if the request that asked for it goes away first.
        blocking(move || {
            let _locks = locks;
            disk.write_now(&entry, &body, expected.as_deref())
        })
        .await
    }

    /// `remove`: `DELETE /api/file` (vault.md §8), with the same `expected` as
    /// [`Self::write`].
    pub async fn remove(&self, input: &str, expected: Option<&str>) -> Result<RemoveOutcome, VaultError> {
        let (entry, real) = self.resolve_to_change(input).await?;
        let locks = lock_files(&[&real]).await;
        let disk = Arc::clone(&self.disk);
        let expected = expected.map(str::to_string);
        blocking(move || {
            let _locks = locks;
            disk.remove_now(&entry, expected.as_deref())
        })
        .await
    }

    /// `rename`: `POST /api/rename` (vault.md §9). `from` and `to` are already
    /// coerced to strings by the route.
    pub async fn rename(&self, from: &str, to: &str) -> Result<RenameOutcome, VaultError> {
        // In that order, so a bad source is reported first.
        let (source, source_real) = self.resolve_to_change(from).await?;
        let (target, target_real) = self.resolve_to_change(to).await?;
        let locks = lock_files(&[&source_real, &target_real]).await;
        let disk = Arc::clone(&self.disk);
        blocking(move || {
            let _locks = locks;
            disk.rename_now(&source, &target)
        })
        .await
    }
}

/// `serialized(keys, …)` (VS:378-391): waits until everything earlier on any
/// of these files is done, and holds them until the returned value is dropped.
/// `paths` are real paths, so that every way to a file waits for the same lock.
///
/// The keys are lowercased, so `a.md` and `A.md` serialise even on a
/// case-insensitive disk, where they are one file. On a case-sensitive one
/// that only makes two files wait for each other now and then, which is
/// harmless. They are taken in sorted order, which keeps two renames over the
/// same pair from deadlocking, as the sort in Node does.
async fn lock_files(paths: &[&Path]) -> FileLocks {
    // One key for every spelling the disk may take for one file: letter
    // case (APFS, NTFS) and composed or decomposed accents (APFS). Two
    // files that differ only so on a disk that tells them apart share a
    // lock, which costs nothing but a moment's wait.
    let nfc = icu_normalizer::ComposingNormalizerBorrowed::new_nfc();
    let mut keys: Vec<String> = paths.iter().map(|path| nfc.normalize(&path_text(path)).to_lowercase()).collect();
    keys.sort();
    keys.dedup();
    let mut locks = FileLocks { held: Vec::with_capacity(keys.len()) };
    for key in keys {
        let mutex = Arc::clone(unpoisoned(&LOCKS).entry(key.clone()).or_default());
        let guard = mutex.lock_owned().await;
        locks.held.push((key, guard));
    }
    locks
}

/// The name a vault goes by: the last segment of its resolved root, or `vault`
/// when there is none (`basename(root) || 'vault'`). `GET /api/vault` and
/// `GET /api/auth/me` answer with it.
pub fn vault_name(root: &Path) -> String {
    match root.file_name() {
        Some(name) if !name.is_empty() => name.to_string_lossy().into_owned(),
        _ => "vault".to_string(),
    }
}

#[cfg(test)]
mod tests;
