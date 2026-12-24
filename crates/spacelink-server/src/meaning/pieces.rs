//! A note in pieces of one block each: a paragraph, a list item, a table row.
//! Each gets a meaning of its own, since a day's note is about many things.

use std::sync::Arc;

use crate::common::js::{is_js_whitespace, js_trim};

/// How long a piece may be, and how much of a heading counts, in characters.
const LONGEST_PIECE: usize = 500;
/// How much of a note is looked at, in bytes.
pub const LONGEST_NOTE: usize = 1 << 20;
/// From how many characters on a run without spaces is no word: an embedded
/// picture, a key.
const NO_WORD: usize = 201;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    /// Where it begins, counted from 1.
    pub line: usize,
    /// The heading it is under, or `""`. Shared: one of any length can have many
    /// thousand pieces under it.
    pub heading: Arc<str>,
    pub text: String,
}

pub fn pieces(text: &str) -> Vec<Piece> {
    let text = beginning_of(text);
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let lines: Vec<&str> = text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).collect();
    let mut cut = Cutter::default();
    let is_rule = |line: &str, rules: &[&str]| rules.contains(&line.trim_end_matches(is_js_whitespace));

    let mut at = 0;
    if is_rule(lines[0], &["---"])
        && let Some(close) = (1..lines.len()).find(|at| is_rule(lines[*at], &["---", "..."]))
    {
        for (at, line) in lines.iter().enumerate().take(close).skip(1) {
            cut.add(at + 1, line);
        }
        cut.end();
        at = close + 1;
    }

    let mut fence: Option<&str> = None;
    for (at, line) in lines.iter().enumerate().skip(at) {
        let mark = fence_of(line);
        if let Some(open) = fence {
            if mark.is_some_and(|mark| mark.starts_with(open) && js_trim(line) == mark) {
                fence = None;
                cut.end();
            } else {
                cut.add(at + 1, line);
            }
        } else if mark.is_some() {
            cut.end();
            fence = mark;
        } else if let Some(name) = heading_of(line) {
            cut.end();
            cut.head(at + 1, name);
        } else if is_blank(line) {
            cut.end();
        } else {
            if is_list_item(line) || line.trim_start_matches(is_js_whitespace).starts_with('|') {
                cut.end();
            }
            cut.add(at + 1, line);
        }
    }
    cut.end();
    cut.end_heading();
    cut.pieces
}

/// As much of a note as is looked at: whole lines, if there are any.
fn beginning_of(text: &str) -> &str {
    if text.len() <= LONGEST_NOTE {
        return text;
    }
    let line = text.as_bytes()[..LONGEST_NOTE].iter().rposition(|b| *b == b'\n').map(|at| at + 1);
    &text[..line.unwrap_or_else(|| text.floor_char_boundary(LONGEST_NOTE))]
}

/// `trim() === ''`.
fn is_blank(line: &str) -> bool {
    line.chars().all(is_js_whitespace)
}

/// `/^\s*(`{3,}|~{3,})/`: what a fence is made of.
fn fence_of(line: &str) -> Option<&str> {
    let bare = line.trim_start_matches(is_js_whitespace);
    let mark = bare.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let run = bare.len() - bare.trim_start_matches(mark).len();
    (run >= 3).then(|| &bare[..run])
}

/// `/^\s*([-*+]|\d{1,9}[.)])[ \t]/`
fn is_list_item(line: &str) -> bool {
    let bare = line.trim_start_matches(is_js_whitespace);
    let digits = bare.bytes().take_while(u8::is_ascii_digit).count();
    let after = match digits {
        0 => bare.strip_prefix(['-', '*', '+']),
        1..=9 => bare[digits..].strip_prefix(['.', ')']),
        _ => None,
    };
    after.is_some_and(|after| after.starts_with([' ', '\t']))
}

/// The words of a heading, without the `#`s before and after them.
fn heading_of(line: &str) -> Option<&str> {
    let level = line.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&level) || !line[level..].starts_with([' ', '\t']) {
        return None;
    }
    let name = line[level..].trim_start_matches([' ', '\t']);
    let end = name.trim_end_matches([' ', '\t']);
    let open = end.trim_end_matches('#');
    Some(if open.len() < end.len() && open.ends_with([' ', '\t']) { open } else { name })
}

/// Without addresses, and without the long runs an embedded picture or a key is.
fn readable(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("http") {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let after = rest.strip_prefix("https://").or_else(|| rest.strip_prefix("http://"));
        let ends = |c: char| is_js_whitespace(c) || matches!(c, ')' | '>' | ']');
        match after.map(|after| (after, after.find(ends).unwrap_or(after.len()))) {
            Some((after, length)) if length > 0 => {
                out.push(' ');
                rest = &after[length..];
            }
            _ => {
                out.push_str("http");
                rest = &rest["http".len()..];
            }
        }
    }
    out.push_str(rest);
    if out.len() < NO_WORD {
        return out;
    }

    let mut kept = String::with_capacity(out.len());
    let mut rest = out.as_str();
    while !rest.is_empty() {
        let run = rest.bytes().take_while(u8::is_ascii_graphic).count();
        if run < NO_WORD {
            kept.push_str(&rest[..run]);
        } else {
            kept.push(' ');
        }
        let other = rest[run..].find(|c: char| c.is_ascii_graphic()).unwrap_or(rest.len() - run);
        kept.push_str(&rest[run..run + other]);
        rest = &rest[run + other..];
    }
    kept
}

/// The pieces made so far, and the block that is being put together.
struct Cutter {
    pieces: Vec<Piece>,
    heading: Arc<str>,
    /// Where the heading is, until there is a piece under it.
    unused_heading: Option<usize>,
    block: String,
    /// Of the block, in characters.
    length: usize,
    /// Where the block begins.
    start: Option<usize>,
}

impl Default for Cutter {
    fn default() -> Self {
        Cutter {
            pieces: Vec::new(),
            heading: "".into(),
            unused_heading: None,
            block: String::new(),
            length: 0,
            start: None,
        }
    }
}

impl Cutter {
    /// A line of the block, which begins with it if there is none.
    fn add(&mut self, number: usize, line: &str) {
        let mut rest = line;
        let mut length = rest.chars().count();
        if self.length > 0 && self.length + length > LONGEST_PIECE {
            self.end();
        }
        self.start.get_or_insert(number);
        while length > LONGEST_PIECE {
            // After the last space of its second half, or in the middle of a word.
            let (mut space, mut full) = (None, (0, 0));
            for (index, (at, c)) in rest.char_indices().take(LONGEST_PIECE).enumerate() {
                full = (index + 1, at + c.len_utf8());
                if is_js_whitespace(c) && index >= LONGEST_PIECE / 2 {
                    space = Some(full);
                }
            }
            let (characters, end) = space.unwrap_or(full);
            self.push(number, &rest[..end]);
            rest = &rest[end..];
            length -= characters;
            // Below empty lines in a fence the block began before this line.
            self.start = Some(number);
        }
        if self.length > 0 {
            self.block.push('\n');
            self.length += 1;
        }
        self.block.push_str(rest);
        self.length += length;
    }

    fn end(&mut self) {
        let block = std::mem::take(&mut self.block);
        if let Some(start) = self.start.take() {
            self.push(start, &block);
        }
        self.length = 0;
    }

    fn push(&mut self, line: usize, text: &str) {
        let text = readable(text);
        if !is_blank(&text) {
            self.pieces.push(Piece { line, heading: Arc::clone(&self.heading), text });
            self.unused_heading = None;
        }
    }

    fn head(&mut self, line: usize, name: &str) {
        self.end_heading();
        let name = readable(name);
        let name = js_trim(&name);
        let end = name.char_indices().nth(LONGEST_PIECE).map_or(name.len(), |(at, _)| at);
        self.heading = name[..end].into();
        self.unused_heading = (end > 0).then_some(line);
    }

    /// A heading with nothing under it is a piece itself.
    fn end_heading(&mut self) {
        if let Some(line) = self.unused_heading.take() {
            let text = self.heading.to_string();
            self.pieces.push(Piece { line, heading: "".into(), text });
        }
    }
}
