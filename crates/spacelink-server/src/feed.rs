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

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::common::util::{random_hex, resolve_from_cwd};
use crate::common::{Actor, ChangeEvent, HistoryOptions, ServerConfig, VaultError, WatchMode};
use crate::history::{Action, Entry, History};
use crate::meaning::Meaning;
use crate::proposals::Proposal;
use crate::vault::{Patient, ResolvedPath, VaultStore};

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
/// How long an account waits for a look at another one's folder
/// (`OTHERS_LOOK_MS`): the drive under that one may have stopped answering.
const OTHERS_LOOK: Duration = Duration::from_millis(2_000);
/// How long an account waits for its own folder to be looked at. A disk that has
/// to spin up takes up to ten seconds; one that takes longer than this has
/// stopped answering.
const OWN_LOOK: Duration = Duration::from_millis(15_000);
/// How long a look may be out before the disk is asked once more, and then for
/// as long again each time. The usual way out of a network drive that hangs is to
/// unmount it and mount it anew, and what was asked of the old one is never answered.
const LOST_LOOK: Duration = Duration::from_millis(30_000);
/// How long it waits for one that is likely not to answer: enough for a drive
/// that is well again, and nothing a person would notice for one that is not.
const SHORT_LOOK: Duration = Duration::from_millis(100);
/// How long a folder that did not answer within [`OTHERS_LOOK`] is given only
/// [`SHORT_LOOK`] by the same context.
const NO_PATIENCE: Duration = Duration::from_millis(5_000);
/// How often one request looks up a path, or compares a context, before it does
/// without. Each round after the first follows a change another request made, so
/// this many are never needed; it is here so that no request can go round for ever.
const COMPARE_ROUNDS: usize = 32;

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

/// One thing the open change streams of a folder are told. Whether a listener
/// may hear it is for `http::events` to say, which knows the rules; it is written
/// out once for all of them.
#[derive(Debug)]
pub struct FeedItem {
    pub news: News,
    /// What stands after `data: `.
    pub json: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum News {
    Change(ChangeEvent),
    /// An entry of the history was written.
    Entry {
        path: String,
        from: Option<String>,
    },
    /// An AI suggested a change, or one it suggested was settled.
    Suggestion(Box<Proposal>),
}

impl FeedItem {
    fn change(event: ChangeEvent) -> FeedItem {
        FeedItem { json: event.to_json(), news: News::Change(event) }
    }

    fn entry(entry: &Entry) -> FeedItem {
        #[derive(serde::Serialize)]
        struct Said<'a> {
            id: &'a str,
            action: Action,
            path: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            from: Option<&'a str>,
            actor: &'a Actor,
        }
        let Entry { id, action, path, from, actor, .. } = entry;
        let said = Said { id, action: *action, path, from: from.as_deref(), actor };
        FeedItem {
            json: serde_json::to_string(&said).expect("an entry always serialises"),
            news: News::Entry { path: path.clone(), from: from.clone() },
        }
    }

    fn suggestion(proposal: &Proposal, state: &str) -> FeedItem {
        #[derive(serde::Serialize)]
        struct Said<'a> {
            id: &'a str,
            path: &'a str,
            state: &'a str,
        }
        let said = Said { id: &proposal.id, path: &proposal.path, state };
        FeedItem {
            json: serde_json::to_string(&said).expect("a suggestion always serialises"),
            news: News::Suggestion(Box::new(proposal.clone())),
        }
    }
}

/// How the history of every folder is kept, and who is told that a note there
/// has changed.
#[derive(Clone)]
pub struct Keeping {
    options: HistoryOptions,
    /// One name for the whole process, whether or not this PC has one.
    device: String,
    record_outside: bool,
    meaning: Arc<Meaning>,
}

impl Keeping {
    pub fn new(config: &ServerConfig, meaning: Arc<Meaning>) -> Self {
        Keeping {
            options: config.history,
            device: config.device.clone().unwrap_or_else(|| random_hex(4)),
            record_outside: config.record_outside,
            meaning,
        }
    }
}

/// One vault folder: its store, its echo filter, its watcher and its open
/// change streams (`createVault(root)`, feed.md §2.1).
pub struct VaultContext {
    root: PathBuf,
    store: VaultStore,
    echo: Arc<EchoFilter>,
    listeners: Mutex<Vec<(u64, mpsc::Sender<Arc<FeedItem>>)>>,
    /// Where the paths changed without this server go for its history, while
    /// the folder is watched.
    outside: Mutex<Option<mpsc::UnboundedSender<String>>>,
    next_listener: AtomicU64,
    /// `bigFiles`: when each big attachment was last announced, for [`BIG_FILE_EVERY`].
    big_files: Mutex<HashMap<String, Instant>>,
    /// The cancellation of the watch in progress, if one was started. A context
    /// is watched once at a time: a second start while the first still runs
    /// would put two watches, and two of every announcement, on one folder.
    watch: Mutex<Option<CancellationToken>>,
    /// Which folder its root was when last looked at, and whether that has been
    /// compared with the others.
    seen: Mutex<Seen>,
    /// Another context has taken its place ([`Self::abandon`]).
    abandoned: AtomicBool,
    /// Told of every change to a note, to read it again.
    meaning: Option<Arc<Meaning>>,
    /// What the watch said on stderr, kept for the tests to read.
    #[cfg(test)]
    said: Mutex<Vec<String>>,
}

/// What is remembered of a context's folder. A new account's folder is compared
/// with this, and not with the disk: one drive that had stopped answering kept
/// every account waiting that had not been asked for before.
#[derive(Default)]
struct Seen {
    /// `None` while the folder is missing, or has never been seen.
    folder: Option<tree::Identity>,
    /// Whether it has been compared with every other context's folder.
    compared: bool,
    /// When to wait long again for the folder it may share with another
    /// context. The last time, that one did not answer.
    patient_at: Option<Instant>,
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
        VaultContext::keeping(root, None)
    }

    /// [`Self::new`], with what changes in the folder remembered, if `keeping`
    /// says how. That touches the disk no sooner than the rest.
    fn keeping(root: PathBuf, keeping: Option<&Keeping>) -> Arc<Self> {
        let echo = Arc::new(EchoFilter::new());
        let hook = {
            let echo = Arc::clone(&echo);
            Arc::new(move |path: &str, hash: &str| echo.note_own_write(path, hash))
        };
        let landed = {
            let echo = Arc::clone(&echo);
            Arc::new(move |path: &str, hash: &str| echo.note_landed(path, hash))
        };
        let history = keeping.map(|Keeping { options, device, record_outside, .. }| {
            Patient::new(History::new(root.clone(), *options, Some(device.clone()), *record_outside), options.days)
        });
        let context = Arc::new(VaultContext {
            store: VaultStore::keeping(root.clone(), Some(hook), Some(landed), history),
            root,
            echo,
            listeners: Mutex::new(Vec::new()),
            next_listener: AtomicU64::new(0),
            big_files: Mutex::new(HashMap::new()),
            watch: Mutex::new(None),
            seen: Mutex::new(Seen::default()),
            abandoned: AtomicBool::new(false),
            outside: Mutex::new(None),
            meaning: keeping.map(|keeping| Arc::clone(&keeping.meaning)),
            #[cfg(test)]
            said: Mutex::new(Vec::new()),
        });
        if let Some(history) = context.store.history().map(Patient::history) {
            let listening = Arc::downgrade(&context);
            history.on_entry(Box::new(move |entry| {
                if let Some(context) = listening.upgrade() {
                    context.tell_entry(Some(entry));
                }
            }));
            let listening = Arc::downgrade(&context);
            history.on_settled(Box::new(move |proposal| {
                if let Some(context) = listening.upgrade() {
                    context.tell_suggestion(proposal, true);
                }
            }));
        }
        context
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
    ///
    /// The change is on disk by now, so the search by meaning is told here too.
    pub fn broadcast(&self, event: ChangeEvent) {
        if let Some(meaning) = &self.meaning {
            meaning.changed(self);
        }
        self.tell(FeedItem::change(event));
    }

    /// Tells of a new entry in the history. A named event, as the heartbeat is:
    /// an app from before it, which listens with `onmessage` only, never sees it.
    pub fn tell_entry(&self, entry: Option<&Entry>) {
        if let Some(entry) = entry {
            self.tell(FeedItem::entry(entry));
        }
    }

    /// Tells of a change that waits for the user now, or that was decided on. A
    /// named event too.
    pub fn tell_suggestion(&self, proposal: &Proposal, settled: bool) {
        self.tell(FeedItem::suggestion(proposal, if settled { "settled" } else { "waiting" }));
    }

    fn tell(&self, item: FeedItem) {
        let item = Arc::new(item);
        let mut listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        listeners.retain(|(_, sender)| sender.try_send(Arc::clone(&item)).is_ok());
    }

    /// Has the history look for what changed while nobody watched the folder. For
    /// when a watch has been taken, or has missed something. `replaced`: another
    /// folder is there than the one watched before.
    fn catch_up(&self, replaced: bool) {
        if let Some(history) = self.store.history().map(Patient::history) {
            if replaced { history.catch_up_replaced() } else { history.catch_up() }
        }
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

    /// Whether another context may still be open on its folder, as far as anybody
    /// knows ([`Vaults::settled`]).
    pub fn is_unresolved(&self) -> bool {
        !self.seen().compared
    }

    /// Remembers which folder the root is now, or that there is none. Another
    /// one than before has yet to be compared with the other contexts' folders.
    fn saw(&self, folder: Option<tree::Identity>) {
        let mut seen = self.seen();
        if folder.is_none() || seen.folder != folder {
            *seen = Seen { folder, ..Seen::default() };
        }
    }

    /// No other context is open on `folder`: settled, if that is still its folder.
    fn alone_on(&self, folder: tree::Identity) {
        let mut seen = self.seen();
        seen.compared |= seen.folder == Some(folder);
    }

    fn seen(&self) -> std::sync::MutexGuard<'_, Seen> {
        self.seen.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Lets go of a context another one has taken the place of: its watch ends,
    /// for good, and its devices reconnect and are given the other. So does its
    /// history, which blocks: the other one is to record this folder from now on.
    fn abandon(&self) {
        {
            let watch = self.watch.lock().unwrap_or_else(|e| e.into_inner());
            self.abandoned.store(true, Ordering::Relaxed);
            if let Some(cancel) = watch.as_ref() {
                cancel.cancel();
            }
        }
        self.end_streams();
        if let Some(history) = self.store.history() {
            history.close();
        }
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
        let changed = path.clone();
        match found {
            // A folder appearing is not a note going away.
            Found::NotAFile => return Ok(None),
            Found::Absent => {
                if self.echo.is_own_echo(&path, "", mark) || self.echo.already_announced_gone(&path) {
                    return Ok(None);
                }
                // The file is gone, and with it what was last written there: a
                // file that comes back with the same bytes is news, not an echo.
                self.echo.note_seen(&path, "", mark);
                self.broadcast(ChangeEvent::Remove { path, origin: None });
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
                self.broadcast(ChangeEvent::Upsert { path, hash, origin: None });
            }
            Found::File(hash) => {
                if self.echo.is_own_echo(&path, &hash, mark) {
                    return Ok(None);
                }
                self.echo.note_seen(&path, &hash, mark);
                self.broadcast(ChangeEvent::Upsert { path, hash, origin: None });
            }
        }
        if let Some(outside) = &*self.outside.lock().unwrap_or_else(|e| e.into_inner()) {
            let _ = outside.send(changed);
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
        if self.store.history().is_some() {
            let (sender, outside) = mpsc::unbounded_channel();
            *self.outside.lock().unwrap_or_else(|e| e.into_inner()) = Some(sender);
            tokio::spawn(record_in_order(Arc::clone(self), outside, cancel.clone()));
        }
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
            let running = current.as_ref().is_some_and(|running| !running.is_cancelled());
            if running || self.abandoned.load(Ordering::Relaxed) {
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

/// Hands the history of one context what the announcer told the devices of,
/// behind it and not in its way: a `git checkout` is thousands. What is still
/// waiting when the watch ends is found by the comparison of the next start.
async fn record_in_order(
    context: Arc<VaultContext>,
    mut changes: mpsc::UnboundedReceiver<String>,
    cancel: CancellationToken,
) {
    let mut waiting = Waiting::default();
    loop {
        while let Ok(path) = changes.try_recv() {
            waiting.push(path);
        }
        let path = match waiting.pop() {
            Some(path) => path,
            None => {
                let next = tokio::select! {
                    biased;
                    () = cancel.cancelled() => None,
                    next = changes.recv() => next,
                };
                let Some(path) = next else { return };
                path
            }
        };
        if cancel.is_cancelled() {
            return;
        }
        // One raised on purpose: the vault's folder, or the path to this file,
        // is not what it was when the change was seen.
        if let Err(error) = context.store.changed_outside(&path).await
            && !error.is_deliberate()
        {
            context.say(format!("SpaceLink: could not write a change down ({}).", error.message()));
        }
    }
}

/// The paths waiting their turn with the announcer, or the history, in arrival order, each once.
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

/// An open change stream's queue. Yields each event and `None` once the stream must end: [`Vaults::end_streams`],
/// a full queue, or the context going away.
pub struct Subscription {
    id: u64,
    receiver: mpsc::Receiver<Arc<FeedItem>>,
    context: Weak<VaultContext>,
}

impl Subscription {
    /// The next event, or `None` when the stream is over.
    pub async fn next(&mut self) -> Option<Arc<FeedItem>> {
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
    #[cfg(test)]
    tests::wait_for_the_drive(root);
    identity_in(root, &std::fs::metadata(root).ok()?)
}

/// [`folder_identity`], for a root that has been looked at already.
fn identity_in(root: &Path, meta: &std::fs::Metadata) -> Option<tree::Identity> {
    meta.is_dir().then(|| tree::Identity::of(root, meta, true)).filter(tree::Identity::known)
}

/// The looks at folders that are under way, by path: one at a time for each, on
/// one blocking thread, however many requests ask. A drive that never answers
/// costs that one thread.
#[derive(Default)]
struct Looks {
    going: Arc<Mutex<HashMap<PathBuf, Arc<Look>>>>,
}

struct Look {
    began: Instant,
    /// How long after `began` the disk is asked once more ([`LOST_LOOK`]).
    again_after: Mutex<Duration>,
    /// `None` until the disk has answered.
    found: Mutex<Option<Option<tree::Identity>>>,
    done: Condvar,
    /// `done`, for those who wait without a thread.
    answered: CancellationToken,
}

impl Looks {
    /// What [`folder_identity`] finds at `root` now, or `None` when the disk has
    /// not said within `limit`, which tells nothing about the folder.
    ///
    /// A look that was under way already may have begun before the folder
    /// changed, so it is waited for and another one made. One that is overdue is
    /// not waited for at all.
    fn at(&self, root: &Path, limit: Duration) -> Option<Option<tree::Identity>> {
        let asked = Instant::now();
        loop {
            let look = self.under_way(root)?;
            let left = (look.began.min(asked) + limit).saturating_duration_since(Instant::now());
            let found = look.found.lock().unwrap_or_else(|e| e.into_inner());
            let (found, _) =
                look.done.wait_timeout_while(found, left, |found| found.is_none()).unwrap_or_else(|e| e.into_inner());
            if found.is_none() || look.began >= asked {
                return *found;
            }
        }
    }

    /// Whether the disk says anything at all about `root` before a look at it has
    /// taken `limit`. The one under way will do for that. Nobody holds a thread
    /// while waiting here, and none waits for a look that is overdue.
    /// Only for `grace`, if that is longer.
    async fn answers(&self, root: &Path, limit: Duration, grace: Duration) -> bool {
        let Some(look) = self.under_way(root) else { return false };
        let until = (look.began + limit).max(Instant::now() + grace);
        tokio::time::timeout_at(until.into(), look.answered.cancelled()).await.is_ok()
    }

    /// What a look at `root` finds, or `None` when the disk has not said within
    /// `limit`. The one under way will do. Nobody holds a thread while waiting.
    async fn found(&self, root: &Path, limit: Duration) -> Option<Option<tree::Identity>> {
        let look = self.under_way(root)?;
        tokio::time::timeout(limit, look.answered.cancelled()).await.ok()?;
        *look.found.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The look at `root` under way, begun now if there is none.
    fn under_way(&self, root: &Path) -> Option<Arc<Look>> {
        let mut going = self.going.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(look) = going.get(root) {
            let mut again_after = look.again_after.lock().unwrap_or_else(|e| e.into_inner());
            if look.began.elapsed() >= *again_after && self.ask(root, look).is_some() {
                *again_after = look.began.elapsed() * 2;
            }
            return Some(Arc::clone(look));
        }
        let look = Arc::new(Look {
            began: Instant::now(),
            again_after: Mutex::new(LOST_LOOK),
            found: Mutex::new(None),
            done: Condvar::new(),
            answered: CancellationToken::new(),
        });
        self.ask(root, &look)?;
        going.insert(root.to_path_buf(), Arc::clone(&look));
        Some(look)
    }

    /// Has the disk asked for `look`. Whichever answer comes first counts, for
    /// everybody who waits. The caller holds the lock on `going`.
    fn ask(&self, root: &Path, look: &Arc<Look>) -> Option<()> {
        let (mine, all, path) = (Arc::clone(look), Arc::clone(&self.going), root.to_path_buf());
        let look_now = move || {
            let answer = folder_identity(&path);
            let mut going = all.lock().unwrap_or_else(|e| e.into_inner());
            // Not one begun since, when this answer is the later of two.
            if going.get(&path).is_some_and(|now| Arc::ptr_eq(now, &mine)) {
                going.remove(&path);
            }
            drop(going);
            mine.found.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(answer);
            mine.done.notify_all();
            mine.answered.cancel();
        };
        // On a thread kept for such work where there is one: every request asks
        // for a look, and a new thread takes longer than reading a note.
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(look_now)),
            Err(_) => drop(std::thread::Builder::new().name("folder-look".to_string()).spawn(look_now).ok()?),
        }
        Some(())
    }
}

/// The folder registry (`byFolder`, feed.md §2.2): one context per folder,
/// found by its lexically resolved path or, for a new spelling, by what the
/// disk says it is; the command line's folder first. A path keeps its entry,
/// but the context it is known by can change ([`Vaults::vault_for`]).
pub struct Vaults {
    primary: Arc<VaultContext>,
    /// `None`: no history is kept, of any folder.
    keeping: Option<Keeping>,
    by_folder: Mutex<HashMap<PathBuf, Arc<VaultContext>>>,
    watching: Mutex<Option<(CancellationToken, WatchMode)>>,
    looks: Looks,
}

/// The context in use where `context` was: itself, unless it has been given up
/// for another. A context's own path always leads to one that is in use.
fn in_use(by_folder: &HashMap<PathBuf, Arc<VaultContext>>, context: &Arc<VaultContext>) -> Arc<VaultContext> {
    Arc::clone(by_folder.get(context.root()).unwrap_or(context))
}

/// The context a path leads to ([`Vaults::reach`]).
pub struct Reached {
    pub context: Arc<VaultContext>,
    /// Whether that is only so as far as anybody remembers: the context is known
    /// by another path, whose drive did not answer. Good enough to read on and
    /// to keep a stream, never to change anything: written through that path, a
    /// save ended up wherever it had been pointed meanwhile.
    pub remembered: bool,
}

/// Whether a path still leads to the folder of the context it is known by.
#[derive(PartialEq)]
enum Leads {
    There,
    /// It did when that folder was last seen, and now it does not answer.
    ThereAsRemembered,
    Elsewhere,
}

/// Whether another context is open on a folder.
enum Beside {
    Nobody,
    Same(Arc<VaultContext>),
    /// One was when last seen, and its folder did not answer in time.
    Unknown,
}

impl Vaults {
    /// The registry, holding only the primary folder (already absolute and resolved).
    pub fn new(primary_root: PathBuf) -> Self {
        Vaults::with(primary_root, None)
    }

    /// [`Self::new`], with what changes in each folder remembered.
    pub fn keeping(primary_root: PathBuf, keeping: Keeping) -> Self {
        Vaults::with(primary_root, Some(keeping))
    }

    fn with(primary_root: PathBuf, keeping: Option<Keeping>) -> Self {
        let primary = VaultContext::keeping(primary_root.clone(), keeping.as_ref());
        let folder = folder_identity(&primary_root);
        primary.saw(folder);
        if let Some(folder) = folder {
            primary.alone_on(folder);
        }
        let mut by_folder = HashMap::new();
        by_folder.insert(primary_root, Arc::clone(&primary));
        let (by_folder, watching) = (Mutex::new(by_folder), Mutex::new(None));
        Vaults { primary, keeping, by_folder, watching, looks: Looks::default() }
    }

    /// The command line's folder: what the static token serves.
    pub fn primary(&self) -> &Arc<VaultContext> {
        &self.primary
    }

    /// Whether the drive under `root` answers. Asked before each operation on a
    /// vault's files: each request that waited for a drive that had stopped
    /// answering kept a thread, and once those were gone nobody was served.
    pub async fn answers(&self, root: &Path) -> bool {
        self.looks.answers(root, OWN_LOOK, Duration::ZERO).await
    }

    /// Which of these are not the folder of this vault, for sure: a drive that does
    /// not answer in time tells nothing. A few looks at a time, since each keeps a
    /// thread for as long as its drive is silent.
    pub(crate) async fn elsewhere(&self, folders: &[String], context: &VaultContext) -> HashSet<String> {
        let until = Instant::now() + OTHERS_LOOK;
        let left = || until.saturating_duration_since(Instant::now());
        let mut found = HashSet::new();
        let others: Vec<_> = folders.iter().map(|folder| (folder, resolve_from_cwd(folder))).collect();
        let others: Vec<_> = others.into_iter().filter(|(_, root)| root != context.root()).collect();
        if others.is_empty() {
            return found;
        }
        let Some(own) = self.looks.found(context.root(), left()).await else { return found };
        let (next, elsewhere) = (Mutex::new(others.iter()), Mutex::new(&mut found));
        let look = async || {
            while !left().is_zero() {
                let Some((folder, root)) = next.lock().unwrap_or_else(|e| e.into_inner()).next() else { return };
                let Some(theirs) = self.looks.found(root, left()).await else { return };
                if theirs.is_none() || theirs != own {
                    elsewhere.lock().unwrap_or_else(|e| e.into_inner()).insert(folder.to_string());
                }
            }
        };
        tokio::join!(look(), look(), look(), look());
        found
    }

    /// The same before [`Self::reach`], which looks at `folder`, and at the path
    /// its context is known by. That one is waited for here too, but whether it
    /// has answered is for `reach` to say: it finds the look overdue.
    pub async fn answers_to(&self, folder: &str) -> bool {
        let root = resolve_from_cwd(folder);
        if !self.answers(&root).await {
            return false;
        }
        let known = self.folders().get(&root).filter(|known| known.root() != root).cloned();
        if let Some(known) = known {
            // One that is overdue gets a moment more: a disk that wakes answers
            // for the two paths one after the other.
            self.looks.answers(known.root(), OTHERS_LOOK, SHORT_LOOK).await;
        }
        true
    }

    /// What [`Self::reach`] finds when it need not look at the disk: a context's
    /// own path, once that one has been compared with the others.
    pub fn at_hand(&self, folder: &str) -> Option<Reached> {
        let root = resolve_from_cwd(folder);
        let context = self.folders().get(&root).filter(|open| open.root() == root && !open.is_unresolved())?.clone();
        Some(Reached { context, remembered: false })
    }

    /// The context of [`Self::reach`].
    pub fn vault_for(&self, folder: &str) -> Arc<VaultContext> {
        self.reach(folder).context
    }

    /// `vaultFor(account)` (feed.md §2.2): the context of `folder` (an account's
    /// raw `vault` string, resolved here against the working directory),
    /// created, registered and watched on first use.
    ///
    /// A spelling not seen before that leads to a folder already open (through
    /// a link, in another letter case, with `..` in it) shares that folder's
    /// context, and from then on is known by that spelling too. Two contexts
    /// for one folder announce each other's saves as edits made outside the app.
    ///
    /// It may look at the disk, so call it where blocking is allowed.
    pub fn reach(&self, folder: &str) -> Reached {
        let root = resolve_from_cwd(folder);
        for _ in 0..COMPARE_ROUNDS {
            if let Some(reached) = self.look_up(&root) {
                return reached;
            }
        }
        Reached { context: self.opened_at(root), remembered: false }
    }

    /// One round of [`Self::reach`]. `None` when another request changed what
    /// `root` is known by meanwhile. The context found there instead may be of
    /// another folder: handed out unasked, it gave an account the notes of
    /// another one, whose link had shared its context and been pointed elsewhere.
    fn look_up(&self, root: &Path) -> Option<Reached> {
        let known = self.folders().get(root).cloned();
        if let Some(existing) = &known {
            let leads = self.still_leads_to(root, existing);
            if leads != Leads::Elsewhere {
                return self.settled_as_it_is(existing, leads == Leads::ThereAsRemembered);
            }
        }
        let identity = folder_identity(root);
        let same = identity.and_then(|identity| match self.context_on(identity, None, OTHERS_LOOK) {
            Beside::Same(context) => Some(context),
            Beside::Nobody | Beside::Unknown => None,
        });
        let (context, created) = {
            let mut by_folder = self.folders();
            if by_folder.get(root).map(Arc::as_ptr) != known.as_ref().map(Arc::as_ptr) {
                return None;
            }
            let (context, created) = match same {
                // Given up for another since it was found.
                Some(context) if !Arc::ptr_eq(&context, &in_use(&by_folder, &context)) => return None,
                Some(context) => (context, false),
                None => {
                    let context = VaultContext::keeping(root.to_path_buf(), self.keeping.as_ref());
                    // Not compared yet: another request may have opened the same
                    // folder by another spelling since the look above, which
                    // `settled` asks about now that both can be found.
                    context.saw(identity);
                    (context, true)
                }
            };
            by_folder.insert(root.to_path_buf(), Arc::clone(&context));
            (context, created)
        };
        let reached = self.settled_as_it_is(&context, false)?;
        if created {
            self.watch(&context);
        }
        Some(reached)
    }

    /// `context`, settled. `None` when it was given up for another, which has not
    /// been asked about.
    fn settled_as_it_is(&self, context: &Arc<VaultContext>, remembered: bool) -> Option<Reached> {
        let kept = self.settled(context);
        Arc::ptr_eq(&kept, context).then_some(Reached { context: kept, remembered })
    }

    /// The context whose own path is `root`, opened if there is none. Whatever
    /// else changes, that one is on no other folder. It is compared with the
    /// others when it is next asked for.
    fn opened_at(&self, root: PathBuf) -> Arc<VaultContext> {
        let context = {
            let mut by_folder = self.folders();
            match by_folder.get(&root) {
                Some(own) if own.root() == root => Arc::clone(own),
                _ => {
                    let context = VaultContext::keeping(root.clone(), self.keeping.as_ref());
                    by_folder.insert(root, Arc::clone(&context));
                    context
                }
            }
        };
        self.watch(&context);
        context
    }

    /// Starts watching a context opened after [`Self::start_watching`], once.
    fn watch(&self, context: &Arc<VaultContext>) {
        let watching = self.watching.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some((cancel, mode)) = watching
            && !cancel.is_cancelled()
        {
            context.start_watching(cancel.child_token(), mode);
        }
    }

    /// Whether `root` still leads to the folder of the context it is known by.
    ///
    /// Only for a spelling that is not the context's own is there anything to look
    /// at. Two paths that led to one folder can part: a link replaced by a folder
    /// of the account's own. Known by the old context for ever, that account went
    /// on reading and writing the other one's notes until a restart.
    ///
    /// When the context's folder does not answer in time, what it was when last
    /// seen counts. Taken for another folder, one slow moment split a shared
    /// folder in two contexts.
    fn still_leads_to(&self, root: &Path, context: &VaultContext) -> Leads {
        if root == context.root() {
            return Leads::There;
        }
        let Some(here) = folder_identity(root) else { return Leads::Elsewhere };
        let answer = self.looks.at(context.root(), OTHERS_LOOK);
        if let Some(there) = answer {
            context.saw(there);
        }
        match context.seen().folder == Some(here) {
            true if answer.is_some() => Leads::There,
            true => Leads::ThereAsRemembered,
            false => Leads::Elsewhere,
        }
    }

    /// The open context whose own folder this is, if any, the primary first.
    /// The spellings that are not a context's own are passed over: one may no
    /// longer lead where it did.
    ///
    /// The folders are compared as they were last seen, and only for one that
    /// matches is the disk asked, whether it still does. Those that do not match
    /// may be on a drive that has stopped answering. Nor is one looked at whose
    /// folder was missing: it compares itself once its folder is seen
    /// ([`Self::settled`]). Only the primary one is, for a moment: it would take
    /// the place of a context a device had been given just before.
    fn context_on(&self, identity: tree::Identity, except: Option<&Arc<VaultContext>>, limit: Duration) -> Beside {
        let mut contexts = vec![Arc::clone(&self.primary)];
        for context in self.folders().values() {
            if !contexts.iter().any(|seen| Arc::ptr_eq(seen, context)) {
                contexts.push(Arc::clone(context));
            }
        }
        let mut answer = Beside::Nobody;
        for context in contexts {
            if except.is_some_and(|except| Arc::ptr_eq(except, &context)) {
                continue;
            }
            if Arc::ptr_eq(&context, &self.primary)
                && context.seen().folder.is_none()
                && let Some(now) = self.looks.at(context.root(), SHORT_LOOK)
            {
                context.saw(now);
            }
            if context.seen().folder != Some(identity) {
                continue;
            }
            match self.looks.at(context.root(), limit) {
                Some(now) if now == Some(identity) => return Beside::Same(context),
                Some(now) => context.saw(now),
                None => answer = Beside::Unknown,
            }
        }
        answer
    }

    /// `settled(context)`: the context to use where `context` was found.
    ///
    /// Two spellings of one folder that were both first asked for while it was
    /// missing (a drive not mounted yet), or in the same moment, each got a
    /// context of their own. Once the folder is there, the two become one. Never
    /// at the cost of the primary one, which the access token is given without a
    /// look at the map.
    ///
    /// It looks at the disk only while [`VaultContext::is_unresolved`], which lasts
    /// until the comparison with every other context is known.
    pub fn settled(&self, context: &Arc<VaultContext>) -> Arc<VaultContext> {
        for _ in 0..COMPARE_ROUNDS {
            // Another request may have given it up since it was found.
            let context = in_use(&self.folders(), context);
            if !context.is_unresolved() {
                return context;
            }
            // It may be another account's path, whose drive has stopped answering.
            let Some(identity) = self.looks.at(context.root(), OTHERS_LOOK) else { break };
            context.saw(identity);
            let Some(identity) = identity else { break };
            let impatient = context.seen().patient_at.is_some_and(|at| Instant::now() < at);
            let limit = if impatient { SHORT_LOOK } else { OTHERS_LOOK };
            let left = match self.context_on(identity, Some(&context), limit) {
                Beside::Unknown => {
                    if !impatient {
                        context.seen().patient_at = Some(Instant::now() + NO_PATIENCE);
                    }
                    break;
                }
                Beside::Nobody => {
                    // Under the same lock as `join`, which gives up nothing that
                    // a request may have been handed as settled.
                    let _by_folder = self.folders();
                    context.alone_on(identity);
                    None
                }
                Beside::Same(other) => self.join(&context, &other),
            };
            if let Some(left) = left {
                left.abandon();
            }
        }
        in_use(&self.folders(), context)
    }

    /// Makes one of two contexts found on the same folder, and returns the one to
    /// let go of. `None` when another request has settled or given up either of
    /// them meanwhile: what was found is old then, and is looked for again. A third
    /// context may be on the folder too.
    fn join(&self, context: &Arc<VaultContext>, other: &Arc<VaultContext>) -> Option<Arc<VaultContext>> {
        let mut by_folder = self.folders();
        let open = [context, other].iter().all(|one| Arc::ptr_eq(&in_use(&by_folder, one), one));
        if !open || !context.is_unresolved() {
            return None;
        }
        let (kept, left) = if Arc::ptr_eq(context, &self.primary) { (context, other) } else { (other, context) };
        for known in by_folder.values_mut() {
            if Arc::ptr_eq(known, left) {
                *known = Arc::clone(kept);
            }
        }
        Some(Arc::clone(left))
    }

    fn folders(&self) -> std::sync::MutexGuard<'_, HashMap<PathBuf, Arc<VaultContext>>> {
        self.by_folder.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `startWatching(signal, mode)` (feed.md §2.3): the primary folder first,
    /// then every other, and every folder opened later.
    pub fn start_watching(&self, cancel: CancellationToken, mode: WatchMode) {
        *self.watching.lock().unwrap_or_else(|e| e.into_inner()) = Some((cancel.clone(), mode));
        // A token of its own for each, so that one can be stopped alone.
        self.primary.start_watching(cancel.child_token(), mode);
        let others: Vec<_> =
            self.folders().values().filter(|context| !Arc::ptr_eq(context, &self.primary)).cloned().collect();
        for context in others {
            context.start_watching(cancel.child_token(), mode);
        }
    }

    /// `endStreams()` (feed.md §5.6): ends every open change stream of every folder.
    pub fn end_streams(&self) {
        let contexts: Vec<_> = self.folders().values().cloned().collect();
        for context in contexts {
            context.end_streams();
        }
    }

    /// Closes the history of every folder: what it still holds in memory is
    /// written down. Blocks. All at once, since one may be on a dead drive.
    pub fn close_histories(&self) {
        let contexts: Vec<_> = self.folders().values().cloned().collect();
        std::thread::scope(|scope| {
            for history in contexts.iter().filter_map(|context| context.store.history()) {
                scope.spawn(|| history.close());
            }
        });
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::common::util::sha256_hex;
    #[cfg(target_os = "linux")]
    use crate::common::{Actor, ActorKind};
    #[cfg(target_os = "linux")]
    use crate::history::{By, Side};

    async fn next_json(events: &mut Subscription) -> Option<String> {
        events.next().await.map(|item| item.json.clone())
    }

    #[tokio::test]
    async fn a_broadcast_reaches_every_subscriber_and_end_streams_ends_them() {
        let context = VaultContext::new(PathBuf::from("/nowhere/vault"));
        let mut first = context.subscribe();
        let mut second = context.subscribe();
        context.broadcast(ChangeEvent::Remove { path: "a.md".into(), origin: None });
        assert_eq!(next_json(&mut first).await.as_deref(), Some(r#"{"type":"remove","path":"a.md"}"#));
        assert_eq!(next_json(&mut second).await.as_deref(), Some(r#"{"type":"remove","path":"a.md"}"#));
        context.end_streams();
        assert!(first.next().await.is_none());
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

    #[cfg(unix)]
    #[tokio::test]
    async fn spellings_first_asked_for_in_the_same_moment_end_on_one_context() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("Notes");
        std::fs::create_dir(&folder).unwrap();
        let mut spellings = vec![folder.to_string_lossy().into_owned()];
        for n in 1..4 {
            let link = home.path().join(format!("Linked{n}"));
            std::os::unix::fs::symlink(&folder, &link).unwrap();
            spellings.push(link.to_string_lossy().into_owned());
        }
        // How many spellings, and how many requests for each: a device opens
        // several at once. Only some rounds overlap closely enough to matter.
        for (count, each, rounds) in [(2, 1, 500), (2, 2, 250), (3, 1, 250), (3, 2, 250), (4, 1, 250), (4, 2, 250)] {
            let spellings = &spellings[..count];
            for round in 0..rounds {
                let vaults = Vaults::new(home.path().join("Primary"));
                let ready = AtomicU64::new(0);
                let ask = |spelling: &str| {
                    ready.fetch_add(1, Ordering::SeqCst);
                    while ready.load(Ordering::SeqCst) < (count * each) as u64 {
                        std::hint::spin_loop();
                    }
                    vaults.vault_for(spelling)
                };
                let given: Vec<_> = std::thread::scope(|scope| {
                    let ask = &ask;
                    let asked: Vec<_> =
                        (0..count * each).map(|n| scope.spawn(move || ask(&spellings[n % count]))).collect();
                    asked.into_iter().map(|asked| asked.join().unwrap()).collect()
                });
                let at = format!("{count} spellings, {each} requests each, round {round}");
                let now: Vec<_> = spellings.iter().map(|spelling| vaults.vault_for(spelling)).collect();
                assert!(now.iter().all(|context| Arc::ptr_eq(context, &now[0])), "two contexts: {at}");
                assert!(!now[0].abandoned.load(Ordering::Relaxed) && !now[0].is_unresolved(), "{at}");
                assert!(given.iter().all(|context| Arc::ptr_eq(context, &now[0])), "given one that was left: {at}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_spelling_that_leads_elsewhere_now_leaves_the_context_it_shared() {
        let home = tempfile::tempdir().unwrap();
        let (theirs, own) = (home.path().join("Theirs"), home.path().join("Own"));
        std::fs::create_dir(&theirs).unwrap();
        std::os::unix::fs::symlink(&theirs, &own).unwrap();
        let vaults = Vaults::new(home.path().join("Primary"));
        let first = vaults.vault_for(&theirs.to_string_lossy());
        assert!(Arc::ptr_eq(&first, &vaults.vault_for(&own.to_string_lossy())));
        // The link is replaced by a folder of the account's own.
        std::fs::remove_file(&own).unwrap();
        std::fs::create_dir(&own).unwrap();
        let moved = vaults.vault_for(&own.to_string_lossy());
        assert!(!Arc::ptr_eq(&first, &moved), "still served the other folder's notes");
        assert_eq!(moved.root(), own);
        assert!(Arc::ptr_eq(&moved, &vaults.vault_for(&own.to_string_lossy())), "one context from then on");
        assert!(Arc::ptr_eq(&first, &vaults.vault_for(&theirs.to_string_lossy())));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn two_spellings_of_a_folder_that_was_missing_become_one_context_once_it_is_there() {
        let home = tempfile::tempdir().unwrap();
        let drive = home.path().join("Drive");
        std::os::unix::fs::symlink(&drive, home.path().join("Link")).unwrap();
        let (plain, link) = (drive.join("Notes"), home.path().join("Link/Notes"));
        for primary_too in [false, true] {
            let started_on = if primary_too { plain.clone() } else { home.path().join("Primary") };
            let vaults = Vaults::new(started_on);
            let cancel = CancellationToken::new();
            vaults.start_watching(cancel.clone(), WatchMode::Folders);
            let first = vaults.vault_for(&plain.to_string_lossy());
            let second = vaults.vault_for(&link.to_string_lossy());
            assert!(!Arc::ptr_eq(&first, &second), "nothing can tell while the folder is missing");
            assert_eq!(Arc::ptr_eq(&first, vaults.primary()), primary_too);
            let mut streams = [first.subscribe(), second.subscribe()];

            std::fs::create_dir_all(&plain).unwrap();
            // Asked for by the spelling that is not the primary's, so that the
            // one asked about would be the one kept if nothing looked.
            let kept = vaults.vault_for(&link.to_string_lossy());
            assert!(Arc::ptr_eq(&kept, &vaults.vault_for(&plain.to_string_lossy())), "still two contexts");
            assert!(Arc::ptr_eq(&kept, &vaults.vault_for(&link.to_string_lossy())));
            if primary_too {
                assert!(Arc::ptr_eq(&kept, vaults.primary()), "the primary one was given up");
                assert!(Arc::ptr_eq(&kept, &vaults.settled(vaults.primary())));
            }
            // The one given up is not watched any more, its devices are sent to
            // reconnect, and the other is left alone.
            let (left, open) = if Arc::ptr_eq(&kept, &first) { (&second, 0) } else { (&first, 1) };
            assert!(left.watch.lock().unwrap().as_ref().unwrap().is_cancelled());
            assert!(!kept.watch.lock().unwrap().as_ref().unwrap().is_cancelled());
            assert!(streams[1 - open].next().await.is_none());
            assert_eq!(kept.listener_count(), 1);
            left.start_watching(cancel.child_token(), WatchMode::Folders);
            assert!(left.watch.lock().unwrap().as_ref().unwrap().is_cancelled(), "watched again");
            cancel.cancel();
            std::fs::remove_dir_all(&drive).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_primary_folder_takes_over_a_context_opened_while_both_were_missing() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("Notes");
        let link = home.path().join("Link");
        std::os::unix::fs::symlink(&folder, &link).unwrap();
        let vaults = Vaults::new(folder.clone());
        let other = vaults.vault_for(&link.to_string_lossy());
        std::fs::create_dir(&folder).unwrap();
        // The access token asks first: it keeps its context, and the account's
        // path leads there from now on.
        assert!(Arc::ptr_eq(&vaults.settled(vaults.primary()), vaults.primary()));
        assert!(!Arc::ptr_eq(&other, vaults.primary()));
        assert!(Arc::ptr_eq(&vaults.vault_for(&link.to_string_lossy()), vaults.primary()));
    }

    /// Folders on a drive that has stopped answering, and how many looks at each
    /// wait for it.
    static DEAD: Mutex<Vec<(PathBuf, usize)>> = Mutex::new(Vec::new());

    fn dead() -> std::sync::MutexGuard<'static, Vec<(PathBuf, usize)>> {
        DEAD.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `folder_identity` begins with this, and so do the store's looks at its
    /// root: it comes back once the drive does.
    pub(crate) fn wait_for_the_drive(root: &Path) {
        let mut counted = false;
        loop {
            match dead().iter_mut().find(|(path, _)| path == root) {
                None => return,
                Some((_, waiting)) => *waiting += usize::from(!std::mem::replace(&mut counted, true)),
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// Makes every look at `root` wait until this is dropped, at the latest when
    /// the test ends.
    pub(crate) struct DeadDrive(PathBuf);

    impl DeadDrive {
        pub(crate) fn at(root: &Path) -> Self {
            dead().push((root.to_path_buf(), 0));
            DeadDrive(root.to_path_buf())
        }

        /// How many threads wait for the drive.
        pub(crate) fn looks_waiting(&self) -> usize {
            dead().iter().find(|(path, _)| *path == self.0).map_or(0, |(_, waiting)| *waiting)
        }
    }

    impl Drop for DeadDrive {
        fn drop(&mut self) {
            dead().retain(|(path, _)| *path != self.0);
        }
    }

    /// Asks for each folder on a thread of its own, all at once. `None` for one
    /// that got no answer within `limit`.
    fn ask_at_once(vaults: &Arc<Vaults>, folders: &[PathBuf], limit: Duration) -> Vec<Option<Arc<VaultContext>>> {
        let until = Instant::now() + limit;
        let asked: Vec<_> = folders
            .iter()
            .map(|folder| {
                let (vaults, folder) = (Arc::clone(vaults), folder.to_string_lossy().into_owned());
                let (answer, asked) = std::sync::mpsc::channel();
                std::thread::spawn(move || answer.send(vaults.vault_for(&folder)));
                asked
            })
            .collect();
        asked.iter().map(|a| a.recv_timeout(until.saturating_duration_since(Instant::now())).ok()).collect()
    }

    #[tokio::test]
    async fn a_new_account_does_not_wait_for_somebody_elses_dead_folder() {
        let home = tempfile::tempdir().unwrap();
        let folders: Vec<PathBuf> = (0..10).map(|n| home.path().join(format!("F{n}"))).collect();
        for folder in &folders {
            std::fs::create_dir(folder).unwrap();
        }
        let vaults = Arc::new(Vaults::new(home.path().join("Primary")));
        let known = vaults.vault_for(&folders[0].to_string_lossy());
        let drive = DeadDrive::at(known.root());
        let limit = Duration::from_millis(1_000);
        assert!(ask_at_once(&vaults, &folders[1..2], limit)[0].is_some(), "one new account waited");
        let eight = ask_at_once(&vaults, &folders[2..], limit);
        assert_eq!(eight.iter().filter(|context| context.is_some()).count(), 8, "of eight new accounts");
        assert_eq!(drive.looks_waiting(), 0, "nobody had a reason to look there");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_account_whose_folder_may_be_a_dead_one_waits_once_and_shares_it_when_the_drive_is_back() {
        let home = tempfile::tempdir().unwrap();
        let (folder, link) = (home.path().join("Notes"), home.path().join("Linked"));
        std::fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(&folder, &link).unwrap();
        let vaults = Arc::new(Vaults::new(home.path().join("Primary")));
        let first = vaults.vault_for(&folder.to_string_lossy());
        // Only the way there by the other path has stopped answering.
        let drive = DeadDrive::at(&folder);
        let ask = |limit| ask_at_once(&vaults, std::slice::from_ref(&link), Duration::from_millis(limit)).remove(0);
        let own = ask(3_000).expect("waited longer than the limit");
        assert!(own.is_unresolved(), "nothing could tell whether the two are one folder");
        for _ in 0..3 {
            assert!(Arc::ptr_eq(&ask(500).expect("waited again"), &own));
        }
        assert_eq!(drive.looks_waiting(), 1, "one look at a time");
        drop(drive);
        let until = Instant::now() + Duration::from_secs(1);
        while !Arc::ptr_eq(&ask(500).unwrap(), &first) {
            assert!(Instant::now() < until, "still two contexts for one folder");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(own.abandoned.load(Ordering::Relaxed) && !first.abandoned.load(Ordering::Relaxed));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_account_is_not_given_what_another_request_puts_in_the_place_of_its_context() {
        let home = tempfile::tempdir().unwrap();
        let (own, other, link) = (home.path().join("Own"), home.path().join("Other"), home.path().join("Link"));
        std::fs::create_dir(&own).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(&own, &link).unwrap();
        let vaults = Arc::new(Vaults::new(home.path().join("Primary")));
        // The folder is first known by somebody else's link to it.
        let shared = vaults.vault_for(&link.to_string_lossy());
        assert!(Arc::ptr_eq(&shared, &vaults.vault_for(&own.to_string_lossy())));
        let theirs = vaults.vault_for(&other.to_string_lossy());
        // The link is pointed at another folder, and the watch has seen it.
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        shared.saw(folder_identity(&link));

        // While the account's own folder is looked at, the owner of the link asks.
        let slow = DeadDrive::at(&own);
        let (answer, asked) = std::sync::mpsc::channel();
        let (asking, path) = (Arc::clone(&vaults), own.to_string_lossy().into_owned());
        std::thread::spawn(move || answer.send(asking.vault_for(&path)));
        while slow.looks_waiting() == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(Arc::ptr_eq(&vaults.vault_for(&link.to_string_lossy()), &theirs));
        drop(slow);
        let given = asked.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(!Arc::ptr_eq(&given, &theirs), "given the notes of another account");
        assert_eq!(given.root(), own);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_path_that_cannot_be_settled_gets_a_context_of_its_own() {
        let home = tempfile::tempdir().unwrap();
        let (own, link) = (home.path().join("Own"), home.path().join("Link"));
        std::fs::create_dir(&own).unwrap();
        std::os::unix::fs::symlink(&own, &link).unwrap();
        let vaults = Vaults::new(home.path().join("Primary"));
        let shared = vaults.vault_for(&link.to_string_lossy());
        assert!(Arc::ptr_eq(&shared, &vaults.vault_for(&own.to_string_lossy())));
        // Where the rounds end: what the path was known by is not handed out.
        let given = vaults.opened_at(own.clone());
        assert_eq!(given.root(), own);
        assert!(Arc::ptr_eq(&given, &vaults.opened_at(own.clone())), "one for each request");
        // Compared with the others, the two become one again.
        assert!(Arc::ptr_eq(&vaults.vault_for(&own.to_string_lossy()), &shared));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_account_does_not_wait_for_ever_for_the_folder_its_context_is_known_by() {
        let home = tempfile::tempdir().unwrap();
        let (own, link) = (home.path().join("Own"), home.path().join("Link"));
        std::fs::create_dir(&own).unwrap();
        std::os::unix::fs::symlink(&own, &link).unwrap();
        let vaults = Arc::new(Vaults::new(home.path().join("Primary")));
        let shared = vaults.vault_for(&link.to_string_lossy());
        assert!(!vaults.reach(&own.to_string_lossy()).remembered);
        shared.seen().compared = false;
        let drive = DeadDrive::at(&link);
        let given = ask_at_once(&vaults, std::slice::from_ref(&own), Duration::from_millis(3_000)).remove(0);
        assert!(Arc::ptr_eq(&given.expect("no limit"), &shared));
        assert!(vaults.reach(&own.to_string_lossy()).remembered);
        assert_eq!(drive.looks_waiting(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_look_that_gave_nothing_does_not_part_two_accounts_for_good() {
        let home = tempfile::tempdir().unwrap();
        let (drive, by) = (home.path().join("Drive"), home.path().join("By"));
        std::fs::create_dir_all(drive.join("Notes")).unwrap();
        std::os::unix::fs::symlink(&drive, &by).unwrap();
        let vaults = Arc::new(Vaults::new(home.path().join("Primary")));
        let first = vaults.vault_for(&by.join("Notes").to_string_lossy());
        let ask = |limit| ask_at_once(&vaults, &[drive.join("Notes")], Duration::from_millis(limit)).remove(0);
        assert!(Arc::ptr_eq(&ask(500).unwrap(), &first));

        // It does not answer.
        let dead = DeadDrive::at(first.root());
        assert!(Arc::ptr_eq(&ask(3_000).expect("no limit"), &first), "parted by a look that ran out of time");
        assert!(Arc::ptr_eq(&ask(500).expect("waited again"), &first));
        drop(dead);
        while !vaults.looks.going.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        // It is missing for a moment. The other account's folder is there, and
        // served, and the two share it again once both are.
        std::fs::remove_file(&by).unwrap();
        let own = ask(500).unwrap();
        assert!(!Arc::ptr_eq(&own, &first));
        std::os::unix::fs::symlink(&drive, &by).unwrap();
        let shared = vaults.vault_for(&by.join("Notes").to_string_lossy());
        assert!(Arc::ptr_eq(&ask(500).unwrap(), &shared), "two contexts for good");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_folder_missing_when_another_account_came_is_shared_once_it_is_back() {
        let home = tempfile::tempdir().unwrap();
        let (drive, by) = (home.path().join("Drive"), home.path().join("By"));
        std::fs::create_dir_all(drive.join("Notes")).unwrap();
        std::os::unix::fs::symlink(&drive, &by).unwrap();
        let vaults = Vaults::new(home.path().join("Primary"));
        let first = vaults.vault_for(&by.join("Notes").to_string_lossy());
        std::fs::remove_file(&by).unwrap();
        let second = vaults.vault_for(&drive.join("Notes").to_string_lossy());
        assert!(!Arc::ptr_eq(&first, &second));
        std::os::unix::fs::symlink(&drive, &by).unwrap();
        let now = vaults.vault_for(&drive.join("Notes").to_string_lossy());
        assert!(Arc::ptr_eq(&now, &vaults.vault_for(&by.join("Notes").to_string_lossy())), "two contexts for good");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_folder_the_watch_finds_changed_is_compared_with_the_others_again() {
        let home = tempfile::tempdir().unwrap();
        let (by, other) = (home.path().join("By"), home.path().join("Other"));
        std::fs::create_dir(home.path().join("Notes")).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(home.path().join("Notes"), &by).unwrap();
        let vaults = Vaults::new(home.path().join("Primary"));
        let first = vaults.vault_for(&by.to_string_lossy());
        let (soon, never) = (Duration::from_millis(50), Duration::from_secs(60));
        let timing = watch::Timing { first: soon, missing: soon, failing: never, look: Duration::from_millis(500) };
        let mut changes = first.spawn_watch(CancellationToken::new(), WatchMode::Folders, timing).unwrap();
        // Watched, once it reports something.
        while changes.try_recv().is_err() {
            std::fs::write(by.join("Note.md"), "# Note\n").unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        // The link is pointed at a folder that another account opens before the
        // watch has looked again.
        std::fs::remove_file(&by).unwrap();
        std::os::unix::fs::symlink(&other, &by).unwrap();
        let second = vaults.vault_for(&other.to_string_lossy());
        assert!(!Arc::ptr_eq(&first, &second), "compared with what was last seen");
        let until = Instant::now() + Duration::from_secs(8);
        while !Arc::ptr_eq(&vaults.vault_for(&by.to_string_lossy()), &second) {
            assert!(Instant::now() < until, "two contexts on one folder for good");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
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
            while let Ok(item) = self.events.receiver.try_recv() {
                out.push(item.json.clone());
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
            assert!(matches!(unreadable(&Error::from(gone), &info, false), Found::Absent), "{gone:?}");
        }
        let locked = Error::from(ErrorKind::PermissionDenied);
        let listed = crate::vault::attachment_listing_hash(&info);
        assert!(matches!(unreadable(&locked, &info, false), Found::File(hash) if hash == listed));
        assert!(matches!(unreadable(&locked, &info, true), Found::Absent), "a note is not listed either");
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
            Self::start_with(home, context, mode, settle).await
        }

        async fn start_with(
            home: tempfile::TempDir,
            context: Arc<VaultContext>,
            mode: WatchMode,
            settle: Duration,
        ) -> Self {
            let root = context.root().to_path_buf();
            let events = Arc::new(Mutex::new(Vec::new()));
            let ended = Arc::new(AtomicU64::new(0));
            {
                let mut subscription = context.subscribe();
                let (events, ended) = (Arc::clone(&events), Arc::clone(&ended));
                let context = Arc::downgrade(&context);
                tokio::spawn(async move {
                    loop {
                        while let Some(item) = subscription.next().await {
                            events.lock().unwrap().push(item.json.clone());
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

    /// A folder `Notes` with one note, whose history is kept.
    #[cfg(target_os = "linux")]
    fn kept() -> (tempfile::TempDir, Arc<VaultContext>) {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("Notes");
        write(root.join("Plan.md"), "one");
        let keeping = Keeping {
            options: HistoryOptions::default(),
            device: "1a2b3c4d".into(),
            record_outside: true,
            meaning: Arc::new(Meaning::new(None)),
        };
        (home, VaultContext::keeping(root, Some(&keeping)))
    }

    /// Waits until the folder was looked through and what is in it written down.
    #[cfg(target_os = "linux")]
    async fn known(root: &Path) {
        let started = std::time::Instant::now();
        while !root.join(".spacelink/history/known.1a2b3c4d.json").exists() {
            assert!(started.elapsed() < Duration::from_secs(8), "the folder was never looked through");
            sleep(25).await;
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_beside_the_server_is_announced_and_then_told_of_as_an_entry() {
        let (_home, context) = kept();
        let cancel = CancellationToken::new();
        let _stop = cancel.clone().drop_guard();
        let mut events = context.subscribe();
        context.start_watching(cancel, WatchMode::Folders);
        known(context.root()).await;
        // In one go, or the watch may see the file while it is still empty.
        let put = |name: &str, text: &str| {
            let whole = context.root().join(".spacelink-tmp-0000");
            write(whole.clone(), text);
            std::fs::rename(whole, context.root().join(name)).unwrap();
        };
        put("Plan.md", "two");
        assert_eq!(next_json(&mut events).await.unwrap(), upsert("Plan.md", "two"));
        let entry: serde_json::Value = serde_json::from_str(&next_json(&mut events).await.unwrap()).unwrap();
        assert_eq!((&entry["action"], &entry["path"]), (&"edit".into(), &"Plan.md".into()), "{entry}");
        assert_eq!(entry["actor"]["kind"], "outside");
        let history = context.store().history().unwrap().history();
        let text = history.text(entry["id"].as_str().unwrap(), Side::Before, &|_| true).unwrap().unwrap();
        assert_eq!(text.body.as_deref(), Some(b"one".as_slice()));

        // One made here is announced once, and has one entry.
        let by = By {
            actor: Actor { kind: ActorKind::Ai, id: "h".into(), name: "H".into(), via: None, device: None },
            client: None,
            session: None,
            why: None,
            task: None,
            undoes: Vec::new(),
            restores: None,
            accepts: None,
        };
        context.store().write("Plan.md", "three".into(), None, &by).await.unwrap();
        put("Last.md", "last");
        assert_eq!(next_json(&mut events).await.unwrap(), upsert("Last.md", "last"));
        assert!(next_json(&mut events).await.unwrap().contains("Last.md"));
        let page = history.list(&Default::default(), &|_| true).unwrap();
        assert_eq!(page.entries.len(), 3, "{page:?}");
    }

    /// Another drive on the same path, or a copy put back: no note was deleted.
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn another_folder_in_the_vaults_place_is_not_one_whose_notes_were_deleted() {
        let (home, context) = kept();
        let at = Watching::start_with(home, context, WatchMode::Folders, Duration::ZERO).await;
        known(&at.root).await;
        write(at.home.path().join("Other/Theirs.md"), "theirs");
        std::fs::rename(&at.root, at.home.path().join("Away")).unwrap();
        std::fs::rename(at.home.path().join("Other"), &at.root).unwrap();
        assert!(at.caught_up(1).await, "{:?} {}", at.ended, at.said());
        known(&at.root).await;
        let page = at.context.store().history().unwrap().history().list(&Default::default(), &|_| true).unwrap();
        assert_eq!(page.entries, []);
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
