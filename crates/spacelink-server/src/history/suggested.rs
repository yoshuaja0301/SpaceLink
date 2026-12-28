//! What AIs suggested, in `<vault>/.spacelink/proposals`: a file for each, and
//! another once it is settled. Neither is ever written again, but to take out the
//! name of a task whose history was erased. The texts are among those of the
//! history, which keeps them while the suggestion waits.
//!
//! Every server and PC on a folder reads the same files, so they are looked at
//! anew each time, and only what stands in them is remembered.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::de::DeserializeOwned;

use super::files::{
    DAY_MS, TEMPORARY, ignored_by_git, is_hash, is_vault_path, modified, month_of, own_folder, take_out_tasks,
    temporary, time_of, write_new,
};
use super::logs::{Erasures, Logs};
use super::record::{InHand, Recorder, hash_of, unkept_for, unpoisoned};
use super::{Action, Before, By, Change, Entry, NoText, Version};
use crate::accounts::errno_name;
use crate::common::VaultError;
use crate::proposals::{
    Decided, KeptText, Listed, MOST_WAITING, Outcome, Page, Proposal, Query, Settled, Side, not_kept, not_settled,
    refused, unread,
};

/// How long a settled one is still listed.
const SETTLED_KEPT_MS: i64 = 30 * DAY_MS;
/// What a process that was killed did not finish.
const UNFINISHED_KEPT_MS: i64 = DAY_MS;
/// None of these files is nearly as long.
const LONGEST: u64 = 256 * 1024;
const SETTLED: &str = ".settled.json";
/// How often one that somebody is just settling is looked at again, on a disk
/// where that takes two steps.
const LOOKS: usize = 10;
const ERASED: &str = "The history of this note was erased.";

/// One suggestion.
#[derive(Debug, Clone)]
struct Found {
    proposal: Proposal,
    end: End,
}

#[derive(Debug, Clone)]
enum End {
    Waiting,
    Settled(Settled),
    /// Somebody settled it, and nobody can read how. It does not wait any more,
    /// and more is not to be said.
    Unknown,
}

/// The texts suggestions name.
#[derive(Debug, Default)]
pub(super) struct Suggested {
    pub waiting: HashSet<String>,
    /// Those of settled ones, and when that was.
    pub settled: HashMap<String, i64>,
}

/// The files.
#[derive(Debug)]
pub(super) struct Shelf {
    /// `.spacelink`.
    above: PathBuf,
    folder: PathBuf,
    read: Mutex<Read>,
    /// For the tests: what the disk does not give, the folder or one suggestion.
    #[cfg(test)]
    pub broken: Mutex<Option<String>>,
}

/// What stood in them.
#[derive(Debug, Default)]
struct Read {
    proposals: HashMap<String, Proposal>,
    /// With the time and the length of the file: it may have been taken back, and
    /// another one made.
    settled: HashMap<String, ((i64, u64), Settled)>,
}

impl Shelf {
    pub fn new(root: &Path) -> Shelf {
        let above = root.join(".spacelink");
        Shelf {
            folder: above.join("proposals"),
            above,
            read: Mutex::default(),
            #[cfg(test)]
            broken: Default::default(),
        }
    }

    #[cfg(test)]
    fn is_broken(&self, what: &str) -> io::Result<()> {
        let broken = unpoisoned(&self.broken).as_deref() == Some(what);
        if broken { Err(io::Error::from_raw_os_error(5)) } else { Ok(()) }
    }

    /// One of those whose names were read. `is_settled` says that the other file
    /// is there too.
    fn one(&self, read: &mut Read, id: &str, is_settled: bool) -> io::Result<Option<Found>> {
        #[cfg(test)]
        self.is_broken(id)?;
        let settled = is_settled.then(|| self.settled_file(id));
        read.one(id, &self.file(id), settled.as_deref())
    }

    fn file(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{id}.json"))
    }

    fn settled_file(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{id}{SETTLED}"))
    }

    /// The names in the folder. None when it is not there, or is a link: nothing
    /// is written through one.
    fn names(&self) -> io::Result<Vec<String>> {
        #[cfg(test)]
        self.is_broken("proposals")?;
        for folder in [&self.above, &self.folder] {
            match fs::symlink_metadata(folder) {
                Ok(info) if info.is_dir() => {}
                Ok(_) => return Ok(Vec::new()),
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error),
            }
        }
        let mut names = Vec::new();
        for item in fs::read_dir(&self.folder)? {
            names.extend(item?.file_name().into_string());
        }
        Ok(names)
    }

    /// All there are, whoever made them, the oldest first. What is none is left
    /// out. So is one the disk does not give, and that error comes beside them.
    fn all(&self) -> io::Result<(Vec<Found>, Option<io::Error>)> {
        let names = self.names()?;
        let settled: HashSet<&str> = names.iter().filter_map(|name| name.strip_suffix(SETTLED)).collect();
        let mut ids: Vec<&str> = names.iter().filter_map(|name| name.strip_suffix(".json")).collect();
        ids.retain(|id| time_of(id).is_some());
        ids.sort_unstable();
        let mut read = unpoisoned(&self.read);
        read.proposals.retain(|id, _| ids.binary_search(&id.as_str()).is_ok());
        read.settled.retain(|id, _| settled.contains(id.as_str()));
        let (mut all, mut unread) = (Vec::with_capacity(ids.len()), None);
        for id in ids {
            match self.one(&mut read, id, settled.contains(id)) {
                Ok(one) => all.extend(one),
                Err(error) => unread = Some(error),
            }
        }
        Ok((all, unread))
    }

    /// One of them. Unlike in a list, an error is an error: whoever asks for this
    /// one is not told that it is not there.
    fn find(&self, id: &str) -> io::Result<Option<Found>> {
        let names = self.names()?;
        let has = |name: String| names.contains(&name);
        if time_of(id).is_none() || !has(format!("{id}.json")) {
            return Ok(None);
        }
        self.one(&mut unpoisoned(&self.read), id, has(format!("{id}{SETTLED}")))
    }

    fn make_ready(&self) -> io::Result<()> {
        own_folder(&self.above)?;
        own_folder(&self.folder)?;
        ignored_by_git(&self.folder);
        Ok(())
    }

    fn put(&self, proposal: &Proposal) -> io::Result<()> {
        self.make_ready()?;
        self.write_once(&self.file(&proposal.id), &serde_json::to_vec(proposal)?)
    }

    fn take_out_task(&self, id: &str) -> io::Result<()> {
        let task_of = |line: &[u8]| serde_json::from_slice::<Proposal>(line).ok()?.task;
        match take_out_tasks(&self.file(id), &task_of) {
            // Another PC's sweep was sooner.
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        unpoisoned(&self.read).proposals.remove(id);
        Ok(())
    }

    /// `AlreadyExists` when somebody was sooner.
    fn settle(&self, id: &str, settled: &Settled) -> io::Result<()> {
        self.write_once(&self.settled_file(id), &serde_json::to_vec(settled)?)
    }

    /// Makes a file that is not there yet, whole at once, so that nobody reads
    /// half of it. Of several who try, one does.
    fn write_once(&self, file: &Path, content: &[u8]) -> io::Result<()> {
        let temporary = temporary(&self.folder);
        let made = write_new(&temporary, content, true).and_then(|()| match fs::hard_link(&temporary, file) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(error),
            // Some disks have no links.
            Err(_) => write_new(file, content, true).inspect_err(|error| {
                if error.kind() != io::ErrorKind::AlreadyExists {
                    let _ = fs::remove_file(file);
                }
            }),
            linked => linked,
        });
        let _ = fs::remove_file(&temporary);
        made
    }
}

impl Read {
    fn one(&mut self, id: &str, file: &Path, settled: Option<&Path>) -> io::Result<Option<Found>> {
        if !self.proposals.contains_key(id) {
            let found = read_file::<Proposal>(file)?.filter(|(_, proposal)| is_one(proposal, id));
            self.proposals.extend(found.map(|(_, proposal)| (id.to_string(), proposal)));
        }
        let Some(proposal) = self.proposals.get(id).cloned() else { return Ok(None) };
        let end = match settled.map(|file| self.settled_as(id, file)).transpose()? {
            None => End::Waiting,
            Some(None) => End::Unknown,
            Some(Some(settled)) => End::Settled(settled),
        };
        Ok(Some(Found { proposal, end }))
    }

    fn settled_as(&mut self, id: &str, file: &Path) -> io::Result<Option<Settled>> {
        let stamp = fs::symlink_metadata(file).ok().map(|info| (modified(file).unwrap_or(0), info.len()));
        if let (Some(stamp), Some((of, settled))) = (stamp, self.settled.get(id))
            && *of == stamp
        {
            return Ok(Some(settled.clone()));
        }
        let Some((stamp, settled)) = read_file::<Settled>(file)? else { return Ok(None) };
        self.settled.insert(id.to_string(), (stamp, settled.clone()));
        Ok(Some(settled))
    }
}

/// What stands in a file, with its time and length. `None` when it is gone, or
/// is no such thing.
fn read_file<T: DeserializeOwned>(file: &Path) -> io::Result<Option<((i64, u64), T)>> {
    let read = fs::symlink_metadata(file).and_then(|info| {
        if !info.is_file() || info.len() > LONGEST {
            return Ok(None);
        }
        let stamp = (modified(file).unwrap_or(0), info.len());
        fs::read(file).map(|content| Some((stamp, content)))
    });
    match read {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
        Ok(read) => Ok(read.and_then(|(stamp, content)| Some((stamp, serde_json::from_slice(&content).ok()?)))),
    }
}

/// Whether this is a suggestion. The file may have come from anywhere.
fn is_one(proposal: &Proposal, id: &str) -> bool {
    let hashes = [&proposal.base, &proposal.after].into_iter().flatten().all(|hash| is_hash(hash));
    let paths = [Some(&proposal.path), proposal.from.as_ref()].into_iter().flatten().all(|path| is_vault_path(path));
    let parts = (proposal.from.is_some(), proposal.base.is_some(), proposal.after.is_some());
    let whole = match proposal.action {
        Action::Create => parts == (false, false, true),
        Action::Edit => parts == (false, true, true),
        Action::Remove => parts == (false, true, false),
        Action::Rename => parts == (true, true, false),
        Action::Forget => false,
    };
    proposal.id == id && hashes && paths && whole
}

/// The names of the files it is about.
fn names_of(proposal: &Proposal) -> Vec<&str> {
    [Some(&proposal.path), proposal.from.as_ref()].into_iter().flatten().map(String::as_str).collect()
}

fn texts_of(proposal: &Proposal) -> impl Iterator<Item = &String> {
    [&proposal.base, &proposal.after].into_iter().flatten()
}

impl Found {
    /// What its note's history was erased by, since it was made.
    fn erased_by<'a>(&self, logs: &'a Logs) -> Option<&'a Entry> {
        logs.erased_by(&self.proposal.id, &names_of(&self.proposal))
    }

    /// As somebody may be told of it. One that was settled when the history of
    /// its note was erased, or since, stays: that is how the AI hears why.
    fn told(self, logs: &Logs) -> Option<Listed> {
        let erased = self.erased_by(logs).map(|entry| entry.time);
        let settled = match self.end {
            End::Waiting => None,
            End::Settled(settled) => Some(settled),
            End::Unknown => return None,
        };
        let counts = erased.is_none_or(|erased| settled.as_ref().is_some_and(|settled| settled.time >= erased));
        let mut proposal = self.proposal;
        proposal.task = proposal.task.filter(|task| logs.erased_by(&proposal.id, &[task]).is_none());
        counts.then_some(Listed { proposal, settled })
    }
}

impl Recorder {
    /// The logs, read as far back as these suggestions go.
    fn logs_since(&self, found: &[Found]) -> io::Result<MutexGuard<'_, Logs>> {
        match found.first() {
            Some(oldest) => self.logs_back_to(&oldest.proposal.id),
            None => Ok(unpoisoned(&self.logs)),
        }
    }

    fn logs_back_to(&self, id: &str) -> io::Result<MutexGuard<'_, Logs>> {
        let mut logs = unpoisoned(&self.logs);
        if let Some(made) = time_of(id) {
            logs.refresh(&self.folder, &month_of(made))?;
        }
        Ok(logs)
    }

    fn suggested(&self) -> io::Result<Vec<Listed>> {
        let (found, _) = self.shelf.all()?;
        let logs = self.logs_since(&found)?;
        Ok(found.into_iter().filter_map(|one| one.told(&logs)).collect())
    }

    /// The texts suggestions name, of whatever PC they are. Fails when some
    /// cannot be read: nothing is thrown away on a guess.
    pub fn texts_suggested(&self) -> io::Result<Suggested> {
        let (found, unread) = self.shelf.all()?;
        if let Some(error) = unread {
            return Err(error);
        }
        let logs = self.logs_since(&found)?;
        let mut texts = Suggested::default();
        for one in found.iter().filter(|one| one.erased_by(&logs).is_none()) {
            for hash in texts_of(&one.proposal).cloned() {
                if let End::Settled(settled) = &one.end {
                    let last = texts.settled.entry(hash).or_insert(settled.time);
                    *last = (*last).max(settled.time);
                } else {
                    texts.waiting.insert(hash);
                }
            }
        }
        Ok(texts)
    }

    /// Whether a suggestion that waits needs this text.
    pub fn is_suggested(&self, hash: &str) -> io::Result<bool> {
        self.texts_suggested().map(|texts| texts.waiting.contains(hash))
    }

    /// Keeps a change instead of making it. Gives it, and whether it is new: the
    /// same one again is the one that waits already.
    pub fn suggest(&self, change: &Change, by: &By) -> Result<(Proposal, bool), VaultError> {
        let before = if let Before::Version(before) = &change.before { Some(before) } else { None };
        let sides = [before, change.after.as_ref()];
        // Of a rename only the hash is kept, whatever its size: its text stays where it is.
        let missing = sides.map(|side| side.filter(|_| change.action != Action::Rename).and_then(unkept_for));
        if missing.contains(&Some(NoText::TooBig)) {
            let message = format!("\"{}\" is too big to keep a copy of, so an AI cannot change it.", change.path);
            return Err(refused(413, message));
        }
        if missing != [None, None] || matches!(change.before, Before::Unreadable(_)) {
            return Err(not_kept());
        }
        self.put_on_shelf(change, sides, by).unwrap_or_else(|error| {
            eprintln!("SpaceLink: a suggestion could not be kept ({}).", errno_name(&error));
            Err(not_kept())
        })
    }

    fn put_on_shelf(
        &self,
        change: &Change,
        sides: [Option<&Version>; 2],
        by: &By,
    ) -> io::Result<Result<(Proposal, bool), VaultError>> {
        let [base, after] = sides.map(|side| side.and_then(hash_of));
        let mut proposal = Proposal {
            id: String::new(),
            time: 0,
            action: change.action,
            path: change.path.clone(),
            from: change.from.clone(),
            base,
            after,
            actor: by.actor.clone(),
            session: by.session.clone(),
            why: by.why.clone(),
            task: by.task.clone(),
        };
        let is_same = |one: &Proposal| {
            (one.action, &one.path, &one.from, &one.base, &one.after)
                == (proposal.action, &proposal.path, &proposal.from, &proposal.base, &proposal.after)
        };
        // One at a time: ten alike sent at once are one, and the last that may
        // wait is not taken twice.
        let _one = unpoisoned(&self.suggesting);
        let mut waiting = self.suggested()?;
        waiting.retain(|one| one.settled.is_none() && one.proposal.actor.is(&by.actor));
        // The sweep leaves the texts alone until the file that names them is there.
        let _in_hand = InHand::new(self, texts_of(&proposal).cloned().collect());
        if let Some(same) = waiting.iter().find(|one| is_same(&one.proposal)) {
            self.keep_missing(sides)?;
            return Ok(Ok((same.proposal.clone(), false)));
        }
        if waiting.len() >= MOST_WAITING {
            let message = format!(
                "{} has {MOST_WAITING} changes waiting for approval already. Nothing was kept. Ask the user to look at \
                 them first.",
                by.actor.name
            );
            return Ok(Err(refused(423, message)));
        }
        self.folder.ready()?;
        // Also one that is there: it is made young again.
        for side in sides.into_iter().flatten() {
            if let Some(body) = &side.body {
                self.keep(&side.hash, body, true)?;
            }
        }
        {
            let mut state = self.state();
            self.load(&mut state);
            let now = self.now();
            (proposal.id, proposal.time) = state.ids.next(now);
        }
        self.shelf.put(&proposal)?;
        // From here on it names them. Another process may have swept them away
        // just before.
        self.keep_missing(sides)?;
        Ok(Ok((proposal, true)))
    }

    fn keep_missing(&self, sides: [Option<&Version>; 2]) -> io::Result<()> {
        for side in sides.into_iter().flatten() {
            if let Some(body) = side.body.as_ref().filter(|_| !self.folder.has_text(&side.hash)) {
                self.keep(&side.hash, body, true)?;
            }
        }
        Ok(())
    }

    /// Newest first, and only what `can` lets the caller see. `may` says which files
    /// they may read, where something is hidden from them.
    pub fn suggestions(
        &self,
        query: &Query,
        can: &dyn Fn(&Proposal) -> bool,
        may: Option<&dyn Fn(&str) -> bool>,
    ) -> Result<Page, VaultError> {
        let mut all = self.suggested().map_err(|error| unread(&errno_name(&error)))?;
        all.retain(|one| can(&one.proposal));
        if let (Some(may), Some(oldest)) = (may, all.first().map(|one| one.proposal.id.clone())) {
            let those: Vec<Proposal> = all.iter().map(|one| one.proposal.clone()).collect();
            let logs = self.logs_back_to(&oldest).map_err(|error| Self::unread(&error))?;
            let open = logs.open_to(&those, may);
            all.retain_mut(|one| match open.get(one.proposal.id.as_str()) {
                Some(is_task_open) => {
                    one.proposal.task = one.proposal.task.take().filter(|_| *is_task_open);
                    true
                }
                None => false,
            });
        }
        let waiting = all.iter().filter(|one| one.settled.is_none()).count();
        let asked_for = |one: &Listed| {
            query.waiting.is_none_or(|waiting| waiting == one.settled.is_none())
                && query.path.as_deref().is_none_or(|path| names_of(&one.proposal).contains(&path))
                && query.before.as_ref().is_none_or(|before| one.proposal.id < *before)
        };
        let mut found = all.into_iter().rev().filter(asked_for);
        let proposals: Vec<Listed> = found.by_ref().take(query.limit).collect();
        let next = proposals.last().filter(|_| found.next().is_some()).map(|one| one.proposal.id.clone());
        Ok(Page { proposals, next, waiting })
    }

    pub fn suggestion(&self, id: &str) -> Result<Option<Listed>, VaultError> {
        let find = || -> io::Result<Option<Listed>> {
            let Some(found) = self.shelf.find(id)? else { return Ok(None) };
            let logs = self.logs_since(std::slice::from_ref(&found))?;
            Ok(found.told(&logs))
        };
        find().map_err(|error| unread(&errno_name(&error)))
    }

    pub fn is_open(&self, one: &Proposal, may: &dyn Fn(&str) -> bool) -> Result<bool, VaultError> {
        let logs = self.logs_back_to(&one.id).map_err(|error| Self::unread(&error))?;
        Ok(!logs.open_to([one], may).is_empty())
    }

    pub fn suggested_text(&self, id: &str, side: Side) -> Result<Option<KeptText>, VaultError> {
        let Some(Listed { proposal, .. }) = self.suggestion(id)? else { return Ok(None) };
        let is_erased = unpoisoned(&self.logs).erased_by(id, &names_of(&proposal)).is_some();
        let hash = match side {
            Side::Base => &proposal.base,
            Side::After => &proposal.after,
        };
        let body = hash.as_ref().filter(|_| !is_erased).and_then(|hash| self.folder.text(hash));
        Ok(Some(KeptText { proposal, body }))
    }

    /// Of several who settle one at once, one does. The others get it as that one
    /// left it.
    pub fn settle_suggestion(&self, id: &str, settled: Settled) -> Result<Option<Decided>, VaultError> {
        for _ in 0..LOOKS {
            let Some(Listed { proposal, settled: before }) = self.suggestion(id)? else { break };
            if let Some(settled) = before {
                return Ok(Some(Decided { proposal, settled, already: true }));
            }
            match self.shelf.settle(id, &settled) {
                Ok(()) => return Ok(Some(Decided { proposal, settled, already: false })),
                // Somebody was sooner, and may be writing it down still.
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => return Err(not_settled(&errno_name(&error))),
            }
        }
        Ok(None)
    }

    /// The change it was accepted for was not made after all. `entry` is that of
    /// the change, if it has one.
    pub fn reopen(&self, id: &str, entry: Option<&Entry>) {
        let entry = entry.map(|entry| &entry.id);
        let is_its = |one: Listed| {
            one.settled.is_some_and(|settled| settled.result == Outcome::Accepted && settled.entry.as_ref() == entry)
        };
        if self.suggestion(id).ok().flatten().is_some_and(is_its)
            && let Err(error) = fs::remove_file(self.shelf.settled_file(id))
        {
            let code = errno_name(&error);
            eprintln!("SpaceLink: a suggestion that was not made is still called accepted ({code}).");
        }
    }

    /* -------------------------------------------------------------- *
     * Erasing, and the sweep
     * -------------------------------------------------------------- */

    /// The ids of those about a file by one of these names, and whether somebody
    /// may see them who `may` read some files. Nobody may be suggesting meanwhile.
    /// Fails when one cannot be read: it may be about it.
    pub fn suggested_about(&self, names: &[String], may: &dyn Fn(&str) -> bool) -> io::Result<Vec<(String, bool)>> {
        let (mut found, unread) = self.shelf.all()?;
        if let Some(error) = unread {
            return Err(error);
        }
        found.retain(|one| names_of(&one.proposal).iter().any(|name| names.iter().any(|erased| erased == name)));
        let logs = self.logs_since(&found)?;
        let open = logs.open_to(found.iter().map(|one| &one.proposal), may);
        let with_theirs = |one: &Found| (one.proposal.id.clone(), open.contains_key(one.proposal.id.as_str()));
        Ok(found.iter().map(with_theirs).collect())
    }

    /// Turns down what waits of a file whose history was erased, and gives the
    /// texts of all that was about it. None names it as its task any more.
    pub fn erase_suggested(&self, erased: &Erasures) -> io::Result<HashSet<String>> {
        let (found, _) = self.shelf.all()?;
        let mut texts = HashSet::new();
        for one in &found {
            let Proposal { id, task, .. } = &one.proposal;
            if task.as_ref().is_some_and(|task| erased.of(task, id).is_some()) {
                self.shelf.take_out_task(id)?;
            }
            if let Some(erasing) = names_of(&one.proposal).iter().find_map(|name| erased.of(name, id)) {
                texts.extend(texts_of(&one.proposal).cloned());
                self.turn_down(one, erasing)?;
            }
        }
        Ok(texts)
    }

    fn turn_down(&self, one: &Found, erasing: &Entry) -> io::Result<()> {
        if !matches!(one.end, End::Waiting) {
            return Ok(());
        }
        // The clock may have been put back since.
        let time = self.now().max(erasing.time);
        let by = erasing.actor.clone();
        let settled = Settled { result: Outcome::Rejected, time, by, reason: Some(ERASED.to_string()), entry: None };
        match self.shelf.settle(&one.proposal.id, &settled) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            Err(error) => Err(error),
            Ok(()) => {
                if let Some(tell) = self.tell_settled.get() {
                    tell(&one.proposal);
                }
                Ok(())
            }
        }
    }

    /// Takes away what was settled long ago. What waits stays, but for one of a
    /// note that was erased: it came from a PC that did not know, and would be
    /// back once the line that says so is too old to be kept.
    pub fn sweep_shelf(&self, now: i64) -> io::Result<()> {
        let (found, _) = self.shelf.all()?;
        let erased: Vec<(&Found, Entry)> = {
            let logs = self.logs_since(&found)?;
            found.iter().filter_map(|one| Some((one, one.erased_by(&logs)?.clone()))).collect()
        };
        for (one, erasing) in erased {
            self.turn_down(one, &erasing)?;
        }
        let settled: HashMap<&str, i64> = found
            .iter()
            .filter_map(|one| match &one.end {
                End::Settled(settled) => Some((one.proposal.id.as_str(), settled.time)),
                _ => None,
            })
            .collect();
        for name in self.shelf.names()? {
            let file = self.shelf.folder.join(&name);
            let id = name.strip_suffix(SETTLED).filter(|id| time_of(id).is_some());
            let (since, kept) = match id {
                Some(id) => (settled.get(id).copied().or_else(|| modified(&file)), SETTLED_KEPT_MS),
                None if name.starts_with(TEMPORARY) => (modified(&file), UNFINISHED_KEPT_MS),
                None => continue,
            };
            if since.is_none_or(|since| now <= since + kept) {
                continue;
            }
            // The suggestion first: without its end it would wait again.
            for file in id.map(|id| self.shelf.file(id)).into_iter().chain([file]) {
                match fs::remove_file(file) {
                    Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                    _ => {}
                }
            }
        }
        Ok(())
    }
}
