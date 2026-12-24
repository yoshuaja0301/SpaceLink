//! What an assistant may see and change. Every path that goes to or comes from
//! an assistant passes through [`Access`], and what it refuses is never told
//! apart from what does not exist.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use icu_normalizer::ComposingNormalizerBorrowed;
use serde::{Deserialize, Serialize};
use spacelink_server::access::{Access as Allowed, Rule, Rules, can};
use spacelink_server::common::ActorKind;
use spacelink_server::common::rules::fold_name;

use crate::index::strip_md;

/// The memory folder unless the reader names another.
pub const DEFAULT_FOLDER: &str = "Memory";

/// How far an assistant's reach goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Reads and writes the memory folder, and knows of nothing else.
    Memory,
    /// Reads every note, writes in the memory folder.
    #[default]
    Read,
    /// Reads and writes every note.
    Full,
}

/// The rules one call is held to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Access {
    level: Level,
    folder: String,
    memory: Folder,
    /// Everything but what is hidden.
    shown: Rules,
    /// What the server lets this app do, on top of all that. `None`: it keeps
    /// no rules.
    rules: Option<Rules>,
}

/// One folder and what is in it, by the server's own comparison of names, so
/// that what is hidden here is what is hidden there.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Folder {
    rules: Rules,
    depth: usize,
    /// How often its name ends with `.md`.
    notes: usize,
}

fn notes(name: &str) -> usize {
    std::iter::successors(Some(name), |name| Some(strip_md(name)).filter(|bare| bare != name)).count() - 1
}

impl Folder {
    fn new(folder: &str) -> Folder {
        let rules = rules(&[folder], Allowed::Write, Allowed::None);
        Folder { rules, depth: folder.split('/').count(), notes: notes(folder) }
    }

    /// Whether `path` is somewhere in it. Not so for the note beside it with its
    /// name, nor for a folder whose name is this one's with a dot at the end.
    fn holds(&self, path: &str) -> bool {
        let Some(path) = tidy(path) else { return false };
        let mut parts = path.split('/');
        let mut last = "";
        let same = parts.by_ref().take(self.depth).all(|part| {
            last = part;
            !part.ends_with(['.', ' '])
        });
        // A rule for `Memory` is one for all that is in `Memory.md/` too.
        let same = same && notes(last) == self.notes;
        same && parts.next().is_some() && can(Some(&self.rules), ActorKind::Ai, &path, Allowed::Write)
    }
}

fn rules(folders: &[&str], in_them: Allowed, elsewhere: Allowed) -> Rules {
    let rule = |folder: &str, access| Rule { folder: folder.to_string(), access };
    let mut list = vec![rule("", elsewhere)];
    list.extend(folders.iter().map(|folder| rule(folder, in_them)));
    Rules::new(list)
}

impl Access {
    /// `folder` is the memory folder; `hidden` are folders (or notes) no
    /// assistant sees, whatever the level says.
    pub fn new(level: Level, folder: &str, hidden: &[String]) -> Self {
        let folder = clean(folder.trim()).unwrap_or_else(|| DEFAULT_FOLDER.to_string());
        // One that is no path would hide everything.
        let hidden: Vec<String> = hidden.iter().filter_map(|path| tidy(path.trim())).collect();
        let hidden: Vec<&str> = hidden.iter().map(String::as_str).collect();
        let shown = rules(&hidden, Allowed::None, Allowed::Write);
        Access { level, memory: Folder::new(&folder), folder, shown, rules: None }
    }

    /// Held to the server's rules for this app as well: the stricter counts. The
    /// server keeps them whatever is done here; known here, an assistant can be
    /// told what it may do before it tries.
    pub(crate) fn held_to(self, rules: Option<Rules>) -> Access {
        Access { rules, ..self }
    }

    pub fn level(&self) -> Level {
        self.level
    }

    /// The memory folder, without slashes around it.
    pub fn folder(&self) -> &str {
        &self.folder
    }

    /// Whether `path` is in the memory folder.
    pub fn in_memory(&self, path: &str) -> bool {
        self.memory.holds(path)
    }

    /// Whether `path` is in the folder `part` of the memory folder.
    pub(crate) fn in_part(&self, part: &str, path: &str) -> bool {
        Folder::new(&format!("{}/{part}", self.folder)).holds(path)
    }

    /// Whether `folder` is the memory folder, maybe in other letters.
    pub(crate) fn is_memory(&self, folder: &str) -> bool {
        folder.split('/').count() == self.memory.depth && self.memory.holds(&format!("{folder}/x"))
    }

    pub fn can_read(&self, path: &str) -> bool {
        !self.is_hidden(path)
            && (self.level != Level::Memory || self.in_memory(path))
            && self.rules_let(path, Allowed::Read)
    }

    pub fn can_write(&self, path: &str) -> bool {
        self.settings_let(path) && self.rules_let(path, Allowed::Write)
    }

    /// Whether a change of `path` may be sent: it is made, or kept until a person
    /// agrees to it.
    pub(crate) fn can_propose(&self, path: &str) -> bool {
        self.settings_let(path) && self.rules_let(path, Allowed::Propose)
    }

    fn settings_let(&self, path: &str) -> bool {
        clean(path).is_some() && !self.is_hidden(path) && (self.level == Level::Full || self.in_memory(path))
    }

    fn rules_let(&self, path: &str, level: Allowed) -> bool {
        can(self.rules.as_ref(), ActorKind::Ai, path, level)
    }

    /// Whether the settings are why `path` may not be changed, in that they leave
    /// only the memory folder: not a reason to give when that is closed too.
    pub(crate) fn only_in_memory(&self, path: &str) -> bool {
        self.level != Level::Full && !self.in_memory(path) && self.can_propose(&self.inside(&self.folder))
    }

    /// The path of some note in `folder`; in none that has a rule for `""`.
    pub(crate) fn inside(&self, folder: &str) -> String {
        if folder.is_empty() { "\u{1}.md".to_string() } else { format!("{folder}/\u{1}.md") }
    }

    /// In a sentence, what may be seen and changed. A folder that is kept back is
    /// not named, nor that there is one. `None`: nothing may be seen at all.
    pub(crate) fn reach(&self) -> Option<String> {
        // Every folder something is said about, and what is above it first.
        let mut folders: Vec<(Vec<String>, String)> = vec![(Vec::new(), String::new())];
        let named = self.rules.iter().flat_map(|rules| rules.list()).map(|rule| rule.folder.as_str());
        for folder in named.chain([self.folder.as_str()]).filter_map(tidy) {
            let parts = key(&folder).unwrap_or_default();
            if !folders.iter().any(|(known, _)| *known == parts) {
                folders.push((parts, folder));
            }
        }
        folders.sort_by_key(|(parts, _)| parts.len());
        let mut seen: Vec<(Vec<String>, String, Allowed)> = Vec::new();
        for (parts, folder) in folders {
            let some = self.inside(&folder);
            if self.can_read(&some) {
                let level = if self.can_write(&some) {
                    Allowed::Write
                } else if self.can_propose(&some) {
                    Allowed::Propose
                } else {
                    Allowed::Read
                };
                seen.push((parts, folder, level));
            }
        }
        // What may be done around a folder; `None` when that is not seen.
        let around = |parts: &[String]| {
            let above =
                |(other, ..): &&(Vec<String>, String, Allowed)| other.len() < parts.len() && parts.starts_with(other);
            seen.iter().rev().find(above).map(|(.., level)| *level)
        };
        let pick = |wanted: &dyn Fn(&[String], Allowed) -> bool| -> Vec<&str> {
            let some = seen.iter().filter(|(parts, _, level)| wanted(parts, *level));
            some.map(|(_, folder, _)| folder.as_str()).collect()
        };
        let read = pick(&|parts, _| around(parts).is_none());
        let changed = Some(Allowed::Write);
        let write = pick(&|parts, level| level == Allowed::Write && around(parts) != changed);
        let not = pick(&|parts, level| level != Allowed::Write && around(parts) == changed);
        let asks = pick(&|parts, level| level == Allowed::Propose && around(parts) != Some(level));
        let closed = pick(&|parts, level| level == Allowed::Read && around(parts) == Some(Allowed::Propose));
        let all = seen.first()?.0.is_empty();
        let but = if not.is_empty() { String::new() } else { format!(", but not those in {}", list(&not)) };
        let waits = match asks.as_slice() {
            [] => String::new(),
            ["", ..] => {
                let what = if write.is_empty() { "Every change" } else { "What you change elsewhere" };
                let but = if closed.is_empty() {
                    String::new()
                } else {
                    format!(", but {} you cannot change", list(&closed))
                };
                format!(" {what} waits until the user approves it{but}.")
            }
            some => format!(" A change in {} waits until the user approves it.", list(some)),
        };
        let reach = match (all, write.as_slice()) {
            (true, []) if !waits.is_empty() => "You can read these notes.".into(),
            (true, some) if asks.first() == Some(&"") => {
                format!("You can read these notes, and change those in {}{but}.", list(some))
            }
            (false, []) if !waits.is_empty() => format!("You can see only the {}.", folders_of(&read)),
            (true, []) => "You can read these notes, but not change any of them.".into(),
            (true, [""]) if not.is_empty() => "You can read and change these notes.".into(),
            (true, ["", more @ ..]) => {
                let more =
                    if more.is_empty() { String::new() } else { format!(" Those in {} you can change.", list(more)) };
                format!("You can read these notes, and change all but those in {}.{more}", list(&not))
            }
            (true, some) => format!("You can read these notes, and change only those in {}{but}.", list(some)),
            (false, []) => format!("You can see only the {}, and change nothing there.", folders_of(&read)),
            (false, some) if some == read => format!("You can see and change only the {}{but}.", folders_of(&read)),
            (false, some) => {
                format!("You can see only the {}, and change only the notes in {}{but}.", folders_of(&read), list(some))
            }
        };
        Some(format!("{reach}{waits}"))
    }

    /// `Private/Diary` hides the note `Private/Diary.md` too. A path that cannot
    /// be compared is hidden: nothing is let through for being spelled oddly.
    fn is_hidden(&self, path: &str) -> bool {
        !can(Some(&self.shown), ActorKind::Ai, path, Allowed::Read)
    }
}

/// The most folders named in a sentence.
const NAMED: usize = 8;

/// `A/`, `B/` and `C/`, each as code; a note goes without the slash.
fn list(folders: &[&str]) -> String {
    let as_code = |folder: &&str| {
        let is_note = folder.to_ascii_lowercase().ends_with(".md");
        format!("`{folder}{}`", if is_note { "" } else { "/" })
    };
    let mut named: Vec<String> = folders.iter().take(NAMED).map(as_code).collect();
    if folders.len() > NAMED {
        named.push(format!("{} more", folders.len() - NAMED));
    }
    match named.split_last() {
        Some((last, before)) if !before.is_empty() => format!("{} and {last}", before.join(", ")),
        _ => named.concat(),
    }
}

fn folders_of(folders: &[&str]) -> String {
    format!("folder{} {}", if folders.len() == 1 { "" } else { "s" }, list(folders))
}

/// A path as the vault writes it: forward slashes, no empty parts. `None` for
/// one that is empty or climbs (`..`).
pub fn tidy(path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    let odd = |part: &&str| part.trim_matches(['.', ' ']).is_empty() || part.contains('\0');
    (!parts.is_empty() && !parts.iter().any(odd)).then(|| parts.join("/"))
}

/// A path that may be written to: [`tidy`], and without a part Windows would
/// read as another name (`Private.`), which would get round the rules above.
/// A folder `Acme Inc.` made on another system is still read.
pub fn clean(path: &str) -> Option<String> {
    tidy(path).filter(|path| !path.split('/').any(|part| part.ends_with(['.', ' '])))
}

/// A path as a disk that ignores letter case compares it, whatever way its
/// accents are composed.
pub fn key(path: &str) -> Option<Vec<String>> {
    Some(tidy(path)?.split('/').map(fold).collect())
}

/// Whether hiding `path` hides anything in the folder of notes at `root`, by
/// the same rules. What cannot be looked into counts as there.
pub fn hides_something(root: &Path, path: &str) -> bool {
    let Some(path) = tidy(path) else { return false };
    let parts: Vec<&str> = path.split('/').collect();
    let mut at: Vec<PathBuf> = vec![root.to_path_buf()];
    for (nth, part) in parts.iter().enumerate() {
        let last = nth + 1 == parts.len();
        let meant = rules(&[part], Allowed::Write, Allowed::None);
        // A note counts only for the last part, where its folder's name is enough.
        let is_meant = |name: &str| {
            let path = if last { name.to_string() } else { format!("{name}/x") };
            can(Some(&meant), ActorKind::Ai, &path, Allowed::Write)
        };
        let mut next = Vec::new();
        for folder in &at {
            let entries = match fs::read_dir(folder) {
                Ok(entries) => entries,
                // A note, where a folder was meant.
                Err(error) if matches!(error.kind(), ErrorKind::NotADirectory | ErrorKind::NotFound) => continue,
                Err(_) => return true,
            };
            for entry in entries.flatten() {
                if entry.file_name().to_str().is_some_and(is_meant) {
                    next.push(entry.path());
                }
            }
        }
        at = next;
    }
    !at.is_empty()
}

/// One name, folded for comparing.
pub fn fold(name: &str) -> String {
    fold_name(&ComposingNormalizerBorrowed::new_nfc().normalize(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn access(level: Level) -> Access {
        Access::new(level, "/Memory/", &["Private".into(), "Work/Salaries".into(), "  ".into()])
    }

    #[test]
    fn each_level_reaches_as_far_as_it_says() {
        for (level, path, read, write) in [
            (Level::Memory, "Memory/Tea.md", true, true),
            (Level::Memory, "Plan.md", false, false),
            (Level::Read, "Memory/Tea.md", true, true),
            (Level::Read, "Plan.md", true, false),
            (Level::Full, "Plan.md", true, true),
            (Level::Full, "Work/Plan.md", true, true),
            // Beside the folder, not in it.
            (Level::Memory, "Memory.md", false, false),
            (Level::Memory, "Memory 2/Tea.md", false, false),
            (Level::Memory, "Other/Memory/Tea.md", false, false),
        ] {
            let access = access(level);
            assert_eq!((access.can_read(path), access.can_write(path)), (read, write), "{level:?} {path}");
        }
    }

    #[test]
    fn a_hidden_folder_is_hidden_however_it_is_spelled() {
        let access = access(Level::Full);
        for path in [
            "Private/Diary.md",
            "private/diary.md",
            "PRIVATE\\Diary.md",
            "//Private//Diary.md",
            "Private./Diary.md",
            "Private /Diary.md",
            "Notes/../Private/Diary.md",
            "./Private/Diary.md",
            "Private",
            "Work/Salaries.md",
            "work/salaries/2026.md",
            "",
        ] {
            assert!(!access.can_read(path) && !access.can_write(path), "{path}");
        }
        assert!(access.can_read("Private notes.md"));
        assert!(access.can_read("Work/Salaries and more.md"));
        assert!(access.can_read("Notes/Private/Diary.md"));
    }

    #[test]
    fn a_folder_that_ends_with_a_dot_is_read_and_not_written() {
        let access = Access::new(Level::Full, "Memory", &["Old Inc.".into()]);
        assert!(access.can_read("Acme Inc./Plan.md") && !access.can_write("Acme Inc./Plan.md"));
        assert!(!access.can_read("Old Inc./Plan.md") && !access.can_read("Old Inc/Plan.md"));
        assert!(!access.in_memory("Memory./Tea.md"));
        for path in ["... /Plan.md", "a/./b.md", "a/../b.md"] {
            assert!(!access.can_read(path), "{path}");
        }
    }

    #[test]
    fn what_hides_nothing_is_told() {
        let vault = tempfile::tempdir().unwrap();
        fs::create_dir_all(vault.path().join("Work/Old Inc.")).unwrap();
        fs::write(vault.path().join("Work/Salaries.md"), "x").unwrap();
        for there in ["work", "/Work/", "Work/Salaries", "work/salaries.md", "Work/Old Inc.", "Work\\Old Inc"] {
            assert!(hides_something(vault.path(), there), "{there}");
        }
        for not in ["Privat", "Work, Home", "Work/*", "\"Work\"", "Work/Salaries/2026", "Work/Sal", "..", ""] {
            assert!(!hides_something(vault.path(), not), "{not}");
        }
    }

    #[test]
    fn composed_and_decomposed_names_are_one() {
        let access = Access::new(Level::Full, "Ingatan", &["Caf\u{e9}".into()]);
        assert!(!access.can_read("Cafe\u{301}/Menu.md"));
        assert_eq!(access.folder(), "Ingatan");
    }

    /// Small letters that share a capital are one, as the server's own rules and
    /// a disk that ignores letter case have it.
    #[test]
    fn letters_with_one_capital_are_one() {
        for (typed, there) in
            [("\u{39d}\u{3cc}\u{3bc}\u{3bf}\u{3c2}", "\u{39d}\u{38c}\u{39c}\u{39f}\u{3a3}"), ("Gro\u{17f}s", "GROSS")]
        {
            for (typed, there) in [(typed, there), (there, typed)] {
                let access = Access::new(Level::Full, "Memory", &[typed.into(), format!("Work/{typed}")]);
                for path in [format!("{there}/Diary.md"), format!("{there}.md"), format!("work/{there}/Pay.md")] {
                    assert!(!access.can_read(&path) && !access.can_write(&path), "{typed}: {path}");
                }
                assert!(access.can_read(&format!("{there}2/Diary.md")));
                let access = Access::new(Level::Memory, typed, &[]);
                assert!(access.in_memory(&format!("{there}/Tea.md")) && access.can_write(&format!("{there}/a/b.md")));
                assert!(!access.can_read(&format!("{there}.md")) && !access.can_read(&format!("{there}.md/a.md")));
                let vault = tempfile::tempdir().unwrap();
                fs::create_dir_all(vault.path().join(there).join("Pay")).unwrap();
                assert!(hides_something(vault.path(), typed) && hides_something(vault.path(), &format!("{typed}/pay")));
            }
        }
    }

    #[test]
    fn a_folder_with_the_name_of_a_note_is_not_the_memory_folder() {
        let access = Access::new(Level::Memory, "AI/Memory", &[]);
        for path in ["AI/Memory.md/Tea.md", "ai/MEMORY.MD/a/b.md", "AI.md/Memory/Tea.md"] {
            assert!(!access.in_memory(path) && !access.can_read(path) && !access.can_write(path), "{path}");
        }
        assert!(Access::new(Level::Memory, "Memory.md", &[]).can_write("memory.md/Tea.md"));
    }

    #[test]
    fn what_may_be_done_is_said_and_what_is_kept_back_is_not() {
        for (level, hidden, list, says) in [
            (Level::Memory, "", None, Some("You can see and change only the folder `Memory/`.")),
            (Level::Read, "Private", None, Some("You can read these notes, and change only those in `Memory/`.")),
            (Level::Full, "Private", None, Some("You can read and change these notes.")),
            (Level::Full, "", Some("=write Private=none"), Some("You can read and change these notes.")),
            (Level::Full, "", Some("=read"), Some("You can read these notes, but not change any of them.")),
            (Level::Read, "", Some("=read"), Some("You can read these notes, but not change any of them.")),
            (
                Level::Memory,
                "",
                Some("=read"),
                Some("You can see only the folder `Memory/`, and change nothing there."),
            ),
            (
                Level::Full,
                "",
                Some("=read Memory=write Work/Own=write Work/Own/Sub=write"),
                Some("You can read these notes, and change only those in `Memory/` and `Work/Own/`."),
            ),
            (
                Level::Full,
                "",
                Some("=read Work=write Work/Old=read Work/Pay=none"),
                Some("You can read these notes, and change only those in `Work/`, but not those in `Work/Old/`."),
            ),
            (
                Level::Full,
                "",
                Some("=write Work=read Plan.md=read"),
                Some("You can read these notes, and change all but those in `Work/` and `Plan.md`."),
            ),
            (Level::Full, "Work", Some("=write Work=read"), Some("You can read and change these notes.")),
            (
                Level::Read,
                "",
                Some("=write Memory=read"),
                Some("You can read these notes, but not change any of them."),
            ),
            (
                Level::Full,
                "",
                Some("=none A=read B=write C=none"),
                Some("You can see only the folders `A/` and `B/`, and change only the notes in `B/`."),
            ),
            (Level::Full, "", Some("=none B=write"), Some("You can see and change only the folder `B/`.")),
            (Level::Full, "", Some("=none"), None),
            (Level::Full, "", Some(""), None),
            (
                Level::Full,
                "",
                Some("=propose Memory=write"),
                Some(
                    "You can read these notes, and change those in `Memory/`. What you change elsewhere waits until the user approves it.",
                ),
            ),
            (
                Level::Full,
                "",
                Some("=propose"),
                Some("You can read these notes. Every change waits until the user approves it."),
            ),
            (
                Level::Full,
                "",
                Some("=propose Work=read Work/Own=write Private=none"),
                Some(
                    "You can read these notes, and change those in `Work/Own/`. What you change elsewhere waits until the user approves it, but `Work/` you cannot change.",
                ),
            ),
            (
                Level::Full,
                "",
                Some("=read Memory=write Work=propose"),
                Some(
                    "You can read these notes, and change only those in `Memory/`. A change in `Work/` waits until the user approves it.",
                ),
            ),
            (
                Level::Full,
                "",
                Some("=read Work=propose"),
                Some("You can read these notes. A change in `Work/` waits until the user approves it."),
            ),
            (
                Level::Full,
                "",
                Some("=write Work=propose Old=read"),
                Some(
                    "You can read these notes, and change all but those in `Work/` and `Old/`. A change in `Work/` waits until the user approves it.",
                ),
            ),
            (
                Level::Full,
                "",
                Some("=none Work=propose"),
                Some("You can see only the folder `Work/`. A change in `Work/` waits until the user approves it."),
            ),
            // The settings leave only the memory folder, whatever the rules allow.
            (
                Level::Read,
                "",
                Some("=propose Memory=write"),
                Some("You can read these notes, and change only those in `Memory/`."),
            ),
            (
                Level::Memory,
                "",
                Some("=propose"),
                Some("You can see only the folder `Memory/`. A change in `Memory/` waits until the user approves it."),
            ),
            (Level::Memory, "Memory", None, None),
            (Level::Memory, "", Some("=write Memory=none"), None),
        ] {
            let rule = |rule: &str| {
                let (folder, access) = rule.rsplit_once('=').unwrap();
                Rule { folder: folder.into(), access: Allowed::from_word(access).unwrap() }
            };
            let rules = list.map(|list: &str| Rules::new(list.split_whitespace().map(rule).collect()));
            let access = Access::new(level, "Memory", &[hidden.to_string()]).held_to(rules);
            assert_eq!(access.reach().as_deref(), says, "{level:?}, {hidden}, {list:?}");
        }
        let many: Vec<Rule> = (0..30).map(|n| Rule { folder: format!("F{n:02}"), access: Allowed::Write }).collect();
        let access = Access::new(Level::Full, "Memory", &[]).held_to(Some(Rules::new(many)));
        assert!(access.reach().unwrap().ends_with("`F07/` and 22 more."), "{:?}", access.reach());
    }

    #[test]
    fn a_folder_that_is_no_folder_is_the_usual_one() {
        for folder in ["", " / ", "..", "a/../.."] {
            assert_eq!(Access::new(Level::Read, folder, &[]).folder(), DEFAULT_FOLDER, "{folder}");
        }
    }

    #[test]
    fn a_hidden_memory_folder_is_hidden() {
        let access = Access::new(Level::Memory, "Private/Memory", &["Private".into()]);
        assert!(!access.can_read("Private/Memory/Tea.md"));
    }
}
