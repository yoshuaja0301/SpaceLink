//! Reading the logs of every PC, and what is listed of them.
//!
//! What was read stays in memory, and only what was appended since is read
//! again. Months are read from the newest back, as far as is asked for.

use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use super::files::{DAY_MS, Folder, is_device, month_of, span_of, time_of};
use super::record::{RUN_PAUSE_MS, RUN_WRITE_MS, Recorder, refused, unpoisoned};
use super::sweep::Erased;
use super::{Action, Entry, KeptText, Listed, Page, Query, Side};
use crate::access::Access;
use crate::accounts::errno_name;
use crate::common::{ActorKind, VaultError};
use crate::proposals::Proposal;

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
    erased: Erasures,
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

/// The names whose history was erased, and by which lines.
#[derive(Default)]
pub(super) struct Erasures {
    by_name: HashMap<String, Vec<Arc<Entry>>>,
}

impl Erasures {
    pub fn add(&mut self, line: &Arc<Entry>) {
        for name in line.names.iter().chain([&line.path]) {
            let lines = self.by_name.entry(name.clone()).or_default();
            if lines.last().is_none_or(|last| last.id != line.id) {
                lines.push(Arc::clone(line));
            }
        }
    }

    /// The last line that erased what was known of a name, of those that count for
    /// what has this id.
    pub fn of(&self, name: &str, id: &str) -> Option<&Entry> {
        let lines = self.by_name.get(name)?.iter().map(|line| &**line);
        lines.filter(|line| line.id.as_str() > id && !line.leaves(id)).max_by(|a, b| a.id.cmp(&b.id))
    }

    /// Whether what an entry tells of is known no more.
    pub fn has(&self, entry: &Entry) -> bool {
        let of = |name: &String| self.of(name, &entry.id).is_some();
        of(&entry.path) || entry.from.as_ref().is_some_and(of)
    }
}

impl Entry {
    /// Whether a line that erases leaves alone what has this id.
    fn leaves(&self, id: &str) -> bool {
        self.spares.as_chunks::<2>().0.iter().any(|[after, up_to]| id > after.as_str() && id <= up_to.as_str())
    }
}

/// What a line that erases is to leave alone (`spares`), of all there is about its
/// names: by their ids, the oldest first, and whether they are theirs who erases.
pub(super) fn not_theirs(those: &[(String, bool)]) -> Vec<String> {
    let mut pairs: Vec<String> = Vec::new();
    for (at, (id, is_theirs)) in those.iter().enumerate() {
        if *is_theirs {
            continue;
        }
        match at.checked_sub(1).map(|before| &those[before]) {
            Some((_, false)) => {
                pairs.pop();
            }
            Some((before, true)) => pairs.push(before.clone()),
            None => pairs.push(String::new()),
        }
        pairs.push(id.clone());
    }
    pairs
}

/// A log of the folder: its file, the month and the PC.
pub(super) struct LogFile {
    pub file: PathBuf,
    pub name: String,
    pub month: String,
    pub device: String,
    size: u64,
}

/// The month and the PC a log is of, by its name.
pub(super) fn log_of(name: &str) -> Option<(&str, &str)> {
    let (month, device) = name.strip_suffix(".ndjson")?.split_once('.')?;
    (span_of(month).is_some() && is_device(device)).then_some((month, device))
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
            let (month, device) = log_of(&name).map(|(month, device)| (month.to_string(), device.to_string()))?;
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
                self.erased.add(&entry);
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
        let since = time_of(&erased.id).unwrap_or(0) - DAY_MS;
        let lines = self.lines.values().rev().take_while(|(entry, _)| time_of(&entry.id).is_some_and(|at| at >= since));
        lines.into_iter().any(|(entry, _)| !erased.by_this.has(entry) && texts_of(entry).any(|of| of == hash))
    }

    /// The last line that erased the history of one of these names since
    /// something with this id was written down.
    pub fn erased_by(&self, id: &str, names: &[&str]) -> Option<&Entry> {
        names.iter().filter_map(|name| self.erased.of(name, id)).max_by_key(|entry| entry.time)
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

    /// Every change that happened, newest first. `look` ends the walk with `false`.
    /// `runs` are the entries that are still growing, as they are now, and `can`
    /// says which files somebody may read.
    fn all<'a>(
        &'a self,
        runs: &'a HashMap<String, Entry>,
        can: &dyn Fn(&str) -> bool,
        mut look: impl FnMut(Seen<'a>) -> bool,
    ) {
        let mut past = Past::of(can);
        for (id, (line, _)) in self.lines.iter().rev() {
            let entry: &Entry = runs.get(id).unwrap_or(line);
            if entry.action == Action::Forget || entry.void {
                continue;
            }
            let is_erased = self.erased.has(entry);
            let (is_seen, is_task_open) = past.look(entry, is_erased);
            let tells_task = is_task_open && entry.task.as_ref().is_some_and(|task| self.erased.of(task, id).is_none());
            if !look(Seen { entry, is_erased, is_undone: false, is_seen, tells_task }) {
                return;
            }
        }
    }

    /// Which suggestions somebody may know of from whom something is hidden: like
    /// an entry, not one about a note that is hidden now, whatever it was called
    /// then. By their ids, and whether the task of each may be named. The logs are
    /// to be read as far back as these go.
    pub fn open_to<'p>(
        &self,
        those: impl IntoIterator<Item = &'p Proposal>,
        can: &dyn Fn(&str) -> bool,
    ) -> HashMap<&'p str, bool> {
        let mut past = Past::of(can);
        let mut left: Vec<&Proposal> =
            those.into_iter().filter(|one| past.fits(&one.path, one.from.as_deref())).collect();
        left.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        let mut seen = HashMap::new();
        let mut ask = |past: &Past<'_, '_>, one: &'p Proposal| {
            if past.is_open(one) {
                seen.insert(one.id.as_str(), one.task.as_deref().is_some_and(|task| past.is_task_open(task)));
            }
        };
        for (id, (entry, _)) in self.lines.iter().rev() {
            while let Some(one) = left.pop_if(|one| one.id > *id) {
                ask(&past, one);
            }
            if left.is_empty() {
                break;
            }
            if entry.action != Action::Forget && !entry.void {
                past.look(entry, self.erased.has(entry));
            }
        }
        left.into_iter().for_each(|one| ask(&past, one));
        seen
    }

    /// Those that still count, newest first: not one that was erased, or is older
    /// than `oldest`. One that is not seen is given all the same, but undoes
    /// nothing: whoever asks may not see that it is there. The rest is as for
    /// [`Self::all`].
    pub fn walk<'a>(
        &'a self,
        runs: &'a HashMap<String, Entry>,
        oldest: i64,
        can: &dyn Fn(&str) -> bool,
        mut look: impl FnMut(Seen<'a>) -> bool,
    ) {
        let mut undone: HashSet<&str> = HashSet::new();
        self.all(runs, can, |seen| {
            let entry = seen.entry;
            if seen.is_erased || entry.until.unwrap_or(entry.time) < oldest {
                return true;
            }
            let is_undone = undone.contains(entry.id.as_str());
            // What was undone itself undoes nothing any more.
            if !is_undone && seen.is_seen {
                undone.extend(entry.undoes.iter().map(String::as_str));
            }
            look(Seen { is_undone, ..seen })
        });
    }

    /// Whether everything that was made since then was read, as far as there is.
    fn reaches(&self, older: &Option<String>, since: i64) -> bool {
        let began = self.from.as_deref().and_then(span_of).map(|(began, _)| began);
        older.is_none() || began.is_some_and(|began| began <= since)
    }
}

/// What somebody may see of the past from whom something is hidden. An entry has
/// the name its note had then, and a note that was moved into a hidden folder
/// would go on telling under that name. So it is seen only when every name its
/// note has had from then on may be read, too.
///
/// What cannot be told apart is hidden: where a file went, hiding ends for the
/// older ones of its name, but not where one came. Two PCs on one folder may
/// both have written down that a note came, days apart. Nor does what was only
/// noticed outside end it, which may be late, or by a clock that is behind.
///
/// A suggestion is asked for in the same way, at its place among the entries.
struct Past<'a, 'c> {
    can: &'c dyn Fn(&str) -> bool,
    /// Names under which there was a note that is hidden now, in whatever is older.
    closed: HashSet<&'a str>,
    /// Names of notes that were brought back: what went before is the same note.
    brought_back: HashSet<&'a str>,
}

impl<'a, 'c> Past<'a, 'c> {
    fn of(can: &'c dyn Fn(&str) -> bool) -> Past<'a, 'c> {
        Past { can, closed: HashSet::new(), brought_back: HashSet::new() }
    }

    /// Whether they may read each of the names.
    fn fits(&self, path: &str, from: Option<&str>) -> bool {
        (self.can)(path) && from.is_none_or(self.can)
    }

    /// Goes back past an entry, the newest first. Gives whether they may see it,
    /// and whether nothing hidden is known of its task.
    fn look(&mut self, entry: &'a Entry, is_erased: bool) -> (bool, bool) {
        let (path, from) = (entry.path.as_str(), entry.from.as_deref());
        let is_from_outside = entry.actor.kind == ActorKind::Outside;
        let is_sure = !is_from_outside && !is_erased;
        match entry.action {
            Action::Create if !is_from_outside => {
                if entry.undoes.is_empty() && entry.restores.is_none() {
                    self.brought_back.remove(path);
                } else {
                    self.brought_back.insert(path);
                }
            }
            Action::Remove if is_sure && !self.brought_back.contains(path) => {
                self.closed.remove(path);
            }
            _ => {}
        }
        let is_closed = self.closed.contains(path);
        let is_task_open = entry.task.as_deref().is_some_and(|task| !self.closed.contains(task));
        if let Some(from) = from {
            if is_closed || !(self.can)(path) {
                self.closed.insert(from);
            } else if is_sure {
                self.closed.remove(from);
            }
        }
        (!is_closed && self.fits(path, from), is_task_open)
    }

    /// Whether they may know of a suggestion that is older than every entry gone
    /// past, and newer than all others.
    fn is_open(&self, one: &Proposal) -> bool {
        let is_closed = |name: &str| self.closed.contains(name);
        let from = one.from.as_deref();
        self.fits(&one.path, from) && !is_closed(&one.path) && !from.is_some_and(is_closed)
    }

    /// Whether they may be told of the task of one.
    fn is_task_open(&self, task: &str) -> bool {
        (self.can)(task) && !self.closed.contains(task)
    }
}

/// A change as the logs have it, for somebody who may read some files.
#[derive(Clone, Copy)]
pub(super) struct Seen<'a> {
    pub entry: &'a Entry,
    /// Whether the history of its note was erased since.
    is_erased: bool,
    pub is_undone: bool,
    /// Whether they may see that it is there.
    pub is_seen: bool,
    /// Whether it says which task it was made for, and that note is neither erased
    /// nor hidden since. Whether they may read it is asked only of what is given out.
    tells_task: bool,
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
    /// is one followed back to the earlier name that `may_follow` says no to.
    pub fn is_about(&mut self, entry: &Entry, may_follow: bool) -> bool {
        let has = |names: &[String], path: &String| names.contains(path);
        if has(&self.names, &entry.path) {
            if let Some(from) = entry.from.as_ref().filter(|from| may_follow && !has(&self.names, from)) {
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
    pub fn unread(error: &io::Error) -> VaultError {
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
                // Those that are hidden by what became of their note. Seldom asked for.
                let hidden: OnceCell<HashSet<&str>> = OnceCell::new();
                let find_hidden = || {
                    let mut ids = HashSet::new();
                    logs.all(&runs, can, |other| {
                        if !other.is_seen {
                            ids.insert(other.entry.id.as_str());
                        }
                        true
                    });
                    ids
                };
                let sees =
                    |other: &Entry| seen_by(other, can) && !hidden.get_or_init(find_hidden).contains(other.id.as_str());
                logs.walk(&runs, oldest, can, |Seen { entry, is_undone, is_seen, tells_task, .. }| {
                    let about = names.as_mut().is_none_or(|names| names.is_about(entry, is_seen));
                    let asked_for = about
                        && query.before.as_ref().is_none_or(|before| entry.id < *before)
                        && query.kind.is_none_or(|kind| entry.actor.kind == kind)
                        && query.actor.as_ref().is_none_or(|id| entry.actor.id == *id)
                        && query.session.as_ref().is_none_or(|id| entry.session.as_ref() == Some(id))
                        && query.since.is_none_or(|since| entry.time >= since)
                        && query.until.is_none_or(|until| entry.time <= until)
                        && is_seen;
                    if !asked_for {
                        return true;
                    }
                    if entry.actor.kind == ActorKind::Outside {
                        if logs.is_told_by_other(entry, &sees) {
                            return true;
                        }
                        // The other one may stand in the month before.
                        if !logs.reaches(&older, entry.time - SAME_CHANGE_MS) {
                            read_on = true;
                            return false;
                        }
                    }
                    let task = entry.task.clone().filter(|task| tells_task && can(task));
                    found.push((Entry { task, ..entry.clone() }, is_undone));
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
        let mut named: HashSet<String> = named.filter(|id| time_of(id).is_some()).cloned().collect();
        let Some(oldest) = named.iter().min().cloned() else { return Ok(page) };
        let mut seen: HashSet<String> = HashSet::new();
        {
            let mut logs = unpoisoned(&self.logs);
            let month = month_of(time_of(&oldest).unwrap_or(0));
            logs.refresh(&self.folder, &month).map_err(|error| Self::unread(&error))?;
            logs.all(&HashMap::new(), can, |Seen { entry, is_seen, .. }| {
                if named.remove(&entry.id) && is_seen {
                    seen.insert(entry.id.clone());
                }
                entry.id > oldest
            });
        }
        for Listed { entry, .. } in &mut page.entries {
            entry.undoes.retain(|id| seen.contains(id));
            entry.restores = entry.restores.take().filter(|id| seen.contains(id));
        }
        Ok(page)
    }

    /// Those of these entries that somebody held to rules may call undone: each
    /// is a change they could have made themselves, and may see.
    pub fn may_take_back(&self, ids: &[String], can: &dyn Fn(&str, Access) -> bool) -> Result<Vec<String>, VaultError> {
        let named = ids.iter().filter_map(|id| Some((time_of(id)?, id)));
        let Some((made, oldest)) = named.min() else { return Ok(Vec::new()) };
        let mut logs = unpoisoned(&self.logs);
        logs.refresh(&self.folder, &month_of(made)).map_err(|error| Self::unread(&error))?;
        let runs = HashMap::new();
        let mut theirs: HashSet<&str> = HashSet::new();
        logs.all(&runs, &|path| can(path, Access::Read), |Seen { entry, is_seen, .. }| {
            if is_seen && ids.contains(&entry.id) && seen_by(entry, &|path| can(path, Access::Write)) {
                theirs.insert(&entry.id);
            }
            entry.id > *oldest
        });
        Ok(ids.iter().filter(|id| theirs.contains(id.as_str())).cloned().collect())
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
            logs.walk(&runs, self.now() - self.kept_for(), can, |Seen { entry: found, is_seen, .. }| {
                if found.id == id && is_seen {
                    entry = Some(found.clone());
                }
                found.id.as_str() > id
            });
        }
        // Its text is not read either: that takes longer than to say no.
        let Some(entry) = entry else { return Ok(None) };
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
