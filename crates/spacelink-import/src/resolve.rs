//! Where a link leads in SpaceLink: the rules of the app, in Rust.
//!
//! A note is found by `resolveLinkTarget` and any file by `leadOf`
//! (`src/core/graph/index.ts`), a file that is no note by `resolveFileTarget`
//! (`src/core/graph/paths.ts`). `src/core/graph/link-cases.json` and the
//! `cases.json` here hold this file and the app to the same answers:
//! `tests/cases.rs` runs them here, `linkCases.test.ts` and
//! `src-tauri/tests/import-links.test.mjs` there.

use std::cmp::Ordering;
use std::collections::HashMap;

/// A file of the vault, by the number it was added with.
pub type Id = u32;

struct Named {
    path: String,
    lower: String,
    /// In UTF-16 units, as the app counts how long a path is.
    units: usize,
}

/// All files of a vault, by everything a link can name them with.
#[derive(Default)]
pub struct Files {
    all: Vec<Named>,
    /// The names of notes: the name, the path with `.md` and without, the aliases.
    notes: HashMap<String, Vec<Id>>,
    /// The other files by their name.
    others: HashMap<String, Vec<Id>>,
}

/// What a link finds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Led {
    pub to: Id,
    /// By another name the note gives itself.
    pub by_alias: bool,
    /// Another file that is just as near: which of the two the app takes hangs on
    /// how the device sorts letters.
    pub rival: Option<Id>,
}

/// What a link asks for, which decides in what order the app looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wanted {
    /// A note, or else another file.
    Any,
    /// A picture that is shown in the text: another file, or else a note.
    Picture,
}

pub fn is_note(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md")
}

pub fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

pub fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Without `.md`, whatever its capitals.
pub fn without_md(path: &str) -> &str {
    if is_note(path) { &path[..path.len() - 3] } else { path }
}

/// What JavaScript takes for white space, with the byte order mark and without U+0085.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// The path in a link, as it is written: without what is shown for it, without a
/// heading or a block, and with `/` for `\`.
pub(crate) fn path_in(target: &str) -> String {
    let text = trim(target).split('|').next().unwrap_or_default();
    let text = trim(text.split(['#', '^']).next().unwrap_or_default());
    // One at the end stood before the `|` of a link in a table.
    trim(&text.strip_suffix('\\').unwrap_or(text).replace('\\', "/")).to_string()
}

/// The path in a link without the `./` or the `/` before it.
pub fn clean_target(target: &str) -> String {
    let path = path_in(target);
    trim(path.strip_prefix("./").unwrap_or(&path).trim_start_matches('/')).to_string()
}

/// Whether a path starts at the folder of the note: it says `.` or `..` somewhere.
pub(crate) fn is_relative(path: &str) -> bool {
    !path.starts_with('/') && path.split('/').any(|part| matches!(part, "." | ".."))
}

/// `''` for none, and for a name that only begins with a dot.
fn has_extension(path: &str) -> bool {
    let name = name_of(path);
    name.rfind('.').is_some_and(|dot| dot > 0 && dot + 1 < name.len())
}

/// `path` from the folder `from`, with its `.` and `..` followed; none when that
/// leaves the vault.
fn join_from(from: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = from.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            ".." => _ = parts.pop()?,
            "" | "." => {}
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The same, where a way up that starts nowhere is left out.
pub(crate) fn joined(from: &str, path: &str) -> String {
    let mut parts: Vec<&str> = from.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            ".." => _ = parts.pop(),
            "" | "." => {}
            part => parts.push(part),
        }
    }
    parts.join("/")
}

/// The whole paths, in small letters, that `path` in the file at `from` can mean, the
/// first before the second; none: it leaves the vault.
fn whole_paths(path: &str, from: &str) -> Option<Vec<String>> {
    let near = join_from(folder_of(from), path).map(|near| near.to_lowercase());
    if is_relative(path) {
        return near.map(|near| vec![near]);
    }
    let top = join_from("", path)?.to_lowercase();
    let near = near.filter(|near| *near != top);
    Some([top].into_iter().chain(near).collect())
}

/// Every key a link may find the note at `path` by.
fn keys(path: &str, aliases: &[String]) -> Vec<String> {
    let short = without_md(path);
    let mut keys = Vec::with_capacity(3 + aliases.len());
    for name in [name_of(short), path, short].into_iter().chain(aliases.iter().map(String::as_str)) {
        let key = trim(name).to_lowercase();
        if !key.is_empty() && !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys
}

const ALIAS: u8 = 3;

impl Files {
    pub fn add(&mut self, path: &str, aliases: &[String]) -> Id {
        let id = self.all.len() as Id;
        let lower = path.to_lowercase();
        if is_note(path) {
            for key in keys(path, aliases) {
                self.notes.entry(key).or_default().push(id);
            }
        } else {
            self.others.entry(name_of(&lower).to_string()).or_default().push(id);
        }
        self.all.push(Named { path: path.to_string(), lower, units: path.encode_utf16().count() });
        id
    }

    /// Nothing leads to it any more. The numbers of the others stay.
    pub(crate) fn remove(&mut self, id: Id, aliases: &[String]) {
        let Named { path, lower, .. } = &self.all[id as usize];
        let (map, keys) = if is_note(path) {
            (&mut self.notes, keys(path, aliases))
        } else {
            (&mut self.others, vec![name_of(lower).to_string()])
        };
        for key in keys {
            if let Some(ids) = map.get_mut(&key) {
                ids.retain(|known| *known != id);
                if ids.is_empty() {
                    map.remove(&key);
                }
            }
        }
    }

    pub fn path(&self, id: Id) -> &str {
        &self.all[id as usize].path
    }

    /// Where the link `target` in the file at `from` leads: `leadOf`. One that names
    /// nothing leads to the file itself, and is not asked for here.
    pub fn lead(&self, target: &str, from: &str, wanted: Wanted) -> Option<Led> {
        if wanted == Wanted::Picture {
            return self.other(target, from).or_else(|| self.note(target, from));
        }
        let Some(note) = self.note(target, from) else { return self.other(target, from) };
        let path = path_in(target);
        // The file that is at the very place comes before the note `Plan.pdf.md`, which only the name finds.
        let place = is_relative(&path).then(|| join_from(folder_of(from), &path)).flatten();
        let place = place.map(|place| place.to_lowercase()).filter(|place| self.all[note.to as usize].lower != *place);
        Some(place.and_then(|place| self.other_at(&place)).unwrap_or(note))
    }

    /// How many files a name alone could mean.
    pub fn called(&self, name: &str) -> usize {
        let key = clean_target(name).to_lowercase();
        let notes = self.notes.get(without_md(&key)).map_or(0, Vec::len);
        notes + self.others.get(name_of(&key)).map_or(0, Vec::len)
    }

    /// `resolveLinkTarget`
    fn note(&self, target: &str, from: &str) -> Option<Led> {
        let path = path_in(target);
        if path.contains('/') {
            for place in whole_paths(&path, from)? {
                let found = self.notes.get(&place).into_iter().flatten().copied();
                // Another name may have a `/` in it, and is no place.
                let there = found.filter(|id| self.tier(*id, &place) < 2);
                if let Some(to) = there.min_by(|a, b| self.nearer(*a, *b, folder_of(from), &place, false)) {
                    return Some(Led { to, by_alias: false, rival: None });
                }
            }
        }
        let key = clean_target(target).to_lowercase();
        let last = name_of(&key);
        for key in [key.as_str(), without_md(&key), last, without_md(last)] {
            let Some(found) = self.notes.get(key) else { continue };
            // A key without a slash was written as a bare name, not as a path.
            let bare = !key.contains('/');
            let folder = folder_of(from);
            let best = found.iter().copied().min_by(|a, b| self.nearer(*a, *b, folder, key, bare))?;
            return Some(Led { to: best, by_alias: self.tier(best, key) == ALIAS, rival: None });
        }
        None
    }

    /// `tierOf`: the whole path, the path and `.md`, the name, or another name.
    fn tier(&self, id: Id, key: &str) -> u8 {
        let lower = self.all[id as usize].lower.as_str();
        if lower == key {
            0
        } else if lower.strip_suffix(".md") == Some(key) {
            1
        } else if name_of(without_md(lower)) == key {
            2
        } else {
            ALIAS
        }
    }

    /// `compareCandidates`
    fn nearer(&self, a: Id, b: Id, folder: &str, key: &str, bare: bool) -> Ordering {
        let rank = |id: Id| {
            let tier = self.tier(id, key);
            let far = folder_of(self.path(id)) != folder;
            let named = &self.all[id as usize];
            (tier == ALIAS, if bare { (u8::from(far), tier) } else { (tier, u8::from(far)) }, named.units)
        };
        rank(a).cmp(&rank(b)).then_with(|| self.path(a).encode_utf16().cmp(self.path(b).encode_utf16()))
    }

    /// The file that is no note at the whole path `place`, in small letters.
    fn other_at(&self, place: &str) -> Option<Led> {
        let there = self.others.get(name_of(place))?.iter().copied();
        self.first(&there.filter(|id| self.all[*id as usize].lower == place).collect::<Vec<Id>>(), |_| 0)
    }

    /// `resolveFileTarget`: also as it is written, since the `#` of `C# notes.pdf`
    /// starts no heading.
    fn other(&self, target: &str, from: &str) -> Option<Led> {
        let find = |path: &str| {
            if has_extension(path) {
                return self.file(path, from);
            }
            // A name without an ending is a note's, unless a path says the very place.
            let places = whole_paths(path, from).filter(|_| path.contains('/'))?;
            places.iter().find_map(|place| self.other_at(place))
        };
        let said = trim(target.split('|').next().unwrap_or_default());
        find(&path_in(target))
            .or_else(|| said.contains('#').then(|| find(said)).flatten())
            .or_else(|| find(said.rsplit_once('#')?.0))
    }

    /// `findFile`: the one at the place, or else one of that name.
    fn file(&self, written: &str, from: &str) -> Option<Led> {
        let path = trim(written).replace('\\', "/");
        let places = whole_paths(&path, from)?;
        let named = joined("", &path).to_lowercase();
        if let Some(there) = places.iter().chain([&named]).find_map(|place| self.other_at(place)) {
            return Some(there);
        }
        let home = folder_of(from).to_lowercase();
        let ending = format!("/{named}");
        self.first(self.others.get(name_of(&named))?, |file| {
            2 * u8::from(!file.lower.ends_with(&ending)) + u8::from(folder_of(&file.lower) != home)
        })
    }

    /// The one with the lowest rank and then the shortest path.
    fn first(&self, found: &[Id], rank: impl Fn(&Named) -> u8) -> Option<Led> {
        let ranked = |id: &Id| {
            let file = &self.all[*id as usize];
            (rank(file), file.units, file.path.as_str())
        };
        let to = *found.iter().min_by_key(|id| ranked(id))?;
        let best = ranked(&to);
        let rival = found.iter().copied().find(|id| *id != to && (ranked(id).0, ranked(id).1) == (best.0, best.1));
        Some(Led { to, by_alias: false, rival })
    }
}

/// The way from a file in `folder` to `to`: `./Plan.md`, `../B/Plan.md`.
fn way_to(to: &str, folder: &str) -> String {
    let here: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    let there: Vec<&str> = to.split('/').collect();
    let same = here.iter().zip(&there[..there.len() - 1]).take_while(|(a, b)| a == b).count();
    let up = "../".repeat(here.len() - same);
    format!("{}{}", if up.is_empty() { "./" } else { &up }, there[same..].join("/"))
}

/// The spellings of a link in the file at `from` to the file at `to`, the nicest
/// first: `spellLink`. One that starts at the folder of its file stays so, and a bare
/// name stays one while it finds the file; then the whole path, and then with `.md`.
/// Last the name alone, for what is in a folder no link can say, like `C#`.
pub fn spellings(to: &str, written: &str, from: &str) -> Vec<String> {
    let clean = clean_target(written);
    let short = if is_note(&clean) { to } else { without_md(to) };
    let mut forms = Vec::with_capacity(4);
    if is_relative(&path_in(written)) {
        forms.push(way_to(short, folder_of(from)));
    } else if !clean.contains('/') {
        forms.push(name_of(short).to_string());
    }
    forms.push(short.to_string());
    if short != to {
        forms.push(to.to_string());
    }
    forms.push(name_of(short).to_string());
    forms
}
