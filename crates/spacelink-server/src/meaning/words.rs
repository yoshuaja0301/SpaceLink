//! The language model: a text to its word pieces, and these to the numbers that
//! stand for their meaning. There is nothing to compute but a sum: the model is a
//! table with a row of small numbers for each piece.
//!
//! `server/meaning.mjs` does the same step by step, and both are held to
//! `server/testing/fixtures/meaning/cases.json`.

use std::collections::HashMap;
use std::fmt;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::props::GeneralCategory as Gc;
use icu_properties::{CodePointMapData, CodePointMapDataBorrowed};
use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, Visitor};

/// The files of a model.
pub const TABLE: &str = "model.safetensors";
pub const TOKENIZER: &str = "tokenizer.json";

/// How many words are remembered with their pieces.
const WORDS_KEPT: usize = 50_000;
/// Longer words are cut, every so many characters.
const LONGEST_WORD: usize = 100;
/// The header of the real table takes 80 bytes.
const LONGEST_HEADER: u64 = 1 << 20;

/// Why the model cannot be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Damaged(String);

impl Damaged {
    pub(super) fn new(why: impl fmt::Display) -> Damaged {
        Damaged(why.to_string())
    }
}

impl fmt::Display for Damaged {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the model cannot be read ({})", self.0)
    }
}

impl std::error::Error for Damaged {}

impl From<io::Error> for Damaged {
    fn from(error: io::Error) -> Self {
        Damaged::new(error)
    }
}

#[derive(Deserialize)]
struct TokenizerFile {
    added_tokens: Vec<Added>,
    model: WordPiece,
}

#[derive(Deserialize)]
struct Added {
    id: u32,
    content: String,
    special: bool,
}

#[derive(Deserialize)]
struct WordPiece {
    unk_token: String,
    vocab: Vocabulary,
}

/// The pieces a word can begin with, and those it can go on with (written `##ing`
/// in the file). Apart, so that looking one up needs no new text.
#[derive(Default)]
struct Vocabulary {
    first: HashMap<Box<str>, u32>,
    next: HashMap<Box<str>, u32>,
    /// The longest of all, in bytes: nothing longer needs to be looked up.
    longest: usize,
}

impl<'de> Deserialize<'de> for Vocabulary {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Entries;
        impl<'de> Visitor<'de> for Entries {
            type Value = Vocabulary;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("word pieces with their numbers")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Vocabulary, A::Error> {
                let mut read = Vocabulary::default();
                while let Some((piece, id)) = map.next_entry::<String, u32>()? {
                    let (of, piece) = match piece.strip_prefix("##").filter(|rest| !rest.is_empty()) {
                        Some(rest) => (&mut read.next, rest),
                        None => (&mut read.first, piece.as_str()),
                    };
                    read.longest = read.longest.max(piece.len());
                    of.insert(piece.into(), id);
                }
                read.first.shrink_to_fit();
                read.next.shrink_to_fit();
                Ok(read)
            }
        }
        from.deserialize_map(Entries)
    }
}

/// Words that are found in the raw text before anything else, all with the same
/// first character.
#[derive(Default)]
struct Whole {
    longest: usize,
    ids: HashMap<Box<str>, u32>,
}

#[derive(Deserialize)]
struct Header {
    embeddings: Table,
}

#[derive(Deserialize)]
struct Table {
    dtype: String,
    shape: [usize; 2],
    data_offsets: [u64; 2],
}

pub struct Model {
    vocabulary: Vocabulary,
    unknown: Option<u32>,
    whole: HashMap<char, Whole>,
    category: CodePointMapDataBorrowed<'static, Gc>,
    /// How many numbers a row has.
    size: usize,
    /// Where in the file the first row begins.
    start: u64,
    kept: Mutex<Kept>,
}

/// What was read and worked out so far. A vault uses a small part of the table,
/// so a row is read when a word first needs it.
struct Kept {
    /// `None` once the model was let go of ([`Model::close`]).
    file: Option<File>,
    /// The rows read, one after another. The first stays empty.
    rows: Vec<i8>,
    /// Which of these each row of the table is, or 0.
    at: Vec<u32>,
    words: HashMap<Box<str>, Box<[u32]>>,
}

impl Model {
    /// The model in `folder`, whose files are taken as they are.
    pub fn open(folder: &Path) -> Result<Model, Damaged> {
        Model::read(&std::fs::read(folder.join(TOKENIZER))?, File::open(folder.join(TABLE))?)
    }

    pub fn read(tokenizer: &[u8], mut table: File) -> Result<Model, Damaged> {
        let TokenizerFile { added_tokens, model } = serde_json::from_slice(tokenizer).map_err(Damaged::new)?;
        let vocabulary = model.vocab;
        let unknown = vocabulary.first.get(model.unk_token.as_str()).copied();
        let mut whole: HashMap<char, Whole> = HashMap::new();
        for added in added_tokens.into_iter().filter(|added| !added.special) {
            let Some(first) = added.content.chars().next() else { continue };
            let of = whole.entry(first).or_default();
            of.longest = of.longest.max(added.content.len());
            of.ids.insert(added.content.into(), added.id);
        }

        table.seek(SeekFrom::Start(0))?;
        let mut length = [0u8; 8];
        table.read_exact(&mut length)?;
        let length = u64::from_le_bytes(length);
        if length > LONGEST_HEADER {
            return Err(Damaged::new("its header is too long"));
        }
        let mut header = vec![0u8; length as usize];
        table.read_exact(&mut header)?;
        let Header { embeddings } = serde_json::from_slice(&header).map_err(Damaged::new)?;
        let ([rows, size], [from, to]) = (embeddings.shape, embeddings.data_offsets);
        let start = from.checked_add(8 + length).ok_or_else(|| Damaged::new("its table is nowhere"))?;
        let bytes = (rows as u64).checked_mul(size as u64);
        let there = table.metadata()?.len().checked_sub(start);
        if embeddings.dtype != "I8" || size == 0 || bytes != to.checked_sub(from) || bytes > there {
            return Err(Damaged::new("its table is not the one described"));
        }
        let mut ids = vocabulary.first.values().chain(vocabulary.next.values());
        if ids.any(|id| *id as usize >= rows)
            || whole.values().flat_map(|of| of.ids.values()).any(|id| *id as usize >= rows)
        {
            return Err(Damaged::new("its words are not those of its table"));
        }
        let kept = Kept { file: Some(table), rows: vec![0; size], at: vec![0; rows], words: HashMap::new() };
        let category = CodePointMapData::<Gc>::new();
        Ok(Model { vocabulary, unknown, whole, category, size, start, kept: Mutex::new(kept) })
    }

    /// How many numbers stand for a meaning.
    pub fn size(&self) -> usize {
        self.size
    }

    /// Closes the file, whoever still holds the model: Windows deletes none that
    /// is open. What was not read by then no longer is.
    pub fn close(&self) {
        self.kept().file = None;
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The word pieces of a text.
    pub fn tokens(&self, text: &str) -> Vec<u32> {
        self.tokens_with(text, &mut self.kept().words)
    }

    /// The rows of a text's word pieces added up. `None` for a text without any.
    pub fn sum(&self, text: &str) -> Result<Option<Vec<i32>>, Damaged> {
        let mut kept = self.kept();
        let ids = self.tokens_with(text, &mut kept.words);
        if ids.is_empty() {
            return Ok(None);
        }
        let mut sum = vec![0i32; self.size];
        for id in ids {
            for (total, one) in sum.iter_mut().zip(self.row(&mut kept, id)?) {
                *total += i32::from(*one);
            }
        }
        Ok(Some(sum))
    }

    fn row<'a>(&self, kept: &'a mut Kept, id: u32) -> Result<&'a [i8], Damaged> {
        let Kept { file, rows, at, .. } = kept;
        let at = &mut at[id as usize];
        if *at == 0 {
            let file = file.as_mut().ok_or_else(|| Damaged::new("it was closed"))?;
            let mut row = vec![0u8; self.size];
            file.seek(SeekFrom::Start(self.start + u64::from(id) * self.size as u64))?;
            file.read_exact(&mut row)?;
            *at = (rows.len() / self.size) as u32;
            rows.extend(row.into_iter().map(|b| b as i8));
        }
        let from = *at as usize * self.size;
        Ok(&rows[from..from + self.size])
    }

    fn tokens_with(&self, text: &str, words: &mut HashMap<Box<str>, Box<[u32]>>) -> Vec<u32> {
        let mut reading = Reading { model: self, words, ids: Vec::new() };
        let text = ComposingNormalizerBorrowed::new_nfc().normalize(text);
        // None of the words that count as a whole is in plain letters.
        let mut from = 0;
        if !text.is_ascii() {
            let mut at = 0;
            while let Some(first) = text[at..].chars().next() {
                match self.whole.get(&first).and_then(|of| of.at(&text[at..])) {
                    Some((length, id)) => {
                        reading.text(&text[from..at]);
                        reading.ids.push(id);
                        at += length;
                        from = at;
                    }
                    None => at += first.len_utf8(),
                }
            }
        }
        reading.text(&text[from..]);
        reading.ids
    }

    fn is_punctuation(&self, c: char) -> bool {
        c.is_ascii_punctuation()
            || matches!(
                self.category.get(c),
                Gc::DashPunctuation
                    | Gc::OpenPunctuation
                    | Gc::ClosePunctuation
                    | Gc::ConnectorPunctuation
                    | Gc::OtherPunctuation
                    | Gc::InitialPunctuation
                    | Gc::FinalPunctuation
            )
    }

    /// A word's pieces, the longest first each time. A word that cannot be put
    /// together from them counts for nothing.
    fn pieces(&self, word: &str) -> Box<[u32]> {
        let mut found = Vec::new();
        let mut start = 0;
        while start < word.len() {
            let of = if start == 0 { &self.vocabulary.first } else { &self.vocabulary.next };
            let most = word.len().min(start + self.vocabulary.longest);
            let longest = (start + 1..=most).rev().find_map(|end| Some((end, *of.get(word.get(start..end)?)?)));
            let Some((end, id)) = longest else { return Box::default() };
            if Some(id) != self.unknown {
                found.push(id);
            }
            start = end;
        }
        found.into()
    }
}

impl Whole {
    /// The longest of the words `text` begins with, by its length in bytes.
    fn at(&self, text: &str) -> Option<(usize, u32)> {
        let most = self.longest.min(text.len());
        (1..=most).rev().find_map(|length| Some((length, *self.ids.get(text.get(..length)?)?)))
    }
}

/// One text on its way to word pieces.
struct Reading<'a> {
    model: &'a Model,
    words: &'a mut HashMap<Box<str>, Box<[u32]>>,
    ids: Vec<u32>,
}

impl Reading<'_> {
    fn text(&mut self, text: &str) {
        let mut word = String::new();
        for c in text.chars() {
            match c {
                'a'..='z' | '0'..='9' => word.push(c),
                'A'..='Z' => word.push(c.to_ascii_lowercase()),
                ' ' | '\t' | '\n' | '\r' => self.end(&mut word),
                '!'..='~' => self.alone(c, &mut word),
                '\0'..='\x7f' => {}
                _ => self.other(c, &mut word),
            }
        }
        self.end(&mut word);
    }

    /// Anything that is not ASCII.
    fn other(&mut self, c: char, word: &mut String) {
        if c == '\u{FFFD}' || matches!(self.model.category.get(c), Gc::Control | Gc::Format | Gc::PrivateUse) {
            return;
        }
        if c.is_whitespace() {
            self.end(word);
        } else if is_ideograph(c) {
            self.alone(c, word);
        } else {
            for c in c.to_lowercase() {
                if self.model.is_punctuation(c) { self.alone(c, word) } else { word.push(c) }
            }
        }
    }

    /// A character that is a word by itself, and ends the one before it.
    fn alone(&mut self, c: char, word: &mut String) {
        self.end(word);
        self.word(c.encode_utf8(&mut [0; 4]));
    }

    fn end(&mut self, word: &mut String) {
        // Cut before it is remembered: a text without spaces is one word of any length.
        let mut rest = word.as_str();
        while let Some((at, _)) = rest.char_indices().nth(LONGEST_WORD) {
            self.word(&rest[..at]);
            rest = &rest[at..];
        }
        if !rest.is_empty() {
            self.word(rest);
        }
        word.clear();
    }

    fn word(&mut self, word: &str) {
        if let Some(known) = self.words.get(word) {
            self.ids.extend_from_slice(known);
            return;
        }
        let found = self.model.pieces(word);
        self.ids.extend_from_slice(&found);
        if self.words.len() >= WORDS_KEPT {
            self.words.clear();
        }
        self.words.insert(word.into(), found);
    }
}

fn is_ideograph(c: char) -> bool {
    matches!(u32::from(c), 0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF | 0x20000..=0x2A6DF
        | 0x2A700..=0x2B73F | 0x2B740..=0x2B81F | 0x2B920..=0x2CEAF | 0x2F800..=0x2FA1F)
}
