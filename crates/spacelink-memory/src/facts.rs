//! What a base and a filter know of the files, made from the notes the index
//! holds. By the rules of the app (`src/core/bases/source.ts`), or a table here
//! would say something else than the one a person sees.

use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap, HashSet};

use spacelink_bases::{Facts, Object, Value, Vault, Written, Zone, created, links_of, properties_of};
use spacelink_bases::{is_relative, join_from, path_in, whole_paths};

use crate::client::Entry;
use crate::front::{self, Value as Read};
use crate::index::{Index, Note, strip_md, title};
use crate::prose;

/// What a note says of itself, wherever its links lead. Kept with the note, so that
/// one that has not changed is taken apart once.
pub(crate) struct Own {
    pub(crate) properties: Object,
    /// Those in the text, then those in the properties, each once.
    pub(crate) tags: Vec<String>,
    found: prose::Found,
}

impl Own {
    pub(crate) fn of(text: &str) -> Own {
        let properties = properties_of(&object(&front::read(text)));
        let body = &text[front::split(text).1..];
        let mut found = prose::found(body.strip_prefix('\u{feff}').unwrap_or(body));
        let mut tags = std::mem::take(&mut found.tags);
        if let Some(Value::List(more)) = properties.get("tags") {
            for tag in more.iter() {
                if let Value::Text(tag) = tag
                    && !tag.as_str().trim().is_empty()
                {
                    tags.push(tag.as_str().trim().to_string());
                }
            }
        }
        let mut seen = HashSet::new();
        tags.retain(|tag| seen.insert(tag.to_lowercase()));
        Own { properties, tags, found }
    }
}

fn object(map: &front::Map) -> Object {
    map.iter().map(|(name, value)| (name.into(), value_of(value))).collect()
}

fn value_of(read: &Read) -> Value {
    match read {
        Read::Null => Value::Null,
        Read::Bool(yes) => Value::Bool(*yes),
        Read::Number(number) => Value::Number(*number),
        Read::Text(text) => Value::from(text.as_str()),
        Read::List(items) => items.iter().map(value_of).collect::<Vec<_>>().into(),
        Read::Map(map) => Value::Object(object(map)),
    }
}

fn text_in(value: &Value) -> Option<&str> {
    match value {
        Value::Text(text) => Some(text.as_str()),
        _ => None,
    }
}

/// The facts of all files, as long as none of them changes.
pub(crate) struct Known {
    /// The notes and then the other files.
    all: Vec<Facts>,
    places: HashMap<String, usize>,
    /// The files that are no notes by their names, in small letters.
    named: HashMap<String, Vec<usize>>,
    /// And by their whole paths.
    others: HashMap<String, usize>,
    /// The notes by what a link may call them, in small letters: the name, the
    /// whole path with `.md` and without, and the other names it gives itself.
    called: HashMap<String, Vec<usize>>,
    /// For each file those that link to it. Few bases ask.
    incoming: OnceCell<Vec<Vec<usize>>>,
}

fn name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

impl Known {
    pub(crate) fn of(index: &Index, files: &BTreeMap<String, Entry>) -> Known {
        let mut known = Known {
            all: Vec::with_capacity(index.len() + files.len()),
            places: HashMap::new(),
            named: HashMap::new(),
            others: HashMap::new(),
            called: HashMap::new(),
            incoming: OnceCell::new(),
        };
        let paths = index.notes().map(|note| &note.path).chain(files.keys());
        known.places = paths.enumerate().map(|(nth, path)| (path.clone(), nth)).collect();
        for path in files.keys() {
            known.named.entry(name(path).to_lowercase()).or_default().push(known.places[path]);
            known.others.entry(path.to_lowercase()).or_insert(known.places[path]);
        }
        for (nth, note) in index.notes().enumerate() {
            let other = match note.own().properties.get("aliases") {
                Some(Value::List(names)) => names.iter().filter_map(text_in).collect(),
                _ => Vec::new(),
            };
            let own = [title(&note.path), &note.path, strip_md(&note.path)];
            for name in own.into_iter().chain(other).map(|name| name.trim().to_lowercase()) {
                let called = known.called.entry(name).or_default();
                if called.last() != Some(&nth) {
                    called.push(nth);
                }
            }
        }
        let paths: Vec<&str> = index.notes().map(|note| &note.path).chain(files.keys()).map(String::as_str).collect();
        let notes: Vec<Facts> = index.notes().map(|note| known.facts(&paths, note)).collect();
        known.all.extend(notes);
        known.all.extend(files.values().map(|file| Facts {
            path: file.path.clone(),
            size: file.size,
            mtime: file.mtime,
            // None, which a formula tells from nothing.
            properties: Value::Object(Object::default()),
            ..Facts::default()
        }));
        known
    }

    fn facts(&self, paths: &[&str], note: &Note) -> Facts {
        let Own { properties, tags, found } = note.own();
        let texts = |list: &'_ [String]| -> Vec<String> { list.to_vec() };
        let (links, embeds, urls) = (texts(&found.links), texts(&found.embeds), texts(&found.urls));
        let written = Written {
            links: links.iter().map(String::as_str).collect(),
            embeds: embeds.iter().map(String::as_str).collect(),
            urls: urls.iter().map(String::as_str).collect(),
        };
        let lead = |target: &str| self.lead(paths, target, &note.path).map(str::to_string);
        let (links, embeds) = links_of(properties, &written, lead);
        Facts {
            path: note.path.clone(),
            size: note.text.len() as u64,
            mtime: note.mtime,
            ctime: created(properties, Zone::Local),
            tags: tags.clone(),
            links,
            embeds,
            properties: Value::Object(properties.clone()),
        }
    }

    /// The file a link in `from` leads to (`leadOf` in `src/core/graph`): a note
    /// before another file of that name.
    fn lead<'p>(&self, paths: &[&'p str], target: &str, from: &str) -> Option<&'p str> {
        let path = path_in(target);
        let Some(note) = self.note(paths, &path, from) else { return self.file(paths, target, from) };
        // The file that is at the very place comes before the note `Plan.pdf.md`, which only the name finds.
        let place = is_relative(&path).then(|| join_from(folder(from), &path)).flatten();
        let there = place.map(|place| place.to_lowercase()).filter(|place| note.to_lowercase() != *place);
        Some(there.and_then(|place| self.others.get(&place)).map_or(note, |nth| paths[*nth]))
    }

    /// The note a link means in the app (`resolveLinkTarget` in `src/core/graph`):
    /// the one at the place its path says, else by the name at its end. A name of
    /// its own comes before one the note only gives itself, and for a name alone the
    /// note next door before all others.
    fn note<'p>(&self, paths: &[&'p str], path: &str, from: &str) -> Option<&'p str> {
        let wanted = path.strip_prefix("./").unwrap_or(path).trim_start_matches('/').trim().to_lowercase();
        if wanted.is_empty() {
            return self.places.get(from).map(|nth| paths[*nth]);
        }
        let home = folder(from);
        let order = |path: &str, wanted: &str| {
            let low = path.to_lowercase();
            let written = if low == wanted {
                0
            } else if strip_md(&low) == wanted {
                1
            } else {
                2 + u8::from(title(&low) != wanted)
            };
            let away = folder(path) != home;
            (written == 3, away && !wanted.contains('/'), written, away, path.encode_utf16().count())
        };
        if path.contains('/') {
            for place in whole_paths(path, from)? {
                let place = place.to_lowercase();
                let called = self.called.get(&place).into_iter().flatten().map(|nth| paths[*nth]);
                // An alias may have a `/` in it, and is no place.
                let there = called.map(|path| (order(path, &place), path)).filter(|(order, _)| order.2 < 2);
                if let Some((_, there)) = there.min() {
                    return Some(there);
                }
            }
        }
        let end = name(&wanted);
        [wanted.as_str(), strip_md(&wanted), end, strip_md(end)].into_iter().find_map(|wanted| {
            self.called.get(wanted)?.iter().map(|nth| paths[*nth]).min_by_key(|path| (order(path, wanted), *path))
        })
    }

    /// The file that is no note a link means (`resolveFileTarget` in
    /// `src/core/graph/paths.ts`).
    fn file<'p>(&self, paths: &[&'p str], target: &str, from: &str) -> Option<&'p str> {
        let find = |path: &str| {
            let last = name(path);
            // `.x` and `x.` have no ending.
            if last.rfind('.').is_some_and(|dot| dot > 0 && dot + 1 < last.len()) {
                return self.file_at(paths, path, from);
            }
            // A name without an ending is a note's, unless a path says the very place.
            let places = whole_paths(path, from).filter(|_| path.contains('/'))?;
            places.iter().find_map(|place| self.others.get(&place.to_lowercase())).map(|nth| paths[*nth])
        };
        // As written too: `C# notes.pdf` names a file, where the `#` starts no heading.
        let said = target.split('|').next().unwrap_or_default().trim();
        find(&path_in(target))
            .or_else(|| said.contains('#').then(|| find(said)).flatten())
            .or_else(|| find(said.rsplit_once('#')?.0))
    }

    /// The file at a path, or else one of that name (`findFile`): one whose path ends
    /// as it was written before the rest, then the folder of the note.
    fn file_at<'p>(&self, paths: &[&'p str], path: &str, from: &str) -> Option<&'p str> {
        let path = path.trim().replace('\\', "/");
        let places = whole_paths(&path, from)?;
        // With a way up that starts nowhere: the note may have had another folder once.
        let mut parts: Vec<&str> = Vec::new();
        for part in path.split('/') {
            match part {
                ".." => _ = parts.pop(),
                "" | "." => {}
                part => parts.push(part),
            }
        }
        let named = parts.join("/").to_lowercase();
        if named.is_empty() {
            return None;
        }
        let there = places.iter().chain([&named]).find_map(|place| self.others.get(&place.to_lowercase()));
        if let Some(nth) = there {
            return Some(paths[*nth]);
        }
        let home = folder(from).to_lowercase();
        let rank = |path: &str| {
            let low = path.to_lowercase();
            let ends = low.strip_suffix(&named).is_some_and(|before| before.ends_with('/'));
            (!ends, folder(&low) != home, path.encode_utf16().count())
        };
        self.named.get(name(&named))?.iter().map(|nth| paths[*nth]).min_by_key(|path| (rank(path), *path))
    }

    pub(crate) fn len(&self) -> usize {
        self.all.len()
    }

    pub(crate) fn place(&self, path: &str) -> Option<usize> {
        self.places.get(path).copied()
    }
}

/// The files as a base asks for them.
pub(crate) struct Files<'a> {
    known: &'a Known,
    paths: Vec<&'a str>,
}

impl<'a> Files<'a> {
    pub(crate) fn new(known: &'a Known) -> Files<'a> {
        Files { known, paths: known.all.iter().map(|file| file.path.as_str()).collect() }
    }
}

impl Vault for Files<'_> {
    fn files(&self) -> &[Facts] {
        &self.known.all
    }

    fn resolve(&self, target: &str, from: &str) -> Option<usize> {
        self.known.lead(&self.paths, target, from).and_then(|path| self.known.place(path))
    }

    fn backlinks(&self, file: usize) -> Vec<usize> {
        let incoming = self.known.incoming.get_or_init(|| {
            let mut incoming = vec![Vec::new(); self.known.all.len()];
            for (nth, facts) in self.known.all.iter().enumerate() {
                let to = facts.links.iter().chain(&facts.embeds).filter_map(|path| self.known.place(path));
                for to in to.filter(|to| *to != nth) {
                    if incoming[to].last() != Some(&nth) {
                        incoming[to].push(nth);
                    }
                }
            }
            incoming
        });
        incoming.get(file).cloned().unwrap_or_default()
    }
}
