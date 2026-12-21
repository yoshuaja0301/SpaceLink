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
//! Threading: `notify` delivers events on its own thread; forward them into an
//! mpsc channel and run `announce_change` from one tokio task per context,
//! strictly in arrival order (feed.md §3.7). Disk reads go through
//! `spawn_blocking` or `tokio::fs`. The listener list and the echo maps sit
//! behind `std::sync::Mutex`es that are never held across an `.await`.
//!
//! The listener registry, [`Vaults`] and the constructors are written already
//! (they are small, and the http owner needs them to test the change stream);
//! the feed owner may rework them as long as the public signatures hold.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};

use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::common::util::resolve_from_cwd;
use crate::common::{ChangeEvent, WatchMode};
use crate::vault::VaultStore;

/// The echo window: an event the server itself caused, seen again by the watcher
/// within this long, is dropped (feed.md §1, §4).
pub const ECHO_WINDOW_MS: i64 = 4_000;
/// How long to wait before looking for a missing vault folder again, and how
/// often to check that the watched folder is still the same one.
pub const WATCH_RETRY_MS: u64 = 5_000;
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

// Read by the methods above once they are written; remove the allow then.
#[allow(dead_code)]
#[derive(Debug, Default)]
struct EchoState {
    /// `recentWrites`: every hash noted per path in the last 4 s, oldest first.
    recent_writes: HashMap<String, Vec<(String, i64)>>,
    /// `recentRemoves`: when a path was last announced as gone.
    recent_removes: HashMap<String, i64>,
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
        let _ = (path, hash, now, &self.state);
        todo!("feed: feed.md §4.1 noteOwnWrite")
    }

    /// `isOwnEcho(path, hash)`: whether this report is one the server caused.
    pub fn is_own_echo(&self, path: &str, hash: &str) -> bool {
        self.is_own_echo_at(path, hash, crate::common::util::now_ms())
    }

    pub fn is_own_echo_at(&self, path: &str, hash: &str, now: i64) -> bool {
        let _ = (path, hash, now);
        todo!("feed: feed.md §4.1 isOwnEcho")
    }

    /// `alreadyAnnouncedGone(path)`: true if `path` was announced gone in the
    /// window; otherwise records it now and answers false.
    pub fn already_announced_gone(&self, path: &str) -> bool {
        self.already_announced_gone_at(path, crate::common::util::now_ms())
    }

    pub fn already_announced_gone_at(&self, path: &str, now: i64) -> bool {
        let _ = (path, now);
        todo!("feed: feed.md §4.1 alreadyAnnouncedGone")
    }

    /// `recentWrites.delete(path)`, done when the watcher announces a remove.
    pub fn forget_writes(&self, path: &str) {
        let _ = path;
        todo!("feed: feed.md §3.5 step 7")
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
    // The feed owner adds the watcher's state here (its task, its cancellation,
    // the retry and the 5 s look of feed.md §3.2).
}

impl VaultContext {
    /// A context for `root` (absolute, lexically resolved). Its store's
    /// before-change hook is the echo filter's `note_own_write` (IX:381).
    /// Nothing is watched until [`Self::start_watching`].
    pub fn new(root: PathBuf) -> Arc<Self> {
        let echo = Arc::new(EchoFilter::new());
        let hook = {
            let echo = Arc::clone(&echo);
            Arc::new(move |path: &str, hash: &str| echo.note_own_write(path, hash))
        };
        Arc::new(VaultContext {
            store: VaultStore::new(root.clone(), Some(hook)),
            root,
            echo,
            listeners: Mutex::new(Vec::new()),
            next_listener: AtomicU64::new(0),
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
    pub async fn announce_change(&self, filename: &str) {
        let _ = filename;
        todo!("feed: feed.md §3.5")
    }

    /// `startWatching(signal, mode)` for this folder (feed.md §3.2-§3.4): attach,
    /// retry while the folder is missing, re-arm when it is replaced, and stop
    /// for good when `cancel` fires. Returns at once; the work runs on tasks of
    /// the current tokio runtime. Does nothing if `cancel` is already cancelled.
    pub fn start_watching(self: &Arc<Self>, cancel: CancellationToken, mode: WatchMode) {
        let _ = (cancel, mode);
        todo!("feed: feed.md §3.2-§3.4")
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

/// The folder registry (`byFolder`, feed.md §2.2): one context per lexically
/// resolved folder, the command line's folder first. Contexts are never removed.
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
    pub fn vault_for(&self, folder: &str) -> Arc<VaultContext> {
        let root = resolve_from_cwd(folder);
        let (context, created) = {
            let mut by_folder = self.by_folder.lock().unwrap_or_else(|e| e.into_inner());
            match by_folder.get(&root) {
                Some(existing) => (Arc::clone(existing), false),
                None => {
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
}
