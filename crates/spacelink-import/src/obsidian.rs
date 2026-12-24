//! What is known of an Obsidian folder: how to tell one, where its links lead, and
//! what in its notes only Obsidian or a plugin of it draws.
//!
//! This is the only file that knows Obsidian. Another app would get one beside it,
//! that answers the same three questions; the rest goes by a list of files with
//! their links, whoever wrote them.

use std::collections::HashMap;
use std::path::Path;

use crate::resolve::{Id, clean_target, folder_of, joined, name_of};

/// Where its settings, plugins and themes are. Never opened.
const SETTINGS: &str = ".obsidian";

/// Whether Obsidian has opened this folder as one of its own.
pub(crate) fn is_one(folder: &Path) -> bool {
    std::fs::symlink_metadata(folder.join(SETTINGS)).is_ok_and(|found| found.is_dir())
}

/// The name of the Obsidian folder that `folder` is only a part of. Links out of the
/// part would lead nowhere here.
pub(crate) fn part_of(folder: &Path) -> Option<String> {
    let folder = std::fs::canonicalize(folder).ok()?;
    let whole = folder.ancestors().skip(1).find(|above| is_one(above)).filter(|_| !is_one(&folder))?;
    Some(whole.file_name()?.to_string_lossy().into_owned())
}

/// Blocks of code that Obsidian or a plugin draws something for. Here they stay
/// the text they are.
const DRAWN: [&str; 15] = [
    "dataview",
    "dataviewjs",
    "tasks",
    "query",
    "button",
    "chart",
    "chartsview",
    "tracker",
    "timeline",
    "leaflet",
    "kanban",
    "meta-bind",
    "meta-bind-button",
    "templater",
    "excalidraw",
];

/// The properties by which a whole note belongs to a plugin.
const OF_PLUGINS: [(&str, &str); 2] = [("excalidraw-plugin", "Excalidraw drawing"), ("kanban-plugin", "Kanban board")];

/// What is in a note that only Obsidian draws, as a person would call it.
pub(crate) fn drawn_by_plugins(properties: &[String], body: &str) -> Vec<String> {
    let mut found: Vec<String> = OF_PLUGINS
        .iter()
        .filter(|(property, _)| properties.iter().any(|name| name == property))
        .map(|(_, called)| called.to_string())
        .collect();
    for line in body.lines() {
        let line = line.trim_start_matches([' ', '\t', '>']);
        let Some(language) = line.strip_prefix("```").or_else(|| line.strip_prefix("~~~")) else { continue };
        let language = language.trim_start_matches(['`', '~']).split_whitespace().next().unwrap_or_default();
        let language = language.to_ascii_lowercase();
        if DRAWN.contains(&language.as_str()) {
            found.push(format!("`{language}` block"));
        }
    }
    found
}

/// How often a text has a link that opens Obsidian.
pub(crate) fn opens_obsidian(text: &str) -> usize {
    text.matches("obsidian://").count()
}

/// The files of an Obsidian folder by their names, to follow its links as it does.
#[derive(Default)]
pub struct Vault {
    /// In small letters.
    paths: Vec<String>,
    by_name: HashMap<String, Vec<Id>>,
}

impl Vault {
    pub fn add(&mut self, path: &str) {
        let path = path.to_lowercase();
        self.by_name.entry(name_of(&path).to_string()).or_default().push(self.paths.len() as Id);
        self.paths.push(path);
    }

    /// Where a link leads in Obsidian. No page of its help says it in full, so this
    /// is what its programmers and those of its plugins have written down:
    ///
    /// - a name that is there once is that file, whatever folder is written before it;
    /// - `./` and `../` go from the folder of the note;
    /// - a whole path from the top comes next, but for a name alone;
    /// - then all whose path ends with what is written: first those in the folder of
    ///   the note or deeper in it, then the others, and in each the shortest path.
    ///
    /// Other names of a note (`aliases`) lead nowhere by themselves.
    pub fn lead(&self, target: &str, from: &str) -> Option<Id> {
        let written = target.trim().replace('\\', "/").to_lowercase();
        // As it is written too: `C# notes.pdf` has no heading in it.
        self.find(&written, &clean_target(&written), from).or_else(|| self.find(&written, &written, from))
    }

    fn find(&self, written: &str, clean: &str, from: &str) -> Option<Id> {
        let name = name_of(clean);
        if name.is_empty() {
            return None;
        }
        // `Report.pdf` is a file; `v1.2` can only be the note `v1.2.md`.
        let (found, clean) = match self.by_name.get(name) {
            Some(found) => (found, clean.to_string()),
            None => (self.by_name.get(&format!("{name}.md"))?, format!("{clean}.md")),
        };
        if let [only] = found[..] {
            return Some(only);
        }
        let home = folder_of(from).to_lowercase();
        let at = |path: &str| found.iter().copied().find(|id| self.paths[*id as usize] == path);
        if written.starts_with("./") || written.starts_with("../") {
            return at(&joined(&home, &clean));
        }
        if (clean.contains('/') || written.starts_with('/'))
            && let Some(id) = at(&clean)
        {
            return Some(id);
        }
        let ending = format!("/{clean}");
        let inside = format!("{home}/");
        let nearest = found.iter().copied().filter(|id| format!("/{}", self.paths[*id as usize]).ends_with(&ending));
        nearest.min_by_key(|id| {
            let path = self.paths[*id as usize].as_str();
            (!home.is_empty() && !path.starts_with(&inside), path.len(), path)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_links_as_obsidian_does() {
        let paths = ["Ideas.md", "A/Ideas.md", "A/Deep/Ideas.md", "B/Sub/Ideas.md", "Once.md", "B/v1.2.md", "x/p.png"];
        let mut vault = Vault::default();
        paths.iter().for_each(|path| vault.add(path));
        let lead = |target: &str, from: &str| vault.lead(target, from).map(|id| paths[id as usize]);
        for (target, from, to) in [
            ("Ideas", "x/n.md", Some("Ideas.md")),
            ("Ideas", "A/n.md", Some("A/Ideas.md")),
            // Deeper in the folder of the note comes before the top.
            ("Ideas", "B/n.md", Some("B/Sub/Ideas.md")),
            ("sub/ideas", "A/n.md", Some("B/Sub/Ideas.md")),
            ("../Ideas", "A/n.md", Some("Ideas.md")),
            ("./Ideas.md", "A/Deep/n.md", Some("A/Deep/Ideas.md")),
            ("/Ideas", "A/n.md", Some("Ideas.md")),
            ("Wrong/Once", "A/n.md", Some("Once.md")),
            ("v1.2#Part|words", "n.md", Some("B/v1.2.md")),
            ("p.png", "n.md", Some("x/p.png")),
            ("Nobody", "n.md", None),
            ("C/Ideas", "n.md", None),
        ] {
            assert_eq!(lead(target, from), to, "{target} in {from}");
        }
    }

    #[test]
    fn names_what_only_plugins_draw() {
        let body = "```dataview\nLIST\n```\n> ~~~ Tasks x\n```js\n```\n";
        let names = ["kanban-plugin".to_string(), "tags".to_string()];
        assert_eq!(drawn_by_plugins(&names, body), ["Kanban board", "`dataview` block", "`tasks` block"]);
    }
}
