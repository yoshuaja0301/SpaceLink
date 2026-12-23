//! What an assistant can do with the vault. Each call reads the settings and
//! the vault anew, so a switch turned off, or a note edited, a moment ago
//! counts at once.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Local as Zone};

use crate::access::{Access, Level, clean, key};
use crate::client::{Over, Text, Vault, VaultError};
use crate::index::{Index, Note, answers, asked, strip_md, title};
use crate::local::Local;
use crate::{text, turn};

/// Where the notes are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// A folder on this PC, served on this loopback port while the app runs.
    /// While it does not, every assistant app has a server of its own on the
    /// folder, and `lock` is the file that keeps changes in turn (`turn`).
    Here { root: PathBuf, port: u16, token: String, lock: PathBuf },
    /// Another PC that shares its notes.
    Elsewhere { address: String, token: String },
}

/// What one call goes by.
#[derive(Debug, Clone)]
pub struct Settings {
    pub access: Access,
    pub place: Place,
}

/// Reads the settings, or says in a sentence why there is no memory now.
pub type Source = Box<dyn Fn() -> Result<Settings, String> + Send + Sync>;

/// What a tool answers: text for the assistant, or a sentence on what is wrong.
pub type Answer = Result<String, String>;

/// Who the reader is and what they prefer. Always told first.
pub const ABOUT: &str = "About me";
const GENERAL: &str = "General";
const CONVERSATIONS: &str = "Conversations";

/// Tokens of an answer, unless asked otherwise, and at most.
const RECALL: usize = 2000;
const OVERVIEW: usize = 1500;
const READ: usize = 6000;
const LARGEST: usize = 20_000;
const SMALLEST: usize = 200;
/// The most notes recall shows only the properties of: fifty meetings with the
/// same people would leave no room for what was said.
const PROPERTIES: usize = 8;

/// How long a change waits for the others.
const PATIENCE: Duration = Duration::from_secs(60);

/// Tries at a change while someone else is changing the same note.
const TRIES: usize = 5;

pub struct Memory {
    source: Source,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    local: Option<Local>,
    index: Index,
    shown: RefCell<HashMap<String, Shown>>,
}

/// What this assistant has read of a note: the version, and how far from the
/// start without a gap. Only a version read to its end may be replaced whole.
struct Shown {
    hash: String,
    to: usize,
}

/// One call's view: where, how far, and the notes as they are now.
struct View<'a> {
    vault: Vault,
    access: Access,
    index: &'a Index,
    shown: &'a RefCell<HashMap<String, Shown>>,
}

impl Memory {
    pub fn new(source: Source) -> Memory {
        Memory { source, state: Mutex::default() }
    }

    fn reading(&self, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        self.with(false, act)
    }

    fn changing(&self, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        self.with(true, act)
    }

    fn with(&self, changes: bool, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        let mut settings = (self.source)()?;
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let state = &mut *state;
        // Before looking whether the app runs, which it starts and stops in a
        // turn of its own, so that the answer holds until the change is made.
        let mut _turn = None;
        if let (true, Place::Here { lock, .. }) = (changes, &settings.place) {
            let taken = turn::take(lock, PATIENCE)
                .map_err(|error| format!("Could not save safely ({error}). Nothing was changed."))?;
            _turn = Some(taken.ok_or("Another AI app is still saving. Nothing was changed; try again in a moment.")?);
            // The port may be another one since.
            settings = (self.source)()?;
        }
        let vault = connect(&settings.place, &mut state.local)?;
        state
            .index
            .refresh(&vault, &settings.access)
            .map_err(|error| format!("Could not read the notes: {}.", said(&error)))?;
        act(&View { vault, access: settings.access, index: &state.index, shown: &state.shown })
    }

    pub fn overview(&self, max_tokens: Option<usize>) -> Answer {
        let budget = budget(max_tokens, OVERVIEW);
        self.reading(|view| view.overview(budget))
    }

    pub fn recall(&self, query: &str, folder: Option<&str>, max_tokens: Option<usize>) -> Answer {
        if text::words(query).is_empty() {
            return Err("Say what to look for in `query`, in a few words.".into());
        }
        let budget = budget(max_tokens, RECALL);
        self.reading(|view| view.recall(query, folder, budget))
    }

    pub fn remember(&self, what: &str, topic: Option<&str>) -> Answer {
        let what = what.trim();
        if what.is_empty() {
            return Err("There is nothing to remember in `text`.".into());
        }
        self.changing(|view| view.remember(what, topic.unwrap_or_default()))
    }

    pub fn read_note(&self, path: &str, offset: usize, max_tokens: Option<usize>) -> Answer {
        let budget = budget(max_tokens, READ);
        self.reading(|view| view.read_note(path, offset, budget))
    }

    pub fn write_note(&self, path: &str, content: &str, version: Option<&str>) -> Answer {
        if content.trim().is_empty() {
            return Err("`content` is empty. To take something out of a note, use edit_note.".into());
        }
        self.changing(|view| view.write_note(path, content, version))
    }

    pub fn edit_note(&self, path: &str, old: &str, new: &str, every: bool) -> Answer {
        if old.trim().is_empty() {
            return Err("`old_text` is empty. Copy the text to change from read_note.".into());
        }
        self.changing(|view| view.edit_note(path, old, new, every))
    }

    pub fn list_notes(&self, folder: Option<&str>, offset: usize, limit: usize) -> Answer {
        self.reading(|view| view.list_notes(folder, offset, limit.clamp(1, 200)))
    }

    pub fn links(&self, path: &str) -> Answer {
        self.reading(|view| view.links(path))
    }

    pub fn save_conversation(&self, name: &str, summary: &str) -> Answer {
        let summary = summary.trim();
        let name = file_name(name);
        if summary.is_empty() || name.is_empty() {
            return Err("Give the conversation a `title` and a `summary`.".into());
        }
        self.changing(|view| view.save_conversation(&name, summary))
    }
}

/// The running app when there is one, else a server of our own. Ours stops as
/// soon as the app is back: two would each keep their own order of writes.
fn connect(place: &Place, local: &mut Option<Local>) -> Result<Vault, String> {
    match place {
        Place::Elsewhere { address, token } => {
            *local = None;
            let vault = Vault::new(address, token);
            if !vault.is_there() {
                return Err(format!(
                    "The PC that has the notes does not answer at {address}. SpaceLink must be running there, with sharing on."
                ));
            }
            Ok(vault)
        }
        Place::Here { root, port, token, .. } => {
            let app = Vault::new(&format!("http://127.0.0.1:{port}"), token);
            // The name is asked too: another vault's server may hold the port.
            if *port != 0 && app.is_there() && app.name().is_ok() {
                *local = None;
                return Ok(app);
            }
            if local.as_ref().is_none_or(|local| local.root() != root) {
                *local = None;
                *local = Some(Local::start(root).map_err(|why| format!("Could not open the notes: {why}."))?);
            }
            let local = local.as_ref().expect("started above");
            Ok(Vault::new(&local.address(), local.token()))
        }
    }
}

impl View<'_> {
    fn overview(&self, budget: usize) -> Answer {
        let access = &self.access;
        let folder = access.folder();
        let mut out = String::new();
        let name = self.vault.name().unwrap_or_default();
        let reach = match access.level() {
            Level::Memory => format!("You can see and change only the folder `{folder}/`."),
            Level::Read => format!("You can read these notes, and change only those in `{folder}/`."),
            Level::Full => "You can read and change these notes.".to_string(),
        };
        let _ = writeln!(out, "Vault \"{name}\": {}. {reach}", many(self.index.len(), "note"));
        let notes = self.index.by_date();
        let (talks, topics): (Vec<&Note>, Vec<&Note>) =
            notes.into_iter().filter(|note| access.in_memory(&note.path)).partition(|note| self.is_talk(&note.path));
        if topics.is_empty() && talks.is_empty() {
            let _ =
                writeln!(out, "\nNothing is remembered yet. Use `remember` for what should outlast this conversation.");
            return Ok(out);
        }
        if !topics.is_empty() {
            let _ = writeln!(out, "\n# Topics, newest first");
            for note in topics.iter().take(40) {
                let _ = writeln!(out, "- {} ({})", note.path, day(note.mtime));
            }
            if topics.len() > 40 {
                let _ = writeln!(out, "- and {} more: see list_notes", topics.len() - 40);
            }
        }
        if !talks.is_empty() {
            let _ = writeln!(out, "\n# Saved conversations, newest first");
            for note in talks.iter().take(8) {
                let _ = writeln!(out, "- {}", note.path);
            }
        }
        let mut out = text::within(&out, budget).to_string();
        // What they say, as far as the budget goes: who the reader is, then the newest.
        let about = key(&format!("{folder}/{ABOUT}.md"));
        let (first, rest): (Vec<&Note>, Vec<&Note>) = topics.into_iter().partition(|note| key(&note.path) == about);
        for note in first.into_iter().chain(rest) {
            let left = budget.saturating_sub(text::tokens(&out));
            if left < 80 {
                break;
            }
            let body = note.text[text::front_matter(&note.text).end..].trim();
            // The end is the newest part of a memory.
            let (cut, body) = ending(body, left - 60);
            let _ = write!(out, "\n## {}{}\n{body}\n", note.path, if cut { " (its end)" } else { "" });
        }
        Ok(out)
    }

    fn recall(&self, query: &str, folder: Option<&str>, budget: usize) -> Answer {
        let inside = folder_filter(folder)?;
        if let Some(folder) = folder.map(str::trim)
            && self.index.len() > 0
            && !self.index.notes().any(|note| inside(&note.path))
        {
            return Ok(format!(
                "There are no notes in \"{folder}\" you can read. Leave `folder` out to look everywhere."
            ));
        }
        let hits = self.index.search(query, &self.access, Zone::now().timestamp_millis(), &inside);
        let Some(best) = hits.first().map(|hit| hit.score) else {
            let place =
                if folder.is_some_and(|folder| !folder.trim().is_empty()) { "that folder" } else { "the notes" };
            return Ok(format!("Nothing about \"{}\" in {place}. Other words may find it.", query.trim()));
        };
        let asked = asked(query);
        let mut out = String::new();
        let mut shown: Vec<(&Note, usize)> = Vec::new();
        let (mut left_out, mut properties) = (0, 0);
        for hit in &hits {
            // Far weaker than the best is noise.
            if hit.score < best * 0.2 {
                break;
            }
            let of_note = shown.iter().filter(|(note, _)| note.path == hit.note.path).count();
            let left = budget.saturating_sub(text::tokens(&out) + 120);
            if of_note >= 3 || left < 60 || (hit.beside() && properties >= PROPERTIES) {
                left_out += 1;
                continue;
            }
            let passage = &hit.note.passages[hit.passage];
            let whole = hit.note.text[passage.range.clone()].trim();
            let part = around(whole, left, &asked);
            if part.is_empty() && !whole.is_empty() {
                left_out += 1;
                continue;
            }
            shown.push((hit.note, hit.passage));
            properties += usize::from(hit.beside());
            let mut head = format!("## {}", hit.note.path);
            for heading in &passage.headings {
                let _ = write!(head, " > {heading}");
            }
            let before = if whole.starts_with(part) { "" } else { "[…] " };
            let after = if whole.ends_with(part) { "" } else { " […]" };
            let part = if whole.is_empty() { "(the note is empty)" } else { part };
            let _ = write!(out, "{head} ({})\n{before}{part}{after}\n\n", day(hit.note.mtime));
        }
        let related = self.related(&shown);
        if !related.is_empty() {
            let _ = writeln!(out, "Linked notes: {}", related.join(", "));
        }
        if left_out > 0 {
            let _ = writeln!(out, "{} more left out; ask for something narrower to see them.", many(left_out, "match"));
        }
        Ok(out)
    }

    /// Notes the found ones link to or are linked from, not shown already.
    fn related(&self, shown: &[(&Note, usize)]) -> Vec<String> {
        let mut found: Vec<String> = Vec::new();
        let mut from: Vec<&str> = Vec::new();
        for (note, _) in shown {
            if from.contains(&note.path.as_str()) || from.len() == 3 {
                continue;
            }
            from.push(&note.path);
            let out = note.links.iter().filter_map(|link| self.index.find(link));
            for other in out.chain(self.index.backlinks(note)) {
                if found.len() < 10 && !found.contains(&other.path) && !shown.iter().any(|(n, _)| n.path == other.path)
                {
                    found.push(other.path.clone());
                }
            }
        }
        found
    }

    /// The note of a topic: the one that is meant when it is there, named by
    /// itself or by its path, as the overview shows it; else a new one.
    fn topic(&self, asked: &str) -> Result<String, String> {
        let folder = self.access.folder();
        let bare = strip_md(asked.trim()).trim_matches('/');
        for path in [format!("{bare}.md"), format!("{folder}/{bare}.md")] {
            if self.access.in_memory(&path) {
                match self.spelled(&path) {
                    Ok(path) if self.index.get(&path).is_some() => return Ok(path),
                    _ => {}
                }
            }
        }
        let inside = self.access.in_memory(bare).then(|| clean(bare)).flatten();
        let bare = inside.map_or(bare.to_string(), |path| {
            path.split('/').skip(folder.split('/').count()).collect::<Vec<_>>().join("/")
        });
        let name = file_name(&bare);
        self.spelled(&format!("{folder}/{}.md", if name.is_empty() { GENERAL } else { &name }))
    }

    fn remember(&self, what: &str, topic: &str) -> Answer {
        let path = self.topic(topic)?;
        let topic = title(&path);
        let entry = entry(what, &Zone::now().format("%Y-%m-%d").to_string());
        let mut known = false;
        self.change(&path, |now| {
            let Some(now) = now else {
                return Ok(Some(format!("# {topic}\n\n{entry}\n")));
            };
            known = holds(&now.text, what);
            Ok((!known).then(|| append(&now.text, &entry)))
        })?;
        Ok(if known { format!("{path} already says so.") } else { format!("Remembered in {path}.") })
    }

    fn save_conversation(&self, name: &str, summary: &str) -> Answer {
        let now = Zone::now();
        let date = now.format("%Y-%m-%d").to_string();
        let path = self.spelled(&format!("{}/{CONVERSATIONS}/{date} {name}.md", self.access.folder()))?;
        let (mut added, mut said) = (false, false);
        self.change(&path, |there| {
            let Some(there) = there else {
                return Ok(Some(format!("---\ndate: {date}\ntags: [conversation]\n---\n# {name}\n\n{summary}\n")));
            };
            added = true;
            // Said again, as after an answer that got lost.
            let now_there = there.text.replace("\r\n", "\n");
            said = now_there.trim_end().ends_with(&format!("\n\n{}", summary.replace("\r\n", "\n")));
            Ok((!said).then(|| append(&there.text, &format!("\n## {}\n\n{summary}", now.format("%H:%M")))))
        })?;
        Ok(if said {
            format!("It is saved there already: {path}.")
        } else if added {
            format!("Added to {path}, which was there already.")
        } else {
            format!("Saved as {path}.")
        })
    }

    fn read_note(&self, path: &str, offset: usize, budget: usize) -> Answer {
        let note = self.note(path)?;
        let start = text::floor(&note.text, offset);
        let rest = &note.text[start..];
        let part = text::within(rest, budget);
        let mut out = format!("{} (version {}, changed {})", note.path, short(&note.hash), day(note.mtime));
        if start > 0 {
            let _ = write!(out, ", from offset {start}");
        }
        let end = start + part.len();
        self.show(note, start, end);
        if end < note.text.len() {
            let _ =
                write!(out, ", cut at offset {end} of {}: call again with offset {end} for the rest", note.text.len());
        }
        let _ = write!(out, "\n---\n{part}");
        Ok(out)
    }

    /// Notes down that the assistant has read this part.
    fn show(&self, note: &Note, start: usize, end: usize) {
        let mut shown = self.shown.borrow_mut();
        let known = shown.entry(note.path.clone()).or_insert(Shown { hash: String::new(), to: 0 });
        if known.hash != note.hash {
            *known = Shown { hash: note.hash.clone(), to: 0 };
        }
        if start <= known.to {
            known.to = known.to.max(end);
        }
    }

    /// How far the assistant has read this version.
    fn read_to(&self, path: &str, hash: &str) -> Option<usize> {
        self.shown.borrow().get(path).filter(|shown| shown.hash == hash).map(|shown| shown.to)
    }

    fn write_note(&self, path: &str, content: &str, version: Option<&str>) -> Answer {
        let path = self.spelled(&with_md(path))?;
        let version = version.map(str::trim).filter(|version| !version.is_empty());
        let there = match self.vault.read(&path) {
            Ok(there) => Some(there),
            Err(VaultError::NotFound) => None,
            Err(error) => return Err(failed(&path, &error)),
        };
        let over = match (&there, version) {
            (None, None) => Over::Nothing,
            (None, Some(_)) => return Err(format!("{path} is not there any more. Leave `version` out to create it.")),
            (Some(_), None) => {
                return Err(format!(
                    "{path} exists already. Read it with read_note and pass its `version` to replace it, or change a part with edit_note."
                ));
            }
            (Some(there), Some(version)) if is_version(version, &there.hash) => {
                let to = self.read_to(&path, &there.hash).unwrap_or(0);
                if to < there.text.len() {
                    return Err(format!(
                        "You have not read all of {path}. Nothing was saved. Go on with read_note from offset {to}, or change a part with edit_note."
                    ));
                }
                Over::Version(&there.hash)
            }
            (Some(_), Some(_)) => return Err(changed(&path)),
        };
        match self.vault.write(&path, content, over) {
            Ok(hash) => {
                let done = if there.is_some() { "Replaced" } else { "Created" };
                self.shown.borrow_mut().insert(path.clone(), Shown { hash: hash.clone(), to: content.len() });
                Ok(format!("{done} {path} (version {}).", short(&hash)))
            }
            Err(VaultError::Conflict) => Err(changed(&path)),
            Err(error) => Err(failed(&path, &error)),
        }
    }

    fn edit_note(&self, path: &str, old: &str, new: &str, every: bool) -> Answer {
        let path = self.spelled(&self.note(path)?.path)?;
        let mut times = 0;
        // The length of the new text, when the old one was read to its end.
        let mut read = None;
        let hash = self.change(&path, |now| {
            let Some(now) = now else { return Err(format!("{path} is not there any more.")) };
            let (text, n) = replace(&now.text, old, new, every).map_err(|why| format!("{path}: {why}"))?;
            times = n;
            read = self.read_to(&path, &now.hash).filter(|to| *to >= now.text.len()).map(|_| text.len());
            Ok(Some(text))
        })?;
        let done = format!("Changed {} in {path}", many(times, "place"));
        Ok(match (hash, read) {
            (Some(hash), Some(to)) => {
                let done = format!("{done} (version {}).", short(&hash));
                self.shown.borrow_mut().insert(path, Shown { hash, to });
                done
            }
            // Its version would pass for one that was read.
            _ => format!(
                "{done}. The rest of the note may differ from what you know: read it before you replace it whole."
            ),
        })
    }

    fn list_notes(&self, folder: Option<&str>, offset: usize, limit: usize) -> Answer {
        let inside = folder_filter(folder)?;
        let notes: Vec<&Note> = self.index.by_date().into_iter().filter(|note| inside(&note.path)).collect();
        if notes.is_empty() {
            return Ok("There are no notes there.".into());
        }
        let mut out = format!("{}, the one changed last first:\n", many(notes.len(), "note"));
        for note in notes.iter().skip(offset).take(limit) {
            let _ = write!(out, "- {} ({})", note.path, day(note.mtime));
            for tag in note.tags.iter().take(5) {
                let _ = write!(out, " #{tag}");
            }
            out.push('\n');
        }
        let next = offset.saturating_add(limit);
        if next < notes.len() {
            let _ = writeln!(out, "Call again with offset {next} for the next ones.");
        }
        Ok(out)
    }

    fn links(&self, path: &str) -> Answer {
        let note = self.note(path)?;
        let mut out = format!("{}\n\nLinks to:\n", note.path);
        for link in &note.links {
            match self.index.find(link) {
                Some(to) => writeln!(out, "- {}", to.path),
                None => writeln!(out, "- [[{link}]] (no such note)"),
            }
            .ok();
        }
        if note.links.is_empty() {
            out.push_str("- nothing\n");
        }
        out.push_str("\nLinked from:\n");
        let from = self.index.backlinks(note);
        for other in &from {
            let _ = writeln!(out, "- {}", other.path);
        }
        if from.is_empty() {
            out.push_str("- nothing\n");
        }
        Ok(text::within(&out, READ).to_string())
    }

    fn is_talk(&self, path: &str) -> bool {
        let folder = key(&format!("{}/{CONVERSATIONS}", self.access.folder())).unwrap_or_default();
        key(path).is_some_and(|path| path.starts_with(&folder))
    }

    fn note(&self, path: &str) -> Result<&Note, String> {
        self.index.find(path).ok_or_else(|| {
            format!("There is no note \"{}\" you can read. recall or list_notes finds notes.", path.trim())
        })
    }

    /// The path to write to, as the vault spells it if the note is there in
    /// other capitals, once it is known to be allowed.
    fn spelled(&self, path: &str) -> Result<String, String> {
        let path = clean(path.trim()).ok_or_else(|| {
            format!("SpaceLink cannot save to \"{path}\". No name in a path may be `..` or end with a dot or a space.")
        })?;
        if !self.access.can_write(&path) {
            return Err(match self.access.level() {
                Level::Full => format!("You may not write \"{path}\"."),
                _ => format!("You may write only in the folder `{}/`, not \"{path}\".", self.access.folder()),
            });
        }
        if self.index.get(&path).is_some() {
            return Ok(path);
        }
        let wanted = key(&path);
        if let Some(note) = self.index.notes().find(|note| key(&note.path) == wanted) {
            return Ok(note.path.clone());
        }
        // A new note goes to the folder that is there: `memory/` beside
        // `Memory/` would be two on this PC and one on the next.
        let parts: Vec<&str> = path.split('/').collect();
        for depth in (1..parts.len()).rev() {
            let folder = parts[..depth].join("/");
            let wanted = key(&folder);
            let mut there = None;
            for note in self.index.notes() {
                let Some((end, _)) = note.path.match_indices('/').nth(depth - 1) else { continue };
                let other = &note.path[..end];
                if other == folder {
                    return Ok(path);
                }
                if there.is_none() && key(other) == wanted {
                    there = Some(other);
                }
            }
            if let Some(there) = there {
                return Ok(format!("{there}/{}", parts[depth..].join("/")));
            }
        }
        Ok(path)
    }

    /// Reads a note, has `edit` make its new text (`None` leaves it), and saves
    /// it only over the version that was read. When someone else got in first,
    /// their version is edited instead. Returns the new hash, if it was changed.
    fn change(
        &self,
        path: &str,
        mut edit: impl FnMut(Option<&Text>) -> Result<Option<String>, String>,
    ) -> Result<Option<String>, String> {
        for _ in 0..TRIES {
            let there = match self.vault.read(path) {
                Ok(there) => Some(there),
                Err(VaultError::NotFound) => None,
                Err(error) => return Err(failed(path, &error)),
            };
            let Some(text) = edit(there.as_ref())? else { return Ok(None) };
            let over = there.as_ref().map_or(Over::Nothing, |there| Over::Version(&there.hash));
            match self.vault.write(path, &text, over) {
                Ok(hash) => return Ok(Some(hash)),
                Err(VaultError::Conflict) => {}
                Err(error) => return Err(failed(path, &error)),
            }
        }
        Err(format!("{path} is being changed by someone else right now. Nothing was saved; try again in a moment."))
    }
}

fn budget(asked: Option<usize>, usual: usize) -> usize {
    asked.unwrap_or(usual).clamp(SMALLEST, LARGEST)
}

fn many(n: usize, what: &str) -> String {
    let plural = if what.ends_with("ch") { "es" } else { "s" };
    if n == 1 { format!("1 {what}") } else { format!("{n} {what}{plural}") }
}

fn failed(path: &str, error: &VaultError) -> String {
    format!("{path} could not be read or saved: {}.", said(error))
}

/// An error, to go on after: the server's own sentences end with a full stop.
fn said(error: &VaultError) -> String {
    error.to_string().trim_end_matches('.').to_string()
}

fn changed(path: &str) -> String {
    format!(
        "{path} was changed since you read it. Nothing was saved. Read it again, keep what changed, and use the new `version`."
    )
}

/// A note's day, in this PC's time zone.
fn day(mtime: i64) -> String {
    DateTime::from_timestamp_millis(mtime)
        .map(|time| time.with_timezone(&Zone).format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

/// Enough of a hash to tell versions apart, for less to read and copy.
fn short(hash: &str) -> &str {
    hash.get(..12).unwrap_or(hash)
}

fn is_version(version: &str, hash: &str) -> bool {
    version.len() >= 8 && hash.starts_with(version)
}

fn with_md(path: &str) -> String {
    let path = path.trim();
    if strip_md(path).len() < path.len() { path.to_string() } else { format!("{path}.md") }
}

/// A name a file can have everywhere, and a `[[link]]` can hold.
fn file_name(name: &str) -> String {
    let name: String = strip_md(name.trim())
        .chars()
        .map(|c| if c.is_control() || r#"\/:*?"<>|#^[]"#.contains(c) { ' ' } else { c })
        .collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = name.trim_start_matches(['.', ' ']);
    text_start(name, 80).trim_end_matches(['.', ' ']).to_string()
}

fn text_start(text: &str, chars: usize) -> &str {
    text.char_indices().nth(chars).map_or(text, |(at, _)| &text[..at])
}

/// A dated list item; further lines are indented under it.
fn entry(what: &str, date: &str) -> String {
    let what = what.strip_prefix("- ").unwrap_or(what).replace("\r\n", "\n");
    let mut lines = what.lines();
    let mut out = format!("- {date}: {}", lines.next().unwrap_or_default().trim());
    for line in lines {
        out.push('\n');
        if !line.trim().is_empty() {
            out.push_str("  ");
            out.push_str(line.trim_end());
        }
    }
    out
}

/// Whether a note ends with this very memory, whatever day it is from. One
/// further up does not count: what was so, and then was not, can be so again.
fn holds(note: &str, what: &str) -> bool {
    let wanted = entry(what, "");
    let wanted = wanted.trim_start_matches("- : ");
    let note = note.replace("\r\n", "\n");
    note.match_indices(wanted).any(|(at, _)| {
        let before = note[..at].rsplit('\n').next().unwrap_or_default();
        let after = &note[at + wanted.len()..];
        // A whole item, not a part of a longer one.
        let starts = before.strip_prefix("- ").is_some_and(|b| {
            b.is_empty() || (b.ends_with(": ") && b[..b.len() - 2].chars().all(|c| c.is_ascii_digit() || c == '-'))
        });
        starts && after.trim().is_empty()
    })
}

/// `more` as lines of its own at the end, with the line breaks the note uses.
fn append(note: &str, more: &str) -> String {
    let line = if note.contains("\r\n") { "\r\n" } else { "\n" };
    let gap = if note.is_empty() || note.ends_with('\n') { "" } else { line };
    let more = more.replace("\r\n", "\n").replace('\n', line);
    format!("{note}{gap}{more}{line}")
}

/// The last whole lines of `text` that fit, and whether something was cut.
fn ending(text: &str, budget: usize) -> (bool, &str) {
    if text::tokens(text) <= budget {
        return (false, text);
    }
    let mut start = text.len();
    while let Some(line) = text[..start].trim_end_matches('\n').rfind('\n').map(|at| at + 1).or(Some(0)) {
        if line == start || text::tokens(&text[line..]) > budget {
            break;
        }
        start = line;
    }
    if start == text.len() {
        // Not even the last line fits: its start, not that of the text.
        let last = text.trim_end().rfind('\n').map_or(0, |at| at + 1);
        return (true, text::within(&text[last..], budget));
    }
    (true, &text[start..])
}

/// The part of `text` that fits and holds the most of what was asked, from its
/// start when that will do.
fn around<'a>(text: &'a str, budget: usize, asked: &[String]) -> &'a str {
    if text::tokens(text) <= budget {
        return text;
    }
    // Sentences, for a paragraph is one line.
    let mut pieces = vec![0];
    for (at, c) in text.char_indices() {
        let next = at + c.len_utf8();
        if matches!(c, '\n' | '。' | '！' | '？') || (c == ' ' && text[..at].ends_with(['.', '!', '?'])) {
            pieces.push(next);
        }
    }
    pieces.push(text.len());
    let mut best = (0.0, 0);
    for nth in 0..pieces.len() - 1 {
        let answer = answers(asked, &text[pieces[nth]..pieces[nth + 1]]);
        if answer > best.0 {
            best = (answer, nth);
        }
    }
    let (_, nth) = best;
    let piece = text[pieces[nth]..pieces[nth + 1]].trim_end();
    if text::tokens(piece) > budget {
        return window(piece, budget, asked);
    }
    if text::tokens(&text[..pieces[nth + 1]]) <= budget {
        return text::within(text, budget).trim_end();
    }
    // Back as far as the rest still fits.
    let start = (0..=nth).rev().take_while(|n| *n == nth || text::tokens(&text[pieces[*n]..]) <= budget).last();
    text::within(&text[pieces[start.unwrap_or(nth)]..], budget).trim_end()
}

/// The part of one long sentence, or of a list without any, that fits and holds
/// the most of what was asked.
fn window<'a>(piece: &'a str, budget: usize, asked: &[String]) -> &'a str {
    let head = text::within(piece, budget);
    let step = (head.len() / 4).max(1);
    let mut best = (answers(asked, head), head);
    for at in (step..piece.len()).step_by(step) {
        let at = text::floor(piece, at);
        // From the start of a word, when one is near.
        let near = text::floor(piece, at.saturating_sub(step / 2));
        let start = piece[near..at].rfind(' ').map_or(at, |space| near + space + 1);
        let part = text::within(&piece[start..], budget);
        let answer = answers(asked, part);
        if answer > best.0 {
            best = (answer, part);
        }
        if start + part.len() == piece.len() {
            break;
        }
    }
    best.1.trim_end()
}

/// Puts `new` in the place of `old`, which has to be there once, unless every
/// one is meant. A line that is taken out goes with its line break.
fn replace(text: &str, old: &str, new: &str, every: bool) -> Result<(String, usize), String> {
    let windows = |s: &str| s.replace("\r\n", "\n").replace('\n', "\r\n");
    let (mut old, mut new) = (old.to_string(), new.to_string());
    if text.contains("\r\n") {
        if !text.contains(&old) {
            old = windows(&old);
        }
        new = windows(&new);
    }
    let times = text.matches(&old).count();
    if times == 0 {
        return Err("`old_text` is not in the note. Copy it exactly from read_note; the note may have changed.".into());
    }
    if times > 1 && !every {
        return Err(format!(
            "`old_text` is there {times} times. Take in more of the text around it, or set `replace_all`."
        ));
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(&old) {
        out.push_str(&rest[..at]);
        out.push_str(&new);
        rest = &rest[at + old.len()..];
        if new.is_empty() && !old.ends_with('\n') && (out.is_empty() || out.ends_with('\n')) {
            rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n')).unwrap_or(rest);
        }
    }
    out.push_str(rest);
    Ok((out, times))
}

type Filter = Box<dyn Fn(&str) -> bool>;

/// Whether a path is in the folder asked for; every path when none was.
fn folder_filter(folder: Option<&str>) -> Result<Filter, String> {
    let Some(folder) = folder.map(str::trim).filter(|folder| !folder.trim_matches('/').is_empty()) else {
        return Ok(Box::new(|_| true));
    };
    let inside = key(folder).ok_or_else(|| format!("\"{folder}\" is not a folder."))?;
    Ok(Box::new(move |path| key(path).is_some_and(|path| path.len() > inside.len() && path.starts_with(&inside))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_memory_is_a_dated_item_once() {
        assert_eq!(entry("likes tea\n\nwith milk", "2026-01-02"), "- 2026-01-02: likes tea\n\n  with milk");
        let note = "# T\n\n- 2026-01-02: likes tea\n- 2026-01-03: likes tea with milk\n- plain\n";
        assert!(holds(note, "plain") && holds(note, "- plain"));
        let note = note.strip_suffix("- plain\n").unwrap();
        assert!(holds(note, "likes tea with milk"));
        assert!(!holds(note, "likes tea"), "not the newest: said again, it is true again");
        assert!(!holds(note, "tea with milk"));
        assert!(holds(&note.replace('\n', "\r\n"), "likes tea with milk"));
        assert!(!holds("- 2026-01-02: a\n\n  b\n", "a"));
        assert!(!holds("- 2026-01-02: a\n  b\n", "a"));
    }

    #[test]
    fn appending_keeps_the_note_as_it_was() {
        assert_eq!(append("a", "b"), "a\nb\n");
        assert_eq!(append("a\r\n", "b\nc"), "a\r\nb\r\nc\r\n");
        assert_eq!(append("", "b"), "b\n");
    }

    #[test]
    fn a_replacement_is_exact() {
        let text = "one\r\ntwo\r\none\r\n";
        assert!(replace(text, "one", "x", false).unwrap_err().contains("2 times"));
        assert!(replace(text, "three", "x", false).is_err());
        assert_eq!(replace(text, "one", "x", true).unwrap(), ("x\r\ntwo\r\nx\r\n".into(), 2));
        assert_eq!(replace(text, "one\ntwo", "a\nb", false).unwrap().0, "a\r\nb\r\none\r\n");
        assert_eq!(replace(text, "two", "", false).unwrap().0, "one\r\none\r\n");
        assert_eq!(replace("a b c\n", " b", "", false).unwrap().0, "a c\n");
    }

    #[test]
    fn a_topic_becomes_a_name_a_file_can_have() {
        assert_eq!(file_name(" ../Work: a/b? "), "Work a b");
        assert_eq!(file_name("Tea.md"), "Tea");
        assert_eq!(file_name("..."), "");
        assert_eq!(file_name(&"é".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn the_end_of_a_long_memory_is_kept() {
        let text = "- one two three\n- four five six\n- seven eight nine";
        assert_eq!(ending(text, 100), (false, text));
        assert_eq!(ending(text, 7), (true, "- seven eight nine"));
        assert!(ending(text, 3).1.starts_with("- seven"), "the start of the newest line");
    }

    #[test]
    fn what_was_asked_is_in_the_part_that_is_shown() {
        let text: String = (0..40).map(|n| format!("- fact {n} is about nothing much\n")).collect();
        let text = format!("{text}- Allergic to peanuts. {}", "And so on. ".repeat(30));
        let asked = asked("peanuts");
        for budget in [30, 100, 300] {
            let part = around(&text, budget, &asked);
            assert!(part.contains("peanuts") && text::tokens(part) <= budget, "{budget}: {part}");
        }
        assert!(text.ends_with(around(text.trim_end(), 250, &asked)) || around(&text, 250, &asked).contains("fact 39"));
        assert!(around(&text, 60, &["fact".into()]).starts_with("- fact 0"));
        assert_eq!(around("short", 60, &asked), "short");
        // Sentences without spaces between them, and a line without sentences.
        let chinese = format!("{}孩子对花生过敏。{}", "今天天气很好。".repeat(60), "没有别的事。".repeat(20));
        let one = format!("{}花生过敏{}", "天气很好，".repeat(120), "没有别的事，".repeat(20));
        let list = format!("{}peanuts, {}", "milk, rice, eggs, ".repeat(60), "salt, ".repeat(30));
        for (text, want) in [(&chinese, "花生过敏"), (&one, "花生过敏"), (&list, "peanuts")] {
            for budget in [60, 100, 300] {
                let part = around(text, budget, &super::asked(want));
                assert!(part.contains(want) && text::tokens(part) <= budget, "{budget}: {part}");
            }
        }
    }
}
