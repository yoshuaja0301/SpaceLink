//! The change feed: one context per vault folder, echo suppression, the folder
//! watchers, and the listener lists behind `GET /api/events`. The Rust form of
//! `createVault`, `vaultFor`, the watchers and `endStreams` in
//! `server/index.mjs`.
//!
//! Owner: **feed**. Spec: docs/rust-port/feed.md §1-§4, §5.4 (broadcast and
//! listeners), §5.6, §7-§8. The SSE response itself (`: connected`, the
//! `data:` framing, pings, the credential re-check) is the http owner's
//! (`crate::http`); this module hands it a [`Subscription`] that yields each
//! event's JSON and ends when the stream must end.
//!
//! Layout:
//! - this file: the contexts and their registry, the echo filter,
//!   `announce_change`, and the listener lists;
//! - `watch`: one task per context that takes the platform's watch through
//!   `notify`, waits for a missing folder, takes the watch again when the
//!   folder is replaced, and stops when the server does (feed.md §3.2);
//! - `tree`: the folder bookkeeping on top of that watch (feed.md §3.3), plain
//!   synchronous code over `std::fs`, tested with a fake watch.
//!
//! Threading: `notify` calls back on its own thread, and the callback only
//! forwards into an unbounded mpsc channel. The context's watch task drains it
//! and runs the tree on a blocking thread, one batch at a time; the paths the
//! tree passes on go, in order, to the context's announcer task, which runs
//! `announce_change` strictly one at a time (feed.md §3.7). The listener list
//! and the echo maps sit behind `std::sync::Mutex`es that are never held across
//! an `.await`.
//!
//! Two deliberate differences from Node, both fixes the spec asks for or allows:
//! `WatchMode::Recursive` keeps the same per-folder file sets as folders mode,
//! so a folder that goes or arrives is announced file by file on every platform
//! (feed.md §8, fix 2); and a slow change stream is ended rather than buffered
//! without limit (fix 1). A name that is not valid Unicode is never watched or
//! announced, since no device could address it.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::common::util::resolve_from_cwd;
use crate::common::{ChangeEvent, VaultError, WatchMode};
use crate::vault::{ResolvedPath, VaultStore};

mod tree;
mod watch;

pub(crate) use tree::file_id;

/// The echo window: an event the server itself caused, seen again by the watcher
/// within this long, is dropped (feed.md §1, §4).
pub const ECHO_WINDOW_MS: i64 = 4_000;
/// The longest wait before looking for a missing vault folder again, and how
/// often to check that the watched folder is still the same one.
pub const WATCH_RETRY_MS: u64 = 5_000;
/// The first wait before taking a lost watch again; each one after it is twice
/// as long. A folder swapped for another in two steps is missing for a moment
/// only, and is picked up as soon as it is back.
pub const WATCH_FIRST_RETRY_MS: u64 = 100;
/// The longest wait between tries when the folder is there and watching it
/// fails (a permission, the system out of watches), and how long a watch has to
/// hold before the wait starts over.
pub const WATCH_FAILING_RETRY_MS: u64 = 60_000;
/// How often, at most, a big attachment is announced while it changes. Each
/// chunk of one being copied in is a change, and nothing is read to slow them.
const BIG_FILE_EVERY: Duration = Duration::from_millis(1_000);
/// How many events may wait for one slow change stream before it is ended
/// (feed.md §8, fix 1). The client reconnects and catches up, so nothing is lost.
pub const LISTENER_QUEUE: usize = 1_024;

/// Echo suppression (feed.md §4.1): which changes the server made itself, so the
/// watcher's report of them is not announced a second time.
///
/// Each method has an `_at` twin taking the time explicitly, for tests.
#[derive(Debug, Default)]
pub struct EchoFilter {
    state: Mutex<EchoState>,
}

#[derive(Debug, Default)]
struct EchoState {
    /// `recentWrites`: every hash noted per path in the last 4 s, oldest first.
    recent_writes: HashMap<String, Vec<Noted>>,
    /// `recentRemoves`: when a path was last announced as gone.
    recent_removes: HashMap<String, i64>,
    /// `lastLanded`: the `seq` of the change that landed last.
    last_landed: u64,
}

/// One entry of `recentWrites`.
#[derive(Debug, Clone, PartialEq)]
struct Noted {
    hash: String,
    at: i64,
    /// When the change landed on disk, counted across every path, so the watcher
    /// can tell which had landed before it began to read a file and which may
    /// have since ([`EchoFilter::note_seen`]). `None` while it has not landed.
    seq: Option<u64>,
}

impl EchoState {
    fn forget_expired(&mut self, now: i64) {
        self.recent_writes.retain(|_, writes| {
            writes.retain(|noted| now - noted.at <= ECHO_WINDOW_MS);
            !writes.is_empty()
        });
    }
}

impl EchoFilter {
    pub fn new() -> Self {
        EchoFilter::default()
    }

    /// `noteOwnWrite(path, hash)`: `hash == ""` means "gone". The store's
    /// before-change hook and the watcher's upsert call it.
    pub fn note_own_write(&self, path: &str, hash: &str) {
        self.note_own_write_at(path, hash, crate::common::util::now_ms())
    }

    pub fn note_own_write_at(&self, path: &str, hash: &str, now: i64) {
        let mut state = self.lock();
        state.recent_writes.entry(path.to_string()).or_default().push(Noted {
            hash: hash.to_string(),
            at: now,
            seq: None,
        });
        state.forget_expired(now);
        if !hash.is_empty() {
            state.recent_removes.remove(path);
        }
    }

    /// `noteLanded(path, hash)`: that change is on disk now, or failed. The
    /// store's after-change hook. Told nothing, the watcher took a save noted but
    /// not in place yet for one the file it read had replaced, forgot it, and
    /// announced it as nobody's when it did land.
    pub fn note_landed(&self, path: &str, hash: &str) {
        let mut state = self.lock();
        state.last_landed += 1;
        let seq = state.last_landed;
        for noted in state.recent_writes.get_mut(path).into_iter().flatten() {
            if noted.seq.is_none() && noted.hash == hash {
                noted.seq = Some(seq);
            }
        }
    }

    /// `lastLanded`: taken by the watcher before it reads a file, and handed back
    /// to [`Self::note_seen`].
    pub fn mark(&self) -> u64 {
        self.lock().last_landed
    }

    /// `noteSeen(path, hash, mark)`: the watcher found `hash` at `path` (or
    /// nothing, for `""`) and it was nobody's echo. What had landed at the path
    /// before the watcher began to read it (`mark`) is behind what the file
    /// holds now, so it is forgotten: kept, an editor's undo back to the text an
    /// API save wrote a moment ago, or a second delete of a note the API deleted
    /// and the host put back, was taken for that save's echo and never
    /// announced. Saves not landed by then may still be on their way, and stay.
    pub fn note_seen(&self, path: &str, hash: &str, mark: u64) {
        self.note_seen_at(path, hash, mark, crate::common::util::now_ms())
    }

    pub fn note_seen_at(&self, path: &str, hash: &str, mark: u64, now: i64) {
        let mut state = self.lock();
        let mut writes: Vec<Noted> = Vec::new();
        if !hash.is_empty() {
            writes.push(Noted { hash: hash.to_string(), at: now, seq: Some(mark) });
        }
        if let Some(earlier) = state.recent_writes.remove(path) {
            writes.extend(earlier.into_iter().filter(|noted| noted.seq.is_none_or(|seq| seq > mark)));
        }
        if !writes.is_empty() {
            state.recent_writes.insert(path.to_string(), writes);
        }
        state.forget_expired(now);
        if !hash.is_empty() {
            state.recent_removes.remove(path);
        }
    }

    /// `isOwnEcho(path, hash, mark)`: whether what the watcher found at `path` is
    /// what an API call put there.
    ///
    /// An earlier save found again after a later one had landed is no echo: the
    /// later one replaced it on disk, so somebody has put it back since (an editor
    /// on the sharing PC still holding the older text, a backup restored).
    /// Excused, every other device went on showing the later one.
    pub fn is_own_echo(&self, path: &str, hash: &str, mark: u64) -> bool {
        self.is_own_echo_at(path, hash, mark, crate::common::util::now_ms())
    }

    pub fn is_own_echo_at(&self, path: &str, hash: &str, mark: u64, now: i64) -> bool {
        let mut state = self.lock();
        let Some(writes) = state.recent_writes.get_mut(path) else { return false };
        let current: Vec<&Noted> = writes.iter().filter(|noted| now - noted.at <= ECHO_WINDOW_MS).collect();
        let Some(index) = current.iter().rposition(|noted| noted.hash == hash) else { return false };
        if current[index + 1..].iter().any(|noted| noted.seq.is_some_and(|seq| seq <= mark)) {
            return false;
        }
        // The file holds this write now, so everything noted before it has
        // already been replaced on disk. Forgotten, so that a later change which
        // happens to repeat one of them is announced rather than excused.
        let kept: Vec<Noted> = current[index..].iter().map(|entry| (*entry).clone()).collect();
        *writes = kept;
        true
    }

    /// `alreadyAnnouncedGone(path)`: true if `path` was announced gone in the
    /// window; otherwise records it now and answers false.
    pub fn already_announced_gone(&self, path: &str) -> bool {
        self.already_announced_gone_at(path, crate::common::util::now_ms())
    }

    pub fn already_announced_gone_at(&self, path: &str, now: i64) -> bool {
        let mut state = self.lock();
        state.recent_removes.retain(|_, at| now - *at <= ECHO_WINDOW_MS);
        if state.recent_removes.contains_key(path) {
            return true;
        }
        state.recent_removes.insert(path.to_string(), now);
        false
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, EchoState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// One vault folder: its store, its echo filter, its watcher and its open
/// change streams (`createVault(root)`, feed.md §2.1).
pub struct VaultContext {
    root: PathBuf,
    store: VaultStore,
    echo: Arc<EchoFilter>,
    listeners: Mutex<Vec<(u64, mpsc::Sender<Arc<str>>)>>,
    next_listener: AtomicU64,
    /// `bigFiles`: when each big attachment was last announced, for [`BIG_FILE_EVERY`].
    big_files: Mutex<HashMap<String, Instant>>,
    /// The cancellation of the watch in progress, if one was started. A context
    /// is watched once at a time: a second start while the first still runs
    /// would put two watches, and two of every announcement, on one folder.
    watch: Mutex<Option<CancellationToken>>,
    /// What the watch said on stderr, kept for the tests to read.
    #[cfg(test)]
    said: Mutex<Vec<String>>,
}

/// What `announce_change` found at a path.
#[derive(Debug, PartialEq)]
enum Found {
    /// Nothing there, or nothing that could be read.
    Absent,
    /// A folder, or anything else that is not a file.
    NotAFile,
    /// A file, by the SHA-256 of its bytes.
    File(String),
    /// An attachment too big to read, by its listing hash.
    Big(String),
}

impl VaultContext {
    /// A context for `root` (absolute, lexically resolved). Its store's hooks
    /// are the echo filter's `note_own_write` (IX:381) and `note_landed`.
    /// Nothing is watched until [`Self::start_watching`].
    pub fn new(root: PathBuf) -> Arc<Self> {
        let echo = Arc::new(EchoFilter::new());
        let hook = {
            let echo = Arc::clone(&echo);
            Arc::new(move |path: &str, hash: &str| echo.note_own_write(path, hash))
        };
        let landed = {
            let echo = Arc::clone(&echo);
            Arc::new(move |path: &str, hash: &str| echo.note_landed(path, hash))
        };
        Arc::new(VaultContext {
            store: VaultStore::with_hooks(root.clone(), Some(hook), Some(landed)),
            root,
            echo,
            listeners: Mutex::new(Vec::new()),
            next_listener: AtomicU64::new(0),
            big_files: Mutex::new(HashMap::new()),
            watch: Mutex::new(None),
            #[cfg(test)]
            said: Mutex::new(Vec::new()),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn store(&self) -> &VaultStore {
        &self.store
    }

    pub fn echo(&self) -> &EchoFilter {
        &self.echo
    }

    /// `broadcast(event)` (feed.md §5.4): serialise once and queue it for every
    /// open stream, in subscription order. A stream whose queue is full or whose
    /// reader is gone is dropped from the list; its [`Subscription`] then ends
    /// after what is already queued. Never fails.
    pub fn broadcast(&self, event: &ChangeEvent) {
        let json: Arc<str> = Arc::from(event.to_json());
        let mut listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        listeners.retain(|(_, sender)| sender.try_send(Arc::clone(&json)).is_ok());
    }

    /// Joins the listener list (feed.md §5.4). Dropping the subscription leaves it.
    pub fn subscribe(self: &Arc<Self>) -> Subscription {
        let (sender, receiver) = mpsc::channel(LISTENER_QUEUE);
        let id = self.next_listener.fetch_add(1, Ordering::Relaxed);
        self.listeners.lock().unwrap_or_else(|e| e.into_inner()).push((id, sender));
        Subscription { id, receiver, context: Arc::downgrade(self) }
    }

    /// How many streams are open on this folder.
    pub fn listener_count(&self) -> usize {
        self.listeners.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// `endStreams()` for this folder (feed.md §5.6): every subscription ends once
    /// it has yielded what is already queued.
    pub fn end_streams(&self) {
        self.listeners.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    fn unsubscribe(&self, id: u64) {
        self.listeners.lock().unwrap_or_else(|e| e.into_inner()).retain(|(other, _)| *other != id);
    }

    /// `announceChange(filename)` (feed.md §3.5): the single decision point for a
    /// watcher report. `filename` is relative to the root, with `/` or `\`.
    /// Returns how long to wait before asking again, when it is too soon.
    pub async fn announce_change(&self, filename: &str) -> Option<Duration> {
        let resolve = |relative: String| async move { self.store.resolve_on_disk(&relative).await };
        self.announce_with(filename, resolve).await.unwrap_or_else(|message| {
            self.say(format!("SpaceLink: could not announce a change ({message})."));
            None
        })
    }

    /// How long until the big attachment at `path` may be announced again.
    fn too_soon(&self, path: &str) -> Option<Duration> {
        let mut announced = self.big_files.lock().unwrap_or_else(|e| e.into_inner());
        announced.retain(|_, at| at.elapsed() < BIG_FILE_EVERY);
        announced.get(path).map(|at| BIG_FILE_EVERY.saturating_sub(at.elapsed()))
    }

    /// [`Self::announce_change`] with the store's `resolve_on_disk` passed in, so
    /// the decision can be tested over a folder without the store. The error is
    /// a failure of the blocking read itself; every ordinary failure (a path that
    /// is not ours, a file that cannot be read) is a decision, not an error.
    async fn announce_with<F, Fut>(&self, filename: &str, resolve: F) -> Result<Option<Duration>, String>
    where
        F: FnOnce(String) -> Fut,
        Fut: Future<Output = Result<ResolvedPath, VaultError>>,
    {
        if filename.is_empty() {
            return Ok(None);
        }
        let relative = filename.split(['/', '\\']).collect::<Vec<_>>().join("/");
        // Dot-files are not part of the vault, and the scratch file an atomic
        // write moves into place (`.spacelink-tmp-…`) must never be announced.
        let leaf = relative.rsplit('/').next().unwrap_or_default();
        if leaf.starts_with('.') {
            return Ok(None);
        }
        // Hidden, inside a skipped folder, through a link, outside the root, or
        // the root missing: not ours to announce.
        // Whatever lands from here on may be a save the read below misses.
        let mark = self.echo.mark();
        let Ok(entry) = resolve(relative).await else { return Ok(None) };
        let absolute = entry.absolute;
        let is_note = crate::vault::is_markdown_name(&entry.relative);
        let name = entry.relative.clone();
        let found = tokio::task::spawn_blocking(move || match std::fs::metadata(&absolute) {
            Err(_) => Found::Absent,
            Ok(info) if !info.is_file() => Found::NotAFile,
            Ok(info) if crate::vault::too_big_to_read(&name, &info) => {
                Found::Big(crate::vault::attachment_listing_hash(&info))
            }
            // Hashed as it is read, never held whole: a video copied into the
            // vault used to be read into memory on every report of it, and one
            // larger than memory was announced to every device as gone.
            Ok(info) => match hash_file(&absolute) {
                Ok(hash) => Found::File(hash),
                Err(error) => unreadable(&error, &info, is_note),
            },
        })
        .await
        .map_err(|error| error.to_string())?;
        let path = entry.relative;
        match found {
            // A folder appearing is not a note going away.
            Found::NotAFile => {}
            Found::Absent => {
                if self.echo.is_own_echo(&path, "", mark) || self.echo.already_announced_gone(&path) {
                    return Ok(None);
                }
                // The file is gone, and with it what was last written there: a
                // file that comes back with the same bytes is news, not an echo.
                self.echo.note_seen(&path, "", mark);
                self.broadcast(&ChangeEvent::Remove { path, origin: None });
            }
            Found::Big(hash) => {
                if let Some(wait) = self.too_soon(&path) {
                    return Ok(Some(wait));
                }
                if self.echo.is_own_echo(&path, &hash, mark) {
                    return Ok(None);
                }
                self.big_files.lock().unwrap_or_else(|e| e.into_inner()).insert(path.clone(), Instant::now());
                self.echo.note_seen(&path, &hash, mark);
                self.broadcast(&ChangeEvent::Upsert { path, hash, origin: None });
            }
            Found::File(hash) => {
                if self.echo.is_own_echo(&path, &hash, mark) {
                    return Ok(None);
                }
                self.echo.note_seen(&path, &hash, mark);
                self.broadcast(&ChangeEvent::Upsert { path, hash, origin: None });
            }
        }
        Ok(None)
    }

    /// `startWatching(signal, mode)` for this folder (feed.md §3.2-§3.4): attach,
    /// retry while the folder is missing or cannot be watched, re-arm when it is
    /// replaced, make the devices catch up after every gap, and stop for good
    /// when `cancel` fires. Returns at once; the work runs on tasks of
    /// the current tokio runtime. Does nothing if `cancel` is already cancelled,
    /// or while an earlier watch of this folder is still running.
    ///
    /// `WatchMode::Folders` keeps one plain watch per folder. `WatchMode::Recursive`
    /// keeps the platform's one recursive watch, with the same file sets and walks
    /// on top, so a folder that goes or arrives is announced file by file there
    /// too (feed.md §8, fix 2).
    pub fn start_watching(self: &Arc<Self>, cancel: CancellationToken, mode: WatchMode) {
        let timing = watch::Timing {
            first: Duration::from_millis(WATCH_FIRST_RETRY_MS),
            missing: Duration::from_millis(WATCH_RETRY_MS),
            failing: Duration::from_millis(WATCH_FAILING_RETRY_MS),
            look: Duration::from_millis(WATCH_RETRY_MS),
        };
        let Some(changes) = self.spawn_watch(cancel.clone(), mode, timing) else { return };
        tokio::spawn(announce_in_order(Arc::clone(self), changes, cancel));
    }

    /// Starts the watch and hands back the paths it passes on, in order, or
    /// `None` when nothing was started.
    fn spawn_watch(
        self: &Arc<Self>,
        cancel: CancellationToken,
        mode: WatchMode,
        timing: watch::Timing,
    ) -> Option<mpsc::UnboundedReceiver<String>> {
        if cancel.is_cancelled() {
            return None;
        }
        {
            let mut current = self.watch.lock().unwrap_or_else(|e| e.into_inner());
            if current.as_ref().is_some_and(|running| !running.is_cancelled()) {
                return None;
            }
            *current = Some(cancel.clone());
        }
        let (sender, changes) = mpsc::unbounded_channel();
        watch::spawn(Arc::clone(self), cancel, mode, sender, timing);
        Some(changes)
    }

    /// One line on stderr, newline added.
    fn say(&self, line: String) {
        eprintln!("{line}");
        #[cfg(test)]
        self.said.lock().unwrap_or_else(|e| e.into_inner()).push(line);
    }
}

/// What a file that was there a moment ago (`info`) and could not be read counts as.
fn unreadable(error: &std::io::Error, info: &std::fs::Metadata, is_note: bool) -> Found {
    use std::io::ErrorKind::{NotADirectory, NotFound};
    match error.kind() {
        // Deleted or renamed since it was looked at, by the API as often as not.
        NotFound | NotADirectory => Found::Absent,
        // An attachment that is there but cannot be read just now (locked by the
        // program still copying it in, or not ours to read) is listed all the
        // same, by size and mtime. So it is announced, not taken for gone.
        _ if !is_note => Found::File(crate::vault::attachment_listing_hash(info)),
        _ => Found::Absent,
    }
}

/// The SHA-256 of a file's bytes, read a piece at a time so that a file of any
/// size is never held in memory whole.
fn hash_file(absolute: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(absolute)?;
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; 1024 * 1024];
    loop {
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => hasher.update(&chunk[..n]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(hex::encode(hasher.finalize()))
}

/// The announcer of one context: `announce_change` for each path the watch
/// passes on, strictly one at a time and in arrival order, since two reports
/// about one file handled together would race over the echo filter (IX:484-491).
///
/// A report of a path that is still waiting its turn adds nothing: the one
/// waiting reads the file when its turn comes, and so sees that change too.
/// Without this, a big file copied in was reported for every chunk, each report
/// hashed the whole file again, and a note edited meanwhile waited behind all
/// of them, for seconds, past the echo window.
async fn announce_in_order(
    context: Arc<VaultContext>,
    mut changes: mpsc::UnboundedReceiver<String>,
    cancel: CancellationToken,
) {
    let mut waiting = Waiting::default();
    // Paths looked at too soon, and when to look again.
    let mut later: HashMap<String, Instant> = HashMap::new();
    loop {
        while let Ok(path) = changes.try_recv() {
            waiting.push(path);
        }
        let now = Instant::now();
        for (path, _) in later.extract_if(|_, due| *due <= now) {
            waiting.push(path);
        }
        let path = match waiting.pop() {
            Some(path) => path,
            None => {
                let due = later.values().min().copied();
                let next = tokio::select! {
                    biased;
                    () = cancel.cancelled() => None,
                    next = changes.recv() => next,
                    () = tokio::time::sleep_until(due.unwrap_or(now).into()), if due.is_some() => continue,
                };
                let Some(path) = next else { return };
                path
            }
        };
        if cancel.is_cancelled() {
            return;
        }
        if let Some(wait) = context.announce_change(&path).await {
            later.entry(path).or_insert_with(|| Instant::now() + wait);
        }
    }
}

/// The paths waiting their turn with the announcer, in arrival order, each once.
#[derive(Default)]
struct Waiting {
    order: std::collections::VecDeque<String>,
    queued: std::collections::HashSet<String>,
}

impl Waiting {
    fn push(&mut self, path: String) {
        if self.queued.insert(path.clone()) {
            self.order.push_back(path);
        }
    }

    fn pop(&mut self) -> Option<String> {
        let path = self.order.pop_front()?;
        self.queued.remove(&path);
        Some(path)
    }
}

/// An open change stream's queue. Yields each event's compact JSON (without the
/// `data: ` framing) and `None` once the stream must end: [`Vaults::end_streams`],
/// a full queue, or the context going away.
pub struct Subscription {
    id: u64,
    receiver: mpsc::Receiver<Arc<str>>,
    context: Weak<VaultContext>,
}

impl Subscription {
    /// The next event's JSON, or `None` when the stream is over.
    pub async fn next(&mut self) -> Option<Arc<str>> {
        self.receiver.recv().await
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(context) = self.context.upgrade() {
            context.unsubscribe(self.id);
        }
    }
}

/// Which folder `root` leads to, if it is a folder that can be told apart
/// from others (Windows gives zeros for one it cannot open).
fn folder_identity(root: &Path) -> Option<tree::Identity> {
    let meta = std::fs::metadata(root).ok().filter(|meta| meta.is_dir())?;
    Some(tree::Identity::of(root, &meta, true)).filter(|identity| identity.known())
}

/// The folder registry (`byFolder`, feed.md §2.2): one context per folder,
/// found by its lexically resolved path or, for a new spelling, by what the
/// disk says it is; the command line's folder first. Contexts are never removed.
pub struct Vaults {
    primary: Arc<VaultContext>,
    by_folder: Mutex<HashMap<PathBuf, Arc<VaultContext>>>,
    watching: Mutex<Option<(CancellationToken, WatchMode)>>,
}

impl Vaults {
    /// The registry, holding only the primary folder (already absolute and resolved).
    pub fn new(primary_root: PathBuf) -> Self {
        let primary = VaultContext::new(primary_root.clone());
        let mut by_folder = HashMap::new();
        by_folder.insert(primary_root, Arc::clone(&primary));
        Vaults { primary, by_folder: Mutex::new(by_folder), watching: Mutex::new(None) }
    }

    /// The command line's folder: what the static token serves.
    pub fn primary(&self) -> &Arc<VaultContext> {
        &self.primary
    }

    /// `vaultFor(account)` (feed.md §2.2): the context of `folder` (an account's
    /// raw `vault` string, resolved here against the working directory),
    /// created, registered and watched on first use.
    ///
    /// A spelling not seen before that leads to a folder already open (through
    /// a link, in another letter case, with `..` in it) shares that folder's
    /// context, and from then on is known by that spelling too. Two contexts
    /// for one folder would hold two sets of per-file locks, and two devices
    /// saving one note with the same `If-Match` through the two would both be
    /// let through, the first edit lost without a conflict.
    pub fn vault_for(&self, folder: &str) -> Arc<VaultContext> {
        let root = resolve_from_cwd(folder);
        if let Some(existing) = self.by_folder.lock().unwrap_or_else(|e| e.into_inner()).get(&root) {
            return Arc::clone(existing);
        }
        // Only a spelling never seen before gets here, so the disk is asked
        // once per spelling, not once per request.
        let identity = folder_identity(&root);
        let others: Vec<(PathBuf, Arc<VaultContext>)> = match identity {
            Some(_) => self
                .by_folder
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .map(|(path, context)| (path.clone(), Arc::clone(context)))
                .collect(),
            None => Vec::new(),
        };
        let same = others.into_iter().find(|(path, _)| identity.is_some() && folder_identity(path) == identity);
        let (context, created) = {
            let mut by_folder = self.by_folder.lock().unwrap_or_else(|e| e.into_inner());
            match (by_folder.get(&root), same) {
                (Some(existing), _) => (Arc::clone(existing), false),
                (None, Some((_, context))) => {
                    by_folder.insert(root, Arc::clone(&context));
                    (context, false)
                }
                (None, None) => {
                    let context = VaultContext::new(root.clone());
                    by_folder.insert(root, Arc::clone(&context));
                    (context, true)
                }
            }
        };
        if created {
            let watching = self.watching.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if let Some((cancel, mode)) = watching
                && !cancel.is_cancelled()
            {
                context.start_watching(cancel, mode);
            }
        }
        context
    }

    /// `startWatching(signal, mode)` (feed.md §2.3): the primary folder first,
    /// then every other, and every folder opened later.
    pub fn start_watching(&self, cancel: CancellationToken, mode: WatchMode) {
        *self.watching.lock().unwrap_or_else(|e| e.into_inner()) = Some((cancel.clone(), mode));
        self.primary.start_watching(cancel.clone(), mode);
        let others: Vec<_> = {
            let by_folder = self.by_folder.lock().unwrap_or_else(|e| e.into_inner());
            by_folder.values().filter(|c| !Arc::ptr_eq(c, &self.primary)).cloned().collect()
        };
        for context in others {
            context.start_watching(cancel.clone(), mode);
        }
    }

    /// `endStreams()` (feed.md §5.6): ends every open change stream of every folder.
    pub fn end_streams(&self) {
        let contexts: Vec<_> = self.by_folder.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
        for context in contexts {
            context.end_streams();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::util::sha256_hex;

    #[tokio::test]
    async fn a_broadcast_reaches_every_subscriber_and_end_streams_ends_them() {
        let context = VaultContext::new(PathBuf::from("/nowhere/vault"));
        let mut first = context.subscribe();
        let mut second = context.subscribe();
        context.broadcast(&ChangeEvent::Remove { path: "a.md".into(), origin: None });
        assert_eq!(first.next().await.as_deref(), Some(r#"{"type":"remove","path":"a.md"}"#));
        assert_eq!(second.next().await.as_deref(), Some(r#"{"type":"remove","path":"a.md"}"#));
        context.end_streams();
        assert_eq!(first.next().await, None);
        drop(second);
        assert_eq!(context.listener_count(), 0);
    }

    #[test]
    fn a_dropped_subscription_leaves_the_list() {
        let context = VaultContext::new(PathBuf::from("/nowhere/vault"));
        let subscription = context.subscribe();
        assert_eq!(context.listener_count(), 1);
        drop(subscription);
        assert_eq!(context.listener_count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn one_folder_gets_one_context() {
        let vaults = Vaults::new(PathBuf::from("/srv/notes"));
        let again = vaults.vault_for("/srv/notes/");
        assert!(Arc::ptr_eq(&again, vaults.primary()));
        let other = vaults.vault_for("/srv/other");
        assert!(Arc::ptr_eq(&other, &vaults.vault_for("/srv/./other")));
        assert!(!Arc::ptr_eq(&other, vaults.primary()));
    }

    #[cfg(unix)]
    #[test]
    fn one_folder_under_another_spelling_gets_the_same_context() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("Notes");
        std::fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(&folder, home.path().join("Linked")).unwrap();
        std::fs::create_dir(home.path().join("Other")).unwrap();
        let vaults = Vaults::new(home.path().join("Primary"));
        let first = vaults.vault_for(&folder.to_string_lossy());
        let linked = vaults.vault_for(&home.path().join("Linked").to_string_lossy());
        assert!(Arc::ptr_eq(&first, &linked));
        let other = vaults.vault_for(&home.path().join("Other").to_string_lossy());
        assert!(!Arc::ptr_eq(&first, &other));
    }

    // ---- the echo filter (feed.md §4.3, one rule each) ----

    const T: i64 = 1_000_000;

    #[test]
    fn an_api_save_noted_before_the_watcher_sees_it_is_an_echo() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "h1", T);
        assert!(echo.is_own_echo_at("a.md", "h1", echo.mark(), T + 10));
        assert!(!echo.is_own_echo_at("b.md", "h1", echo.mark(), T + 10), "another path is not excused");
        assert!(!echo.is_own_echo_at("a.md", "other", echo.mark(), T + 10), "other bytes are not excused");
    }

    #[test]
    fn two_quick_saves_are_both_noted_and_only_the_later_one_kept_once_it_is_seen() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "A", T);
        echo.note_own_write_at("a.md", "B", T + 5);
        // The watcher reads A after B was noted: still an echo.
        assert!(echo.is_own_echo_at("a.md", "A", echo.mark(), T + 10));
        assert!(echo.is_own_echo_at("a.md", "A", echo.mark(), T + 11), "A is still the oldest kept");
        assert!(echo.is_own_echo_at("a.md", "B", echo.mark(), T + 12));
        // B is on disk now, so A was replaced: seeing A again is news.
        assert!(!echo.is_own_echo_at("a.md", "A", echo.mark(), T + 13));
        assert!(echo.is_own_echo_at("a.md", "B", echo.mark(), T + 14));
    }

    #[test]
    fn a_later_change_repeating_an_earlier_hash_is_announced() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "A", T);
        echo.note_own_write_at("a.md", "B", T + 1);
        assert!(echo.is_own_echo_at("a.md", "B", echo.mark(), T + 2));
        assert!(
            !echo.is_own_echo_at("a.md", "A", echo.mark(), T + 3),
            "an editor restoring the earlier text was excused"
        );
    }

    #[test]
    fn the_window_is_four_seconds_and_a_suppressed_event_does_not_extend_it() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "A", T);
        assert!(echo.is_own_echo_at("a.md", "A", echo.mark(), T + 3_000));
        assert!(echo.is_own_echo_at("a.md", "A", echo.mark(), T + ECHO_WINDOW_MS));
        assert!(!echo.is_own_echo_at("a.md", "A", echo.mark(), T + ECHO_WINDOW_MS + 1));
    }

    #[test]
    fn noting_a_write_prunes_every_path_past_the_window() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("old.md", "A", T);
        echo.note_own_write_at("new.md", "B", T + ECHO_WINDOW_MS + 1);
        let state = echo.lock();
        assert!(!state.recent_writes.contains_key("old.md"));
        let kept: Vec<(String, i64)> =
            state.recent_writes["new.md"].iter().map(|noted| (noted.hash.clone(), noted.at)).collect();
        assert_eq!(kept, vec![("B".to_string(), T + ECHO_WINDOW_MS + 1)]);
    }

    #[test]
    fn an_outside_delete_reported_several_times_goes_out_once() {
        let echo = EchoFilter::new();
        assert!(!echo.already_announced_gone_at("a.md", T));
        assert!(echo.already_announced_gone_at("a.md", T + 100));
        assert!(echo.already_announced_gone_at("a.md", T + 200));
        assert!(!echo.already_announced_gone_at("b.md", T + 200));
        // Past the window, measured from the first report.
        assert!(!echo.already_announced_gone_at("a.md", T + ECHO_WINDOW_MS + 1));
    }

    #[test]
    fn a_write_since_a_remove_clears_it_but_a_noted_delete_does_not() {
        let echo = EchoFilter::new();
        assert!(!echo.already_announced_gone_at("a.md", T));
        echo.note_own_write_at("a.md", "", T + 1);
        assert!(echo.already_announced_gone_at("a.md", T + 2), "a noted delete cleared the remove");
        echo.note_own_write_at("a.md", "back", T + 3);
        assert!(!echo.already_announced_gone_at("a.md", T + 4), "delete, restore, delete went out once");
    }

    #[test]
    fn a_remove_seen_by_the_watcher_forgets_only_that_path() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "A", T);
        echo.note_own_write_at("b.md", "B", T);
        echo.note_landed("a.md", "A");
        let mark = echo.mark();
        echo.note_seen_at("a.md", "", mark, T + 1);
        assert!(!echo.is_own_echo_at("a.md", "A", echo.mark(), T + 1));
        assert!(echo.is_own_echo_at("b.md", "B", echo.mark(), T + 1));
    }

    #[test]
    fn what_the_watcher_sees_replaces_what_was_noted_before_it_began_to_read() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "v1", T);
        echo.note_landed("a.md", "v1");
        assert!(echo.is_own_echo_at("a.md", "v1", echo.mark(), T + 1));
        let mark = echo.mark();
        echo.note_seen_at("a.md", "v2", mark, T + 2);
        assert!(echo.is_own_echo_at("a.md", "v2", echo.mark(), T + 3), "the change seen is its own echo next time");
        assert!(!echo.is_own_echo_at("a.md", "v1", echo.mark(), T + 4), "an undo back to v1 was excused as v1's echo");
    }

    #[test]
    fn an_earlier_save_put_back_over_one_that_had_landed_is_news() {
        let echo = EchoFilter::new();
        for (version, at) in [("v1", T), ("v2", T + 1)] {
            echo.note_own_write_at("a.md", version, at);
            echo.note_landed("a.md", version);
        }
        assert!(!echo.is_own_echo_at("a.md", "v1", echo.mark(), T + 2), "v1 put back was excused as its own echo");
        assert!(echo.is_own_echo_at("a.md", "v2", echo.mark(), T + 3));
        // Landed only after the watcher began to read: v1 may be what it read.
        let mark = echo.mark();
        echo.note_own_write_at("a.md", "v3", T + 4);
        echo.note_landed("a.md", "v3");
        assert!(echo.is_own_echo_at("a.md", "v2", mark, T + 5), "a save overtaken by the next leaked as nobody's");
    }

    #[test]
    fn a_save_noted_while_the_watcher_was_reading_stays_noted() {
        let echo = EchoFilter::new();
        echo.note_own_write_at("a.md", "v1", T);
        let mark = echo.mark();
        // A device's save is noted while the watcher reads an outside change.
        echo.note_own_write_at("a.md", "v3", T + 1);
        echo.note_seen_at("a.md", "v2", mark, T + 2);
        assert!(echo.is_own_echo_at("a.md", "v3", echo.mark(), T + 3), "the device's save leaked back as nobody's");
        assert!(!echo.is_own_echo_at("a.md", "v1", echo.mark(), T + 4));
    }

    #[test]
    fn a_save_noted_but_not_landed_when_the_watcher_reads_stays_noted() {
        let echo = EchoFilter::new();
        // Noted before the read begins, in place only after it.
        echo.note_own_write_at("a.md", "v3", T);
        let mark = echo.mark();
        echo.note_seen_at("a.md", "v2", mark, T + 1);
        echo.note_landed("a.md", "v3");
        assert!(echo.is_own_echo_at("a.md", "v3", echo.mark(), T + 2), "the device's save leaked back as nobody's");
        // Landed, and written over since: behind the file, so forgotten.
        let mark = echo.mark();
        echo.note_seen_at("a.md", "v4", mark, T + 3);
        assert!(!echo.is_own_echo_at("a.md", "v3", echo.mark(), T + 4), "an undo back to v3 was excused as v3's echo");
    }

    #[test]
    fn the_stores_hook_is_the_echo_filter() {
        let context = VaultContext::new(PathBuf::from("/nowhere/vault"));
        context.echo().note_own_write("a.md", "h");
        assert!(context.echo().is_own_echo("a.md", "h", context.echo().mark()));
    }

    // ---- announce_change, over a folder, with the store's resolver faked ----

    /// What `resolve_on_disk` does for these tests: refuse hidden and skipped
    /// segments, and give the canonical path (one `./` dropped, to tell it from
    /// what was asked).
    fn resolve_in(root: &Path) -> impl FnOnce(String) -> std::future::Ready<Result<ResolvedPath, VaultError>> + use<> {
        let root = root.to_path_buf();
        move |asked: String| {
            let relative = asked.strip_prefix("./").unwrap_or(&asked).to_string();
            let segments: Vec<&str> = relative.split('/').collect();
            let refused = segments.iter().enumerate().any(|(index, segment)| {
                segment.is_empty()
                    || crate::common::rules::is_hidden(segment)
                    || crate::common::rules::is_skipped(segment, index == 0)
            });
            std::future::ready(if refused {
                Err(VaultError::Path("not a vault path".into()))
            } else {
                let absolute = segments.iter().fold(root.clone(), |path, segment| path.join(segment));
                Ok(ResolvedPath { relative, absolute })
            })
        }
    }

    struct Announcing {
        _home: tempfile::TempDir,
        root: PathBuf,
        context: Arc<VaultContext>,
        events: Subscription,
    }

    impl Announcing {
        fn new() -> Self {
            let home = tempfile::tempdir().unwrap();
            let root = home.path().join("Notes");
            std::fs::create_dir_all(&root).unwrap();
            let context = VaultContext::new(root.clone());
            let events = context.subscribe();
            Announcing { _home: home, root, context, events }
        }
        async fn announce(&self, filename: &str) {
            self.context.announce_with(filename, resolve_in(&self.root)).await.unwrap();
        }
        fn write(&self, relative: &str, text: &str) {
            let path = self.root.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        fn remove(&self, relative: &str) {
            std::fs::remove_file(self.root.join(relative)).unwrap();
        }
        /// Every event broadcast so far.
        fn drain(&mut self) -> Vec<String> {
            let mut out = Vec::new();
            while let Ok(json) = self.events.receiver.try_recv() {
                out.push(json.to_string());
            }
            out
        }
    }

    fn upsert(path: &str, text: &str) -> String {
        ChangeEvent::Upsert { path: path.into(), hash: sha256_hex(text.as_bytes()), origin: None }.to_json()
    }

    fn remove(path: &str) -> String {
        ChangeEvent::Remove { path: path.into(), origin: None }.to_json()
    }

    #[test]
    fn a_path_already_waiting_its_turn_is_not_queued_twice() {
        let mut waiting = Waiting::default();
        for path in ["big.mp4", "big.mp4", "todo.md", "big.mp4"] {
            waiting.push(path.to_string());
        }
        assert_eq!(waiting.pop().as_deref(), Some("big.mp4"));
        // Its turn has come: a report from now on is a change it may not see.
        waiting.push("big.mp4".to_string());
        assert_eq!(waiting.pop().as_deref(), Some("todo.md"));
        assert_eq!(waiting.pop().as_deref(), Some("big.mp4"));
        assert_eq!(waiting.pop(), None);
    }

    #[test]
    fn an_attachment_gone_before_it_could_be_read_is_gone() {
        use std::io::{Error, ErrorKind};
        let at = Announcing::new();
        at.write("a.png", "png");
        let info = std::fs::metadata(at.root.join("a.png")).unwrap();
        for gone in [ErrorKind::NotFound, ErrorKind::NotADirectory] {
            assert_eq!(unreadable(&Error::from(gone), &info, false), Found::Absent, "{gone:?}");
        }
        let locked = Error::from(ErrorKind::PermissionDenied);
        let listed = crate::vault::attachment_listing_hash(&info);
        assert_eq!(unreadable(&locked, &info, false), Found::File(listed));
        assert_eq!(unreadable(&locked, &info, true), Found::Absent, "a note is not listed either");
    }

    #[tokio::test]
    async fn an_outside_undo_back_to_an_api_save_is_announced() {
        let mut at = Announcing::new();
        at.context.echo().note_own_write("a.md", &sha256_hex(b"v1"));
        at.write("a.md", "v1");
        at.context.echo().note_landed("a.md", &sha256_hex(b"v1"));
        at.announce("a.md").await;
        assert!(at.drain().is_empty(), "the API save's echo");
        at.write("a.md", "v2");
        at.announce("a.md").await;
        assert_eq!(at.drain(), vec![upsert("a.md", "v2")]);
        at.write("a.md", "v1");
        at.announce("a.md").await;
        assert_eq!(at.drain(), vec![upsert("a.md", "v1")], "the undo back to v1 was dropped as an echo");
    }

    #[tokio::test]
    async fn a_second_outside_delete_after_an_api_delete_is_announced() {
        let mut at = Announcing::new();
        at.context.echo().note_own_write("c.md", "");
        at.context.echo().note_landed("c.md", "");
        at.announce("c.md").await;
        assert!(at.drain().is_empty(), "the API delete's echo");
        at.write("c.md", "restored");
        at.announce("c.md").await;
        assert_eq!(at.drain(), vec![upsert("c.md", "restored")]);
        at.remove("c.md");
        at.announce("c.md").await;
        assert_eq!(at.drain(), vec![remove("c.md")], "the second delete was dropped as an echo");
    }

    #[tokio::test]
    async fn a_change_seen_by_the_watcher_is_announced_once_without_an_origin() {
        let mut at = Announcing::new();
        at.write("Ideas/Seed.md", "# Seed\n");
        at.announce("Ideas/Seed.md").await;
        assert_eq!(at.drain(), vec![upsert("Ideas/Seed.md", "# Seed\n")]);
        assert!(!at.drain().iter().any(|event| event.contains("origin")));
        // The same bytes reported again (the second event of one save) are an echo.
        at.announce("Ideas/Seed.md").await;
        assert_eq!(at.drain(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn what_is_not_a_note_is_never_announced() {
        let mut at = Announcing::new();
        at.write(".spacelink-tmp-1234", "x");
        at.write(".hidden.md", "x");
        at.write("node_modules/x.md", "x");
        at.write("Library/x.md", "x");
        std::fs::create_dir_all(at.root.join("Folder")).unwrap();
        for name in ["", ".spacelink-tmp-1234", ".hidden.md", "node_modules/x.md", "Library/x.md", "Folder", "A/.git"] {
            at.announce(name).await;
        }
        assert_eq!(at.drain(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn paths_are_split_on_either_slash_and_announced_canonically() {
        let mut at = Announcing::new();
        at.write("Ideas/Seed.md", "s");
        at.announce("Ideas\\Seed.md").await;
        at.write("Home.md", "h");
        at.announce("./Home.md").await;
        assert_eq!(at.drain(), vec![upsert("Ideas/Seed.md", "s"), upsert("Home.md", "h")]);
    }

    #[tokio::test]
    async fn a_file_that_went_away_is_announced_gone_once() {
        let mut at = Announcing::new();
        at.announce("Never.md").await;
        assert_eq!(at.drain(), vec![remove("Never.md")]);
        at.announce("Never.md").await;
        at.announce("Never.md").await;
        assert_eq!(at.drain(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_note_deleted_again_after_it_came_back_is_announced_again() {
        let mut at = Announcing::new();
        at.write("Flip.md", "# Flip\n");
        at.announce("Flip.md").await;
        at.remove("Flip.md");
        at.announce("Flip.md").await;
        at.write("Flip.md", "# Flip\n");
        at.announce("Flip.md").await;
        at.remove("Flip.md");
        at.announce("Flip.md").await;
        assert_eq!(
            at.drain(),
            vec![upsert("Flip.md", "# Flip\n"), remove("Flip.md"), upsert("Flip.md", "# Flip\n"), remove("Flip.md")]
        );
    }

    #[tokio::test]
    async fn an_api_save_is_not_announced_again_by_the_watcher() {
        let mut at = Announcing::new();
        // The store notes the hash before the rename lands, then the watcher sees it.
        at.context.echo().note_own_write("a.md", &sha256_hex(b"api"));
        at.write("a.md", "api");
        at.announce("a.md").await;
        assert_eq!(at.drain(), Vec::<String>::new());
        // An outside edit after it is news.
        at.write("a.md", "outside");
        at.announce("a.md").await;
        assert_eq!(at.drain(), vec![upsert("a.md", "outside")]);
    }

    #[tokio::test]
    async fn an_api_delete_is_not_announced_again_by_the_watcher() {
        let mut at = Announcing::new();
        at.write("a.md", "x");
        at.context.echo().note_own_write("a.md", "");
        at.remove("a.md");
        at.announce("a.md").await;
        assert_eq!(at.drain(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn deleted_and_put_back_with_the_same_bytes_after_an_api_write_is_remove_then_upsert() {
        let mut at = Announcing::new();
        at.context.echo().note_own_write("a.md", &sha256_hex(b"same"));
        at.write("a.md", "same");
        at.context.echo().note_landed("a.md", &sha256_hex(b"same"));
        at.announce("a.md").await;
        at.remove("a.md");
        at.announce("a.md").await;
        at.write("a.md", "same");
        at.announce("a.md").await;
        assert_eq!(at.drain(), vec![remove("a.md"), upsert("a.md", "same")]);
    }

    #[tokio::test]
    async fn a_rename_gives_no_watcher_event_for_either_side() {
        let mut at = Announcing::new();
        at.write("from.md", "moved");
        // What the store notes before the move (VS:700-701).
        at.context.echo().note_own_write("from.md", "");
        at.context.echo().note_own_write("to.md", &sha256_hex(b"moved"));
        std::fs::rename(at.root.join("from.md"), at.root.join("to.md")).unwrap();
        at.announce("from.md").await;
        at.announce("to.md").await;
        assert_eq!(at.drain(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn an_unreadable_file_counts_as_gone() {
        let mut at = Announcing::new();
        // A path that resolves but cannot be stat'ed (a file used as a folder).
        at.write("plain.md", "x");
        at.context
            .announce_with("plain.md/inner.md", |_| {
                std::future::ready(Ok(ResolvedPath {
                    relative: "plain.md/inner.md".into(),
                    absolute: at.root.join("plain.md/inner.md"),
                }))
            })
            .await
            .unwrap();
        assert_eq!(at.drain(), vec![remove("plain.md/inner.md")]);
    }

    // ---- the watch itself, over a real folder ----

    #[test]
    fn a_watch_is_not_started_on_a_cancelled_token_nor_twice() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let home = tempfile::tempdir().unwrap();
            let context = VaultContext::new(home.path().to_path_buf());
            let cancelled = CancellationToken::new();
            cancelled.cancel();
            assert!(context.spawn_watch(cancelled, WatchMode::Folders, FAST).is_none());
            let cancel = CancellationToken::new();
            assert!(context.spawn_watch(cancel.clone(), WatchMode::Folders, FAST).is_some());
            assert!(context.spawn_watch(CancellationToken::new(), WatchMode::Folders, FAST).is_none());
            cancel.cancel();
            // Once stopped, it can be started again.
            let again = CancellationToken::new();
            assert!(context.spawn_watch(again.clone(), WatchMode::Folders, FAST).is_some());
            again.cancel();
        });
    }

    const FAST: watch::Timing = watch::Timing {
        first: Duration::from_millis(100),
        missing: Duration::from_millis(300),
        failing: Duration::from_millis(300),
        look: Duration::from_millis(300),
    };

    /// A vault being watched, with every announcement collected. The tests
    /// that watch a real folder run on Unix only, and all but one of them on
    /// Linux only, so elsewhere most of this goes unused.
    #[cfg(unix)]
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    struct Watching {
        home: tempfile::TempDir,
        root: PathBuf,
        context: Arc<VaultContext>,
        events: Arc<Mutex<Vec<String>>>,
        /// How often the device's stream was ended, so that it caught up.
        ended: Arc<AtomicU64>,
        cancel: CancellationToken,
    }

    #[cfg(unix)]
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    impl Watching {
        async fn start(mode: WatchMode, prepare: impl FnOnce(&Path)) -> Self {
            let home = tempfile::tempdir().unwrap();
            let root = home.path().join("Notes");
            std::fs::create_dir_all(&root).unwrap();
            prepare(&root);
            Self::start_at(home, root, mode, Duration::from_millis(400)).await
        }

        async fn start_at(home: tempfile::TempDir, root: PathBuf, mode: WatchMode, settle: Duration) -> Self {
            let context = VaultContext::new(root.clone());
            let events = Arc::new(Mutex::new(Vec::new()));
            let ended = Arc::new(AtomicU64::new(0));
            {
                let mut subscription = context.subscribe();
                let (events, ended) = (Arc::clone(&events), Arc::clone(&ended));
                let context = Arc::downgrade(&context);
                tokio::spawn(async move {
                    loop {
                        while let Some(json) = subscription.next().await {
                            events.lock().unwrap().push(json.to_string());
                        }
                        // Ended by the server: opened again, as a device does.
                        let Some(context) = context.upgrade() else { return };
                        subscription = context.subscribe();
                        ended.fetch_add(1, Ordering::SeqCst);
                    }
                });
            }
            let cancel = CancellationToken::new();
            let mut changes = context.spawn_watch(cancel.clone(), mode, FAST).unwrap();
            {
                let (context, root, cancel) = (Arc::clone(&context), root.clone(), cancel.clone());
                tokio::spawn(async move {
                    loop {
                        let next = tokio::select! {
                            () = cancel.cancelled() => None,
                            next = changes.recv() => next,
                        };
                        let Some(path) = next else { return };
                        context.announce_with(&path, resolve_in(&root)).await.unwrap();
                    }
                });
            }
            tokio::time::sleep(settle).await; // the first walk, which announces nothing
            Watching { home, root, context, events, ended, cancel }
        }

        fn events(&self) -> Vec<String> {
            self.events.lock().unwrap().clone()
        }

        /// Waits until the device has been made to catch up `times` times.
        async fn caught_up(&self, times: u64) -> bool {
            self.until_with(|_| self.ended.load(Ordering::SeqCst) >= times).await
                && self.ended.load(Ordering::SeqCst) == times
        }

        fn said(&self) -> String {
            self.context.said.lock().unwrap().join("\n")
        }

        async fn until(&self, wanted: &str) -> bool {
            self.until_with(|events| events.iter().any(|event| event == wanted)).await
        }

        async fn until_with(&self, condition: impl Fn(&[String]) -> bool) -> bool {
            let started = std::time::Instant::now();
            while started.elapsed() < Duration::from_secs(8) {
                if condition(&self.events()) {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            condition(&self.events())
        }

        fn count(&self, wanted: &str) -> usize {
            self.events().iter().filter(|event| *event == wanted).count()
        }

        fn mentioning(&self, path: &str) -> Vec<String> {
            let quoted = format!("\"path\":{}", serde_json::to_string(path).unwrap());
            self.events().into_iter().filter(|event| event.contains(&quoted)).collect()
        }
    }

    #[cfg(unix)]
    impl Drop for Watching {
        fn drop(&mut self) {
            self.cancel.cancel();
        }
    }

    #[cfg(unix)]
    fn write(path: PathBuf, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[cfg(unix)]
    async fn sleep(ms: u64) {
        tokio::time::sleep(Duration::from_millis(ms)).await;
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_outside_change_in_an_existing_subfolder_is_announced_and_an_api_save_is_not() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Ideas/Seed.md"), "# Seed\n")).await;
        write(at.root.join("Ideas/Seed.md"), "# Seed\n\nedited\n");
        assert!(at.until(&upsert("Ideas/Seed.md", "# Seed\n\nedited\n")).await, "{:?}", at.events());
        // An API save, noted by the store before it lands.
        at.context.echo().note_own_write("Ideas/Api.md", &sha256_hex(b"api"));
        write(at.root.join("Ideas/Api.md"), "api");
        sleep(500).await;
        assert_eq!(at.mentioning("Ideas/Api.md"), Vec::<String>::new());
        // The server's own temp files are never announced.
        write(at.root.join(".spacelink-tmp-0000"), "x");
        std::fs::rename(at.root.join(".spacelink-tmp-0000"), at.root.join("Atomic.md")).unwrap();
        assert!(at.until(&upsert("Atomic.md", "x")).await, "{:?}", at.events());
        assert!(!at.events().iter().any(|event| event.contains("spacelink-tmp")));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_folder_deleted_and_made_anew_in_one_go_is_watched_again() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Journal/Old.md"), "# Old\n")).await;
        std::fs::remove_dir_all(at.root.join("Journal")).unwrap();
        std::fs::create_dir(at.root.join("Journal")).unwrap();
        write(at.root.join("Journal/New.md"), "# New\n");
        assert!(at.until(&upsert("Journal/New.md", "# New\n")).await, "{:?}", at.events());
        write(at.root.join("Journal/Later.md"), "# Later\n");
        assert!(at.until(&upsert("Journal/Later.md", "# Later\n")).await, "{:?}", at.events());
        sleep(300).await;
        assert_eq!(at.mentioning("Journal/Old.md"), vec![remove("Journal/Old.md")]);
        assert_eq!(at.mentioning("Journal/Journal"), Vec::<String>::new());
        assert_eq!(at.mentioning("Journal"), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn every_file_of_a_folder_moved_out_is_announced_gone_attachments_included() {
        let at = Watching::start(WatchMode::Folders, |root| {
            write(root.join("Trip/Plan.md"), "# Plan\n");
            write(root.join("Trip/map.png"), "not really a png");
        })
        .await;
        std::fs::rename(at.root.join("Trip"), at.home.path().join("Trip")).unwrap();
        assert!(at.until(&remove("Trip/map.png")).await, "{:?}", at.events());
        assert!(at.until(&remove("Trip/Plan.md")).await, "{:?}", at.events());
        sleep(300).await;
        assert_eq!(at.mentioning("Trip"), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_new_folder_under_the_name_of_one_moved_away_is_watched_and_the_moved_one_reports_under_its_new_name() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Inbox/x.md"), "# x\n")).await;
        std::fs::rename(at.root.join("Inbox"), at.root.join("Inbox-2026-12")).unwrap();
        std::fs::create_dir(at.root.join("Inbox")).unwrap();
        assert!(at.until(&upsert("Inbox-2026-12/x.md", "# x\n")).await, "{:?}", at.events());
        assert!(at.until(&remove("Inbox/x.md")).await, "{:?}", at.events());
        write(at.root.join("Inbox/new.md"), "# new\n");
        assert!(at.until(&upsert("Inbox/new.md", "# new\n")).await, "{:?}", at.events());
        write(at.root.join("Inbox-2026-12/x.md"), "# x, edited after the move\n");
        assert!(at.until(&upsert("Inbox-2026-12/x.md", "# x, edited after the move\n")).await, "{:?}", at.events());
        sleep(300).await;
        assert_eq!(at.mentioning("Inbox/x.md"), vec![remove("Inbox/x.md")]);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_watch_is_taken_again_when_the_vault_folder_itself_is_replaced() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Home.md"), "# Home\n")).await;
        std::fs::rename(&at.root, at.home.path().join("Notes.old")).unwrap();
        std::fs::create_dir(&at.root).unwrap();
        write(at.root.join("Home.md"), "# Home\n");
        assert!(at.caught_up(1).await, "{:?} {}", at.ended, at.said());
        write(at.root.join("Home.md"), "# Home\n\nedited in the restored folder\n");
        assert!(at.until(&upsert("Home.md", "# Home\n\nedited in the restored folder\n")).await, "{:?}", at.events());
        write(at.home.path().join("Notes.old/Home.md"), "# Home\n\nin the old copy\n");
        sleep(500).await;
        assert!(!at.events().iter().any(|event| event.contains(&sha256_hex(b"# Home\n\nin the old copy\n"))));
        assert_eq!(at.mentioning("Notes"), Vec::<String>::new());
        assert_eq!(at.mentioning(""), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_watch_is_taken_again_when_the_vault_folder_comes_back_after_a_while_away() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Home.md"), "# Home\n")).await;
        std::fs::rename(&at.root, at.home.path().join("Away")).unwrap();
        sleep(800).await;
        assert_eq!(at.said().matches("has gone; watching for it to come back").count(), 1, "{}", at.said());
        assert_eq!(at.ended.load(Ordering::SeqCst), 0, "told to catch up while there was nothing to list");
        std::fs::rename(at.home.path().join("Away"), at.home.path().join("Copy")).unwrap();
        std::fs::create_dir(&at.root).unwrap();
        assert!(at.caught_up(1).await, "{:?} {}", at.ended, at.said());
        write(at.root.join("Back.md"), "# Back\n");
        assert!(at.until(&upsert("Back.md", "# Back\n")).await, "{:?}", at.events());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_file_that_went_away_is_announced_once_not_once_per_event() {
        let at = Watching::start(WatchMode::Folders, |root| {
            write(root.join("Old/c.md"), "# c\n");
            write(root.join("Old/d.png"), "png");
        })
        .await;
        // `sed -i`: a scratch file, written twice and moved over the note.
        write(at.root.join("sedA1b2C3"), "# note\n");
        write(at.root.join("sedA1b2C3"), "# note\n\nedited\n");
        std::fs::rename(at.root.join("sedA1b2C3"), at.root.join("note.md")).unwrap();
        assert!(at.until(&upsert("note.md", "# note\n\nedited\n")).await, "{:?}", at.events());
        std::fs::remove_dir_all(at.root.join("Old")).unwrap();
        assert!(at.until(&remove("Old/d.png")).await, "{:?}", at.events());
        sleep(600).await;
        assert!(at.count(&remove("sedA1b2C3")) <= 1, "{:?}", at.events());
        assert_eq!(at.mentioning("Old/c.md"), vec![remove("Old/c.md")]);
        assert_eq!(at.mentioning("Old/Old"), Vec::<String>::new());
        assert_eq!(at.mentioning("Old"), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_to_a_folder_itself_is_not_a_note_that_went_away() {
        use std::os::unix::fs::PermissionsExt;
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Projects/Plan.md"), "# Plan\n")).await;
        std::fs::set_permissions(at.root.join("Projects"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(&at.root, std::fs::Permissions::from_mode(0o755)).unwrap();
        sleep(800).await; // past a look, too
        assert_eq!(at.events(), Vec::<String>::new());
        assert!(!at.said().contains("has gone"), "{}", at.said());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_note_deleted_again_after_it_came_back_is_announced_again_by_the_watch() {
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Flip.md"), "# Flip\n")).await;
        std::fs::remove_file(at.root.join("Flip.md")).unwrap();
        assert!(at.until_with(|events| events.iter().filter(|e| **e == remove("Flip.md")).count() == 1).await);
        write(at.root.join("Flip.md"), "# Flip\n");
        assert!(at.until(&upsert("Flip.md", "# Flip\n")).await, "{:?}", at.events());
        std::fs::remove_file(at.root.join("Flip.md")).unwrap();
        assert!(
            at.until_with(|events| events.iter().filter(|e| **e == remove("Flip.md")).count() == 2).await,
            "{:?}",
            at.events()
        );
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_folder_moved_away_and_straight_back_is_still_watched() {
        // The parent reports the folder moving out and then in again, and by
        // then it is the same folder at the same name. `notify` drops its
        // watches on a path its parent reports moved away and on all under it,
        // so they are asked for again rather than assumed.
        let at = Watching::start(WatchMode::Folders, |root| write(root.join("Box/Sub/Deep/a.md"), "a")).await;
        std::fs::rename(at.root.join("Box"), at.home.path().join("Box")).unwrap();
        std::fs::rename(at.home.path().join("Box"), at.root.join("Box")).unwrap();
        sleep(300).await;
        for note in ["Box/b.md", "Box/Sub/b.md", "Box/Sub/Deep/b.md"] {
            write(at.root.join(note), "b");
            assert!(at.until(&upsert(note, "b")).await, "{note}: {:?}", at.events());
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_folder_moved_in_has_its_files_announced() {
        let at = Watching::start(WatchMode::Folders, |_| {}).await;
        write(at.home.path().join("Incoming/a.md"), "a");
        write(at.home.path().join("Incoming/Sub/b.md"), "b");
        std::fs::rename(at.home.path().join("Incoming"), at.root.join("Incoming")).unwrap();
        assert!(at.until(&upsert("Incoming/a.md", "a")).await, "{:?}", at.events());
        assert!(at.until(&upsert("Incoming/Sub/b.md", "b")).await, "{:?}", at.events());
        write(at.root.join("Incoming/Sub/c.md"), "c");
        assert!(at.until(&upsert("Incoming/Sub/c.md", "c")).await, "{:?}", at.events());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_folder_that_is_not_there_yet_is_waited_for_and_then_watched() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("NotYet");
        let at = Watching::start_at(home, root.clone(), WatchMode::Folders, Duration::from_millis(100)).await;
        assert!(at.said().contains("is not there yet; watching for it"), "{}", at.said());
        std::fs::create_dir_all(&root).unwrap();
        write(root.join("Arrived.md"), "# Arrived\n");
        assert!(at.caught_up(1).await, "{:?} {}", at.ended, at.said());
        write(root.join("Typed.md"), "# Typed\n");
        assert!(at.until(&upsert("Typed.md", "# Typed\n")).await, "{:?} {}", at.events(), at.said());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stopped_watch_stops_waiting_for_its_folder() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("NeverMade");
        let at = Watching::start_at(home, root.clone(), WatchMode::Folders, Duration::from_millis(100)).await;
        at.cancel.cancel();
        std::fs::create_dir_all(&root).unwrap();
        sleep(800).await;
        write(root.join("TooLate.md"), "# Too late\n");
        sleep(500).await;
        assert_eq!(at.events(), Vec::<String>::new());
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_that_cannot_be_watched_is_said_once_and_watched_when_it_can_be() {
        let home = tempfile::tempdir().unwrap();
        write(home.path().join("notafolder"), "this is a file\n");
        let root = home.path().join("notafolder/inside");
        let at = Watching::start_at(home, root.clone(), WatchMode::Folders, Duration::from_millis(300)).await;
        assert!(at.said().contains("could not watch the vault"), "{}", at.said());
        assert!(!at.said().contains("is not there yet"), "{}", at.said());
        sleep(700).await;
        assert_eq!(at.said().matches("could not watch the vault").count(), 1, "{}", at.said());
        assert_eq!(at.ended.load(Ordering::SeqCst), 0);

        std::fs::remove_file(at.home.path().join("notafolder")).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        assert!(at.caught_up(1).await, "{:?} {}", at.ended, at.said());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stopped_watch_announces_nothing_more() {
        let at = Watching::start(WatchMode::Folders, |_| {}).await;
        at.cancel.cancel();
        sleep(100).await;
        write(at.root.join("After.md"), "after");
        sleep(500).await;
        assert_eq!(at.events(), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn with_one_recursive_watch_folders_that_go_and_come_are_still_announced_file_by_file() {
        let at = Watching::start(WatchMode::Recursive, |root| {
            write(root.join("Trip/Plan.md"), "# Plan\n");
            write(root.join("Trip/Days/One.md"), "1");
        })
        .await;
        write(at.root.join("Trip/Days/Two.md"), "2");
        assert!(at.until(&upsert("Trip/Days/Two.md", "2")).await, "{:?}", at.events());
        std::fs::rename(at.root.join("Trip"), at.home.path().join("Trip")).unwrap();
        assert!(at.until(&remove("Trip/Plan.md")).await, "{:?}", at.events());
        assert!(at.until(&remove("Trip/Days/One.md")).await, "{:?}", at.events());
        assert!(at.until(&remove("Trip/Days/Two.md")).await, "{:?}", at.events());
        std::fs::rename(at.home.path().join("Trip"), at.root.join("Back")).unwrap();
        assert!(at.until(&upsert("Back/Plan.md", "# Plan\n")).await, "{:?}", at.events());
        sleep(300).await;
        assert_eq!(at.mentioning("Trip"), Vec::<String>::new());
        assert_eq!(at.mentioning("Back"), Vec::<String>::new());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_public_start_announces_through_the_store() {
        // `start_watching` itself, as `Vaults` calls it: the watch runs, and a
        // start on a cancelled token starts nothing.
        let home = tempfile::tempdir().unwrap();
        let vaults = Vaults::new(home.path().to_path_buf());
        let cancel = CancellationToken::new();
        cancel.cancel();
        vaults.start_watching(cancel, WatchMode::Folders);
        assert!(vaults.primary().watch.lock().unwrap().is_none());
        let cancel = CancellationToken::new();
        vaults.start_watching(cancel.clone(), WatchMode::Folders);
        assert!(vaults.primary().watch.lock().unwrap().is_some());
        // A folder opened later is watched with the same token.
        let other = tempfile::tempdir().unwrap();
        let context = vaults.vault_for(&other.path().to_string_lossy());
        assert!(context.watch.lock().unwrap().as_ref().is_some_and(|token| !token.is_cancelled()));
        cancel.cancel();
        // After the stop, a folder opened later is not watched.
        let third = tempfile::tempdir().unwrap();
        let late = vaults.vault_for(&third.path().to_string_lossy());
        assert!(late.watch.lock().unwrap().is_none());
    }
}
