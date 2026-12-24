//! The meanings of a vault's notes, and which of them are close to a question or
//! to another note. All of it is in memory.
//!
//! The Node server gives the same numbers to the last bit: only `+ - * /`, the
//! square root and `floor` are used, in the same order, and IEEE 754 says what
//! each of them gives.

use std::cmp::Ordering;
use std::collections::HashMap;

use super::pieces::pieces;
use super::words::{Damaged, Model};

const HEADING_WEIGHT: f64 = 0.7;
const PATH_WEIGHT: f64 = 0.7;
/// The most pieces a vault has here. With 256 numbers each, about 100 MB.
pub const MOST_PIECES: usize = if cfg!(test) { 2_000 } else { 400_000 };

/// A note's pieces and the note as a whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    /// The numbers of each piece, one piece after another.
    all: Box<[i8]>,
    marks: Box<[Mark]>,
    whole: Box<[i8]>,
    whole_square: u32,
}

/// Where a piece begins, and its length squared: whole, so nothing is rounded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mark {
    line: u32,
    square: u32,
}

/// What a note came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Made {
    Note(Note),
    /// No word the model knows, not even in its name.
    Nothing,
    /// More pieces than a whole vault may have.
    TooMany,
}

impl Note {
    pub fn pieces(&self) -> usize {
        self.marks.len()
    }
}

/// `stop` is asked now and then: a note of 1 MiB takes a while.
pub fn make(model: &Model, path: &str, text: &str, stop: &dyn Fn() -> bool) -> Result<Made, Damaged> {
    let named = path.len().checked_sub(3).filter(|at| path.as_bytes()[*at..].eq_ignore_ascii_case(b".md"));
    let name = model.sum(&path[..named.unwrap_or(path.len())])?;
    let mut total = vec![0i32; model.size()];
    let (mut all, mut marks) = (Vec::new(), Vec::new());
    let (mut heading, mut headed) = ("".into(), None);
    for (at, piece) in pieces(text).into_iter().enumerate() {
        if at % 256 == 0 && stop() {
            return Ok(Made::Nothing);
        }
        if piece.heading != heading {
            headed = model.sum(&piece.heading)?;
            heading = piece.heading;
        }
        let Some(sum) = model.sum(&piece.text)? else { continue };
        let Some(vector) = vector(Some(&sum), headed.as_deref(), name.as_deref()) else { continue };
        if marks.len() == MOST_PIECES {
            return Ok(Made::TooMany);
        }
        for (total, one) in total.iter_mut().zip(&sum) {
            *total += one;
        }
        marks.push(Mark { line: piece.line as u32, square: square(&vector) });
        all.extend(vector);
    }
    let Some(whole) = vector((!marks.is_empty()).then_some(&total), None, name.as_deref()) else {
        return Ok(Made::Nothing);
    };
    let whole_square = square(&whole);
    if marks.is_empty() {
        all.extend(&whole);
        marks.push(Mark { line: 1, square: whole_square });
    }
    Ok(Made::Note(Note { all: all.into(), marks: marks.into(), whole: whole.into(), whole_square }))
}

/// `text / |text| + 0.7 * heading / |heading| + 0.7 * path / |path|`, as whole
/// numbers from -127 to 127. `None` when nothing is left of it.
pub fn vector(text: Option<&[i32]>, heading: Option<&[i32]>, path: Option<&[i32]>) -> Option<Vec<i8>> {
    let mut exact = vec![0.0f64; text.or(heading).or(path)?.len()];
    for (sum, weight) in [(text, 1.0), (heading, HEADING_WEIGHT), (path, PATH_WEIGHT)] {
        let Some(sum) = sum else { continue };
        let length = sum.iter().fold(0.0, |n, x| n + f64::from(*x) * f64::from(*x)).sqrt();
        if length > 0.0 {
            for (total, x) in exact.iter_mut().zip(sum) {
                *total += (weight * f64::from(*x)) / length;
            }
        }
    }
    let most = exact.iter().fold(0.0f64, |most, x| most.max(x.abs()));
    (most > 0.0).then(|| exact.iter().map(|x| ((x * 127.0) / most + 0.5).floor() as i8).collect())
}

fn dot(a: &[i8], b: &[i8]) -> i32 {
    a.iter().zip(b).map(|(x, y)| i32::from(*x) * i32::from(*y)).sum()
}

fn square(v: &[i8]) -> u32 {
    dot(v, v) as u32
}

fn length(square: u32) -> f64 {
    f64::from(square).sqrt()
}

/// A note of the vault, as of the version with this hash.
#[derive(Debug, Default)]
pub struct Held {
    pub hash: Box<str>,
    pub what: What,
}

#[derive(Debug, Default)]
pub enum What {
    /// Listed, and not read yet.
    #[default]
    Waiting,
    Note(Note),
    /// Nothing to find it by, or it cannot be read.
    Nothing,
    /// Has this many pieces, and there was no room for them.
    LeftOut(usize),
}

/// The notes of one vault.
#[derive(Debug, Default)]
pub struct Index {
    pub notes: HashMap<Box<str>, Held>,
}

/// A place in a note, or for [`Index::related`] the note.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub path: String,
    pub line: u32,
    /// Not rounded.
    pub score: f64,
    pub hash: String,
}

impl Index {
    /// How many notes can be found, or have nothing to find them by.
    pub fn done(&self) -> usize {
        self.notes.values().filter(|held| matches!(held.what, What::Note(_) | What::Nothing)).count()
    }

    /// Whether a note `may` lets through was left out for want of room.
    pub fn leaves_out(&self, may: impl Fn(&str) -> bool) -> bool {
        self.notes.iter().any(|(path, held)| matches!(held.what, What::LeftOut(_)) && may(path))
    }

    /// The best place of each note that `may` lets through, the best `limit` of
    /// these first. `question` is a [`vector`].
    pub fn search(&self, question: &[i8], limit: usize, may: impl Fn(&str) -> bool) -> Vec<Hit> {
        let q = length(square(question));
        self.best(limit, may, |note| {
            let (mut best, mut line) = (-2.0, 0);
            for (piece, mark) in note.all.chunks_exact(question.len()).zip(&note.marks) {
                let score = f64::from(dot(question, piece)) / (q * length(mark.square));
                if score > best {
                    (best, line) = (score, mark.line);
                }
            }
            (best, line)
        })
    }

    /// The notes that say most nearly what the one at `path` says as a whole.
    pub fn related(&self, path: &str, limit: usize, may: impl Fn(&str) -> bool) -> Vec<Hit> {
        let Some(Held { what: What::Note(from), .. }) = self.notes.get(path) else { return Vec::new() };
        let n = length(from.whole_square);
        self.best(
            limit,
            |other| other != path && may(other),
            |note| (f64::from(dot(&from.whole, &note.whole)) / (n * length(note.whole_square)), 1),
        )
    }

    fn best(&self, limit: usize, may: impl Fn(&str) -> bool, score: impl Fn(&Note) -> (f64, u32)) -> Vec<Hit> {
        let mut found: Vec<(&str, &Held, f64, u32)> = Vec::new();
        for (path, held) in &self.notes {
            if let What::Note(note) = &held.what
                && may(path)
            {
                let (score, line) = score(note);
                found.push((path, held, score, line));
            }
        }
        let order = |a: &(&str, &Held, f64, u32), b: &(&str, &Held, f64, u32)| {
            b.2.total_cmp(&a.2).then_with(|| by_code_units(a.0, b.0))
        };
        if limit < found.len() {
            found.select_nth_unstable_by(limit, order);
            found.truncate(limit);
        }
        found.sort_unstable_by(order);
        let hit = |(path, held, score, line): (&str, &Held, f64, u32)| Hit {
            path: path.to_string(),
            line,
            score,
            hash: held.hash.to_string(),
        };
        found.into_iter().map(hit).collect()
    }
}

/// How JavaScript compares two texts.
pub fn by_code_units(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}
