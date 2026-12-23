//! A vault's watch over time: Node's `startWatching` per context (feed.md
//! §3.2). It takes the watch, waits for a vault folder that is not there yet,
//! and takes the watch again when the folder at the vault's path is no longer
//! the one being watched, or when the watch fails. Whatever changed while there
//! was no watch was seen by nobody, so once it is back every device is made to
//! catch up. It stops for good only when the server stops.
//!
//! One task per context does all of it, so nothing here needs a lock: it holds
//! the [`Tree`] and the platform's watch, drains the watch's reports in order,
//! and hands each path the tree passes on to the context's announcer, which runs
//! `announce_change` strictly one at a time (feed.md §3.7). `notify` calls back
//! on its own thread, and the callback only forwards into an unbounded channel:
//! a burst of reports must never be lost or block the platform's reader.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notify::event::{ModifyKind, RenameMode};
use notify::{Config, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, WatchPathConfig, Watcher};
use tokio::sync::mpsc;
use tokio::time::{Instant, MissedTickBehavior};
use tokio_util::sync::CancellationToken;

use super::VaultContext;
use super::tree::{Identity, Native, Output, Report, Tree, WatchFailure};
use crate::common::WatchMode;
use crate::common::util::path_text;

/// How many reports are handed to the tree in one trip to a blocking thread.
const BATCH: usize = 4_096;

/// How long the reports of what was done before a file was found in a new folder
/// may take to get here, and how often that is waited for while folders keep
/// appearing.
const FOUND_WAIT: Duration = Duration::from_millis(20);
const FOUND_ROUNDS: usize = 5;

type Reports = mpsc::UnboundedReceiver<notify::Result<notify::Event>>;

/// The waits of feed.md §3.2. Tests shorten them.
#[derive(Debug, Clone, Copy)]
pub(super) struct Timing {
    /// The first wait before taking a lost watch again; it doubles from there.
    pub first: Duration,
    /// The longest wait while the vault folder is missing.
    pub missing: Duration,
    /// The longest wait while the folder is there and cannot be watched, and how
    /// long a watch has to hold before the wait starts over: one taken and lost
    /// again at once must not keep the server, or the devices, busy.
    pub failing: Duration,
    /// How often to check that the folder at the vault's path is still the one watched.
    pub look: Duration,
}

/// Starts watching `context`'s folder on a task of the current runtime. Every
/// path to announce goes to `announce`, in order.
pub(super) fn spawn(
    context: Arc<VaultContext>,
    cancel: CancellationToken,
    mode: WatchMode,
    announce: mpsc::UnboundedSender<String>,
    timing: Timing,
) {
    tokio::spawn(Supervisor::new(context, cancel, mode, announce, timing).run());
}

/// The platform's watch, through `notify`.
struct NotifyNative {
    watcher: RecommendedWatcher,
    /// One recursive watch on the root, rather than one plain watch per folder.
    recursive: bool,
}

impl Native for NotifyNative {
    fn watch(&mut self, folder: &Path, tag: u64, is_root: bool) -> Result<(), WatchFailure> {
        let config = if self.recursive {
            if !is_root {
                return Ok(()); // the root's watch already covers it
            }
            WatchPathConfig::new(RecursiveMode::Recursive)
        } else {
            // Only the vault's own path may be a link that is followed; below
            // it, a folder replaced by a link between the walk's `lstat` and
            // this call is still not followed.
            WatchPathConfig::new(RecursiveMode::NonRecursive).with_dereference_symlinks(is_root)
        };
        self.watcher.watch_with(folder, config.with_user_data(tag)).map_err(|error| failure_of(&error))
    }

    fn unwatch(&mut self, folder: &Path) {
        // An error here is a watch the platform already dropped with its
        // folder, or one a recursive watch covers: nothing to undo either way.
        let _ = self.watcher.unwatch(folder);
    }
}

fn failure_of(error: &notify::Error) -> WatchFailure {
    match &error.kind {
        notify::ErrorKind::PathNotFound | notify::ErrorKind::WatchNotFound => WatchFailure::Missing,
        notify::ErrorKind::MaxFilesWatch => WatchFailure::TooMany,
        notify::ErrorKind::Io(io) => WatchFailure::from_io(io),
        _ => WatchFailure::Other(error.to_string()),
    }
}

/// What one callback from `notify` means to the tree.
fn reports_of(result: notify::Result<notify::Event>, into: &mut Vec<Report>) {
    match result {
        Ok(event) => {
            if event.need_rescan() {
                into.push(Report::Overflow);
            }
            match event.kind {
                // Reads are not changes, and a read of our own (announcing a
                // change reads the file) must never come back as one.
                EventKind::Access(_) => return,
                // inotify sends a rename's two halves on their own as well as
                // this pair; the halves are enough.
                EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => return,
                _ => {}
            }
            let tag = event.user_data();
            let renamed = matches!(event.kind, EventKind::Modify(ModifyKind::Name(_)));
            into.extend(event.paths.into_iter().map(|path| Report::Path { tag, path, renamed }));
        }
        Err(error) => into.push(Report::Failed { tag: error.user_data(), failure: failure_of(&error) }),
    }
}

/// Takes the watch on a blocking thread: `stat` the root, start the platform's
/// watch and the tree, and walk every folder (IX:528-546). The error says
/// whether the folder is missing, and what to say otherwise. `refused` are the
/// folders already reported as impossible to watch.
fn attach_blocking(
    context: &VaultContext,
    mode: WatchMode,
    cancel: CancellationToken,
    refused: HashSet<PathBuf>,
    sink: mpsc::UnboundedSender<notify::Result<notify::Event>>,
) -> Result<(Tree<NotifyNative>, Identity, Output), (bool, String)> {
    // Which folder this is, taken before the watch: one swapped in between is
    // then told apart at the next look, and the watch taken again.
    let root = context.root().to_path_buf();
    let meta = fs::metadata(&root);
    // The other contexts are compared with what this finds.
    context.saw(meta.as_ref().ok().and_then(|meta| super::identity_in(&root, meta)));
    let meta = meta.map_err(|error| (WatchFailure::from_io(&error) == WatchFailure::Missing, error.to_string()))?;
    if !meta.is_dir() {
        return Err((false, format!("{} is not a folder", path_text(&root))));
    }
    let identity = Identity::of(&root, &meta, true);
    let config = Config::default().with_follow_symlinks(false).with_event_kinds(EventKindMask::CORE);
    let handler = move |result: notify::Result<notify::Event>| {
        let _ = sink.send(result);
    };
    let watcher = RecommendedWatcher::new(handler, config).map_err(|error| (false, error.to_string()))?;
    let recursive = mode == WatchMode::Recursive;
    let mut tree = Tree::new(root, NotifyNative { watcher, recursive }, !recursive, cancel);
    tree.refused = refused;
    tree.start(identity).map_err(|failure| (failure == WatchFailure::Missing, failure.describe()))?;
    let output = tree.take_output();
    Ok((tree, identity, output))
}

/// What woke the watch task.
enum Step {
    Stop,
    Reports(Option<notify::Result<notify::Event>>),
    Retry,
    Look,
}

struct Supervisor {
    context: Arc<VaultContext>,
    root: PathBuf,
    cancel: CancellationToken,
    mode: WatchMode,
    announce: mpsc::UnboundedSender<String>,
    timing: Timing,
    /// The watch, while one is held.
    tree: Option<Tree<NotifyNative>>,
    reports: Option<Reports>,
    /// Which folder the watch was taken on, while there is one.
    watching: Option<Identity>,
    /// The folder the watch was last on, kept while there is none.
    watched_last: Option<Identity>,
    /// When that watch was taken.
    taken_at: Instant,
    /// When to take the watch again, while there is none.
    retry_at: Option<Instant>,
    /// Whether there was a time without a watch that no device has caught up on.
    behind: bool,
    /// Tries since the folder was last there, and since a watch last held.
    missing: u32,
    failing: u32,
    said_failing: bool,
    /// Folders below the vault's own already reported as impossible to watch.
    refused: HashSet<PathBuf>,
}

impl Supervisor {
    fn new(
        context: Arc<VaultContext>,
        cancel: CancellationToken,
        mode: WatchMode,
        announce: mpsc::UnboundedSender<String>,
        timing: Timing,
    ) -> Self {
        Supervisor {
            root: context.root().to_path_buf(),
            context,
            cancel,
            mode,
            announce,
            timing,
            tree: None,
            reports: None,
            watching: None,
            watched_last: None,
            taken_at: Instant::now(),
            retry_at: None,
            behind: false,
            missing: 0,
            failing: 0,
            said_failing: false,
            refused: HashSet::new(),
        }
    }

    async fn run(mut self) {
        self.attach().await;
        self.follow().await;
    }

    /// Acts on whatever comes, until the server stops.
    async fn follow(mut self) {
        let mut look = tokio::time::interval_at(Instant::now() + self.timing.look, self.timing.look);
        look.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let cancel = self.cancel.clone();
        loop {
            let retry_at = self.retry_at;
            let step = tokio::select! {
                biased;
                () = cancel.cancelled() => Step::Stop,
                report = next_report(&mut self.reports) => Step::Reports(report),
                () = sleep_until(retry_at) => Step::Retry,
                _ = look.tick() => Step::Look,
            };
            match step {
                Step::Stop => break,
                Step::Reports(Some(first)) => self.on_reports(first).await,
                // The platform's own thread is gone, and the watch with it.
                Step::Reports(None) => self.rearm(Some("its reports ended".to_string())),
                Step::Retry => self.attach().await,
                Step::Look => self.check_folder().await,
            }
        }
        self.release();
    }

    fn say(&self, line: String) {
        self.context.say(line);
    }

    /// Say why there is no watch, once until one has held for a while: a limit
    /// or a permission stays as it is for hours, and each try would say it again.
    fn say_failing(&mut self, what: &str, message: &str) {
        if !self.said_failing {
            self.said_failing = true;
            self.say(format!("SpaceLink: {what} ({message}); trying again until it can be watched."));
        }
    }

    /// Take the watch later, the wait growing with every try that failed.
    fn attach_later(&mut self) {
        self.retry_at = Some(Instant::now() + wait(self.timing.first, self.failing, self.timing.failing));
        self.failing = self.failing.saturating_add(1);
    }

    /// Take the watch, or arrange to take it later.
    ///
    /// What happened while there was no watch is not announced: nothing was
    /// there to see it. So the devices are made to catch up, and only once every
    /// folder is watched again: one that listed the vault before that could
    /// still miss a change made in a folder not reached yet. While the folder is
    /// missing their streams are left alone, since there would be nothing to list.
    async fn attach(&mut self) {
        let starting = !self.behind;
        self.retry_at = None;
        self.behind = true;
        let (sink, reports) = mpsc::unbounded_channel();
        let (context, mode, cancel) = (Arc::clone(&self.context), self.mode, self.cancel.clone());
        let refused = self.refused.clone();
        let attached =
            tokio::task::spawn_blocking(move || attach_blocking(&context, mode, cancel, refused, sink)).await;
        if self.cancel.is_cancelled() || attached.as_ref().is_err_and(|join| join.is_cancelled()) {
            // The server is stopping, or never got as far as listening (the
            // runtime is going away under the walk): nothing to tell anyone.
            return;
        }
        match attached {
            Ok(Ok((tree, identity, output))) => {
                self.tree = Some(tree);
                self.reports = Some(reports);
                self.watching = Some(identity);
                let replaced = self.watched_last.replace(identity).is_some_and(|last| last != identity);
                self.taken_at = Instant::now();
                self.missing = 0;
                self.behind = false;
                // The first walk announces nothing; it may have refused folders.
                for line in output.said {
                    self.say(line);
                }
                if !starting {
                    self.context.end_streams();
                }
                // From here on every change is seen, and none falls between this
                // and what is found now. What is known of another folder says
                // nothing of this one: compared with an empty mount point, every
                // note had been deleted.
                self.context.catch_up(replaced);
            }
            Ok(Err((true, _))) => {
                if self.missing == 0 {
                    let root = path_text(&self.root);
                    self.say(if starting {
                        format!("SpaceLink: {root} is not there yet; watching for it.")
                    } else {
                        format!("SpaceLink: {root} has gone; watching for it to come back.")
                    });
                }
                self.retry_at = Some(Instant::now() + wait(self.timing.first, self.missing, self.timing.missing));
                self.missing = self.missing.saturating_add(1);
            }
            Ok(Err((false, message))) => {
                self.say_failing("could not watch the vault", &message);
                self.attach_later();
            }
            Err(join) => {
                self.say_failing("could not watch the vault", &join.to_string());
                self.attach_later();
            }
        }
    }

    /// Hands a batch of reports to the tree, on a blocking thread, and acts on
    /// what comes back.
    async fn on_reports(&mut self, first: notify::Result<notify::Event>) {
        let mut batch = Vec::new();
        reports_of(first, &mut batch);
        // A note moved into a folder made for it is found there before the report
        // that it went from where it was, and looked like a new one. So what is
        // found is announced after what was already on its way here.
        let mut found = Vec::new();
        for round in 0..FOUND_ROUNDS {
            if round > 0 {
                tokio::time::sleep(FOUND_WAIT).await;
            }
            self.take_waiting(&mut batch);
            let before = found.len();
            self.handle_batch(std::mem::take(&mut batch), &mut found).await;
            if found.len() == before {
                break;
            }
        }
        for path in found {
            let _ = self.announce.send(path);
        }
    }

    /// Adds the reports that are here already to the batch.
    fn take_waiting(&mut self, batch: &mut Vec<Report>) {
        if let Some(reports) = self.reports.as_mut() {
            while batch.len() < BATCH {
                match reports.try_recv() {
                    Ok(next) => reports_of(next, batch),
                    Err(_) => break,
                }
            }
        }
    }

    /// Announces what a batch comes to, but for the files a walk found, which are
    /// added to `found`.
    async fn handle_batch(&mut self, batch: Vec<Report>, found: &mut Vec<String>) {
        if batch.is_empty() {
            return;
        }
        let Some(mut tree) = self.tree.take() else { return };
        let handled = tokio::task::spawn_blocking(move || {
            for report in batch {
                tree.handle(report);
            }
            let output = tree.take_output();
            (tree, output)
        })
        .await;
        let output = match handled {
            Ok((tree, output)) => {
                self.tree = Some(tree);
                output
            }
            // A runtime going away cancels the work; that is not a failure.
            Err(join) if join.is_cancelled() => return,
            Err(join) => Output { failed: Some(join.to_string()), ..Output::default() },
        };
        for line in output.said {
            self.say(line);
        }
        for path in output.changes {
            if output.found.contains(&path) {
                found.push(path);
            } else {
                let _ = self.announce.send(path);
            }
        }
        if output.missed {
            // Left open, the streams stayed quiet about every change the system
            // dropped until each device happened to reconnect. Ended, each one
            // reconnects and catches up from a listing, which holds them all.
            self.context.end_streams();
            self.context.catch_up(false);
        }
        if output.failed.is_some() || output.gone {
            // The watch failed, or says the vault's own folder went.
            self.rearm(output.failed);
        }
    }

    /// The look (IX:559-566): whether the vault's path still leads to the
    /// folder being watched.
    async fn check_folder(&mut self) {
        let Some(taken) = self.watching else { return };
        let context = Arc::clone(&self.context);
        let now = tokio::task::spawn_blocking(move || {
            let root = context.root();
            let meta = fs::metadata(root).ok();
            context.saw(meta.as_ref().and_then(|meta| super::identity_in(root, meta)));
            meta.map(|meta| Identity::of(root, &meta, true))
        })
        .await
        .ok()
        .flatten();
        if now == Some(taken) {
            return;
        }
        self.rearm(None);
    }

    /// `rearm(error)`: let go of a watch that failed (`failed` says why), or that
    /// is on a folder no longer the vault's, and take it again in a moment.
    fn rearm(&mut self, failed: Option<String>) {
        if self.watching.is_none() {
            return; // let go of already, and about to be taken again
        }
        if self.taken_at.elapsed() >= self.timing.failing {
            self.failing = 0;
            self.said_failing = false;
        }
        if let Some(message) = failed {
            self.say_failing("stopped watching the vault", &message);
        }
        self.release();
        self.behind = true;
        self.attach_later();
    }

    /// Drops the watch. Dropping `notify`'s watcher ends every native watch at
    /// once; it may wait on the platform's thread, so it happens off the async
    /// threads.
    fn release(&mut self) {
        self.reports = None;
        self.watching = None;
        if let Some(mut tree) = self.tree.take() {
            self.refused = std::mem::take(&mut tree.refused);
            tokio::task::spawn_blocking(move || {
                let mut tree = tree;
                tree.close();
                drop(tree);
            });
        }
    }
}

/// The wait after `tries` tries that got nowhere: `first`, twice as long each
/// time, and never past `longest`.
fn wait(first: Duration, tries: u32, longest: Duration) -> Duration {
    first.saturating_mul(2u32.saturating_pow(tries)).min(longest)
}

async fn next_report(reports: &mut Option<Reports>) -> Option<notify::Result<notify::Event>> {
    match reports {
        Some(reports) => reports.recv().await,
        None => std::future::pending().await,
    }
}

async fn sleep_until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    #[test]
    fn the_wait_doubles_up_to_its_longest_and_stays_there() {
        let waits = |longest: u64| -> Vec<u128> {
            (0..8)
                .map(|tries| wait(Duration::from_millis(100), tries, Duration::from_millis(longest)).as_millis())
                .collect()
        };
        assert_eq!(waits(5_000), [100, 200, 400, 800, 1_600, 3_200, 5_000, 5_000]);
        assert_eq!(waits(60_000)[7], 12_800);
        assert_eq!(wait(Duration::from_millis(100), u32::MAX, Duration::from_secs(60)), Duration::from_secs(60));
    }

    #[cfg(target_os = "linux")]
    async fn until(condition: impl Fn() -> bool) -> bool {
        for _ in 0..320 {
            if condition() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        condition()
    }

    /// A supervisor with its watch taken, the context it watches for, and the
    /// paths it passes on.
    #[cfg(target_os = "linux")]
    async fn watching(
        root: &Path,
        mode: WatchMode,
        timing: Timing,
    ) -> (Supervisor, Arc<VaultContext>, mpsc::UnboundedReceiver<String>, CancellationToken) {
        let context = VaultContext::new(root.to_path_buf());
        let cancel = CancellationToken::new();
        let (announce, changes) = mpsc::unbounded_channel();
        let mut supervisor = Supervisor::new(Arc::clone(&context), cancel.clone(), mode, announce, timing);
        supervisor.attach().await;
        assert!(supervisor.watching.is_some());
        (supervisor, context, changes, cancel)
    }

    #[cfg(target_os = "linux")]
    fn failure() -> notify::Result<notify::Event> {
        Err(notify::Error::io(std::io::Error::other("the drive hiccuped")))
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_watch_that_fails_is_said_once_and_taken_again_and_the_devices_catch_up() {
        for mode in [WatchMode::Folders, WatchMode::Recursive] {
            let home = tempfile::tempdir().unwrap();
            let timing = Timing {
                first: Duration::from_millis(200),
                missing: Duration::from_secs(5),
                failing: Duration::from_secs(60),
                look: Duration::from_secs(5),
            };
            let (mut supervisor, context, mut changes, cancel) = watching(home.path(), mode, timing).await;
            let _device = context.subscribe();
            supervisor.on_reports(failure()).await;
            supervisor.on_reports(failure()).await;
            assert_eq!(context.listener_count(), 1, "told to catch up before anything was watching again");
            let running = tokio::spawn(supervisor.follow());

            assert!(until(|| context.listener_count() == 0).await, "the devices were not told to catch up");
            std::fs::write(home.path().join("Seen.md"), "# Seen\n").unwrap();
            let seen = tokio::time::timeout(Duration::from_secs(8), changes.recv()).await;
            assert_eq!(seen.expect("the watch was not taken again").as_deref(), Some("Seen.md"));
            assert_eq!(
                *context.said.lock().unwrap(),
                ["SpaceLink: stopped watching the vault (the drive hiccuped); trying again until it can be watched."]
            );
            cancel.cancel();
            running.await.unwrap();
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_watch_whose_reports_end_is_taken_again() {
        let home = tempfile::tempdir().unwrap();
        let fast = Duration::from_millis(100);
        let timing = Timing { first: fast, missing: fast, failing: fast, look: Duration::from_secs(5) };
        let (mut supervisor, context, mut changes, cancel) = watching(home.path(), WatchMode::Folders, timing).await;
        let _device = context.subscribe();
        // A channel whose other end is gone, as the platform's thread leaves it.
        supervisor.reports = Some(mpsc::unbounded_channel().1);
        tokio::spawn(supervisor.follow());
        assert!(until(|| context.listener_count() == 0).await, "the devices were not told to catch up");
        std::fs::write(home.path().join("Seen.md"), "# Seen\n").unwrap();
        let seen = tokio::time::timeout(Duration::from_secs(8), changes.recv()).await;
        assert_eq!(seen.expect("the watch was not taken again").as_deref(), Some("Seen.md"));
        cancel.cancel();
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_wait_grows_while_the_watch_keeps_failing_and_starts_over_once_one_has_held() {
        let home = tempfile::tempdir().unwrap();
        let mut timing = Timing {
            first: Duration::from_millis(100),
            missing: Duration::from_secs(5),
            failing: Duration::from_secs(60),
            look: Duration::from_secs(5),
        };
        let (mut supervisor, context, _changes, _cancel) = watching(home.path(), WatchMode::Folders, timing).await;
        let mut waits = Vec::new();
        for _ in 0..3 {
            let before = Instant::now();
            supervisor.on_reports(failure()).await;
            waits.push(supervisor.retry_at.expect("not tried again") - before);
            supervisor.attach().await;
        }
        for (wait, least) in waits.iter().zip([100, 200, 400]) {
            assert!(*wait >= Duration::from_millis(least), "{waits:?}");
        }
        assert_eq!(context.said.lock().unwrap().len(), 1);

        // Held for as long as it takes to count: the next failure is news.
        timing.failing = Duration::from_millis(50);
        supervisor.timing = timing;
        tokio::time::sleep(Duration::from_millis(60)).await;
        supervisor.on_reports(failure()).await;
        assert_eq!(supervisor.failing, 1);
        assert_eq!(context.said.lock().unwrap().len(), 2);
    }

    #[test]
    fn reads_and_paired_renames_are_left_out() {
        let mut reports = Vec::new();
        let read = notify::Event::new(EventKind::Access(notify::event::AccessKind::Any)).add_path("/v/a.md".into());
        reports_of(Ok(read), &mut reports);
        let both = notify::Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path("/v/a.md".into())
            .add_path("/v/b.md".into());
        reports_of(Ok(both), &mut reports);
        assert!(reports.is_empty());
        let created =
            notify::Event::new(EventKind::Create(CreateKind::File)).add_path("/v/a.md".into()).set_user_data(7);
        reports_of(Ok(created), &mut reports);
        let changed =
            notify::Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any))).add_path("/v/b.md".into());
        reports_of(Ok(changed), &mut reports);
        let removed = notify::Event::new(EventKind::Remove(RemoveKind::Folder)).add_path("/v/c".into());
        reports_of(Ok(removed), &mut reports);
        let half = notify::Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::From))).add_path("/v/d.md".into());
        reports_of(Ok(half), &mut reports);
        assert_eq!(
            reports,
            vec![
                Report::Path { tag: Some(7), path: "/v/a.md".into(), renamed: false },
                Report::Path { tag: None, path: "/v/b.md".into(), renamed: false },
                Report::Path { tag: None, path: "/v/c".into(), renamed: false },
                Report::Path { tag: None, path: "/v/d.md".into(), renamed: true },
            ]
        );
    }

    #[test]
    fn an_overflow_and_an_error_become_reports() {
        let mut reports = Vec::new();
        let overflow = notify::Event::new(EventKind::Other).set_flag(notify::event::Flag::Rescan);
        reports_of(Ok(overflow), &mut reports);
        reports_of(Err(notify::Error::path_not_found().set_user_data(3)), &mut reports);
        reports_of(Err(notify::Error::new(notify::ErrorKind::MaxFilesWatch)), &mut reports);
        reports_of(Err(notify::Error::io(std::io::Error::other("odd"))), &mut reports);
        assert_eq!(
            reports,
            vec![
                Report::Overflow,
                Report::Failed { tag: Some(3), failure: WatchFailure::Missing },
                Report::Failed { tag: None, failure: WatchFailure::TooMany },
                Report::Failed { tag: None, failure: WatchFailure::Other("odd".into()) },
            ]
        );
    }
}
