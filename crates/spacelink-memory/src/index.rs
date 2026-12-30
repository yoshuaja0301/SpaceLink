//! The notes an assistant may see, held in memory and searched. Kept fresh by
//! hash: a call lists the vault, and only what changed is read again.

use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use chrono::{DateTime, Local as Zone, NaiveDate};
use spacelink_bases::{path_in, whole_paths};

use crate::access::{Access, fold, key};
use crate::client::{Entry, LARGEST, Text, Vault, VaultError};
use crate::facts::{Files, Known, Own};
use crate::text::{self, Passage};

/// More notes to read than this, and they are fetched in one answer.
const ONE_BY_ONE: usize = 40;

/// One note, read and taken apart.
#[cfg_attr(test, derive(Default))]
pub struct Note {
    pub path: String,
    pub text: String,
    pub hash: String,
    pub mtime: i64,
    pub passages: Vec<Passage>,
    pub links: Vec<String>,
    pub tags: Vec<String>,
    /// The day its name starts with.
    pub day: Option<NaiveDate>,
    /// The day its properties give.
    pub date: Option<NaiveDate>,
    /// Per passage, the day of its last memory: `- 2026-12-23: …`.
    days: Vec<Option<NaiveDate>>,
    aliases: Vec<String>,
    /// Per passage, each word's number and how often it is there.
    counts: Vec<HashMap<u32, f32>>,
    /// Words of the name, tags and aliases.
    about: Vec<u32>,
    /// Words of the name, in order; of `To-do`, `to` and `do`.
    title: Vec<u32>,
    /// Its properties and links as the app has them. Only a table and a filter ask.
    own: OnceCell<Own>,
}

impl Note {
    pub(crate) fn own(&self) -> &Own {
        self.own.get_or_init(|| Own::of(&self.text))
    }
}

/// A note's name, without folder and `.md`.
pub fn title(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    strip_md(name)
}

pub fn strip_md(name: &str) -> &str {
    match name.len().checked_sub(3).and_then(|at| name.get(at..)) {
        Some(end) if end.eq_ignore_ascii_case(".md") => &name[..name.len() - 3],
        _ => name,
    }
}

#[derive(Default)]
pub struct Index {
    notes: BTreeMap<String, Note>,
    words: HashMap<String, u32>,
    /// The notes of each name and alias, folded: what a link is looked up in.
    named: HashMap<String, Vec<String>>,
    /// Every folder something the assistant may see is in.
    folders: BTreeSet<String>,
    /// Notes that are there and too large to be read.
    large: Vec<String>,
    /// The files that are no notes: pictures, and also canvases and bases.
    files: BTreeMap<String, Entry>,
    facts: OnceCell<Known>,
}

/// The day of a moment, on this PC.
pub fn day_of(mtime: i64) -> Option<NaiveDate> {
    DateTime::from_timestamp_millis(mtime).map(|time| time.with_timezone(&Zone).date_naive())
}

/// One passage that matched.
pub struct Hit<'a> {
    pub note: &'a Note,
    pub passage: usize,
    pub score: f32,
    /// Whether it holds every word asked, and whether the note's name does.
    pub all: bool,
    pub named: bool,
    /// Whether it holds every number asked, such as that of an invoice, and there is one.
    pub numbered: bool,
    /// The day it is from, as far as it says; else that of the note's last change.
    pub day: Option<NaiveDate>,
}

impl Hit<'_> {
    /// The properties of a note that has text too.
    pub fn beside(&self) -> bool {
        beside(self.note, self.passage)
    }
}

fn beside(note: &Note, passage: usize) -> bool {
    note.passages[passage].front && note.passages.len() > 1
}

/// The words of a name, or of a question that may hold one: a hyphen only
/// parts them, so `To-do` is there in `to do list`.
fn plain_words(text: &str) -> Vec<String> {
    text::words(&text.replace(['-', '\u{2010}', '\u{2011}'], " "))
}

impl Index {
    /// Brings the index up to date with the vault, as far as `access` lets it
    /// see. A note that cannot be read is left out, not a failure.
    pub fn refresh(&mut self, vault: &Vault, access: &Access) -> Result<(), VaultError> {
        let mut listed: Vec<Entry> = vault.list()?.into_iter().filter(|e| access.can_read(&e.path)).collect();
        // The rest of a name of two lines would read as a line of SpaceLink's own in
        // every list. No program for notes makes one.
        listed.retain(|e| !e.path.contains(|c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')));
        self.folders.clear();
        for entry in &listed {
            for (at, _) in entry.path.match_indices('/') {
                if !self.folders.contains(&entry.path[..at]) {
                    self.folders.insert(entry.path[..at].to_string());
                }
            }
        }
        let (mut listed, others): (Vec<Entry>, Vec<Entry>) = listed.into_iter().partition(|e| e.is_markdown);
        let others: BTreeMap<String, Entry> = others.into_iter().map(|e| (e.path.clone(), e)).collect();
        if others != self.files {
            self.files = others;
            self.facts.take();
        }
        self.large = listed.iter().filter(|e| e.size > LARGEST).map(|e| e.path.clone()).collect();
        listed.retain(|e| e.size <= LARGEST);
        let wanted: HashMap<&str, &str> = listed.iter().map(|e| (e.path.as_str(), e.hash.as_str())).collect();
        let before = self.notes.len();
        self.notes.retain(|path, note| wanted.get(path.as_str()) == Some(&note.hash.as_str()));
        let mut changed = self.notes.len() != before;
        let missing: Vec<&Entry> = listed.iter().filter(|e| !self.notes.contains_key(&e.path)).collect();
        changed |= !missing.is_empty();
        if changed {
            self.facts.take();
        }
        if missing.len() > ONE_BY_ONE {
            // Words of notes long gone need not be kept for ever.
            if self.notes.is_empty() {
                self.words.clear();
            }
            let missing: HashSet<String> = missing.iter().map(|e| e.path.clone()).collect();
            let done = vault.every_note(|path, text| {
                if missing.contains(&path) {
                    self.put(path, text);
                }
            });
            if done.is_err() {
                // What did come is not missing the next time.
                self.name();
                done?;
            }
        } else {
            for entry in missing {
                match vault.read(&entry.path) {
                    Ok(text) => self.put(entry.path.clone(), text),
                    Err(
                        VaultError::NotFound
                        | VaultError::NotAllowed(_)
                        | VaultError::Refused(_)
                        | VaultError::NotDone(_)
                        | VaultError::Waiting { .. },
                    ) => {}
                    Err(error) => return Err(error),
                }
            }
        }
        // The same note, only touched.
        for entry in &listed {
            if let Some(note) = self.notes.get_mut(&entry.path).filter(|note| note.mtime != entry.mtime) {
                note.mtime = entry.mtime;
                self.facts.take();
            }
        }
        if changed {
            self.name();
        }
        Ok(())
    }

    fn name(&mut self) {
        self.named.clear();
        for note in self.notes.values() {
            for name in [title(&note.path)].into_iter().chain(note.aliases.iter().map(String::as_str)) {
                self.named.entry(fold(name)).or_default().push(note.path.clone());
            }
        }
    }

    fn put(&mut self, path: String, read: Text) {
        let Text { text, hash, mtime } = read;
        let front = text::front_matter(&text);
        let passages = text::passages(&text);
        let mut counts = Vec::with_capacity(passages.len());
        for passage in &passages {
            let mut count: HashMap<u32, f32> = HashMap::new();
            for word in text::words(&text[passage.range.clone()]) {
                *count.entry(self.number(word)).or_default() += 1.0;
            }
            // A heading says what is under it.
            for word in passage.headings.iter().flat_map(|heading| text::words(heading)) {
                *count.entry(self.number(word)).or_default() += 2.0;
            }
            counts.push(count);
        }
        let mut tags = front.tags;
        for tag in text::tags(&text[front.end..]) {
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
        let title_words = plain_words(title(&path)).into_iter().map(|word| self.number(word)).collect();
        let named = [title(&path)].into_iter().chain(tags.iter().chain(&front.aliases).map(String::as_str));
        let named: Vec<String> = named.flat_map(text::words).collect();
        let about = named.into_iter().map(|word| self.number(word)).collect();
        let links = text::links(&text);
        let days = passages.iter().map(|passage| last_day(&text[passage.range.clone()])).collect();
        let note = Note {
            date: front.date,
            day: text::dated(title(&path)).map(|(day, _)| day),
            days,
            path: path.clone(),
            text,
            hash,
            mtime,
            passages,
            links,
            tags,
            aliases: front.aliases,
            counts,
            about,
            title: title_words,
            own: OnceCell::new(),
        };
        self.notes.insert(path, note);
    }

    /// A note by itself, for the tests of what goes by one.
    #[cfg(test)]
    pub(crate) fn one(path: &str, text: &str) -> Note {
        let mut index = Index::default();
        index.put(path.into(), Text { text: text.into(), hash: String::new(), mtime: 0 });
        index.notes.remove(path).unwrap()
    }

    fn number(&mut self, word: String) -> u32 {
        let next = self.words.len() as u32;
        *self.words.entry(word).or_insert(next)
    }

    #[allow(clippy::len_without_is_empty)]
    pub fn len(&self) -> usize {
        self.notes.len()
    }

    pub fn get(&self, path: &str) -> Option<&Note> {
        self.notes.get(path)
    }

    pub fn notes(&self) -> impl Iterator<Item = &Note> {
        self.notes.values()
    }

    pub fn folders(&self) -> &BTreeSet<String> {
        &self.folders
    }

    /// The files that are no notes, by their paths.
    pub fn files(&self) -> &BTreeMap<String, Entry> {
        &self.files
    }

    /// The files as a base asks for them.
    pub(crate) fn facts(&self) -> Files<'_> {
        Files::new(self.known())
    }

    pub(crate) fn known(&self) -> &Known {
        self.facts.get_or_init(|| Known::of(self, &self.files))
    }

    /// Whether this is a note that is too large to be read.
    pub fn is_large(&self, path: &str) -> bool {
        let wanted = key(strip_md(path));
        wanted.is_some() && self.large.iter().any(|large| key(strip_md(large)) == wanted)
    }

    /// Every note, the one changed last first.
    pub fn by_date(&self) -> Vec<&Note> {
        let mut notes: Vec<&Note> = self.notes.values().collect();
        notes.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.path.cmp(&b.path)));
        notes
    }

    /// The note at this path, with or without `.md`, as it is spelled.
    pub fn at(&self, path: &str) -> Option<&Note> {
        self.notes.get(path).or_else(|| self.notes.get(&format!("{path}.md")))
    }

    /// The note an assistant means with `name`: its path, with or without
    /// `.md`, or its name or alias alone, also as a `[[link]]`.
    pub fn find(&self, name: &str) -> Option<&Note> {
        // As it is spelled, for another may differ only in its capitals.
        if let Some(note) = self.at(name) {
            return Some(note);
        }
        let name = name.trim();
        if let Some(link) = name.strip_prefix("[[").and_then(|link| link.strip_suffix("]]")) {
            return self.resolve(link, "");
        }
        let short = name.split('|').next().unwrap_or_default();
        self.at(name).or_else(|| self.nearest(name, None)).or_else(|| {
            (short.len() < name.len()).then(|| self.at(short).or_else(|| self.nearest(short, None))).flatten()
        })
    }

    /// The note a link leads to that stands in the note `from`, as the app
    /// follows it (`resolveLinkTarget` in src/core/graph/index.ts): the one at the
    /// place its path says, else the one of its name.
    pub fn resolve(&self, link: &str, from: &str) -> Option<&Note> {
        let path = path_in(link);
        let home = from.rsplit_once('/').map_or("", |(folder, _)| folder);
        let there = |path: &str| self.at(path).or_else(|| self.same(path));
        let mut name = path.as_str();
        if let Some((_, last)) = path.rsplit_once('/') {
            // None: it leaves the vault.
            let places = whole_paths(&path, from)?;
            let plain = path.strip_prefix("./").unwrap_or(&path).trim_start_matches('/');
            let found = places.iter().find_map(|place| there(place)).or_else(|| there(plain));
            if let Some(note) = found.or_else(|| self.aliased(plain, home)) {
                return Some(note);
            }
            // Moved since: its name says which one it was.
            name = last;
        }
        // With its `.md` it is the whole path of one at the top, and else the note next door comes first.
        let whole = (strip_md(name) != name).then(|| there(name)).flatten();
        whole.or_else(|| self.nearest(name, Some(home)))
    }

    /// The note that gives itself a name with a `/` in it.
    fn aliased(&self, name: &str, home: &str) -> Option<&Note> {
        let name = Some(fold(name)).filter(|name| name.contains('/'))?;
        let named = self.named.get(&name).or_else(|| self.named.get(strip_md(&name)))?;
        let away = |path: &str| path.rsplit_once('/').map_or("", |(folder, _)| folder) != home;
        self.notes.get(named.iter().min_by_key(|path| (away(path), path.encode_utf16().count(), *path))?)
    }

    /// The note at this path in other capitals.
    fn same(&self, path: &str) -> Option<&Note> {
        let wanted = key(strip_md(path))?;
        let named = self.named.get(wanted.last()?)?;
        named.iter().filter(|path| key(strip_md(path)).as_ref() == Some(&wanted)).find_map(|path| self.notes.get(path))
    }

    /// Of the notes `name` can mean, the one it means for a link in the folder
    /// `from`; or, without one, for an assistant, who may be about to change it:
    /// a folder it names has to be there.
    fn nearest(&self, name: &str, from: Option<&str>) -> Option<&Note> {
        let wanted: Vec<String> = key(strip_md(name))?;
        let folder: Vec<String> = from.and_then(key).unwrap_or_default();
        let last = wanted.last()?;
        let alone = wanted.len() == 1;
        let spelled = title(name);
        let named = self.named.get(last)?.iter().filter_map(|path| self.notes.get(path));
        named
            .filter_map(|note| {
                let path = key(strip_md(&note.path))?;
                let by_alias = path.last() != Some(last);
                let next_door = path[..path.len() - 1] == folder[..];
                let exact = path == wanted;
                // Written with a folder: there, else in one of that name
                // further down, else wherever a note of the name is now.
                let end = !path.ends_with(&wanted);
                if end && !alone && from.is_none() {
                    return None;
                }
                let order =
                    if alone { (by_alias, !next_door, !exact, false) } else { (by_alias, !exact, end, !next_door) };
                let otherwise = title(&note.path) != spelled;
                Some(((order, otherwise, note.path.chars().count(), &note.path), note))
            })
            .min_by(|(a, _), (b, _)| a.cmp(b))
            .map(|(_, note)| note)
    }

    /// The notes that link to `note`.
    pub fn backlinks(&self, note: &Note) -> Vec<&Note> {
        let links_here = |other: &&Note| {
            other.links.iter().any(|link| self.resolve(link, &other.path).is_some_and(|n| n.path == note.path))
        };
        self.notes.values().filter(|other| other.path != note.path).filter(links_here).collect()
    }

    /// The day a passage is from: that of the last memory in it, in the memory
    /// folder; that the note is named after; that of its last change. Not one
    /// that is still to come, which is what the passage is about.
    fn day(&self, note: &Note, passage: usize, access: &Access, today: Option<NaiveDate>) -> Option<NaiveDate> {
        let said = note.days[passage].filter(|_| access.in_memory(&note.path));
        said.or(note.day).filter(|day| today.is_none_or(|today| *day <= today)).or_else(|| day_of(note.mtime))
    }

    /// A passage that was not found by words, as one that was.
    pub(crate) fn hit<'a>(&self, note: &'a Note, passage: usize, access: &Access, now: i64) -> Hit<'a> {
        let day = self.day(note, passage, access, day_of(now));
        Hit { note, passage, score: 0.0, all: false, named: false, numbered: false, day }
    }

    /// The passages that answer `query`, best first (BM25, with the note's name,
    /// tags and headings counting for more, and the memory folder and recent
    /// passages for a little more). A word also finds longer words that start with
    /// it and, from five letters on, words that hold it, so `simpan` finds
    /// `disimpan`. Words every sentence has are not looked for, except as a
    /// note's name.
    pub fn search(&self, query: &str, access: &Access, now: i64, within: &dyn Fn(&str) -> bool) -> Vec<Hit<'_>> {
        let asked = asked(query);
        if asked.is_empty() || self.notes.is_empty() {
            return Vec::new();
        }
        // How well each known word answers each word asked.
        let mut worth: HashMap<u32, Vec<(usize, f32)>> = HashMap::new();
        for (word, number) in &self.words {
            for (nth, want) in asked.iter().enumerate() {
                let match_worth = alike(want, word);
                if match_worth > 0.0 {
                    worth.entry(*number).or_default().push((nth, match_worth));
                }
            }
        }
        // A word no note has stays, as a gap.
        let said: Vec<Option<u32>> = plain_words(query).iter().map(|word| self.words.get(word).copied()).collect();
        let common: HashSet<u32> = COMMON.iter().filter_map(|word| self.words.get(*word)).copied().collect();
        // `to do list` means the note `To do`, though none of its words is
        // looked for. `Tell me about Budi` does not mean `About me`.
        let is_named = |note: &Note| {
            let title = &note.title;
            title.iter().any(|word| common.contains(word))
                && said.windows(title.len()).any(|said| said.iter().zip(title).all(|(a, b)| *a == Some(*b)))
        };
        // One place more than there are words: for the whole name.
        let places = asked.len() + 1;
        struct Found<'a> {
            note: &'a Note,
            passage: usize,
            times: Vec<f32>,
            named: Vec<f32>,
            length: f32,
            /// Properties of a note that is not itself asked for.
            aside: bool,
        }
        let mut found: Vec<Found<'_>> = Vec::new();
        let (mut passages, mut length) = (0_usize, 0.0_f32);
        let mut holding = vec![0_usize; places];
        for note in self.notes.values().filter(|note| within(&note.path)) {
            let mut by_name = vec![0.0_f32; places];
            by_name[asked.len()] = f32::from(u8::from(is_named(note)));
            for (nth, w) in note.about.iter().filter_map(|number| worth.get(number)).flatten() {
                by_name[*nth] = by_name[*nth].max(*w);
            }
            for (passage, count) in note.counts.iter().enumerate() {
                let long: f32 = count.values().sum();
                passages += 1;
                length += long;
                let mut times = vec![0.0_f32; places];
                // The smaller side is walked.
                if count.len() < worth.len() {
                    for (number, n) in count {
                        for (nth, w) in worth.get(number).into_iter().flatten() {
                            times[*nth] += n * w;
                        }
                    }
                } else {
                    for (number, answers) in &worth {
                        let Some(n) = count.get(number) else { continue };
                        for (nth, w) in answers {
                            times[*nth] += n * w;
                        }
                    }
                }
                // Properties are found by what they say. Whose they are counts
                // when they say something else that was asked: `Ana phone`.
                let own = times.iter().zip(&by_name).any(|(says, name)| *says > 0.0 && *name == 0.0);
                let aside = beside(note, passage) && (!own || by_name.iter().all(|name| *name == 0.0));
                let named = if aside { vec![0.0; places] } else { by_name.clone() };
                for (nth, holds) in holding.iter_mut().enumerate() {
                    *holds += usize::from(times[nth] > 0.0 || named[nth] > 0.0);
                }
                if times.iter().chain(&named).any(|n| *n > 0.0) {
                    found.push(Found { note, passage, times, named, length: long, aside });
                }
            }
        }
        let today = day_of(now);
        let average = (length / passages.max(1) as f32).max(1.0);
        let mut rare: Vec<f32> = holding
            .iter()
            .map(|n| (1.0 + (passages as f32 - *n as f32 + 0.5) / (*n as f32 + 0.5)).ln().max(0.05))
            .collect();
        if holding[asked.len()] == 0 {
            rare[asked.len()] = 0.0;
        }
        let whole: f32 = rare.iter().sum();
        let numbers: Vec<usize> = (0..asked.len()).filter(|nth| is_number(&asked[*nth])).collect();
        let mut hits: Vec<Hit<'_>> = found
            .into_iter()
            .map(|f| {
                let (mut score, mut covered) = (0.0, 0.0);
                for (nth, rare) in rare.iter().enumerate() {
                    let n = f.times[nth];
                    let bm25 = n * 2.2 / (n + 1.2 * (0.25 + 0.75 * f.length / average));
                    score += rare * (bm25 + 0.8 * f.named[nth]);
                    if n > 0.0 || f.named[nth] > 0.0 {
                        covered += rare;
                    }
                }
                // All of what was asked beats much of one part of it.
                score *= 0.4 + 0.6 * covered / whole;
                // Many notes have the same ones, and being short, they would
                // stand before every sentence.
                if f.aside {
                    score *= 0.4;
                }
                if access.in_memory(&f.note.path) {
                    score *= 1.15;
                }
                let day = self.day(f.note, f.passage, access, today);
                let days = today.zip(day).map_or(0, |(today, day)| (today - day).num_days().max(0)) as f32;
                score *= 1.0 + 0.15 * (-days / 30.0).exp();
                let each = |holds: &dyn Fn(usize) -> bool| (0..asked.len()).all(holds);
                let all = each(&|nth| f.times[nth] > 0.0 || f.named[nth] > 0.0);
                let named = each(&|nth| f.named[nth] > 0.0);
                let numbered =
                    !numbers.is_empty() && numbers.iter().all(|nth| f.times[*nth] > 0.0 || f.named[*nth] > 0.0);
                Hit { note: f.note, passage: f.passage, score, all, named, numbered, day }
            })
            .collect();
        hits.sort_by(|a, b| {
            b.score.total_cmp(&a.score).then_with(|| (&a.note.path, a.passage).cmp(&(&b.note.path, b.passage)))
        });
        hits
    }
}

/// Whether a word is one that something is numbered with. A year is not, nor is a count.
fn is_number(word: &str) -> bool {
    let is_year = word.len() == 4 && (word.starts_with("19") || word.starts_with("20"));
    word.len() > 2 && word.contains(|c: char| c.is_ascii_digit()) && !is_year
}

/// The day of the last line of `text` that is a memory: `- 2026-12-23: …`.
fn last_day(text: &str) -> Option<NaiveDate> {
    text.lines().rev().find_map(|line| {
        let (day, rest) = text::dated(line.strip_prefix("- ")?)?;
        rest.starts_with([':', ' ']).then_some(day)
    })
}

/// Words that say how something is asked, not what about, in English and
/// Indonesian. Words with a meaning of their own (`will`, `may`, `not`) are not here.
pub(crate) const COMMON: &[&str] = &[
    "a",
    "about",
    "am",
    "an",
    "and",
    "any",
    "are",
    "as",
    "at",
    "be",
    "been",
    "being",
    "but",
    "by",
    "can",
    "could",
    "did",
    "do",
    "does",
    "for",
    "from",
    "had",
    "has",
    "have",
    "he",
    "her",
    "here",
    "him",
    "his",
    "how",
    "i",
    "if",
    "in",
    "into",
    "is",
    "it",
    "its",
    "ll",
    "many",
    "me",
    "much",
    "my",
    "of",
    "on",
    "or",
    "our",
    "please",
    "re",
    "s",
    "she",
    "should",
    "so",
    "some",
    "t",
    "than",
    "that",
    "the",
    "their",
    "them",
    "then",
    "there",
    "these",
    "they",
    "this",
    "those",
    "to",
    "ve",
    "was",
    "we",
    "were",
    "what",
    "when",
    "where",
    "which",
    "who",
    "whom",
    "whose",
    "why",
    "with",
    "would",
    "you",
    "your", // Indonesian
    "ada",
    "adalah",
    "agar",
    "aku",
    "anda",
    "apa",
    "apakah",
    "atau",
    "bagaimana",
    "bahwa",
    "berapa",
    "bisa",
    "dalam",
    "dan",
    "dari",
    "dengan",
    "di",
    "dia",
    "gimana",
    "gue",
    "ialah",
    "ini",
    "itu",
    "jika",
    "juga",
    "kalau",
    "kami",
    "kamu",
    "kapan",
    "karena",
    "ke",
    "kenapa",
    "kita",
    "mana",
    "mengapa",
    "mereka",
    "nya",
    "oleh",
    "pada",
    "para",
    "saja",
    "saya",
    "seperti",
    "siapa",
    "sudah",
    "supaya",
    "tapi",
    "telah",
    "tentang",
    "tetapi",
    "tolong",
    "untuk",
    "yang",
];

/// The words of a question to look for, each once, in its order: the common
/// ones only when there are no others.
pub fn asked(query: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let all: Vec<String> = text::words(query).into_iter().filter(|word| seen.insert(word.clone())).collect();
    // Two of them are names as well.
    let names: Vec<String> =
        query.split(|c: char| !c.is_alphanumeric()).filter(|w| ["Dan", "Ada"].contains(w)).map(fold).collect();
    let looked_for = |word: &&String| !COMMON.contains(&word.as_str()) || names.contains(word);
    let mut asked: Vec<String> = all.iter().filter(looked_for).cloned().collect();
    if asked.is_empty() {
        asked = all;
    }
    asked.truncate(32);
    asked
}

/// How much of what was asked a piece of text holds.
pub fn answers(asked: &[String], piece: &str) -> f32 {
    let words = text::words(piece);
    asked.iter().map(|want| words.iter().map(|word| alike(want, word)).fold(0.0, f32::max)).sum()
}

/// How well a word in a note answers a word asked: 1 for the same word.
fn alike(want: &str, word: &str) -> f32 {
    if want == word {
        return 1.0;
    }
    // What people call one app.
    if matches!((want, word), ("gpt", "chatgpt") | ("chatgpt", "gpt")) {
        return 0.8;
    }
    let (asked, there) = (want.chars().count(), word.chars().count());
    if want.chars().all(char::is_numeric) {
        return 0.0;
    }
    if asked >= 3 && word.starts_with(want) {
        return if there - asked <= 4 { 0.7 } else { 0.5 };
    }
    // The other way too: `kopinya` asked, `kopi` there.
    if there >= 4 && asked - there.min(asked) <= 4 && want.starts_with(word) {
        return 0.6;
    }
    if asked >= 5 && word.contains(want) {
        return 0.4;
    }
    if there >= 5 && asked - there.min(asked) <= 5 && want.contains(word) {
        return 0.3;
    }
    // `allergy` and `allergic`: most of the shorter one is the start of both.
    let same = want.chars().zip(word.chars()).take_while(|(a, b)| a == b).count();
    if same >= 5 && same * 5 >= asked.min(there) * 4 {
        return 0.3;
    }
    0.0
}

#[cfg(test)]
mod tests {
    use spacelink_bases::Vault as _;

    use super::*;
    use crate::access::Level;

    fn index(notes: &[(&str, &str)]) -> Index {
        let mut index = Index::default();
        for (path, text) in notes {
            index.put(path.to_string(), Text { text: text.to_string(), hash: path.to_string(), mtime: 0 });
        }
        index.name();
        index
    }

    fn found(index: &Index, query: &str) -> Vec<String> {
        let access = Access::new(Level::Full, "Memory", &[]);
        index.search(query, &access, 0, &|_| true).iter().map(|hit| hit.note.path.clone()).collect()
    }

    /// The app asks its notes with the same words, and takes the same ones for alike.
    #[test]
    fn words_are_asked_and_answered_as_the_shared_cases_say() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/core/ask/alike-cases.json")).unwrap();
        let of = |name: &str| cases[name].as_array().unwrap().iter();
        let text = |case: &serde_json::Value| case.as_str().unwrap().to_string();
        let texts = |case: &serde_json::Value| case.as_array().unwrap().iter().map(text).collect::<Vec<_>>();
        let near = |a: f32, b: &serde_json::Value| (f64::from(a) - b.as_f64().unwrap()).abs() < 1e-5;
        let mut common: Vec<&str> = of("common").map(|word| word.as_str().unwrap()).collect();
        let mut own = COMMON.to_vec();
        common.sort_unstable();
        own.sort_unstable();
        assert_eq!(own, common);
        for case in of("words") {
            assert_eq!(text::words(&text(&case["text"])), texts(&case["words"]), "{case}");
        }
        for case in of("asked") {
            assert_eq!(asked(&text(&case["question"])), texts(&case["asked"]), "{case}");
        }
        for case in of("alike") {
            let worth = alike(&text(&case[0]), &text(&case[1]));
            assert!(near(worth, &case[2]), "{case}: {worth}");
        }
        for case in of("answers") {
            let worth = answers(&asked(&text(&case["question"])), &text(&case["text"]));
            assert!(near(worth, &case["worth"]), "{case}: {worth}");
        }
    }

    #[test]
    fn word_order_accents_and_affixes_do_not_matter() {
        let index = index(&[
            ("Tea.md", "She likes green tea in the café."),
            ("Kopi.md", "Kunci disimpan di laci dapur. Kopinya hitam."),
            ("Other.md", "Nothing of that kind."),
        ]);
        assert_eq!(found(&index, "tea likes"), ["Tea.md"]);
        assert_eq!(found(&index, "CAFE"), ["Tea.md"]);
        assert_eq!(found(&index, "simpan kunci"), ["Kopi.md"]);
        assert_eq!(found(&index, "kopi")[0], "Kopi.md");
        assert_eq!(found(&index, "zebra"), Vec::<String>::new());
        assert_eq!(found(&index, "?!"), Vec::<String>::new());
    }

    #[test]
    fn what_covers_the_question_comes_first() {
        let index = index(&[
            ("Much.md", "budget budget budget budget budget"),
            ("Both.md", "The budget for the kitchen is 4000."),
            ("Kitchen.md", "Paint."),
            ("Long.md", &format!("{} budget kitchen", "filler ".repeat(150))),
        ]);
        let found = found(&index, "kitchen budget");
        assert_eq!(found[0], "Both.md", "{found:?}");
        assert!(found.contains(&"Kitchen.md".to_string()), "found by its name");
    }

    #[test]
    fn a_question_is_answered_by_what_it_is_about() {
        let index = index(&[
            ("Memory/About me.md", "- Married to Sari; two children, Dito (7) and Rani (4).\n- Allergic to peanuts."),
            ("Books/Deep Work.md", "How many hours do I have in a day? What do I have to do with them?"),
            ("To do.md", "Buy paint."),
            ("People/Ana.md", "---\nphone: 0813-1111\nbirthday: 1990-05-17\n---\n"),
            ("People/Budi.md", "---\nphone: 0899-7777\ntags: [family]\n---\nBrother."),
            ("Empty zebra.md", ""),
            ("Ideas.md", "Some.\n## Barcode scanner\n## Points\n"),
            ("Router.md", "The wifi password is on the fridge."),
        ]);
        assert_eq!(found(&index, "how many children do I have"), ["Memory/About me.md"]);
        assert_eq!(found(&index, "berapa children yang saya punya"), ["Memory/About me.md"]);
        assert_eq!(found(&index, "how many dogs do I have"), Vec::<String>::new());
        assert_eq!(found(&index, "to do list")[0], "To do.md");
        for query in ["food allergy", "allergies"] {
            assert_eq!(found(&index, query), ["Memory/About me.md"], "{query}");
        }
        assert_eq!(found(&index, "Ana birthday"), ["People/Ana.md"]);
        assert_eq!(found(&index, "0899"), ["People/Budi.md"]);
        assert_eq!(found(&index, "family")[0], "People/Budi.md");
        assert_eq!(found(&index, "zebra"), ["Empty zebra.md"]);
        assert_eq!(found(&index, "barcode"), ["Ideas.md"]);
        assert_eq!(found(&index, "wi-fi"), ["Router.md"]);
        assert_eq!(found(&index, "what"), ["Books/Deep Work.md"], "all there is to go by");
        // The word that matters comes late, and late in the alphabet too.
        let long = format!("{} zebra", (0..31).map(|n| format!("so the word{n} is")).collect::<Vec<_>>().join(" "));
        assert_eq!(found(&index, &long), ["Empty zebra.md"]);
        assert_eq!(alike("contract", "contrast"), 0.0);
        assert_eq!(alike("membaca", "membayar"), 0.0);
    }

    #[test]
    fn a_name_is_known_when_its_words_are_common_ones() {
        let index = index(&[
            ("To-do.md", "- call the bank"),
            ("Music.md", "Pick a list of songs."),
            ("Memory/About me.md", "Lives in Bandung."),
            ("People/Budi.md", "Owns the shop."),
            ("People/Citra.md", "Her birthday is on 3 May."),
            ("People/Dan.md", "The birthday is on 9 June."),
            ("People/Ada Lie.md", "Her birthday is on 1 July."),
        ]);
        for query in ["to do list", "what is on my to-do list", "todo", "to do"] {
            assert!(found(&index, query).contains(&"To-do.md".to_string()), "{query}");
        }
        assert_eq!(found(&index, "tell me about Budi"), ["People/Budi.md"]);
        assert_eq!(found(&index, "tell me about bank"), ["To-do.md"]);
        assert_eq!(found(&index, "what do you know about me")[0], "Memory/About me.md");
        assert_eq!(found(&index, "Dan birthday")[0], "People/Dan.md");
        assert_eq!(found(&index, "when is Ada's birthday")[0], "People/Ada Lie.md");
    }

    #[test]
    fn properties_are_whose_they_are_and_stand_behind_text() {
        let people = ["Agus", "Bella", "Citra", "Peter", "Yusuf"];
        let mut notes: Vec<(String, String)> = Vec::new();
        for (nth, name) in people.iter().enumerate() {
            notes.push((
                format!("People/{name}.md"),
                format!("---\nphone: 0812-{nth}\nbirthday: 200{nth}-01-01\n---\nMet at work.\n"),
            ));
        }
        for nth in 0..30 {
            let said = if nth == 7 {
                "Search is slow for many of them, and Maya proposed Meilisearch."
            } else {
                "Nothing new."
            };
            notes.push((
                format!("Meetings/{nth}.md"),
                format!("---\ntype: meeting\nattendees: [Maya, Budi]\n---\n{said} {}\n", "More was said. ".repeat(20)),
            ));
        }
        let notes: Vec<(&str, &str)> = notes.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let index = index(&notes);
        let access = Access::new(Level::Full, "Memory", &[]);
        let first = |query: &str| {
            let hits = index.search(query, &access, 0, &|_| true);
            let hit = &hits[0];
            (hit.note.path.clone(), hit.note.text[hit.note.passages[hit.passage].range.clone()].to_string())
        };
        for name in people {
            for what in ["phone", "phone number", "birthday"] {
                let (path, text) = first(&format!("{name} {what}"));
                assert!(path == format!("People/{name}.md") && text.contains("0812"), "{name} {what}: {path} {text}");
            }
        }
        for query in ["Maya", "what did Maya propose"] {
            assert!(first(query).1.contains("Meilisearch"), "{query}");
        }
    }

    #[test]
    fn a_link_leads_where_the_app_takes_it() {
        let index = index(&[
            ("Budget.md", "household"),
            ("Kitchen/Budget.md", "4000"),
            ("Kitchen/Plan.md", "[[Budget]] [[/Budget]] [[Budget^b1]] ../People/Ana.md"),
            ("Car/Budget.md", "900"),
            ("Car/Plan.md", "[[budget#Costs|it]] [x](../Kitchen/Budget.md) [y](./plan.md) [z](../../Budget.md)"),
            ("Car/Own.md", "---\naliases: [Ana]\n---\n"),
            ("People/Ana.md", "[[Old/Budget]] [[Car/Ana]] [[Sub/N]]"),
            ("People/Sub/N.md", ""),
            ("Sub/N.md", ""),
        ]);
        for (from, link, to) in [
            ("Kitchen/Plan.md", "Budget", "Kitchen/Budget.md"),
            ("Kitchen/Plan.md", "Kitchen/Budget", "Kitchen/Budget.md"),
            ("Kitchen/Plan.md", "Budget^b1", "Kitchen/Budget.md"),
            ("Car/Plan.md", "budget#Costs|it", "Car/Budget.md"),
            ("People/Ana.md", "Budget", "Budget.md"),
            ("People/Ana.md", "Old/Budget", "Budget.md"),
            // A name of its own comes before an alias next door.
            ("Car/Plan.md", "Ana", "People/Ana.md"),
            ("People/Ana.md", "Sub/N", "Sub/N.md"),
            ("Car/Plan.md", "../Kitchen/budget.md", "Kitchen/Budget.md"),
            ("Kitchen/Plan.md", "../Budget", "Budget.md"),
            ("Kitchen/Plan.md", "./Budget.md", "Kitchen/Budget.md"),
            ("Budget.md", "./Kitchen/../Car/Plan", "Car/Plan.md"),
        ] {
            let found = index.resolve(link, from).map(|note| note.path.as_str());
            assert_eq!(found, Some(to), "{link} in {from}");
        }
        assert!(index.resolve("Nobody", "Budget.md").is_none() && index.resolve("", "Budget.md").is_none());
        let to = |path: &str| {
            index.backlinks(index.get(path).unwrap()).iter().map(|note| note.path.clone()).collect::<Vec<_>>()
        };
        assert_eq!(to("Kitchen/Budget.md"), ["Car/Plan.md", "Kitchen/Plan.md"]);
        assert_eq!(to("Car/Budget.md"), ["Car/Plan.md"]);
    }

    /// The cases of the app and the importer, as the bases and as the other tools follow them.
    #[test]
    fn links_lead_where_the_shared_cases_say() {
        #[derive(serde::Deserialize)]
        struct Vault {
            files: BTreeMap<String, Vec<String>>,
            links: Vec<(String, String, String, Option<String>)>,
        }
        let mut vaults: Vec<Vault> =
            vec![serde_json::from_str(include_str!("../../../src/core/graph/link-cases.json")).unwrap()];
        // `LINK_CASES=<file>`: many random vaults that the app's test wrote.
        if let Ok(path) = std::env::var("LINK_CASES") {
            let more: Vec<Vault> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
            vaults.extend(more);
        }
        let is_note = |path: &str| path.ends_with(".md");
        let mut wrong = Vec::new();
        for Vault { files, links } in &vaults {
            let text = |names: &Vec<String>| match names.len() {
                0 => String::new(),
                _ => format!("---\naliases: {}\n---\n", serde_json::to_string(names).unwrap()),
            };
            let notes: Vec<(&str, String)> = files
                .iter()
                .filter(|(path, _)| is_note(path))
                .map(|(path, names)| (path.as_str(), text(names)))
                .collect();
            let notes: Vec<(&str, &str)> = notes.iter().map(|(path, text)| (*path, text.as_str())).collect();
            let index = index(&notes);
            let others = files.keys().filter(|path| !is_note(path)).map(|path| {
                let entry = Entry { path: path.clone(), mtime: 0, hash: String::new(), is_markdown: false, size: 0 };
                (path.clone(), entry)
            });
            let known = Known::of(&index, &others.collect());
            let found = Files::new(&known);
            for (target, from, wanted, to) in links {
                // A picture in the text looks at the files first, and nothing here shows one.
                if wanted == "picture" {
                    continue;
                }
                let led = found.resolve(target, from).map(|nth| found.files()[nth].path.clone());
                if led != *to {
                    wrong.push(format!("{target} in {from}: {led:?}, not {to:?}, of {files:?}"));
                }
                // The other tools know only the notes, and take a link to the note itself for none.
                let note = to.clone().filter(|to| is_note(to) && !target.starts_with('#') && !target.is_empty());
                let led = index.resolve(target, from).map(|note| note.path.clone());
                if note.is_some() && led != note {
                    wrong.push(format!("{target} in {from} as a tool: {led:?}, not {note:?}, of {files:?}"));
                }
            }
        }
        assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(20)].join("\n"));
    }

    #[test]
    fn a_name_is_taken_as_it_is_given() {
        let index = index(&[("A|B.md", ""), ("A.md", ""), (" Lead.md", ""), ("Lead.md", ""), ("C.md", "")]);
        let path = |name: &str| index.find(name).map(|note| note.path.as_str());
        assert_eq!(path("A|B.md"), Some("A|B.md"));
        assert_eq!(path("a|b"), Some("A|B.md"));
        assert_eq!(path("[[A|B]]"), Some("A.md"));
        assert_eq!(path("C|shown"), Some("C.md"));
        assert_eq!((path("Old/C.md"), path("[[Old/C]]")), (None, Some("C.md")));
        assert_eq!((path(" Lead.md"), path("Lead.md")), (Some(" Lead.md"), Some("Lead.md")));
    }

    #[test]
    fn the_newest_of_much_alike_comes_first() {
        let day = |nth: i64| NaiveDate::from_ymd_opt(2026, 12, 23).unwrap() - chrono::Duration::days(nth);
        let lines: String =
            (0..120).rev().map(|n| format!("- {}: TokoKita progress, step {}.\n", day(n), 120 - n)).collect();
        let index = index(&[("Memory/TokoKita.md", &format!("# TokoKita\n\n{lines}"))]);
        let access = Access::new(Level::Read, "Memory", &[]);
        let now = day(0).and_hms_opt(12, 0, 0).unwrap().and_local_timezone(Zone).unwrap().timestamp_millis();
        let hits = index.search("TokoKita progress", &access, now, &|_| true);
        let text = &hits[0].note.text[hits[0].note.passages[hits[0].passage].range.clone()];
        assert!(text.contains("step 120."), "{text}");
        assert_eq!(hits[0].day, Some(day(0)));
    }

    #[test]
    fn a_day_to_come_is_what_a_note_is_about() {
        let index = index(&[
            ("Memory/Plans.md", "- 2026-12-30: the zoo"),
            ("2026-12-30 zoo.md", "tickets"),
            ("2026-12-20 zoo.md", "map"),
            ("Diary.md", "- 2026-12-01: the zoo"),
        ]);
        let access = Access::new(Level::Read, "Memory", &[]);
        let now = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(12, 0, 0).unwrap();
        let now = now.and_local_timezone(Zone).unwrap().timestamp_millis();
        for hit in index.search("zoo", &access, now, &|_| true) {
            let said = hit.day.unwrap() == NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
            assert_eq!(said, hit.note.path == "2026-12-20 zoo.md", "{} {:?}", hit.note.path, hit.day);
        }
    }

    #[test]
    fn a_note_is_found_by_path_name_link_or_alias() {
        let index = index(&[
            ("Work/Plan.md", "---\naliases: [Roadmap]\n---\n"),
            ("Old/Work/Plan.md", ""),
            ("People/Ana.md", "[[plan]] [[Roadmap]] [[Nobody]]"),
        ]);
        let path = |name: &str| index.find(name).map(|note| note.path.as_str());
        assert_eq!(path("Work/Plan.md"), Some("Work/Plan.md"));
        assert_eq!(path("work/plan"), Some("Work/Plan.md"));
        assert_eq!(path("Plan"), Some("Work/Plan.md"));
        assert_eq!(path("[[Ana|her]]"), Some("People/Ana.md"));
        assert_eq!(path("roadmap"), Some("Work/Plan.md"));
        assert_eq!(path("Nobody"), None);
        assert_eq!(path(""), None);
        let plan = index.find("Work/Plan.md").unwrap();
        assert_eq!(index.backlinks(plan).iter().map(|n| title(&n.path)).collect::<Vec<_>>(), ["Ana"]);
    }
}
