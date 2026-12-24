//! Comments in notes and on cards, as `src/core/comments.ts` reads and writes them: a
//! callout of the kind `comment` under what it is about, with the name and the time in
//! its title and each answer as a paragraph that begins with `**name, time:**`. Both
//! are held to `src/core/comments-cases.json`. What is written is in `write`.

use std::collections::HashMap;

use crate::front::{self, is_space, trim, trim_end};
use crate::prose;
use crate::text::floor;

mod mend;
mod write;

pub(crate) use mend::mended;
pub(crate) use write::{
    add, answer, answer_on_card, block_at, clean_name, contained, contained_title, is_unseen, on_card, says_nothing,
};

/// The first line or an answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub(crate) name: String,
    /// `2026-12-24 14:05`, or empty.
    pub(crate) time: String,
    pub(crate) text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Comment {
    /// Its first and its last line in the note, from 1.
    pub(crate) line: usize,
    pub(crate) end: usize,
    /// The text of the block it stands under; empty when there is none.
    pub(crate) about: String,
    /// What was said first, and the answers. Never empty.
    pub(crate) entries: Vec<Entry>,
    /// Which one it is, from 0, of those that say the same about the same.
    pub(crate) nth: usize,
}

/* ---- what stands where ---- */

/// A quote or a list item.
struct Container {
    is_quote: bool,
    /// How far the text of an item is indented from what the item stands in.
    width: usize,
    parent: Option<usize>,
    depth: usize,
    /// Lines from 0; `to` is the first one after it.
    from: usize,
    to: usize,
    /// The outermost quote it is in, or itself.
    outer: Option<usize>,
    /// For an outermost quote: where it begins on each of its lines.
    starts: Vec<usize>,
    /// The comment it is, or is in.
    comment: Option<usize>,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Paragraph,
    Heading,
    Table,
    Code,
    Fence,
    Math,
    Html,
    Hidden,
}

struct Leaf {
    kind: Kind,
    inside: Option<usize>,
    from: usize,
    to: usize,
    /// Where the text begins on each line, behind the quotes and lists it is in.
    starts: Vec<usize>,
    /// `Fence`: the sign it was opened with, and how often.
    mark: (u8, usize),
    /// `Math`: the line that ends it. `None`: nothing goes on.
    until: Option<usize>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Target {
    Leaf(usize),
    Container(usize),
}

struct Found {
    container: usize,
    from: usize,
    starts: Vec<usize>,
    under: Option<Target>,
}

/// As many as the reading view follows; what is deeper is text.
const MAX_DEPTH: usize = 100;

/// The HTML that is a block of its own wherever it stands, as CommonMark lists it.
const HTML: &str = " address article aside base basefont blockquote body caption center col colgroup dd details dialog \
    dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe \
    legend li link main menu menuitem nav noframes ol optgroup option p param pre script search section style summary \
    table tbody td textarea tfoot th thead title tr track ul ";

/// A place in a line: `at` counts bytes and `column` what they take up, a tab up to four
/// and a letter that is hidden as many as it has units of UTF-16, as the app counts.
#[derive(Clone, Copy)]
struct Place {
    at: usize,
    column: usize,
}

const fn is_blank(c: u8) -> bool {
    matches!(c, b' ' | b'\t')
}

/// The first sign at or behind `from` that is no space, in a line as a reader sees it;
/// `typed` is the same one as it is.
fn text_from(line: &[u8], typed: &[u8], from: Place) -> Place {
    let Place { mut at, mut column } = from;
    while line.get(at).is_some_and(|c| is_blank(*c)) {
        column += match typed[at] {
            _ if line[at] == b'\t' => 4 - column % 4,
            0x80..0xc0 => 0,
            0xf0.. => 2,
            _ => 1,
        };
        at += 1;
    }
    Place { at, column }
}

/// `columns` of space further on; it may end inside a tab. `line` is as it was typed: a
/// letter that is hidden looks like a space, and is none.
fn onward(line: &[u8], from: Place, columns: usize) -> Place {
    let Place { mut at, mut column } = from;
    let to = column + columns;
    while column < to && line.get(at).is_some_and(|c| is_blank(*c)) {
        let next = if line[at] == b'\t' { column + 4 - column % 4 } else { column + 1 };
        if next > to {
            return Place { at, column: to };
        }
        column = next;
        at += 1;
    }
    Place { at, column }
}

/// Behind the `>` at `quote`, and the space that belongs to it.
fn behind_quote(line: &[u8], quote: Place) -> Place {
    onward(line, Place { at: quote.at + 1, column: quote.column + 1 }, 1)
}

/// Without the spaces and tabs around it: other white space is text to the format.
fn trim_blank(text: &[u8]) -> &[u8] {
    trim_blank_end(&text[text.iter().take_while(|c| is_blank(**c)).count()..])
}

fn trim_blank_end(text: &[u8]) -> &[u8] {
    &text[..text.iter().rposition(|c| !is_blank(*c)).map_or(0, |last| last + 1)]
}

/// The text of a line, or of a part of one that begins and ends where a sign does.
fn as_text(line: &[u8]) -> &str {
    std::str::from_utf8(line).unwrap_or_default()
}

fn run(text: &[u8], sign: u8) -> usize {
    text.iter().take_while(|c| **c == sign).count()
}

fn is_heading(rest: &[u8]) -> bool {
    let level = run(rest, b'#');
    (1..=6).contains(&level) && rest.get(level).is_none_or(|c| is_blank(*c))
}

fn is_underline(rest: &[u8]) -> bool {
    let Some(&sign) = rest.first() else { return false };
    matches!(sign, b'=' | b'-') && rest[run(rest, sign)..].iter().all(|c| is_blank(*c))
}

fn is_rule(rest: &[u8]) -> bool {
    let sign = rest[0];
    matches!(sign, b'-' | b'_' | b'*')
        && rest.iter().all(|c| *c == sign || is_blank(*c))
        && rest.iter().filter(|c| **c == sign).count() >= 3
}

/// The sign and the length of the fence that is opened there.
fn fence(rest: &[u8]) -> Option<(u8, usize)> {
    let sign = rest[0];
    let long = run(rest, sign);
    let opens = matches!(sign, b'`' | b'~') && long >= 3 && !(sign == b'`' && rest[long..].contains(&b'`'));
    opens.then_some((sign, long))
}

/// How long `-` or `12.` is, and the number.
fn marker(rest: &[u8]) -> Option<(usize, Option<u32>)> {
    let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
    let (long, number) = match digits {
        0 if matches!(rest.first(), Some(b'-' | b'+' | b'*')) => (1, None),
        1..=9 if matches!(rest.get(digits), Some(b'.' | b')')) => {
            (digits + 1, std::str::from_utf8(&rest[..digits]).ok().and_then(|digits| digits.parse().ok()))
        }
        _ => return None,
    };
    rest.get(long).is_none_or(|c| is_blank(*c)).then_some((long, number))
}

fn is_footnote(rest: &[u8]) -> bool {
    let Some(name) = rest.strip_prefix(b"[^") else { return false };
    let Some(long) = name.iter().position(|c| *c == b']') else { return false };
    long > 0 && !as_text(&name[..long]).contains(is_space) && name[long..].starts_with(b"]:")
}

/// `| --- | :-: |`
fn is_divider(rest: &[u8]) -> bool {
    let line = trim_blank_end(rest);
    let line = line.strip_prefix(b"|").unwrap_or(line);
    let line = line.strip_suffix(b"|").unwrap_or(line);
    line.split(|c| *c == b'|').all(|cell| {
        let cell = trim_blank(cell);
        let cell = cell.strip_prefix(b":").unwrap_or(cell);
        let cell = cell.strip_suffix(b":").unwrap_or(cell);
        !cell.is_empty() && cell.iter().all(|c| *c == b'-')
    })
}

fn is_html(rest: &[u8]) -> bool {
    let Some(tag) = rest.strip_prefix(b"<") else { return false };
    let tag = tag.strip_prefix(b"/").unwrap_or(tag);
    let long = tag.iter().take_while(|c| c.is_ascii_alphanumeric()).count();
    let name = String::from_utf8_lossy(&tag[..long]).to_ascii_lowercase();
    let behind = &tag[long..];
    let ends = behind.is_empty() || is_blank(behind[0]) || behind[0] == b'>' || behind.starts_with(b"/>");
    long > 0 && ends && HTML.contains(&format!(" {name} "))
}

/// Whether a line begins something else than a paragraph, quotes and lists apart.
fn begins_block(rest: &[u8]) -> bool {
    is_heading(rest)
        || is_rule(rest)
        || fence(rest).is_some()
        || is_footnote(rest)
        || rest.starts_with(b"<!--")
        || is_html(rest)
}

/// How long `[!comment]-` is there, with the spaces behind it.
fn comment_sign(rest: &[u8]) -> Option<usize> {
    const SIGN: &[u8] = b"[!comment]";
    let long = SIGN.len();
    rest.get(..long).filter(|there| there.eq_ignore_ascii_case(SIGN))?;
    let long = long + usize::from(matches!(rest.get(long), Some(b'+' | b'-')));
    Some(long + rest[long..].iter().take_while(|c| is_blank(**c)).count())
}

/// The lines without their ends; a line can end in a lone `\r` too.
fn lines_of(text: &[u8]) -> Vec<&[u8]> {
    let (mut lines, mut from, mut i) = (Vec::new(), 0, 0);
    while i < text.len() {
        let long = match text[i] {
            b'\r' if text.get(i + 1) == Some(&b'\n') => 2,
            b'\r' | b'\n' => 1,
            _ => 0,
        };
        if long > 0 {
            lines.push(&text[from..i]);
            from = i + long;
        }
        i += long.max(1);
    }
    lines.push(&text[from..]);
    lines
}

/// Everything a line is asked with, while the note is gone through.
struct Scan {
    containers: Vec<Container>,
    leaves: Vec<Leaf>,
    /// Those a comment can be about: neither hidden nor in one.
    texts: Vec<usize>,
    comments: Vec<Found>,
    /// The quotes and items that are open, by their places in `containers`.
    open: Vec<usize>,
    leaf: Option<usize>,
    /// The last text that is no comment.
    last: Option<usize>,
    /// The lines that end in `$$`, and the first of them that may still be ahead.
    math_ends: Vec<usize>,
    next_math_end: usize,
    /// Before this line no `$$` of a quote finds its end.
    no_math_before: usize,
}

impl Scan {
    fn close_to(&mut self, depth: usize, line: usize) {
        for container in self.open.drain(depth.min(self.open.len())..) {
            self.containers[container].to = line;
        }
    }

    fn begin(&mut self, kind: Kind, line: usize, start: usize) -> &mut Leaf {
        let inside = self.open.last().copied();
        self.leaves.push(Leaf {
            kind,
            inside,
            from: line,
            to: line + 1,
            starts: vec![start],
            mark: (0, 0),
            until: Some(line),
        });
        let made = self.leaves.len() - 1;
        self.leaf = Some(made);
        if kind != Kind::Hidden && inside.is_none_or(|inside| self.containers[inside].comment.is_none()) {
            self.last = Some(made);
            self.texts.push(made);
        }
        &mut self.leaves[made]
    }

    fn go_on(&mut self, line: usize, start: usize) {
        let Some(leaf) = self.leaf else { return };
        let leaf = &mut self.leaves[leaf];
        // Blank lines in code, which has gone on behind them.
        while leaf.starts.len() < line - leaf.from {
            leaf.starts.push(usize::MAX);
        }
        leaf.starts.push(start);
        leaf.to = line + 1;
    }

    fn note(&mut self, container: usize, before: usize, behind: usize) {
        let of = &mut self.containers[container];
        if of.outer == Some(container) {
            of.starts.push(before);
        }
        if let Some(comment) = of.comment.map(|comment| &mut self.comments[comment])
            && comment.container == container
        {
            comment.starts.push(behind);
        }
    }

    /// The line that ends the formula begun at `line`, which is in the first `depth` of
    /// the open quotes and items.
    fn math_end(&mut self, rest: &[u8], line: usize, depth: usize, shown: &[&[u8]]) -> Option<usize> {
        let whole = trim_blank_end(rest);
        if whole.len() >= 4 && whole.ends_with(b"$$") {
            return Some(line);
        }
        let is_quoted_one = self.open.iter().take(depth).any(|container| self.containers[*container].is_quote);
        if is_quoted_one && line < self.no_math_before {
            return None;
        }
        while self.math_ends.get(self.next_math_end).is_some_and(|end| *end <= line) {
            self.next_math_end += 1;
        }
        let end = *self.math_ends.get(self.next_math_end)?;
        if is_quoted_one {
            for (at, line) in shown.iter().enumerate().take(end + 1).skip(line + 1) {
                if !is_quoted(line) {
                    self.no_math_before = at;
                    return None;
                }
            }
        }
        Some(end)
    }
}

/// Whether a line begins with a `>`, behind the signs of items at most.
fn is_quoted(line: &[u8]) -> bool {
    let mut rest = trim_blank(line);
    while let Some((long, _)) = marker(rest) {
        rest = trim_blank(&rest[long..]);
    }
    rest.starts_with(b">")
}

/// `shown` is the note as a reader sees it, and `typed` the same lines as they are.
fn scan(shown: &[&[u8]], typed: &[&[u8]]) -> Scan {
    let ends = shown.iter().enumerate().filter(|(_, line)| trim_end(as_text(line)).ends_with("$$")).map(|(at, _)| at);
    let mut s = Scan {
        containers: Vec::new(),
        leaves: Vec::new(),
        texts: Vec::new(),
        comments: Vec::new(),
        open: Vec::new(),
        leaf: None,
        last: None,
        math_ends: ends.collect(),
        next_math_end: 0,
        no_math_before: 0,
    };
    // The list item whose first line, the one before, has nothing in it.
    let mut empty: Option<usize> = None;

    for (line, (source, typed)) in shown.iter().copied().zip(typed.iter().copied()).enumerate() {
        let mut place = Place { at: 0, column: 0 };
        let mut text = text_from(source, typed, place);
        let mut matched = 0;

        // Which of the open quotes and items this line is in as well.
        while matched < s.open.len() {
            let id = s.open[matched];
            let blank = text.at >= source.len();
            if s.containers[id].is_quote {
                // Indented by any much: the renderer takes it for the same quote.
                if source.get(text.at) != Some(&b'>') {
                    break;
                }
                let before = place.at;
                place = behind_quote(typed, text);
                text = text_from(source, typed, place);
                s.note(id, before, place.at);
            } else if !blank {
                let width = s.containers[id].width;
                if text.column.saturating_sub(place.column) < width {
                    break;
                }
                place = onward(typed, place, width);
            }
            matched += 1;
        }
        let blank = text.at >= source.len();

        let now = s.leaf;
        let now_kind = now.map(|leaf| s.leaves[leaf].kind);
        let until = now.and_then(|leaf| s.leaves[leaf].until);
        if now_kind == Some(Kind::Math) && until.is_some_and(|until| line <= until) {
            for nth in matched..s.open.len() {
                s.note(s.open[nth], text.at, text.at);
            }
            s.go_on(line, place.at);
            continue;
        }
        if let (Some(leaf), Some(kind @ (Kind::Fence | Kind::Hidden))) = (now, now_kind)
            && matched == s.open.len()
            && until.is_some()
        {
            s.go_on(line, place.at);
            let rest = source.get(text.at..).unwrap_or_default();
            let (sign, least) = s.leaves[leaf].mark;
            let ended = if kind == Kind::Hidden {
                has(rest, b"-->")
            } else {
                let long = run(rest, sign);
                text.column.saturating_sub(place.column) <= 3
                    && long >= least
                    && rest[long..].iter().all(|c| is_blank(*c))
            };
            if ended {
                s.leaves[leaf].until = None;
            }
            continue;
        }

        if blank {
            s.close_to(matched, line);
            if empty.is_some() && s.open.last().copied() == empty {
                s.close_to(s.open.len() - 1, line);
            }
            empty = None;
            let depth = now.and_then(|leaf| s.leaves[leaf].inside).map_or(0, |inside| s.containers[inside].depth);
            if now_kind != Some(Kind::Code) || matched < depth {
                s.leaf = None;
            }
            continue;
        }
        empty = None;

        let mut opened = false;
        let mut indented;
        loop {
            let rest = &source[text.at..];
            let goes_on = now_kind == Some(Kind::Paragraph) && !opened;
            indented = text.column.saturating_sub(place.column) > 3;
            if indented || (if opened { s.open.len() } else { matched }) >= MAX_DEPTH {
                break;
            }
            let marker = marker(rest);
            let is_quote = rest[0] == b'>';
            if !is_quote {
                let Some((long, number)) = marker.filter(|_| !is_rule(rest)) else { break };
                // Inside a paragraph a number is most likely just that, and a lone
                // sign the line under a heading.
                let is_text = number.is_some_and(|number| number != 1) || trim(as_text(rest)).len() == long;
                if goes_on && matched == s.open.len() && is_text {
                    break;
                }
            }
            if !opened {
                s.close_to(matched, line);
            }
            opened = true;
            s.leaf = None;
            let parent = s.open.last().copied();
            let id = s.containers.len();
            let of_parent = parent.map(|parent| &s.containers[parent]);
            let (outer, comment) = of_parent.map_or((None, None), |parent| (parent.outer, parent.comment));
            s.containers.push(Container {
                is_quote,
                width: 0,
                parent,
                depth: s.open.len() + 1,
                from: line,
                to: line + 1,
                outer: outer.or(is_quote.then_some(id)),
                starts: Vec::new(),
                comment,
            });
            s.open.push(id);
            let before = place;
            if is_quote {
                place = behind_quote(typed, text);
                s.note(id, before.at, place.at);
            } else {
                let long = marker.map_or(1, |(long, _)| long);
                let behind = Place { at: text.at + long, column: text.column + long };
                let next = text_from(source, typed, behind);
                let none = next.at >= source.len();
                let space = next.column - behind.column;
                let space = if none || space > 4 { 1 } else { space };
                s.containers[id].width = behind.column + space - before.column;
                place = onward(typed, behind, space);
                if none {
                    empty = Some(id);
                }
            }
            text = text_from(source, typed, place);
            if text.at >= source.len() {
                break;
            }
        }
        if text.at >= source.len() {
            continue;
        }

        let rest = &source[text.at..];
        let breaks = !indented && begins_block(rest);
        let is_inside = opened || matched == s.open.len();
        let is_kind = |s: &Scan, kind: Kind| s.leaf.is_some_and(|leaf| s.leaves[leaf].kind == kind);
        if !is_inside
            && is_kind(&s, Kind::Paragraph)
            && !breaks
            && (indented || !rest.starts_with(b"$$") || s.math_end(rest, line, matched, shown).is_none())
        {
            // A paragraph goes on without the signs of the quote or the list it is in.
            for nth in matched..s.open.len() {
                s.note(s.open[nth], text.at, text.at);
            }
            s.go_on(line, text.at);
            continue;
        }
        if !is_inside {
            s.close_to(matched, line);
            s.leaf = None;
        }

        if let Some(inside) = s.open.last().copied()
            && s.containers[inside].is_quote
            && s.containers[inside].comment.is_none()
            && !indented
            && comment_sign(rest).is_some()
        {
            let mut under = s.last.map(Target::Leaf);
            // Of a quote that is over, the whole; of the one it is in itself, what
            // stands above it there.
            let mut up = s.last.and_then(|last| s.leaves[last].inside);
            while let Some(id) = up {
                let of = &s.containers[id];
                if of.is_quote && s.open.get(of.depth - 1) != Some(&id) {
                    under = Some(Target::Container(id));
                }
                up = of.parent;
            }
            s.containers[inside].comment = Some(s.comments.len());
            s.comments.push(Found { container: inside, from: line, starts: vec![place.at], under });
            s.begin(Kind::Paragraph, line, place.at);
            continue;
        }

        let same = s.leaf;
        if indented {
            if is_kind(&s, Kind::Paragraph) || is_kind(&s, Kind::Code) {
                s.go_on(line, place.at);
            } else {
                s.begin(Kind::Code, line, place.at);
            }
        } else if let Some(same) = same.filter(|_| is_kind(&s, Kind::Paragraph) && is_underline(rest)) {
            s.go_on(line, place.at);
            s.leaves[same].kind = Kind::Heading;
            s.leaf = None;
        } else if is_rule(rest) {
            s.leaf = None;
        } else if is_heading(rest) {
            s.begin(Kind::Heading, line, place.at);
            s.leaf = None;
        } else if let Some(mark) = fence(rest) {
            s.begin(Kind::Fence, line, place.at).mark = mark;
        } else if rest.starts_with(b"<!--") {
            let ends = has(&rest[4..], b"-->");
            s.begin(Kind::Hidden, line, place.at).until = (!ends).then_some(line);
        } else if let Some(end) = rest.starts_with(b"$$").then(|| s.math_end(rest, line, usize::MAX, shown)).flatten() {
            s.begin(Kind::Math, line, place.at).until = Some(end);
        } else if is_html(rest) {
            s.begin(Kind::Html, line, place.at);
        } else if let Some(same) = same.filter(|_| {
            is_kind(&s, Kind::Paragraph) && rest.contains(&b'|') && is_divider(rest) && shown[line - 1].contains(&b'|')
        }) {
            // The heads of a table stand on the line above it, and what is above them is not of it.
            if s.leaves[same].to - s.leaves[same].from == 1 {
                s.leaves[same].kind = Kind::Table;
            } else {
                s.leaves[same].to -= 1;
                let start = s.leaves[same].starts.pop().unwrap_or_default();
                s.begin(Kind::Table, line - 1, start);
            }
            s.go_on(line, place.at);
        } else if [Kind::Paragraph, Kind::Table, Kind::Html].into_iter().any(|kind| is_kind(&s, kind))
            && !is_footnote(rest)
        {
            s.go_on(line, place.at);
        } else {
            s.begin(Kind::Paragraph, line, place.at);
        }
    }
    s.close_to(0, shown.len());
    s
}

fn has(text: &[u8], what: &[u8]) -> bool {
    text.windows(what.len()).any(|part| part == what)
}

/* ---- reading ---- */

/// Where in the note each line stands: `lines` are those of the text, and those the
/// scan knows begin at `first`.
struct Lines<'t> {
    lines: Vec<&'t str>,
    first: usize,
}

impl<'t> Lines<'t> {
    fn part(&self, line: usize, start: usize) -> &'t str {
        self.lines.get(self.first + line).map(|line| &line[floor(line, start)..]).unwrap_or_default()
    }

    /// The text of a block, without the signs of what it stands in.
    fn about(&self, s: &Scan, target: Target) -> String {
        let (from, to, starts, as_is) = match target {
            Target::Leaf(leaf) => {
                let leaf = &s.leaves[leaf];
                (leaf.from, leaf.to, &leaf.starts, matches!(leaf.kind, Kind::Code | Kind::Fence))
            }
            Target::Container(container) => {
                let container = &s.containers[container];
                (container.from, container.to, &container.starts, false)
            }
        };
        let own = (from..to).enumerate().map(|(nth, line)| {
            let own = self.part(line, starts.get(nth).copied().unwrap_or(0));
            if as_is { trim_end(own) } else { trim(own) }
        });
        own.collect::<Vec<_>>().join("\n")
    }

    fn entries(&self, s: &Scan, found: &Found) -> Vec<Entry> {
        let to = s.containers[found.container].to;
        let mut lines = (found.from..to).enumerate().map(|(nth, line)| {
            // One that the scan has not noted has nothing before its text.
            trim_end(self.part(line, found.starts.get(nth).copied().unwrap_or(0)))
        });
        let title = trim_start(lines.next().unwrap_or_default());
        let (name, time) = title_of(&title[comment_sign(title.as_bytes()).unwrap_or(0)..]);
        let mut entries: Vec<(String, String, Vec<&str>)> = vec![(name, time, Vec::new())];
        let mut fence = None;
        for line in lines {
            let answer = if fence.is_none() { answer_of(line) } else { None };
            let text = answer.map_or(line, |(_, _, text)| text);
            if let Some((name, time, _)) = answer {
                entries.push((trim(name).into(), time.into(), Vec::new()));
            }
            fence = fence_after(text, fence);
            if let Some(entry) = entries.last_mut() {
                entry.2.push(text);
            }
        }
        let entries = entries.into_iter().map(|(name, time, said)| {
            let start = said.iter().position(|line| !line.is_empty()).unwrap_or(said.len());
            Entry { name, time, text: trim_end(&said[start..].join("\n")).to_string() }
        });
        entries.collect()
    }
}

/// `2026-12-24 14:05:30` at the start, the longest there is.
fn time_at(text: &str) -> Option<&str> {
    [19, 16, 10].into_iter().find_map(|long| text.get(..long).filter(|text| is_time(text)))
}

/// `2026-12-24`, with `T14:05` or ` 14:05:30` behind it or not.
fn is_time(text: &str) -> bool {
    let shape = b"0000-00-00 00:00:00";
    matches!(text.len(), 10 | 16 | 19)
        && text.bytes().zip(shape).all(|(byte, sign)| match sign {
            b'0' => byte.is_ascii_digit(),
            b' ' => matches!(byte, b' ' | b'T'),
            _ => byte == *sign,
        })
}

/// The name and the time in a title.
fn title_of(title: &str) -> (String, String) {
    let text = trim(title);
    for long in [19, 16, 10] {
        let Some(at) = text.len().checked_sub(long) else { continue };
        if !text.is_char_boundary(at) || !is_time(&text[at..]) {
            continue;
        }
        let name = &text[..at];
        if name.is_empty() || name.ends_with([' ', '\t', ',']) {
            let name = trim_end(name);
            let name = trim_end(name.strip_suffix(',').unwrap_or(name));
            return (name.into(), text[at..].into());
        }
    }
    (text.into(), String::new())
}

/// The longest name of an answer, in units of UTF-16 as the app counts. It keeps a long line of stars from costing anything.
const LONGEST_NAME: usize = 300;

/// The name, the time and the text of a line that begins an answer.
fn answer_of(line: &str) -> Option<(&str, &str, &str)> {
    let bare = line.trim_start_matches(' ');
    let inside = bare.strip_prefix("**").filter(|_| line.len() - bare.len() <= 3)?;
    let mut long = 0;
    for (at, c) in inside.char_indices() {
        if long > LONGEST_NAME {
            break;
        }
        long += c.len_utf16();
        let rest = &inside[at..];
        let rest = rest.strip_prefix(',').unwrap_or(rest);
        let bare = rest.trim_start_matches(' ');
        if rest.len() - bare.len() > 3 {
            continue;
        }
        let Some(time) = time_at(bare).filter(|time| time.len() > 10) else { continue };
        let Some(text) = bare[time.len()..].strip_prefix(":**") else { continue };
        if text.is_empty() || text.starts_with([' ', '\t']) {
            return Some((&inside[..at], time, text.trim_start_matches([' ', '\t'])));
        }
    }
    None
}

/// Follows the code blocks in the text of a comment.
fn fence_after(line: &str, open: Option<(u8, usize)>) -> Option<(u8, usize)> {
    let bare = line.trim_start_matches(' ').as_bytes();
    let Some(sign @ (b'`' | b'~')) = bare.first().copied().filter(|_| line.len() - bare.len() <= 3) else {
        return open;
    };
    let long = run(bare, sign);
    if long < 3 {
        return open;
    }
    match open {
        Some((mark, least)) => {
            if mark == sign && long >= least && trim(as_text(&bare[long..])).is_empty() {
                None
            } else {
                open
            }
        }
        None => fence(bare),
    }
}

fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_space)
}

/// Whether a text may hold a comment at all.
fn may_hold(text: &str) -> bool {
    text.match_indices("[!").any(|(at, _)| comment_sign(&text.as_bytes()[at..]).is_some())
}

/// A text gone through: what stands where, and its lines.
struct Seen<'t> {
    scan: Scan,
    lines: Lines<'t>,
}

/// The lines of a note as they are counted here.
pub(crate) fn lines(text: &str) -> Vec<&str> {
    lines_of(text.as_bytes()).into_iter().map(as_text).collect()
}

/// The line the sign at `place` is in, from 1. One that ends a line is in that line.
pub(crate) fn line_at(text: &str, place: usize) -> usize {
    let text = text.as_bytes();
    let ends = |at: &usize| text[*at] == b'\n' || (text[*at] == b'\r' && text.get(at + 1) != Some(&b'\n'));
    (0..place.min(text.len())).filter(ends).count() + 1
}

impl<'t> Seen<'t> {
    fn of(text: &'t str) -> Seen<'t> {
        // A line can end in a lone `\r` too. The same length, so every place stays.
        let mut even = text.as_bytes().to_vec();
        for at in 0..even.len() {
            if even[at] == b'\r' && even.get(at + 1) != Some(&b'\n') {
                even[at] = b'\n';
            }
        }
        let even = as_text(&even);
        let body = front::split(even).1;
        let before = lines_of(&even.as_bytes()[..body]);
        // Properties that end the note have no line end behind them.
        let first = before.len() - usize::from(before.last().is_some_and(|line| line.is_empty()));
        let mut shown = prose::hide_comments(&even[body..]);
        // What fills the place of a comment is no text in UTF-8; any sign without a meaning does.
        shown.iter_mut().filter(|byte| **byte == prose::GAP).for_each(|byte| *byte = 1);
        let scan = scan(&lines_of(&shown), &lines_of(&even.as_bytes()[body..]));
        Seen { scan, lines: Lines { lines: lines(text), first } }
    }

    fn comments(&self) -> Vec<Comment> {
        let (s, lines) = (&self.scan, &self.lines);
        let mut abouts: HashMap<Target, String> = HashMap::new();
        let mut seen: HashMap<(String, String), usize> = HashMap::new();
        let comments = s.comments.iter().map(|found| {
            let about =
                found.under.map(|target| abouts.entry(target).or_insert_with(|| lines.about(s, target)).clone());
            let about = about.unwrap_or_default();
            let entries = lines.entries(s, found);
            let nth = seen.entry((about.clone(), format!("{entries:?}"))).or_default();
            *nth += 1;
            let (line, end) = (lines.first + found.from + 1, lines.first + s.containers[found.container].to);
            Comment { line, end, about, entries, nth: *nth - 1 }
        });
        comments.collect()
    }
}

/// Every comment of a note, or of a text card, in order. One inside another is part
/// of its text.
pub(crate) fn read(text: &str) -> Vec<Comment> {
    if may_hold(text) { Seen::of(text).comments() } else { Vec::new() }
}

/// The comment a text card is, if it is one: with nothing above it.
pub(crate) fn of_card(text: &str) -> Option<Comment> {
    read(text).into_iter().next().filter(|first| first.about.is_empty())
}

/// The first words of what a comment is about, in one line.
pub(crate) fn about_words(about: &str, most: usize) -> String {
    // What a list, a table or a heading begins with says nothing.
    let lines = about.lines().map(|line| line.trim_start_matches(['#', '>', '|', ' ', '\t']).trim());
    let lines = lines.filter(|line| !line.starts_with("```") && !line.starts_with("~~~") && !line.is_empty());
    let text = lines.collect::<Vec<_>>().join(" ");
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let Some((end, _)) = text.char_indices().nth(most) else { return text };
    let cut = &text[..end];
    let space = cut.rfind(' ').filter(|at| *at > end / 2).unwrap_or(end);
    format!("{}…", cut[..space].trim_end())
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::write::Edit;
    use super::*;

    const TEXTS: i32 = 10_000;

    /// The numbers the app makes in `src/core/comments.test.ts` too.
    fn random_from(seed: i32) -> impl FnMut(usize) -> usize {
        let mut state = seed;
        move |below| {
            let shifted = |value: i32, by: u32| value ^ ((value as u32) >> by) as i32;
            state = state.wrapping_add(0x6d2b_79f5);
            let t = shifted(state, 15).wrapping_mul(1 | state);
            let t = t.wrapping_add(shifted(t, 7).wrapping_mul(61 | t)) ^ t;
            shifted(t, 14) as u32 as usize % below
        }
    }

    /// What is read in the text of this number, and what comes of an answer and of a new comment.
    fn outcome(random: &Value, nth: i32) -> String {
        let mut number = random_from(random["seed"].as_i64().unwrap() as i32 + nth);
        let some = |from: &str, most: usize, number: &mut dyn FnMut(usize) -> usize| -> String {
            let from = random[from].as_array().unwrap();
            let long = if most == 1 { 1 } else { 1 + number(most) };
            (0..long).map(|_| from[number(from.len())].as_str().unwrap()).collect()
        };
        let note = some("starts", 1, &mut number) + &some("signs", 24, &mut number);
        let name = some("names", 4, &mut number);
        let time = if number(8) == 0 { "" } else { "2026-12-24 15:00" };
        let entry = Entry { name, time: time.into(), text: some("signs", 10, &mut number) };
        let (which, line) = (number(1000), 1 + number(lines_of(note.as_bytes()).len()));

        let became = |made: Edit| match made {
            Ok(None) => "nothing".to_string(),
            Ok(Some(text)) => text,
            Err(refused) => refused.to_string(),
        };
        let comments = read(&note);
        let said = comments.iter().map(|one| {
            let start = [one.line.to_string(), one.end.to_string(), one.nth.to_string(), one.about.clone()];
            let entries = one.entries.iter().flat_map(|entry| [&entry.name, &entry.time, &entry.text]).cloned();
            start.into_iter().chain(entries).collect::<Vec<_>>().join("\u{1}")
        });
        let mut parts = vec![said.collect::<Vec<_>>().join("\u{2}")];
        if !comments.is_empty() {
            parts.push(became(answer(&note, &comments[which % comments.len()], &entry)));
        }
        if let Some((first, about)) = block_at(&note, line) {
            parts.push(format!("{first} {about}"));
            parts.push(became(add(&note, line, &about, &entry)));
        }
        parts.join("\u{3}")
    }

    /// The app reads the same file in `src/core/comments.test.ts`.
    fn cases(kind: &str) -> Value {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/core/comments-cases.json");
        let cases: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        cases[kind].clone()
    }

    fn word(value: &Value) -> String {
        value.as_str().unwrap().to_string()
    }

    fn entry_of(value: &Value) -> Entry {
        Entry { name: word(&value["name"]), time: word(&value["time"]), text: word(&value["text"]) }
    }

    #[test]
    fn reads_what_the_app_reads() {
        let cases = cases("reading");
        let cases = cases.as_array().unwrap();
        assert!(cases.len() >= 32);
        for case in cases {
            let number = |value: &Value| value.as_u64().unwrap() as usize;
            let expected = case["comments"].as_array().unwrap().iter().map(|comment| Comment {
                line: number(&comment["line"]),
                end: number(&comment["end"]),
                about: word(&comment["about"]),
                entries: comment["entries"].as_array().unwrap().iter().map(entry_of).collect(),
                nth: number(&comment["nth"]),
            });
            assert_eq!(read(case["text"].as_str().unwrap()), expected.collect::<Vec<_>>(), "{}", case["name"]);
        }
    }

    #[test]
    fn writes_what_the_app_writes() {
        let same = |made: Edit, expected: &Value, case: &Value| {
            assert_eq!(made.unwrap().as_deref(), expected.as_str(), "{}", case["name"]);
        };
        let answering = cases("answering");
        assert!(answering.as_array().unwrap().len() >= 8);
        for case in answering.as_array().unwrap() {
            let text = word(&case["text"]);
            let comment = &read(&text)[case["comment"].as_u64().unwrap() as usize];
            same(answer(&text, comment, &entry_of(&case["entry"])), &case["result"], case);
        }
        let writing = cases("writing");
        assert!(writing.as_array().unwrap().len() >= 36);
        for case in writing.as_array().unwrap() {
            let text = "One\n\n> [!comment] Rina\n> Hm\n\nTwo\n";
            let entry = entry_of(&case["entry"]);
            same(add(text, 6, "Two", &entry), &case["added"], case);
            same(answer(text, &read(text)[0], &entry), &case["answered"], case);
        }
    }

    /// The digest of every thousand texts is in the file, and the app's test holds it to
    /// the same.
    #[test]
    fn reads_and_writes_random_texts_as_the_app_does() {
        for (kind, blocks) in [("random", 24), ("hidden", 6)] {
            let random = cases(kind);
            let digests = random["digests"].as_array().unwrap();
            assert_eq!(digests.len(), blocks);
            for (block, expected) in (0..).zip(digests) {
                let mut digest = 2_166_136_261_u32;
                for nth in block * 1000..(block + 1) * 1000 {
                    for unit in outcome(&random, nth).encode_utf16() {
                        digest = (digest ^ u32::from(unit)).wrapping_mul(16_777_619);
                    }
                }
                assert_eq!(u64::from(digest), expected.as_u64().unwrap(), "in the {kind} texts from {block}000 on");
            }
        }
    }

    /// An answer put into the text by hand comes out as the one that is written for it.
    #[test]
    fn what_is_put_there_by_hand_is_mended_to_what_is_written() {
        let random = cases("random");
        let note = "One\n\n> [!comment] Rina\n> Hm\n\nTwo\n";
        let (mut mends, me, time) = (0, "Claude Code", "2026-12-24 15:00");
        for nth in 0..5_000 {
            let mut number = random_from(nth);
            // A name with a time begins an answer of its own there.
            let signs = random["signs"].as_array().unwrap().iter().map(|sign| sign.as_str().unwrap());
            let signs: Vec<&str> = signs.filter(|sign| !sign.contains(":**")).collect();
            let typed: String = (0..1 + number(10)).map(|_| signs[number(signs.len())]).collect::<String>();
            let typed =
                typed.replace(|c: char| (c.is_ascii_control() && c != '\n' && c != '\t') || c == '\u{fdd0}', "");
            // Behind the name the spaces before the first word say nothing.
            if says_nothing(&typed) || typed.starts_with(is_space) {
                continue;
            }
            let entry = Entry { name: me.into(), time: time.into(), text: typed.clone() };
            let written = answer(note, &read(note)[0], &entry).unwrap().unwrap();
            let raw = format!("Hm\n>\n> **{me}, {time}:** {}\n", typed.replace('\n', "\n> "));
            let raw = note.replace("Hm\n", &raw);
            let mended = mended(note, &raw, me);
            mends += usize::from(mended.is_some());
            let made = mended.unwrap_or(raw);
            assert_eq!(super::mended(note, &made, me), None, "mended once: {typed:?}\n{made}");
            let entries = |text: &str| read(text).into_iter().map(|one| (one.about, one.entries)).collect::<Vec<_>>();
            assert_eq!(entries(&made), entries(&written), "{typed:?}\n{made}");
            assert!(made.ends_with("\n\nTwo\n"), "{made}");
        }
        assert!(mends > 1_000, "{mends}");
    }

    #[test]
    fn takes_any_text() {
        let signs = [
            "> ",
            "[!comment] ",
            "- ",
            "1. ",
            "\n",
            "\n\n",
            "```",
            "$$",
            "%%",
            "<!--",
            "-->",
            "**A, 2026-12-24 14:05:** ",
            "|",
            "---",
            "\t",
            "é",
            "\r",
            "# ",
            "    ",
            "<div>",
            "text",
        ];
        let mut seed = 11_u64;
        for _ in 0..20_000 {
            let mut text = "> [!comment] A\n".to_string();
            for _ in 0..14 {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                text.push_str(signs[(seed >> 33) as usize % signs.len()]);
            }
            for comment in read(&text) {
                assert!(comment.line <= comment.end && !comment.entries.is_empty(), "{text}");
            }
        }
    }

    /// Letters of two to four bytes, signs that go with the letter before them, and all
    /// that hides, opens or ends something: whatever is there, nothing is cut in two.
    #[test]
    fn reads_writes_and_mends_any_text() {
        let (hidden, random) = (cases("hidden"), cases("random"));
        let signs = [&hidden, &random].map(|of| of["signs"].as_array().unwrap()).into_iter().flatten();
        let signs: Vec<&str> = signs.map(|sign| sign.as_str().unwrap()).collect();
        let entry = Entry { name: "Å日😀".into(), time: "2026-12-24 15:00".into(), text: String::new() };
        for nth in 0..TEXTS {
            let mut number = random_from(nth);
            let mut some =
                |most: usize| -> String { (0..1 + number(most)).map(|_| signs[number(signs.len())]).collect() };
            let (before, put, said) = (format!("One\n\n> [!comment] É\n> {}", some(16)), some(10), some(6));
            let at = before.char_indices().map(|(at, _)| at).nth(number(before.chars().count())).unwrap();
            let after = format!("{}{put}{}", &before[..at], &before[at..]);
            let entry = Entry { text: said, ..entry.clone() };
            for text in [&before, &after] {
                for comment in read(text) {
                    assert!(comment.line <= comment.end && !comment.entries.is_empty(), "{text:?}");
                    let _ = answer(text, &comment, &entry);
                }
                for line in 1..=lines_of(text.as_bytes()).len() {
                    if let Some((_, about)) = block_at(text, line) {
                        let _ = add(text, line, &about, &entry);
                    }
                }
                let _ = answer_on_card(text, &entry);
            }
            for before in ["", &before] {
                if let Some(made) = mended(before, &after, "Å日") {
                    mended(before, &made, "Å日");
                }
            }
        }
    }

    #[test]
    fn says_in_a_few_words_what_it_is_about() {
        assert_eq!(about_words("# Plan", 80), "Plan");
        assert_eq!(about_words("| Thing | Price |\n| --- | --- |", 80), "Thing | Price | --- | --- |");
        assert_eq!(about_words("```js\nlet a = 1\n```", 80), "let a = 1");
        assert_eq!(about_words(&"words and ".repeat(20), 20), "words and words and…");
    }
}
