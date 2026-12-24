//! Fetching the language model: once, and only when somebody asked for it. What is
//! sent is the address of a file and nothing else. The checksum is what is
//! trusted, not the address.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use ureq::Agent;
use ureq::http::header::{ACCEPT_ENCODING, CONTENT_RANGE, LOCATION, RANGE};
use ureq::tls::{RootCerts, TlsConfig};
use url::Url;

use super::files::{Manifest, ModelFile, is_right};
use crate::accounts::errno_name;
use crate::common::util::{path_text, random_hex};

/// How often a file is tried for, and how long it waits before each time but the first.
const WAITS: [Duration; 5] = if cfg!(test) {
    [
        Duration::ZERO,
        Duration::from_millis(1),
        Duration::from_millis(2),
        Duration::from_millis(4),
        Duration::from_millis(8),
    ]
} else {
    [Duration::ZERO, Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4), Duration::from_secs(8)]
};
/// After this long without a byte it is tried again.
const SILENCE: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 30_000 });
const MOST_REDIRECTS: usize = 5;
/// How soon it is noticed that nobody wants the model any more.
const LOOK_EVERY: Duration = Duration::from_millis(100);

/// The file that says somebody is fetching.
const LOCK: &str = "lock";
/// How long that counts without anything growing, and how often whoever has it
/// says that they are still there.
const LOCK_COUNTS: Duration = Duration::from_secs(60);
const LOCK_TOLD: Duration = Duration::from_secs(10);

/// Why there is no model, in a sentence. Where the server keeps its files is the
/// owner's business alone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub owner: String,
    pub others: String,
}

impl Problem {
    pub fn new(sentence: impl Into<String>) -> Problem {
        let sentence = sentence.into();
        Problem { others: sentence.clone(), owner: sentence }
    }
}

/// Fetches what is missing of the model. Blocks until it is there, or cannot be
/// had, or `stop` says so. `received` is how much is there so far.
pub fn fetch(
    folder: &Path,
    manifest: &Manifest,
    received: &AtomicU64,
    stop: &CancellationToken,
) -> Result<(), Problem> {
    let fetching = Fetching { folder, manifest, received, stop };
    fetching.make_folder().map_err(|error| fetching.not_saved(&error))?;
    let mut lock = Lock::take(folder, manifest).map_err(|error| fetching.not_saved(&error))?.ok_or_else(busy)?;
    let mut before = 0;
    for file in &manifest.files {
        received.store(before, Ordering::Relaxed);
        fetching.file(file, before, &mut lock)?;
        before += file.bytes;
        received.store(before, Ordering::Relaxed);
    }
    Ok(())
}

fn busy() -> Problem {
    Problem::new("The model is already being fetched.")
}

fn stopped() -> Problem {
    Problem::new("The model is no longer being fetched.")
}

/// How one try for a file ended.
enum Tried {
    /// All of it is there.
    Whole,
    /// It broke off. What came stays, and the next try goes on from there.
    CutShort,
}

struct Fetching<'a> {
    folder: &'a Path,
    manifest: &'a Manifest,
    received: &'a AtomicU64,
    stop: &'a CancellationToken,
}

impl Fetching<'_> {
    fn make_folder(&self) -> io::Result<()> {
        let mut making = fs::DirBuilder::new();
        making.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut making, 0o700);
        making.create(self.folder)
    }

    fn file(&self, file: &ModelFile, before: u64, lock: &mut Lock) -> Result<(), Problem> {
        let whole = self.folder.join(&file.name);
        if File::open(&whole).and_then(|mut open| is_right(&mut open, file)).unwrap_or(false) {
            return Ok(());
        }
        let path = part_of(self.folder, file);
        let mut opening = for_the_owner();
        opening.read(true).create(true).truncate(false);
        let mut part = opening.open(&path).map_err(|error| self.not_saved(&error))?;
        let mut tries = WAITS.iter();
        loop {
            let Some(wait) = tries.next() else {
                let from = &self.manifest.from;
                return Err(Problem::new(format!(
                    "The model could not be fetched from {from}. Check the internet connection and try again."
                )));
            };
            self.wait(*wait, lock)?;
            if let Tried::Whole = self.try_for(file, &mut part, before, lock)? {
                break;
            }
        }

        part.sync_all().map_err(|error| self.not_saved(&error))?;
        let right = part.seek(SeekFrom::Start(0)).and_then(|_| is_right(&mut part, file));
        // Windows renames and deletes no file that is open.
        drop(part);
        if !right.map_err(|error| self.not_saved(&error))? {
            let _ = fs::remove_file(&path);
            return Err(not_the_model());
        }
        lock.check()?;
        fs::rename(&path, &whole).map_err(|error| self.not_saved(&error))
    }

    fn try_for(&self, file: &ModelFile, part: &mut File, before: u64, lock: &mut Lock) -> Result<Tried, Problem> {
        let not_saved = |error: io::Error| self.not_saved(&error);
        let mut have = part.metadata().map_err(not_saved)?.len();
        if have > file.bytes {
            part.set_len(0).map_err(not_saved)?;
            have = 0;
        }
        if have == file.bytes {
            return Ok(Tried::Whole);
        }
        self.received.store(before + have, Ordering::Relaxed);

        let coming = ask(&file.url, have, self.manifest.loopback);
        let mut heard = Instant::now();
        loop {
            self.go_on(lock)?;
            let news = match coming.news.recv_timeout(LOOK_EVERY) {
                Ok(news) => news,
                Err(mpsc::RecvTimeoutError::Timeout) if heard.elapsed() < SILENCE => continue,
                Err(_) => return Ok(Tried::CutShort),
            };
            heard = Instant::now();
            match news {
                News::Status(200) => have = 0,
                News::Status(206) => {}
                News::Status(416) if have > 0 => {
                    // Whoever has it has something else by now.
                    part.set_len(0).map_err(not_saved)?;
                    return Ok(Tried::CutShort);
                }
                News::Status(status) => {
                    let from = &self.manifest.from;
                    return Err(Problem::new(format!("{from} answered {status} instead of the model.")));
                }
                News::ElsewhereInTheFile => {
                    // What is here cannot be gone on with, so the next try begins anew.
                    part.set_len(0).map_err(not_saved)?;
                    return Ok(Tried::CutShort);
                }
                News::Bytes(bytes) => {
                    if have + bytes.len() as u64 > file.bytes {
                        part.set_len(0).map_err(not_saved)?;
                        let _ = fs::remove_file(part_of(self.folder, file));
                        return Err(not_the_model());
                    }
                    if have == 0 {
                        part.set_len(0).map_err(not_saved)?;
                    }
                    let written = part.seek(SeekFrom::Start(have)).and_then(|_| part.write_all(&bytes));
                    written.map_err(not_saved)?;
                    have += bytes.len() as u64;
                    self.received.store(before + have, Ordering::Relaxed);
                }
                News::End => return Ok(if have == file.bytes { Tried::Whole } else { Tried::CutShort }),
            }
        }
    }

    fn wait(&self, how_long: Duration, lock: &mut Lock) -> Result<(), Problem> {
        let until = Instant::now() + how_long;
        loop {
            self.go_on(lock)?;
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            thread::sleep(left.min(LOOK_EVERY));
        }
    }

    /// Whether it still has somebody who wants it, and the right to.
    fn go_on(&self, lock: &mut Lock) -> Result<(), Problem> {
        if self.stop.is_cancelled() {
            return Err(stopped());
        }
        lock.tell()
    }

    fn not_saved(&self, error: &io::Error) -> Problem {
        if matches!(error.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded) {
            let megabytes = (self.manifest.bytes() as f64 / 1e6 + 0.5).floor();
            return Problem::new(format!("There is not enough room on the disk for the model ({megabytes} MB)."));
        }
        let code = errno_name(error);
        Problem {
            owner: format!("The model could not be saved in {} ({code}).", path_text(self.folder)),
            others: format!("The model could not be saved ({code})."),
        }
    }
}

fn not_the_model() -> Problem {
    Problem::new("What arrived is not the expected model, so it was thrown away. Try again.")
}

/// To write a file nobody else on this PC can read.
fn for_the_owner() -> OpenOptions {
    let mut opening = OpenOptions::new();
    opening.write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opening, 0o600);
    opening
}

fn part_of(folder: &Path, file: &ModelFile) -> PathBuf {
    folder.join(format!("{}.part", file.name))
}

/// What comes from the other side.
enum News {
    Status(u16),
    /// A part of the file, but not the one asked for.
    ElsewhereInTheFile,
    Bytes(Vec<u8>),
    End,
}

/// An answer that is on its way.
struct Coming {
    news: mpsc::Receiver<News>,
    agent: Agent,
}

impl Drop for Coming {
    /// Hangs up. An answer may go on for ever without a byte of the file, and the
    /// thread that reads it would do so too.
    fn drop(&mut self) {
        self.agent.clone().shutdown();
    }
}

/// Asks for a file from `have` on, on a thread of its own: looking up a name and
/// connecting cannot be called off, only left to themselves.
fn ask(address: &str, have: u64, loopback: bool) -> Coming {
    let (sender, news) = mpsc::sync_channel(4);
    let (address, agent) = (address.to_string(), agent());
    let coming = Coming { news, agent: agent.clone() };
    let asked = move || {
        // Whatever goes wrong, nothing more comes, and that is all there is to know.
        let _ = answer(&agent, &address, have, loopback, &sender);
    };
    // Without a thread the sender is gone at once, which reads as cut short.
    let _ = thread::Builder::new().name("fetch the model".into()).spawn(asked);
    coming
}

fn answer(
    agent: &Agent,
    address: &str,
    have: u64,
    loopback: bool,
    sender: &mpsc::SyncSender<News>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut address = Url::parse(address)?;
    let mut redirects = 0;
    let answer = loop {
        if !may_be_asked(&address, loopback) {
            return Err("not an address to fetch from".into());
        }
        let mut request = agent.get(address.as_str()).header(ACCEPT_ENCODING, "identity");
        if have > 0 {
            request = request.header(RANGE, format!("bytes={have}-"));
        }
        let answer = request.call()?;
        let status = answer.status().as_u16();
        let to = answer.headers().get(LOCATION).and_then(|to| to.to_str().ok());
        match to.filter(|_| matches!(status, 301 | 302 | 303 | 307 | 308)).map(|to| address.join(to)) {
            Some(Ok(next)) if redirects < MOST_REDIRECTS && may_be_asked(&next, loopback) => {
                redirects += 1;
                address = next;
            }
            _ => break answer,
        }
    };

    let status = answer.status().as_u16();
    if status == 206 {
        let range = answer.headers().get(CONTENT_RANGE).and_then(|range| range.to_str().ok()).unwrap_or_default();
        if have == 0 || !range.starts_with(&format!("bytes {have}-")) {
            sender.send(News::ElsewhereInTheFile)?;
            return Ok(());
        }
    }
    sender.send(News::Status(status))?;
    if !matches!(status, 200 | 206) {
        return Ok(());
    }
    let mut body = answer.into_body().into_reader();
    loop {
        let mut bytes = vec![0u8; 64 * 1024];
        let n = body.read(&mut bytes)?;
        if n == 0 {
            sender.send(News::End)?;
            return Ok(());
        }
        bytes.truncate(n);
        sender.send(News::Bytes(bytes))?;
    }
}

fn may_be_asked(address: &Url, loopback: bool) -> bool {
    address.scheme() == "https" || (loopback && address.scheme() == "http" && address.host_str() == Some("127.0.0.1"))
}

fn agent() -> Agent {
    // Deprecated for lacking post-quantum key exchange; still the provider that
    // builds on Windows without cmake or nasm, as for the server itself.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls = TlsConfig::builder()
        .root_certs(RootCerts::PlatformVerifier)
        .unversioned_rustls_crypto_provider(provider)
        .build();
    Agent::config_builder()
        .http_status_as_error(false)
        .proxy(None)
        // Each address it is sent on to is looked at first.
        .max_redirects(0)
        // No limit for the whole: it takes as long as something still comes.
        .timeout_resolve(Some(SILENCE))
        .timeout_connect(Some(SILENCE))
        .timeout_recv_response(Some(SILENCE))
        .timeout_per_read(Some(SILENCE))
        .timeout_per_write(Some(SILENCE))
        .tls_config(tls)
        .user_agent("SpaceLink")
        .build()
        .new_agent()
}

/// Who is fetching: written into the lock, so that whoever finds it can tell
/// whether they still do.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Holder {
    pid: u32,
    host: String,
    id: String,
}

/// The locks this process has. One with its number and not among them is from
/// before a restart: in a container every server has the same number.
static OURS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn ours() -> std::sync::MutexGuard<'static, Vec<String>> {
    OURS.lock().unwrap_or_else(|e| e.into_inner())
}

struct Lock {
    path: PathBuf,
    id: String,
    told: Instant,
}

impl Lock {
    /// `None` while somebody else has it.
    fn take(folder: &Path, manifest: &Manifest) -> io::Result<Option<Lock>> {
        let path = folder.join(LOCK);
        let lock = Lock { path, id: random_hex(8), told: Instant::now() };
        ours().push(lock.id.clone());
        let holder = Holder { pid: std::process::id(), host: host_name(), id: lock.id.clone() };
        for _ in 0..3 {
            match for_the_owner().create_new(true).open(&lock.path) {
                Ok(mut file) => {
                    let written = file.write_all(serde_json::to_string(&holder)?.as_bytes());
                    if written.is_err() {
                        // One that says nothing would count for a minute.
                        let _ = fs::remove_file(&lock.path);
                    }
                    return written.map(|()| Some(lock));
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    if !is_left_behind(folder, manifest) {
                        return Ok(None);
                    }
                    match fs::remove_file(&lock.path) {
                        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                        _ => {}
                    }
                }
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }

    fn is_ours(&self) -> bool {
        read_holder(&self.path).is_some_and(|holder| holder.id == self.id)
    }

    /// Whether it still is what it was made for: another may have taken over, or
    /// the model may have been removed, and this with it.
    fn check(&self) -> Result<(), Problem> {
        if self.is_ours() {
            return Ok(());
        }
        Err(if self.path.exists() { busy() } else { stopped() })
    }

    /// Says now and then that somebody is still here.
    fn tell(&mut self) -> Result<(), Problem> {
        if self.told.elapsed() < LOCK_TOLD {
            return Ok(());
        }
        self.told = Instant::now();
        self.check()?;
        if let Ok(file) = OpenOptions::new().write(true).open(&self.path) {
            let _ = file.set_modified(SystemTime::now());
        }
        Ok(())
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        if self.is_ours() {
            let _ = fs::remove_file(&self.path);
        }
        ours().retain(|id| *id != self.id);
    }
}

fn read_holder(path: &Path) -> Option<Holder> {
    let mut text = String::new();
    File::open(path).ok()?.take(4096).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok()
}

/// Whether whoever made the lock no longer fetches.
fn is_left_behind(folder: &Path, manifest: &Manifest) -> bool {
    let lock = folder.join(LOCK);
    if let Some(holder) = read_holder(&lock)
        && holder.host == host_name()
    {
        let gone =
            if holder.pid == std::process::id() { !ours().contains(&holder.id) } else { !is_running(holder.pid) };
        if gone {
            return true;
        }
    }
    let parts = manifest.files.iter().map(|file| part_of(folder, file));
    let grown = parts.chain([lock]).filter_map(|path| fs::metadata(path).ok()?.modified().ok()).max();
    let now = SystemTime::now();
    // From a clock that was wrong it may be in the future, which would count for ever.
    let far = |time: SystemTime| now.duration_since(time).unwrap_or_else(|ahead| ahead.duration()) > LOCK_COUNTS;
    grown.is_none_or(far)
}

/// This PC's name, as Node's `os.hostname()` has it.
#[cfg(unix)]
pub(super) fn host_name() -> String {
    let mut name = [0u8; 256];
    // SAFETY: it writes at most as many bytes as it is told there are.
    let failed = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } != 0;
    let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
    if failed { String::new() } else { String::from_utf8_lossy(&name[..end]).into_owned() }
}

#[cfg(not(unix))]
pub(super) fn host_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

/// Whether a process has this number. When that cannot be told, it has.
#[cfg(unix)]
fn is_running(pid: u32) -> bool {
    let Some(pid) = i32::try_from(pid).ok().filter(|pid| *pid > 0) else { return false };
    // SAFETY: signal 0 is never sent; it only asks whether one could be.
    let asked = unsafe { libc::kill(pid, 0) };
    asked == 0 || io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(windows)]
fn is_running(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: the handle is checked before it is used, and closed once.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return io::Error::last_os_error().raw_os_error() != Some(ERROR_INVALID_PARAMETER as i32);
        }
        let mut code = 0;
        let ended = GetExitCodeProcess(process, &mut code) != 0 && code != STILL_ACTIVE as u32;
        CloseHandle(process);
        !ended
    }
}

#[cfg(not(any(unix, windows)))]
fn is_running(_pid: u32) -> bool {
    true
}
