//! The folder bookkeeping behind a vault's watch: Node's `watchEachFolder`
//! (feed.md §3.3), kept apart from the platform's watch so it can be tested
//! with a fake one.
//!
//! A plain watch on a folder reports what appears, changes or goes inside it,
//! and nothing about what a folder takes with it when it goes. So the tree keeps
//! the names of the files seen in every folder, announces each of them when the
//! folder goes, and walks a folder that appears, announcing what it holds. The
//! same bookkeeping runs on top of a recursive watch too (feed.md §8, fix 2):
//! there the platform's watch already covers every folder, and only the file
//! sets and the walks are the tree's.
//!
//! Everything here is synchronous and uses `std::fs`. The watch task moves the
//! tree onto a blocking thread for each batch of reports and takes it back with
//! what came out: the paths to announce, what to say on stderr, and whether the
//! vault's own folder went or the watch failed.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs::{self, Metadata};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use tokio_util::sync::CancellationToken;

use super::ECHO_WINDOW_MS;
use crate::common::rules::{is_hidden, is_skipped};
use crate::common::util::{now_ms, path_text};

/// Which folder a path leads to, as the disk tells it (`folderIdentity`,
/// IX:1216). The device and inode name a folder while it exists; a folder made
/// the moment another was deleted can be given the same inode, so its birth
/// time is part of it too, where the filesystem keeps one. Where it keeps none
/// (`born` is `None` on both sides), a folder deleted and made again under the
/// same inode cannot be told from the one before, as in Node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Identity {
    dev: u64,
    ino: u64,
    born: Option<SystemTime>,
}

impl Identity {
    /// The identity of what `meta` describes. `follow` says whether `meta` came
    /// from `stat` (true) or `lstat` (false); only Windows needs to know, since
    /// it has to open the path again to learn the volume and file index.
    pub(super) fn of(path: &Path, meta: &Metadata, follow: bool) -> Identity {
        let (dev, ino) = file_id(path, meta, follow);
        Identity { dev, ino, born: meta.created().ok() }
    }

    /// Whether the disk named the file at all: Windows gives zeros for a
    /// folder it could not open, and two such are not one folder.
    pub(super) fn known(&self) -> bool {
        self.dev != 0 || self.ino != 0
    }
}

#[cfg(unix)]
pub(crate) fn file_id(_path: &Path, meta: &Metadata, _follow: bool) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

/// Node reports the volume serial number as `dev` and the 64-bit file index as
/// `ino` on Windows. Stable Rust has no accessor for either, so the folder is
/// opened (as a folder, without following a link unless `follow`) and asked.
/// A folder that cannot be opened gets zeros, which only means a replacement
/// is noticed by its birth time alone.
#[cfg(windows)]
pub(crate) fn file_id(path: &Path, _meta: &Metadata, follow: bool) -> (u64, u64) {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        GetFileInformationByHandle,
    };
    // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE: looking must never
    // stop anyone else from renaming or deleting the folder.
    const SHARE_ALL: u32 = 0x1 | 0x2 | 0x4;
    let mut flags = FILE_FLAG_BACKUP_SEMANTICS;
    if !follow {
        flags |= FILE_FLAG_OPEN_REPARSE_POINT;
    }
    let Ok(file) = fs::OpenOptions::new().access_mode(0).share_mode(SHARE_ALL).custom_flags(flags).open(path) else {
        return (0, 0);
    };
    // SAFETY: the handle is open for the length of the call, and `info` is a
    // plain struct the call fills in.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) };
    if ok == 0 {
        return (0, 0);
    }
    (u64::from(info.dwVolumeSerialNumber), (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow))
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn file_id(_path: &Path, _meta: &Metadata, _follow: bool) -> (u64, u64) {
    (0, 0)
}

/// Why a folder could not be watched. Node tells these apart by `error.code`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum WatchFailure {
    /// ENOENT: gone before it could be watched. Nothing to say about it.
    Missing,
    /// ENOTDIR: not a folder (any more). Nothing to say about it either.
    NotFolder,
    /// ENOSPC from inotify: the system's watch limit.
    TooMany,
    /// Anything else, by its error code where there is one (`EACCES`), or else
    /// by its message.
    Other(String),
}

impl WatchFailure {
    pub(super) fn from_io(error: &io::Error) -> WatchFailure {
        match error.kind() {
            io::ErrorKind::NotFound => return WatchFailure::Missing,
            io::ErrorKind::NotADirectory => return WatchFailure::NotFolder,
            _ => {}
        }
        match error_code(error) {
            Some("ENOENT") => WatchFailure::Missing,
            Some("ENOTDIR") => WatchFailure::NotFolder,
            Some("ENOSPC") => WatchFailure::TooMany,
            Some(code) => WatchFailure::Other(code.to_string()),
            None => WatchFailure::Other(error.to_string()),
        }
    }

    /// What Node puts in its messages: the code, or the message.
    pub(super) fn describe(&self) -> String {
        match self {
            WatchFailure::Missing => "ENOENT".to_string(),
            WatchFailure::NotFolder => "ENOTDIR".to_string(),
            WatchFailure::TooMany => "ENOSPC".to_string(),
            WatchFailure::Other(text) => text.clone(),
        }
    }
}

/// The `error.code` Node would give an I/O error, for the codes a watch is
/// likely to meet. Only these few are named; anything else is described by its
/// message, as Node's `error?.code ?? error?.message` would for an error with
/// no code.
pub(super) fn error_code(error: &io::Error) -> Option<&'static str> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    if let Some(errno) = error.raw_os_error() {
        let name = match errno {
            1 => Some("EPERM"),
            2 => Some("ENOENT"),
            5 => Some("EIO"),
            12 => Some("ENOMEM"),
            13 => Some("EACCES"),
            20 => Some("ENOTDIR"),
            22 => Some("EINVAL"),
            23 => Some("ENFILE"),
            24 => Some("EMFILE"),
            28 => Some("ENOSPC"),
            36 => Some("ENAMETOOLONG"),
            40 => Some("ELOOP"),
            _ => None,
        };
        if name.is_some() {
            return name;
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(errno) = error.raw_os_error() {
        let name = match errno {
            1 => Some("EPERM"),
            2 => Some("ENOENT"),
            5 => Some("EIO"),
            12 => Some("ENOMEM"),
            13 => Some("EACCES"),
            20 => Some("ENOTDIR"),
            22 => Some("EINVAL"),
            23 => Some("ENFILE"),
            24 => Some("EMFILE"),
            28 => Some("ENOSPC"),
            62 => Some("ELOOP"),
            63 => Some("ENAMETOOLONG"),
            _ => None,
        };
        if name.is_some() {
            return name;
        }
    }
    match error.kind() {
        io::ErrorKind::NotFound => Some("ENOENT"),
        io::ErrorKind::NotADirectory => Some("ENOTDIR"),
        // libuv maps Windows' ERROR_ACCESS_DENIED to EPERM.
        io::ErrorKind::PermissionDenied => Some(if cfg!(windows) { "EPERM" } else { "EACCES" }),
        io::ErrorKind::StorageFull => Some("ENOSPC"),
        io::ErrorKind::OutOfMemory => Some("ENOMEM"),
        io::ErrorKind::InvalidInput => Some("EINVAL"),
        _ => None,
    }
}

/// The platform's watch, as the tree uses it: one call per folder. A recursive
/// watch takes the root's call and ignores the rest.
pub(super) trait Native: Send {
    /// Starts watching `folder`. Every report from this watch carries `tag`.
    /// `is_root` says whether this is the vault's own folder, the one place a
    /// link is followed (the vault's path may be a link to where the notes are).
    fn watch(&mut self, folder: &Path, tag: u64, is_root: bool) -> Result<(), WatchFailure>;
    /// Stops watching `folder`. A watch the platform has already dropped (its
    /// folder deleted) is not an error.
    fn unwatch(&mut self, folder: &Path);
}

/// One thing the platform's watch said.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Report {
    /// Something happened at `path` (absolute, as the platform spells it).
    /// `tag` names the watch that saw it, when the platform says; `renamed`
    /// says that it was moved, away or to there.
    Path { tag: Option<u64>, path: PathBuf, renamed: bool },
    /// The platform dropped events (inotify's queue overflowed).
    Overflow,
    /// A watch failed.
    Failed { tag: Option<u64>, failure: WatchFailure },
}

/// What the tree has to tell its owner after a call.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Output {
    /// Paths to announce, relative to the root and `/`-separated, in order.
    pub changes: Vec<String>,
    /// Those of them that no report named: a walk found them in a folder that
    /// appeared. What happened before may still wait to be reported.
    pub found: HashSet<String>,
    /// Lines for stderr, without the `SpaceLink: ` prefix's newline.
    pub said: Vec<String>,
    /// The vault's own folder went, or is no longer the one being watched: the
    /// owner takes the whole watch again (Node's `gone`).
    pub gone: bool,
    /// The watch failed (Node's `error`): the owner says so, lets go of it and
    /// takes it again later.
    pub failed: Option<String>,
    /// The system dropped some reports: the owner ends the folder's change
    /// streams, so every device reconnects and catches up from a listing.
    pub missed: bool,
}

/// One watched folder: which folder it is on disk, its watch's tag, and the
/// names of the files seen in it, attachments included.
#[derive(Debug)]
struct Watched {
    tag: u64,
    identity: Identity,
    files: BTreeSet<OsString>,
}

/// The bookkeeping of one vault's watch. See the module comment.
pub(super) struct Tree<N: Native> {
    root: PathBuf,
    /// The root's realpath, when it differs: FSEvents reports `/private/var/…`
    /// for a vault under `/var/…` (feed.md §3.7).
    canonical_root: Option<PathBuf>,
    native: N,
    /// Whether reports name the watch that saw them by its tag (one watch per
    /// folder). With one recursive watch every report carries the root's tag,
    /// and the folder is the reported path's parent instead.
    by_tag: bool,
    watchers: BTreeMap<PathBuf, Watched>,
    tags: HashMap<u64, PathBuf>,
    next_tag: u64,
    /// Folders already reported as impossible to watch, so each is said once.
    /// The owner carries it from one watch of the vault to the next.
    pub(super) refused: HashSet<PathBuf>,
    /// Folders whose watch ended a moment ago because they went, and when. A
    /// folder's going is reported twice, by its own watch and by its parent's,
    /// and the second must not go out as a note named like the folder.
    forgotten: HashMap<PathBuf, i64>,
    overflowed: bool,
    closed: bool,
    cancel: CancellationToken,
    out: Output,
}

impl<N: Native> Tree<N> {
    /// A tree over `root`, watching nothing yet. `cancel` stops a walk early.
    pub(super) fn new(root: PathBuf, native: N, by_tag: bool, cancel: CancellationToken) -> Self {
        Tree {
            root,
            canonical_root: None,
            native,
            by_tag,
            watchers: BTreeMap::new(),
            tags: HashMap::new(),
            next_tag: 1,
            refused: HashSet::new(),
            forgotten: HashMap::new(),
            overflowed: false,
            closed: false,
            cancel,
            out: Output::default(),
        }
    }

    /// Watches the root, whose identity the caller has just taken, then every
    /// folder below it, announcing nothing (IX:1494-1499). A failure to watch
    /// the root is a failure to start; any other folder that cannot be watched
    /// is refused and skipped.
    pub(super) fn start(&mut self, identity: Identity) -> Result<(), WatchFailure> {
        let root = self.root.clone();
        self.watch_folder(&root, identity)?;
        self.canonical_root = fs::canonicalize(&root).ok().filter(|canonical| *canonical != root);
        self.walk(root, false);
        Ok(())
    }

    /// Everything that came out since the last call.
    pub(super) fn take_output(&mut self) -> Output {
        std::mem::take(&mut self.out)
    }

    /// Stops the bookkeeping: reports that still arrive are ignored and a walk
    /// in progress ends. The native watches end when the tree is dropped, all at
    /// once, which is cheaper than one call per folder.
    pub(super) fn close(&mut self) {
        self.closed = true;
        self.watchers.clear();
        self.tags.clear();
    }

    pub(super) fn handle(&mut self, report: Report) {
        if self.closed {
            return;
        }
        match report {
            Report::Path { tag, path, renamed } => self.on_path(tag, &path, renamed),
            Report::Overflow => {
                if !self.overflowed {
                    self.overflowed = true;
                    self.say(format!(
                        "SpaceLink: may have missed some changes under {} (too many at once); devices were told to catch up.",
                        path_text(&self.root)
                    ));
                }
                self.out.missed = true;
                self.look_again();
            }
            Report::Failed { tag, failure } => self.on_failure(tag, failure),
        }
    }

    fn on_path(&mut self, tag: Option<u64>, path: &Path, renamed: bool) {
        let Some(path) = self.in_root_space(path) else { return };
        if self.by_tag
            && let Some(tag) = tag
        {
            // A watch that has been replaced, or closed, has nothing more to say.
            let Some(folder) = self.tags.get(&tag).cloned() else { return };
            if path == folder {
                // The watch reporting its own folder: deleted, moved away, its
                // drive unmounted, or only its details changed.
                self.folder_gone(&folder);
                return;
            }
            if let (Some(parent), Some(name)) = (path.parent(), path.file_name())
                && parent == folder
            {
                let name = name.to_os_string();
                self.on_entry(&folder, &name, renamed);
            }
            return;
        }
        if path == self.root {
            let root = self.root.clone();
            self.folder_gone(&root);
            return;
        }
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return };
        if !self.watchers.contains_key(parent) {
            return; // inside a folder that is skipped, refused, or already gone
        }
        let (parent, name) = (parent.to_path_buf(), name.to_os_string());
        self.on_entry(&parent, &name, renamed);
    }

    fn on_failure(&mut self, tag: Option<u64>, failure: WatchFailure) {
        let folder = match tag {
            Some(tag) if self.by_tag => match self.tags.get(&tag) {
                Some(folder) => Some(folder.clone()),
                None => return, // a watch already replaced
            },
            _ => None,
        };
        match folder {
            Some(folder) if folder != self.root => {
                // One folder's watch failing is that folder's problem, not the vault's.
                self.refuse(&folder, &failure);
                self.forget(&folder);
            }
            Some(_) if failure == WatchFailure::Missing => self.out.gone = true,
            // A folder that went away mid-scan: nothing to do, nothing lost.
            None if failure == WatchFailure::Missing => {}
            _ => self.out.failed = Some(failure.describe()),
        }
    }

    /// `path` under the root as the root is spelled, if it is under the root at
    /// all, as given or as its realpath.
    fn in_root_space(&self, path: &Path) -> Option<PathBuf> {
        if path.starts_with(&self.root) {
            return Some(path.to_path_buf());
        }
        let rest = path.strip_prefix(self.canonical_root.as_ref()?).ok()?;
        if rest.as_os_str().is_empty() { Some(self.root.clone()) } else { Some(self.root.join(rest)) }
    }

    /// The listing's own rule (IX:1299), so the watch covers exactly the folders
    /// the listing shows: `Library` is skipped directly inside the vault and
    /// watched like any other folder below it. A name that is not Unicode can
    /// never be addressed by a device, so it is skipped too.
    fn skipped(&self, name: &OsStr, folder: &Path) -> bool {
        match name.to_str() {
            Some(name) => is_hidden(name) || is_skipped(name, folder == self.root),
            None => true,
        }
    }

    fn relative(&self, absolute: &Path) -> Option<String> {
        let rest = absolute.strip_prefix(&self.root).ok()?;
        let parts: Vec<String> = rest
            .components()
            .filter_map(|component| match component {
                Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();
        if parts.is_empty() { None } else { Some(parts.join("/")) }
    }

    fn emit(&mut self, absolute: &Path) {
        if let Some(relative) = self.relative(absolute) {
            self.out.changes.push(relative);
        }
    }

    fn say(&mut self, text: String) {
        self.out.said.push(text);
    }

    /// `refuse(folder, error)` (IX:1306-1316): say, once, that `folder` will not
    /// be watched, and why.
    fn refuse(&mut self, folder: &Path, failure: &WatchFailure) {
        if matches!(failure, WatchFailure::Missing | WatchFailure::NotFolder) {
            return; // gone again before it could be watched
        }
        if !self.refused.insert(folder.to_path_buf()) {
            return;
        }
        let folder = path_text(folder);
        self.say(match failure {
            WatchFailure::TooMany => format!(
                "SpaceLink: too many folders to watch; changes under {folder} will not be noticed (raise fs.inotify.max_user_watches)."
            ),
            other => format!(
                "SpaceLink: cannot watch {folder} ({}); changes under it will not be noticed.",
                other.describe()
            ),
        });
    }

    /// `watchFolder(folder, stats)` (IX:1348-1383). `Ok(false)` when already
    /// watched or refused; an error only for the root.
    fn watch_folder(&mut self, folder: &Path, identity: Identity) -> Result<bool, WatchFailure> {
        if self.closed || self.watchers.contains_key(folder) {
            return Ok(false);
        }
        let tag = self.next_tag;
        self.next_tag += 1;
        let is_root = folder == self.root;
        if let Err(failure) = self.native.watch(folder, tag, is_root) {
            if is_root {
                return Err(failure);
            }
            self.refuse(folder, &failure);
            return Ok(false);
        }
        self.refused.remove(folder);
        self.forgotten.remove(folder);
        self.watchers.insert(folder.to_path_buf(), Watched { tag, identity, files: BTreeSet::new() });
        self.tags.insert(tag, folder.to_path_buf());
        Ok(true)
    }

    /// `walk(folder, announce)` (IX:1391-1419): watch `folder` and every folder
    /// below it, links never followed; with `announce`, report every file found.
    /// A folder that cannot be read ends that branch quietly. Iterative, so a
    /// deep tree cannot exhaust the blocking thread's stack.
    fn walk(&mut self, start: PathBuf, announce: bool) {
        let mut pending = vec![start];
        while let Some(folder) = pending.pop() {
            if self.closed || self.cancel.is_cancelled() {
                return;
            }
            if !self.watchers.contains_key(&folder) {
                // `lstat`: whatever is at this name now, never what a link leads to.
                let Ok(info) = fs::symlink_metadata(&folder) else { continue };
                if !info.is_dir() {
                    continue;
                }
                let identity = Identity::of(&folder, &info, false);
                if !matches!(self.watch_folder(&folder, identity), Ok(true)) {
                    continue;
                }
            }
            let Ok(entries) = fs::read_dir(&folder) else { continue };
            let mut files = Vec::new();
            let mut folders = Vec::new();
            for entry in entries.flatten() {
                let name = entry.file_name();
                if self.skipped(&name, &folder) {
                    continue;
                }
                // The entry's own type: a link is neither, and is never followed.
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() {
                    folders.push(folder.join(&name));
                } else if kind.is_file() {
                    files.push(name);
                }
            }
            if let Some(watched) = self.watchers.get_mut(&folder) {
                watched.files.extend(files.iter().cloned());
            }
            if announce {
                for name in &files {
                    let file = folder.join(name);
                    self.out.found.extend(self.relative(&file));
                    self.emit(&file);
                }
            }
            pending.extend(folders.into_iter().rev());
        }
    }

    /// `forget(folder)` (IX:1325-1339): stop watching `folder` and everything
    /// under it, and announce every file seen there. Each is checked against the
    /// disk when it is announced: gone is a remove, still there (the folder was
    /// replaced by one holding a file of that name) is an upsert.
    fn forget(&mut self, folder: &Path) {
        for file in self.drop_watches(folder) {
            self.emit(&file);
        }
    }

    /// `lookAgain()`: make the watch fit the folders there are, after reports of
    /// them may have been dropped. Every watch whose folder went or was replaced
    /// is ended, then every folder without one is watched. Nothing is announced,
    /// since that would announce every file of the vault: the owner ends the
    /// change streams after this, and the devices catch up.
    fn look_again(&mut self) {
        // Ended first: a folder that was renamed keeps its watch under the old
        // name, and the system has only the one for both.
        let watched: Vec<PathBuf> = self.watchers.keys().filter(|folder| **folder != self.root).cloned().collect();
        for folder in watched {
            if self.cancel.is_cancelled() {
                return;
            }
            let Some(identity) = self.watchers.get(&folder).map(|entry| entry.identity) else { continue };
            let same = fs::symlink_metadata(&folder)
                .is_ok_and(|info| info.is_dir() && Identity::of(&folder, &info, false) == identity);
            if !same {
                self.drop_watches(&folder);
            }
        }
        let root = self.root.clone();
        self.walk(root, false);
    }

    /// Stops watching `folder` and everything under it. Returns every file seen there.
    fn drop_watches(&mut self, folder: &Path) -> Vec<PathBuf> {
        let now = now_ms();
        self.forgotten.retain(|_, at| now - *at <= ECHO_WINDOW_MS);
        self.forgotten.insert(folder.to_path_buf(), now);
        let under: Vec<PathBuf> = self
            .watchers
            .range(folder.to_path_buf()..)
            .take_while(|(watched, _)| watched.starts_with(folder))
            .map(|(watched, _)| watched.clone())
            .collect();
        let mut seen = Vec::new();
        for watched in under {
            self.native.unwatch(&watched);
            if let Some(entry) = self.watchers.remove(&watched) {
                self.tags.remove(&entry.tag);
                seen.extend(entry.files.iter().map(|name| watched.join(name)));
            }
        }
        seen
    }

    /// `folderGone(folder, entry)` (IX:1427-1444): the watch on `folder` reported
    /// the folder itself. Still the same folder (Linux reports `chmod` and
    /// `touch` on a folder like its going) is no news. The root is taken again
    /// whole by the owner; any other folder is forgotten, and walked again if a
    /// folder now has its name.
    fn folder_gone(&mut self, folder: &Path) {
        let Some(identity) = self.watchers.get(folder).map(|entry| entry.identity) else { return };
        let is_root = folder == self.root;
        // The vault's own path may be a link; nothing below it is ever followed.
        let now = if is_root { fs::metadata(folder) } else { fs::symlink_metadata(folder) }.ok();
        if let Some(info) = &now
            && Identity::of(folder, info, is_root) == identity
        {
            return;
        }
        if is_root {
            self.out.gone = true;
            return;
        }
        self.forget(folder);
        if now.is_some_and(|info| info.is_dir()) {
            self.walk(folder.to_path_buf(), true);
        }
    }

    /// `onEntry(folder, entry, type, name)` (IX:1452-1492), for an entry `name`
    /// directly inside the watched `folder`. The reports of a watch on its own
    /// folder never get here: the platform names them by the folder's own path,
    /// which `on_path` sends to `folder_gone`, so Node's first step (telling such
    /// a report from an entry named like its folder) has nothing to do.
    fn on_entry(&mut self, folder: &Path, name: &OsStr, renamed: bool) {
        let absolute = folder.join(name);
        if !self.skipped(name, folder) {
            // `lstat`: a link made while the server runs is not followed, any
            // more than the listing follows one.
            let info = fs::symlink_metadata(&absolute).ok();
            let watched = self.watchers.get(&absolute).map(|entry| entry.identity);
            if let Some(info) = info.as_ref().filter(|info| info.is_dir()) {
                if let Some(entry) = self.watchers.get_mut(folder) {
                    entry.files.remove(name);
                }
                // A folder deleted and made again under the same name before
                // this was handled: the watch kept under the name is on the old one.
                // So is one moved away and straight back, though it is the same
                // folder: `notify` drops its watches on a path the parent reports
                // moved away and on everything under it, where Node's follow the
                // folder. What changed in it since has not been heard, so its
                // files are announced as those of any folder that went and came.
                if let Some(identity) = watched
                    && (renamed && self.by_tag || Identity::of(&absolute, info, false) != identity)
                {
                    self.forget(&absolute);
                }
                if !self.watchers.contains_key(&absolute) {
                    self.walk(absolute, true);
                }
                return;
            }
            if let Some(entry) = self.watchers.get_mut(folder) {
                if info.as_ref().is_some_and(|info| info.is_file()) {
                    entry.files.insert(name.to_os_string());
                } else {
                    entry.files.remove(name);
                }
            }
            if watched.is_some() {
                // A watched folder is gone, or something else now has its name;
                // its files were announced by `forget`, and the folder itself
                // is not a note.
                self.forget(&absolute);
                if info.is_none() {
                    return;
                }
            } else if info.is_none() && self.forgotten.contains_key(&absolute) {
                return; // the second report of a folder going, already dealt with
            }
        }
        // Skipped names go out too, as in Node; `announce_change` drops them.
        self.emit(&absolute);
    }

    #[cfg(test)]
    pub(super) fn watched_folders(&self) -> Vec<String> {
        self.watchers.keys().map(|folder| self.relative(folder).unwrap_or_default()).collect()
    }

    #[cfg(test)]
    pub(super) fn files_in(&self, folder: &str) -> Vec<String> {
        let absolute = if folder.is_empty() { self.root.clone() } else { self.root.join(folder) };
        self.watchers
            .get(&absolute)
            .map(|entry| entry.files.iter().map(|name| name.to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub(super) fn tag_of(&self, folder: &str) -> Option<u64> {
        let absolute = if folder.is_empty() { self.root.clone() } else { self.root.join(folder) };
        self.watchers.get(&absolute).map(|entry| entry.tag)
    }

    #[cfg(test)]
    pub(super) fn native(&self) -> &N {
        &self.native
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A platform watch that records what it was asked, and fails for the
    /// folders it is told to.
    #[derive(Clone, Default)]
    struct Fake {
        state: Arc<Mutex<FakeState>>,
    }

    #[derive(Default)]
    struct FakeState {
        watching: BTreeSet<PathBuf>,
        unwatched: Vec<PathBuf>,
        failing: HashMap<PathBuf, WatchFailure>,
        is_root: Vec<PathBuf>,
    }

    impl Fake {
        fn fail(&self, folder: PathBuf, failure: WatchFailure) {
            self.state.lock().unwrap().failing.insert(folder, failure);
        }
        fn watching(&self) -> usize {
            self.state.lock().unwrap().watching.len()
        }
        fn unwatched(&self) -> Vec<PathBuf> {
            self.state.lock().unwrap().unwatched.clone()
        }
    }

    impl Native for Fake {
        fn watch(&mut self, folder: &Path, _tag: u64, is_root: bool) -> Result<(), WatchFailure> {
            let mut state = self.state.lock().unwrap();
            if let Some(failure) = state.failing.get(folder) {
                return Err(failure.clone());
            }
            if is_root {
                state.is_root.push(folder.to_path_buf());
            }
            state.watching.insert(folder.to_path_buf());
            Ok(())
        }
        fn unwatch(&mut self, folder: &Path) {
            let mut state = self.state.lock().unwrap();
            state.watching.remove(folder);
            state.unwatched.push(folder.to_path_buf());
        }
    }

    struct Setup {
        _home: tempfile::TempDir,
        root: PathBuf,
        tree: Tree<Fake>,
        fake: Fake,
    }

    fn write(root: &Path, relative: &str, text: &str) {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn setup(prepare: impl FnOnce(&Path)) -> Setup {
        setup_with(prepare, |_, _| {}, true)
    }

    fn setup_with(prepare: impl FnOnce(&Path), before: impl FnOnce(&Path, &Fake), by_tag: bool) -> Setup {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("Notes");
        fs::create_dir_all(&root).unwrap();
        prepare(&root);
        let fake = Fake::default();
        before(&root, &fake);
        let mut tree = Tree::new(root.clone(), fake.clone(), by_tag, CancellationToken::new());
        let identity = Identity::of(&root, &fs::metadata(&root).unwrap(), true);
        tree.start(identity).unwrap();
        Setup { _home: home, root, tree, fake }
    }

    impl Setup {
        /// What the watch on `folder` would report for `name` in it.
        fn entry(&mut self, folder: &str, name: &str) -> Output {
            let tag = self.tree.tag_of(folder);
            let base = if folder.is_empty() { self.root.clone() } else { self.root.join(folder) };
            self.tree.handle(Report::Path { tag, path: base.join(name), renamed: false });
            self.tree.take_output()
        }
        /// What the watch on `folder` would report about the folder itself.
        fn itself(&mut self, folder: &str) -> Output {
            let tag = self.tree.tag_of(folder);
            let path = if folder.is_empty() { self.root.clone() } else { self.root.join(folder) };
            self.tree.handle(Report::Path { tag, path, renamed: false });
            self.tree.take_output()
        }
    }

    fn sorted(mut items: Vec<String>) -> Vec<String> {
        items.sort();
        items
    }

    #[test]
    fn the_first_walk_watches_every_listed_folder_and_announces_nothing() {
        let mut setup = setup(|root| {
            write(root, "Home.md", "# Home\n");
            write(root, "Ideas/Seed.md", "# Seed\n");
            write(root, "Ideas/pic.png", "png");
            write(root, "Ideas/Deep/Down.md", "x");
            write(root, ".obsidian/workspace.json", "{}");
            write(root, ".hidden/Secret.md", "x");
            write(root, "node_modules/x/index.js", "x");
            write(root, "Library/Caches/x.md", "x");
            write(root, "Reading/Library/Book.md", "x");
            write(root, "Pictures/Family.photoslibrary/folder/x.jpg", "x");
            write(root, ".dot.md", "x");
        });
        assert_eq!(
            setup.tree.watched_folders(),
            vec!["", "Ideas", "Ideas/Deep", "Pictures", "Reading", "Reading/Library"]
        );
        assert_eq!(setup.tree.files_in(""), vec!["Home.md"]);
        assert_eq!(setup.tree.files_in("Ideas"), vec!["Seed.md", "pic.png"]);
        assert_eq!(setup.tree.files_in("Reading/Library"), vec!["Book.md"]);
        assert_eq!(setup.tree.take_output(), Output::default());
        assert_eq!(setup.fake.state.lock().unwrap().is_root, vec![setup.root.clone()]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_the_vault_is_never_followed() {
        let outside = tempfile::tempdir().unwrap();
        for index in 0..5 {
            fs::create_dir_all(outside.path().join(format!("folder-{index}"))).unwrap();
        }
        let target = outside.path().to_path_buf();
        let mut setup = setup(|root| {
            std::os::unix::fs::symlink(&target, root.join("Linked")).unwrap();
            std::os::unix::fs::symlink(target.join("missing.md"), root.join("Dangling.md")).unwrap();
        });
        assert_eq!(setup.tree.watched_folders(), vec![""]);
        assert!(setup.tree.files_in("").is_empty());
        // A link made while the server runs is not followed either; it goes on
        // to `announce_change`, which refuses links.
        std::os::unix::fs::symlink(&target, setup.root.join("Later")).unwrap();
        let out = setup.entry("", "Later");
        assert_eq!(out.changes, vec!["Later"]);
        assert_eq!(setup.tree.watched_folders(), vec![""]);
        assert_eq!(setup.fake.watching(), 1);
    }

    #[test]
    fn a_file_event_is_passed_on_and_kept_in_its_folders_set() {
        let mut setup = setup(|root| write(root, "Ideas/Seed.md", "x"));
        write(&setup.root, "Ideas/New.md", "x");
        let out = setup.entry("Ideas", "New.md");
        assert_eq!(out.changes, vec!["Ideas/New.md"]);
        assert_eq!(setup.tree.files_in("Ideas"), vec!["New.md", "Seed.md"]);
        fs::remove_file(setup.root.join("Ideas/New.md")).unwrap();
        let out = setup.entry("Ideas", "New.md");
        assert_eq!(out.changes, vec!["Ideas/New.md"]);
        assert_eq!(setup.tree.files_in("Ideas"), vec!["Seed.md"]);
    }

    #[test]
    fn skipped_and_hidden_names_are_passed_on_for_announce_change_to_drop() {
        let mut setup = setup(|_| {});
        write(&setup.root, ".spacelink-tmp-1234", "x");
        assert_eq!(setup.entry("", ".spacelink-tmp-1234").changes, vec![".spacelink-tmp-1234"]);
        assert!(setup.tree.files_in("").is_empty());
        fs::create_dir_all(setup.root.join("node_modules/pkg")).unwrap();
        assert_eq!(setup.entry("", "node_modules").changes, vec!["node_modules"]);
        assert_eq!(setup.tree.watched_folders(), vec![""], "a skipped folder was watched");
    }

    #[test]
    fn a_folder_moved_out_has_every_file_announced_and_is_not_a_note_itself() {
        let mut setup = setup(|root| {
            write(root, "Trip/Plan.md", "# Plan\n");
            write(root, "Trip/map.png", "png");
            write(root, "Trip/Days/One.md", "1");
        });
        let trip_tag = setup.tree.tag_of("Trip").unwrap();
        fs::rename(setup.root.join("Trip"), setup.root.parent().unwrap().join("Trip")).unwrap();
        let out = setup.entry("", "Trip");
        assert_eq!(sorted(out.changes), vec!["Trip/Days/One.md", "Trip/Plan.md", "Trip/map.png"]);
        assert_eq!(setup.tree.watched_folders(), vec![""]);
        assert_eq!(setup.fake.watching(), 1);
        // The moved folder's own watch saying it went, after it was forgotten:
        // a replaced watch has nothing more to say.
        setup.tree.handle(Report::Path { tag: Some(trip_tag), path: setup.root.join("Trip"), renamed: false });
        assert_eq!(setup.tree.take_output(), Output::default());
        // And the parent's second report of it is the folder going, already dealt with.
        assert_eq!(setup.entry("", "Trip"), Output::default());
    }

    #[test]
    fn a_folder_deleted_and_made_anew_before_its_events_are_handled_is_watched_again() {
        let mut setup = setup(|root| write(root, "Journal/Old.md", "# Old\n"));
        let old_tag = setup.tree.tag_of("Journal").unwrap();
        fs::remove_dir_all(setup.root.join("Journal")).unwrap();
        fs::create_dir(setup.root.join("Journal")).unwrap();
        write(&setup.root, "Journal/New.md", "# New\n");
        // inotify's order: the file's deletion, the folder's own watch saying it
        // went, then the parent's reports.
        setup.tree.handle(Report::Path { tag: Some(old_tag), path: setup.root.join("Journal/Old.md"), renamed: false });
        let first = setup.tree.take_output();
        assert_eq!(first.changes, vec!["Journal/Old.md"]);
        setup.tree.handle(Report::Path { tag: Some(old_tag), path: setup.root.join("Journal"), renamed: false });
        let second = setup.tree.take_output();
        assert_eq!(second.changes, vec!["Journal/New.md"]);
        assert_ne!(setup.tree.tag_of("Journal"), Some(old_tag));
        assert_eq!(setup.entry("", "Journal"), Output::default());
        assert_eq!(setup.tree.files_in("Journal"), vec!["New.md"]);
        write(&setup.root, "Journal/Later.md", "# Later\n");
        assert_eq!(setup.entry("Journal", "Later.md").changes, vec!["Journal/Later.md"]);
    }

    #[test]
    fn the_parent_noticing_a_replaced_folder_first_does_the_same() {
        let mut setup = setup(|root| write(root, "Journal/Old.md", "# Old\n"));
        fs::remove_dir_all(setup.root.join("Journal")).unwrap();
        fs::create_dir(setup.root.join("Journal")).unwrap();
        write(&setup.root, "Journal/New.md", "# New\n");
        let out = setup.entry("", "Journal");
        assert_eq!(out.changes, vec!["Journal/Old.md", "Journal/New.md"]);
        assert_eq!(setup.tree.files_in("Journal"), vec!["New.md"]);
    }

    #[test]
    fn a_folder_moved_in_has_its_files_announced_and_is_watched() {
        let mut setup = setup(|_| {});
        let elsewhere = setup.root.parent().unwrap().join("Incoming");
        write(&elsewhere, "a.md", "a");
        write(&elsewhere, "Sub/b.md", "b");
        write(&elsewhere, ".git/config", "x");
        fs::rename(&elsewhere, setup.root.join("Incoming")).unwrap();
        let out = setup.entry("", "Incoming");
        assert_eq!(sorted(out.changes), vec!["Incoming/Sub/b.md", "Incoming/a.md"]);
        assert_eq!(setup.tree.watched_folders(), vec!["", "Incoming", "Incoming/Sub"]);
    }

    #[test]
    fn a_folder_replaced_by_a_file_is_forgotten_and_the_file_announced() {
        let mut setup = setup(|root| write(root, "Box/inside.md", "x"));
        fs::remove_dir_all(setup.root.join("Box")).unwrap();
        write(&setup.root, "Box", "now a file");
        let out = setup.entry("", "Box");
        assert_eq!(out.changes, vec!["Box/inside.md", "Box"]);
        assert_eq!(setup.tree.watched_folders(), vec![""]);
        assert_eq!(setup.tree.files_in(""), vec!["Box"]);
    }

    #[test]
    fn a_change_to_a_folder_itself_is_no_news() {
        let mut setup = setup(|root| write(root, "Projects/Plan.md", "x"));
        assert_eq!(setup.itself("Projects"), Output::default());
        assert_eq!(setup.entry("", "Projects"), Output::default());
        assert_eq!(setup.itself(""), Output::default());
        assert_eq!(setup.tree.watched_folders(), vec!["", "Projects"]);
    }

    #[test]
    fn an_entry_named_like_its_folder_is_an_ordinary_note() {
        let mut setup = setup(|root| write(root, "Journal/Journal", "a note without an extension"));
        fs::remove_file(setup.root.join("Journal/Journal")).unwrap();
        assert_eq!(setup.entry("Journal", "Journal").changes, vec!["Journal/Journal"]);
        assert_eq!(setup.tree.watched_folders(), vec!["", "Journal"]);
    }

    #[test]
    fn the_vault_folder_going_or_being_replaced_is_reported_as_gone() {
        let mut setup = setup(|root| write(root, "Home.md", "x"));
        let home = setup.root.parent().unwrap().to_path_buf();
        fs::rename(&setup.root, home.join("Notes.old")).unwrap();
        let out = setup.itself("");
        assert!(out.gone);
        assert!(out.changes.is_empty());
        fs::create_dir(&setup.root).unwrap();
        let out = setup.itself("");
        assert!(out.gone, "a different folder under the vault's name was taken for the old one");
    }

    #[test]
    fn a_report_of_a_replaced_watch_is_dropped() {
        let mut setup = setup(|root| write(root, "Inbox/x.md", "x"));
        let old = setup.tree.tag_of("Inbox").unwrap();
        fs::rename(setup.root.join("Inbox"), setup.root.join("Inbox-2026-12")).unwrap();
        fs::create_dir(setup.root.join("Inbox")).unwrap();
        let out = setup.entry("", "Inbox");
        assert_eq!(out.changes, vec!["Inbox/x.md"]);
        let out = setup.entry("", "Inbox-2026-12");
        assert_eq!(out.changes, vec!["Inbox-2026-12/x.md"]);
        // The old watch went with the folder and reports under the old name.
        fs::write(setup.root.join("Inbox-2026-12/x.md"), "edited").unwrap();
        setup.tree.handle(Report::Path { tag: Some(old), path: setup.root.join("Inbox/x.md"), renamed: false });
        assert_eq!(setup.tree.take_output(), Output::default());
        assert_eq!(setup.entry("Inbox-2026-12", "x.md").changes, vec!["Inbox-2026-12/x.md"]);
        assert!(setup.fake.unwatched().contains(&setup.root.join("Inbox")));
    }

    #[test]
    fn a_folder_that_cannot_be_watched_is_said_once_and_skipped() {
        let mut setup = setup_with(
            |root| {
                write(root, "a.md", "a");
                write(root, "lost+found/x", "x");
                write(root, "Full/y.md", "y");
                write(root, "Gone/z.md", "z");
            },
            |root, fake| {
                fake.fail(root.join("lost+found"), WatchFailure::Other("EACCES".into()));
                fake.fail(root.join("Full"), WatchFailure::TooMany);
                fake.fail(root.join("Gone"), WatchFailure::Missing);
            },
            true,
        );
        let said = setup.tree.take_output().said;
        assert_eq!(said.len(), 2, "{said:?}");
        assert!(said.iter().any(|line| line.contains("lost+found (EACCES); changes under it will not be noticed")));
        assert!(said.iter().any(|line| line.contains("too many folders to watch; changes under")
            && line.contains("raise fs.inotify.max_user_watches")));
        assert_eq!(setup.tree.watched_folders(), vec![""]);
        // Seen again (an event for it), it is not said again.
        assert!(setup.entry("", "lost+found").said.is_empty());
        assert_eq!(setup.tree.files_in(""), vec!["a.md"]);
    }

    #[test]
    fn a_vault_folder_that_cannot_be_watched_is_a_failure_to_start() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().to_path_buf();
        let fake = Fake::default();
        fake.fail(root.clone(), WatchFailure::Other("EACCES".into()));
        let mut tree = Tree::new(root.clone(), fake, true, CancellationToken::new());
        let identity = Identity::of(&root, &fs::metadata(&root).unwrap(), true);
        assert_eq!(tree.start(identity), Err(WatchFailure::Other("EACCES".into())));
        assert!(tree.watched_folders().is_empty());
    }

    #[test]
    fn a_failing_folder_watch_refuses_that_folder_and_announces_its_files() {
        let mut setup = setup(|root| write(root, "Shared/a.md", "a"));
        let tag = setup.tree.tag_of("Shared");
        setup.tree.handle(Report::Failed { tag, failure: WatchFailure::Other("EIO".into()) });
        let out = setup.tree.take_output();
        assert_eq!(out.changes, vec!["Shared/a.md"]);
        assert_eq!(out.said.len(), 1);
        assert!(!out.gone && out.failed.is_none());
        assert_eq!(setup.tree.watched_folders(), vec![""]);
    }

    #[test]
    fn the_vault_folders_watch_failing_is_gone_or_failed() {
        let mut setup = setup(|_| {});
        let tag = setup.tree.tag_of("");
        setup.tree.handle(Report::Failed { tag, failure: WatchFailure::Missing });
        assert!(setup.tree.take_output().gone);
        setup.tree.handle(Report::Failed { tag, failure: WatchFailure::Other("EMFILE".into()) });
        assert_eq!(setup.tree.take_output().failed.as_deref(), Some("EMFILE"));
        // A failure nobody's watch is named in: a missing folder is shrugged off.
        setup.tree.handle(Report::Failed { tag: None, failure: WatchFailure::Missing });
        assert_eq!(setup.tree.take_output(), Output::default());
    }

    #[test]
    fn a_queue_overflow_is_said_once_and_new_folders_are_picked_up() {
        let mut setup = setup(|_| {});
        write(&setup.root, "Missed/a.md", "a");
        setup.tree.handle(Report::Overflow);
        let out = setup.tree.take_output();
        assert_eq!(out.said.len(), 1);
        assert!(out.changes.is_empty());
        assert!(out.missed, "the devices were not told to catch up");
        assert_eq!(setup.tree.watched_folders(), vec!["", "Missed"]);
        setup.tree.handle(Report::Overflow);
        let again = setup.tree.take_output();
        assert!(again.said.is_empty());
        assert!(again.missed, "a second overflow must make the devices catch up again");
    }

    #[test]
    fn a_folder_reported_moved_is_watched_anew_with_all_under_it_and_its_files_announced() {
        let mut setup = setup(|root| {
            write(root, "Box/a.md", "a");
            write(root, "Box/Sub/b.md", "b");
        });
        // What `notify` does when the folder moves away; by now it is back.
        setup.fake.state.lock().unwrap().watching.retain(|folder| *folder == setup.root);
        setup.tree.handle(Report::Path { tag: setup.tree.tag_of(""), path: setup.root.join("Box"), renamed: true });
        assert_eq!(setup.fake.watching(), 3);
        let mut out = sorted(setup.tree.take_output().changes);
        out.dedup();
        assert_eq!(out, vec!["Box/Sub/b.md", "Box/a.md"]);
        // Only its details changed: nothing to say, and every watch as it was.
        let tag = setup.tree.tag_of("Box");
        assert_eq!(setup.entry("", "Box"), Output::default());
        assert_eq!(setup.tree.tag_of("Box"), tag);
    }

    #[test]
    fn a_folder_moved_away_and_back_under_one_recursive_watch_is_no_news() {
        // That watch covers whatever is in the vault, and has missed nothing.
        let mut setup = setup_with(|root| write(root, "Box/a.md", "a"), |_, _| {}, false);
        setup.tree.handle(Report::Path { tag: None, path: setup.root.join("Box"), renamed: true });
        assert_eq!(setup.tree.take_output(), Output::default());
    }

    #[test]
    fn a_closed_tree_ignores_reports() {
        let mut setup = setup(|root| write(root, "A/b.md", "b"));
        setup.tree.close();
        assert!(setup.tree.watched_folders().is_empty());
        write(&setup.root, "c.md", "c");
        setup.tree.handle(Report::Path { tag: Some(1), path: setup.root.join("c.md"), renamed: false });
        assert_eq!(setup.tree.take_output(), Output::default());
    }

    #[test]
    fn forgotten_folders_are_pruned_after_the_echo_window() {
        let mut setup = setup(|root| write(root, "Old/c.md", "c"));
        fs::remove_dir_all(setup.root.join("Old")).unwrap();
        setup.entry("", "Old");
        let key = setup.root.join("Old");
        *setup.tree.forgotten.get_mut(&key).unwrap() -= ECHO_WINDOW_MS + 1;
        // Another folder's going prunes the stale entry...
        fs::create_dir(setup.root.join("Other")).unwrap();
        setup.entry("", "Other");
        fs::remove_dir(setup.root.join("Other")).unwrap();
        setup.entry("", "Other");
        assert!(!setup.tree.forgotten.contains_key(&key));
        // ...so a late report of the old folder is passed on (as a remove that
        // `announce_change` then de-duplicates).
        assert_eq!(setup.entry("", "Old").changes, vec!["Old"]);
    }

    #[test]
    fn with_one_recursive_watch_reports_are_placed_by_their_parent_folder() {
        let mut setup = setup_with(
            |root| {
                write(root, "Trip/Plan.md", "p");
                write(root, "node_modules/x.md", "x");
            },
            |_, _| {},
            false,
        );
        // Every report carries the root's tag; the parent says which folder.
        let tag = setup.tree.tag_of("");
        fs::write(setup.root.join("Trip/New.md"), "n").unwrap();
        setup.tree.handle(Report::Path { tag, path: setup.root.join("Trip/New.md"), renamed: false });
        assert_eq!(setup.tree.take_output().changes, vec!["Trip/New.md"]);
        // Inside a skipped folder: dropped.
        setup.tree.handle(Report::Path { tag, path: setup.root.join("node_modules/x.md"), renamed: false });
        assert_eq!(setup.tree.take_output(), Output::default());
        // A folder that goes has its files announced, which a recursive watch
        // alone would not do (feed.md quirk 4).
        fs::remove_dir_all(setup.root.join("Trip")).unwrap();
        setup.tree.handle(Report::Path { tag, path: setup.root.join("Trip"), renamed: false });
        assert_eq!(sorted(setup.tree.take_output().changes), vec!["Trip/New.md", "Trip/Plan.md"]);
        // The root itself.
        setup.tree.handle(Report::Path { tag, path: setup.root.clone(), renamed: false });
        assert_eq!(setup.tree.take_output(), Output::default());
    }

    #[cfg(unix)]
    #[test]
    fn reports_under_the_vaults_realpath_are_placed_under_its_own_spelling() {
        let home = tempfile::tempdir().unwrap();
        let real = home.path().join("Real");
        fs::create_dir_all(real.join("Sub")).unwrap();
        let root = home.path().join("Link");
        std::os::unix::fs::symlink(&real, &root).unwrap();
        let mut tree = Tree::new(root.clone(), Fake::default(), false, CancellationToken::new());
        tree.start(Identity::of(&root, &fs::metadata(&root).unwrap(), true)).unwrap();
        assert_eq!(tree.watched_folders(), vec!["", "Sub"]);
        fs::write(real.join("Sub/a.md"), "a").unwrap();
        let canonical = fs::canonicalize(&real).unwrap();
        tree.handle(Report::Path { tag: None, path: canonical.join("Sub/a.md"), renamed: false });
        assert_eq!(tree.take_output().changes, vec!["Sub/a.md"]);
        tree.handle(Report::Path { tag: None, path: PathBuf::from("/elsewhere/a.md"), renamed: false });
        assert_eq!(tree.take_output(), Output::default());
    }

    #[test]
    fn a_cancelled_walk_stops_early() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().to_path_buf();
        write(&root, "A/a.md", "a");
        let cancel = CancellationToken::new();
        cancel.cancel();
        let mut tree = Tree::new(root.clone(), Fake::default(), true, cancel);
        tree.start(Identity::of(&root, &fs::metadata(&root).unwrap(), true)).unwrap();
        assert_eq!(tree.watched_folders(), vec![""]);
        assert!(tree.native().watching() == 1);
    }

    #[test]
    fn io_errors_get_nodes_codes() {
        assert_eq!(WatchFailure::from_io(&io::Error::from(io::ErrorKind::NotFound)), WatchFailure::Missing);
        assert_eq!(WatchFailure::from_io(&io::Error::from(io::ErrorKind::NotADirectory)), WatchFailure::NotFolder);
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            assert_eq!(WatchFailure::from_io(&io::Error::from_raw_os_error(28)), WatchFailure::TooMany);
            assert_eq!(WatchFailure::from_io(&io::Error::from_raw_os_error(13)), WatchFailure::Other("EACCES".into()));
            assert_eq!(WatchFailure::from_io(&io::Error::from_raw_os_error(1)), WatchFailure::Other("EPERM".into()));
        }
        assert_eq!(WatchFailure::from_io(&io::Error::other("strange")), WatchFailure::Other("strange".into()));
    }
}
