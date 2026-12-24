//! Keeping the index of one vault as its notes are now. It is brought up to date
//! when somebody asks, and never writes anything down.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::Instant;

use super::Open;
use super::index::{Held, Index, MOST_PIECES, Made, What, by_code_units, make};
use super::pieces::LONGEST_NOTE;
use super::words::Damaged;
use crate::common::VaultError;
use crate::common::util::sha256_hex;
use crate::feed::VaultContext;
use crate::vault::VaultEntry;

/// How long a listing holds when no change was told of: another program may
/// have changed a note.
const LISTING_HOLDS: Duration = Duration::from_secs(2);

/// The index of a vault, and how far it is.
pub struct Vault {
    index: RwLock<Index>,
    /// How many changes were told of so far.
    changes: AtomicU64,
    progress: watch::Sender<Progress>,
}

#[derive(Debug, Clone, Default)]
struct Progress {
    /// Whether an update is under way: one at a time, and everybody waits for it.
    running: bool,
    /// The listing the index is up to date with.
    as_of: Option<Listing>,
    /// How many notes the vault has, as far as it was listed.
    total: usize,
    /// Why the last update came to nothing.
    failed: Option<VaultError>,
}

/// When a listing was begun, and after how many changes.
#[derive(Debug, Clone, Copy)]
struct Listing {
    changes: u64,
    at: Instant,
}

/// How far an index is that somebody waited for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpTo {
    Now,
    /// It takes longer than anybody waits. What is there may be used.
    Some,
    Failed(VaultError),
}

/// How many notes of how many are in the index, and whether it was ever whole.
#[derive(Debug, Clone, Copy)]
pub struct Counted {
    pub indexed: usize,
    pub total: usize,
    pub was_whole: bool,
}

impl Vault {
    pub fn new() -> Arc<Vault> {
        Arc::new(Vault {
            index: RwLock::default(),
            changes: AtomicU64::new(0),
            progress: watch::Sender::new(Progress::default()),
        })
    }

    /// A note was saved, renamed or deleted: the listing no longer holds.
    pub fn changed(&self) {
        self.changes.fetch_add(1, Ordering::AcqRel);
    }

    pub fn index(&self) -> RwLockReadGuard<'_, Index> {
        self.index.read().unwrap_or_else(|e| e.into_inner())
    }

    fn index_mut(&self) -> RwLockWriteGuard<'_, Index> {
        self.index.write().unwrap_or_else(|e| e.into_inner())
    }

    /// Has the index brought up to date with every change so far, and waits for
    /// that until `deadline`.
    pub async fn catch_up(self: &Arc<Self>, context: &Arc<VaultContext>, open: &Arc<Open>, deadline: Instant) -> UpTo {
        let wanted = Listing { changes: self.changes.load(Ordering::Acquire), at: Instant::now() };
        let mut progress = self.progress.subscribe();
        loop {
            if !self.start(context, open, wanted) {
                return UpTo::Now;
            }
            let ended = progress.wait_for(|progress| !progress.running);
            match tokio::time::timeout_at(deadline, ended).await {
                Ok(Ok(progress)) => {
                    if let Some(error) = &progress.failed {
                        return UpTo::Failed(error.clone());
                    }
                }
                _ => return UpTo::Some,
            }
            if open.stop.is_cancelled() {
                return UpTo::Some;
            }
        }
    }

    /// Whether an update is under way.
    pub fn is_running(&self) -> bool {
        self.progress.borrow().running
    }

    /// Has it brought up to date, and says how far it is without waiting.
    pub fn count(self: &Arc<Self>, context: &Arc<VaultContext>, open: &Arc<Open>) -> Counted {
        self.start(context, open, Listing { changes: self.changes.load(Ordering::Acquire), at: Instant::now() });
        let progress = self.progress.borrow().clone();
        Counted { indexed: self.index().done(), total: progress.total, was_whole: progress.as_of.is_some() }
    }

    /// As when an update was begun on a drive that does not answer.
    #[cfg(test)]
    pub fn hang(&self) {
        self.progress.send_modify(|progress| progress.running = true);
    }

    /// Starts an update, unless one is under way or the index is as somebody
    /// wants it. False in that last case.
    fn start(self: &Arc<Self>, context: &Arc<VaultContext>, open: &Arc<Open>, wanted: Listing) -> bool {
        let mut as_wanted = false;
        let mut listing = None;
        self.progress.send_if_modified(|progress| {
            as_wanted =
                progress.as_of.is_some_and(|had| had.changes >= wanted.changes && had.at + LISTING_HOLDS > wanted.at);
            if as_wanted || progress.running {
                return false;
            }
            (progress.running, progress.failed) = (true, None);
            listing = Some(Listing { changes: self.changes.load(Ordering::Acquire), at: Instant::now() });
            true
        });
        if let Some(listing) = listing {
            let running = Running { vault: Arc::clone(self) };
            tokio::spawn(update(running, Arc::clone(context), Arc::clone(open), listing));
        }
        !as_wanted
    }
}

/// An update under way. Nobody waits for one that has ended, however it did.
struct Running {
    vault: Arc<Vault>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.vault.progress.send_modify(|progress| progress.running = false);
    }
}

async fn update(running: Running, context: Arc<VaultContext>, open: Arc<Open>, listing: Listing) {
    let progress = &running.vault.progress;
    let mut notes = match context.store().list().await {
        Ok(files) => files,
        Err(error) => {
            progress.send_modify(|progress| progress.failed = Some(error));
            return;
        }
    };
    notes.retain(|file| file.is_markdown);
    let total = notes.len();
    let again = Arc::clone(&context);
    let (vault, with) = (Arc::clone(&running.vault), Arc::clone(&open));
    let work = move || {
        vault.expect(&notes);
        vault.progress.send_modify(|progress| progress.total = total);
        vault.read(&context, &with, notes)
    };
    let store = again.store();
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(Some(unreadable))) => {
            // Or it is the vault that has gone, and its notes come back with it.
            if !unreadable.is_empty()
                && let Err(error) = store.check_root().await
            {
                progress.send_modify(|progress| progress.failed = Some(error));
                return;
            }
            running.vault.give_up(unreadable);
            progress.send_modify(|progress| progress.as_of = Some(listing));
        }
        // The model was let go of meanwhile.
        Ok(Ok(None)) => {}
        Ok(Err(_)) => open.broke(),
        Err(error) => {
            let error = VaultError::Internal(format!("the search by meaning stopped: {error}"));
            progress.send_modify(|progress| progress.failed = Some(error));
        }
    }
}

impl Vault {
    /// Lets go of what is no longer listed, before anything is read: a note that
    /// was deleted, or is hidden now, is in no answer from here on.
    fn expect(&self, notes: &[VaultEntry]) {
        let listed: HashSet<&str> = notes.iter().map(|note| note.path.as_str()).collect();
        let mut index = self.index_mut();
        index.notes.retain(|path, _| listed.contains(&**path));
        for note in notes {
            if !index.notes.contains_key(note.path.as_str()) {
                index.notes.insert(note.path.as_str().into(), Held::default());
            }
        }
    }

    /// Reads the notes whose hash is another one. When there are too many pieces,
    /// those changed last stay, and what is left out depends on the listing
    /// alone. Gives those that could not be read, or `None` when it was stopped.
    fn read(
        &self,
        context: &VaultContext,
        open: &Open,
        mut notes: Vec<VaultEntry>,
    ) -> Result<Option<Vec<VaultEntry>>, Damaged> {
        let mut unreadable = Vec::new();
        notes.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| by_code_units(&a.path, &b.path)));
        let mut room = MOST_PIECES;
        for note in notes {
            if open.stop.is_cancelled() {
                return Ok(None);
            }
            let known = match self.index().notes.get(note.path.as_str()) {
                Some(Held { hash, what }) if **hash == *note.hash => match what {
                    What::Note(held) => Some((held.pieces(), true)),
                    What::LeftOut(pieces) => Some((*pieces, false)),
                    What::Nothing => Some((0, true)),
                    What::Waiting => None,
                },
                _ => None,
            };
            let held = match known {
                Some((pieces, true)) if pieces <= room => {
                    room -= pieces;
                    continue;
                }
                Some((pieces, false)) if pieces > room => continue,
                Some((pieces, true)) => Held { hash: note.hash.into(), what: What::LeftOut(pieces) },
                _ => match read_one(context, open, &note)? {
                    Some(held) => held,
                    None => {
                        unreadable.push(note);
                        continue;
                    }
                },
            };
            if open.stop.is_cancelled() {
                return Ok(None);
            }
            let held = match held.what {
                What::Note(note) if note.pieces() > room => Held { what: What::LeftOut(note.pieces()), ..held },
                _ => held,
            };
            if let What::Note(note) = &held.what {
                room -= note.pieces();
            }
            self.index_mut().notes.insert(note.path.into(), held);
        }
        Ok(Some(unreadable))
    }

    /// These are tried again when they have changed.
    fn give_up(&self, unreadable: Vec<VaultEntry>) {
        let mut index = self.index_mut();
        for note in unreadable {
            index.notes.insert(note.path.into(), Held { hash: note.hash.into(), what: What::Nothing });
        }
    }
}

/// `None` when it cannot be read.
fn read_one(context: &VaultContext, open: &Open, note: &VaultEntry) -> Result<Option<Held>, Damaged> {
    let Ok(place) = context.store().resolve_path(&note.path) else { return Ok(None) };
    let Ok((text, hash)) = beginning_of(&place.absolute) else { return Ok(None) };
    let what = match make(&open.model, &note.path, &text, &|| open.stop.is_cancelled())? {
        Made::Note(note) => What::Note(note),
        Made::Nothing => What::Nothing,
        Made::TooMany => What::LeftOut(MOST_PIECES + 1),
    };
    // A note may have been saved since it was listed. Of a longer one than is
    // read here only the listing knows the hash.
    Ok(Some(Held { hash: hash.unwrap_or_else(|| note.hash.clone()).into(), what }))
}

/// As much of a note as counts, as the bundle decodes it, and its hash if that is
/// all of it. A few bytes more, since a character may be cut in two.
fn beginning_of(path: &Path) -> io::Result<(String, Option<String>)> {
    if !fs::metadata(path)?.is_file() {
        return Err(io::Error::from(io::ErrorKind::IsADirectory));
    }
    let most = LONGEST_NOTE + 8;
    let mut bytes = Vec::new();
    File::open(path)?.take(most as u64).read_to_end(&mut bytes)?;
    let hash = (bytes.len() < most).then(|| sha256_hex(&bytes));
    let text = String::from_utf8(bytes).unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
    Ok((text, hash))
}
