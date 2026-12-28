//! Several PCs may keep one synced folder, each for as many days as it was told.
//! What one says of that stands in its `known.<device>.json`, and in its
//! `since.<device>.json` from when on it has let nothing go for its age.
//!
//! Nobody takes anything away before the PC that keeps the most days would.
//!
//! A program from before says neither. It drops everybody's old versions after
//! its own days, so what it leaves behind is told apart from the rest.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::files::{DAY_MS, is_device, is_full, modified, span_of};
use super::logs::{entry_of, log_files, log_of};
use super::outside::read_known;
use super::record::{Recorder, unpoisoned};
use super::{Action, Entry};
use crate::common::HistoryOptions;

/// How many days a program that does not say so keeps.
const UNSAID_DAYS: u32 = 90;
/// What another PC left behind goes this long after it is too old. And how long
/// ago one from before may have been here to be warned of.
pub(super) const OTHERS_KEPT_MS: i64 = 30 * DAY_MS;
/// For how long one counts whose list nobody can read.
const UNREAD_USED_MS: i64 = UNSAID_DAYS as i64 * DAY_MS + OTHERS_KEPT_MS;

/// What a PC says of how it keeps the history.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Said {
    /// When it wrote down what it knew.
    pub time: i64,
    pub days: Option<u32>,
    /// Whether it goes by what the others keep, and writes down what it lets go.
    pub keeps: bool,
    pub doubted: Option<Doubted>,
}

/// A clock that is not gone by: what it said when it last was, and since when it
/// is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Doubted {
    pub seen: i64,
    pub since: i64,
}

impl Said {
    pub fn read(time: i64, days: Option<&Value>, keeps: Option<&Value>, doubted: Option<Value>) -> Said {
        let whole = |days: &Value| days.as_f64().filter(|days| days.fract() == 0.0);
        let days = days.and_then(whole).filter(|days| (1.0..=f64::from(HistoryOptions::MOST_DAYS)).contains(days));
        let doubted = doubted.and_then(|doubted| serde_json::from_value(doubted).ok());
        Said { time, days: days.map(|days| days as u32), keeps: keeps.is_some(), doubted }
    }
}

/// What another PC said, with the time and the length of the file it said it in.
pub(super) type Heard = ((i64, u64), Said);

/// Another PC that has been on this folder.
///
/// What it says stands in the list of the notes it knew, and that may be on its
/// way, or torn. Then it counts as one that keeps what it said last here, or the
/// most there is: what goes is gone, and it may want it.
#[derive(Debug, Clone, Copy)]
pub(super) struct OtherPc {
    /// When it was last here, as far as its files tell, by the clock of the disk.
    at: i64,
    /// For how many days it keeps old versions. One that does not say so keeps as
    /// much as they all did once, or as this one.
    days: u32,
    /// Whether it was here not longer ago than it keeps anything.
    pub is_used: bool,
    /// Whether there are logs of it.
    writes: bool,
    /// `None` when its list is not there, or cannot be read.
    pub said: Option<Said>,
}

impl OtherPc {
    /// How long after it was over a month it wrote goes. One that was not here for
    /// longer than it keeps anything wants nothing any more.
    pub fn months_kept_for(&self, longest: i64) -> i64 {
        let own = if self.is_used || self.said.is_none() { self.kept_for() } else { 0 };
        longest.max(own) + OTHERS_KEPT_MS
    }

    fn kept_for(&self) -> i64 {
        i64::from(self.days) * DAY_MS
    }
}

/// The other PCs on a folder, by their names.
pub(super) type OtherPcs = HashMap<String, OtherPc>;

/// The PC that a file beside the logs is of, by its name.
pub(super) fn owner_of(name: &str) -> Option<&str> {
    let files = [("known.", ".json"), ("watch.", ".lock"), ("since.", ".json")];
    let owner = files.iter().find_map(|(before, after)| name.strip_prefix(before)?.strip_suffix(after));
    owner.filter(|device| is_device(device))
}

#[derive(Serialize, Deserialize)]
struct Since {
    v: u32,
    time: i64,
}

fn read_since(file: &Path) -> Option<i64> {
    let since = serde_json::from_slice::<Since>(&fs::read(file).ok()?).ok()?;
    Some(since.time).filter(|time| *time >= 0)
}

impl Recorder {
    /// `known.<device>.json` of every PC.
    pub fn known_files(&self) -> Vec<(String, PathBuf)> {
        let contents = fs::read_dir(&self.folder.history).into_iter().flatten().flatten();
        contents
            .filter_map(|item| {
                let name = item.file_name().into_string().ok()?;
                let device = name.strip_prefix("known.")?.strip_suffix(".json")?;
                is_device(device).then(|| (device.to_string(), item.path()))
            })
            .collect()
    }

    /// All that have been on this folder. Each list is read again only when it is
    /// another one than the last time: it names every note.
    pub fn other_pcs(&self) -> io::Result<OtherPcs> {
        let now = self.now();
        let mut names: Vec<String> = Vec::new();
        match fs::read_dir(&self.folder.history) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            contents => {
                for item in contents? {
                    names.extend(item?.file_name().into_string());
                }
            }
        }
        // The lists last, which say more than the others.
        names.sort_by_key(|name| name.starts_with("known."));
        let mut heard = unpoisoned(&self.others);
        let mut pcs = OtherPcs::new();
        for name in &names {
            let month = log_of(name);
            let Some(device) = month.map(|(_, device)| device).or_else(|| owner_of(name)) else { continue };
            if device == self.folder.device {
                continue;
            }
            let last = heard.get(device).copied();
            let keeps_for = |said: Said| said.days.unwrap_or(UNSAID_DAYS.max(self.options.days));
            let days = last.map_or(HistoryOptions::MOST_DAYS, |(_, said)| keeps_for(said));
            let new = OtherPc { at: i64::MIN, days, is_used: false, writes: false, said: None };
            let pc = pcs.entry(device.to_string()).or_insert(new);
            if let Some((month, _)) = month {
                pc.writes = true;
                pc.at = pc.at.max(span_of(month).map_or(now, |(_, over)| over));
                continue;
            }
            let file = self.folder.history.join(name);
            let Ok(info) = fs::metadata(&file) else {
                pc.at = pc.at.max(now);
                continue;
            };
            let written = modified(&file).unwrap_or(now);
            pc.at = pc.at.max(written);
            if !name.starts_with("known.") {
                continue;
            }
            let stamp = (written, info.len());
            let said = match last {
                Some((of, said)) if of == stamp => Some(said),
                _ => read_known::<IgnoredAny>(&file).map(|(said, _)| said),
            };
            if let Some(said) = said {
                heard.insert(device.to_string(), (stamp, said));
                (pc.at, pc.days, pc.said) = (written, keeps_for(said), Some(said));
            }
        }
        for pc in pcs.values_mut() {
            let counts_for = if pc.said.is_none() { UNREAD_USED_MS } else { pc.kept_for() + OTHERS_KEPT_MS };
            pc.is_used = now - pc.at <= counts_for;
        }
        Ok(pcs)
    }

    /// The longest anybody who uses this folder keeps old versions: until then
    /// nobody takes any away.
    pub fn longest_kept_for(&self, pcs: &OtherPcs) -> i64 {
        pcs.values().filter(|pc| pc.is_used).map(OtherPc::kept_for).fold(self.kept_for(), i64::max)
    }

    /// The same, also for what is left of a PC that may come back and that nobody
    /// knows the days of: its lines still name texts.
    pub fn named_for(&self, pcs: &OtherPcs) -> i64 {
        let left = pcs.values().filter(|pc| pc.writes && pc.said.is_none()).map(OtherPc::kept_for);
        left.fold(self.longest_kept_for(pcs), i64::max)
    }

    /// Whether a PC with a program from before was here not long ago.
    pub fn has_older_beside(&self) -> bool {
        let since = self.now() - OTHERS_KEPT_MS;
        let is_older = |pc: &OtherPc| pc.at >= since && pc.said.is_some_and(|said| !said.keeps);
        self.other_pcs().is_ok_and(|pcs| pcs.values().any(is_older))
    }

    /// Writes down from when on nothing was let go. `was` is what this PC said
    /// itself before now, `None` when it knew nothing of the folder.
    pub fn note_since(&self, was: Option<Said>) -> io::Result<()> {
        let now = self.now();
        let before = read_since(&self.folder.since_file(&self.folder.device));
        // As far back as a program from before keeps, when it was last here.
        let dropped = |said: &Said| said.time.min(now) - i64::from(UNSAID_DAYS) * DAY_MS;
        let since = match (was, before) {
            (None, _) => now,
            (Some(_), Some(before)) => before,
            // The look that is just done may have written the first line there is. What
            // it knew before that was still true then.
            (Some(was), None) => {
                let oldest = self.oldest_of_this_pc()?.map_or(was.time, |oldest| oldest.min(was.time));
                oldest.max(now - i64::from(UNSAID_DAYS) * DAY_MS)
            }
        };
        // Written while the clock was ahead, it would never be so.
        let mut since = since.min(now);
        let others = self.other_pcs()?.into_values().filter_map(|pc| pc.said);
        for said in others.chain(was).filter(|said| !said.keeps) {
            since = since.max(dropped(&said));
        }
        self.write_since(before, since)
    }

    /// When the oldest change was made that the logs of this PC still have.
    fn oldest_of_this_pc(&self) -> io::Result<Option<i64>> {
        let mut logs = log_files(&self.folder)?;
        logs.retain(|log| log.device == self.folder.device);
        logs.sort_by(|a, b| a.month.cmp(&b.month));
        for log in logs {
            let text = fs::read(&log.file)?;
            // The last line of an entry is the one that counts.
            let entries = text.split(|&b| b == b'\n').filter_map(entry_of).map(|entry| (entry.id.clone(), entry));
            let entries: BTreeMap<String, Entry> = entries.collect();
            if let Some(oldest) = entries.values().find(|entry| !entry.void && entry.action != Action::Forget) {
                return Ok(Some(oldest.time));
            }
        }
        Ok(None)
    }

    /// What is older than this goes for its age, or was never there.
    pub fn goes_back_to(&self, time: i64) -> io::Result<()> {
        let before = read_since(&self.folder.since_file(&self.folder.device));
        match self.write_since(before, before.unwrap_or(time).max(time)) {
            // Where there is none yet it is left for later, which says nothing that is not so.
            Err(error) if is_full(&error) => Ok(()),
            written => written,
        }
    }

    /// Asked when room is to be made, too, and then there may be none for a second
    /// file: this one is written where it stands.
    fn write_since(&self, before: Option<i64>, since: i64) -> io::Result<()> {
        if before == Some(since) {
            return Ok(());
        }
        let text = serde_json::to_vec(&Since { v: 1, time: since })?;
        let file = self.folder.since_file(&self.folder.device);
        let full = match self.folder.replace(&file, &text) {
            Err(error) if is_full(&error) => error,
            written => return written,
        };
        match OpenOptions::new().write(true).open(&file).and_then(|mut file| file.write_all(&text)) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Err(full),
            written => written,
        }
    }
}
