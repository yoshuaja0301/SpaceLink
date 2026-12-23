//! What an assistant may see and change. Every path that goes to or comes from
//! an assistant passes through [`Access`], and what it refuses is never told
//! apart from what does not exist.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use icu_normalizer::ComposingNormalizerBorrowed;
use serde::{Deserialize, Serialize};
use spacelink_server::common::rules::fold_name;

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
    folder_key: Vec<String>,
    hidden: Vec<Vec<String>>,
}

impl Access {
    /// `folder` is the memory folder; `hidden` are folders (or notes) no
    /// assistant sees, whatever the level says.
    pub fn new(level: Level, folder: &str, hidden: &[String]) -> Self {
        let folder = clean(folder.trim()).unwrap_or_else(|| DEFAULT_FOLDER.to_string());
        Access {
            level,
            folder_key: key(&folder).unwrap_or_default(),
            folder,
            hidden: hidden.iter().filter_map(|path| key(path.trim())).map(bare).collect(),
        }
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
        key(path).is_some_and(|key| key.len() > self.folder_key.len() && key.starts_with(&self.folder_key))
    }

    pub fn can_read(&self, path: &str) -> bool {
        !self.is_hidden(path) && (self.level != Level::Memory || self.in_memory(path))
    }

    pub fn can_write(&self, path: &str) -> bool {
        clean(path).is_some() && !self.is_hidden(path) && (self.level == Level::Full || self.in_memory(path))
    }

    /// A path that cannot be compared is hidden: nothing is let through for
    /// being spelled oddly.
    fn is_hidden(&self, path: &str) -> bool {
        let Some(path) = key(path).map(bare) else { return true };
        self.hidden.iter().any(|hidden| {
            if path.starts_with(hidden) {
                return true;
            }
            // `Private/Diary` hides the note `Private/Diary.md` too.
            path.len() == hidden.len()
                && path[..path.len() - 1] == hidden[..hidden.len() - 1]
                && path.last().and_then(|name| name.strip_suffix(".md")) == hidden.last().map(String::as_str)
        })
    }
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

/// A [`key`] with every part as Windows reads it, for comparing with what is hidden.
fn bare(key: Vec<String>) -> Vec<String> {
    key.into_iter().map(|part| part.trim_end_matches(['.', ' ']).to_string()).collect()
}

/// A path as a disk that ignores letter case compares it, whatever way its
/// accents are composed.
pub fn key(path: &str) -> Option<Vec<String>> {
    Some(tidy(path)?.split('/').map(fold).collect())
}

/// Whether hiding `path` hides anything in the folder of notes at `root`, by
/// the same rules. What cannot be looked into counts as there.
pub fn hides_something(root: &Path, path: &str) -> bool {
    let Some(parts) = key(path).map(bare) else { return false };
    let mut at: Vec<PathBuf> = vec![root.to_path_buf()];
    for (nth, part) in parts.iter().enumerate() {
        let last = nth + 1 == parts.len();
        let mut next = Vec::new();
        for folder in &at {
            let entries = match fs::read_dir(folder) {
                Ok(entries) => entries,
                // A note, where a folder was meant.
                Err(error) if matches!(error.kind(), ErrorKind::NotADirectory | ErrorKind::NotFound) => continue,
                Err(_) => return true,
            };
            for entry in entries.flatten() {
                let Some(name) = entry.file_name().to_str().map(|name| bare(vec![fold(name)]).remove(0)) else {
                    continue;
                };
                if name == *part || (last && name.strip_suffix(".md") == Some(part)) {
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
