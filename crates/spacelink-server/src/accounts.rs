//! Accounts, sessions and the sign-in limiter: `accounts.json` on disk, the
//! cross-process lock, Node-compatible scrypt, session tokens, and the server's
//! accounts cache. The Rust form of `server/accounts.mjs` plus the accounts
//! parts of `server/index.mjs` (IX:610-651).
//!
//! Owner: **accounts**. Spec: docs/rust-port/accounts.md §3-§9 (§1-§2, the
//! config directory and `server.json`, belong to the cli owner in
//! `crate::config`).
//!
//! Records are kept as `serde_json::Map`s (insertion-ordered), never closed
//! structs: unknown fields and field order must survive a rewrite (accounts.md
//! §3.1). Read with `crate::common::js::parse_json` and write with
//! `crate::common::js::stringify_pretty`, which copy `JSON.parse` and
//! `JSON.stringify` (lone surrogates, integer-like keys first, JS numbers).
//!
//! Threading: the functions marked "blocking" do file work on the calling
//! thread; the `async` ones run that work (and scrypt) on blocking threads, so
//! they are safe to await from a request. The pure lookups are plain functions.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use indexmap::IndexMap;
use serde_json::{Map, Value, json};
use subtle::ConstantTimeEq as _;

use crate::common::AccountsError;
use crate::common::js::{is_js_whitespace, js_len, js_string_or_empty, js_trim, parse_json, stringify_pretty};
use crate::common::util::{fill_random, now_ms, path_text, random_base64url, random_hex, resolve_lexical};

/// An account or a session record, as it is in the file.
pub type Record = Map<String, Value>;

/// How long a session lasts: 30 days in milliseconds (AC:54).
pub const SESSION_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// The shortest password, in UTF-16 units (AC:57).
/// The most devices one account keeps signed in at once (accounts.md §5.3):
/// the oldest session goes when a new one would pass it. Without it anyone
/// holding a password could grow the accounts file without end.
pub const MAX_SESSIONS_PER_ACCOUNT: usize = 100;
pub const MIN_PASSWORD_LENGTH: usize = 8;
/// scrypt cost for new hashes (AC:51): N, r, p, key length, and OpenSSL's memory cap.
pub const SCRYPT_N: u64 = 32768;
pub const SCRYPT_R: u64 = 8;
pub const SCRYPT_P: u64 = 1;
pub const SCRYPT_KEYLEN: u64 = 64;
pub const SCRYPT_MAXMEM: u64 = 100_663_296;
/// A lock file older than this is taken over (AC:181).
pub const LOCK_STALE_MS: i64 = 10_000;
/// How long to wait for the lock before giving up (AC:183).
pub const LOCK_WAIT_MS: i64 = 5_000;
/// The default device label (AC:534).
pub const DEFAULT_DEVICE: &str = "a device";

/// How many scrypt computations may run at once. Each one holds about 32 MiB
/// for 50-100 ms, so a burst of sign-ins queues here instead of claiming memory
/// without bound. Four keeps a household's devices from waiting on each other.
const SCRYPT_CONCURRENCY: usize = 4;

/// The accounts file in memory (`AccountsFile` in Node, plus two counters).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AccountsFile {
    /// The account records, in file order.
    pub accounts: Vec<Record>,
    /// The session records, in file order.
    pub sessions: Vec<Record>,
    /// Entries of either array that were not objects and were dropped (§3.2 step 5).
    /// Never written back; `--list-accounts` reports it.
    pub unreadable: usize,
    /// A present `accounts` or `sessions` that was not an array (§8 quirk 4). Read
    /// as empty, but such a file is never written over (§9 fix 2).
    pub malformed: bool,
}

impl AccountsFile {
    /// No accounts and no sessions: a missing or blank file.
    pub fn empty() -> Self {
        AccountsFile::default()
    }
}

/* ------------------------------------------------------------------ *
 * Errors as Node words them
 * ------------------------------------------------------------------ */

/// The name Node gives an I/O error (`error.code`): `ENOENT`, `EACCES`,
/// `ENOTDIR`, ... Node takes these from libuv, which uses the Unix names on
/// every platform and translates Windows' own codes into them, so the messages
/// that quote a code (‹… could not be read (EACCES).›) read the same everywhere.
pub fn errno_name(error: &io::Error) -> String {
    if let Some(code) = error.raw_os_error()
        && let Some(name) = os_error_name(code)
    {
        return name.to_string();
    }
    use io::ErrorKind as K;
    let name = match error.kind() {
        K::NotFound => "ENOENT",
        K::PermissionDenied => "EACCES",
        K::AlreadyExists => "EEXIST",
        K::NotADirectory => "ENOTDIR",
        K::IsADirectory => "EISDIR",
        K::DirectoryNotEmpty => "ENOTEMPTY",
        K::ReadOnlyFilesystem => "EROFS",
        K::StorageFull => "ENOSPC",
        K::InvalidFilename => "ENAMETOOLONG",
        K::ResourceBusy => "EBUSY",
        K::CrossesDevices => "EXDEV",
        K::InvalidInput => "EINVAL",
        K::Interrupted => "EINTR",
        K::WouldBlock => "EAGAIN",
        K::TimedOut => "ETIMEDOUT",
        K::FileTooLarge => "EFBIG",
        K::OutOfMemory => "ENOMEM",
        _ => return error.to_string(),
    };
    name.to_string()
}

#[cfg(target_os = "linux")]
fn os_error_name(code: i32) -> Option<&'static str> {
    Some(match code {
        1 => "EPERM",
        2 => "ENOENT",
        4 => "EINTR",
        5 => "EIO",
        6 => "ENXIO",
        9 => "EBADF",
        11 => "EAGAIN",
        12 => "ENOMEM",
        13 => "EACCES",
        14 => "EFAULT",
        16 => "EBUSY",
        17 => "EEXIST",
        18 => "EXDEV",
        19 => "ENODEV",
        20 => "ENOTDIR",
        21 => "EISDIR",
        22 => "EINVAL",
        23 => "ENFILE",
        24 => "EMFILE",
        26 => "ETXTBSY",
        27 => "EFBIG",
        28 => "ENOSPC",
        29 => "ESPIPE",
        30 => "EROFS",
        31 => "EMLINK",
        36 => "ENAMETOOLONG",
        38 => "ENOSYS",
        39 => "ENOTEMPTY",
        40 => "ELOOP",
        75 => "EOVERFLOW",
        110 => "ETIMEDOUT",
        116 => "ESTALE",
        122 => "EDQUOT",
        125 => "ECANCELED",
        _ => return None,
    })
}

#[cfg(all(unix, not(target_os = "linux")))]
fn os_error_name(code: i32) -> Option<&'static str> {
    // macOS and the BSDs share these numbers.
    Some(match code {
        1 => "EPERM",
        2 => "ENOENT",
        4 => "EINTR",
        5 => "EIO",
        6 => "ENXIO",
        9 => "EBADF",
        12 => "ENOMEM",
        13 => "EACCES",
        14 => "EFAULT",
        16 => "EBUSY",
        17 => "EEXIST",
        18 => "EXDEV",
        19 => "ENODEV",
        20 => "ENOTDIR",
        21 => "EISDIR",
        22 => "EINVAL",
        23 => "ENFILE",
        24 => "EMFILE",
        26 => "ETXTBSY",
        27 => "EFBIG",
        28 => "ENOSPC",
        29 => "ESPIPE",
        30 => "EROFS",
        31 => "EMLINK",
        35 => "EAGAIN",
        60 => "ETIMEDOUT",
        62 => "ELOOP",
        63 => "ENAMETOOLONG",
        66 => "ENOTEMPTY",
        69 => "EDQUOT",
        70 => "ESTALE",
        78 => "ENOSYS",
        84 => "EOVERFLOW",
        89 => "ECANCELED",
        _ => return None,
    })
}

#[cfg(windows)]
fn os_error_name(code: i32) -> Option<&'static str> {
    // libuv's uv_translate_sys_error, for the codes a file operation can give.
    Some(match code {
        1 => "EISDIR",                           // ERROR_INVALID_FUNCTION
        2 | 3 | 53 | 67 | 123 | 161 => "ENOENT", // not found, bad path or name
        4 => "EMFILE",                           // ERROR_TOO_MANY_OPEN_FILES
        5 | 1314 => "EPERM",                     // ERROR_ACCESS_DENIED, ERROR_PRIVILEGE_NOT_HELD
        17 => "EXDEV",                           // ERROR_NOT_SAME_DEVICE
        19 => "EROFS",                           // ERROR_WRITE_PROTECT
        21 => "EAGAIN",                          // ERROR_NOT_READY
        23 => "EIO",                             // ERROR_CRC
        32 | 33 => "EBUSY",                      // sharing and lock violations
        80 | 183 => "EEXIST",                    // ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS
        87 => "EINVAL",                          // ERROR_INVALID_PARAMETER
        112 => "ENOSPC",                         // ERROR_DISK_FULL
        145 => "ENOTEMPTY",                      // ERROR_DIR_NOT_EMPTY
        206 => "ENAMETOOLONG",                   // ERROR_FILENAME_EXCED_RANGE
        267 => "ENOTDIR",                        // ERROR_DIRECTORY
        1920 => "EACCES",                        // ERROR_CANT_ACCESS_FILE
        1921 => "ELOOP",                         // ERROR_CANT_RESOLVE_FILENAME
        _ => return None,
    })
}

#[cfg(not(any(unix, windows)))]
fn os_error_name(_code: i32) -> Option<&'static str> {
    None
}

/// libuv's description of an error code, as Node prints it after the code.
fn errno_description(name: &str) -> Option<&'static str> {
    Some(match name {
        "EACCES" => "permission denied",
        "EAGAIN" => "resource temporarily unavailable",
        "EBUSY" => "resource busy or locked",
        "EEXIST" => "file already exists",
        "EFBIG" => "file too large",
        "EINVAL" => "invalid argument",
        "EIO" => "i/o error",
        "EISDIR" => "illegal operation on a directory",
        "ELOOP" => "too many symbolic links encountered",
        "EMFILE" => "too many open files",
        "ENAMETOOLONG" => "name too long",
        "ENFILE" => "file table overflow",
        "ENOENT" => "no such file or directory",
        "ENOMEM" => "not enough memory",
        "ENOSPC" => "no space left on device",
        "ENOTDIR" => "not a directory",
        "ENOTEMPTY" => "directory not empty",
        "EPERM" => "operation not permitted",
        "EROFS" => "read-only file system",
        "ETXTBSY" => "text file is busy",
        "EXDEV" => "cross-device link not permitted",
        _ => return None,
    })
}

/// A file-system error the way Node's `fs/promises` words it when nobody
/// catches it: ‹EACCES: permission denied, open '/x/accounts.json.0a1b.tmp'›.
/// These reach a person only through the account commands, which print them.
fn fs_error(error: &io::Error, syscall: &str, path: &Path) -> AccountsError {
    let code = errno_name(error);
    match errno_description(&code) {
        Some(description) => AccountsError::new(format!("{code}: {description}, {syscall} '{}'", path_text(path))),
        None => AccountsError::new(format!("{error}, {syscall} '{}'", path_text(path))),
    }
}

/// ‹${file} is not valid JSON. …› (AC:144), also the refusal to write over a
/// file whose arrays are not arrays (§9 fix 2).
fn not_valid_json(file: &Path) -> AccountsError {
    AccountsError::new(format!(
        "{} is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every account.",
        path_text(file)
    ))
}

/// `path` with `suffix` appended to its last component (`accounts.json.lock`).
fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut text: OsString = path.as_os_str().to_owned();
    text.push(suffix);
    PathBuf::from(text)
}

/// Node's `mkdir(dirname(file), { recursive: true, mode: 0o700 })`. The mode
/// only applies to folders made now; an existing folder keeps the mode its
/// owner chose.
fn make_parent(file: &Path) -> Result<(), AccountsError> {
    let parent = match file.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        // `dirname("accounts.json")` is `.`, which always exists.
        _ => return Ok(()),
    };
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(parent).map_err(|error| fs_error(&error, "mkdir", parent))
}

/* ------------------------------------------------------------------ *
 * The file
 * ------------------------------------------------------------------ */

/// `loadAccounts` (accounts.md §3.2). Blocking.
pub fn load_accounts(file: &Path) -> Result<AccountsFile, AccountsError> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(AccountsFile::empty()),
        Err(error) => {
            // Windows answers a read of a folder with "access denied", not
            // EISDIR, so the folder is recognised by looking at it.
            let is_folder = error.kind() == io::ErrorKind::IsADirectory
                || fs::metadata(file).map(|meta| meta.is_dir()).unwrap_or(false);
            if is_folder {
                return Err(AccountsError::new(format!(
                    "{} is a folder, not a file. --accounts wants the file the accounts live in.",
                    path_text(file)
                )));
            }
            return Err(AccountsError::new(format!("{} could not be read ({}).", path_text(file), errno_name(&error))));
        }
    };
    // `readFile(file, 'utf8')`: invalid sequences become U+FFFD, and a byte
    // order mark is kept (so it makes the JSON invalid, as in Node).
    let raw = String::from_utf8_lossy(&bytes);
    parse_accounts(file, &raw)
}

/// Steps 2-5 of `loadAccounts`, on text already read.
fn parse_accounts(file: &Path, raw: &str) -> Result<AccountsFile, AccountsError> {
    if js_trim(raw).is_empty() {
        return Ok(AccountsFile::empty());
    }
    let parsed = parse_json(raw).map_err(|_| not_valid_json(file))?;
    let mut store = AccountsFile::empty();
    // `parsed?.accounts`: only an object has fields; a top-level array, string,
    // number or null reads as an empty store.
    if let Value::Object(top) = parsed {
        let take = |key: &str, unreadable: &mut usize, malformed: &mut bool| -> Vec<Record> {
            match top.get(key) {
                None => Vec::new(),
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(|item| match item {
                        Value::Object(record) => Some(record.clone()),
                        _ => {
                            *unreadable += 1;
                            None
                        }
                    })
                    .collect(),
                Some(_) => {
                    *malformed = true;
                    Vec::new()
                }
            }
        };
        let (mut unreadable, mut malformed) = (0, false);
        store.accounts = take("accounts", &mut unreadable, &mut malformed);
        store.sessions = take("sessions", &mut unreadable, &mut malformed);
        store.unreadable = unreadable;
        store.malformed = malformed;
    }
    Ok(store)
}

/// The exact bytes `saveAccounts` writes: `JSON.stringify({ accounts,
/// sessions }, null, 2)` and one newline. Nothing else at the top level
/// survives, and the `unreadable` count is never written.
fn accounts_body(store: &AccountsFile) -> String {
    let mut top = Map::new();
    top.insert("accounts".into(), Value::Array(store.accounts.iter().cloned().map(Value::Object).collect()));
    top.insert("sessions".into(), Value::Array(store.sessions.iter().cloned().map(Value::Object).collect()));
    let mut body = stringify_pretty(&Value::Object(top));
    body.push('\n');
    body
}

/// `saveAccounts` (accounts.md §3.3, with fix 3: the temp file is removed on
/// failure and synced before the rename). Blocking.
pub fn save_accounts(file: &Path, store: &AccountsFile) -> Result<(), AccountsError> {
    make_parent(file)?;
    let temporary = with_suffix(file, &format!(".{}.tmp", random_hex(6)));
    let body = accounts_body(store);
    let written = write_temporary(&temporary, body.as_bytes())
        .and_then(|()| fs::rename(&temporary, file).map_err(|error| fs_error(&error, "rename", &temporary)));
    if let Err(error) = written {
        // The temporary file holds every password hash; Node leaves it behind
        // on a failed write, and nothing ever cleans it up.
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    sync_folder(file);
    Ok(())
}

/// Writes `body` to a new file readable by its owner only, and syncs it, so the
/// rename that follows can never land an empty or partial file.
fn write_temporary(temporary: &Path, body: &[u8]) -> Result<(), AccountsError> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut handle = options.open(temporary).map_err(|error| fs_error(&error, "open", temporary))?;
    handle.write_all(body).map_err(|error| fs_error(&error, "write", temporary))?;
    handle.sync_all().map_err(|error| fs_error(&error, "fsync", temporary))?;
    Ok(())
}

/// Makes the rename itself durable. Only Unix can open a folder to sync it, and
/// a failure here changes nothing about what was written, so it is ignored.
fn sync_folder(file: &Path) {
    #[cfg(unix)]
    {
        let folder = match file.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => parent,
            _ => Path::new("."),
        };
        if let Ok(handle) = fs::File::open(folder) {
            let _ = handle.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = file;
}

/// Milliseconds since the epoch of a file's modification time, as Node's
/// `mtimeMs` (fractional, though only the comparison with now matters here).
fn mtime_ms(meta: &fs::Metadata) -> Option<f64> {
    let modified = meta.modified().ok()?;
    Some(match modified.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_secs_f64() * 1000.0,
        Err(before) => -(before.duration().as_secs_f64() * 1000.0),
    })
}

/// Removes the lock when the work is done, whatever way it ends: a panic in
/// the work must not leave a lock that blocks every write for ten seconds.
struct LockGuard {
    lock: PathBuf,
    handle: Option<fs::File>,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        // Closed first, so Windows can delete it outright.
        drop(self.handle.take());
        let _ = fs::remove_file(&self.lock);
    }
}

/// Creates the lock file if nobody holds it. `Ok(None)` means it is held.
fn try_create_lock(lock: &Path) -> Result<Option<fs::File>, AccountsError> {
    // Node's `open(lock, 'wx')`: O_CREAT | O_EXCL, mode 0666 less the umask.
    // std opens with every share flag on Windows, FILE_SHARE_DELETE included,
    // so the owner's handle never stops a stale takeover from deleting it.
    match fs::OpenOptions::new().write(true).create_new(true).open(lock) {
        Ok(handle) => Ok(Some(handle)),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(None),
        // A lock deleted on Windows while its owner still has it open is
        // "delete pending", and creating it again is refused as access denied
        // until the owner closes it. That is a held lock, not a failure.
        #[cfg(windows)]
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => Ok(None),
        Err(error) => Err(fs_error(&error, "open", lock)),
    }
}

/// 15 to 34 ms, as Node's `15 + Math.floor(Math.random() * 20)`: jittered so
/// two waiting processes do not keep colliding in step.
fn lock_backoff() -> Duration {
    let mut byte = [0u8; 1];
    fill_random(&mut byte);
    Duration::from_millis(15 + u64::from(byte[0]) % 20)
}

/// `withFileLock`: `work` runs while `<file>.lock` is held (accounts.md §3.4).
/// Blocking; it sleeps between tries.
pub fn with_file_lock<T>(file: &Path, work: impl FnOnce() -> Result<T, AccountsError>) -> Result<T, AccountsError> {
    let lock = with_suffix(file, ".lock");
    make_parent(file)?;
    let deadline = now_ms() + LOCK_WAIT_MS;
    loop {
        if let Some(handle) = try_create_lock(&lock)? {
            let _guard = LockGuard { lock: lock.clone(), handle: Some(handle) };
            return work();
        }
        let held = fs::metadata(&lock).ok();
        if let Some(stamp) = held.as_ref().and_then(mtime_ms)
            && now_ms() as f64 - stamp > LOCK_STALE_MS as f64
        {
            // Whoever held this is gone: the guarded region is one read and
            // one write of a small file, far shorter than ten seconds. Taken at
            // once, without waiting or looking at the deadline, as Node does.
            match fs::remove_file(&lock) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(fs_error(&error, "rm", &lock)),
            }
            continue;
        }
        if now_ms() > deadline {
            return Err(AccountsError::new(format!(
                "Could not get exclusive access to {}: {} has been held for too long.",
                path_text(file),
                path_text(&lock)
            )));
        }
        std::thread::sleep(lock_backoff());
    }
}

/// What a change made by [`update_accounts`] wants done with the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change<T> {
    /// Write the changed store, then return the value.
    Write(T),
    /// Write nothing (Node's `UNCHANGED`), and return the value.
    Unchanged(T),
}

/// One queue per resolved accounts file, so writes from this process run one
/// at a time and in the order they were asked for. tokio's mutex is fair, which
/// gives Node's promise chain its first-come, first-served order.
static IN_PROCESS: LazyLock<Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The queue key: Node's `resolve(file)`, lexical, against the working folder.
fn queue_key(file: &Path) -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    resolve_lexical(&cwd, file)
}

/// The blocking body of [`update_accounts`]: lock, load, change, write.
fn update_blocking<T>(
    file: &Path,
    change: impl FnOnce(&mut AccountsFile) -> Result<Change<T>, AccountsError>,
) -> Result<T, AccountsError> {
    with_file_lock(file, || {
        // Read inside the lock: anything read before it could already be out
        // of date by the time the write happens.
        let mut store = load_accounts(file)?;
        match change(&mut store)? {
            Change::Unchanged(value) => Ok(value),
            Change::Write(value) => {
                // Node reads an `accounts` or `sessions` that is not an array
                // as empty, and the next write then throws it away. Reading it
                // that way is kept; destroying it is not.
                if store.malformed {
                    return Err(not_valid_json(file));
                }
                save_accounts(file, &store)?;
                Ok(value)
            }
        }
    })
}

/// `updateAccounts` (accounts.md §3.5): one at a time per resolved file within
/// this process, then under the file lock: load, apply `change`, and write
/// unless it answered [`Change::Unchanged`]. An error from `change` writes
/// nothing. Refuses to write a [`AccountsFile::malformed`] file (§9 fix 2).
pub async fn update_accounts<T, F>(file: &Path, change: F) -> Result<T, AccountsError>
where
    T: Send + 'static,
    F: FnOnce(&mut AccountsFile) -> Result<Change<T>, AccountsError> + Send + 'static,
{
    let key = queue_key(file);
    let queue = {
        let mut queues = IN_PROCESS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        Arc::clone(queues.entry(key.clone()).or_default())
    };
    let turn = Arc::clone(&queue).lock_owned().await;
    let owned_file = file.to_path_buf();
    // The turn moves into the blocking task, so it is held until the file work
    // is really over, even if the caller stops waiting for the answer.
    let outcome = tokio::task::spawn_blocking(move || {
        let result = update_blocking(&owned_file, change);
        drop(turn);
        result
    })
    .await;
    {
        // Dropped once nobody else is queued, so the table does not grow with
        // every file ever touched. Two references are the table's and ours.
        let mut queues = IN_PROCESS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(current) = queues.get(&key)
            && Arc::ptr_eq(current, &queue)
            && Arc::strong_count(&queue) == 2
        {
            queues.remove(&key);
        }
    }
    match outcome {
        Ok(result) => result,
        Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
        Err(_) => {
            Err(AccountsError::new(format!("{} could not be changed: the server is shutting down.", path_text(file))))
        }
    }
}

/* ------------------------------------------------------------------ *
 * Addresses
 * ------------------------------------------------------------------ */

/// `String(x ?? '').trim().toLowerCase()`: how an address is compared.
fn fold_email(text: &str) -> String {
    js_trim(text).to_lowercase()
}

/// `sameEmail`: JS-trimmed, lowercased, and compared; a stored value that is not
/// a string goes through `String(x ?? '')` first (accounts.md §3.6).
pub fn same_email(stored: Option<&Value>, typed: &str) -> bool {
    fold_email(&js_string_or_empty(stored)) == fold_email(typed)
}

/// `findAccount`: the index of the first account whose email matches.
pub fn find_account(accounts: &[Record], email: &str) -> Option<usize> {
    let wanted = fold_email(email);
    accounts.iter().position(|account| fold_email(&js_string_or_empty(account.get("email"))) == wanted)
}

/// C0 and C1 controls: what `plainText` strips and an address may not hold.
fn is_control(c: char) -> bool {
    matches!(c, '\u{0000}'..='\u{001F}' | '\u{007F}'..='\u{009F}')
}

/// `assertUsableEmail` (accounts.md §3.7), on an address already trimmed.
fn assert_usable_email(address: &str) -> Result<(), AccountsError> {
    let does_not_look = || AccountsError::new(format!("\"{address}\" does not look like an email address."));
    let length = js_len(address);
    if !(3..=254).contains(&length) {
        return Err(does_not_look());
    }
    if address.chars().any(is_control) {
        return Err(AccountsError::new("An email address cannot contain control characters."));
    }
    if address.chars().any(is_js_whitespace) {
        return Err(AccountsError::new("An email address cannot contain spaces."));
    }
    // One `@`, with something either side of it.
    match (address.find('@'), address.rfind('@')) {
        (Some(first), Some(last)) if first == last && first > 0 && first + 1 < address.len() => Ok(()),
        _ => Err(does_not_look()),
    }
}

/// The password rule shared by `addAccount` and `setPassword` (§3.8).
fn assert_usable_password(password: &str) -> Result<(), AccountsError> {
    if js_len(password) < MIN_PASSWORD_LENGTH {
        return Err(AccountsError::new(format!("The password must be at least {MIN_PASSWORD_LENGTH} characters.")));
    }
    Ok(())
}

/* ------------------------------------------------------------------ *
 * Passwords
 * ------------------------------------------------------------------ */

/// A password hashed for storage (accounts.md §3.9): `salt` and `hash` as padded
/// standard base64, and `kdf` as `{"N":32768,"r":8,"p":1,"keylen":64}`.
#[derive(Debug, Clone, PartialEq)]
pub struct HashedPassword {
    pub salt: String,
    pub hash: String,
    pub kdf: Value,
}

/// The `kdf` object of every new hash, in Node's key order.
fn default_kdf() -> Value {
    json!({ "N": SCRYPT_N, "r": SCRYPT_R, "p": SCRYPT_P, "keylen": SCRYPT_KEYLEN })
}

/// Keeps simultaneous scrypt runs to [`SCRYPT_CONCURRENCY`].
static SCRYPT_PERMITS: LazyLock<tokio::sync::Semaphore> =
    LazyLock::new(|| tokio::sync::Semaphore::new(SCRYPT_CONCURRENCY));

/// Runs `work` on a blocking thread once a scrypt permit is free.
async fn run_scrypt<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    // The semaphore is never closed, so acquiring cannot fail; if it somehow
    // did, running without a permit is better than refusing a sign-in.
    let _permit = SCRYPT_PERMITS.acquire().await.ok();
    match tokio::task::spawn_blocking(work).await {
        Ok(value) => value,
        Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
        Err(error) => panic!("a scrypt task was cancelled: {error}"),
    }
}

/// The blocking body of [`hash_password`].
fn hash_password_blocking(password: &str) -> HashedPassword {
    let mut salt = [0u8; 16];
    fill_random(&mut salt);
    let params = scrypt::Params::new(SCRYPT_N.trailing_zeros() as u8, SCRYPT_R as u32, SCRYPT_P as u32)
        .expect("the stored scrypt cost is valid");
    let mut derived = [0u8; SCRYPT_KEYLEN as usize];
    scrypt::scrypt(password.as_bytes(), &salt, &params, &mut derived).expect("64 bytes is a valid scrypt output");
    let engine = base64::engine::general_purpose::STANDARD;
    HashedPassword { salt: engine.encode(salt), hash: engine.encode(derived), kdf: default_kdf() }
}

/// `hashPassword`: a fresh 16-byte salt and scrypt with the constants above,
/// on a blocking thread.
pub async fn hash_password(password: &str) -> HashedPassword {
    let password = password.to_owned();
    run_scrypt(move || hash_password_blocking(&password)).await
}

/// Node's `validateUint32` / `validateInt32(_, _, 0)`: a JSON number that is an
/// integer from 0 to `max`. A string, a fraction or `null` is refused.
fn js_unsigned(value: &Value, max: u64) -> Option<u64> {
    let x = value.as_f64()?;
    if x.is_finite() && x.fract() == 0.0 && x >= 0.0 && x <= max as f64 { Some(x as u64) } else { None }
}

/// The scrypt cost a record asks for, checked as Node and OpenSSL check it,
/// before anything is allocated. `None` is a record no password can match.
fn scrypt_cost(kdf: &Value) -> Option<(scrypt::Params, usize)> {
    // `parameters.keylen` and friends: only an object has fields.
    let field = |name: &str| kdf.as_object().and_then(|object| object.get(name));
    let keylen = js_unsigned(field("keylen")?, i32::MAX as u64)?;
    // A missing N, r or p takes Node's own scrypt defaults, and so does 0
    // (lib/internal/crypto/scrypt.js); an explicit null is refused.
    let cost = |name: &str, default: u64| -> Option<u64> {
        match field(name) {
            None => Some(default),
            Some(value) => match js_unsigned(value, u32::MAX as u64)? {
                0 => Some(default),
                given => Some(given),
            },
        }
    };
    let n = cost("N", 16384)?;
    let r = cost("r", 8)?;
    let p = cost("p", 1)?;
    // §9 fix 1: a key this short (keylen 0 with an empty hash matched any
    // password in Node) proves nothing.
    if keylen < 16 {
        return None;
    }
    // OpenSSL's EVP_PBE_scrypt_ex, in its order, with Node's maxmem of 96 MiB.
    let (n, r, p) = (u128::from(n), u128::from(r), u128::from(p));
    if n < 2 || !n.is_power_of_two() {
        return None;
    }
    if p > ((1 << 30) - 1) / r {
        return None;
    }
    if 16 * r <= 63 && n >= 1u128 << (16 * r) {
        return None;
    }
    let b_len = 128 * r * p;
    if b_len > i32::MAX as u128 {
        return None;
    }
    let v_len = 128 * r * (n + 2);
    if b_len + v_len > u128::from(SCRYPT_MAXMEM) {
        return None;
    }
    let params = scrypt::Params::new(n.trailing_zeros() as u8, r as u32, p as u32).ok()?;
    Some((params, keylen as usize))
}

/// Node's `Buffer.from(s, 'base64')`: never fails; skips characters outside the
/// alphabet, takes `-` and `_` for `+` and `/`, stops at `=`, drops a trailing
/// partial sextet (accounts.md §3.9).
pub fn decode_base64_lenient(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3 + 3);
    let mut bits: u32 = 0;
    let mut count = 0;
    for c in s.chars() {
        let sextet = match c {
            'A'..='Z' => c as u32 - 'A' as u32,
            'a'..='z' => c as u32 - 'a' as u32 + 26,
            '0'..='9' => c as u32 - '0' as u32 + 52,
            '+' | '-' => 62,
            '/' | '_' => 63,
            '=' => break,
            // Node's decoder stops at a character outside the Basic
            // Multilingual Plane (measured on Node 22: "QU🔑JD" gives one
            // byte), while it skips any other stray character.
            c if c as u32 > 0xFFFF => break,
            _ => continue,
        };
        bits = (bits << 6) | sextet;
        count += 1;
        if count == 4 {
            out.extend_from_slice(&[(bits >> 16) as u8, (bits >> 8) as u8, bits as u8]);
            bits = 0;
            count = 0;
        }
    }
    match count {
        2 => out.push((bits >> 4) as u8),
        3 => out.extend_from_slice(&[(bits >> 10) as u8, (bits >> 2) as u8]),
        _ => {}
    }
    out
}

/// `verifyPassword` (accounts.md §3.9, with §9 fix 1). Every failure is
/// `false`: parameters come from the record, missing N/r/p take Node's defaults
/// (16384, 8, 1), and the memory check runs before any allocation. Blocking and
/// slow (tens of milliseconds); call [`verify_password`] from async code.
pub fn verify_password_blocking(password: &str, account: &Record) -> bool {
    let default = default_kdf();
    let kdf = match account.get("kdf") {
        None | Some(Value::Null) => &default,
        Some(kdf) => kdf,
    };
    let Some(Value::String(hash)) = account.get("hash") else { return false };
    let Some(Value::String(salt)) = account.get("salt") else { return false };
    let expected = decode_base64_lenient(hash);
    let salt = decode_base64_lenient(salt);
    let Some((params, keylen)) = scrypt_cost(kdf) else { return false };
    // scrypt always derives exactly `keylen` bytes, so a stored hash of any
    // other length can never match. Checking that first also keeps a hand-
    // edited keylen of two billion from allocating two gigabytes.
    if expected.len() < 16 || expected.len() != keylen {
        return false;
    }
    let mut derived = vec![0u8; keylen];
    if scrypt::scrypt(password.as_bytes(), &salt, &params, &mut derived).is_err() {
        return false;
    }
    bool::from(derived.ct_eq(&expected))
}

/// [`verify_password_blocking`] on a blocking thread, behind a small semaphore so
/// a burst of sign-ins cannot use unbounded memory (about 32 MiB each).
pub async fn verify_password(password: &str, account: &Record) -> bool {
    let password = password.to_owned();
    let account = account.clone();
    run_scrypt(move || verify_password_blocking(&password, &account)).await
}

/// A record no password can match, hashed at the same cost as a real one
/// (AC:363): 16 zero bytes of salt and 64 zero bytes of "hash".
static DECOY: LazyLock<Record> = LazyLock::new(|| {
    let engine = base64::engine::general_purpose::STANDARD;
    let mut decoy = Map::new();
    decoy.insert("salt".into(), Value::String(engine.encode([0u8; 16])));
    decoy.insert("hash".into(), Value::String(engine.encode([0u8; SCRYPT_KEYLEN as usize])));
    decoy.insert("kdf".into(), default_kdf());
    decoy
});

/// `verifyLogin` (accounts.md §3.10): the first matching account if the password
/// verifies; an unknown address still runs scrypt once against the decoy.
pub async fn verify_login(accounts: &[Record], email: &str, password: &str) -> Option<Record> {
    match find_account(accounts, email) {
        None => {
            // The same work as a wrong password, so the time taken does not say
            // which addresses have accounts.
            verify_password(password, &DECOY).await;
            None
        }
        Some(index) => {
            let account = &accounts[index];
            if verify_password(password, account).await { Some(account.clone()) } else { None }
        }
    }
}

/// `plainText`: `text` with U+0000-U+001F and U+007F-U+009F removed (AC:402-405).
/// The caller does the `String(x ?? '')`.
pub fn plain_text(text: &str) -> String {
    text.chars().filter(|&c| !is_control(c)).collect()
}

/// `addAccount` (accounts.md §3.11). `vault` is stored as its lexical
/// resolution. Returns the new record.
pub async fn add_account(file: &Path, email: &str, password: &str, vault: &Path) -> Result<Record, AccountsError> {
    let address = js_trim(email).to_string();
    assert_usable_email(&address)?;
    assert_usable_password(password)?;
    // Hashed before the lock is taken: it needs nothing from the file, and
    // holding the lock across it would stall every other write.
    let hashed = hash_password(password).await;
    let vault = path_text(&queue_key(vault));
    update_accounts(file, move |store| {
        // Checked inside the lock, so two of these at once cannot both pass.
        if find_account(&store.accounts, &address).is_some() {
            return Err(AccountsError::new(format!("There is already an account for {address}.")));
        }
        let mut account = Map::new();
        account.insert("id".into(), Value::String(random_base64url(9)));
        account.insert("email".into(), Value::String(address));
        account.insert("vault".into(), Value::String(vault));
        account.insert("salt".into(), Value::String(hashed.salt));
        account.insert("hash".into(), Value::String(hashed.hash));
        account.insert("kdf".into(), hashed.kdf);
        account.insert("createdAt".into(), Value::from(now_ms()));
        store.accounts.push(account.clone());
        Ok(Change::Write(account))
    })
    .await
}

/// `setPassword` (accounts.md §3.12): every session of the account is removed.
/// Returns the changed record.
pub async fn set_password(file: &Path, email: &str, password: &str) -> Result<Record, AccountsError> {
    assert_usable_password(password)?;
    let hashed = hash_password(password).await;
    let email = email.to_owned();
    update_accounts(file, move |store| {
        let Some(index) = find_account(&store.accounts, &email) else {
            return Err(AccountsError::new(format!("There is no account for {email}.")));
        };
        let account = &mut store.accounts[index];
        // Assigned in place: an existing field keeps its position and a
        // missing `kdf` is appended, as a JavaScript assignment does.
        account.insert("salt".into(), Value::String(hashed.salt));
        account.insert("hash".into(), Value::String(hashed.hash));
        account.insert("kdf".into(), hashed.kdf);
        let account = account.clone();
        // Signing every device out is the point: a password is changed because
        // it may be known.
        store.sessions.retain(|session| !js_strict_equal(session.get("accountId"), account.get("id")));
        Ok(Change::Write(account))
    })
    .await
}

/* ------------------------------------------------------------------ *
 * Sessions
 * ------------------------------------------------------------------ */

/// `sessionId`: the lowercase hex SHA-256 of the token's UTF-8 bytes (§5.2).
pub fn session_id(token: &str) -> String {
    crate::common::util::sha256_hex(token.as_bytes())
}

/// A session just made: the token goes to the device once and is never stored.
#[derive(Debug, Clone, PartialEq)]
pub struct NewSession {
    pub token: String,
    pub session: Record,
}

/// JavaScript's `===` between two fields of parsed JSON, where a missing field
/// is `undefined`. Objects and arrays are never equal: each parse makes a new one.
fn js_strict_equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        (Some(Value::Number(x)), Some(Value::Number(y))) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => false,
        },
        _ => false,
    }
}

/// JavaScript's `ToNumber` for a field of parsed JSON, as a comparison with a
/// number applies it: `undefined` is NaN, `null` is 0, a boolean 0 or 1, a
/// string is parsed as a numeric literal, an array becomes its joined text.
fn js_to_number(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => string_to_number(s),
        Some(array @ Value::Array(_)) => string_to_number(&crate::common::js::js_string(array)),
        Some(Value::Object(_)) => f64::NAN,
    }
}

/// `Number(text)`: the StringNumericLiteral grammar. Surrounding JS whitespace
/// is ignored; blank is 0; `Infinity`, decimals with an optional exponent, and
/// unsigned `0x`, `0o`, `0b` integers are numbers; anything else is NaN.
fn string_to_number(text: &str) -> f64 {
    let text = js_trim(text);
    if text.is_empty() {
        return 0.0;
    }
    let radix = |digits: &str, base: u32| -> f64 {
        if digits.is_empty() {
            return f64::NAN;
        }
        let mut value = 0.0f64;
        for c in digits.chars() {
            match c.to_digit(base) {
                Some(digit) => value = value * f64::from(base) + f64::from(digit),
                None => return f64::NAN,
            }
        }
        value
    };
    let lower_prefix = text.get(..2).map(str::to_ascii_lowercase);
    match lower_prefix.as_deref() {
        Some("0x") => return radix(&text[2..], 16),
        Some("0o") => return radix(&text[2..], 8),
        Some("0b") => return radix(&text[2..], 2),
        _ => {}
    }
    let (sign, unsigned) = match text.as_bytes()[0] {
        b'+' => (1.0, &text[1..]),
        b'-' => (-1.0, &text[1..]),
        _ => (1.0, text),
    };
    if unsigned == "Infinity" {
        return sign * f64::INFINITY;
    }
    // digits [. digits] [e [+-] digits], with digits on at least one side of
    // the point. Checked by hand, since Rust's parser also takes "inf" and "nan".
    let bytes = unsigned.as_bytes();
    let mut i = 0;
    let digits = |i: &mut usize| {
        let start = *i;
        while *i < bytes.len() && bytes[*i].is_ascii_digit() {
            *i += 1;
        }
        *i - start
    };
    let mut mantissa = digits(&mut i);
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        mantissa += digits(&mut i);
    }
    if mantissa == 0 {
        return f64::NAN;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        if digits(&mut i) == 0 {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    unsigned.parse::<f64>().map(|x| sign * x).unwrap_or(f64::NAN)
}

/// `session.expiresAt > now`, with JavaScript's comparison: NaN is never greater.
fn expires_after(session: &Record, now: i64) -> bool {
    js_to_number(session.get("expiresAt")) > now as f64
}

/// `createSession` (accounts.md §5.3): sweeps expired sessions and always writes.
/// `device` is the raw label (`String(header ?? body.device ?? 'a device')`);
/// it is cleaned here.
pub async fn create_session(
    file: &Path,
    account: &Record,
    device: &str,
    now: i64,
) -> Result<NewSession, AccountsError> {
    let token = random_base64url(32);
    // Cut by character, never inside one, and a label that is blank once its
    // control characters are gone is no label at all.
    let label: String = plain_text(device).chars().take(80).collect();
    let label = match js_trim(&label) {
        "" => DEFAULT_DEVICE.to_string(),
        trimmed => trimmed.to_string(),
    };
    let mut session = Map::new();
    session.insert("id".into(), Value::String(session_id(&token)));
    // `accountId: account.id`; JSON.stringify leaves out a field that is
    // undefined, so a record without an id gives a session without one.
    if let Some(id) = account.get("id") {
        session.insert("accountId".into(), id.clone());
    }
    session.insert("device".into(), Value::String(label));
    session.insert("createdAt".into(), Value::from(now));
    session.insert("expiresAt".into(), Value::from(now + SESSION_MS));
    let stored = session.clone();
    update_accounts(file, move |store| {
        // Expired sessions are swept here rather than on a timer: this is the
        // only moment the file is being rewritten anyway.
        store.sessions.retain(|existing| expires_after(existing, now));
        let owner = stored.get("accountId").cloned();
        let own = |existing: &Record| js_strict_equal(existing.get("accountId"), owner.as_ref());
        let mut surplus =
            store.sessions.iter().filter(|existing| own(existing)).count().saturating_sub(MAX_SESSIONS_PER_ACCOUNT - 1);
        store.sessions.retain(|existing| {
            if surplus > 0 && own(existing) {
                surplus -= 1;
                return false;
            }
            true
        });
        store.sessions.push(stored);
        Ok(Change::Write(()))
    })
    .await?;
    Ok(NewSession { token, session })
}

/// `accountForSession` (accounts.md §5.4), with JavaScript's comparison of a
/// hand-edited `expiresAt` (quirk 3). Returns the one account that owns the
/// session, or `None`.
pub fn account_for_session<'a>(store: &'a AccountsFile, token: &str, now: i64) -> Option<&'a Record> {
    if token.is_empty() {
        return None;
    }
    let id = session_id(token);
    let session =
        store.sessions.iter().find(|candidate| matches!(candidate.get("id"), Some(Value::String(s)) if *s == id))?;
    // `session.expiresAt <= now`: a missing or non-numeric value is NaN, which
    // is never `<=` anything, so such a session never expires here.
    if js_to_number(session.get("expiresAt")) <= now as f64 {
        return None;
    }
    // Two accounts sharing an id make the link unreadable; answering with
    // either would be a guess about whose notes these are.
    let mut owners =
        store.accounts.iter().filter(|account| js_strict_equal(account.get("id"), session.get("accountId")));
    match (owners.next(), owners.next()) {
        (Some(owner), None) => Some(owner),
        _ => None,
    }
}

/// `liveSessions` (AC:513): sessions whose `expiresAt` is greater than `now`,
/// compared as JavaScript compares (a numeric string counts, `null` and a
/// missing value never do).
pub fn live_sessions(store: &AccountsFile, now: i64) -> Vec<&Record> {
    store.sessions.iter().filter(|session| expires_after(session, now)).collect()
}

/// `revokeSession` (accounts.md §5.5): removes the token's sessions; writes
/// nothing when there were none. Returns whether anything was removed.
pub async fn revoke_session(file: &Path, token: &str) -> Result<bool, AccountsError> {
    let id = session_id(token);
    update_accounts(file, move |store| {
        let before = store.sessions.len();
        store.sessions.retain(|session| !matches!(session.get("id"), Some(Value::String(s)) if *s == id));
        // Reachable without credentials, so a token nobody has ever held must
        // not cost a write, nor the lock while it happens.
        if store.sessions.len() == before { Ok(Change::Unchanged(false)) } else { Ok(Change::Write(true)) }
    })
    .await
}

/// `accountProblems` (accounts.md §7): index to message, for `--list-accounts`.
pub fn account_problems(accounts: &[Record]) -> BTreeMap<usize, String> {
    let mut problems = BTreeMap::new();
    let mut addresses: HashSet<String> = HashSet::new();
    let mut ids: IndexMap<String, Vec<usize>> = IndexMap::new();
    for (index, account) in accounts.iter().enumerate() {
        // The first account with an address wins every sign-in; the later
        // ones can never be reached.
        if !addresses.insert(fold_email(&js_string_or_empty(account.get("email")))) {
            problems.insert(
                index,
                "another account already has this address, so this one can never be signed in to".to_string(),
            );
        }
        ids.entry(js_string_or_empty(account.get("id"))).or_default().push(index);
    }
    for shared in ids.values().filter(|shared| shared.len() >= 2) {
        for &index in shared {
            problems.insert(
                index,
                "this account shares its id with another, so no device can sign in to either".to_string(),
            );
        }
    }
    problems
}

/* ------------------------------------------------------------------ *
 * The sign-in limiter
 * ------------------------------------------------------------------ */

/// `limiterKey`: the email lowercased, at most 254 UTF-16 units (IX:209-211).
/// Where Node's cut would split a surrogate pair, the whole character is left
/// out instead, which the spec allows.
pub fn limiter_key(email: &str) -> String {
    let mut key = String::new();
    let mut units = 0;
    for c in email.to_lowercase().chars() {
        units += c.len_utf16();
        if units > 254 {
            break;
        }
        key.push(c);
    }
    key
}

/// One key's run of failures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AttemptRecord {
    pub failures: u32,
    pub last: i64,
}

/// `createAttemptLimiter` (accounts.md §6). Not thread-safe by itself; the server
/// uses it through [`SignInLimiter`].
#[derive(Debug, Clone)]
pub struct AttemptLimiter {
    pub free_attempts: u32,
    pub max_delay_ms: i64,
    pub forget_after_ms: i64,
    pub max_keys: usize,
    /// Oldest first; re-inserting a key moves it to the end (`shift_remove`, then insert).
    pub records: IndexMap<String, AttemptRecord>,
}

impl AttemptLimiter {
    /// A limiter with Node's defaults apart from the free attempts: 900 000 ms
    /// maximum delay, forgotten after 3 600 000 ms, at most 10 000 keys.
    pub fn new(free_attempts: u32) -> Self {
        AttemptLimiter {
            free_attempts,
            max_delay_ms: 900_000,
            forget_after_ms: 3_600_000,
            max_keys: 10_000,
            records: IndexMap::new(),
        }
    }

    /// How many keys are remembered (Node's `size`).
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// Whether no key is remembered.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// When `record`'s current wait, if any, is over (`lockedUntil`).
    fn locked_until(&self, record: &AttemptRecord) -> i64 {
        if record.failures <= self.free_attempts {
            return 0;
        }
        let doublings = record.failures - self.free_attempts - 1;
        // 1000 · 2^doublings, capped; past 2^40 the cap has long since won.
        let delay = if doublings >= 40 { self.max_delay_ms } else { self.max_delay_ms.min(1000i64 << doublings) };
        record.last.saturating_add(delay)
    }

    /// Whether `record` is serving a lock-out at `now`, which keeps it from
    /// being evicted ahead of fresh keys.
    fn is_locked(&self, record: &AttemptRecord, now: i64) -> bool {
        record.failures > self.free_attempts && self.locked_until(record) > now
    }

    /// Milliseconds until `key` may try again; 0 if it may now.
    pub fn retry_after(&mut self, key: &str, now: i64) -> i64 {
        let Some(record) = self.records.get(key).copied() else { return 0 };
        if now - record.last > self.forget_after_ms {
            self.records.shift_remove(key);
            return 0;
        }
        (self.locked_until(&record) - now).max(0)
    }

    /// Counts one failure for `key`, then prunes.
    pub fn fail(&mut self, key: &str, now: i64) {
        // Removed before it is inserted again, so the key moves to the newest
        // end and the order reads as recency.
        let previous = self.records.shift_remove(key);
        let failures = match previous {
            Some(record) if now - record.last <= self.forget_after_ms => record.failures.saturating_add(1),
            _ => 1,
        };
        self.records.insert(key.to_string(), AttemptRecord { failures, last: now });
        self.prune(now, key);
    }

    /// Forgets `key`.
    pub fn succeed(&mut self, key: &str) {
        self.records.shift_remove(key);
    }

    /// Keeps the map from being somewhere an anonymous caller can put things
    /// (AC:673-706): expired runs go first; then the least recently touched
    /// keys that are not serving a lock-out; then, only if every key held is
    /// locked out, the oldest of those. Never the key just counted.
    fn prune(&mut self, now: i64, except: &str) {
        let forget = self.forget_after_ms;
        self.records.retain(|_, record| now - record.last <= forget);
        if self.records.len() <= self.max_keys {
            return;
        }
        let mut excess = self.records.len() - self.max_keys;
        let locked: Vec<bool> = self.records.values().map(|record| self.is_locked(record, now)).collect();
        let mut position = 0;
        self.records.retain(|key, _| {
            let is_locked = locked[position];
            position += 1;
            if excess == 0 || key == except || is_locked {
                return true;
            }
            excess -= 1;
            false
        });
        if excess == 0 {
            return;
        }
        self.records.retain(|key, _| {
            if excess == 0 || key == except {
                return true;
            }
            excess -= 1;
            false
        });
    }
}

/// The server's two limiters (IX:610-611): per email key (5 free attempts) and
/// per peer address (25), behind one lock so a check and its count are atomic.
#[derive(Debug)]
pub struct SignInLimiter {
    inner: Mutex<(AttemptLimiter, AttemptLimiter)>,
}

impl SignInLimiter {
    pub fn new() -> Self {
        SignInLimiter { inner: Mutex::new((AttemptLimiter::new(5), AttemptLimiter::new(25))) }
    }

    /// Steps 6 and 7 of the sign-in route (http.md §6.2), atomically: if either key
    /// must wait, `Err(milliseconds)` (the larger wait) and nothing is counted;
    /// otherwise both keys are counted as failed, before the password is checked,
    /// and `Ok(())`.
    pub fn admit(&self, email_key: &str, address_key: &str, now: i64) -> Result<(), i64> {
        let mut guard = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let (by_email, by_address) = &mut *guard;
        // Both are asked, as Node's `Math.max(...limits.map(…))` asks both:
        // each may forget a run that has gone quiet.
        let wait = by_email.retry_after(email_key, now).max(by_address.retry_after(address_key, now));
        if wait > 0 {
            return Err(wait);
        }
        // Counted before the hash, so a burst of simultaneous attempts is
        // counted in full rather than all passing the check together.
        by_email.fail(email_key, now);
        by_address.fail(address_key, now);
        Ok(())
    }

    /// A successful sign-in clears both keys (quirk 2).
    pub fn succeed(&self, email_key: &str, address_key: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let (by_email, by_address) = &mut *guard;
        by_email.succeed(email_key);
        by_address.succeed(address_key);
    }
}

impl Default for SignInLimiter {
    fn default() -> Self {
        SignInLimiter::new()
    }
}

/* ------------------------------------------------------------------ *
 * The server's cache
 * ------------------------------------------------------------------ */

/// What identifies one version of the accounts file on disk. Node keys on
/// `mtimeMs` alone (quirk 7), which misses a change made in the same tick.
/// Every write replaces the file by a rename, so the file's identity changes
/// with each one; keying on it as well only ever reloads more often.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    identity: (u64, u64),
    #[cfg(not(unix))]
    identity: Option<SystemTime>,
}

impl FileStamp {
    fn of(meta: &fs::Metadata) -> Self {
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt as _;
            (meta.dev(), meta.ino())
        };
        #[cfg(not(unix))]
        let identity = meta.created().ok();
        FileStamp { modified: meta.modified().ok(), len: meta.len(), identity }
    }
}

/// The server's view of the accounts file, re-read only when it changes on
/// disk (accounts.md §4).
#[derive(Debug)]
pub struct AccountsCache {
    file: Option<PathBuf>,
    /// The last load and the stamp of the file it was read from.
    cached: Mutex<Option<(FileStamp, Arc<AccountsFile>)>>,
}

impl AccountsCache {
    /// `None` is "accounts off": [`Self::store`] then always answers an empty store.
    pub fn new(file: Option<PathBuf>) -> Self {
        AccountsCache { file, cached: Mutex::new(None) }
    }

    /// The file this cache reads, if accounts are on.
    pub fn file(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    /// `accountsStore()` (IX:622-647): the empty store when accounts are off or the
    /// file is missing; an error for any other `stat` failure and for every
    /// `loadAccounts` error. Never treats an unreadable file as empty.
    pub async fn store(&self) -> Result<Arc<AccountsFile>, AccountsError> {
        let Some(file) = self.file.clone() else { return Ok(Arc::new(AccountsFile::empty())) };
        let cached = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        let outcome =
            tokio::task::spawn_blocking(move || -> Result<Option<(FileStamp, Arc<AccountsFile>)>, AccountsError> {
                let meta = match fs::metadata(&file) {
                    Ok(meta) => meta,
                    // Only "there is no such file" is an empty store: the ordinary
                    // first run. Anything else is a file that is there and could
                    // not be looked at, and calling that empty would sign every
                    // device out with no explanation.
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                    Err(error) => {
                        return Err(AccountsError::new(format!(
                            "{} could not be read ({}).",
                            path_text(&file),
                            errno_name(&error)
                        )));
                    }
                };
                let stamp = FileStamp::of(&meta);
                if let Some((cached_stamp, store)) = cached
                    && cached_stamp == stamp
                {
                    return Ok(Some((stamp, store)));
                }
                Ok(Some((stamp, Arc::new(load_accounts(&file)?))))
            })
            .await;
        let loaded = match outcome {
            Ok(result) => result?,
            Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            Err(error) => return Err(AccountsError::new(format!("the accounts file could not be read ({error})."))),
        };
        match loaded {
            None => Ok(Arc::new(AccountsFile::empty())),
            Some((stamp, store)) => {
                *self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
                    Some((stamp, Arc::clone(&store)));
                Ok(store)
            }
        }
    }

    /// `forgetAccounts()`: after the server's own write, so the next request reloads.
    pub fn forget(&self) {
        *self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    const PASSWORD: &str = "correct horse battery staple";

    fn scratch() -> tempfile::TempDir {
        tempfile::Builder::new().prefix("spacelink-accounts-").tempdir().expect("a scratch folder")
    }

    fn record(value: Value) -> Record {
        match value {
            Value::Object(map) => map,
            other => panic!("not an object: {other}"),
        }
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    /// An account hashed at N=1024, which a debug build verifies in tens of
    /// milliseconds rather than the second and a half full cost takes.
    fn cheap_account(id: &str, email: &str, password: &str) -> Record {
        let salt = [7u8; 16];
        let mut hash = [0u8; 64];
        let params = scrypt::Params::new(10, 8, 1).unwrap();
        scrypt::scrypt(password.as_bytes(), &salt, &params, &mut hash).unwrap();
        record(json!({
            "id": id,
            "email": email,
            "vault": format!("/notes/{id}"),
            "salt": b64(&salt),
            "hash": b64(&hash),
            "kdf": {"N": 1024, "r": 8, "p": 1, "keylen": 64},
            "createdAt": 0,
        }))
    }

    /// A store holding `accounts`, written to `file`.
    fn seed(file: &Path, accounts: Vec<Record>) {
        save_accounts(file, &AccountsFile { accounts, ..AccountsFile::empty() }).unwrap();
    }

    fn read_text(file: &Path) -> String {
        fs::read_to_string(file).unwrap()
    }

    fn leftovers(folder: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".tmp") || name.ends_with(".lock"))
            .collect();
        names.sort();
        names
    }

    fn stamp(file: &Path) -> FileStamp {
        FileStamp::of(&fs::metadata(file).unwrap())
    }

    /* ---------------- scrypt ---------------- */

    #[test]
    fn scrypt_matches_node_test_vectors() {
        let account = |password_salt: &str, hash: &str| {
            record(json!({"salt": password_salt, "hash": hash, "kdf": {"N": 32768, "r": 8, "p": 1, "keylen": 64}}))
        };
        let first = account(
            "AAECAwQFBgcICQoLDA0ODw==",
            "eo40JB24mNWRdcaWU4xBdGepdf/laQaEJfFhiNMVnFj0PuNEj3nUd0jsmETzGZUn8qcsfAhkgx6BK+hi6clfog==",
        );
        assert!(verify_password_blocking("correct horse battery staple", &first));
        let second = account(
            "AAAAAAAAAAAAAAAAAAAAAA==",
            "iyIMRzDdVSqKl4gebQnGoti0ZaSbFt4ki630x7O7T5dBi+CTa2Qb3dv3ED4bNv3bY/ayOCkCLMOF6m6x2gRKPw==",
        );
        assert!(verify_password_blocking("pässwörd🔑", &second));
        assert!(!verify_password_blocking("passwörd🔑", &second));
    }

    #[test]
    fn verifies_against_the_parameters_the_record_carries() {
        // Node: scryptSync('old password', '0123456789abcdef', 64, {N: 1024, r: 8, p: 1}).
        let account = record(json!({
            "id": "a", "email": "old@example.com", "vault": "/x",
            "salt": b64(b"0123456789abcdef"),
            "hash": "PPGGAop7if6u9JGyYr3k8GUQxa9xE/YGjIO5gIcXQsWQCzfxQR7WuEchdivDF+rSJSAXqNOuONudQ9ZVeQ3iOA==",
            "kdf": {"N": 1024, "r": 8, "p": 1, "keylen": 64}, "createdAt": 0,
        }));
        assert!(verify_password_blocking("old password", &account));
        assert!(!verify_password_blocking("another password", &account));
        // Node: scryptSync('pw default', 16 × 0x07, 32, {N: 16384, r: 2, p: 3}).
        let odd = record(json!({
            "salt": b64(&[7u8; 16]),
            "hash": "5qYRLQ+0ESiQx8ssLGSHtPvl/LsI+BD0MYiJ7v2ou5w=",
            "kdf": {"N": 16384, "r": 2, "p": 3, "keylen": 32},
        }));
        assert!(verify_password_blocking("pw default", &odd));
    }

    #[test]
    fn missing_or_zero_costs_take_nodes_own_defaults() {
        // Node: scryptSync('pw default', 16 × 0x07, 64, {N: 16384, r: 8, p: 1}).
        let hash = "c4Fz1xFDPbOUCFxaKn5cj1moKXCrDwKmgCy2LLDDhhvDHMnnNAHt23i0ovz5sUifJ+goSVMEycYII8NunsQPTg==";
        for kdf in
            [json!({"keylen": 64}), json!({"N": 0, "r": 0, "p": 0, "keylen": 64}), json!({"N": 16384, "keylen": 64.0})]
        {
            let account = record(json!({"salt": b64(&[7u8; 16]), "hash": hash, "kdf": kdf.clone()}));
            assert!(verify_password_blocking("pw default", &account), "{kdf}");
        }
        // A missing keylen fails, and so does an explicit null for any cost.
        for kdf in [
            json!({"N": 16384, "r": 8, "p": 1}),
            json!({"N": null, "keylen": 64}),
            json!({"r": null, "keylen": 64}),
            json!({"keylen": null}),
        ] {
            let account = record(json!({"salt": b64(&[7u8; 16]), "hash": hash, "kdf": kdf.clone()}));
            assert!(!verify_password_blocking("pw default", &account), "{kdf}");
        }
    }

    #[test]
    fn a_missing_kdf_means_todays_cost() {
        let hashed = hash_password_blocking(PASSWORD);
        let account = record(json!({"salt": hashed.salt, "hash": hashed.hash, "kdf": null}));
        assert!(verify_password_blocking(PASSWORD, &account));
    }

    #[test]
    fn the_memory_check_matches_openssl_at_its_boundaries() {
        let cost = |n: Value, r: Value| scrypt_cost(&json!({"N": n, "r": r, "p": 1, "keylen": 64})).is_some();
        assert!(cost(json!(65536), json!(11)));
        assert!(!cost(json!(65536), json!(12)), "128·N·r alone would let this through");
        assert!(cost(json!(32768), json!(23)));
        assert!(!cost(json!(32768), json!(24)));
        assert!(!cost(json!(131072), json!(8)));
        assert!(!cost(json!(1u64 << 30), json!(8)), "a hand-edited N must not allocate");
        assert!(!cost(json!(1), json!(8)));
        assert!(!cost(json!(3), json!(8)));
        // RFC 7914's N < 2^(16r), which OpenSSL checks for small r.
        assert!(!cost(json!(65536), json!(1)));
        assert!(cost(json!(32768), json!(1)));
        // Types and ranges as Node validates them.
        assert!(!cost(json!("1024"), json!(8)));
        assert!(!cost(json!(1024.5), json!(8)));
        assert!(!cost(json!(-1024), json!(8)));
        assert!(!cost(json!(1u64 << 32), json!(8)));
        assert!(!cost(json!(1024), json!(true)));
        assert!(scrypt_cost(&json!({"N": 2, "r": 1, "p": (1u64 << 30) - 1, "keylen": 64})).is_none());
        assert!(scrypt_cost(&json!({"N": 1024, "keylen": 1u64 << 31})).is_none());
        assert!(scrypt_cost(&json!({"N": 1024, "keylen": -1})).is_none());
        assert!(scrypt_cost(&json!("N=1024")).is_none());
        assert!(scrypt_cost(&json!([1024, 8, 1, 64])).is_none());
    }

    #[test]
    fn answers_false_never_a_panic_for_a_record_that_makes_no_sense() {
        let broken = record(
            json!({"id": "a", "email": "a@b.c", "vault": "/x", "salt": "not base64 !!", "hash": "???", "createdAt": 0}),
        );
        assert!(!verify_password_blocking(PASSWORD, &broken));
        let mut negative = broken.clone();
        negative.insert("kdf".into(), json!({"N": -1, "r": 0, "p": 0, "keylen": 0}));
        assert!(!verify_password_blocking(PASSWORD, &negative));
        let good = cheap_account("a", "a@b.c", PASSWORD);
        for (field, value) in [
            ("hash", json!(5)),
            ("hash", Value::Null),
            ("salt", json!(["AAAA"])),
            ("salt", Value::Null),
            ("kdf", json!("cheap")),
        ] {
            let mut bad = good.clone();
            bad.insert(field.into(), value.clone());
            assert!(!verify_password_blocking(PASSWORD, &bad), "{field}: {value}");
        }
        let mut missing = good.clone();
        missing.shift_remove("salt");
        assert!(!verify_password_blocking(PASSWORD, &missing));
        // A hash cut short can never match, whatever the password.
        let mut short = good.clone();
        short.insert("hash".into(), json!(b64(&[0u8; 32])));
        assert!(!verify_password_blocking(PASSWORD, &short));
        assert!(verify_password_blocking(PASSWORD, &good));
    }

    #[test]
    fn an_empty_key_does_not_match_every_password() {
        // §9 fix 1: in Node, keylen 0 and hash "" derive and compare two empty
        // buffers, and any password signs in.
        let account = record(json!({"salt": "", "hash": "", "kdf": {"N": 1024, "r": 8, "p": 1, "keylen": 0}}));
        assert!(!verify_password_blocking("anything at all", &account));
        let short =
            record(json!({"salt": "", "hash": b64(&[1u8; 8]), "kdf": {"N": 1024, "r": 8, "p": 1, "keylen": 8}}));
        assert!(!verify_password_blocking("anything at all", &short));
    }

    #[tokio::test]
    async fn salts_every_hash_and_stores_todays_cost() {
        let (first, second) = (hash_password(PASSWORD).await, hash_password(PASSWORD).await);
        assert_ne!(first.salt, second.salt);
        assert_ne!(first.hash, second.hash);
        assert_eq!(first.salt.len(), 24);
        assert_eq!(first.hash.len(), 88);
        assert_eq!(crate::common::js::stringify(&first.kdf), r#"{"N":32768,"r":8,"p":1,"keylen":64}"#);
        // 128·N·r bytes per guess: below 32 MiB it is not worth having.
        let kdf = &first.kdf;
        assert!(128 * kdf["N"].as_u64().unwrap() * kdf["r"].as_u64().unwrap() >= 32 * 1024 * 1024);
        for stored in [first, second] {
            let account = record(json!({"salt": stored.salt, "hash": stored.hash, "kdf": stored.kdf}));
            assert!(verify_password(PASSWORD, &account).await);
            assert!(!verify_password(&format!("{PASSWORD} "), &account).await);
        }
    }

    #[test]
    fn decodes_base64_as_leniently_as_node() {
        assert_eq!(decode_base64_lenient("AAEC AwQF-_8="), [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0xfb, 0xff]);
        // Each of these is what Node 22's Buffer.from(s, 'base64') gives.
        let cases: &[(&str, &[u8])] = &[
            ("", b""),
            ("  ", b""),
            ("Q", b""),
            ("Q=", b""),
            ("QUJ", b"AB"),
            ("QUJ=", b"AB"),
            ("QUI=x", b"AB"),
            ("QUJDR", b"ABC"),
            ("QUJDRA", b"ABCD"),
            ("QU!JD", b"ABC"),
            ("Q.U.J.D", b"ABC"),
            ("QU\nJD", b"ABC"),
            ("Q\u{e9}UJD", b"ABC"),
            ("QU\u{100}JD", b"ABC"),
            ("QQ=QQ", b"A"),
            ("=QUJD", b""),
            ("QUJD====QUJD", b"ABC"),
            ("QUJD=RA==", b"ABC"),
            ("QUJD\u{1F511}RA==", b"ABC"),
            ("QU\u{1F511}JDRUZH", b"A"),
        ];
        for (input, expected) in cases {
            assert_eq!(decode_base64_lenient(input), *expected, "{input:?}");
        }
    }

    /* ---------------- addresses and labels ---------------- */

    #[test]
    fn session_ids_are_the_sha256_of_the_token() {
        assert_eq!(session_id(&"A".repeat(43)), "0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a");
    }

    #[test]
    fn folds_the_case_of_an_address_the_way_a_person_would() {
        assert!(same_email(Some(&json!("Me@Example.com")), " me@example.com "));
        assert!(!same_email(Some(&json!("me@example.com")), "me@example.org"));
        assert!(same_email(None, ""));
        assert!(same_email(Some(&Value::Null), "  "));
        // String(x) on hand-edited values.
        assert!(same_email(Some(&json!(5)), "5"));
        assert!(same_email(Some(&json!(true)), "TRUE"));
        assert!(same_email(Some(&json!({"a": 1})), "[object object]"));
        // JavaScript's trim keeps U+0085 and strips U+FEFF.
        assert!(same_email(Some(&json!("\u{feff}me@x.y")), "me@x.y"));
        assert!(!same_email(Some(&json!("\u{85}me@x.y")), "me@x.y"));
        let accounts = vec![
            record(json!({"id": "a", "email": "me@example.com"})),
            record(json!({"id": "b", "email": "YOU@example.com"})),
        ];
        assert_eq!(find_account(&accounts, "you@EXAMPLE.com"), Some(1));
        assert_eq!(find_account(&accounts, "nobody@example.com"), None);
    }

    #[test]
    fn refuses_an_address_that_would_forge_a_line_or_is_not_an_address() {
        let refused = |address: &str| assert_usable_email(js_trim(address)).unwrap_err().message;
        assert_eq!(refused("a@b.c\u{1b}[2K"), "An email address cannot contain control characters.");
        assert_eq!(
            refused("victim@example.com\n      notes  /x"),
            "An email address cannot contain control characters."
        );
        assert_eq!(refused("a@b.c\rimposter@example.com"), "An email address cannot contain control characters.");
        assert_eq!(refused("a@b.c\u{85}x"), "An email address cannot contain control characters.");
        assert_eq!(refused("tab@ex\u{a0}ample.com"), "An email address cannot contain spaces.");
        assert_eq!(refused("a b@example.com"), "An email address cannot contain spaces.");
        assert_eq!(refused("nobody"), "\"nobody\" does not look like an email address.");
        assert_eq!(refused("ab"), "\"ab\" does not look like an email address.");
        for bad in ["@example.com", "me@", "me@@example.com", "no-at-sign", "@", "a@b@c"] {
            assert!(refused(bad).contains("does not look like an email address"), "{bad}");
        }
        let long = format!("me@{}", "x".repeat(251));
        assert_eq!(js_len(&long), 254);
        assert!(assert_usable_email(&long).is_ok());
        assert!(assert_usable_email(&format!("{long}x")).is_err());
        for good in ["me@nas", "first.last+tag@example.co.uk", "o'brien@example.com", "me@[192.168.1.20]", "a@b"] {
            assert!(assert_usable_email(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn passwords_are_measured_in_utf16_units() {
        assert!(assert_usable_password("1234567").is_err());
        assert!(assert_usable_password("12345678").is_ok());
        assert!(assert_usable_password("🔑🔑🔑🔑").is_ok(), "an emoji counts two, as in JavaScript");
        assert_eq!(assert_usable_password("short").unwrap_err().message, "The password must be at least 8 characters.");
    }

    #[test]
    fn drops_control_characters_and_keeps_everything_else() {
        assert_eq!(plain_text("a Mac"), "a Mac");
        assert_eq!(plain_text("an iPhone \u{2014} Ana\u{2019}s"), "an iPhone \u{2014} Ana\u{2019}s");
        assert_eq!(plain_text("one\ntwo"), "onetwo");
        assert_eq!(plain_text("\u{1b}[31mred\u{1b}[0m"), "[31mred[0m");
        assert_eq!(plain_text("\u{7f}\u{80}\u{9f}\u{a0}"), "\u{a0}");
        assert_eq!(plain_text(""), "");
    }

    /* ---------------- the file ---------------- */

    #[test]
    fn a_missing_or_blank_file_is_an_empty_store() {
        let home = scratch();
        assert_eq!(load_accounts(&home.path().join("nothing.json")).unwrap(), AccountsFile::empty());
        for blank in ["", "  \n\t", "\u{feff}", "\u{feff}\u{3000}\n"] {
            let file = home.path().join("blank.json");
            fs::write(&file, blank).unwrap();
            assert_eq!(load_accounts(&file).unwrap(), AccountsFile::empty(), "{blank:?}");
        }
    }

    #[test]
    fn names_a_corrupt_file_rather_than_starting_with_no_accounts() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        for corrupt in ["{ this is not json", "this is not json at all\n", "\u{feff}{}", "{'accounts':[]}"] {
            fs::write(&file, corrupt).unwrap();
            assert_eq!(
                load_accounts(&file).unwrap_err().message,
                format!(
                    "{} is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every account.",
                    file.display()
                ),
                "{corrupt:?}"
            );
        }
    }

    #[test]
    fn says_a_folder_is_a_folder() {
        let home = scratch();
        let folder = home.path().join("not-a-file");
        fs::create_dir(&folder).unwrap();
        let message = load_accounts(&folder).unwrap_err().message;
        assert_eq!(
            message,
            format!("{} is a folder, not a file. --accounts wants the file the accounts live in.", folder.display())
        );
        assert!(!message.contains("EISDIR"));
    }

    #[cfg(unix)]
    #[test]
    fn names_a_failure_nobody_anticipated_with_its_code() {
        let home = scratch();
        let too_long = home.path().join("x".repeat(300));
        let message = load_accounts(&too_long).unwrap_err().message;
        assert_eq!(message, format!("{} could not be read (ENAMETOOLONG).", too_long.display()));
        let plain = home.path().join("plain");
        fs::write(&plain, "").unwrap();
        let through = plain.join("accounts.json");
        assert_eq!(
            load_accounts(&through).unwrap_err().message,
            format!("{} could not be read (ENOTDIR).", through.display())
        );
    }

    #[test]
    fn leaves_out_an_entry_that_is_not_a_record_and_counts_it() {
        let home = scratch();
        let file = home.path().join("damaged.json");
        fs::write(
            &file,
            r#"{"accounts":[null,{"id":"a","email":"me@example.com"},"me@example.com",["me@example.com"]],"sessions":[{"id":"s","accountId":"a"},null]}"#,
        )
        .unwrap();
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.accounts.len(), 1);
        assert_eq!(store.accounts[0]["id"], json!("a"));
        assert_eq!(store.sessions.len(), 1);
        assert_eq!(store.unreadable, 4);
        assert!(!store.malformed);
    }

    #[test]
    fn reads_odd_shapes_as_empty_and_only_present_non_arrays_as_malformed() {
        let home = scratch();
        let file = home.path().join("odd.json");
        for (text, malformed) in [
            ("null", false),
            ("[]", false),
            ("5", false),
            ("\"x\"", false),
            ("{}", false),
            (r#"{"accounts":{"a":1}}"#, true),
            (r#"{"accounts":[],"sessions":null}"#, true),
            (r#"{"sessions":"none"}"#, true),
        ] {
            fs::write(&file, text).unwrap();
            let store = load_accounts(&file).unwrap();
            assert!(store.accounts.is_empty() && store.sessions.is_empty(), "{text}");
            assert_eq!(store.unreadable, 0, "{text}");
            assert_eq!(store.malformed, malformed, "{text}");
        }
    }

    #[test]
    fn reads_lone_surrogates_and_invalid_utf8_as_node_does() {
        let home = scratch();
        let file = home.path().join("odd.json");
        let mut bytes = br#"{"accounts":[{"id":"a\ud800","email":""#.to_vec();
        bytes.extend_from_slice(&[0xff, 0xfe]);
        bytes.extend_from_slice(br#""}]}"#);
        fs::write(&file, bytes).unwrap();
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.accounts[0]["id"], json!("a\u{fffd}"));
        assert_eq!(store.accounts[0]["email"], json!("\u{fffd}\u{fffd}"));
    }

    #[test]
    fn rewrites_unknown_fields_key_order_and_numbers_as_javascript_does() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        fs::write(
            &file,
            r#"{"zeta":1,"accounts":[{"b":1,"10":2,"id":"x","email":"a@b.c","createdAt":1.7e12,"big":1e21,"neg":-0,"f":1.5,"nested":{"2":true,"1":null,"k":[]},"s":"\u0001\u007f\u2028é"},null,5],"sessions":[{"id":"s","expiresAt":1e3,"extra":{}}],"other":true}"#,
        )
        .unwrap();
        let store = load_accounts(&file).unwrap();
        save_accounts(&file, &store).unwrap();
        // What Node writes for the same file: JSON.stringify({accounts, sessions}, null, 2) + "\n".
        let expected = "{\n  \"accounts\": [\n    {\n      \"10\": 2,\n      \"b\": 1,\n      \"id\": \"x\",\n      \"email\": \"a@b.c\",\n      \"createdAt\": 1700000000000,\n      \"big\": 1e+21,\n      \"neg\": 0,\n      \"f\": 1.5,\n      \"nested\": {\n        \"1\": null,\n        \"2\": true,\n        \"k\": []\n      },\n      \"s\": \"\\u0001\u{7f}\u{2028}é\"\n    }\n  ],\n  \"sessions\": [\n    {\n      \"id\": \"s\",\n      \"expiresAt\": 1000,\n      \"extra\": {}\n    }\n  ]\n}\n";
        assert_eq!(read_text(&file), expected);
        assert_eq!(read_text(&file), accounts_body(&load_accounts(&file).unwrap()), "a second rewrite changes nothing");
    }

    #[test]
    fn writes_an_empty_store_as_node_does() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        save_accounts(&file, &AccountsFile { unreadable: 3, ..AccountsFile::empty() }).unwrap();
        assert_eq!(read_text(&file), "{\n  \"accounts\": [],\n  \"sessions\": []\n}\n");
    }

    #[cfg(unix)]
    #[test]
    fn makes_the_folder_it_needs_and_keeps_it_to_its_owner() {
        use std::os::unix::fs::PermissionsExt as _;
        let home = scratch();
        let nested = home.path().join("nested").join("deeper");
        let file = nested.join("accounts.json");
        save_accounts(&file, &AccountsFile::empty()).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&nested), 0o700, "anyone on the machine could walk into it");
        assert_eq!(mode(&home.path().join("nested")), 0o700);
        assert_eq!(mode(&file), 0o600);
    }

    #[test]
    fn is_written_whole_or_not_at_all_leaving_nothing_behind() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        save_accounts(&file, &AccountsFile::empty()).unwrap();
        save_accounts(&file, &AccountsFile::empty()).unwrap();
        assert!(leftovers(home.path()).is_empty());
        // A rename that fails (the target is a folder with something in it)
        // must not leave the password hashes behind in a temporary file.
        let blocked = home.path().join("blocked.json");
        fs::create_dir(&blocked).unwrap();
        fs::write(blocked.join("inside"), "x").unwrap();
        let store = AccountsFile { accounts: vec![cheap_account("a", "a@b.c", PASSWORD)], ..AccountsFile::empty() };
        assert!(save_accounts(&blocked, &store).is_err());
        assert!(leftovers(home.path()).is_empty(), "{:?}", leftovers(home.path()));
    }

    /* ---------------- the lock and the queue ---------------- */

    #[tokio::test]
    async fn writes_nothing_when_the_change_finds_nothing_to_do() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        seed(&file, vec![cheap_account("a", "me@example.com", PASSWORD)]);
        let before = stamp(&file);
        let text = read_text(&file);
        assert!(!revoke_session(&file, "a token nobody has ever held").await.unwrap());
        assert_eq!(stamp(&file), before, "a token that matched nothing rewrote the file");
        assert_eq!(update_accounts(&file, |store| Ok(Change::Unchanged(store.accounts.len()))).await.unwrap(), 1);
        assert_eq!(stamp(&file), before);
        // And the check is not vacuous: a write does replace it.
        update_accounts(&file, |_| Ok(Change::Write(()))).await.unwrap();
        assert_ne!(stamp(&file), before);
        assert_eq!(read_text(&file), text);
        assert!(leftovers(home.path()).is_empty());
    }

    #[tokio::test]
    async fn leaves_no_lock_behind_when_the_change_itself_fails() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let error = update_accounts(&file, |_| -> Result<Change<()>, _> { Err(AccountsError::new("no")) }).await;
        assert_eq!(error.unwrap_err().message, "no");
        assert!(!with_suffix(&file, ".lock").exists());
        assert!(!file.exists(), "a failed change wrote the file");
        assert_eq!(update_accounts(&file, |store| Ok(Change::Write(store.accounts.len()))).await.unwrap(), 0);
        assert!(file.exists());
        assert!(leftovers(home.path()).is_empty());
    }

    #[test]
    fn leaves_no_lock_behind_when_the_work_panics() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let outcome =
            std::panic::catch_unwind(|| with_file_lock(&file, || -> Result<(), AccountsError> { panic!("boom") }));
        assert!(outcome.is_err());
        assert!(!with_suffix(&file, ".lock").exists());
    }

    #[tokio::test]
    async fn takes_a_lock_left_behind_by_a_process_that_died() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let lock = with_suffix(&file, ".lock");
        let handle = fs::File::create(&lock).unwrap();
        handle.set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
        drop(handle);
        let started = std::time::Instant::now();
        assert_eq!(update_accounts(&file, |_| Ok(Change::Unchanged("went through"))).await.unwrap(), "went through");
        assert!(started.elapsed() < Duration::from_secs(2), "a stale lock was waited out instead of taken");
        assert!(!lock.exists());
    }

    #[tokio::test]
    async fn waits_for_a_lock_that_is_being_held_right_now() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let lock = with_suffix(&file, ".lock");
        fs::write(&lock, "").unwrap();
        let wrote = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&wrote);
        let target = file.clone();
        let blocked = tokio::spawn(async move {
            update_accounts(&target, move |_| {
                flag.store(true, Ordering::SeqCst);
                Ok(Change::Write(()))
            })
            .await
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!wrote.load(Ordering::SeqCst), "it wrote while somebody else held the lock");
        fs::remove_file(&lock).unwrap();
        blocked.await.unwrap().unwrap();
        assert!(wrote.load(Ordering::SeqCst));
        assert!(!lock.exists());
    }

    #[tokio::test]
    async fn gives_up_on_a_lock_held_for_too_long() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let lock = with_suffix(&file, ".lock");
        fs::write(&lock, "").unwrap();
        let started = std::time::Instant::now();
        let error = update_accounts(&file, |_| Ok(Change::Write(()))).await.unwrap_err();
        let waited = started.elapsed();
        assert_eq!(
            error.message,
            format!(
                "Could not get exclusive access to {}: {} has been held for too long.",
                file.display(),
                lock.display()
            )
        );
        assert!(waited >= Duration::from_millis(4900) && waited < Duration::from_secs(8), "{waited:?}");
        assert!(lock.exists(), "somebody else's lock was removed");
        assert!(!file.exists());
    }

    #[tokio::test]
    async fn runs_the_writes_of_one_process_in_the_order_they_were_asked_for() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let order = Arc::new(Mutex::new(Vec::new()));
        let mut tasks = Vec::new();
        for index in 0..6 {
            let (order, file) = (Arc::clone(&order), file.clone());
            tasks.push(tokio::spawn(async move {
                update_accounts(&file, move |store| {
                    order.lock().unwrap().push(index);
                    store.sessions.push(record(json!({"id": format!("s{index}")})));
                    Ok(Change::Write(()))
                })
                .await
            }));
        }
        for task in tasks {
            task.await.unwrap().unwrap();
        }
        assert_eq!(*order.lock().unwrap(), vec![0, 1, 2, 3, 4, 5]);
        assert_eq!(load_accounts(&file).unwrap().sessions.len(), 6);
        assert!(!IN_PROCESS.lock().unwrap().contains_key(&queue_key(&file)), "the queue was kept after the last write");
    }

    #[tokio::test]
    async fn refuses_to_write_over_arrays_that_are_not_arrays() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let original = r#"{"accounts":{"me":{"email":"me@example.com"}},"sessions":[]}"#;
        fs::write(&file, original).unwrap();
        let error = update_accounts(&file, |_| Ok(Change::Write(()))).await.unwrap_err();
        assert!(error.message.ends_with(
            "is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every account."
        ));
        assert_eq!(read_text(&file), original);
        // A change that writes nothing still answers, as in Node.
        assert!(!revoke_session(&file, "token").await.unwrap());
        assert_eq!(read_text(&file), original);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn keeps_every_session_when_several_devices_sign_in_at_once() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        let mut tasks = Vec::new();
        for index in 0..8 {
            let (file, account) = (file.clone(), account.clone());
            tasks.push(tokio::spawn(async move {
                create_session(&file, &account, &format!("device {index}"), now_ms()).await.unwrap()
            }));
        }
        let mut made = Vec::new();
        for task in tasks {
            made.push(task.await.unwrap());
        }
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.sessions.len(), 8);
        for session in made {
            assert_eq!(account_for_session(&store, &session.token, now_ms()).unwrap()["id"], json!("a"));
        }
    }

    #[tokio::test]
    async fn keeps_at_most_a_hundred_devices_signed_in_to_one_account() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        let other = cheap_account("b", "you@example.com", PASSWORD);
        seed(&file, vec![account.clone(), other.clone()]);
        create_session(&file, &other, "theirs", 1).await.unwrap();
        let mut tokens = Vec::new();
        for index in 0..MAX_SESSIONS_PER_ACCOUNT as i64 + 2 {
            tokens.push(create_session(&file, &account, &format!("device {index}"), 2 + index).await.unwrap().token);
        }
        let store = load_accounts(&file).unwrap();
        let mine: Vec<_> = store.sessions.iter().filter(|session| session["accountId"] == json!("a")).collect();
        assert_eq!(mine.len(), MAX_SESSIONS_PER_ACCOUNT);
        assert_eq!(mine[0]["device"], json!("device 2"));
        assert!(account_for_session(&store, &tokens[0], 10).is_none());
        assert!(account_for_session(&store, tokens.last().unwrap(), 10).is_some());
        assert!(store.sessions.iter().any(|session| session["device"] == json!("theirs")));
    }

    /* ---------------- accounts end to end ---------------- */

    #[tokio::test]
    async fn makes_an_account_readable_only_by_its_owner() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let vault = home.path().join("Notes").join("..").join("Notes");
        let account = add_account(&file, "  me@example.com\u{feff}", PASSWORD, &vault).await.unwrap();
        assert_eq!(account["email"], json!("me@example.com"));
        assert_eq!(account["vault"], json!(path_text(&home.path().join("Notes"))));
        let id = account["id"].as_str().unwrap();
        assert_eq!(id.len(), 12);
        assert!(id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        let keys: Vec<&str> = account.keys().map(String::as_str).collect();
        assert_eq!(keys, ["id", "email", "vault", "salt", "hash", "kdf", "createdAt"]);
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.accounts, vec![account.clone()]);
        let raw = read_text(&file);
        assert!(!raw.contains(PASSWORD) && !raw.contains("battery"));
        assert!(raw.contains(
            "\"kdf\": {\n        \"N\": 32768,\n        \"r\": 8,\n        \"p\": 1,\n        \"keylen\": 64\n      },"
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
        }
        // The right password, and nothing else, through the sign-in check.
        assert_eq!(verify_login(&store.accounts, "ME@EXAMPLE.COM", PASSWORD).await, Some(account.clone()));
        assert_eq!(verify_login(&store.accounts, "me@example.com", "not the password").await, None);
        assert_eq!(verify_login(&store.accounts, "nobody@example.com", PASSWORD).await, None);
        // A second account for the same address is refused, whatever the case.
        let error = add_account(&file, "ME@Example.COM", PASSWORD, &vault).await.unwrap_err();
        assert_eq!(error.message, "There is already an account for ME@Example.COM.");
        assert_eq!(load_accounts(&file).unwrap().accounts.len(), 1);
        assert!(leftovers(home.path()).is_empty());
    }

    #[tokio::test]
    async fn refuses_bad_input_before_hashing_anything() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let vault = home.path().join("Notes");
        let started = std::time::Instant::now();
        let error = add_account(&file, "me@example.com", "short", &vault).await.unwrap_err();
        assert_eq!(error.message, "The password must be at least 8 characters.");
        let error = add_account(&file, "nobody", "short", &vault).await.unwrap_err();
        assert_eq!(error.message, "\"nobody\" does not look like an email address.", "the address is checked first");
        let error = set_password(&file, "me@example.com", "tiny").await.unwrap_err();
        assert_eq!(error.message, "The password must be at least 8 characters.");
        assert!(started.elapsed() < Duration::from_millis(500), "scrypt ran for input that was refused");
        assert!(!file.exists());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn refuses_the_second_of_two_identical_accounts_made_at_once() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let vault = home.path().join("Notes");
        let (a, b) = tokio::join!(
            add_account(&file, "twin@example.com", PASSWORD, &vault),
            add_account(&file, "twin@example.com", PASSWORD, &vault)
        );
        assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
        assert_eq!(load_accounts(&file).unwrap().accounts.len(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn does_not_lose_a_session_to_an_account_being_made_beside_it() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        let vault = home.path().join("Notes");
        let (phone, made, laptop) = tokio::join!(
            create_session(&file, &account, "a phone", now_ms()),
            add_account(&file, "newcomer@example.com", PASSWORD, &vault),
            create_session(&file, &account, "a laptop", now_ms())
        );
        made.unwrap();
        laptop.unwrap();
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.accounts.len(), 2);
        assert_eq!(store.sessions.len(), 2);
        assert!(account_for_session(&store, &phone.unwrap().token, now_ms()).is_some());
    }

    #[tokio::test]
    async fn changes_a_password_in_place_and_signs_every_device_out() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let mut mine = cheap_account("a", "me@example.com", PASSWORD);
        mine.insert("note".into(), json!("kept"));
        mine.shift_remove("kdf");
        let theirs = cheap_account("b", "you@example.com", PASSWORD);
        seed(&file, vec![mine.clone(), theirs.clone()]);
        let phone = create_session(&file, &mine, "iPhone", now_ms()).await.unwrap();
        let laptop = create_session(&file, &mine, "MacBook", now_ms()).await.unwrap();
        let other = create_session(&file, &theirs, "theirs", now_ms()).await.unwrap();

        let error = set_password(&file, "nobody@example.com", "long enough").await.unwrap_err();
        assert_eq!(error.message, "There is no account for nobody@example.com.");
        let changed = set_password(&file, " ME@example.com ", "a different long password").await.unwrap();

        let store = load_accounts(&file).unwrap();
        // The record keeps its fields where they were; kdf, missing before, is appended.
        let keys: Vec<&str> = store.accounts[0].keys().map(String::as_str).collect();
        assert_eq!(keys, ["id", "email", "vault", "salt", "hash", "createdAt", "note", "kdf"]);
        assert_eq!(store.accounts[0], changed);
        assert_eq!(store.accounts[1], theirs);
        assert!(account_for_session(&store, &phone.token, now_ms()).is_none());
        assert!(account_for_session(&store, &laptop.token, now_ms()).is_none());
        assert_eq!(account_for_session(&store, &other.token, now_ms()).unwrap()["id"], json!("b"));
        assert!(verify_password("a different long password", &store.accounts[0]).await);
        assert!(!verify_password(PASSWORD, &store.accounts[0]).await);
    }

    /* ---------------- sessions ---------------- */

    #[tokio::test]
    async fn signs_a_device_in_and_never_writes_the_token_down() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        let made = create_session(&file, &account, "iPhone", 1_000).await.unwrap();
        assert_eq!(made.token.len(), 43);
        assert!(made.token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_eq!(
            made.session,
            record(
                json!({"id": session_id(&made.token), "accountId": "a", "device": "iPhone", "createdAt": 1000, "expiresAt": 1000 + SESSION_MS})
            )
        );
        let raw = read_text(&file);
        assert!(!raw.contains(&made.token));
        assert!(raw.contains(&session_id(&made.token)));
        let store = load_accounts(&file).unwrap();
        assert_eq!(store.sessions, vec![made.session.clone()]);
        assert_eq!(account_for_session(&store, &made.token, 1_000 + SESSION_MS - 1).unwrap()["id"], json!("a"));
        assert!(account_for_session(&store, &made.token, 1_000 + SESSION_MS).is_none());
        assert!(account_for_session(&store, "not-a-real-token", 1_000).is_none());
        assert!(account_for_session(&store, "", 1_000).is_none());
    }

    #[tokio::test]
    async fn sweeps_expired_sessions_when_the_next_one_is_made() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        create_session(&file, &account, "old", 0).await.unwrap();
        // Hand-edited sessions that JavaScript's `expiresAt > now` keeps or drops.
        let day = 24 * 60 * 60 * 1000;
        let now = SESSION_MS + day;
        update_accounts(&file, move |store| {
            for (id, expires) in [
                ("string", json!((now + 1).to_string())),
                ("null", Value::Null),
                ("text", json!("soon")),
                ("array", json!([now + 5])),
            ] {
                store.sessions.push(record(json!({"id": id, "device": id, "expiresAt": expires})));
            }
            store.sessions.push(record(json!({"id": "missing", "device": "missing"})));
            Ok(Change::Write(()))
        })
        .await
        .unwrap();
        create_session(&file, &account, "new", now).await.unwrap();
        let devices: Vec<Value> = load_accounts(&file).unwrap().sessions.iter().map(|s| s["device"].clone()).collect();
        assert_eq!(devices, [json!("string"), json!("array"), json!("new")]);
    }

    #[tokio::test]
    async fn signs_one_device_out_without_touching_the_others() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "me@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        let phone = create_session(&file, &account, "iPhone", now_ms()).await.unwrap();
        let laptop = create_session(&file, &account, "MacBook", now_ms()).await.unwrap();
        assert!(revoke_session(&file, &phone.token).await.unwrap());
        assert!(!revoke_session(&file, &phone.token).await.unwrap());
        let store = load_accounts(&file).unwrap();
        assert!(account_for_session(&store, &phone.token, now_ms()).is_none());
        assert_eq!(account_for_session(&store, &laptop.token, now_ms()).unwrap()["id"], json!("a"));
    }

    #[tokio::test]
    async fn cleans_the_label_a_device_signs_in_under() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let account = cheap_account("a", "label@example.com", PASSWORD);
        seed(&file, vec![account.clone()]);
        let label = |device: String| {
            let (file, account) = (file.clone(), account.clone());
            async move { create_session(&file, &account, &device, now_ms()).await.unwrap().session["device"].clone() }
        };
        // Cut by character: an emoji at the edge is kept whole, never halved.
        let keys = label(format!("a{}", "🔑".repeat(100))).await;
        let keys = keys.as_str().unwrap();
        assert_eq!(keys.chars().count(), 80);
        assert!(keys.ends_with('🔑'));
        for blank in ["", "   ", "\u{7}\u{0}", " \u{1b} ", "\u{feff}"] {
            assert_eq!(label(blank.to_string()).await, json!("a device"), "{blank:?}");
        }
        assert_eq!(label("a Mac".into()).await, json!("a Mac"));
        assert_eq!(
            label("a Mac\u{1b}[2K\u{1b}[Gsomething else\nnotes  /elsewhere".into()).await,
            json!("a Mac[2K[Gsomething elsenotes  /elsewhere")
        );
        // Trimmed after the cut, as Node does: eighty characters, then trim.
        assert_eq!(label(format!("{}b", " ".repeat(80))).await, json!("a device"));
        let stored = load_accounts(&file).unwrap();
        assert!(stored.sessions.iter().all(|s| !s["device"].as_str().unwrap().chars().any(is_control)));
    }

    #[tokio::test]
    async fn an_account_without_an_id_gives_a_session_without_one() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let mut account = cheap_account("a", "me@example.com", PASSWORD);
        account.shift_remove("id");
        seed(&file, vec![account.clone()]);
        let made = create_session(&file, &account, "x", now_ms()).await.unwrap();
        assert!(!made.session.contains_key("accountId"));
        // undefined === undefined, so in Node the session does reach it.
        let store = load_accounts(&file).unwrap();
        assert_eq!(account_for_session(&store, &made.token, now_ms()), Some(&account));
    }

    fn store_with(accounts: Vec<Record>, sessions: Vec<Record>) -> AccountsFile {
        AccountsFile { accounts, sessions, ..AccountsFile::empty() }
    }

    #[test]
    fn refuses_a_session_whose_account_cannot_be_told_apart() {
        let session = record(json!({"id": session_id("a-token"), "accountId": "same", "expiresAt": 10_000}));
        let twins = store_with(
            vec![cheap_account("same", "me@example.com", "x"), cheap_account("same", "them@example.com", "x")],
            vec![session],
        );
        assert!(account_for_session(&twins, "a-token", 0).is_none(), "a guess was made about whose notes these are");
        let session = record(json!({"id": session_id("a-token"), "accountId": "theirs", "expiresAt": 10_000}));
        let apart = store_with(
            vec![cheap_account("mine", "me@example.com", "x"), cheap_account("theirs", "them@example.com", "x")],
            vec![session],
        );
        assert_eq!(account_for_session(&apart, "a-token", 0).unwrap()["email"], json!("them@example.com"));
        // Ids are compared with ===: a number is not the string of it.
        let session = record(json!({"id": session_id("a-token"), "accountId": 7, "expiresAt": 10_000}));
        let typed = store_with(vec![record(json!({"id": "7"})), record(json!({"id": 7.0}))], vec![session]);
        assert_eq!(account_for_session(&typed, "a-token", 0).unwrap()["id"], json!(7.0));
        // Only the first session with the id counts.
        let first = record(json!({"id": session_id("t"), "accountId": "a", "expiresAt": 1}));
        let second = record(json!({"id": session_id("t"), "accountId": "a", "expiresAt": 10_000}));
        let doubled = store_with(vec![record(json!({"id": "a"}))], vec![first, second]);
        assert!(account_for_session(&doubled, "t", 5).is_none());
    }

    #[test]
    fn compares_a_hand_edited_expiry_as_javascript_does() {
        let now = 1_000_000;
        let alive = |expires: Option<Value>| {
            let mut session = record(json!({"id": session_id("t"), "accountId": "a"}));
            if let Some(expires) = expires {
                session.insert("expiresAt".into(), expires);
            }
            let store = store_with(vec![record(json!({"id": "a"}))], vec![session]);
            (account_for_session(&store, "t", now).is_some(), live_sessions(&store, now).len() == 1)
        };
        // (accountForSession lets it through, liveSessions keeps it)
        assert_eq!(alive(Some(json!(now + 1))), (true, true));
        assert_eq!(alive(Some(json!(now))), (false, false));
        assert_eq!(alive(Some(json!((now + 1) as f64 + 0.5))), (true, true));
        assert_eq!(alive(Some(Value::Null)), (false, false), "null is 0");
        assert_eq!(alive(Some(json!(true))), (false, false), "true is 1");
        assert_eq!(alive(Some(json!(" 2000000 "))), (true, true), "a numeric string is converted");
        assert_eq!(alive(Some(json!("0x1E8481"))), (true, true), "hex too: 2000001");
        assert_eq!(alive(Some(json!("10"))), (false, false));
        assert_eq!(alive(Some(json!(""))), (false, false), "a blank string is 0");
        assert_eq!(alive(Some(json!([]))), (false, false), "[] is ''");
        assert_eq!(alive(Some(json!([2_000_000]))), (true, true));
        // Quirk 3: NaN is never <= now, so these never expire for a request,
        // while the listing and the sweep treat them as expired.
        assert_eq!(alive(None), (true, false));
        assert_eq!(alive(Some(json!("soon"))), (true, false));
        assert_eq!(alive(Some(json!({"at": 1}))), (true, false));
        assert_eq!(alive(Some(json!([1, 2]))), (true, false));
        assert_eq!(alive(Some(json!("Infinity"))), (true, true));
    }

    #[test]
    fn converts_strings_to_numbers_as_javascript_does() {
        // Each expected value is Node's Number(text).
        let cases: &[(&str, f64)] = &[
            ("", 0.0),
            (" 12 ", 12.0),
            ("0x1A", 26.0),
            ("0X1a", 26.0),
            ("1e3", 1000.0),
            (".5", 0.5),
            ("5.", 5.0),
            ("+5", 5.0),
            ("-5", -5.0),
            ("Infinity", f64::INFINITY),
            ("-Infinity", f64::NEG_INFINITY),
            ("0b11", 3.0),
            ("0o17", 15.0),
            ("\u{a0} 7 \u{feff}", 7.0),
            ("00012", 12.0),
            ("1.5e+2", 150.0),
        ];
        for (text, expected) in cases {
            assert_eq!(string_to_number(text), *expected, "{text:?}");
        }
        for text in
            ["infinity", "inf", "NaN", "nan", "1_000", "-0x1", "0x", "1e", "abc", ".", "+", "\u{85} 7", "1 2", "e5"]
        {
            assert!(string_to_number(text).is_nan(), "{text:?}");
        }
    }

    /* ---------------- damaged files ---------------- */

    #[test]
    fn names_the_account_an_address_was_taken_from_and_only_that_one() {
        let shell =
            |id: &str, email: &str| record(json!({"id": id, "email": email, "salt": "", "hash": "", "kdf": {}}));
        let problems = account_problems(&[
            shell("a", "me@example.com"),
            shell("b", " ME@Example.com"),
            shell("c", "other@example.com"),
        ]);
        assert_eq!(
            problems,
            BTreeMap::from([(
                1,
                "another account already has this address, so this one can never be signed in to".to_string()
            )])
        );
        let shared = account_problems(&[
            shell("same", "one@example.com"),
            shell("same", "two@example.com"),
            shell("x", "one@example.com"),
        ]);
        let id_message = "this account shares its id with another, so no device can sign in to either";
        assert_eq!(shared.get(&0).map(String::as_str), Some(id_message));
        assert_eq!(shared.get(&1).map(String::as_str), Some(id_message));
        assert!(shared[&2].contains("already has this address"));
        // A missing id and an id of "" are the same text, as String(x ?? '') makes them.
        let blank = account_problems(&[record(json!({"email": "a@b.c"})), record(json!({"id": "", "email": "d@e.f"}))]);
        assert_eq!(blank.len(), 2);
        assert!(account_problems(&[shell("a", "one@example.com"), shell("b", "two@example.com")]).is_empty());
        assert!(account_problems(&[]).is_empty());
    }

    /* ---------------- the limiter ---------------- */

    #[test]
    fn lets_a_few_mistakes_through_then_doubles_the_wait() {
        let mut limiter = AttemptLimiter::new(5);
        let now = 1_000_000;
        for _ in 0..5 {
            assert_eq!(limiter.retry_after("me@example.com", now), 0);
            limiter.fail("me@example.com", now);
        }
        assert_eq!(limiter.retry_after("me@example.com", now), 0, "five failures are free");
        let mut waits = Vec::new();
        for _ in 0..12 {
            limiter.fail("me@example.com", now);
            waits.push(limiter.retry_after("me@example.com", now));
        }
        assert_eq!(
            waits,
            [1000, 2000, 4000, 8000, 16_000, 32_000, 64_000, 128_000, 256_000, 512_000, 900_000, 900_000]
        );
        assert_eq!(limiter.retry_after("me@example.com", now + 899_999), 1);
        assert_eq!(limiter.retry_after("me@example.com", now + 900_000), 0);
        for _ in 0..100 {
            limiter.fail("me@example.com", now);
        }
        assert_eq!(limiter.retry_after("me@example.com", now), 900_000, "the cap holds for a long run");
    }

    #[test]
    fn caps_the_wait_and_forgets_a_run_after_a_quiet_spell() {
        let mut capped = AttemptLimiter::new(5);
        capped.max_delay_ms = 60_000;
        for _ in 0..40 {
            capped.fail("me@example.com", 1_000_000);
        }
        assert!(capped.retry_after("me@example.com", 1_000_000) <= 60_000);

        let mut forgetful = AttemptLimiter::new(5);
        forgetful.forget_after_ms = 1000;
        for _ in 0..20 {
            forgetful.fail("me@example.com", 1_000_000);
        }
        assert!(forgetful.retry_after("me@example.com", 1_000_000) > 0);
        assert!(forgetful.retry_after("me@example.com", 1_001_000) > 0, "exactly the forget time is still remembered");
        assert_eq!(forgetful.retry_after("me@example.com", 1_002_000), 0);
        assert!(forgetful.is_empty(), "asking about a forgotten run deletes it");
        // A failure after the quiet spell starts a new run.
        for _ in 0..20 {
            forgetful.fail("me@example.com", 2_000_000);
        }
        forgetful.fail("me@example.com", 2_002_000);
        assert_eq!(forgetful.records["me@example.com"].failures, 1);
    }

    #[test]
    fn clears_the_run_the_moment_the_right_password_arrives_and_keeps_keys_apart() {
        let mut limiter = AttemptLimiter::new(5);
        for _ in 0..20 {
            limiter.fail("victim@example.com", 1_000_000);
        }
        assert!(limiter.retry_after("victim@example.com", 1_000_000) > 0);
        assert_eq!(limiter.retry_after("someone-else@example.com", 1_000_000), 0);
        limiter.succeed("victim@example.com");
        assert_eq!(limiter.retry_after("victim@example.com", 1_000_000), 0);
    }

    #[test]
    fn is_not_a_place_an_anonymous_caller_can_put_things() {
        let mut limiter = AttemptLimiter::new(5);
        limiter.max_keys = 50;
        for attempt in 0..5_000 {
            limiter.fail(&format!("made-up-{attempt}@example.com"), 1_000_000 + attempt);
        }
        assert!(limiter.len() <= 50);
        assert_eq!(limiter.records.keys().last().map(String::as_str), Some("made-up-4999@example.com"));
    }

    #[test]
    fn sweeps_runs_nobody_has_made_for_long_enough() {
        let mut limiter = AttemptLimiter::new(5);
        limiter.forget_after_ms = 1000;
        limiter.max_keys = 100;
        for index in 0..10 {
            limiter.fail(&format!("stale-{index}@example.com"), 5_000_000);
        }
        assert_eq!(limiter.len(), 10);
        limiter.fail("fresh@example.com", 5_010_000);
        assert_eq!(limiter.len(), 1);
    }

    #[test]
    fn keeps_a_lock_out_through_a_run_of_fresh_keys() {
        let t0 = 1_000_000;
        let mut limiter = AttemptLimiter::new(5);
        limiter.max_keys = 50;
        for _ in 0..12 {
            limiter.fail("victim@example.com", t0);
        }
        let wait = limiter.retry_after("victim@example.com", t0);
        assert!(wait > 60_000);
        for index in 0..60 {
            limiter.fail(&format!("nobody{index}@example.com"), t0 + 1);
        }
        assert_eq!(limiter.retry_after("victim@example.com", t0 + 2), wait - 2, "the lock-out was evicted");
        assert!(limiter.len() <= 50);
    }

    #[test]
    fn still_holds_the_cap_when_every_key_is_locked_out() {
        let t0 = 1_000_000;
        let mut limiter = AttemptLimiter::new(1);
        limiter.max_keys = 10;
        for key in 0..30 {
            for _ in 0..3 {
                limiter.fail(&format!("locked{key}"), t0 + key);
            }
        }
        assert_eq!(limiter.len(), 10);
        // The oldest went: what is left is the ten most recently locked.
        assert_eq!(limiter.records.keys().next().map(String::as_str), Some("locked20"));
    }

    #[test]
    fn evicts_the_least_recently_touched_fresh_key_not_the_locked_one() {
        let t0 = 1_000_000;
        let mut limiter = AttemptLimiter::new(1);
        limiter.max_keys = 3;
        for _ in 0..3 {
            limiter.fail("locked", t0);
        }
        limiter.fail("fresh-a", t0 + 1);
        limiter.fail("fresh-b", t0 + 2);
        limiter.fail("fresh-c", t0 + 3);
        assert!(limiter.retry_after("locked", t0 + 4) > 0, "the locked key was evicted");
        assert_eq!(limiter.len(), 3);
        let keys: Vec<&str> = limiter.records.keys().map(String::as_str).collect();
        assert_eq!(keys, ["locked", "fresh-b", "fresh-c"]);
        limiter.fail("fresh-b", t0 + 5);
        assert!(limiter.retry_after("fresh-b", t0 + 5) > 0);
        limiter.fail("fresh-a", t0 + 6);
        assert_eq!(limiter.retry_after("fresh-a", t0 + 6), 0);
    }

    #[test]
    fn never_evicts_the_key_just_counted() {
        let t0 = 1_000_000;
        let mut limiter = AttemptLimiter::new(5);
        limiter.max_keys = 10;
        for key in 0..10 {
            for _ in 0..7 {
                limiter.fail(&format!("locked{key}"), t0);
            }
        }
        for _ in 0..6 {
            limiter.fail("victim@example.com", t0 + 1);
        }
        assert!(limiter.retry_after("victim@example.com", t0 + 1) > 0, "the guessed-at key never accumulated a count");
        assert_eq!(limiter.len(), 10);
    }

    #[test]
    fn stops_protecting_a_key_once_its_lock_out_has_elapsed() {
        let t0 = 1_000_000;
        let mut limiter = AttemptLimiter::new(1);
        limiter.max_keys = 3;
        limiter.fail("was-locked", t0);
        limiter.fail("was-locked", t0);
        limiter.fail("fresh-a", t0 + 1);
        limiter.fail("fresh-b", t0 + 2);
        limiter.fail("fresh-c", t0 + 5000);
        assert_eq!(limiter.len(), 3);
        assert!(!limiter.records.contains_key("was-locked"));
        limiter.fail("fresh-a", t0 + 5001);
        assert!(limiter.retry_after("fresh-a", t0 + 5001) > 0, "fresh-a went instead of the key whose wait was over");
    }

    #[test]
    fn the_sign_in_limiter_counts_both_keys_before_the_password_is_checked() {
        let limiter = SignInLimiter::new();
        let now = 1_000_000;
        for _ in 0..6 {
            assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now), Ok(()));
        }
        // The seventh waits a second, and being refused is not counted.
        assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now), Err(1000));
        assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now + 400), Err(600));
        assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now + 1000), Ok(()));
        assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now + 1000), Err(2000));
        // Other emails may still be tried from the same address, up to its own
        // budget: seven counted so far, and 26 in all before it waits.
        for index in 0..19 {
            assert_eq!(limiter.admit(&format!("other{index}@example.com"), "10.0.0.1", now + 1000), Ok(()), "{index}");
        }
        assert_eq!(limiter.admit("fresh@example.com", "10.0.0.1", now + 1000), Err(1000));
        assert_eq!(limiter.admit("fresh@example.com", "10.0.0.2", now + 1000), Ok(()));
        // A success clears both keys (quirk 2).
        limiter.succeed("me@example.com", "10.0.0.1");
        assert_eq!(limiter.admit("me@example.com", "10.0.0.1", now + 1000), Ok(()));
        assert_eq!(limiter.admit("someone@example.com", "10.0.0.1", now + 1000), Ok(()));
    }

    #[test]
    fn the_wait_is_the_larger_of_the_two() {
        let limiter = SignInLimiter::new();
        let now = 1_000_000;
        for _ in 0..8 {
            limiter.admit("me@example.com", "a", now).unwrap_or(());
            limiter.inner.lock().unwrap().0.fail("me@example.com", now);
        }
        let email_wait = limiter.inner.lock().unwrap().0.retry_after("me@example.com", now);
        assert!(email_wait > 1000);
        assert_eq!(limiter.admit("me@example.com", "b", now), Err(email_wait));
    }

    #[test]
    fn limiter_keys_are_folded_and_bounded() {
        assert_eq!(limiter_key("Me@Example.COM"), "me@example.com");
        assert_eq!(limiter_key(&"A".repeat(300)), "a".repeat(254));
        // 253 units and then an emoji: the pair is not split.
        let edge = format!("{}🔑", "a".repeat(253));
        assert_eq!(limiter_key(&edge), "a".repeat(253));
        let fits = format!("{}🔑x", "a".repeat(252));
        assert_eq!(limiter_key(&fits), format!("{}🔑", "a".repeat(252)));
        assert_eq!(js_len(&limiter_key(&"🔑".repeat(200))), 254);
    }

    /* ---------------- the cache ---------------- */

    #[tokio::test]
    async fn the_cache_reads_the_file_again_only_when_it_changes() {
        let home = scratch();
        let file = home.path().join("accounts.json");
        let off = AccountsCache::new(None);
        assert_eq!(*off.store().await.unwrap(), AccountsFile::empty());
        assert!(off.file().is_none());

        let cache = AccountsCache::new(Some(file.clone()));
        assert_eq!(cache.file(), Some(file.as_path()));
        assert_eq!(*cache.store().await.unwrap(), AccountsFile::empty(), "a missing file is no accounts yet");

        seed(&file, vec![cheap_account("a", "me@example.com", PASSWORD)]);
        let first = cache.store().await.unwrap();
        assert_eq!(first.accounts.len(), 1);
        let again = cache.store().await.unwrap();
        assert!(Arc::ptr_eq(&first, &again), "an unchanged file was read again");

        // A write by anyone (here, as a terminal command would) is seen at once.
        seed(
            &file,
            vec![cheap_account("a", "me@example.com", PASSWORD), cheap_account("b", "you@example.com", PASSWORD)],
        );
        let changed = cache.store().await.unwrap();
        assert_eq!(changed.accounts.len(), 2);

        cache.forget();
        let reloaded = cache.store().await.unwrap();
        assert!(!Arc::ptr_eq(&changed, &reloaded));
        assert_eq!(*changed, *reloaded);

        fs::remove_file(&file).unwrap();
        assert_eq!(*cache.store().await.unwrap(), AccountsFile::empty());

        fs::write(&file, "{ not json").unwrap();
        assert!(cache.store().await.unwrap_err().message.contains("is not valid JSON"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_cache_never_calls_an_unreadable_file_empty() {
        let home = scratch();
        let plain = home.path().join("plain");
        fs::write(&plain, "").unwrap();
        let file = plain.join("accounts.json");
        let cache = AccountsCache::new(Some(file.clone()));
        assert_eq!(
            cache.store().await.unwrap_err().message,
            format!("{} could not be read (ENOTDIR).", file.display())
        );
    }

    #[test]
    fn names_io_errors_with_nodes_codes() {
        assert_eq!(errno_name(&io::Error::from(io::ErrorKind::NotFound)), "ENOENT");
        assert_eq!(errno_name(&io::Error::from(io::ErrorKind::PermissionDenied)), "EACCES");
        let missing = fs::read(scratch().path().join("missing")).unwrap_err();
        assert_eq!(errno_name(&missing), "ENOENT");
        let error = fs_error(&missing, "open", Path::new("/x/y"));
        assert_eq!(error.message, "ENOENT: no such file or directory, open '/x/y'");
    }
}
