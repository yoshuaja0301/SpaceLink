//! What `recall` makes of the server's search by meaning, beside its own search
//! by words: one list, ordered by what the notes say, with a little for the same
//! words. The server names notes, never their text. What is shown is this
//! process's own copy, so a note it may not read is not shown either.

use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::access::Access;
use crate::client::{MeaningHit, Meanings, Vault, VaultError};
use crate::index::{Hit, Index, Note};

/// What the same words count for, at most.
const WORDS: f64 = 0.1;
/// Below it, a note with none of the words is not about what was asked.
const CLOSE: f64 = 0.20;
/// How long a server that has no search by meaning, or has it turned off, is not
/// asked again.
const PAUSE: Duration = Duration::from_secs(60);

/// The server that said last that it cannot be asked, and when.
#[derive(Default)]
pub struct Off(RefCell<Option<(String, Instant)>>);

impl Off {
    fn holds(&self, address: &str) -> bool {
        self.0.borrow().as_ref().is_some_and(|(off, since)| off == address && since.elapsed() < PAUSE)
    }

    /// What the server finds close to `query`. `None` when it finds nothing by
    /// meaning now, for whatever reason: the search by words is there all the same.
    pub fn ask(&self, vault: &Vault, query: &str) -> Option<Meanings> {
        if self.holds(vault.address()) {
            return None;
        }
        let found = vault.meaning(query);
        if let Err(VaultError::NotFound | VaultError::Conflict) = found {
            *self.0.borrow_mut() = Some((vault.address().to_string(), Instant::now()));
        }
        found.ok()
    }
}

/// A passage of the joined list.
pub struct Place<'a> {
    pub hit: Hit<'a>,
    /// For a passage found by its meaning: the line of the note that is closest.
    pub line: Option<&'a str>,
    /// Whether its note has none of the words.
    pub alone: bool,
}

impl<'a> Place<'a> {
    /// One found by its words.
    pub fn of(hit: Hit<'a>) -> Place<'a> {
        Place { hit, line: None, alone: false }
    }
}

/// Joins what was found by words, best first, and by meaning: the best note
/// first, and whether one is there that has none of the words. Only notes the
/// index has, and so may be read by whoever asks, and that are `inside`.
pub fn join<'a>(
    index: &'a Index,
    words: Vec<Hit<'a>>,
    meanings: &[MeaningHit],
    access: &Access,
    now: i64,
    inside: &dyn Fn(&str) -> bool,
) -> (Vec<Place<'a>>, bool) {
    struct Found<'a> {
        note: &'a Note,
        meaning: f64,
        /// The best of its words.
        words: f64,
        places: Vec<Place<'a>>,
    }
    let mut notes: HashMap<&'a str, Found<'a>> = HashMap::new();
    let exact = words.first().filter(|hit| hit.all || hit.numbered).map(|hit| hit.note.path.as_str());
    for close in meanings {
        let Some(note) = index.get(&close.path).filter(|note| inside(&note.path)) else { continue };
        if notes.contains_key(note.path.as_str()) {
            continue;
        }
        // The line is one of the version the server read.
        let (passage, line) = if close.hash == note.hash { place_of(note, close.line) } else { (0, None) };
        let place = Place { hit: index.hit(note, passage, access, now), line, alone: true };
        notes.insert(&note.path, Found { note, meaning: close.score, words: 0.0, places: vec![place] });
    }
    for hit in words {
        let note = hit.note;
        let found = notes.entry(&note.path).or_insert(Found { note, meaning: 0.0, words: 0.0, places: Vec::new() });
        found.words = found.words.max(f64::from(hit.score));
        match found.places.iter_mut().find(|place| place.hit.passage == hit.passage) {
            // Found both ways: cut, where it is too long, around the words.
            Some(place) => *place = Place::of(hit),
            None => found.places.push(Place::of(hit)),
        }
        found.places.iter_mut().for_each(|place| place.alone = false);
    }
    // A number or a name says little, and in many notes hundreds are closer. The one
    // that has all the words, or the number, and fits them best would be lost behind these.
    let closest = notes.values().map(|found| found.meaning).fold(0.0, f64::max);
    if let Some(found) = exact.and_then(|path| notes.get_mut(path)) {
        found.meaning = closest;
    }
    let mut found: Vec<(f64, Found<'a>)> = notes
        .into_values()
        .filter(|found| found.words > 0.0 || found.meaning >= CLOSE)
        .map(|found| (found.meaning + WORDS * found.words / (found.words + 6.0), found))
        .collect();
    found.sort_by(|(a, one), (b, other)| b.total_cmp(a).then_with(|| one.note.path.cmp(&other.note.path)));
    let by_meaning_alone = found.iter().any(|(_, found)| found.words == 0.0);
    (found.into_iter().flat_map(|(_, found)| found.places).collect(), by_meaning_alone)
}

/// The passage that holds this line, counted from 1, and the line; for a line
/// between two, such as a heading over smaller ones, the passage after it.
fn place_of(note: &Note, line: usize) -> (usize, Option<&str>) {
    let mut at = 0;
    for (nth, said) in note.text.split_inclusive('\n').enumerate() {
        if nth + 1 < line {
            at += said.len();
            continue;
        }
        if let Some(passage) = note.passages.iter().position(|passage| passage.range.contains(&at)) {
            return (passage, Some(said));
        }
        let after = note.passages.iter().position(|passage| !passage.front && passage.range.start >= at);
        return (after.unwrap_or(0), None);
    }
    (0, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_without_it_is_left_alone_for_a_minute() {
        let ago = |seconds| Instant::now().checked_sub(Duration::from_secs(seconds)).unwrap();
        let off = |since| Off(RefCell::new(Some(("http://a:1".to_string(), since))));
        assert!(!Off::default().holds("http://a:1"));
        assert!(off(ago(0)).holds("http://a:1") && off(ago(58)).holds("http://a:1"));
        assert!(!off(ago(61)).holds("http://a:1"), "turned on meanwhile, maybe");
        assert!(!off(ago(0)).holds("http://a:2"), "another server");
    }
}
