//! What changed without a server: seen by the watcher while one ran, and found
//! by comparing the folder with what was known of it when one starts.
//!
//! One process of a PC does this, the one that holds `watch.<device>.lock`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::files::{DAY_MS, at, is_hash, modified, month_of, private, temporary};
use super::pcs::{Doubted, Said};
use super::record::{RECENT_MS, Recorder, State, WAITING_BYTES, hash_of, is_text, unkept_for, unpoisoned};
use super::{Action, Entry, MAX_KEPT_BYTES, NoText, Version};
use crate::common::rules::{is_hidden, is_skipped};
use crate::common::util::random_hex;
use crate::common::{Actor, ActorKind};

/// How often the lock is given a new date, and how old one is that nobody holds.
const LOCK_RENEW_MS: i64 = 5_000;
const LOCK_STALE_MS: i64 = 15_000;
/// How often the known hashes are written down.
const KNOWN_WRITE_MS: i64 = 10 * 60 * 1000;
/// The first copy leaves out notes longer than this.
const FIRST_COPY_BYTES: u64 = 1024 * 1024;
/// How long a file that went waits for one that comes with the same bytes, and
/// how long an attachment has to be still before it is written down.
const HOLD_MS: i64 = 2_000;
/// A file that went waits longer while other changes keep coming, as in a big
/// folder that was moved, but no longer than this.
const HOLD_MOST_MS: i64 = 30_000;
/// Changes from outside this close together share a session.
const SESSION_MS: i64 = 5_000;
/// How long ago somebody else may have made what is seen now.
const OTHERS_MS: i64 = 60_000;
/// How much further back the logs are read than what is known was written down.
const OVERLAP_MS: i64 = 2 * 60_000;
/// For how long after a save the first copy goes slower, and how much.
const GIVE_WAY_MS: i64 = 1_000;
const GIVE_WAY: Duration = Duration::from_millis(5);
/// How often a long look through the folder makes room for the rest.
const BREATH_MS: i64 = 1_000;

/// What was at a path before a change from outside.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Was {
    Nothing,
    /// Something, but not what.
    Unknown,
    Hash(String),
}

/// A change from outside that is not written down yet, because of what may
/// still come: the same file under another name, or the rest of it.
#[derive(Debug)]
pub(super) struct Held {
    pub path: String,
    was: Was,
    after: Option<Version>,
    session: String,
    last: i64,
}

/// `known.<device>.json`: the hash of each note when that PC last looked, how
/// many days it keeps the history, and that it goes by the days of the others. A
/// program from before writes it without the last two. And while its clock is not
/// gone by, that.
#[derive(Serialize, Deserialize)]
struct Known<Files> {
    v: u32,
    time: i64,
    #[serde(default)]
    days: Option<Value>,
    #[serde(default)]
    keeps: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    doubted: Option<Value>,
    files: Files,
}

/// That file as it is to be, and how many came before it.
pub(super) struct KnownText {
    number: u64,
    text: Vec<u8>,
    /// What it said until now.
    was: Option<Said>,
}

pub(super) fn read_known<Files: DeserializeOwned>(file: &Path) -> Option<(Said, Files)> {
    let known: Known<Files> = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    Some((Said::read(known.time, known.days.as_ref(), known.keeps.as_ref(), known.doubted), known.files))
}

/// The files a PC knew, by their hash.
pub(super) fn files_known(file: &Path) -> Option<(Said, HashMap<String, String>)> {
    let (said, mut files) = read_known::<HashMap<String, String>>(file)?;
    files.retain(|_, hash| is_hash(hash));
    Some((said, files))
}

fn outsider() -> Actor {
    let (id, name) = ("outside".into(), "Outside SpaceLink".into());
    Actor { kind: ActorKind::Outside, id, name, via: None, device: None }
}

impl Recorder {
    /* -------------------------------------------------------------- *
     * The lock
     * -------------------------------------------------------------- */

    /// Holds on to the lock, or tries to get it.
    pub fn keep_watch_lock(&self, state: &mut State, now: i64) {
        if state.holds.is_some() {
            if (0..LOCK_RENEW_MS).contains(&(now - state.renewed)) || !self.still_holds(state) {
                return;
            }
            let renew = || OpenOptions::new().write(true).open(self.folder.lock_file())?.set_modified(at(now));
            match renew() {
                Ok(()) => state.renewed = now,
                Err(error) => self.troubled(state, &error),
            }
        } else if self.take_watch_lock(state, now) {
            // Another process recorded meanwhile.
            state.loaded = false;
            self.load(state);
        }
    }

    fn take_watch_lock(&self, state: &mut State, now: i64) -> bool {
        let file = self.folder.lock_file();
        let id = random_hex(8);
        let make = || -> io::Result<()> {
            self.folder.ready()?;
            let mut made = private(OpenOptions::new().write(true).create_new(true)).open(&file)?;
            made.write_all(id.as_bytes())?;
            // By the clock of this PC: a network drive may have another.
            made.set_modified(at(now))
        };
        let mut made = make();
        if made.as_ref().is_err_and(|error| error.kind() == io::ErrorKind::AlreadyExists) {
            let is_stale = |file: &Path| modified(file).is_some_and(|at| (now - at).abs() > LOCK_STALE_MS);
            if !is_stale(&file) {
                return false;
            }
            // Whoever held it was killed. Moved aside first, so that of two that
            // see this only one takes it away.
            let aside = temporary(&self.folder.history);
            if fs::rename(&file, &aside).is_err() {
                return false;
            }
            if !is_stale(&aside) {
                let _ = fs::rename(&aside, &file);
                return false;
            }
            let _ = fs::remove_file(&aside);
            made = make();
        }
        match made {
            Ok(()) => {
                state.holds = Some(id);
                state.renewed = now;
                self.well(state);
                true
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
            Err(error) => {
                self.troubled(state, &error);
                false
            }
        }
    }

    /// Whether the lock is still this process's. After a laptop slept, another
    /// may have taken it for abandoned.
    fn still_holds(&self, state: &mut State) -> bool {
        let Some(id) = &state.holds else { return false };
        if fs::read_to_string(self.folder.lock_file()).is_ok_and(|text| text.trim() == id) {
            return true;
        }
        let now = self.now();
        state.holds = None;
        let open: Vec<String> = state.runs.keys().cloned().collect();
        open.iter().for_each(|path| self.end_run(state, path, now));
        state.held.clear();
        false
    }

    pub fn give_watch_lock(&self, state: &mut State) {
        if self.still_holds(state) {
            let _ = fs::remove_file(self.folder.lock_file());
        }
        state.holds = None;
    }

    /* -------------------------------------------------------------- *
     * What is known
     * -------------------------------------------------------------- */

    /// Reads what was known of the folder: the hashes as they were last written
    /// down, and what the logs of this PC say since.
    pub fn load(&self, state: &mut State) {
        if state.loaded {
            return;
        }
        state.loaded = true;
        let now = self.now();
        if self.record_outside && !self.is_closed() && state.holds.is_none() {
            self.take_watch_lock(state, now);
        }
        state.known_written = now;
        let known =
            if self.folder.is_there() { files_known(&self.folder.known_file(&self.folder.device)) } else { None };
        state.baseline = known.is_some();
        state.known_said = known.as_ref().map(|(said, _)| *said);
        let Some((said, files)) = known else { return };
        if state.seen_at.is_none() {
            state.seen_at = Some(said.doubted.map_or(said.time, |doubted| doubted.seen));
            state.doubted_since = said.doubted.map(|doubted| doubted.since);
        }
        // Of the files that are no notes nothing is written down.
        state.known.retain(|path, _| !is_text(path));
        state.known.extend(files);
        state.known_changed = said.days != Some(self.options.days) || !said.keeps;
        // What it says twice harms nothing: the last line about a file counts.
        let since = said.time.min(now) - OVERLAP_MS;
        let mut logs = unpoisoned(&self.logs);
        if let Err(error) = logs.refresh(&self.folder, &month_of(since - DAY_MS)) {
            return self.troubled(state, &error);
        }
        logs.fresh.clear();
        state.known_by.clear();
        for entry in logs.of_this_pc().filter(|entry| !entry.void && entry.until.unwrap_or(entry.time) >= since) {
            // Longer ago than the look through the folder that comes next.
            state.learn(entry, 0);
            state.known_by.insert(entry.id.clone());
        }
    }

    /// Takes in what other processes of this PC wrote since the last look.
    fn hear_others(&self, state: &mut State) -> io::Result<()> {
        let now = self.now();
        let fresh = {
            let mut logs = unpoisoned(&self.logs);
            logs.refresh(&self.folder, &month_of(now - DAY_MS))?;
            std::mem::take(&mut logs.fresh)
        };
        for entry in fresh {
            if !state.mine.contains(&entry.id) {
                state.learn(&entry, now);
            }
        }
        Ok(())
    }

    /// Whether the logs say already what is there. In a synced folder another PC
    /// did it, and its log came before the file.
    fn is_told(&self, state: &State, path: &str, after: Option<&Version>) -> bool {
        let hash = after.and_then(hash_of);
        let logs = unpoisoned(&self.logs);
        let since = self.now() - OTHERS_MS;
        (after.is_none() || hash.is_some())
            && (logs.says(path, hash.as_deref())
                || logs.made_since(path, hash.as_deref(), since, &[&state.mine, &state.known_by]))
    }

    /// Whether a person may be typing into a file through the process that looks
    /// after the folder. The log is up to a minute behind what they type, so what
    /// is there now need not come from outside; and if it does, that one sees it.
    fn others_type(&self, state: &State, path: &str, now: i64) -> bool {
        state.holds.is_none()
            && unpoisoned(&self.logs).may_be_typed_in(path, now)
            && modified(&self.folder.lock_file()).is_some_and(|at| (now - at).abs() <= LOCK_STALE_MS)
    }

    /// The known hashes as they are to be written down, so that the next start
    /// finds what changed. `None` when it is not time yet.
    pub fn known_to_write(&self, state: &mut State, now: i64, at_once: bool) -> Option<KnownText> {
        let due = at_once || !(0..KNOWN_WRITE_MS).contains(&(now - state.known_written));
        if !due || !state.baseline || !state.known_changed || !self.still_holds(state) {
            return None;
        }
        // The log must not be behind what this file says, or what lies between
        // the two would never be found missing.
        let open: Vec<String> = state.runs.keys().cloned().collect();
        open.iter().for_each(|path| self.write_run(state, path, now));
        // Or the next start would take a clock that is ahead for right.
        state.is_clock_right(now);
        let doubted = state.seen_at.zip(state.doubted_since).map(|(seen, since)| Doubted { seen, since });
        let mut files: BTreeMap<&str, &str> = state
            .known
            .iter()
            .filter(|(path, _)| is_text(path))
            .map(|(path, hash)| (path.as_str(), hash.as_str()))
            .collect();
        for held in state.held.iter().filter(|held| is_text(&held.path)) {
            match &held.was {
                Was::Hash(hash) => drop(files.insert(&held.path, hash)),
                _ => drop(files.remove(held.path.as_str())),
            }
        }
        let days = self.options.days;
        let known = Known {
            v: 1,
            time: now,
            days: Some(days.into()),
            keeps: Some(1.into()),
            doubted: doubted.and_then(|doubted| serde_json::to_value(doubted).ok()),
            files,
        };
        let text = serde_json::to_vec(&known).ok()?;
        state.known_written = now;
        state.known_changed = false;
        state.known_number += 1;
        let was = state.known_said.replace(Said { time: now, days: Some(days), keeps: true, doubted });
        Some(KnownText { number: state.known_number, text, was })
    }

    /// Writes them, which takes a while in a big folder: nobody's save waits for it.
    pub fn write_known(&self, known: Option<KnownText>) {
        let Some(KnownText { number, text, was }) = known else { return };
        let mut last = unpoisoned(&self.known_on_disk);
        // First from when on all is there: once this is written, nothing tells any
        // more that a program from before was here.
        let written = self.note_since(was).and_then(|()| {
            // A newer one was faster.
            if number < *last {
                return Ok(());
            }
            self.folder.replace(&self.folder.known_file(&self.folder.device), &text)
        });
        match written {
            Ok(()) => *last = number.max(*last),
            Err(error) => {
                let mut state = self.state();
                (state.known_changed, state.known_said) = (true, was);
                self.troubled(&mut state, &error);
            }
        }
    }

    /* -------------------------------------------------------------- *
     * While it runs
     * -------------------------------------------------------------- */

    pub fn outside(&self, path: &str, after: Option<Version>) {
        let mut found = Vec::new();
        {
            let mut state = self.state();
            self.load(&mut state);
            if self.is_closed() || !self.still_holds(&mut state) {
                return;
            }
            let now = self.now();
            if let Err(error) = self.see(&mut state, path, after, now, &mut found) {
                self.troubled(&mut state, &error);
            }
        }
        self.announce(found);
    }

    fn see(
        &self,
        state: &mut State,
        path: &str,
        after: Option<Version>,
        now: i64,
        found: &mut Vec<Entry>,
    ) -> io::Result<()> {
        let hash = after.as_ref().and_then(hash_of);
        // One being copied in is written down once, when it is whole. So is a note
        // that is empty: most programs empty a file, and then write it.
        let waits = !is_text(path) || after.as_ref().is_some_and(|after| after.size == 0);
        if let Some(held) = state.held.iter_mut().find(|held| held.path == path) {
            let there = after.is_some();
            held.last = now;
            held.after = after;
            state.outside.1 = now;
            state.set(path, there, hash, now);
            if there && !waits {
                self.settle(state, now, Some(path), found);
            }
            return Ok(());
        }
        let nothing_new = |state: &State| match &after {
            Some(_) => hash.is_some() && state.known.get(path) == hash.as_ref(),
            None => state.knows_all_like(path) && !state.has(path),
        };
        if nothing_new(state) {
            return Ok(());
        }
        self.hear_others(state)?;
        if nothing_new(state) {
            return Ok(());
        }
        if self.is_told(state, path, after.as_ref()) {
            state.set(path, after.is_some(), hash, now);
            return Ok(());
        }

        self.end_run(state, path, now);
        let session = state.outside_session(now);
        let was = match state.known.get(path) {
            Some(hash) => Was::Hash(hash.clone()),
            // Before the folder was looked through, a file nobody knows may be old.
            None if state.seen.contains(path) || !state.knows_all_like(path) => Was::Unknown,
            None => Was::Nothing,
        };
        let is_new = !state.has(path);
        let Some(version) = after else {
            state.take(path, now);
            state.held.push(Held { path: path.to_string(), was, after: None, session, last: now });
            return Ok(());
        };
        state.put(path, hash.clone(), now);
        if let (Some(hash), true) = (&hash, is_new)
            && let Some(from) = state.take_moved(hash, path)
        {
            let id = state.ids.next(now);
            return self.write_moved(state, &from, path, hash, id, session, false, found);
        }
        if !waits {
            let id = state.ids.next(now);
            return self.write_outside(state, path, was, Some(version), id, session, false, found);
        }
        state.held.push(Held { path: path.to_string(), was, after: Some(version), session, last: now });
        let in_memory =
            |held: &Held| held.after.as_ref().and_then(|after| after.body.as_ref()).map_or(0, |body| body.len());
        while state.held.iter().map(in_memory).sum::<usize>() > WAITING_BYTES {
            let Some(oldest) = state.held.iter().find(|held| in_memory(held) > 0).map(|held| held.path.clone()) else {
                break;
            };
            self.settle(state, now, Some(&oldest), found);
        }
        Ok(())
    }

    /// Writes down what waited long enough, or all there is of one file.
    pub fn settle(&self, state: &mut State, now: i64, only: Option<&str>, found: &mut Vec<Entry>) {
        let last = state.outside.1;
        let due = |held: &mut Held| match only {
            Some(path) => held.path == path,
            None if held.after.is_some() => now - held.last >= HOLD_MS,
            None => now - held.last.max(last) >= HOLD_MS || now - held.last >= HOLD_MOST_MS,
        };
        let ready: Vec<Held> = state.held.extract_if(.., due).collect();
        if ready.is_empty() {
            return;
        }
        // The log of another PC may have come after its file.
        let heard = self.hear_others(state).is_ok();
        for Held { path, was, after, session, .. } in ready {
            if heard && self.is_told(state, &path, after.as_ref()) {
                continue;
            }
            let id = state.ids.next(now.min(self.now()));
            if let Err(error) = self.write_outside(state, &path, was, after, id, session, false, found) {
                self.troubled(state, &error);
            }
        }
    }

    /// Writes down one change from outside. What is known stays as it was when
    /// that fails, so that the next look finds it.
    #[allow(clippy::too_many_arguments)]
    fn write_outside(
        &self,
        state: &mut State,
        path: &str,
        was: Was,
        after: Option<Version>,
        id: (String, i64),
        session: String,
        late: bool,
        found: &mut Vec<Entry>,
    ) -> io::Result<()> {
        let written = self.write_change(state, path, was.clone(), after, id, session, late, found);
        if written.is_err() {
            let hash = if let Was::Hash(hash) = &was { Some(hash.clone()) } else { None };
            state.set(path, was != Was::Nothing, hash, self.now());
        }
        written
    }

    #[allow(clippy::too_many_arguments)]
    fn write_change(
        &self,
        state: &mut State,
        path: &str,
        was: Was,
        after: Option<Version>,
        id: (String, i64),
        session: String,
        late: bool,
        found: &mut Vec<Entry>,
    ) -> io::Result<()> {
        let action = match (&was, &after) {
            (Was::Nothing, None) => return Ok(()),
            (Was::Hash(was), Some(after)) if *was == after.hash => return Ok(()),
            (_, None) => Action::Remove,
            (Was::Nothing, Some(_)) => Action::Create,
            (_, Some(_)) => Action::Edit,
        };
        self.folder.ready()?;
        let mut entry = Entry::plain(id, action, path, outsider());
        entry.no_before = match &was {
            Was::Unknown => Some(NoText::Unknown),
            Was::Hash(hash) if !self.has_text(state, hash) => Some(NoText::Unknown),
            _ => None,
        };
        if let Was::Hash(hash) = was {
            entry.before = Some(hash);
        }
        if let Some(version) = &after {
            entry.after = hash_of(version);
            entry.size = Some(version.size);
            entry.no_after = match &version.body {
                None => unkept_for(version),
                Some(body) => match self.keep_in(state, &version.hash, body) {
                    Ok(()) => None,
                    Err(error) => {
                        self.troubled(state, &error);
                        Some(NoText::Unknown)
                    }
                },
            };
        }
        entry.session = Some(session);
        entry.late = late;
        self.write(state, &entry, false)?;
        found.push(entry);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn write_moved(
        &self,
        state: &mut State,
        from: &str,
        path: &str,
        hash: &str,
        id: (String, i64),
        session: String,
        late: bool,
        found: &mut Vec<Entry>,
    ) -> io::Result<()> {
        let mut entry = Entry::plain(id, Action::Rename, path, outsider());
        entry.from = Some(from.to_string());
        entry.after = Some(hash.to_string());
        entry.session = Some(session);
        entry.late = late;
        if let Err(error) = self.write(state, &entry, false) {
            let now = self.now();
            state.take(path, now);
            state.put(from, Some(hash.to_string()), now);
            return Err(error);
        }
        found.push(entry);
        Ok(())
    }

    /// A change is about to be made of a file that is not as it was known:
    /// somebody changed it, and no server saw that. Written down first, so that
    /// it does not count as part of this change. `there` is what is at `path`.
    pub fn find_late(
        &self,
        state: &mut State,
        path: &str,
        there: Option<&Version>,
        read: bool,
        now: i64,
        late: &mut Vec<Entry>,
    ) -> io::Result<()> {
        let held = state.held.iter().position(|held| held.path == path).map(|index| state.held.remove(index));
        let as_known = |state: &State| match (state.known.get(path), there) {
            (None, _) => true,
            (Some(known), Some(there)) => there.hash.is_empty() || *known == there.hash,
            (Some(_), None) => false,
        };
        // One that was seen, and only waited to be written down.
        let is_late = held.is_none();
        let (was, id, session) = match held {
            Some(held) => (held.was, state.ids.next(now), held.session),
            None => {
                if as_known(state) {
                    return Ok(());
                }
                self.hear_others(state)?;
                if as_known(state) {
                    return Ok(());
                }
                if self.is_told(state, path, there) || self.others_type(state, path, now) {
                    state.set(path, there.is_some(), there.and_then(hash_of), now);
                    return Ok(());
                }
                let Some(known) = state.known.get(path).cloned() else { return Ok(()) };
                (Was::Hash(known), state.ids.next(now), state.outside_session(now))
            }
        };
        state.set(path, there.is_some(), there.and_then(hash_of), now);
        let mut after = there.cloned();
        if let (true, Some(version)) = (read, &mut after) {
            version.body = self.folder.present(path, &version.hash);
        }
        self.write_outside(state, path, was, after, id, session, is_late, late)
    }

    /* -------------------------------------------------------------- *
     * When it starts
     * -------------------------------------------------------------- */

    /// Compares the folder with what was known of it. The first time ever it
    /// copies the notes instead, so that what comes next has a text from before.
    pub fn catch_up(&self, replaced: bool) {
        let first = {
            let mut state = self.state();
            if replaced {
                state.start_over();
                unpoisoned(&self.logs).clear();
                unpoisoned(&self.others).clear();
            }
            state.watched = true;
            if !state.baseline {
                state.loaded = false;
            }
            self.load(&mut state);
            if self.is_closed() || !self.still_holds(&mut state) {
                // Whoever holds it compares. This one does when it gets it.
                return;
            }
            state.comparing = true;
            !state.baseline
        };
        let done = self.compare(first);
        let known = {
            let mut state = self.state();
            state.comparing = false;
            if !done || self.is_closed() {
                return;
            }
            state.baseline = true;
            state.known_changed = true;
            self.known_to_write(&mut state, self.now(), true)
        };
        self.write_known(known);
    }

    /// Whether the look through the folder may go on. The lock is held on to
    /// meanwhile, and what else is due is done.
    fn may_go_on(&self, breath: &mut i64) -> bool {
        if !(0..BREATH_MS).contains(&(self.now() - *breath)) {
            self.keep_house();
            *breath = self.now();
        }
        !self.is_closed() && self.state().holds.is_some()
    }

    /// Copies slower while somebody saves. A save waits until it is on the disk,
    /// and the disk then writes out everything copied until then, too.
    fn give_way(&self) {
        let since = self.now() - self.state().busy_at;
        if (0..GIVE_WAY_MS).contains(&since) {
            std::thread::sleep(GIVE_WAY);
        }
    }

    /// False when it could not be done to the end.
    fn compare(&self, first: bool) -> bool {
        // A file that changed here since then is known better than it is seen.
        let began = self.now() - RECENT_MS;
        let mut breath = self.now();
        // A folder that cannot be read is not one without notes.
        let Some(Walked { files, unread }) = walk(&self.root) else { return false };
        // What went, by its hash, for what may have come instead.
        let mut gone: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut guard = self.state();
            let state = &mut *guard;
            let recent = &state.recent;
            let is_recent = |path: &str| recent.get(path).is_some_and(|at| *at >= began);
            // An attachment may have changed unseen, and nothing tells.
            state.known.retain(|path, _| is_text(path) || is_recent(path));
            let known = &state.known;
            state.seen.retain(|path| files.contains(path) || is_recent(path));
            state.seen.extend(files.iter().filter(|path| !known.contains_key(*path) && !is_recent(path)).cloned());
            for (path, hash) in known.iter().filter(|(path, _)| !first && is_text(path)) {
                let is_hidden = unread.iter().any(|folder| path.starts_with(folder.as_str()));
                if !files.contains(path) && !is_recent(path) && !is_hidden {
                    gone.entry(hash.clone()).or_default().push(path.clone());
                }
            }
            state.complete = unread.is_empty();
        }

        let mut copy = first;
        for path in files.iter().filter(|path| is_text(path)) {
            if !self.may_go_on(&mut breath) {
                return false;
            }
            // Gone again, or not to be read: that is for the watcher to tell.
            let Ok(version) = read_version(&self.root.join(path)) else { continue };
            if copy {
                self.give_way();
            }
            if copy
                && version.size <= FIRST_COPY_BYTES
                && let Some(body) = &version.body
                && let Err(error) = self.folder.ready().and_then(|()| self.keep(&version.hash, body, false))
            {
                self.troubled(&mut self.state(), &error);
                copy = false;
            }
            let hash = version.hash.clone();
            let mut state = self.state();
            if state.recent.get(path).is_some_and(|at| *at >= began) || state.known.get(path) == Some(&hash) {
                continue;
            }
            let known = state.known.get(path).cloned();
            let written = self.find(&mut state, path, known, Some(version), first, &mut gone);
            if let Err(error) = written {
                self.troubled(&mut state, &error);
            }
        }

        let mut gone: Vec<(String, String)> = gone
            .into_iter()
            .flat_map(|(hash, paths)| paths.into_iter().map(move |path| (path, hash.clone())))
            .collect();
        gone.sort();
        for (path, hash) in gone {
            if !self.may_go_on(&mut breath) {
                return false;
            }
            let mut state = self.state();
            let there = fs::symlink_metadata(self.root.join(&path));
            let is_gone = there.is_err_and(|error| {
                matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) && self.root.is_dir()
            });
            if !is_gone || state.recent.get(&path).is_some_and(|at| *at >= began) {
                continue;
            }
            let written = self.find(&mut state, &path, Some(hash), None, false, &mut HashMap::new());
            if let Err(error) = written {
                self.troubled(&mut state, &error);
            }
        }
        true
    }

    /// Writes down that a file is not as it was known, unless that is told already.
    fn find(
        &self,
        state: &mut State,
        path: &str,
        known: Option<String>,
        after: Option<Version>,
        first: bool,
        gone: &mut HashMap<String, Vec<String>>,
    ) -> io::Result<()> {
        let now = self.now();
        let hash = after.as_ref().and_then(hash_of);
        if let (true, None, Some(hash)) = (first, &known, &hash) {
            state.seen.remove(path);
            state.known.insert(path.to_string(), hash.clone());
            return Ok(());
        }
        state.set(path, after.is_some(), hash.clone(), now);
        if self.is_told(state, path, after.as_ref()) {
            return Ok(());
        }
        let session = state.outside_session(now);
        let id = state.ids.next(now);
        let mut quiet = Vec::new();
        if let (None, Some(hash)) = (&known, &hash)
            && let Some(from) = take_from(gone, hash, path)
        {
            state.take(&from, now);
            return self.write_moved(state, &from, path, hash, id, session, true, &mut quiet);
        }
        let was = known.map_or(Was::Nothing, Was::Hash);
        self.write_outside(state, path, was, after, id, session, true, &mut quiet)
    }
}

impl State {
    /// Another folder is there now, and nothing that is remembered is of it.
    fn start_over(&mut self) {
        let mine = std::mem::take(&mut self.mine);
        let ids = std::mem::take(&mut self.ids);
        *self = State { mine, ids, known_number: self.known_number, ..State::default() };
    }

    /// What is at `path` now, if anything is.
    fn set(&mut self, path: &str, there: bool, hash: Option<String>, now: i64) {
        if there { self.put(path, hash, now) } else { drop(self.take(path, now)) }
    }

    /// Takes in what an entry says is there now.
    fn learn(&mut self, entry: &Entry, at: i64) {
        let now = entry.after.clone().filter(|hash| is_hash(hash));
        match entry.action {
            Action::Forget => {}
            // Written again because it did not happen. Only what is still as it said is put back.
            _ if entry.void => {
                if self.known.get(&entry.path).cloned() != now {
                    return;
                }
                match (&entry.from, &entry.before) {
                    (Some(from), _) => {
                        self.take(&entry.path, at);
                        self.put(from, now, at);
                    }
                    (None, Some(before)) => self.put(&entry.path, Some(before.clone()), at),
                    (None, None) => drop(self.take(&entry.path, at)),
                }
            }
            Action::Remove => drop(self.take(&entry.path, at)),
            Action::Create | Action::Edit => self.put(&entry.path, now, at),
            Action::Rename => {
                let moved = entry.from.as_ref().and_then(|from| self.take(from, at));
                self.put(&entry.path, now.or(moved), at);
            }
        }
    }

    /// The session of a change from outside: a `git checkout`, or a folder that
    /// is being synced, is one.
    fn outside_session(&mut self, now: i64) -> String {
        let (session, last) = &mut self.outside;
        if session.is_empty() || !(0..SESSION_MS).contains(&(now - *last)) {
            *session = format!("out-{}", random_hex(4));
        }
        *last = now;
        session.clone()
    }

    /// The file that went a moment ago and held this, if there is one: `path` is it.
    fn take_moved(&mut self, hash: &str, path: &str) -> Option<String> {
        let fits = |held: &Held| held.after.is_none() && matches!(&held.was, Was::Hash(was) if was == hash);
        let same_name = |held: &Held| name_of(&held.path) == name_of(path);
        let index = self
            .held
            .iter()
            .position(|held| fits(held) && same_name(held))
            .or_else(|| self.held.iter().position(fits))?;
        Some(self.held.remove(index).path)
    }
}

fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The same for what is found gone when it starts.
fn take_from(gone: &mut HashMap<String, Vec<String>>, hash: &str, path: &str) -> Option<String> {
    let paths = gone.get_mut(hash)?;
    if paths.is_empty() {
        return None;
    }
    let index = paths.iter().position(|from| name_of(from) == name_of(path)).unwrap_or(0);
    Some(paths.swap_remove(index))
}

struct Walked {
    files: BTreeSet<String>,
    /// Folders that could not be read, each with a `/` at its end.
    unread: Vec<String>,
}

/// The files of the vault, by the rules of its listing. `None` when the folder
/// itself cannot be read.
fn walk(root: &Path) -> Option<Walked> {
    let mut walked = Walked { files: BTreeSet::new(), unread: Vec::new() };
    let mut pending = vec![(fs::read_dir(root).ok()?, String::new())];
    while let Some((contents, prefix)) = pending.pop() {
        for item in contents {
            let Ok(item) = item else {
                if prefix.is_empty() {
                    return None;
                }
                walked.unread.push(prefix.clone());
                break;
            };
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            if is_hidden(name) || is_skipped(name, prefix.is_empty()) {
                continue;
            }
            let path = format!("{prefix}{name}");
            match item.file_type() {
                Ok(kind) if kind.is_dir() => {
                    let folder = format!("{path}/");
                    match fs::read_dir(item.path()) {
                        Ok(contents) => pending.push((contents, folder)),
                        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                        Err(_) => walked.unread.push(folder),
                    }
                }
                Ok(kind) if kind.is_file() => drop(walked.files.insert(path)),
                Ok(_) => {}
                // Something is there, whatever it is.
                Err(_) => walked.unread.push(path),
            }
        }
    }
    Some(walked)
}

fn read_version(file: &Path) -> io::Result<Version> {
    let mut open = File::open(file)?;
    let mut hasher = Sha256::new();
    let mut body = Vec::new();
    let mut size = 0;
    let mut chunk = vec![0; 64 * 1024];
    loop {
        let length = match open.read(&mut chunk) {
            Ok(0) => break,
            Ok(length) => length,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        hasher.update(&chunk[..length]);
        size += length as u64;
        if size <= MAX_KEPT_BYTES { body.extend_from_slice(&chunk[..length]) } else { body = Vec::new() }
    }
    let body = (size <= MAX_KEPT_BYTES).then(|| body.into());
    Ok(Version { hash: hex::encode(hasher.finalize()), body, size })
}
