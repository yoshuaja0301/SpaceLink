//! What an assistant may see and change. Every path that goes to or comes from
//! an assistant passes through [`Access`], and what it refuses is never told
//! apart from what does not exist.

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
            hidden: hidden.iter().filter_map(|path| key(&clean(path.trim())?)).collect(),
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
        !self.is_hidden(path) && (self.level == Level::Full || self.in_memory(path))
    }

    /// A path that cannot be compared is hidden: nothing is let through for
    /// being spelled oddly.
    fn is_hidden(&self, path: &str) -> bool {
        let Some(path) = key(path) else { return true };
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
/// one that is empty, climbs (`..`), or has a part Windows would read as
/// another name (`Private.`), which would get round the rules above.
pub fn clean(path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    let odd = |part: &&str| part.ends_with('.') || part.ends_with(' ') || part.contains('\0');
    (!parts.is_empty() && !parts.iter().any(odd)).then(|| parts.join("/"))
}

/// A path as a disk that ignores letter case compares it, whatever way its
/// accents are composed.
pub fn key(path: &str) -> Option<Vec<String>> {
    Some(clean(path)?.split('/').map(fold).collect())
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
