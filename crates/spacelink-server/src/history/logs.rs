//! Reading the logs of every PC, and what is listed of them.
//!
//! What was read stays in memory, and only what was appended since is read
//! again. Months are read from the newest back, as far as is asked for.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use super::files::{DAY_MS, Folder, month_of, span_of, time_of};
use super::record::{RUN_PAUSE_MS, RUN_WRITE_MS, Recorder, refused, unpoisoned};
use super::sweep::Erased;
use super::{Action, Entry, KeptText, Listed, Page, Query, Side};
use crate::accounts::errno_name;
use crate::common::{ActorKind, VaultError};

/// Another actor's entry with the same texts this close to one from outside is
/// the same change: in a synced folder it came as a file first, and then as a line.
const SAME_CHANGE_MS: i64 = DAY_MS;

#[derive(Default)]
pub(super) struct Logs {
    /// How far each file was read, by its name.
    read: HashMap<String, u64>,
    /// Every month from this one on was read.
    from: Option<String>,
    /// By id, and whether this PC wrote it. The last line of an id wins.
    lines: BTreeMap<String, (Arc<Entry>, bool)>,
    /// The entries of everybody but `outside`, by what they made of which file.
    made: HashMap<Change, Vec<String>>,
    /// The newest entry about each file, also the one that took it away from there.
    last: HashMap<String, String>,
    /// The last line that erased the history of a name.
    erased: HashMap<String, Arc<Entry>>,
    /// What was appended to the logs of this PC since somebody last took this.
    pub fresh: Vec<Arc<Entry>>,
}

/// A change by its file and texts, whoever made it.
type Change = (String, Option<String>, Option<String>);

fn change_of(entry: &Entry) -> Change {
    (entry.path.clone(), entry.before.clone(), entry.after.clone())
}

/// Whether an entry says that `path` holds this from then on, or nothing.
fn makes(entry: &Entry, path: &str, hash: Option<&str>) -> bool {
    match entry.action {
        Action::Forget => false,
        Action::Remove => hash.is_none() && entry.path == path,
        _ if entry.path == path => hash.is_some() && entry.after.as_deref() == hash,
        _ => hash.is_none() && entry.from.as_deref() == Some(path),
    }
}

/// A log of the folder: its file, the month and the PC.
pub(super) struct LogFile {
    pub file: PathBuf,
    pub name: String,
    pub month: String,
    pub device: String,
    size: u64,
}

/// The logs that are there. What a sync program calls a copy in conflict is none.
pub(super) fn log_files(folder: &Folder) -> io::Result<Vec<LogFile>> {
    let contents = match fs::read_dir(&folder.history) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        contents => contents?,
    };
    let logs = contents
        .filter_map(|item| {
            let item = item.ok()?;
            let name = item.file_name().into_string().ok()?;
            let (month, device) = name.strip_suffix(".ndjson")?.split_once('.')?;
            span_of(month)?;
            if device.len() != 8 || !device.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
                return None;
            }
            let (month, device) = (month.to_string(), device.to_string());
            // On Windows the size of a file that is written to is asked of the file itself.
            let info = fs::symlink_metadata(item.path()).ok().filter(|info| info.is_file())?;
            Some(LogFile { file: item.path(), name, month, device, size: info.len() })
        })
        .collect();
    Ok(logs)
}

/// An entry as a line of a log has it, or `None` for a line that is none.
pub(super) fn entry_of(line: &[u8]) -> Option<Entry> {
    let entry: Entry = serde_json::from_slice(line).ok()?;
    time_of(&entry.id).is_some().then_some(entry)
}

impl Logs {
    pub fn clear(&mut self) {
        *self = Logs::default();
    }

    /// Reads what was appended, and whole months back to `month`. Gives the
    /// newest month that is there and was not read.
    pub fn refresh(&mut self, folder: &Folder, month: &str) -> io::Result<Option<String>> {
        let mut files = log_files(folder)?;
        let size_of: HashMap<&str, u64> = files.iter().map(|log| (log.name.as_str(), log.size)).collect();
        // The sweep of some process rewrote one, or took it away.
        let rewritten = self.read.iter().any(|(name, at)| size_of.get(name.as_str()).is_none_or(|size| size < at));
        let before = self.from.take();
        if rewritten {
            self.clear();
        }
        let from = before.as_deref().map_or(month, |before| before.min(month)).to_string();
        files.sort_by(|a, b| (&a.month, &a.device).cmp(&(&b.month, &b.device)));
        let mut older = None;
        for log in &files {
            if log.month < from {
                older = Some(log.month.clone());
                continue;
            }
            // A month that is only now looked back to holds no news.
            let is_news = !rewritten && before.as_ref().is_some_and(|before| log.month >= *before);
            if let Err(error) = self.read_on(log, log.device == folder.device, is_news) {
                // From the start the next time.
                self.clear();
                return Err(error);
            }
        }
        self.from = Some(from);
        Ok(older)
    }

    fn read_on(&mut self, log: &LogFile, of_this_pc: bool, is_news: bool) -> io::Result<()> {
        let at = self.read.get(&log.name).copied().unwrap_or(0);
        if log.size <= at {
            self.read.insert(log.name.clone(), at);
            return Ok(());
        }
        let mut file = match File::open(&log.file) {
            // The sweep of its PC was faster.
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            file => file?,
        };
        file.seek(SeekFrom::Start(at))?;
        let mut bytes = Vec::with_capacity((log.size - at) as usize);
        file.read_to_end(&mut bytes)?;
        // What has no line break yet may still be being written.
        let whole = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |last| last + 1);
        for line in bytes[..whole].split(|&b| b == b'\n').filter(|line| !line.is_empty()) {
            let Some(entry) = entry_of(line) else { continue };
            let entry = Arc::new(entry);
            if entry.actor.kind != ActorKind::Outside && entry.action != Action::Forget {
                let made = self.made.entry(change_of(&entry)).or_default();
                if made.last() != Some(&entry.id) {
                    made.push(entry.id.clone());
                }
            }
            if entry.action == Action::Forget {
                for name in entry.names.iter().chain([&entry.path]) {
                    if self.erased.get(name).is_none_or(|last| last.id < entry.id) {
                        self.erased.insert(name.clone(), Arc::clone(&entry));
                    }
                }
            }
            for path in [Some(&entry.path), entry.from.as_ref()].into_iter().flatten() {
                match self.last.get_mut(path) {
                    Some(last) if entry.void => {
                        if *last == entry.id {
                            self.last.remove(path);
                        }
                    }
                    Some(last) if *last > entry.id => {}
                    Some(last) => last.clone_from(&entry.id),
                    None if entry.void => {}
                    None => drop(self.last.insert(path.clone(), entry.id.clone())),
                }
            }
            if of_this_pc && is_news {
                self.fresh.push(Arc::clone(&entry));
            }
            self.lines.insert(entry.id.clone(), (entry, of_this_pc));
        }
        self.read.insert(log.name.clone(), at + whole as u64);
        Ok(())
    }

    /// The entries this PC wrote, oldest first.
    pub fn of_this_pc(&self) -> impl Iterator<Item = &Entry> {
        self.lines.values().filter(|(_, of_this_pc)| *of_this_pc).map(|(entry, _)| entry.as_ref())
    }

    /// Whether the newest entry about a file says already that it holds this, or
    /// is gone. Another process or PC may have written that down.
    pub fn says(&self, path: &str, hash: Option<&str>) -> bool {
        let last = self.last.get(path).and_then(|id| self.lines.get(id));
        last.is_some_and(|(entry, _)| makes(entry, path, hash))
    }

    /// Whether somebody made it so since then. Who writes its next entry before
    /// its next text is there is ahead of the file, so the newest is not enough.
    /// The entries in `but` do not count: this server knows of them.
    pub fn made_since(&self, path: &str, hash: Option<&str>, since: i64, but: &[&HashSet<String>]) -> bool {
        // An entry of joined saves is up to an hour older than the last of them.
        let began = since - 61 * 60_000;
        let lines = self.lines.iter().rev().take_while(|(id, _)| time_of(id).is_some_and(|at| at >= began));
        lines.into_iter().any(|(id, (entry, _))| {
            entry.until.unwrap_or(entry.time) >= since
                && entry.actor.kind != ActorKind::Outside
                && !entry.void
                && makes(entry, path, hash)
                && !but.iter().any(|ids| ids.contains(id))
        })
    }

    /// Whether an entry made since then names this text.
    pub fn names_since(&self, hash: &str, since: i64) -> bool {
        // One of joined saves is up to an hour older than the last of them.
        let began = since - DAY_MS;
        let lines = self.lines.values().rev().take_while(|(entry, _)| time_of(&entry.id).is_some_and(|at| at >= began));
        lines.into_iter().any(|(entry, _)| texts_of(entry).any(|of| of == hash))
    }

    /// Whether an entry that was not erased names this text. Those since the
    /// erasing began are looked at, and a day before it: what is older was
    /// counted already, and another process may be a little behind.
    pub fn names_beside(&self, hash: &str, erased: &Erased) -> bool {
        let of_it = |path: &String| erased.names.contains(path);
        let since = time_of(&erased.id).unwrap_or(0) - DAY_MS;
        let lines = self.lines.values().rev().take_while(|(entry, _)| time_of(&entry.id).is_some_and(|at| at >= since));
        lines.into_iter().any(|(entry, _)| {
            let is_erased = entry.id < erased.id && (of_it(&entry.path) || entry.from.as_ref().is_some_and(of_it));
            !is_erased && texts_of(entry).any(|of| of == hash)
        })
    }

    /// The last line that erased the history of one of these names since
    /// something with this id was written down.
    pub fn erased_by(&self, id: &str, names: &[&str]) -> Option<&Entry> {
        let since = names.iter().filter_map(|name| self.erased.get(*name)).filter(|entry| entry.id.as_str() > id);
        since.max_by_key(|entry| entry.time).map(|entry| &**entry)
    }

    /// Whether a person may still be typing into a file: joined saves go on
    /// growing for a while, and their line is written once a minute.
    pub fn may_be_typed_in(&self, path: &str, now: i64) -> bool {
        self.last.get(path).and_then(|id| self.lines.get(id)).is_some_and(|(last, _)| {
            last.action == Action::Edit
                && last.actor.kind == ActorKind::Person
                && last.undoes.is_empty()
                && last.restores.is_none()
                && last.proposal.is_none()
                && (now - last.until.unwrap_or(last.time)).abs() < RUN_PAUSE_MS + RUN_WRITE_MS
        })
    }

    /// Whether somebody else's entry says this change from outside was theirs, one
    /// that whoever asks may see.
    fn is_told_by_other(&self, entry: &Entry, visible: &dyn Fn(&Entry) -> bool) -> bool {
        let change = change_of(entry);
        // Joined saves once said something else: what their last line says counts.
        let near = |other: &Entry| {
            !other.void
                && change_of(other) == change
                && (other.until.unwrap_or(other.time) - entry.time).abs() < SAME_CHANGE_MS
                && visible(other)
        };
        self.made
            .get(&change)
            .is_some_and(|ids| ids.iter().any(|id| self.lines.get(id).is_some_and(|(other, _)| near(other))))
    }

    /// Every entry that still counts, newest first: not one that did not happen,
    /// was erased, or is older than `oldest`. `look` gets it, and whether it was
    /// undone, and ends the walk with `false`. `runs` are the entries that are
    /// still growing, as they are now. One that is not `visible` is given all the
    /// same, but undoes nothing: whoever asks may not see that it is there.
    pub fn walk(
        &self,
        runs: &HashMap<String, Entry>,
        oldest: i64,
        visible: &dyn Fn(&Entry) -> bool,
        mut look: impl FnMut(&Entry, bool) -> bool,
    ) {
        let mut erased: HashSet<&str> = HashSet::new();
        let mut undone: HashSet<String> = HashSet::new();
        for (id, (line, _)) in self.lines.iter().rev() {
            let entry = runs.get(id).unwrap_or(line);
            if entry.action == Action::Forget {
                erased.extend(line.names.iter().map(String::as_str));
                erased.insert(&line.path);
                continue;
            }
            let is_erased = |path: &String| erased.contains(path.as_str());
            if entry.void
                || entry.until.unwrap_or(entry.time) < oldest
                || is_erased(&entry.path)
                || entry.from.as_ref().is_some_and(is_erased)
            {
                continue;
            }
            let is_undone = undone.contains(id);
            // What was undone itself undoes nothing any more.
            if !is_undone && !entry.undoes.is_empty() && visible(entry) {
                undone.extend(entry.undoes.iter().cloned());
            }
            if !look(entry, is_undone) {
                return;
            }
        }
    }

    /// Whether everything that was made since then was read, as far as there is.
    fn reaches(&self, older: &Option<String>, since: i64) -> bool {
        let began = self.from.as_deref().and_then(span_of).map(|(began, _)| began);
        older.is_none() || began.is_some_and(|began| began <= since)
    }
}

/// Follows a file back through its names. It is asked of every entry, from the
/// newest on.
pub(super) struct Names {
    pub names: Vec<String>,
}

impl Names {
    pub fn of(path: &str) -> Names {
        Names { names: vec![path.to_string()] }
    }

    /// Whether an entry is about the file. One that took the file away from a
    /// name is, but is not followed: what it is called now is not asked for. Nor
    /// is one that `may_follow` does not let lead back to the earlier name.
    pub fn is_about(&mut self, entry: &Entry, may_follow: &dyn Fn(&Entry) -> bool) -> bool {
        let has = |names: &[String], path: &String| names.contains(path);
        if has(&self.names, &entry.path) {
            if let Some(from) = entry.from.as_ref().filter(|from| !has(&self.names, from) && may_follow(entry)) {
                self.names.push(from.clone());
            }
            return true;
        }
        entry.from.as_ref().is_some_and(|from| has(&self.names, from))
    }
}

/// Whether an entry may be seen: both names of a rename, or it would tell of a
/// file in a folder that is hidden.
pub(super) fn seen_by(entry: &Entry, can: &dyn Fn(&str) -> bool) -> bool {
    can(&entry.path) && entry.from.as_deref().is_none_or(can)
}

impl Recorder {
    /// The entries that are still growing, by their id. Taken before the logs
    /// are read, so that a line that is written meanwhile is not older than this.
    pub fn growing(&self) -> HashMap<String, Entry> {
        self.state().runs.values().map(|run| (run.entry.id.clone(), run.entry.clone())).collect()
    }

    /// What is said when the logs cannot be read.
    fn unread(error: &io::Error) -> VaultError {
        refused(503, format!("The history could not be read. ({})", errno_name(error)))
    }

    pub fn list(&self, query: &Query, can: &dyn Fn(&str) -> bool) -> Result<Page, VaultError> {
        if !self.folder.is_there() {
            return Ok(Page { entries: Vec::new(), next: None });
        }
        let runs = self.growing();
        let now = self.now();
        let oldest = now - self.kept_for();
        let enough = query.limit.saturating_add(1);
        let visible = |entry: &Entry| seen_by(entry, can);
        let mut found: Vec<(Entry, bool)>;
        {
            let mut logs = unpoisoned(&self.logs);
            let mut month = month_of(now);
            let mut step = 1;
            loop {
                let mut older = logs.refresh(&self.folder, &month).map_err(|error| Self::unread(&error))?;
                // Each time as many months again, so that a long search does not
                // go through the newest ones over and over.
                for _ in 1..step {
                    if let Some(next) = older.take() {
                        month = next;
                        older = logs.refresh(&self.folder, &month).map_err(|error| Self::unread(&error))?;
                    }
                }
                step *= 2;
                found = Vec::new();
                let mut names = query.path.as_deref().map(Names::of);
                let mut read_on = !logs.reaches(&older, oldest.max(query.since.unwrap_or(oldest)));
                logs.walk(&runs, oldest, &visible, |entry, undone| {
                    let about = names.as_mut().is_none_or(|names| names.is_about(entry, &visible));
                    let asked_for = about
                        && query.before.as_ref().is_none_or(|before| entry.id < *before)
                        && query.kind.is_none_or(|kind| entry.actor.kind == kind)
                        && query.actor.as_ref().is_none_or(|id| entry.actor.id == *id)
                        && query.session.as_ref().is_none_or(|id| entry.session.as_ref() == Some(id))
                        && query.since.is_none_or(|since| entry.time >= since)
                        && query.until.is_none_or(|until| entry.time <= until)
                        && visible(entry);
                    if !asked_for {
                        return true;
                    }
                    if entry.actor.kind == ActorKind::Outside {
                        if logs.is_told_by_other(entry, &visible) {
                            return true;
                        }
                        // The other one may stand in the month before.
                        if !logs.reaches(&older, entry.time - SAME_CHANGE_MS) {
                            read_on = true;
                            return false;
                        }
                    }
                    found.push((entry.clone(), undone));
                    if found.len() == enough {
                        read_on = false;
                    }
                    found.len() < enough
                });
                match older {
                    Some(next) if read_on => month = next,
                    _ => break,
                }
            }
        }
        let more = found.len() == enough;
        found.truncate(query.limit);
        let next = if more { found.last().map(|(entry, _)| entry.id.clone()) } else { None };
        let entries = found
            .into_iter()
            .map(|(entry, undone)| Listed { text_kept: self.can_be_undone(&entry), entry, undone })
            .collect();
        Ok(Page { entries, next })
    }

    /// The list for somebody from whom something is hidden: one that undoes a
    /// change they cannot see does not say that there is one.
    pub fn list_for(&self, query: &Query, can: &dyn Fn(&str) -> bool) -> Result<Page, VaultError> {
        let mut page = self.list(query, can)?;
        let named = page.entries.iter().flat_map(|listed| listed.entry.undoes.iter().chain(&listed.entry.restores));
        let Some(oldest) = named.filter_map(|id| time_of(id)).min() else { return Ok(page) };
        let mut logs = unpoisoned(&self.logs);
        logs.refresh(&self.folder, &month_of(oldest)).map_err(|error| Self::unread(&error))?;
        let is_known = |id: &String| logs.lines.get(id).is_some_and(|(entry, _)| !entry.void && seen_by(entry, can));
        for Listed { entry, .. } in &mut page.entries {
            entry.undoes.retain(is_known);
            entry.restores = entry.restores.take().filter(is_known);
        }
        Ok(page)
    }

    /// Those of these entries that somebody held to rules may call undone: each
    /// is a change they could have made themselves.
    pub fn may_take_back(&self, ids: &[String], can: &dyn Fn(&str) -> bool) -> Result<Vec<String>, VaultError> {
        let Some(oldest) = ids.iter().filter_map(|id| time_of(id)).min() else { return Ok(Vec::new()) };
        let mut logs = unpoisoned(&self.logs);
        logs.refresh(&self.folder, &month_of(oldest)).map_err(|error| Self::unread(&error))?;
        let theirs = |id: &&String| logs.lines.get(*id).is_some_and(|(entry, _)| !entry.void && seen_by(entry, can));
        Ok(ids.iter().filter(theirs).cloned().collect())
    }

    /// Whether the text that undoing this takes is there.
    fn can_be_undone(&self, entry: &Entry) -> bool {
        match entry.action {
            Action::Edit | Action::Remove => {
                let Some(before) = &entry.before else { return false };
                self.folder.has_text(before) || self.state().text(before).is_some()
            }
            _ => true,
        }
    }

    pub fn text(&self, id: &str, side: Side, can: &dyn Fn(&str) -> bool) -> Result<Option<KeptText>, VaultError> {
        let Some(made) = time_of(id).filter(|_| self.folder.is_there()) else { return Ok(None) };
        let runs = self.growing();
        let mut entry = None;
        {
            let mut logs = unpoisoned(&self.logs);
            logs.refresh(&self.folder, &month_of(made)).map_err(|error| Self::unread(&error))?;
            logs.walk(&runs, self.now() - self.kept_for(), &|_| true, |found, _| {
                if found.id == id {
                    entry = Some(found.clone());
                }
                found.id.as_str() > id
            });
        }
        // Its text is not read either: that takes longer than to say no.
        let Some(entry) = entry.filter(|entry| seen_by(entry, can)) else { return Ok(None) };
        let hash = match side {
            Side::Before => &entry.before,
            Side::After => &entry.after,
        };
        let body = hash.as_ref().and_then(|hash| {
            let kept = || self.state().text(hash).or_else(|| self.folder.text(hash));
            // Nobody has to keep what the file itself still says.
            let present = || if side == Side::After { self.folder.present(&entry.path, hash) } else { None };
            kept().or_else(present)
        });
        Ok(Some(KeptText { entry, body }))
    }
}

/// The hashes of the texts an entry names.
pub(super) fn texts_of(entry: &Entry) -> impl Iterator<Item = &String> {
    [&entry.before, &entry.after].into_iter().flatten()
}
