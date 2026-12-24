//! Keeping the history small, and erasing what is known of a file.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::files::{DAY_MS, TEMPORARY, is_hash, modified, span_of};
use super::logs::{Names, entry_of, log_files, seen_by, texts_of};
use super::outside::read_known;
use super::record::{Recorder, refused, unpoisoned};
use super::{Action, By, Entry};
use crate::access::Access;
use crate::accounts::errno_name;
use crate::common::util::sha256_hex;
use crate::common::{ActorKind, VaultError};

/// Before every log there is.
const EVERY_MONTH: &str = "0000-01";
const SWEEP_EVERY_MS: i64 = DAY_MS;
/// The first look comes a little after the start, which has enough to do.
const FIRST_SWEEP_MS: i64 = 60_000;
/// Logs of a month that is over may still get a line of saves that began in it.
const MONTH_OVER_MS: i64 = 2 * 60 * 60 * 1000;
/// What another PC left behind goes this long after it is too old.
const OTHERS_KEPT_MS: i64 = 30 * DAY_MS;
/// A text this young is never dropped for want of room: an AI that writes a lot
/// would push out what people wrote.
const NEVER_DROPPED_MS: i64 = 7 * DAY_MS;
/// A text that no log names may have come before the log that does.
const UNNAMED_KEPT_MS: i64 = 2 * DAY_MS;
/// What a process that was killed did not finish.
const UNFINISHED_KEPT_MS: i64 = DAY_MS;
/// How soon to count again when there was no room, and when old texts take too much.
const FULL_FOR_MS: i64 = 60_000;
const TOO_MUCH_FOR_MS: i64 = 60 * 60_000;

/// How much room the texts take that count: not those of the files as they are now.
#[derive(Debug, Default)]
pub(super) struct Room {
    /// All of them, and those too young to be dropped.
    counted: Option<(u64, u64)>,
    counted_at: i64,
    /// Written since. Some of it may not count.
    pub added: u64,
    pub full: bool,
    /// Whether an AI's change asked for the first count.
    asked: bool,
}

/// A note whose history is erased, and the texts nothing else needs.
pub struct Erased {
    /// Of the entry that says so.
    pub id: String,
    /// Every name the note had.
    pub names: Vec<String>,
    pub texts: HashSet<String>,
    pub count: usize,
}

impl Recorder {
    pub fn kept_for(&self) -> i64 {
        i64::from(self.options.days) * DAY_MS
    }

    fn limit(&self) -> u64 {
        u64::from(self.options.megabytes) * 1_000_000
    }

    /// Whether an AI has to wait until there is more room. Counting looks at
    /// every text, so it is done again only when that may change the answer.
    pub fn is_full(&self) -> bool {
        let now = self.now();
        let limit = self.limit();
        let mut ask = false;
        let count = {
            let room = &mut self.state().room;
            match room.counted {
                // A big history takes a while, and an AI is not made to wait for it.
                None => {
                    ask = !std::mem::replace(&mut room.asked, true);
                    false
                }
                Some((_, young)) if young + room.added > limit => {
                    room.added > limit / 100 || !(0..FULL_FOR_MS).contains(&(now - room.counted_at))
                }
                Some(_) => {
                    room.full = false;
                    false
                }
            }
        };
        if ask {
            self.wake();
        }
        if count && let Err(error) = self.make_room() {
            self.troubled(&mut self.state(), &error);
        }
        self.state().room.full
    }

    /// The texts of the files as every PC last saw them, of what is being written
    /// now, and of what is suggested. They stay whatever their age. Those another
    /// PC knows of the files in `without` do not count.
    fn in_use(&self, without: &[String]) -> io::Result<HashSet<String>> {
        let mut texts = HashSet::new();
        let mut state = self.state();
        self.load(&mut state);
        for (device, file) in self.known_files() {
            if (device != self.folder.device || !state.baseline)
                && let Some((_, files)) = read_known(&file)
            {
                texts.extend(files.into_iter().filter(|(path, _)| !without.contains(path)).map(|(_, hash)| hash));
            }
        }
        texts.extend(state.known.values().cloned());
        texts.extend(state.in_hand.keys().cloned());
        texts.extend(state.waiting.keys().cloned());
        texts.extend(state.runs.values().flat_map(|run| texts_of(&run.entry)).cloned());
        drop(state);
        // Last: one whose texts were in hand has its file by now.
        texts.extend(self.texts_suggested()?.waiting);
        Ok(texts)
    }

    /// `known.<device>.json` of every PC.
    fn known_files(&self) -> Vec<(String, PathBuf)> {
        let contents = fs::read_dir(&self.folder.history).into_iter().flatten().flatten();
        contents
            .filter_map(|item| {
                let name = item.file_name().into_string().ok()?;
                let device = name.strip_prefix("known.")?.strip_suffix(".json")?;
                (!device.contains('.')).then(|| (device.to_string(), item.path()))
            })
            .collect()
    }

    /// The texts the entries that still count name, and the settled suggestions,
    /// each with when it was last named.
    fn named(&self) -> io::Result<HashMap<String, i64>> {
        let runs = self.growing();
        let mut named = self.texts_suggested()?.settled;
        let mut logs = unpoisoned(&self.logs);
        logs.refresh(&self.folder, EVERY_MONTH)?;
        logs.walk(&runs, self.now() - self.kept_for(), &|_| true, |entry, _| {
            for hash in texts_of(entry) {
                let last = named.entry(hash.clone()).or_default();
                *last = (*last).max(entry.until.unwrap_or(entry.time));
            }
            true
        });
        Ok(named)
    }

    /// Counts the texts, and drops the oldest while they take too much room. An
    /// entry whose text is gone stays, and says so.
    pub fn make_room(&self) -> io::Result<()> {
        let _one = unpoisoned(&self.counting);
        let now = self.now();
        let limit = self.limit();
        let (added, holds) = {
            let state = self.state();
            (state.room.added, state.holds.is_some())
        };
        let in_use = self.in_use(&[])?;
        let mut texts: Vec<(i64, u64, PathBuf)> = self
            .named()?
            .into_iter()
            .filter(|(hash, _)| !in_use.contains(hash))
            .filter_map(|(hash, last)| {
                let file = self.folder.text_file(&hash)?;
                let size = fs::metadata(&file).ok()?.len();
                Some((last, size, file))
            })
            .collect();
        texts.sort();
        let youngest = now - NEVER_DROPPED_MS;
        let young = texts.iter().filter(|(last, ..)| *last >= youngest).map(|(_, size, _)| size).sum();
        let mut all: u64 = texts.iter().map(|(_, size, _)| size).sum();
        for (last, size, file) in texts {
            if all <= limit || last >= youngest || !holds {
                break;
            }
            // Used again a moment ago, it is young after all.
            if self.folder.drop_text(&file, youngest) {
                all -= size;
            }
        }
        let room = &mut self.state().room;
        room.added = room.added.saturating_sub(added);
        (room.counted, room.counted_at, room.asked, room.full) = (Some((all, young)), now, false, young > limit);
        Ok(())
    }

    pub fn sweep_when_due(&self, now: i64) {
        let limit = self.limit();
        let (sweep, count) = {
            let mut state = self.state();
            let last = *state.swept.get_or_insert(now + FIRST_SWEEP_MS - SWEEP_EVERY_MS);
            let sweep = state.holds.is_some() && state.complete && !(0..SWEEP_EVERY_MS).contains(&(now - last));
            if sweep {
                state.swept = Some(now);
            }
            let room = &state.room;
            let count = match room.counted {
                None => room.asked,
                Some((all, _)) => {
                    let rested = !(0..TOO_MUCH_FOR_MS).contains(&(now - room.counted_at));
                    state.holds.is_some() && all + room.added > limit && rested
                }
            };
            (sweep, count)
        };
        let done = if sweep {
            self.sweep()
        } else if count {
            self.make_room()
        } else {
            return;
        };
        if let Err(error) = done {
            self.troubled(&mut self.state(), &error);
        }
    }

    /// Takes away what is too old or that nothing names.
    pub fn sweep(&self) -> io::Result<()> {
        if !self.folder.is_there() {
            return Ok(());
        }
        let now = self.now();
        let oldest = now - self.kept_for();
        // Before the logs, which say what was erased.
        self.sweep_shelf(now)?;
        for log in log_files(&self.folder)? {
            let Some((_, over)) = span_of(&log.month) else { continue };
            if log.device != self.folder.device {
                if over < oldest - OTHERS_KEPT_MS {
                    let _ = fs::remove_file(&log.file);
                }
            } else if over + MONTH_OVER_MS / 2 < oldest {
                let _ = fs::remove_file(&log.file);
            } else if over + MONTH_OVER_MS < now {
                self.sweep_log(&log.file, oldest)?;
            }
        }
        for item in fs::read_dir(&self.folder.history)?.flatten() {
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            // One of a PC that is gone would keep its texts for ever.
            let of_other = [("known.", ".json"), ("watch.", ".lock")]
                .iter()
                .find_map(|(before, after)| name.strip_prefix(before)?.strip_suffix(after))
                .is_some_and(|device| device != self.folder.device);
            let kept = match name.starts_with(TEMPORARY) {
                true => UNFINISHED_KEPT_MS,
                false if of_other => self.kept_for() + OTHERS_KEPT_MS,
                false => continue,
            };
            if modified(&item.path()).is_some_and(|at| at < now - kept) {
                let _ = fs::remove_file(item.path());
            }
        }
        // Read again without what is gone, and so that a year does not stay in memory.
        unpoisoned(&self.logs).clear();
        self.make_room()?;
        let done = self.drop_unnamed(now);
        unpoisoned(&self.logs).clear();
        done
    }

    /// Writes a log of this PC again without what no longer counts.
    fn sweep_log(&self, file: &Path, oldest: i64) -> io::Result<()> {
        let text = fs::read(file)?;
        let counting: HashSet<String> = {
            let mut logs = unpoisoned(&self.logs);
            logs.refresh(&self.folder, EVERY_MONTH)?;
            let mut counting = HashSet::new();
            logs.walk(&HashMap::new(), oldest, &|_| true, |entry, _| {
                counting.insert(entry.id.clone());
                true
            });
            counting
        };
        let lines: Vec<&[u8]> = text.split(|&b| b == b'\n').filter(|line| !line.is_empty()).collect();
        let mut kept: Vec<&[u8]> = Vec::new();
        let mut last: HashSet<String> = HashSet::new();
        // From the end, since the last line of an entry is the one that counts.
        for line in lines.iter().rev() {
            let stays = match entry_of(line) {
                Some(Entry { id, .. }) if last.contains(&id) => false,
                Some(entry) => {
                    let is_erasing = entry.action == Action::Forget && entry.time >= oldest;
                    let stays = is_erasing || counting.contains(&entry.id);
                    last.insert(entry.id);
                    stays
                }
                // A newer version may have written it.
                None => serde_json::from_slice::<serde_json::Value>(line)
                    .is_ok_and(|value| value.is_object() && value["time"].as_i64().is_none_or(|time| time >= oldest)),
            };
            if stays {
                kept.push(line);
            }
        }
        if kept.len() == lines.len() {
            return Ok(());
        }
        let mut content = Vec::with_capacity(text.len());
        for line in kept.into_iter().rev() {
            content.push(b'\n');
            content.extend_from_slice(line);
            content.push(b'\n');
        }
        self.folder.replace(file, &content)
    }

    /// Takes away the texts nothing names, unless they came a moment ago.
    fn drop_unnamed(&self, now: i64) -> io::Result<()> {
        let mut in_use = self.in_use(&[])?;
        in_use.extend(self.named()?.into_keys());
        for folder in fs::read_dir(self.folder.history.join("texts")).into_iter().flatten().flatten() {
            self.keep_house();
            if self.state().holds.is_none() {
                return Ok(());
            }
            for item in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
                let name = item.file_name();
                let Some(name) = name.to_str() else { continue };
                let file = item.path();
                if name.starts_with(TEMPORARY) {
                    if modified(&file).is_some_and(|at| at < now - UNFINISHED_KEPT_MS) {
                        let _ = fs::remove_file(&file);
                    }
                    continue;
                }
                let Some(hash) = name.strip_suffix(".gz").filter(|hash| is_hash(hash)) else { continue };
                if !in_use.contains(hash) && modified(&file).is_some_and(|at| at < now - UNNAMED_KEPT_MS) {
                    self.drop_unless_named(hash, &file, now)?;
                }
            }
        }
        Ok(())
    }

    /// The last look, right before a text goes: a log may have come since that
    /// names it, or a change may be about to.
    pub fn drop_unless_named(&self, hash: &str, file: &Path, now: i64) -> io::Result<()> {
        let named = {
            let mut logs = unpoisoned(&self.logs);
            logs.refresh(&self.folder, EVERY_MONTH)?;
            logs.names_since(hash, now)
        };
        if !named && !self.state().in_hand.contains_key(hash) && !self.is_suggested(hash)? {
            self.folder.drop_text(file, now - UNNAMED_KEPT_MS);
        }
        Ok(())
    }

    pub fn forget(&self, path: &str, by: &By, can: &dyn Fn(&str, Access) -> bool) -> Result<usize, VaultError> {
        if by.actor.kind != ActorKind::Person {
            return Err(refused(403, "Only a person can erase history."));
        }
        let done = self.erase(path, by, can).and_then(|erased| {
            self.drop_erased(&erased)?;
            Ok(erased.count)
        });
        done.map_err(|error| {
            self.troubled(&mut self.state(), &error);
            refused(503, format!("The history of this note could not be erased. ({})", errno_name(&error)))
        })
    }

    /// Writes down that a note is erased, and finds the texts only it had.
    pub fn erase(&self, path: &str, by: &By, can: &dyn Fn(&str, Access) -> bool) -> io::Result<Erased> {
        self.folder.ready()?;
        let now = self.now();
        let _nobody_suggests = unpoisoned(&self.suggesting);
        let mut state = self.state();
        self.load(&mut state);
        self.end_run(&mut state, path, now);
        state.held.retain(|held| held.path != path);
        // What the file says now is not erased with what it said before.
        let present = self.folder.vault_file(path).map(fs::read);
        match present {
            Some(Ok(body)) => state.put(path, Some(sha256_hex(&body)), now),
            Some(Err(error)) if error.kind() == io::ErrorKind::NotFound => drop(state.take(path, now)),
            _ => {}
        }

        // A folder they may not change keeps its history, whatever was moved out
        // of it.
        let may_change = |entry: &Entry| seen_by(entry, &|path| can(path, Access::Write));
        let mut names = Names::of(path);
        let (mut count, mut is_first) = (0, true);
        {
            let mut logs = unpoisoned(&self.logs);
            logs.refresh(&self.folder, EVERY_MONTH)?;
            // Also what is too old to be listed: its text may still be there.
            logs.walk(&HashMap::new(), i64::MIN, &|_| true, |entry, _| {
                if names.is_about(entry, &may_change) {
                    if is_first {
                        // The clock of another PC may be ahead of this one's.
                        state.ids.follow(&entry.id);
                    }
                    is_first = false;
                    count += usize::from(seen_by(entry, &|path| can(path, Access::Read)));
                }
                true
            });
        }
        let names = names.names;
        if let Some(newest) = self.newest_suggested(&names)? {
            state.ids.follow(&newest);
        }
        let mut entry = Entry::plain(state.ids.next(now), Action::Forget, path, by.actor.clone());
        entry.names = names.clone();
        self.write(&mut state, &entry, true)?;
        state.room.counted = None;
        state.room.asked = true;
        state.room.full = false;
        drop(state);

        // Every line counts here, also one another took the place of: the texts
        // of the earlier minutes of joined saves are there too.
        let mut texts = self.erase_suggested(&names, &entry)?;
        for log in log_files(&self.folder)? {
            for line in fs::read(&log.file)?.split(|&b| b == b'\n').filter(|line| !line.is_empty()) {
                let Some(one) = entry_of(line).filter(|one| one.id < entry.id) else { continue };
                if names.contains(&one.path) || one.from.as_ref().is_some_and(|from| names.contains(from)) {
                    texts.extend(texts_of(&one).cloned());
                }
            }
        }
        let mut in_use = self.in_use(&names)?;
        in_use.extend(self.named()?.into_keys());
        texts.retain(|hash| !in_use.contains(hash));
        Ok(Erased { id: entry.id, names, texts, count })
    }

    /// Takes those texts away, but for one that another change took up since.
    pub fn drop_erased(&self, erased: &Erased) -> io::Result<()> {
        for hash in &erased.texts {
            if let Some(file) = self.folder.text_file(hash) {
                self.folder.drop_text_unless(&file, || {
                    // In hand first: whoever let go of it since has written its entry.
                    if self.state().in_hand.contains_key(hash) {
                        return Ok(true);
                    }
                    if self.is_suggested(hash)? {
                        return Ok(true);
                    }
                    let mut logs = unpoisoned(&self.logs);
                    logs.refresh(&self.folder, EVERY_MONTH)?;
                    Ok(logs.names_beside(hash, erased))
                })?;
            }
        }
        Ok(())
    }
}
