//! The notes an assistant may see, held in memory and searched. Kept fresh by
//! hash: a call lists the vault, and only what changed is read again.

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::access::{Access, fold, key};
use crate::client::{Entry, Text, Vault, VaultError};
use crate::text::{self, Passage};

/// More notes to read than this, and they are fetched in one answer.
const ONE_BY_ONE: usize = 40;

/// One note, read and taken apart.
pub struct Note {
    pub path: String,
    pub text: String,
    pub hash: String,
    pub mtime: i64,
    pub passages: Vec<Passage>,
    pub links: Vec<String>,
    pub tags: Vec<String>,
    aliases: Vec<String>,
    /// Per passage, each word's number and how often it is there.
    counts: Vec<HashMap<u32, f32>>,
    /// Words of the name, tags and aliases.
    about: Vec<u32>,
    /// Words of the name, in order; of `To-do`, `to` and `do`.
    title: Vec<u32>,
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
}

/// One passage that matched.
pub struct Hit<'a> {
    pub note: &'a Note,
    pub passage: usize,
    pub score: f32,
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
        let listed: Vec<Entry> =
            vault.list()?.into_iter().filter(|e| e.is_markdown && access.can_read(&e.path)).collect();
        let wanted: HashMap<&str, &str> = listed.iter().map(|e| (e.path.as_str(), e.hash.as_str())).collect();
        let before = self.notes.len();
        self.notes.retain(|path, note| wanted.get(path.as_str()) == Some(&note.hash.as_str()));
        let mut changed = self.notes.len() != before;
        let missing: Vec<&Entry> = listed.iter().filter(|e| !self.notes.contains_key(&e.path)).collect();
        changed |= !missing.is_empty();
        if missing.len() > ONE_BY_ONE {
            // Words of notes long gone need not be kept for ever.
            if self.notes.is_empty() {
                self.words.clear();
            }
            let missing: HashSet<String> = missing.iter().map(|e| e.path.clone()).collect();
            vault.every_note(|path, text| {
                if missing.contains(&path) {
                    self.put(path, text);
                }
            })?;
        } else {
            for entry in missing {
                match vault.read(&entry.path) {
                    Ok(text) => self.put(entry.path.clone(), text),
                    Err(VaultError::NotFound | VaultError::Refused(_)) => {}
                    Err(error) => return Err(error),
                }
            }
        }
        // The same note, only touched.
        for entry in &listed {
            if let Some(note) = self.notes.get_mut(&entry.path) {
                note.mtime = entry.mtime;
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
        let note = Note {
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
        };
        self.notes.insert(path, note);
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

    /// Every note, the one changed last first.
    pub fn by_date(&self) -> Vec<&Note> {
        let mut notes: Vec<&Note> = self.notes.values().collect();
        notes.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.path.cmp(&b.path)));
        notes
    }

    /// The note `name` means: its path, with or without `.md`, or, as in a
    /// `[[link]]`, its name or alias alone (the shortest path if several have it).
    pub fn find(&self, name: &str) -> Option<&Note> {
        let name = name.trim();
        let name = name.strip_prefix("[[").and_then(|n| n.strip_suffix("]]")).unwrap_or(name);
        let name = name.split('|').next().unwrap_or_default();
        // As it is spelled, for another may differ only in its capitals.
        if let Some(note) = self.notes.get(name).or_else(|| self.notes.get(&format!("{name}.md"))) {
            return Some(note);
        }
        let wanted: Vec<String> = key(strip_md(name))?;
        let mut best: Option<(usize, usize, &Note)> = None;
        let named = self.named.get(wanted.last()?).into_iter().flatten();
        for note in named.filter_map(|path| self.notes.get(path)) {
            let Some(path) = key(strip_md(&note.path)) else { continue };
            let rank = if path == wanted {
                0
            } else if path.ends_with(&wanted) {
                1
            } else if wanted.len() == 1 && note.aliases.iter().any(|alias| fold(alias) == wanted[0]) {
                2
            } else {
                continue;
            };
            if best.is_none_or(|(r, length, _)| (rank, path.len()) < (r, length)) {
                best = Some((rank, path.len(), note));
            }
        }
        best.map(|(.., note)| note)
    }

    /// The notes that link to `note`.
    pub fn backlinks(&self, note: &Note) -> Vec<&Note> {
        let links_here =
            |other: &&Note| other.links.iter().any(|link| self.find(link).is_some_and(|n| n.path == note.path));
        self.notes.values().filter(|other| other.path != note.path).filter(links_here).collect()
    }

    /// The passages that answer `query`, best first (BM25, with the note's name,
    /// tags and headings counting for more, and the memory folder and recent
    /// notes for a little more). A word also finds longer words that start with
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
        let average = (length / passages.max(1) as f32).max(1.0);
        let mut rare: Vec<f32> = holding
            .iter()
            .map(|n| (1.0 + (passages as f32 - *n as f32 + 0.5) / (*n as f32 + 0.5)).ln().max(0.05))
            .collect();
        if holding[asked.len()] == 0 {
            rare[asked.len()] = 0.0;
        }
        let whole: f32 = rare.iter().sum();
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
                let days = ((now - f.note.mtime).max(0) as f32) / 86_400_000.0;
                score *= 1.0 + 0.15 * (-days / 90.0).exp();
                Hit { note: f.note, passage: f.passage, score }
            })
            .collect();
        hits.sort_by(|a, b| {
            b.score.total_cmp(&a.score).then_with(|| (&a.note.path, a.passage).cmp(&(&b.note.path, b.passage)))
        });
        hits
    }
}

/// Words that say how something is asked, not what about, in English and
/// Indonesian. Words with a meaning of their own (`will`, `may`, `not`) are not here.
const COMMON: &[&str] = &[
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
