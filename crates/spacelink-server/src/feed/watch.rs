//! A vault's watch over time: Node's `startWatching` per context (feed.md
//! §3.2). It takes the watch, waits for a vault folder that is not there yet,
//! takes the watch again when the folder at the vault's path is no longer the
//! one being watched, and stops for good when the server stops or the watch
//! fails in a way that will not mend.
//!
//! One task per context does all of it, so nothing here needs a lock: it holds
//! the [`Tree`] and the platform's watch, drains the watch's reports in order,
//! and hands each path the tree passes on to the context's announcer, which runs
//! `announce_change` strictly one at a time (feed.md §3.7). `notify` calls back
//! on its own thread, and the callback only forwards into an unbounded channel:
//! a burst of reports must never be lost or block the platform's reader.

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

type Reports = mpsc::UnboundedReceiver<notify::Result<notify::Event>>;

/// The two waits of feed.md §3.2, both 5 s in the server. Tests shorten them.
#[derive(Debug, Clone, Copy)]
pub(super) struct Timing {
    /// How long to wait before looking for a missing vault folder again.
    pub retry: Duration,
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
    let supervisor = Supervisor {
        root: context.root().to_path_buf(),
        context,
        cancel,
        mode,
        announce,
        timing,
        tree: None,
        reports: None,
        watching: None,
        retry_at: None,
        closed: false,
    };
    tokio::spawn(supervisor.run());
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
            into.extend(event.paths.into_iter().map(|path| Report::Path { tag, path }));
        }
        Err(error) => into.push(Report::Failed { tag: error.user_data(), failure: failure_of(&error) }),
    }
}

/// Takes the watch on a blocking thread: `stat` the root, start the platform's
/// watch and the tree, and walk every folder (IX:528-546). The error says
/// whether the folder is missing, which is the one failure worth waiting on,
/// and what to say otherwise.
fn attach_blocking(
    root: PathBuf,
    mode: WatchMode,
    cancel: CancellationToken,
    sink: mpsc::UnboundedSender<notify::Result<notify::Event>>,
) -> Result<(Tree<NotifyNative>, Identity, Output), (bool, String)> {
    // Which folder this is, taken before the watch: one swapped in between is
    // then told apart at the next look, and the watch taken again.
    let meta = fs::metadata(&root)
        .map_err(|error| (WatchFailure::from_io(&error) == WatchFailure::Missing, error.to_string()))?;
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
    /// When to look for the missing folder again, while waiting for it.
    retry_at: Option<Instant>,
    closed: bool,
}

impl Supervisor {
    async fn run(mut self) {
        self.attach().await;
        if self.retry_at.is_some() {
            self.say(format!("SpaceLink: {} is not there yet; watching for it.", path_text(&self.root)));
        }
        let mut look = tokio::time::interval_at(Instant::now() + self.timing.look, self.timing.look);
        look.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let cancel = self.cancel.clone();
        while !self.closed {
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
                Step::Reports(None) => self.reports = None,
                Step::Retry => self.attach().await,
                Step::Look => self.check_folder().await,
            }
        }
        self.closed = true;
        self.retry_at = None;
        self.release();
    }

    fn say(&self, line: String) {
        self.context.say(line);
    }

    /// Take the watch, or arrange to take it later. A folder that is not there
    /// is the one failure that comes back by itself; anything else would repeat
    /// forever, so it is said once and left.
    async fn attach(&mut self) {
        self.retry_at = None;
        let (sink, reports) = mpsc::unbounded_channel();
        let (root, mode, cancel) = (self.root.clone(), self.mode, self.cancel.clone());
        let attached = tokio::task::spawn_blocking(move || attach_blocking(root, mode, cancel, sink)).await;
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
                // The first walk announces nothing; it may have refused folders.
                for line in output.said {
                    self.say(line);
                }
            }
            Ok(Err((true, _))) => self.retry_at = Some(Instant::now() + self.timing.retry),
            Ok(Err((false, message))) => self.say(format!("SpaceLink: could not watch the vault ({message}).")),
            Err(join) => self.say(format!("SpaceLink: could not watch the vault ({join}).")),
        }
    }

    /// Hands a batch of reports to the tree, on a blocking thread, and acts on
    /// what comes back.
    async fn on_reports(&mut self, first: notify::Result<notify::Event>) {
        let mut batch = Vec::new();
        reports_of(first, &mut batch);
        if let Some(reports) = self.reports.as_mut() {
            while batch.len() < BATCH {
                match reports.try_recv() {
                    Ok(next) => reports_of(next, &mut batch),
                    Err(_) => break,
                }
            }
        }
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
            let _ = self.announce.send(path);
        }
        if output.missed {
            // Left open, the streams stayed quiet about every change the system
            // dropped until each device happened to reconnect. Ended, each one
            // reconnects and catches up from a listing, which holds them all.
            self.context.end_streams();
        }
        if let Some(message) = output.failed {
            self.say(format!("SpaceLink: stopped watching the vault ({message})."));
            self.closed = true;
            return;
        }
        if output.gone {
            // The watch saying the vault's own folder went: taken again at once,
            // whatever is there now.
            self.rearm().await;
        }
    }

    /// The look (IX:559-566): whether the vault's path still leads to the
    /// folder being watched.
    async fn check_folder(&mut self) {
        let Some(taken) = self.watching else { return };
        let root = self.root.clone();
        let now =
            tokio::task::spawn_blocking(move || fs::metadata(&root).ok().map(|meta| Identity::of(&root, &meta, true)))
                .await
                .ok()
                .flatten();
        if now == Some(taken) {
            return;
        }
        self.rearm().await;
    }

    /// `rearm()` (IX:549-556): let go of a watch on a folder that is no longer
    /// the vault's, and take it again.
    async fn rearm(&mut self) {
        if self.closed || self.retry_at.is_some() {
            return;
        }
        self.release();
        self.attach().await;
        if self.retry_at.is_some() {
            self.say(format!("SpaceLink: {} has gone; watching for it to come back.", path_text(&self.root)));
        }
    }

    /// Drops the watch. Dropping `notify`'s watcher ends every native watch at
    /// once; it may wait on the platform's thread, so it happens off the async
    /// threads.
    fn release(&mut self) {
        self.reports = None;
        self.watching = None;
        if let Some(tree) = self.tree.take() {
            tokio::task::spawn_blocking(move || {
                let mut tree = tree;
                tree.close();
                drop(tree);
            });
        }
    }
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
        assert_eq!(
            reports,
            vec![
                Report::Path { tag: Some(7), path: "/v/a.md".into() },
                Report::Path { tag: None, path: "/v/b.md".into() },
                Report::Path { tag: None, path: "/v/c".into() },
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
