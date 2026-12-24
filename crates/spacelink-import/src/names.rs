//! Names the notes folder can hold on every device it may go to.

use std::collections::HashMap;

use icu_normalizer::ComposingNormalizerBorrowed;
use spacelink_server::common::rules::fold_name;
use spacelink_server::vault::windows_refuses;

use crate::resolve::{folder_of, name_of};

/// Composed: a Mac writes `é` as two characters, and a link to it has one.
pub(crate) fn composed(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc().normalize(text).into_owned()
}

/// `name` without what Windows does not allow and no device can type. The notes may
/// be on a PC with Windows tomorrow, so it is the same everywhere.
pub(crate) fn allowed(name: &str) -> String {
    let mut name: String = composed(name)
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\\' | '/' | char::REPLACEMENT_CHARACTER => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    name.truncate(name.trim_end_matches(['.', ' ']).len());
    if name.is_empty() {
        name.push('-');
    }
    // What is left are the names of devices: `CON`, `nul.md`.
    if windows_refuses(&name) {
        name.insert(name.find('.').unwrap_or(name.len()), '_');
    }
    name
}

/// The most bytes a name may have on a disk.
const LONGEST: usize = 255;

/// `path` with a number behind its name: `A/Note 2.md`. A name that is as long as it
/// may be loses its last letters for it.
fn numbered(path: &str, number: usize) -> String {
    let name = name_of(path);
    let stem = name.rfind('.').filter(|dot| *dot > 0).unwrap_or(name.len());
    let start = path.len() - name.len();
    let (stem, kind) = name.split_at(stem);
    let number = format!(" {number}{kind}");
    let room = stem.floor_char_boundary(LONGEST.saturating_sub(number.len()));
    format!("{}{}{number}", &path[..start], &stem[..room])
}

/// Paths that are taken, as a disk without capitals tells them apart.
#[derive(Default)]
pub(crate) struct Taken {
    /// Folded, with how it is written and whether it is a folder.
    known: HashMap<String, (String, bool)>,
}

impl Taken {
    /// Takes `path`, or the first one with a number that is free.
    pub(crate) fn file(&mut self, path: &str) -> String {
        let free = self.free(path, false);
        self.known.insert(fold_name(&free), (free.clone(), false));
        free
    }

    /// Two folders of one name are one, but nothing is a file and a folder.
    fn free(&self, path: &str, folder: bool) -> String {
        let is_free = |path: &String| self.known.get(&fold_name(path)).is_none_or(|(_, is_one)| folder && *is_one);
        let more = (2..).map(|number| numbered(path, number));
        std::iter::once(path.to_string()).chain(more).find(is_free).unwrap_or_default()
    }

    /// The folder `path`, as it was written first: two that differ in capitals only
    /// are one folder on most disks.
    pub(crate) fn folder(&mut self, path: &str) -> String {
        if path.is_empty() {
            return String::new();
        }
        let parent = self.folder(folder_of(path));
        let path = if parent.is_empty() { path.to_string() } else { format!("{parent}/{}", name_of(path)) };
        let path = self.free(&path, true);
        self.known.entry(fold_name(&path)).or_insert((path, true)).0.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_out_what_windows_does_not_allow() {
        for (name, now) in [
            ("Plan.md", "Plan.md"),
            ("Who? \"Me\": a|b.md", "Who- -Me-- a-b.md"),
            ("CON.md", "CON_.md"),
            ("nul", "nul_"),
            ("com1.tar.gz", "com1_.tar.gz"),
            ("CON .md", "CON _.md"),
            ("Dot.", "Dot"),
            ("...", "-"),
            ("a\tb.md", "a-b.md"),
            ("Cafe\u{301}.md", "Café.md"),
            (" Inbox", " Inbox"),
        ] {
            assert_eq!(allowed(name), now);
            assert!(!windows_refuses(&allowed(name)), "{name}");
        }
    }

    #[test]
    fn numbers_a_name_that_is_taken() {
        let mut taken = Taken::default();
        assert_eq!(taken.folder("Notes"), "Notes");
        assert_eq!(taken.folder("notes/Deep"), "Notes/Deep");
        assert_eq!(taken.file("Notes/Plan.md"), "Notes/Plan.md");
        assert_eq!(taken.file("Notes/plan.md"), "Notes/plan 2.md");
        assert_eq!(taken.file("Notes/PLAN.md"), "Notes/PLAN 3.md");
        assert_eq!(taken.file("Notes/deep"), "Notes/deep 2");
        assert_eq!(numbered("A.b/c", 2), "A.b/c 2");
        let long = numbered(&format!("A/{}.md", "é".repeat(126)), 10);
        assert_eq!(long, format!("A/{} 10.md", "é".repeat(124)));
    }
}
