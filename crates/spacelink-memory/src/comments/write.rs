//! What is written in a comment, sign for sign as the app writes it: a new one under
//! what it is about, and an answer at its end.
//!
//! Nothing here reads or writes a file.

use std::collections::{HashMap, HashSet};

use super::{
    Comment, Entry, Found, Kind, Seen, Target, answer_of, fence, fence_after, is_blank, is_divider, is_heading,
    is_underline, marker, may_hold, read, run,
};
use crate::front::{is_space, trim, trim_end};
use crate::tasks::is_same;
use crate::text::Fence;

const CHANGED: &str = "This paragraph has changed in the meantime. Try again.";
const GONE: &str = "This comment is not there any more.";
const NO_PLACE: &str = "A comment cannot be put here.";

/// The new text; `None` when nothing has to be changed.
pub(crate) type Edit = Result<Option<String>, &'static str>;

/* ---- what may be said ---- */

/// The longest name, in units of UTF-16 as the app counts.
const NAME: usize = 100;

/// Signs nobody sees: with them a name reads backwards, or passes for that of another.
pub(crate) const fn is_unseen(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{61c}'
            | '\u{200b}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}'
    )
}

/// One line, without what would end the title or the bold words it stands in, or turn
/// them around.
pub(crate) fn clean_name(name: &str) -> String {
    let ends = |c: char| c.is_ascii_control() || is_space(c) || "*`%$<>[]\\^".contains(c);
    let seen = name.replace(is_unseen, "");
    let name = seen.split(ends).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ");
    trim_end(window(&name, NAME)).to_string()
}

/// The name an app gives in the text of a note, where nothing tells who it is: with its
/// own behind it when that is another one, so that it passes for nobody else.
pub(super) fn signed(name: &str, me: &str) -> String {
    let (name, by) = (clean_name(name), format!(" (by {})", clean_name(me)));
    if name.is_empty() || name.ends_with(&by) || is_same(&name, clean_name(me).as_str()) {
        return name;
    }
    format!("{}{by}", trim_end(window(&name, NAME.saturating_sub(by.encode_utf16().count()))))
}

/// The start of `text`, as long as `units` of UTF-16.
fn window(text: &str, units: usize) -> &str {
    if text.len() <= units {
        return text;
    }
    let mut long = 0;
    let end = text.char_indices().find(|(_, c)| {
        long += c.len_utf16();
        long > units
    });
    end.map_or(text, |(at, _)| &text[..at])
}

/// How far into the line a tag or a formula is looked for, which keeps a long line of
/// signs from costing anything.
const TAG: usize = 200;
const PIECE: usize = 2_000;

/// What follows a `<br>`, if one begins there.
fn break_at(text: &str) -> Option<&str> {
    let name = text.get(..3).filter(|name| name.eq_ignore_ascii_case("<br"))?;
    let behind = text[name.len()..].trim_start_matches(is_space);
    behind.strip_prefix('/').unwrap_or(behind).strip_prefix('>')
}

/// Whether a tag begins there, and not a new line or an address between `<` and `>`.
fn is_tag(text: &str) -> bool {
    let Some(rest) = window(text, TAG).strip_prefix('<') else { return false };
    if !rest.starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?')) {
        return false;
    }
    let scheme = rest.trim_start_matches(|c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    let is_address =
        rest.starts_with(|c: char| c.is_ascii_alphabetic()) && rest.len() - scheme.len() > 1 && scheme.starts_with(':');
    let word = &rest[..rest.find(|c: char| is_space(c) || matches!(c, '<' | '>')).unwrap_or(rest.len())];
    !(break_at(window(text, TAG)).is_some() || is_address || word.rfind('@').is_some_and(|at| at > 0))
}

/// How long `$a<b$` is there, where `<` means less. With a `>` behind it, it can still
/// be a tag.
fn formula(text: &str) -> Option<usize> {
    let text = window(text, PIECE);
    let inside = text.strip_prefix('$')?;
    if inside.starts_with(|c: char| is_space(c) || c == '$') {
        return None;
    }
    let mut chars = text.char_indices().skip(1);
    let mut before = '$';
    while let Some((at, c)) = chars.next() {
        let rest = &text[at + c.len_utf8()..];
        match c {
            '$' => return (!is_space(before) && !rest.starts_with(|c: char| c.is_ascii_digit())).then_some(at + 1),
            '\\' => {
                before = chars.next()?.1;
                continue;
            }
            '<' => {
                let closes = rest.starts_with(|c: char| c.is_ascii_alphabetic())
                    && rest.find(['>', '$']).is_some_and(|at| rest.as_bytes()[at] == b'>');
                if closes || rest.starts_with(['/', '!', '?']) {
                    return None;
                }
            }
            _ => {}
        }
        before = c;
    }
    None
}

/// Where the runs of backticks are, by how long they are.
struct Ticks(HashMap<usize, (usize, Vec<usize>)>);

impl Ticks {
    fn of(text: &str) -> Ticks {
        let (text, mut runs, mut at) = (text.as_bytes(), HashMap::<_, (usize, Vec<usize>)>::new(), 0);
        while at < text.len() {
            let long = run(&text[at..], b'`');
            if long > 0 {
                runs.entry(long).or_default().1.push(at);
            }
            at += long.max(1);
        }
        Ticks(runs)
    }

    /// The next run of just this length at or after `from`, which only grows.
    fn next(&mut self, from: usize, long: usize) -> Option<usize> {
        let (next, starts) = self.0.get_mut(&long)?;
        while starts.get(*next).is_some_and(|start| *start < from) {
            *next += 1;
        }
        starts.get(*next).copied()
    }
}

/// Goes through a line and calls `found` with each piece of it, and with whether that is
/// a sign that finds its other half somewhere else. In code there is none.
fn pieces<'t>(line: &'t str, mut found: impl FnMut(&'t str, bool)) {
    let mut ticks = Ticks::of(line);
    let mut at = 0;
    while let Some(c) = line[at..].chars().next() {
        let rest = &line[at..];
        let mut end = at + c.len_utf8();
        let mut is_sign = false;
        match c {
            '`' => {
                let long = run(rest.as_bytes(), b'`').min(PIECE);
                end = at + long;
                if let Some(close) = ticks.next(end, long) {
                    end = close + long;
                }
            }
            '%' | '$' if rest[1..].starts_with(c) => {
                end = at + run(rest.as_bytes(), c as u8).min(PIECE);
                is_sign = true;
            }
            '$' => end = at + formula(rest).unwrap_or(1),
            '<' if rest.starts_with("<!--") => {
                end = at + 4;
                is_sign = true;
            }
            '<' => is_sign = is_tag(rest),
            '\\' => end += rest[1..].chars().next().map_or(0, char::len_utf8),
            _ => {}
        }
        found(&line[at..end], is_sign);
        at = end;
    }
}

/// Whether [`pieces`] has to look at all: most lines have none of these signs.
fn may_have_signs(line: &str) -> bool {
    let may_be_tag =
        |at: usize| line[at + 1..].starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'));
    line.contains("%%") || line.contains("$$") || line.match_indices('<').any(|(at, _)| may_be_tag(at))
}

/// `line` with what would find its other half somewhere else in the note, and hide all
/// that is between the two, made plain text. So is a tag: one that is not closed takes
/// the rest of the note with it. In code it is plain already.
fn harmless(line: &str) -> String {
    if !may_have_signs(line) {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + 8);
    pieces(line, |piece, is_sign| match piece {
        "<!--" => out.push_str("<\\!--"),
        _ if is_sign => piece.chars().for_each(|c| out.extend(['\\', c])),
        _ => out.push_str(piece),
    });
    out
}

/// The tags that have no end.
const ALONE: [&str; 13] =
    ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"];

/// Whether something in the text finds its other half only behind it, or before it.
fn is_open(text: &str) -> bool {
    let (mut code, mut tags) = (Fence::default(), Vec::<String>::new());
    let (mut remark, mut math, mut is_open) = (false, false, false);
    for line in text.split('\n') {
        if code.holds(line) || !may_have_signs(line) {
            continue;
        }
        pieces(line, |piece, is_sign| {
            if !is_sign || is_open {
                return;
            }
            let rest = &text[piece.as_ptr() as usize - text.as_ptr() as usize..];
            match piece.as_bytes()[0] {
                b'%' => remark ^= piece.len() / 2 % 2 == 1,
                b'$' => math ^= piece.len() / 2 % 2 == 1,
                _ if piece == "<!--" => is_open = !rest.contains("-->"),
                _ => {
                    let tag = rest.split('\n').next().unwrap_or_default();
                    let tag = tag.split_once('>').map(|(tag, _)| &tag[1..]).filter(|tag| !tag.contains('<'));
                    let name = |tag: &str| {
                        let end = tag.find(|c: char| !c.is_ascii_alphanumeric() && c != '-').unwrap_or(tag.len());
                        tag[..end].to_ascii_lowercase()
                    };
                    match tag {
                        None => is_open = true,
                        Some(tag) if tag.starts_with(['!', '?']) => is_open = true,
                        Some(tag) => match tag.strip_prefix('/') {
                            Some(tag) => is_open = tags.pop() != Some(name(tag)),
                            None => tags.extend(Some(name(tag)).filter(|name| !ALONE.contains(&name.as_str()))),
                        },
                    }
                }
            }
        });
    }
    is_open || remark || math || !tags.is_empty()
}

/// What an AI app says, to stand in a note with the words of others behind it: as it is
/// when all in it ends in it, else with those signs made plain. The code blocks in it are
/// closed already.
pub(crate) fn contained(text: &str) -> String {
    if !text.split('\n').any(may_have_signs) || !is_open(text) {
        return text.to_string();
    }
    let mut code = Fence::default();
    let line = |line| if code.holds(line) { line.to_string() } else { harmless(line) };
    text.split('\n').map(line).collect::<Vec<_>>().join("\n")
}

/// The same for a title, which is also a name others write: without the second sign, or
/// with a space behind the first, and nothing before it.
pub(crate) fn contained_title(title: &str) -> String {
    if !may_have_signs(title) || !is_open(title) {
        return title.to_string();
    }
    let mut out = String::with_capacity(title.len() + 8);
    pieces(title, |piece, is_sign| match piece {
        "<!--" => out.push_str("< --"),
        "<" if is_sign => out.push_str("< "),
        _ if is_sign => out.push_str(&piece[..1]),
        _ => out.push_str(piece),
    });
    out
}

/// Where the brackets of `[word]: address` begin, behind the signs of quotes and lists.
/// What the word leads to counts for the whole note, and is not shown where it stands.
/// Or where a `<br>` does that is alone on its line: the lines below it would be HTML as
/// well, and what is a formula elsewhere is a tag there.
fn definition(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let blanks = |at: usize| at + bytes[at..].iter().take_while(|c| is_blank(**c)).count();
    let mut at = blanks(0);
    loop {
        let rest = &bytes[at..];
        let long = match rest.first()? {
            b'>' => 1,
            _ => marker(rest).filter(|(long, _)| rest.len() > *long).map_or(0, |(long, _)| long),
        };
        if long == 0 {
            break;
        }
        at = blanks(at + long);
    }
    let is_break = break_at(&line[at..]).is_some_and(|behind| behind.trim_start_matches(is_space).is_empty());
    if is_break {
        return Some(at);
    }
    let name = line[at..].strip_prefix('[')?;
    let end = name.find(['[', ']'])?;
    (end > 0 && name[end..].starts_with("]:")).then_some(at)
}

/// `^name` at the end of a line, by which a link finds a paragraph.
fn block_name(line: &str) -> Option<usize> {
    let line = trim_end(line);
    let at = line.rfind('^')?;
    let name = &line[at + 1..];
    let is_name = !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'));
    (is_name && (at == 0 || line[..at].ends_with(is_space))).then_some(at)
}

/// A line of text that is not in code, so that it stays where it is put.
pub(super) fn typed_line(line: &str) -> String {
    let mut safe = if answer_of(line).is_some() { harmless(&line.replacen("**", "\\*\\*", 1)) } else { harmless(line) };
    // It may not take a name in the note for itself: that of a paragraph, or of what a link leads to.
    if let Some(at) = block_name(&safe) {
        safe.insert(at, '\\');
    }
    if let Some(at) = definition(&safe) {
        safe.insert(at, '\\');
    }
    trim_end(&safe).to_string()
}

pub(super) fn closing((sign, long): (u8, usize)) -> String {
    char::from(sign).to_string().repeat(long)
}

/// What somebody typed, as lines that stay inside the comment and are read as one entry.
fn typed_lines(text: &str) -> Vec<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.replace(|c: char| (c.is_ascii_control() && !matches!(c, '\t' | '\n')) || c == '\u{fdd0}', "");
    let mut text = text.as_str();
    while let Some((_, rest)) = text.split_once('\n').filter(|(line, _)| line.bytes().all(is_blank)) {
        text = rest;
    }
    let mut open = None;
    let mut lines: Vec<String> = trim_end(text)
        .split('\n')
        .map(|line| {
            let is_code = open.is_some();
            open = fence_after(line, open);
            if is_code || open.is_some() { trim_end(line).to_string() } else { typed_line(line) }
        })
        .collect();
    lines.extend(open.map(closing));
    lines
}

fn quoted<S: AsRef<str>>(lines: impl IntoIterator<Item = S>) -> Vec<String> {
    let quote = |line: S| if line.as_ref().is_empty() { ">".into() } else { format!("> {}", line.as_ref()) };
    lines.into_iter().map(quote).collect()
}

/// Whether a line under the first words would make a heading of them, and of the name
/// before them.
pub(super) fn has_underline(lines: &[String]) -> bool {
    lines.iter().take_while(|line| !line.is_empty()).enumerate().any(|(at, line)| {
        let line = trim(line).as_bytes();
        is_underline(line) || (at == 0 && is_divider(line))
    })
}

/// `&amp;`, or a sign that is escaped.
fn has_signs(line: &str) -> bool {
    line.contains('\\')
        || line.match_indices('&').any(|(at, _)| {
            let rest = &line[at + 1..];
            let rest = rest.strip_prefix('#').unwrap_or(rest);
            let long = rest.bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'_').count();
            long > 0 && rest[long..].starts_with(';')
        })
}

fn signature(entry: &Entry) -> String {
    let name = clean_name(&entry.name);
    if name.is_empty() || entry.time.is_empty() { name + &entry.time } else { format!("{name}, {}", entry.time) }
}

/// A new comment, without the signs of what it is put in.
fn first_lines(entry: &Entry) -> Vec<String> {
    let said = typed_lines(&entry.text);
    // A page does not show `\*` and `&amp;` well in the paragraph the title is in.
    let apart = has_underline(&said) || said.iter().any(|line| has_signs(line));
    titled(entry, said, apart)
}

/// The text of a new card that is a comment. It keeps the words close to the name, as
/// `src/core/canvas/cases.json` has it.
pub(crate) fn on_card(entry: &Entry) -> String {
    let said = typed_lines(&entry.text);
    let apart = has_underline(&said);
    titled(entry, said, apart).join("\n")
}

fn titled(entry: &Entry, said: Vec<String>, apart: bool) -> Vec<String> {
    let title = trim_end(&format!("[!comment] {}", signature(entry))).to_string();
    quoted([title].into_iter().chain(apart.then(String::new)).chain(said))
}

/// Code, lists and the like begin on a line of their own.
fn begins_apart(first: &str) -> bool {
    let bare = first.trim_start_matches([' ', '\t']);
    let spaces = first.len() - first.trim_start_matches(' ').len();
    let behind = &first.as_bytes()[spaces..];
    let is_block = behind.starts_with(b">")
        || behind.starts_with(b"#")
        || (behind.len() >= 3 && behind[..3].iter().all(|c| matches!(c, b'`' | b'~')));
    first.starts_with(['\t', '|'])
        || spaces > 3
        || is_block
        || marker(bare.as_bytes()).is_some_and(|(long, _)| bare.len() > long)
}

/// Whether anything is left of what was typed.
pub(crate) fn says_nothing(text: &str) -> bool {
    typed_lines(text).iter().all(String::is_empty)
}

/* ---- where it is put ---- */

impl Seen<'_> {
    /// What lines in `container` begin with.
    fn prefix(&self, container: Option<usize>) -> String {
        let (mut parts, mut up) = (Vec::new(), container);
        while let Some(id) = up {
            let of = &self.scan.containers[id];
            parts.push(if of.is_quote { "> ".to_string() } else { " ".repeat(of.width) });
            up = of.parent;
        }
        parts.into_iter().rev().collect()
    }

    /// Whether `line` has nothing in it but the signs of what `container` stands in.
    fn is_empty(&self, line: Option<&str>, container: Option<usize>) -> bool {
        let Some(line) = line else { return true };
        let (mut quotes, mut up) = (0, container);
        while let Some(id) = up {
            quotes += usize::from(self.scan.containers[id].is_quote);
            up = self.scan.containers[id].parent;
        }
        line.bytes().all(|c| is_blank(c) || c == b'>') && line.matches('>').count() <= quotes
    }

    /// The text of the block a target is.
    fn about(&self, target: Target) -> String {
        self.lines.about(&self.scan, target)
    }

    /// What a comment on a text is about: the whole quote for one that is in a quote.
    fn target_of(&self, leaf: usize) -> Target {
        let outer = self.scan.leaves[leaf].inside.and_then(|inside| self.scan.containers[inside].outer);
        outer.map_or(Target::Leaf(leaf), Target::Container)
    }

    /// Its first line and the one after it, from 0 at the start of the note.
    fn span(&self, target: Target) -> (usize, usize) {
        let (from, to) = match target {
            Target::Leaf(leaf) => (self.scan.leaves[leaf].from, self.scan.leaves[leaf].to),
            Target::Container(id) => (self.scan.containers[id].from, self.scan.containers[id].to),
        };
        (self.lines.first + from, self.lines.first + to)
    }

    /// The first line after a comment.
    pub(super) fn end(&self, found: &Found) -> usize {
        self.lines.first + self.scan.containers[found.container].to
    }

    /// How new lines end: as the first one does. Where some end in a lone `\r`, only both
    /// signs cannot grow together with what stands next to them.
    pub(super) fn ending(&self, text: &str) -> &'static str {
        let [mut windows, mut lone, mut plain] = [false; 3];
        let mut first = "\n";
        for (at, _) in text.match_indices(['\r', '\n']) {
            let (before, behind) = (&text[..at], &text[at..]);
            let end = match behind.as_bytes() {
                [b'\r', b'\n', ..] => "\r\n",
                [b'\r', ..] => "\r",
                _ if before.ends_with('\r') => continue,
                _ => "\n",
            };
            if !(windows || lone || plain) {
                first = end;
            }
            match end {
                "\r\n" => windows = true,
                "\r" => lone = true,
                _ => plain = true,
            }
        }
        if lone && (windows || plain) { "\r\n" } else { first }
    }

    /// The note with `lines` in place of those from `from` up to `to`, in its own line ends.
    fn with_lines(&self, text: &str, from: usize, to: usize, put: &[String]) -> String {
        let all = &self.lines.lines;
        let start =
            |line: usize| all.get(line).map_or(text.len(), |line| line.as_ptr() as usize - text.as_ptr() as usize);
        let ending = self.ending(text);
        let mut out = text[..start(from)].to_string();
        // What ended the note had no line end, and has one now that something follows.
        if !put.is_empty() && from > 0 && from == all.len() {
            out.push_str(ending);
        }
        let is_last = to >= all.len();
        for (at, line) in put.iter().enumerate() {
            out.push_str(line);
            if !is_last || at + 1 < put.len() {
                out.push_str(ending);
            }
        }
        out.push_str(&text[start(to)..]);
        out
    }

    /// `written`, a comment without the signs of what it stands in, under `target`.
    fn put_under(&self, text: &str, target: Target, written: &[String]) -> Edit {
        let s = &self.scan;
        let inside = match target {
            Target::Leaf(leaf) => s.leaves[leaf].inside,
            Target::Container(id) => s.containers[id].parent,
        };
        let beside = s
            .comments
            .iter()
            .rposition(|one| one.under == Some(target) && s.containers[one.container].parent == inside);
        let at = beside.map_or(self.span(target).1, |beside| self.end(&s.comments[beside]));
        let prefix = self.prefix(inside);
        let lines = &self.lines.lines;
        let next = lines.get(at).copied();
        let is_end = at >= lines.len() || (at == lines.len() - 1 && next == Some(""));
        // In a list it stands close, so that the list stays one; but two quotes would grow
        // together, and other text would go on in it. HTML takes in every line up to an empty one.
        let is_text = matches!(target, Target::Leaf(leaf) if s.leaves[leaf].kind != Kind::Html);
        let goes_close = inside.is_some() && beside.is_none() && is_text;
        let behind = next.unwrap_or_default().trim_start_matches(is_space).as_bytes();
        let is_next_close = inside.is_some()
            && !behind.is_empty()
            && (marker(behind).is_some() || is_heading(behind) || fence(behind).is_some());
        let mut all: Vec<&str> = Vec::new();
        if !goes_close {
            all.push("");
        }
        all.extend(written.iter().map(String::as_str));
        if !(is_end || self.is_empty(next, inside) || is_next_close) {
            all.push("");
        }
        let all: Vec<String> = all.iter().map(|line| trim_end(&format!("{prefix}{line}")).to_string()).collect();
        let made = self.with_lines(text, at, at, &all);

        // It must be there now, under the same text, and all others as they were.
        let (before, after) = (self.comments(), read(&made));
        let index = beside.map_or_else(
            || s.comments.iter().filter(|one| self.lines.first + one.from < at).count(),
            |beside| beside + 1,
        );
        let fits = after.len() == before.len() + 1
            && after[index].about == self.about(target)
            && before
                .iter()
                .enumerate()
                .all(|(nth, one)| after[if nth < index { nth } else { nth + 1 }].entries == one.entries);
        if fits { Ok(Some(made)) } else { Err(NO_PLACE) }
    }

    /// Where a comment is by now: as it was read, or with more answers.
    fn find(&self, comment: &Comment) -> Option<(&Found, Comment)> {
        let all = self.comments();
        let alike: Vec<usize> = (0..all.len()).filter(|nth| all[*nth].entries.starts_with(&comment.entries)).collect();
        let only = |some: &[usize], is: &dyn Fn(&Comment) -> bool| -> Vec<usize> {
            some.iter().copied().filter(|nth| is(&all[*nth])).collect()
        };
        let same = only(&alike, &|now| now.entries.len() == comment.entries.len());
        let exact = only(&same, &|now| now.about == comment.about);
        let nth = if exact.is_empty() {
            // What it is about was changed, or it was answered: then only one that cannot be mistaken.
            let near = only(&alike, &|now| now.about == comment.about);
            [same, near, alike].iter().find_map(|some| if let [one] = some[..] { Some(one) } else { None })
        } else {
            exact.get(comment.nth).copied()
        }?;
        Some((&self.scan.comments[nth], all[nth].clone()))
    }
}

fn reads(written: &[String]) -> Vec<Entry> {
    read(&written.join("\n")).into_iter().next().map(|comment| comment.entries).unwrap_or_default()
}

/// What a comment at `line` (from 1) would be about: the lines of a block, and its text.
/// `None` where there is nothing, and in a comment.
pub(crate) fn block_at(text: &str, line: usize) -> Option<(usize, String)> {
    let seen = Seen::of(text);
    let s = &seen.scan;
    let is_in = |(from, to): (usize, usize)| from < line && line <= to;
    let leaf = s.texts.iter().copied().find(|leaf| is_in(seen.span(Target::Leaf(*leaf))))?;
    if s.comments.iter().any(|one| is_in((seen.lines.first + one.from, seen.end(one)))) {
        return None;
    }
    let target = seen.target_of(leaf);
    Some((seen.span(target).0 + 1, seen.about(target)))
}

/// A new comment under the block at `line` whose text is `about`, both from
/// [`block_at`]. A block that has only moved is found by its text, if there is one of
/// it; else it is refused.
pub(crate) fn add(text: &str, line: usize, about: &str, entry: &Entry) -> Edit {
    if says_nothing(&entry.text) {
        return Ok(None);
    }
    let seen = Seen::of(text);
    let mut targets: Vec<Target> = Vec::new();
    let mut known = HashSet::new();
    for leaf in &seen.scan.texts {
        let target = seen.target_of(*leaf);
        if known.insert(target) && seen.about(target) == about {
            targets.push(target);
        }
    }
    let is_there = |target: &Target| {
        let (from, to) = seen.span(*target);
        from < line && line <= to
    };
    let only = if let [one] = targets[..] { Some(one) } else { None };
    let Some(target) = targets.iter().copied().find(is_there).or(only) else { return Err(CHANGED) };
    let written = first_lines(entry);
    // The change was made, and is only asked for again.
    let entries = reads(&written);
    let of_it = seen.scan.comments.iter().filter(|one| one.under == Some(target));
    if of_it.into_iter().any(|one| seen.lines.entries(&seen.scan, one).starts_with(&entries)) {
        return Ok(None);
    }
    seen.put_under(text, target, &written)
}

/// An answer at the end of `comment`, also behind one that came meanwhile.
pub(crate) fn answer(text: &str, comment: &Comment, entry: &Entry) -> Edit {
    if says_nothing(&entry.text) {
        return Ok(None);
    }
    let seen = Seen::of(text);
    let Some((found, now)) = seen.find(comment) else { return Err(GONE) };
    seen.answer(text, found, &now, entry)
}

/// An answer in the comment a text card is; `None` when it is none.
pub(crate) fn answer_on_card(text: &str, entry: &Entry) -> Option<Edit> {
    if !may_hold(text) {
        return None;
    }
    let seen = Seen::of(text);
    let now = seen.comments().into_iter().next().filter(|first| first.about.is_empty())?;
    Some(if says_nothing(&entry.text) { Ok(None) } else { seen.answer(text, &seen.scan.comments[0], &now, entry) })
}

impl Seen<'_> {
    fn answer(&self, text: &str, found: &Found, now: &Comment, entry: &Entry) -> Edit {
        let seen = self;
        let said = typed_lines(&entry.text);
        let mut answer = vec![format!("**{}:**", signature(entry))];
        if has_underline(&said) || begins_apart(&said[0]) {
            answer.push(String::new());
            answer.extend(said);
        } else {
            answer[0] = format!("{} {}", answer[0], said[0]);
            answer.extend(said.into_iter().skip(1));
        }
        let title = ["[!comment]", ""].into_iter().chain(answer.iter().map(String::as_str));
        let Some(wanted) = reads(&quoted(title)).pop() else { return Err(NO_PLACE) };
        if now.entries.len() > 1 && now.entries.last() == Some(&wanted) {
            return Ok(None);
        }

        let from = seen.lines.first + found.from;
        let own = |at: usize| {
            trim_end(seen.lines.part(at - seen.lines.first, found.starts.get(at - from).copied().unwrap_or(0)))
        };
        let end = seen.end(found);
        let mut to = end;
        while to > from + 1 && own(to - 1).is_empty() {
            to -= 1;
        }
        let open = (from + 1..to).fold(None, |open, at| fence_after(own(at), open));
        // A quote with nothing in it says nothing either.
        while open.is_none() && to > from + 1 && own(to - 1).trim_start_matches(|c| c == '>' || is_space(c)).is_empty()
        {
            to -= 1;
        }
        let prefix = seen.prefix(seen.scan.containers[found.container].parent);
        let written = quoted(open.map(closing).into_iter().chain([String::new()]).chain(answer));
        let written: Vec<String> = written.iter().map(|line| format!("{prefix}{line}")).collect();
        let made = seen.with_lines(text, to, end, &written);
        let after = read(&made).into_iter().find(|one| one.line == now.line);
        let fits = after
            .is_some_and(|after| after.entries.len() == now.entries.len() + 1 && after.entries.last() == Some(&wanted));
        if fits { Ok(Some(made)) } else { Err(NO_PLACE) }
    }
}
