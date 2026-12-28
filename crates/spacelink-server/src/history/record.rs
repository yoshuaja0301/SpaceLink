//! What a change is written down as, before it is made.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use bytes::Bytes;

use super::files::{Folder, Ids};
use super::logs::Logs;
use super::outside::Held;
use super::pcs::{Heard, Said};
use super::suggested::Shelf;
use super::sweep::Room;
use super::{Action, Before, By, Change, Entry, NoText, Token, Version, Working};
use crate::accounts::errno_name;
use crate::common::util::{now_ms, path_text, random_hex};
use crate::common::{Actor, ActorKind, HistoryOptions, VaultError};
use crate::proposals::Proposal;

/// Saves of a person become one entry while the pauses between them are shorter than this…
pub(super) const RUN_PAUSE_MS: i64 = 10 * 60 * 1000;
/// …and the whole of them is.
const RUN_MS: i64 = 60 * 60 * 1000;
/// How often such an entry is written again while it goes on.
pub(super) const RUN_WRITE_MS: i64 = 60 * 1000;
/// How often the thread of a history looks what is due.
const TICK: Duration = Duration::from_secs(5);
/// The same while something seen outside waits for what comes after it.
const TICK_HELD: Duration = Duration::from_millis(250);
/// How long a look at the folder may be behind a change.
pub(super) const RECENT_MS: i64 = 10_000;
/// How many bytes of texts may wait for the thread to write them.
pub(super) const WAITING_BYTES: usize = 32 * 1024 * 1024;

/// The device of a server that was given none: a new one for each process.
static NO_DEVICE: LazyLock<String> = LazyLock::new(|| random_hex(4));

pub(super) fn unpoisoned<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Whoever wants to hear of something nobody asked for.
type Tell<T> = Box<dyn Fn(&T) + Send + Sync>;

/// What [`super::History`] is behind, shared with its thread.
pub(super) struct Recorder {
    pub root: PathBuf,
    pub options: HistoryOptions,
    pub folder: Folder,
    pub record_outside: bool,
    pub tell: OnceLock<Tell<Entry>>,
    /// Whoever wants to hear of a suggestion settled because its note is erased.
    pub tell_settled: OnceLock<Tell<Proposal>>,
    pub shelf: Shelf,
    /// One suggestion is kept at a time, and none while a note is erased.
    pub suggesting: Mutex<()>,
    pub state: Mutex<State>,
    pub logs: Mutex<Logs>,
    /// One look at how much room the texts take at a time.
    pub counting: Mutex<()>,
    /// The number of the known hashes that are on the disk. One writes them at a time.
    pub known_on_disk: Mutex<u64>,
    /// What each other PC said last.
    pub others: Mutex<HashMap<String, Heard>>,
    /// One writes a log of this PC again at a time.
    pub rewriting: Mutex<()>,
    wake: Condvar,
    asked: Mutex<Asked>,
    pub closed: AtomicBool,
    /// How far the tests have set the clock forward.
    #[cfg(test)]
    pub ahead: std::sync::atomic::AtomicI64,
    /// Some tests do the work of the thread themselves.
    #[cfg(test)]
    pub by_hand: AtomicBool,
}

/// What the thread has been asked for.
#[derive(Default)]
struct Asked {
    started: bool,
    catch_up: bool,
    replaced: bool,
    write: bool,
}

/// What is known and not written yet.
#[derive(Default)]
pub(super) struct State {
    pub loaded: bool,
    /// The id this process holds `watch.<device>.lock` with.
    pub holds: Option<String>,
    /// When that was last given a new date.
    pub renewed: i64,
    /// Whether the folder is watched, so that whoever gets the lock compares first.
    pub watched: bool,
    /// The hash of each file, as it was last seen or written. A person's save
    /// that could not be recorded is not in it: the next change then finds it.
    pub known: HashMap<String, String>,
    /// Files that are there and whose hash is not known.
    pub seen: HashSet<String>,
    /// Whether every file that is there is in one of the two.
    pub complete: bool,
    /// Whether all notes are in `known`, so that it may be written down.
    pub baseline: bool,
    /// What the file it is written to says besides. `None` when there is none.
    pub known_said: Option<Said>,
    /// Whether `known` says something else than that file, and when that was
    /// written last.
    pub known_changed: bool,
    pub known_written: i64,
    pub known_number: u64,
    /// When each file last changed here, for the few seconds in which a look at
    /// the folder may still have seen it as it was. `comparing` keeps them all.
    pub recent: HashMap<String, i64>,
    pub comparing: bool,
    /// When a change was last made through this server.
    pub busy_at: i64,
    pub runs: HashMap<String, Run>,
    pub held: Vec<Held>,
    /// The session of what was last seen outside, and when that was.
    pub outside: (String, i64),
    /// Texts of a person's saves on their way to the disk.
    pub waiting: HashMap<String, Bytes>,
    pub waiting_bytes: usize,
    /// Texts of changes that are being prepared, whose entry does not name them yet.
    pub in_hand: HashMap<String, usize>,
    pub ids: Ids,
    /// The entries this process made: what it reads back of the logs is no news.
    pub mine: HashSet<String>,
    /// Those that said at the start what the files held: one that does again
    /// what an earlier one did is news.
    pub known_by: HashSet<String>,
    /// The code of what last went wrong, until something is written again.
    pub trouble: Option<String>,
    pub said: bool,
    /// Whether a file could be written here yet.
    pub proved: bool,
    pub room: Room,
    pub swept: Option<i64>,
    /// What the clock said when this PC was last here, or the folder last swept.
    pub seen_at: Option<i64>,
    /// Since when it is not gone by. It is written down, or a start on the same day
    /// would know nothing of it.
    pub doubted_since: Option<i64>,
}

/// Saves of a person that are one entry. The newest text stays in memory until
/// it is written, since the next change of somebody else needs it.
pub(super) struct Run {
    pub entry: Entry,
    client: Option<String>,
    pub body: Option<Bytes>,
    /// Whether the log says the same.
    written: bool,
    written_at: i64,
    last: i64,
}

/// How to take a prepared change back.
#[derive(Debug)]
pub(super) enum TakeBack {
    /// What was known of its files before.
    Entry(Vec<(String, Option<String>, bool)>),
    /// The save was joined to an entry, which was this before.
    Joined { path: String, before: Box<Entry>, body: Option<Bytes>, last: i64 },
}

impl Entry {
    /// An entry with nothing to say but what every one has.
    pub(super) fn plain(id: (String, i64), action: Action, path: &str, actor: Actor) -> Entry {
        Entry {
            v: 1,
            id: id.0,
            time: id.1,
            action,
            path: path.to_string(),
            from: None,
            names: Vec::new(),
            spares: Vec::new(),
            before: None,
            after: None,
            no_before: None,
            no_after: None,
            size: None,
            actor,
            session: None,
            why: None,
            task: None,
            undoes: Vec::new(),
            restores: None,
            proposal: None,
            approved_by: None,
            edited: false,
            until: None,
            saves: None,
            late: false,
            void: false,
        }
    }
}

/// The hash as it is written down: none when nobody read the bytes.
pub(super) fn hash_of(version: &Version) -> Option<String> {
    (!version.hash.is_empty()).then(|| version.hash.clone())
}

/// Why there is no copy of it, if there is none.
pub(super) fn unkept_for(version: &Version) -> Option<NoText> {
    let why = if version.size > super::MAX_KEPT_BYTES { NoText::TooBig } else { NoText::Unknown };
    version.body.is_none().then_some(why)
}

pub(super) fn refused(status: u16, message: impl Into<String>) -> VaultError {
    VaultError::Refused { status, message: message.into() }
}

fn unkept(code: &str) -> VaultError {
    refused(503, format!("The change was not saved, because its history could not be kept. ({code})"))
}

impl State {
    /// Whether anything is known to be at `path`.
    pub fn has(&self, path: &str) -> bool {
        self.known.contains_key(path) || self.seen.contains(path)
    }

    fn changed(&mut self, path: &str, now: i64) {
        self.known_changed = true;
        let at = self.recent.entry(path.to_string()).or_insert(now);
        *at = now.max(*at);
    }

    /// What is at `path` from now on, by its hash. `None`: something nobody read.
    pub fn put(&mut self, path: &str, hash: Option<String>, now: i64) {
        self.changed(path, now);
        match hash {
            Some(hash) => {
                self.seen.remove(path);
                self.known.insert(path.to_string(), hash);
            }
            None => {
                self.known.remove(path);
                self.seen.insert(path.to_string());
            }
        }
    }

    pub fn take(&mut self, path: &str, now: i64) -> Option<String> {
        self.changed(path, now);
        self.seen.remove(path);
        self.known.remove(path)
    }

    /// Whether a file nobody knows of is a new one, and none that was always there.
    pub fn knows_all_like(&self, path: &str) -> bool {
        self.complete || self.baseline && is_text(path)
    }

    /// The text of a hash that is not on the disk yet.
    pub fn text(&self, hash: &str) -> Option<Bytes> {
        let of_run = |run: &&Run| run.entry.after.as_deref() == Some(hash);
        let run = || self.runs.values().find(of_run).and_then(|run| run.body.clone());
        self.waiting.get(hash).cloned().or_else(run)
    }
}

impl Recorder {
    pub fn new(root: PathBuf, options: HistoryOptions, device: Option<String>, record_outside: bool) -> Recorder {
        // It becomes part of names, and no reader takes another form for a log.
        let device = device.filter(|id| id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        Recorder {
            folder: Folder::new(root.clone(), device.unwrap_or_else(|| NO_DEVICE.clone())),
            shelf: Shelf::new(&root),
            root,
            options,
            record_outside,
            tell: OnceLock::new(),
            tell_settled: OnceLock::new(),
            suggesting: Mutex::default(),
            state: Mutex::default(),
            logs: Mutex::default(),
            counting: Mutex::default(),
            known_on_disk: Mutex::default(),
            others: Mutex::default(),
            rewriting: Mutex::default(),
            wake: Condvar::new(),
            asked: Mutex::default(),
            closed: AtomicBool::new(false),
            #[cfg(test)]
            ahead: Default::default(),
            #[cfg(test)]
            by_hand: AtomicBool::new(false),
        }
    }

    pub fn now(&self) -> i64 {
        #[cfg(test)]
        return now_ms() + self.ahead.load(Ordering::Relaxed);
        #[cfg(not(test))]
        now_ms()
    }

    pub fn state(&self) -> MutexGuard<'_, State> {
        unpoisoned(&self.state)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    /* -------------------------------------------------------------- *
     * The thread
     * -------------------------------------------------------------- */

    /// Starts the thread, the first time.
    pub fn start(recorder: &Arc<Recorder>) {
        #[cfg(test)]
        if recorder.by_hand.load(Ordering::Relaxed) {
            return;
        }
        let mut asked = unpoisoned(&recorder.asked);
        if asked.started || recorder.is_closed() {
            return;
        }
        let of_thread = Arc::clone(recorder);
        let thread = std::thread::Builder::new().name("history".into()).spawn(move || of_thread.work());
        // Without it every change is still recorded, only nothing is joined.
        asked.started = thread.is_ok();
    }

    pub fn ask_to_catch_up(&self, replaced: bool) {
        let mut asked = unpoisoned(&self.asked);
        asked.catch_up = true;
        asked.replaced |= replaced;
        self.wake.notify_all();
    }

    /// Wakes the thread for what it would otherwise do a little later.
    pub fn wake(&self) {
        unpoisoned(&self.asked).write = true;
        self.wake.notify_all();
    }

    fn work(&self) {
        while !self.is_closed() {
            let (catch_up, replaced) = {
                let wait = if self.state().held.is_empty() { TICK } else { TICK_HELD };
                let asked = unpoisoned(&self.asked);
                let idle = |asked: &mut Asked| !(asked.catch_up || asked.write || self.is_closed());
                let (mut asked, _) =
                    self.wake.wait_timeout_while(asked, wait, idle).unwrap_or_else(|poisoned| poisoned.into_inner());
                asked.write = false;
                (std::mem::take(&mut asked.catch_up), std::mem::take(&mut asked.replaced))
            };
            // Whatever goes wrong with one thing must not end the rest.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if catch_up {
                    self.catch_up(replaced);
                }
                self.tick();
            }));
        }
    }

    /// Everything that is due now.
    pub fn tick(&self) {
        if self.keep_house() {
            self.catch_up(false);
        }
        self.sweep_when_due(self.now());
    }

    /// What may not wait for a long look through the folder. True when this
    /// process got the lock just now, and has to compare.
    pub fn keep_house(&self) -> bool {
        if self.is_closed() {
            return false;
        }
        self.write_waiting();
        let now = self.now();
        let mut found = Vec::new();
        let mut compare = false;
        let known;
        {
            let mut state = self.state();
            // Closed since: the lock that was given back is not taken again.
            if self.is_closed() {
                return false;
            }
            self.load(&mut state);
            if self.record_outside {
                let held = state.holds.is_some();
                self.keep_watch_lock(&mut state, now);
                compare = !held && state.holds.is_some() && state.watched;
            }
            self.settle(&mut state, now, None, &mut found);
            let open: Vec<String> = state.runs.keys().cloned().collect();
            for path in open {
                let run = &state.runs[&path];
                if now - run.last >= RUN_PAUSE_MS || now - run.entry.time >= RUN_MS {
                    self.end_run(&mut state, &path, now);
                } else if (!run.written || run.body.is_some()) && now - run.written_at >= RUN_WRITE_MS {
                    self.write_run(&mut state, &path, now);
                }
            }
            known = self.known_to_write(&mut state, now, false);
            if !state.comparing {
                state.recent.retain(|_, at| (0..RECENT_MS).contains(&(now - *at)));
            }
        }
        self.write_known(known);
        self.announce(found);
        compare
    }

    pub fn announce(&self, entries: Vec<Entry>) {
        if let Some(tell) = self.tell.get() {
            entries.iter().for_each(tell);
        }
    }

    /// Writes the texts of people's saves that were not waited for.
    fn write_waiting(&self) {
        loop {
            let Some((hash, body)) =
                self.state().waiting.iter().next().map(|(hash, body)| (hash.clone(), body.clone()))
            else {
                return;
            };
            let written = self.keep(&hash, &body, false);
            let mut state = self.state();
            match written {
                Ok(()) => {
                    if state.waiting.remove(&hash).is_some() {
                        state.waiting_bytes -= body.len();
                    }
                }
                Err(error) => return self.troubled(&mut state, &error),
            }
        }
    }

    pub fn flush(&self) {
        self.write_waiting();
        let now = self.now();
        let mut found = Vec::new();
        let known = {
            let mut state = self.state();
            if !state.loaded {
                return;
            }
            self.settle(&mut state, i64::MAX, None, &mut found);
            let open: Vec<String> = state.runs.keys().cloned().collect();
            for path in open {
                self.write_run(&mut state, &path, now);
            }
            self.known_to_write(&mut state, now, true)
        };
        self.write_known(known);
        self.announce(found);
    }

    pub fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.wake.notify_all();
        self.flush();
        // What came between the two: whoever has the state after this one sees
        // that it is closed, and writes everything at once.
        let now = self.now();
        let mut state = self.state();
        let open: Vec<String> = state.runs.keys().cloned().collect();
        open.iter().for_each(|path| self.end_run(&mut state, path, now));
        state.waiting_bytes = 0;
        for (hash, body) in std::mem::take(&mut state.waiting) {
            if let Err(error) = self.keep_in(&mut state, &hash, &body) {
                self.troubled(&mut state, &error);
            }
        }
        self.give_watch_lock(&mut state);
        state.watched = false;
    }

    /* -------------------------------------------------------------- *
     * Whether it can be kept
     * -------------------------------------------------------------- */

    pub fn troubled(&self, state: &mut State, error: &io::Error) {
        // The folder of notes is away. That is said elsewhere, and nothing can be changed there.
        if error.kind() == io::ErrorKind::NotFound && !self.root.is_dir() {
            return;
        }
        let code = errno_name(error);
        if !state.said {
            state.said = true;
            eprintln!(
                "SpaceLink: history cannot be kept for {} ({code}). Notes are saved as usual; AI changes are refused.",
                path_text(&self.root)
            );
        }
        state.trouble = Some(code);
    }

    pub fn well(&self, state: &mut State) {
        state.trouble = None;
        state.proved = true;
    }

    pub fn working(&self) -> Working {
        let sure = {
            let state = self.state();
            state.proved && state.trouble.is_none()
        };
        // Tried, not remembered: it is to work again as soon as it can.
        let tried = if sure { Ok(()) } else { self.folder.probe() };
        let mut state = self.state();
        if !sure {
            match &tried {
                Ok(()) => self.well(&mut state),
                Err(error) => self.troubled(&mut state, error),
            }
        }
        let problem = if let Some(code) = &state.trouble {
            Some(format!("History cannot be kept ({code}). Notes are saved as usual; AI changes are refused."))
        } else if state.room.full {
            Some(
                "History is full. Notes are saved as usual; AI changes are refused until it is given more room in the \
                 settings of SpaceLink."
                    .to_string(),
            )
        } else {
            None
        };
        drop(state);
        Working { working: problem.is_none(), days: self.options.days, problem, older: self.has_older_beside() }
    }

    /// Keeps a text, and counts the room it takes.
    pub fn keep(&self, hash: &str, body: &[u8], sync: bool) -> io::Result<()> {
        let size = self.folder.keep_text(hash, body, self.now(), sync)?;
        if size > 0 {
            self.state().room.added += size;
        }
        Ok(())
    }

    /// [`Self::keep`] for whoever has the state already.
    pub fn keep_in(&self, state: &mut State, hash: &str, body: &[u8]) -> io::Result<()> {
        state.room.added += self.folder.keep_text(hash, body, self.now(), false)?;
        Ok(())
    }

    pub fn has_text(&self, state: &State, hash: &str) -> bool {
        self.folder.has_text(hash) || state.text(hash).is_some()
    }

    /// Writes an entry into the log.
    pub fn write(&self, state: &mut State, entry: &Entry, sync: bool) -> io::Result<()> {
        state.mine.insert(entry.id.clone());
        self.folder.append(entry, sync)?;
        self.well(state);
        Ok(())
    }

    /* -------------------------------------------------------------- *
     * A change through a server
     * -------------------------------------------------------------- */

    pub fn prepare(&self, change: Change, by: &By) -> Result<Token, VaultError> {
        let ai = by.actor.kind == ActorKind::Ai;
        if ai {
            self.refuse_what_cannot_be_kept(&change)?;
        }
        let mut late = Vec::new();
        let recorded = self.record(change, by, ai, &mut late);
        if let Err(error) = &recorded {
            self.troubled(&mut self.state(), error);
        }
        self.announce(late);
        match recorded {
            Ok(token) => Ok(token),
            Err(error) if ai => Err(unkept(&errno_name(&error))),
            // Nothing a person typed is lost because its history could not be kept.
            Err(_) => Ok(Token::default()),
        }
    }

    /// Every change of an AI can be undone. One that could not be is not made.
    fn refuse_what_cannot_be_kept(&self, change: &Change) -> Result<(), VaultError> {
        if change.action != Action::Rename {
            let before = if let Before::Version(version) = &change.before { unkept_for(version) } else { None };
            let sides = [before, change.after.as_ref().and_then(unkept_for)];
            if sides.contains(&Some(NoText::TooBig)) {
                return Err(refused(
                    413,
                    format!("\"{}\" is too big to keep a copy of, so an AI cannot change or delete it.", change.path),
                ));
            }
            if let Before::Unreadable(code) = &change.before {
                return Err(unkept(code));
            }
            if sides != [None, None] {
                return Err(unkept("unknown"));
            }
        }
        if self.is_full() {
            return Err(refused(
                503,
                "The change was not saved, because its history is full. The user can give it more room in the settings \
                 of SpaceLink.",
            ));
        }
        Ok(())
    }

    fn record(&self, change: Change, by: &By, ai: bool, late: &mut Vec<Entry>) -> io::Result<Token> {
        let now = self.now();
        let Change { action, path, from, before, after } = change;
        {
            let mut state = self.state();
            self.load(&mut state);
            state.busy_at = now;
            // Once it is closed nobody writes a run down any more.
            if action == Action::Edit
                && !self.is_closed()
                && let (Before::Version(before), Some(after)) = (&before, &after)
                && let Some(token) = self.join(&mut state, &path, before, after, by, now)
            {
                return Ok(token);
            }
        }

        // The texts first, and without holding up the changes of other files.
        self.folder.ready()?;
        let named = [if let Before::Version(before) = &before { Some(before) } else { None }, after.as_ref()];
        let _in_hand = InHand::new(self, named.into_iter().flatten().filter_map(hash_of).collect());
        if let Before::Version(Version { hash, body: Some(body), .. }) = &before {
            self.keep(hash, body, ai)?;
        }
        let new_text = match &after {
            Some(Version { hash, body: Some(body), .. }) if action != Action::Rename => {
                Some((hash.clone(), body.clone()))
            }
            _ => None,
        };
        // An AI's is there before the change is. A person is not made to wait for
        // theirs: it is in the note itself, until this is written too.
        let at_once = ai || self.is_closed() || !self.has_thread();
        if let (true, Some((hash, body))) = (at_once, &new_text) {
            self.keep(hash, body, ai)?;
        }

        let mut state = self.state();
        let looked_at = from.as_deref().unwrap_or(&path);
        self.end_run(&mut state, &path, now);
        self.end_run(&mut state, looked_at, now);
        let there = match (&before, action) {
            (_, Action::Rename) => Some(after.as_ref()),
            (Before::Version(version), _) => Some(Some(version)),
            (Before::Nothing, _) => Some(None),
            (Before::Unreadable(_), _) => None,
        };
        match there {
            Some(there) => self.find_late(&mut state, looked_at, there, action == Action::Rename, now, late)?,
            // What was seen of it before cannot be told from what it is now.
            None => state.held.retain(|held| held.path != looked_at),
        }
        if action == Action::Rename && path != looked_at {
            // Nothing was at the new name, or it would have been refused.
            self.find_late(&mut state, &path, None, false, now, late)?;
        }

        let id = state.ids.next(now);
        let mut entry = Entry::plain(id, action, &path, by.actor.clone());
        entry.from = from.clone();
        match &before {
            Before::Version(version) => {
                entry.before = hash_of(version);
                entry.no_before = unkept_for(version);
                // Its size is all that is left of it.
                entry.size = (entry.no_before == Some(NoText::TooBig)).then_some(version.size);
            }
            Before::Unreadable(_) => entry.no_before = Some(NoText::Unknown),
            Before::Nothing => {}
        }
        match &after {
            Some(version) if action == Action::Rename => {
                entry.after = hash_of(version);
                entry.no_after = unkept_for(version).filter(|_| entry.after.is_none());
            }
            Some(version) => {
                entry.after = hash_of(version);
                entry.no_after = unkept_for(version);
                entry.size = Some(version.size);
            }
            None if action == Action::Rename => entry.no_after = Some(NoText::TooBig),
            None => {}
        }
        // Of an app that names none all changes are together. A person has none.
        entry.session = ai.then(|| by.session.clone().unwrap_or_else(|| "none".into()));
        entry.why = by.why.clone();
        entry.task = by.task.clone();
        entry.undoes = by.undoes.clone();
        entry.restores = by.restores.clone();
        if let Some(accepted) = &by.accepts {
            entry.proposal = Some(accepted.proposal.clone());
            entry.approved_by = Some(accepted.by.clone());
            entry.edited = accepted.edited;
        }
        self.write(&mut state, &entry, ai)?;

        let was = [Some(path.as_str()), from.as_deref()]
            .into_iter()
            .flatten()
            .map(|path| (path.to_string(), state.known.get(path).cloned(), state.has(path)))
            .collect();
        if let Some(from) = &from {
            state.take(from, now);
        }
        match action {
            Action::Remove => drop(state.take(&path, now)),
            _ => state.put(&path, entry.after.clone(), now),
        }

        if let (false, Some((hash, body))) = (at_once, new_text) {
            if action == Action::Edit && state.holds.is_some() && !marked(by) && !self.is_closed() {
                let run = Run {
                    entry: entry.clone(),
                    client: by.client.clone(),
                    body: Some(body),
                    written: true,
                    written_at: now,
                    last: now,
                };
                state.runs.insert(path, run);
            } else if state.waiting_bytes + body.len() > WAITING_BYTES || self.is_closed() {
                if let Err(error) = self.keep_in(&mut state, &hash, &body) {
                    self.troubled(&mut state, &error);
                }
            } else {
                let length = body.len();
                if state.waiting.insert(hash, body).is_none() {
                    state.waiting_bytes += length;
                }
                drop(state);
                self.wake();
            }
        }
        Ok(Token { entry: Some(entry), take_back: Some(TakeBack::Entry(was)), accepted: None })
    }

    fn has_thread(&self) -> bool {
        #[cfg(test)]
        if self.by_hand.load(Ordering::Relaxed) {
            return true;
        }
        unpoisoned(&self.asked).started
    }

    /// Makes a person's save part of the entry of the one before it. Only the
    /// process that holds the lock does: nobody else then writes such a line.
    fn join(
        &self,
        state: &mut State,
        path: &str,
        before: &Version,
        after: &Version,
        by: &By,
        now: i64,
    ) -> Option<Token> {
        let run = state.runs.get_mut(path)?;
        let same = by.actor.kind == ActorKind::Person
            && run.entry.actor.is(&by.actor)
            && run.client == by.client
            && !marked(by)
            && run.entry.after.as_ref() == Some(&before.hash)
            && (0..RUN_PAUSE_MS).contains(&(now - run.last))
            && now - run.entry.time < RUN_MS;
        let body = after.body.clone().filter(|_| same)?;
        let take_back = TakeBack::Joined {
            path: path.to_string(),
            before: Box::new(run.entry.clone()),
            body: run.body.replace(body),
            last: run.last,
        };
        run.entry.after = Some(after.hash.clone());
        run.entry.size = Some(after.size);
        run.entry.until = Some(now);
        run.entry.saves = Some(run.entry.saves.unwrap_or(1) + 1);
        run.written = false;
        run.last = now;
        state.put(path, Some(after.hash.clone()), now);
        Some(Token { entry: None, take_back: Some(take_back), accepted: None })
    }

    /// Writes a run down as it is now. Its text is no longer kept in memory then.
    pub fn write_run(&self, state: &mut State, path: &str, now: i64) {
        let Some(run) = state.runs.get_mut(path) else { return };
        let (entry, body, written) = (run.entry.clone(), run.body.take(), run.written);
        run.written_at = now;
        let result = match (&entry.after, &body) {
            (Some(hash), Some(body)) => self.keep_in(state, hash, body),
            _ => Ok(()),
        };
        let result = result.and_then(|()| if written { Ok(()) } else { self.write(state, &entry, false) });
        match result {
            Ok(()) => {
                if let Some(run) = state.runs.get_mut(path) {
                    run.written = true;
                }
            }
            Err(error) => {
                // Tried again in a minute.
                if let Some(run) = state.runs.get_mut(path) {
                    run.body = body;
                }
                self.troubled(state, &error);
            }
        }
    }

    /// Another change of the file comes, or none came for long.
    pub fn end_run(&self, state: &mut State, path: &str, now: i64) {
        if state.runs.contains_key(path) {
            self.write_run(state, path, now);
            state.runs.remove(path);
        }
    }

    pub fn failed(&self, token: Token) {
        let Some(take_back) = token.take_back else { return };
        let now = self.now();
        let mut state = self.state();
        match take_back {
            TakeBack::Joined { path, before, body, last } => {
                if let Some(run) = state.runs.get_mut(&path).filter(|run| run.entry.id == before.id) {
                    let hash = before.after.clone();
                    (run.entry, run.body, run.last, run.written) = (*before, body, last, false);
                    state.put(&path, hash, now);
                }
            }
            TakeBack::Entry(was) => {
                let Some(entry) = token.entry else { return };
                for (path, hash, there) in was {
                    if there { state.put(&path, hash, now) } else { drop(state.take(&path, now)) }
                }
                if state.runs.get(&entry.path).is_some_and(|run| run.entry.id == entry.id) {
                    state.runs.remove(&entry.path);
                }
                let void = Entry { void: true, ..entry };
                if let Err(error) = self.write(&mut state, &void, false) {
                    self.troubled(&mut state, &error);
                }
            }
        }
    }
}

/// Keeps the texts of a change from being erased with those of another file,
/// until its entry names them.
pub(super) struct InHand<'a> {
    recorder: &'a Recorder,
    hashes: Vec<String>,
}

impl InHand<'_> {
    pub fn new(recorder: &Recorder, hashes: Vec<String>) -> InHand<'_> {
        let mut state = recorder.state();
        for hash in &hashes {
            *state.in_hand.entry(hash.clone()).or_default() += 1;
        }
        InHand { recorder, hashes }
    }
}

impl Drop for InHand<'_> {
    fn drop(&mut self) {
        let mut state = self.recorder.state();
        for hash in &self.hashes {
            if let Some(count) = state.in_hand.get_mut(hash) {
                *count -= 1;
                if *count == 0 {
                    state.in_hand.remove(hash);
                }
            }
        }
    }
}

/// Whether a change says something of itself: which other it is about, or why it
/// was made. It is never joined, or that would count for the others too.
fn marked(by: &By) -> bool {
    !by.undoes.is_empty()
        || by.restores.is_some()
        || by.accepts.is_some()
        || by.why.is_some()
        || by.task.is_some()
        || by.actor.kind != ActorKind::Person
}

/// `.md`, `.base`, `.canvas`: the files whose text from before is always kept.
pub(super) fn is_text(path: &str) -> bool {
    let extension = Path::new(path).extension().and_then(|extension| extension.to_str()).unwrap_or("");
    ["md", "base", "canvas"].iter().any(|known| extension.eq_ignore_ascii_case(known))
}
