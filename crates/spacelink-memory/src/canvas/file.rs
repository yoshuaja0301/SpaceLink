//! Reading and writing a canvas: `src/core/canvas/canvasFile.ts` in Rust, held
//! to it byte for byte by `src/core/canvas/cases.json`.
//!
//! A canvas is not written anew. What changed is put into the text that was
//! there, and every other byte stays: keys of other programs, their order, how
//! they lay a file out. So a value nobody here knows is never even looked at.

use std::borrow::Cow;
use std::collections::HashSet;
use std::ops::Range;

/// More than this is not opened, and not made here.
pub const MOST_CARDS: usize = 5000;
pub const MOST_ARROWS: usize = 10_000;
/// In UTF-16 units, as the app counts a text.
pub const MOST_LONG: usize = 5 * 1024 * 1024;

/// Lists in lists in lists: more than anybody writes.
const DEEPEST: usize = 200;

/// Why a canvas cannot be read, in the app's own words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unreadable {
    /// From 1. `None` when no one line is to blame.
    pub line: Option<usize>,
    pub message: String,
}

impl Unreadable {
    /// The sentence for whoever asked for the canvas at `path`.
    pub fn said(&self, path: &str) -> String {
        let line = self.line.map(|line| format!("Line {line}: ")).unwrap_or_default();
        format!("\"{path}\" cannot be read. {line}{} The user can repair it with \"Edit as text\".", self.message)
    }
}

/// What is wrong, and where in the text.
struct Damaged(usize, String);

type Sound<T> = Result<T, Damaged>;

fn damaged<T>(at: usize, message: impl Into<String>) -> Sound<T> {
    Err(Damaged(at, message.into()))
}

/// `message`, unless the text is simply over there.
fn wrong<T>(text: &str, at: usize, message: impl Into<String>) -> Sound<T> {
    if at >= text.len() { damaged(at, "the file ends too early.") } else { damaged(at, message) }
}

/// One entry of a list or one member of an object, by its places in the text.
/// Small, since a file may hold millions of them only to use up the memory; and
/// no file that is read is longer than a `u32` counts.
#[derive(Clone, Copy)]
struct Piece {
    /// Where the white space before it begins.
    from: u32,
    /// The key, or the value in a list.
    start: u32,
    value: u32,
    end: u32,
    /// Its comma or the closing bracket.
    after: u32,
}

impl Piece {
    fn lead<'t>(&self, text: &'t str) -> &'t str {
        &text[self.from as usize..self.start as usize]
    }
    fn trail<'t>(&self, text: &'t str) -> &'t str {
        &text[self.end as usize..self.after as usize]
    }
    fn whole(&self) -> Range<usize> {
        self.start as usize..self.end as usize
    }
    fn value<'t>(&self, text: &'t str) -> &'t str {
        &text[self.value as usize..self.end as usize]
    }
    /// The name of a member.
    fn key<'t>(&self, text: &'t str) -> Cow<'t, str> {
        let end = skip_plain_string(text, self.start as usize);
        unquoted(&text[self.start as usize..end])
    }
}

fn byte(text: &str, at: usize) -> u8 {
    text.as_bytes().get(at).copied().unwrap_or(0)
}

fn skip_space(text: &str, mut at: usize) -> usize {
    while matches!(text.as_bytes().get(at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
        at += 1;
    }
    at
}

fn skip_string(text: &str, start: usize) -> Sound<usize> {
    let bytes = text.as_bytes();
    let mut at = start + 1;
    loop {
        match bytes.get(at) {
            Some(b'"') => return Ok(at + 1),
            Some(b'\\') => {
                let long = match bytes.get(at + 1) {
                    Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => 2,
                    Some(b'u')
                        if bytes.get(at + 2..at + 6).is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit)) =>
                    {
                        6
                    }
                    _ => return wrong(text, at + 1, "a text has a \"\\\" that means nothing."),
                };
                at += long;
            }
            Some(0x20..) => at += 1,
            // Said where the text starts: its end may be missed only at the end of the file.
            _ => return damaged(start, "a text is not closed."),
        }
    }
}

/// The end of a string that is known to be sound.
fn skip_plain_string(text: &str, start: usize) -> usize {
    skip_string(text, start).unwrap_or(text.len())
}

fn skip_number(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let digits = |mut at: usize| {
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        at
    };
    let first = start + usize::from(byte(text, start) == b'-');
    let mut end = match bytes.get(first)? {
        b'0' => first + 1,
        b'1'..=b'9' => digits(first),
        _ => return None,
    };
    if byte(text, end) == b'.' && digits(end + 1) > end + 1 {
        end = digits(end + 1);
    }
    if matches!(byte(text, end), b'e' | b'E') {
        let power = end + 1 + usize::from(matches!(byte(text, end + 1), b'+' | b'-'));
        if digits(power) > power {
            end = digits(power);
        }
    }
    Some(end)
}

fn skip_scalar(text: &str, at: usize) -> Sound<usize> {
    if byte(text, at) == b'"' {
        return skip_string(text, at);
    }
    for word in ["true", "false", "null"] {
        if text.as_bytes()[at.min(text.len())..].starts_with(word.as_bytes()) {
            return Ok(at + word.len());
        }
    }
    match skip_number(text, at) {
        Some(end) => Ok(end),
        None => wrong(text, at, "a value was expected."),
    }
}

/// Past a key and its colon, to the value.
fn skip_key(text: &str, at: usize) -> Sound<usize> {
    if byte(text, at) != b'"' {
        return wrong(text, at, "a name in quotes was expected.");
    }
    let colon = skip_space(text, skip_string(text, at)?);
    if byte(text, colon) != b':' {
        return wrong(text, colon, "a \":\" was expected.");
    }
    Ok(skip_space(text, colon + 1))
}

/// The end of the value that starts at `at`. A loop and not a recursion, so no
/// file can use up the stack.
fn skip_value(text: &str, mut at: usize) -> Sound<usize> {
    let mut closing: Vec<u8> = Vec::new();
    loop {
        if let open @ (b'[' | b'{') = byte(text, at) {
            if closing.len() == DEEPEST {
                return damaged(at, "this is nested too deeply.");
            }
            let close = if open == b'[' { b']' } else { b'}' };
            at = skip_space(text, at + 1);
            if byte(text, at) != close {
                closing.push(close);
                if close == b'}' {
                    at = skip_key(text, at)?;
                }
                continue;
            }
            at += 1;
        } else {
            at = skip_scalar(text, at)?;
        }
        loop {
            let Some(&close) = closing.last() else { return Ok(at) };
            at = skip_space(text, at);
            if byte(text, at) == close {
                closing.pop();
                at += 1;
            } else if byte(text, at) == b',' {
                at = skip_space(text, at + 1);
                if close == b'}' {
                    at = skip_key(text, at)?;
                }
                break;
            } else {
                return wrong(text, at, format!("a \",\" or \"{}\" was expected.", char::from(close)));
            }
        }
    }
}

/// Shows `each` the pieces of the list or object that starts at `at`.
fn each_piece(text: &str, at: usize, mut each: impl FnMut(Piece)) -> Sound<()> {
    let close = if byte(text, at) == b'[' { b']' } else { b'}' };
    let mut from = at + 1;
    let mut start = skip_space(text, from);
    if byte(text, start) == close {
        return Ok(());
    }
    loop {
        let value = if close == b'}' { skip_key(text, start)? } else { start };
        let end = skip_value(text, value)?;
        let after = skip_space(text, end);
        let [from32, start32, value, end, after32] = [from, start, value, end, after].map(|at| at as u32);
        each(Piece { from: from32, start: start32, value, end, after: after32 });
        // Sound already, so what is no comma is the closing bracket.
        if byte(text, after) != b',' {
            return Ok(());
        }
        from = after + 1;
        start = skip_space(text, from);
    }
}

/// The first `most` pieces, and how many there are.
fn pieces(text: &str, at: usize, most: usize) -> Sound<(Vec<Piece>, usize)> {
    let (mut found, mut many) = (Vec::new(), 0);
    each_piece(text, at, |piece| {
        many += 1;
        if many <= most {
            found.push(piece);
        }
    })?;
    Ok((found, many))
}

/// Of what was read already, where nothing can be wrong any more.
fn pieces_of(text: &str, at: usize) -> Vec<Piece> {
    pieces(text, at, usize::MAX).map(|(found, _)| found).unwrap_or_default()
}

/// Where the text itself begins: some programs put a mark for the encoding first.
fn begin_of(text: &str) -> usize {
    skip_space(text, if text.starts_with('\u{feff}') { 3 } else { 0 })
}

/// A string of JSON, quotes and all, as what it says. A half of a letter, which
/// only an escape can write, becomes the sign for one that cannot be read.
fn unquoted(raw: &str) -> Cow<'_, str> {
    let inner = &raw[1..raw.len() - 1];
    if inner.contains('\\') { Cow::Owned(String::from_utf16_lossy(&units(inner))) } else { Cow::Borrowed(inner) }
}

fn units(inner: &str) -> Vec<u16> {
    let mut out = Vec::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.extend_from_slice(c.encode_utf16(&mut [0; 2]));
            continue;
        }
        out.push(match chars.next() {
            Some('b') => 8,
            Some('f') => 12,
            Some('n') => 10,
            Some('r') => 13,
            Some('t') => 9,
            Some('u') => {
                let hex = chars.as_str().get(..4).unwrap_or("0");
                chars.nth(3);
                u16::from_str_radix(hex, 16).unwrap_or(0xfffd)
            }
            Some(other) => other as u16,
            None => 0xfffd,
        });
    }
    out
}

/// An id is kept as `JSON.stringify` writes it, without the quotes. An ordinary
/// one is itself that way, and no two that differ become the same, not even with
/// halves of letters in them.
fn id_of(raw: &str) -> String {
    let inner = &raw[1..raw.len() - 1];
    if !inner.contains('\\') {
        return inner.to_string();
    }
    let mut out = String::with_capacity(inner.len());
    for unit in char::decode_utf16(units(inner)) {
        match unit {
            Ok(c) => push_escaped(&mut out, c),
            Err(half) => out.push_str(&format!("\\u{:04x}", half.unpaired_surrogate())),
        }
    }
    out
}

fn push_escaped(out: &mut String, c: char) {
    match c {
        '"' => out.push_str("\\\""),
        '\\' => out.push_str("\\\\"),
        '\u{8}' => out.push_str("\\b"),
        '\t' => out.push_str("\\t"),
        '\n' => out.push_str("\\n"),
        '\u{c}' => out.push_str("\\f"),
        '\r' => out.push_str("\\r"),
        '\0'..='\u{1f}' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
        _ => out.push(c),
    }
}

/// `text` as the inside of a JSON string, as `JSON.stringify` writes it: also
/// how an id is kept that somebody typed.
pub fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    text.chars().for_each(|c| push_escaped(&mut out, c));
    out
}

/// An id as somebody gave it: in quotes as JSON writes it, or as it is.
pub fn id_from(given: &str) -> String {
    let given = given.trim();
    if given.len() > 2 && given.starts_with('"') && skip_string(given, 0).is_ok_and(|end| end == given.len()) {
        return id_of(given);
    }
    escaped(given)
}

/// What an id says, to be read. Only the start of a long one.
pub fn shortened(id: &str) -> String {
    let all = units(id);
    match all.get(..40) {
        Some(start) if all.len() > 40 => format!("{}…", String::from_utf16_lossy(start)),
        _ => String::from_utf16_lossy(&all),
    }
}

/// `5,000`
pub fn count(many: usize) -> String {
    let digits = many.to_string();
    let mut out = String::new();
    for (nth, digit) in digits.chars().enumerate() {
        if nth > 0 && (digits.len() - nth).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The kinds of cards of the format; anything else is kept as it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Text,
    File,
    Link,
    Group,
    Other,
}

/// What a key is set to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum New {
    Text(String),
    /// Kept as [`id_of`] has it.
    Id(String),
    Whole(i64),
}

impl New {
    fn json(&self) -> String {
        match self {
            New::Text(text) => format!("\"{}\"", escaped(text)),
            New::Id(id) => format!("\"{id}\""),
            New::Whole(number) => number.to_string(),
        }
    }

    /// Whether the file says so already, maybe in other letters: `1e2` is 100.
    fn is(&self, raw: &str) -> bool {
        match self {
            New::Text(text) => raw.starts_with('"') && unquoted(raw) == text.as_str(),
            New::Id(id) => raw.starts_with('"') && id_of(raw) == *id,
            New::Whole(number) => number_in(raw) == Some(*number as f64),
        }
    }
}

fn number_in(raw: &str) -> Option<f64> {
    if !matches!(raw.as_bytes().first(), Some(b'-' | b'0'..=b'9')) {
        return None;
    }
    raw.parse().ok().filter(|number: &f64| number.is_finite())
}

/// The keys that are read here. Everything else stays in the text, unread.
const WORDS: [&str; 9] = ["type", "text", "file", "subpath", "url", "label", "color", "fromEnd", "toEnd"];

/// What a card and an arrow have in common.
#[derive(Debug, Clone, Default)]
pub struct Item {
    /// As [`id_of`] keeps it.
    pub id: String,
    /// A card and an arrow may have the same id: each kind is counted by itself.
    pub arrow: bool,
    /// Where it is in the text. `None`: it is new.
    stands: Option<Range<usize>>,
    /// What was changed, in that order. `None` takes a key away.
    sets: Vec<(&'static str, Option<New>)>,
    words: Vec<(&'static str, String)>,
    /// Keys of these that are there and hold no text.
    odd: Vec<&'static str>,
}

impl Item {
    fn made(id: String, arrow: bool) -> Item {
        let sets = vec![("id", Some(New::Id(id.clone())))];
        Item { id, arrow, sets, ..Item::default() }
    }

    /// Its id among all cards and arrows.
    pub fn key(&self) -> String {
        key_of(&self.id, self.arrow)
    }

    pub fn is_new(&self) -> bool {
        self.stands.is_none()
    }

    /// A text of it; `""` when it is missing or is no text.
    pub fn word(&self, key: &str) -> &str {
        self.words.iter().find(|(name, _)| *name == key).map_or("", |(_, text)| text)
    }

    /// Whether `key` holds this text already, or is not there.
    pub fn says(&self, key: &str, value: Option<&str>) -> bool {
        let found = self.words.iter().find(|(name, _)| *name == key);
        found.map(|(_, text)| text.as_str()) == value && (value.is_some() || !self.odd.contains(&key))
    }

    pub fn set(&mut self, key: &'static str, value: Option<New>) {
        self.words.retain(|(name, _)| *name != key);
        self.odd.retain(|name| *name != key);
        if let Some(New::Text(text)) = &value {
            self.words.push((key, text.clone()));
        }
        let known = self.sets.iter_mut().find(|(name, _)| *name == key);
        match known {
            Some((_, now @ Some(_))) if value.is_some() => *now = value,
            _ => {
                // Taken away and put in again, a key comes last, as in the app.
                self.sets.retain(|(name, _)| *name != key);
                self.sets.push((key, value));
            }
        }
    }

    pub fn say(&mut self, key: &'static str, text: impl Into<String>) {
        self.set(key, Some(New::Text(text.into())));
    }

    /// A number for what stood in the file: another one when anything of it but
    /// its place was changed. Where a card is, an AI is not told.
    pub fn mark(&self, text: &str) -> u64 {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        if let Some(stands) = &self.stands {
            let _ = each_piece(text, stands.start, |piece| {
                let key = piece.key(text);
                if !PLACE.contains(&&*key) {
                    (key, piece.value(text)).hash(&mut hasher);
                }
            });
        }
        hasher.finish()
    }

    /// As it is to be written.
    fn text<'t>(&self, text: &'t str) -> Cow<'t, str> {
        match &self.stands {
            Some(stands) if self.sets.is_empty() => Cow::Borrowed(&text[stands.clone()]),
            Some(stands) => changed_object(text, stands.start, &self.sets),
            None => {
                let keys = self.sets.iter().filter_map(|(key, value)| Some((key, value.as_ref()?)));
                let members: Vec<_> = keys.map(|(key, value)| format!("\"{key}\":{}", value.json())).collect();
                Cow::Owned(format!("{{{}}}", members.join(",")))
            }
        }
    }
}

pub fn key_of(id: &str, arrow: bool) -> String {
    format!("{}{id}", if arrow { '>' } else { '=' })
}

const PLACE: [&str; 4] = ["x", "y", "width", "height"];

/// Where a card is, moved in from places no screen can show.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct Card {
    pub item: Item,
    pub kind: Kind,
    pub area: Area,
}

impl Card {
    pub fn made(id: String, kind: Kind, area: Area) -> Card {
        let mut item = Item::made(id, false);
        let word = match kind {
            Kind::Text => "text",
            Kind::File => "file",
            Kind::Link => "link",
            Kind::Group | Kind::Other => "group",
        };
        item.say("type", word);
        // Nowhere, so that every key of its place is written.
        let nowhere = Area { x: f64::NAN, y: f64::NAN, width: f64::NAN, height: f64::NAN };
        let mut card = Card { item, kind, area: nowhere };
        card.put(area);
        card
    }

    /// Gives it another place. What stays as it was is not written, and the
    /// format knows whole pixels only.
    pub fn put(&mut self, area: Area) {
        let was = [self.area.x, self.area.y, self.area.width, self.area.height];
        let mut now = [area.x, area.y, area.width, area.height];
        for ((key, value), was) in PLACE.into_iter().zip(&mut now).zip(was) {
            if *value != was {
                *value = whole(*value);
                self.item.set(key, Some(New::Whole(*value as i64)));
            }
        }
        let [x, y, width, height] = now;
        self.area = Area { x, y, width, height };
    }

    /// Whether it is in a group: its middle is. A group is in another only if it
    /// is the smaller one too.
    pub fn is_in(&self, group: &Card) -> bool {
        group.area.has_middle_of(&self.area) && (self.kind != Kind::Group || self.area.size() < group.area.size())
    }
}

/// As `Math.round` has it: a half goes up.
fn whole(value: f64) -> f64 {
    if value.fract().abs() == 0.5 { value.ceil() } else { value.round() }
}

#[derive(Debug, Clone)]
pub struct Arrow {
    pub item: Item,
    /// The ids of its cards, which may lead to nothing.
    pub from: String,
    pub to: String,
}

impl Arrow {
    pub fn made(id: String, from: &str, to: &str) -> Arrow {
        let mut item = Item::made(id, true);
        item.set("fromNode", Some(New::Id(from.to_string())));
        item.set("toNode", Some(New::Id(to.to_string())));
        Arrow { item, from: from.to_string(), to: to.to_string() }
    }
}

/// A canvas as it is in a text, and what was changed since.
#[derive(Debug, Clone)]
pub struct Canvas<'t> {
    pub text: &'t str,
    /// From the back to the front.
    pub cards: Vec<Card>,
    pub arrows: Vec<Arrow>,
    /// Whether the text had neither card nor arrow.
    bare: bool,
}

impl Canvas<'_> {
    /// A new card lies in front of the others; a new group in front of the
    /// groups, but behind the cards.
    pub fn put(&mut self, card: Card) {
        let front = self.cards.iter().position(|other| other.kind != Kind::Group).filter(|_| card.kind == Kind::Group);
        self.cards.insert(front.unwrap_or(self.cards.len()), card);
    }
}

pub fn read(text: &str) -> Result<Canvas<'_>, Unreadable> {
    if text.len() > MOST_LONG && text.encode_utf16().count() > MOST_LONG {
        return Err(whole_file("This canvas is too large to open here. The limit is 5 MB."));
    }
    read_sound(text).map_err(|why| match why {
        No::Damaged(Damaged(at, message)) => {
            let before = &text.as_bytes()[..at.min(text.len())];
            Unreadable { line: Some(1 + before.iter().filter(|byte| **byte == b'\n').count()), message }
        }
        No::TooMany(many, what, most) => {
            whole_file(&format!("This canvas has {} {what}. SpaceLink opens up to {}.", count(many), count(most)))
        }
    })
}

fn whole_file(message: &str) -> Unreadable {
    Unreadable { line: None, message: message.into() }
}

enum No {
    Damaged(Damaged),
    TooMany(usize, &'static str, usize),
}

impl From<Damaged> for No {
    fn from(why: Damaged) -> No {
        No::Damaged(why)
    }
}

fn read_sound(text: &str) -> Result<Canvas<'_>, No> {
    let begin = begin_of(text);
    if begin >= text.len() {
        return Ok(Canvas { text, cards: Vec::new(), arrows: Vec::new(), bare: true });
    }
    if byte(text, begin) != b'{' {
        damaged(begin, "a \"{\" was expected.")?;
    }
    let end = skip_space(text, skip_value(text, begin)?);
    if end < text.len() {
        damaged(end, "the file goes on after its end.")?;
    }
    let list = |name: &'static str, most: usize| -> Sound<(Vec<Piece>, usize)> {
        let mut member = None;
        each_piece(text, begin, |piece| {
            if piece.key(text) == name {
                member = Some(piece);
            }
        })?;
        match member {
            None => Ok((Vec::new(), 0)),
            Some(member) if byte(text, member.value as usize) != b'[' => {
                damaged(member.start as usize, format!("\"{name}\" is not a list."))
            }
            Some(member) => pieces(text, member.value as usize, most),
        }
    };
    let (nodes, many) = list("nodes", MOST_CARDS)?;
    if many > MOST_CARDS {
        return Err(No::TooMany(many, "cards", MOST_CARDS));
    }
    let (edges, many) = list("edges", MOST_ARROWS)?;
    if many > MOST_ARROWS {
        return Err(No::TooMany(many, "arrows", MOST_ARROWS));
    }
    let (mut ids, mut cards, mut arrows) = (HashSet::new(), Vec::new(), Vec::new());
    for piece in &nodes {
        cards.push(read_card(text, piece, &mut ids)?);
    }
    ids.clear();
    for piece in &edges {
        let (item, found) = read_item(text, piece, true, &mut ids)?;
        let end = |key: usize| found.ends[key].filter(|raw| raw.starts_with('"')).map(id_of).unwrap_or_default();
        arrows.push(Arrow { item, from: end(0), to: end(1) });
    }
    let bare = cards.is_empty() && arrows.is_empty();
    Ok(Canvas { text, cards, arrows, bare })
}

/// What else was met on the way through a card or an arrow, as it is written.
#[derive(Default)]
struct Found<'t> {
    place: [Option<&'t str>; 4],
    ends: [Option<&'t str>; 2],
}

fn read_item<'t>(text: &'t str, piece: &Piece, arrow: bool, ids: &mut HashSet<String>) -> Sound<(Item, Found<'t>)> {
    let at = piece.start as usize;
    let (a, what) = if arrow { ("an arrow", "arrow") } else { ("a card", "card") };
    if byte(text, at) != b'{' {
        return damaged(at, format!("{a} was expected."));
    }
    // Only what is there last under a name counts, as `JSON.parse` has it.
    let (mut id, mut found) = (None, Found::default());
    let mut words: [Option<&str>; WORDS.len()] = Default::default();
    each_piece(text, at, |member| {
        let (key, value) = (member.key(text), Some(member.value(text)));
        if key == "id" {
            id = value;
        } else if let Some(nth) = PLACE.iter().position(|name| *name == key) {
            found.place[nth] = value;
        } else if let Some(nth) = ["fromNode", "toNode"].iter().position(|name| *name == key) {
            found.ends[nth] = value;
        } else if let Some(nth) = WORDS.iter().position(|name| *name == key) {
            words[nth] = value;
        }
    })?;
    let Some(id) = id.filter(|raw| raw.starts_with('"') && raw.len() > 2).map(id_of) else {
        return damaged(at, format!("{a} has no id."));
    };
    if !ids.insert(id.clone()) {
        return damaged(at, format!("two {what}s have the same id \"{}\".", shortened(&id)));
    }
    let mut item = Item { id, arrow, stands: Some(piece.whole()), ..Item::default() };
    for (key, raw) in WORDS.into_iter().zip(words).filter_map(|(key, raw)| Some((key, raw?))) {
        if raw.starts_with('"') {
            item.words.push((key, unquoted(raw).into_owned()));
        } else {
            item.odd.push(key);
        }
    }
    Ok((item, found))
}

fn read_card(text: &str, piece: &Piece, ids: &mut HashSet<String>) -> Sound<Card> {
    let (item, found) = read_item(text, piece, false, ids)?;
    let mut place = [0.0; 4];
    for ((slot, raw), key) in place.iter_mut().zip(found.place).zip(PLACE) {
        let Some(number) = raw.and_then(number_in) else {
            let id = shortened(&item.id);
            return damaged(piece.start as usize, format!("the \"{key}\" of the card \"{id}\" is not a number."));
        };
        *slot = number;
    }
    /// Browsers lose their way in styles beyond some 30 million pixels.
    const FAR: f64 = 10_000_000.0;
    let [x, y, width, height] = place;
    let area = Area {
        x: x.clamp(-FAR, FAR),
        y: y.clamp(-FAR, FAR),
        width: width.clamp(0.0, FAR),
        height: height.clamp(0.0, FAR),
    };
    let kind = match item.word("type") {
        "text" => Kind::Text,
        "file" => Kind::File,
        "link" => Kind::Link,
        "group" => Kind::Group,
        _ => Kind::Other,
    };
    Ok(Card { item, kind, area })
}

/* ---- writing --------------------------------------------------------- */

/// How entries are set apart: what is before each, and what is after the last.
#[derive(Clone, Copy)]
struct Style<'a> {
    lead: &'a str,
    trail: &'a str,
}

/// A part as it is to be written, and which piece it was; a new one has none.
struct Part<'t> {
    text: Cow<'t, str>,
    piece: Option<usize>,
}

/// The text of a canvas. What did not change is written as it stands there;
/// `Err` when nobody could open it again.
pub fn write(canvas: &Canvas<'_>) -> Result<String, String> {
    let text = canvas.text;
    let begin = begin_of(text);
    let cards = || canvas.cards.iter().map(|card| &card.item).collect::<Vec<_>>();
    let arrows = || canvas.arrows.iter().map(|arrow| &arrow.item).collect::<Vec<_>>();
    let out = if begin < text.len() {
        let end = skip_value(text, begin).unwrap_or(text.len());
        let now = changed_canvas(canvas, begin, &cards(), &arrows());
        [&text[..begin], &now, &text[end..]].concat()
    } else if canvas.cards.is_empty() && canvas.arrows.is_empty() {
        text.to_string()
    } else {
        let style = Style { lead: "\n\t\t", trail: "\n\t" };
        let [nodes, edges] = [cards(), arrows()].map(|items| new_list(text, &items, style));
        format!("{{\n\t\"nodes\":{nodes},\n\t\"edges\":{edges}\n}}")
    };
    if out.len() > MOST_LONG && out.encode_utf16().count() > MOST_LONG {
        return Err("This canvas would be too large to open again. The limit is 5 MB.".into());
    }
    Ok(out)
}

/// The two lists put into the object of the file, and nothing else touched.
fn changed_canvas(canvas: &Canvas<'_>, at: usize, cards: &[&Item], arrows: &[&Item]) -> String {
    let text = canvas.text;
    let top = pieces_of(text, at);
    let lists = [("nodes", cards), ("edges", arrows)];
    let places = lists.map(|(name, _)| top.iter().rposition(|piece| piece.key(text) == name));
    let mut parts: Vec<Part<'_>> = top
        .iter()
        .enumerate()
        .map(|(nth, piece)| {
            let text = match places.iter().position(|place| *place == Some(nth)) {
                Some(list) => {
                    let style = style_for(text, Some(piece), canvas.bare);
                    let now = changed_list(text, piece.value as usize, lists[list].1, style.each());
                    Cow::Owned(text[piece.start as usize..piece.value as usize].to_string() + &now)
                }
                None => Cow::Borrowed(&text[piece.whole()]),
            };
            Part { text, piece: Some(nth) }
        })
        .collect();
    for ((name, items), place) in lists.into_iter().zip(places) {
        // A list that the file does not have, and that is still empty, is not news.
        if place.is_none() && !items.is_empty() {
            let list = new_list(text, items, style_for(text, top.first(), canvas.bare).each());
            parts.push(Part { text: Cow::Owned(format!("\"{name}\"{}{list}", colon_of(text, &top))), piece: None });
        }
    }
    if top.is_empty() && parts.is_empty() {
        return text[at..skip_value(text, at).unwrap_or(text.len())].to_string();
    }
    format!("{{{}}}", joined(text, &parts, Style { lead: "\n\t", trail: "\n" }, &top))
}

fn colon_of<'t>(text: &'t str, pieces: &[Piece]) -> &'t str {
    pieces.first().map_or(":", |first| &text[skip_plain_string(text, first.start as usize)..first.value as usize])
}

struct OwnStyle {
    lead: String,
    trail: String,
}

impl OwnStyle {
    fn each(&self) -> Style<'_> {
        Style { lead: &self.lead, trail: &self.trail }
    }
}

/// For a list that is still empty: each entry on a line of its own, one step
/// further in than the list. Only a file that keeps its cards on one line stays on it.
fn style_for(text: &str, member: Option<&Piece>, bare: bool) -> OwnStyle {
    let own = member.map_or("\n\t", |member| member.lead(text));
    let Some(line) = own.rfind('\n') else {
        let apart = bare || text.contains('\n');
        let [lead, trail] = if apart { ["\n\t\t", "\n\t"] } else { ["", ""] };
        return OwnStyle { lead: lead.into(), trail: trail.into() };
    };
    let start = if own[..line].ends_with('\r') { line - 1 } else { line };
    let step = &own[line + 1..];
    OwnStyle {
        lead: format!("{}{}", &own[start..], if step.is_empty() { "\t" } else { step }),
        trail: own[start..].into(),
    }
}

fn new_list(text: &str, items: &[&Item], style: Style<'_>) -> String {
    let parts: Vec<_> = items.iter().map(|item| Part { text: item.text(text), piece: None }).collect();
    format!("[{}]", joined(text, &parts, style, &[]))
}

fn changed_list(text: &str, at: usize, items: &[&Item], empty: Style<'_>) -> String {
    let old = pieces_of(text, at);
    let mut touched = items.len() != old.len();
    let mut parts = Vec::with_capacity(items.len());
    for (nth, item) in items.iter().enumerate() {
        let now = item.text(text);
        let piece = item
            .stands
            .as_ref()
            .and_then(|stands| old.binary_search_by_key(&(stands.start as u32), |piece| piece.start).ok());
        touched |= piece != Some(nth) || now != text[old[nth].whole()];
        parts.push(Part { text: now, piece });
    }
    if !touched {
        return text[at..skip_value(text, at).unwrap_or(text.len())].to_string();
    }
    format!("[{}]", joined(text, &parts, empty, &old))
}

/// The parts with commas between them and the space around each. The space
/// before the first and after the last belongs to the brackets: it stays there,
/// whichever parts those are now.
fn joined(text: &str, parts: &[Part<'_>], empty: Style<'_>, old: &[Piece]) -> String {
    let (first, second, last) = (old.first(), old.get(1), old.last());
    // A new one is set apart as the second is, which has no bracket beside it.
    let lead = second.or(first).map_or(empty.lead, |piece| piece.lead(text));
    let trail = if second.is_some() { first.map_or("", |piece| piece.trail(text)) } else { "" };
    let mut out = String::new();
    for (nth, part) in parts.iter().enumerate() {
        if nth > 0 {
            out.push(',');
        }
        let piece = part.piece.map(|at| &old[at]);
        out.push_str(match piece {
            _ if nth == 0 => first.map_or(empty.lead, |piece| piece.lead(text)),
            Some(piece) if part.piece != Some(0) => piece.lead(text),
            _ => lead,
        });
        out.push_str(&part.text);
        out.push_str(match piece {
            _ if nth + 1 == parts.len() => last.map_or(empty.trail, |piece| piece.trail(text)),
            Some(piece) if part.piece != Some(old.len() - 1) => piece.trail(text),
            _ => trail,
        });
    }
    out
}

/// The card or arrow at `at` with the keys that changed, and nothing else touched.
fn changed_object<'t>(text: &'t str, at: usize, sets: &[(&'static str, Option<New>)]) -> Cow<'t, str> {
    let old = pieces_of(text, at);
    // Of a key that is there twice, the last one counts.
    let of: Vec<Option<usize>> =
        old.iter().map(|piece| sets.iter().position(|(key, _)| *key == piece.key(text))).collect();
    let last: Vec<Option<usize>> = (0..sets.len()).map(|set| of.iter().rposition(|of| *of == Some(set))).collect();
    let mut parts = Vec::with_capacity(old.len());
    let mut touched = false;
    for (nth, piece) in old.iter().enumerate() {
        let now = match of[nth].map(|set| (last[set], &sets[set].1)) {
            Some((_, None)) => {
                touched = true;
                continue;
            }
            Some((last, Some(value))) if last == Some(nth) && !value.is(piece.value(text)) => {
                touched = true;
                Cow::Owned(format!("{}{}", &text[piece.start as usize..piece.value as usize], value.json()))
            }
            _ => Cow::Borrowed(&text[piece.whole()]),
        };
        parts.push(Part { text: now, piece: Some(nth) });
    }
    for (nth, (key, value)) in sets.iter().enumerate() {
        if let Some(value) = value
            && last[nth].is_none()
        {
            touched = true;
            let now = format!("\"{key}\"{}{}", colon_of(text, &old), value.json());
            parts.push(Part { text: Cow::Owned(now), piece: None });
        }
    }
    if !touched {
        return Cow::Borrowed(&text[at..skip_value(text, at).unwrap_or(text.len())]);
    }
    Cow::Owned(format!("{{{}}}", joined(text, &parts, Style { lead: "", trail: "" }, &old)))
}
