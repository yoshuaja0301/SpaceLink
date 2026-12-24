//! Links that keep leading where they led.
//!
//! For each link: where it led in the folder it comes from, and where it would lead
//! once it is here, among all the notes. Where that is the same it stays as it is,
//! to the byte. Else its target, and nothing else of it, is spelled so that it finds
//! the right file; and where no spelling does, the report names it.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use percent_encoding::percent_decode_str;

use crate::base::{self, Name, Names};
use crate::canvas::{self, Part};
use crate::front;
use crate::names::composed;
use crate::obsidian::Vault;
use crate::resolve::{
    Files, Id, Led, Wanted, clean_target, is_note, is_relative, name_of, path_in, spellings, trim, without_md,
};
use crate::text::{self, Way};

/// A link that somebody should look at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Doubt {
    /// The file it stands in.
    pub at: String,
    /// As it is written.
    pub link: String,
    /// Where it leads now, or what it led to.
    pub to: String,
}

/// What became of the links of one file.
#[derive(Debug, Default)]
pub(crate) struct Outcome {
    /// How many were spelled anew.
    pub(crate) changed: usize,
    /// They lead to something else now.
    pub(crate) astray: Vec<Doubt>,
    /// What they led to did not come.
    pub(crate) lost: Vec<Doubt>,
    /// A base that works with paths in a way of its own.
    pub(crate) unclear: bool,
    /// The files its links lead to.
    pub(crate) used: HashSet<usize>,
}

/// Everything that is needed to follow a link before and after.
pub(crate) struct Links {
    /// The files of the folder by their number there, which is the same in all three.
    pub(crate) paths: Vec<String>,
    /// As Obsidian finds them, and as the app would.
    pub(crate) before: Vault,
    pub(crate) before_here: Files,
    /// By their path in the folder.
    pub(crate) exact: HashMap<String, usize>,
    /// All files here, with those that come.
    pub(crate) after: Files,
    /// Which of those each file becomes; `None` when it does not come.
    pub(crate) becomes: Vec<Option<Id>>,
    /// What each folder is called now, whole from the top.
    pub(crate) folders: HashMap<String, String>,
    /// The new folder.
    pub(crate) into: String,
}

enum Verdict {
    /// It is right as it stands, or leads nowhere, as it did.
    Keep,
    /// The path to write.
    Spell(String),
    /// It leads to the file with this path now.
    Astray(String),
    /// The file it led to does not come.
    Lost(String),
}

/// What stands at a place instead.
type Edit = (Range<usize>, String);

impl Links {
    /// Whether a link that says `written` in the file at `from` finds `to` for all
    /// that ask it, whatever device they sort their names on.
    fn finds(&self, written: &str, from: &str, picture: bool, to: Id) -> bool {
        let asked: &[Wanted] = if picture { &[Wanted::Any, Wanted::Picture] } else { &[Wanted::Any] };
        asked.iter().all(|wanted| {
            self.after.lead(written, from, *wanted).is_some_and(|led| led.to == to && led.rival.is_none())
        })
    }

    /// Where `written` led in the file at `from`, by its number.
    fn led(&self, written: &str, from: &str) -> Option<usize> {
        let target = composed(written);
        let by_app = || self.before_here.lead(&target, from, Wanted::Any).map(|led| led.to);
        self.before.lead(&target, from).or_else(by_app).map(|id| id as usize)
    }

    /// `alone`: a base reads it anew from the folder of each file it lists, so the path
    /// must be whole, or the name there only once. `fits`: what can stand there.
    fn judge(
        &self,
        written: &str,
        file: usize,
        picture: bool,
        alone: bool,
        fits: impl Fn(&str) -> bool,
        out: &mut Outcome,
    ) -> Verdict {
        let from = self.path_now(file);
        let now = |out: Verdict| {
            let led = self.after.lead(written, &from, if picture { Wanted::Picture } else { Wanted::Any });
            led.map_or(out, |Led { to, .. }| Verdict::Astray(self.after.path(to).to_string()))
        };
        let Some(led) = self.led(written, &self.paths[file]) else { return now(Verdict::Keep) };
        out.used.insert(led);
        let Some(to) = self.becomes[led] else { return now(Verdict::Lost(self.paths[led].clone())) };
        let path = self.after.path(to);
        let sure = |spelled: &str| {
            let (clean, whole) = (clean_target(spelled).to_lowercase(), path.to_lowercase());
            // From another folder one with a `./` says another place.
            let is_whole = !is_relative(&path_in(spelled)) && (clean == whole || clean == without_md(&whole));
            is_whole || self.after.called(name_of(&clean)) == 1
        };
        let right = |spelled: &str| self.finds(spelled, &from, picture, to) && (!alone || sure(spelled));
        if right(written) {
            return Verdict::Keep;
        }
        // Read back, a `#` begins a part of a note, and one before everything of the note itself.
        let reads = |spelled: &str| {
            let read = path_in(spelled);
            if is_note(path) { read == spelled } else { !read.is_empty() }
        };
        let forms = spellings(path, written, &from).into_iter();
        match forms.filter(|spelled| reads(spelled) && fits(spelled)).find(|spelled| right(spelled)) {
            Some(spelled) => Verdict::Spell(spelled),
            None => now(Verdict::Lost(self.paths[led].clone())),
        }
    }

    pub(crate) fn path_now(&self, file: usize) -> String {
        self.becomes[file].map_or_else(|| self.paths[file].clone(), |id| self.after.path(id).to_string())
    }

    /// The text of the note `file` as it has to be here.
    pub(crate) fn note<'t>(&self, file: usize, source: &'t str, out: &mut Outcome) -> Cow<'t, str> {
        let mut edits = Vec::new();
        let (front, body) = front::split(source);
        self.in_properties(file, source, front, &mut edits, out);
        let text = &source[body..];
        let mut lines = Lines { text, known: 0..0, in_table: false };
        for place in text::places(text) {
            let inner = &text[place.inner.clone()];
            let edit = match place.way {
                Way::Wiki | Way::Embed => {
                    let mark = if lines.in_table(place.inner.start) { "\\|" } else { "|" };
                    self.wiki(file, inner, (place.way == Way::Wiki).then_some(mark), place.broken, out)
                }
                Way::Url | Way::Picture => self.url(file, inner, place.angled, out),
            };
            let from = body + place.inner.start;
            edits.extend(edit.map(|(at, new)| (from + at.start..from + at.end, new)));
        }
        for block in base_blocks(text) {
            let from = body + block.start;
            for (at, new) in self.base_edits(file, &text[block], out) {
                edits.push((from + at.start..from + at.end, new));
            }
        }
        edited(source, edits, out)
    }

    /// What stands in `[[…]]`: the place of its target, and the new one. `label` is the
    /// sign before what is shown for a link, which stays what it was.
    fn wiki(&self, file: usize, inner: &str, label: Option<&str>, broken: bool, out: &mut Outcome) -> Option<Edit> {
        let link = inner.split('|').next().unwrap_or_default();
        let whole = trimmed(link);
        let short = trimmed(&link[..link.find(['#', '^']).unwrap_or(link.len())]);
        if link[short.clone()].is_empty() {
            // `[[#Part]]` leads to the note itself.
            return None;
        }
        // The `#` of `C# notes.pdf` starts no heading.
        let by_whole = short != whole
            && self.led(&link[short.clone()], &self.paths[file]).is_none()
            && self.led(&link[whole.clone()], &self.paths[file]).is_some();
        let at = if by_whole { whole.clone() } else { short.clone() };
        let picture = is_picture(&link[at.clone()]);
        // In the text a "`" begins code, and `%%` a comment.
        let fits = |spelled: &str| !spelled.contains(['[', ']', '|', '\n', '`']) && !spelled.contains("%%");
        let verdict = self.judge(&link[at.clone()], file, picture, false, fits, out);
        let verdict = match verdict {
            Verdict::Spell(to) if broken => Verdict::Astray(to),
            verdict => verdict,
        };
        let spelled = self.noted(verdict, file, &format!("[[{inner}]]"), out)?;
        let shown = label.filter(|_| !inner.contains('|')).map(|mark| {
            let part = trim(link[at.end..].trim_start_matches('\\')).trim_start_matches('#').trim();
            let target = &link[at.clone()];
            if part.is_empty() || part.starts_with('^') {
                format!("{mark}{target}")
            } else {
                format!("{mark}{target} > {part}")
            }
        });
        match shown {
            // What is shown comes last, behind the heading.
            Some(shown) => Some((at.start..whole.end, format!("{spelled}{}{shown}", &link[at.end..whole.end]))),
            None => Some((at, spelled)),
        }
    }

    /// The address of a Markdown link, up to its `#`.
    fn url(&self, file: usize, inner: &str, angled: bool, out: &mut Outcome) -> Option<Edit> {
        let at = 0..inner.find('#').unwrap_or(inner.len());
        let written = decoded(&inner[at.clone()]);
        if trim(&written).is_empty() {
            return None;
        }
        let verdict = self.judge(&written, file, is_picture(&written), false, |_| true, out);
        let spelled = self.noted(verdict, file, inner, out)?;
        Some((at, encoded(&spelled, angled)))
    }

    /// Takes down what has to be told, and gives the new spelling if there is one.
    fn noted(&self, verdict: Verdict, file: usize, link: &str, out: &mut Outcome) -> Option<String> {
        let doubt = |to: String| Doubt { at: self.path_now(file), link: link.to_string(), to };
        match verdict {
            Verdict::Keep => None,
            Verdict::Spell(to) => Some(to),
            Verdict::Astray(to) => {
                out.astray.push(doubt(to));
                None
            }
            Verdict::Lost(to) => {
                out.lost.push(doubt(to));
                None
            }
        }
    }

    /// `author: "[[Frank]]"`. Without quotes it is a list in a list, and no link.
    fn in_properties(&self, file: usize, source: &str, front: Range<usize>, edits: &mut Vec<Edit>, out: &mut Outcome) {
        let mut start = front.start;
        for line in source[front].split_inclusive('\n') {
            let links = quoted_links(line);
            let holds =
                |value: &Range<usize>| links.iter().all(|(at, _)| value.start <= at.start && at.end <= value.end);
            let plain = plain_value(line).filter(holds);
            let mut here = Vec::new();
            for (at, quote) in links {
                let (read, from) = unquoted(&line[at.clone()], quote);
                // Without quotes ` #` would begin a comment.
                let ends = |spelled: &str| quote.is_none() && spelled.contains(" #");
                let Some((place, spelled)) = self.wiki(file, &read, None, false, out) else { continue };
                if ends(&spelled) && plain.is_none() {
                    let link = format!("[[{read}]]");
                    self.noted(Verdict::Astray(spelled), file, &link, out);
                    continue;
                }
                let is_open = ends(&spelled);
                let spelled = if quote == Some('\'') { spelled.replace('\'', "''") } else { spelled };
                here.push((at.start + from[place.start]..at.start + from[place.end], spelled, is_open));
            }
            if let Some(value) = plain.filter(|_| here.iter().any(|(.., is_open)| *is_open)) {
                let mut now = line[value.clone()].to_string();
                for (at, new, _) in here.drain(..).rev() {
                    now.replace_range(at.start - value.start..at.end - value.start, &new);
                }
                here.push((value, format!("\"{}\"", now.replace('\\', "\\\\").replace('"', "\\\"")), false));
            }
            edits.extend(here.into_iter().map(|(at, new, _)| (start + at.start..start + at.end, new)));
            start += line.len();
        }
    }

    pub(crate) fn canvas<'t>(&self, file: usize, source: &'t str, out: &mut Outcome) -> Option<Cow<'t, str>> {
        let mut edits = Vec::new();
        for (at, part) in canvas::parts(source)? {
            match part {
                Part::File(path) if path.contains("://") || path.is_empty() => {}
                Part::File(path) => {
                    let known = self.exact.get(&composed(&path)).copied();
                    out.used.extend(known);
                    let to = known.and_then(|file| self.becomes[file]);
                    if known.is_some() && to.is_none() {
                        out.lost.push(Doubt { at: self.path_now(file), link: path.clone(), to: path.clone() });
                    }
                    // Also one that is not there: else it would show a file that was here before.
                    let now = to.map_or_else(|| self.under(&path), |id| self.after.path(id).to_string());
                    edits.push((at, canvas::quoted(&now)));
                }
                Part::Text(text) => {
                    if let Cow::Owned(now) = self.note(file, &text, out) {
                        // The links in it are counted already.
                        out.changed -= 1;
                        edits.push((at, canvas::quoted(&now)));
                    }
                }
            }
        }
        Some(edited(source, edits, out))
    }

    pub(crate) fn base<'t>(&self, file: usize, source: &'t str, out: &mut Outcome) -> Cow<'t, str> {
        let edits = self.base_edits(file, source, out);
        edited(source, edits, out)
    }

    fn base_edits(&self, file: usize, text: &str, out: &mut Outcome) -> Vec<Edit> {
        let parts = base::parts(text);
        out.unclear |= parts.unclear;
        let mut edits = Vec::new();
        for name in parts.found {
            let written = name.read(text);
            let Some((place, new)) = self.base_name(file, &name, &written, out) else { continue };
            let new = format!("{}{new}{}", &written[..place.start], &written[place.end..]);
            if new == *written {
                continue;
            }
            match name.written(&new) {
                Some(new) => edits.push((name.place, new)),
                None => out.unclear = true,
            }
        }
        edits
    }

    /// What `written` has to be instead: the place in it, and the new name.
    fn base_name(&self, file: usize, name: &Name, written: &str, out: &mut Outcome) -> Option<Edit> {
        match name.names {
            Names::Folder => Some((0..written.len(), self.folder(written))),
            // `Projects/` is how a path begins, `Projects/Plan.md` is one.
            Names::Path => {
                let known = self.exact.get(&composed(written)).and_then(|file| self.becomes[*file]);
                let path = known.map(|id| self.after.path(id).to_string());
                let ends = if written.ends_with('/') { "/" } else { "" };
                Some((0..written.len(), path.unwrap_or_else(|| self.folder(written) + ends)))
            }
            // An address on the web is none of ours.
            Names::File if written.contains("://") => None,
            Names::File | Names::Link => {
                let end = written.find(['|', '#']).unwrap_or(written.len());
                let place = trimmed(&written[..end]);
                let target = &written[place.clone()];
                if target.is_empty() {
                    return None;
                }
                let verdict = self.judge(target, file, false, true, |_| true, out);
                self.noted(verdict, file, written, out).map(|to| (place, to))
            }
        }
    }

    /// What a folder is called now; `/` is all there was.
    fn folder(&self, written: &str) -> String {
        let path = composed(written.trim_matches('/'));
        if path.is_empty() {
            return self.into.clone();
        }
        self.folders.get(&path).cloned().unwrap_or_else(|| self.under(&path))
    }

    fn under(&self, path: &str) -> String {
        format!("{}/{}", self.into, path.trim_start_matches('/'))
    }
}

/// `source` with the edits made; the text itself when there is none.
fn edited<'t>(source: &'t str, mut edits: Vec<Edit>, out: &mut Outcome) -> Cow<'t, str> {
    edits.retain(|(at, new)| source[at.clone()] != **new);
    if edits.is_empty() {
        return Cow::Borrowed(source);
    }
    out.changed += edits.len();
    edits.sort_by_key(|(at, _)| at.start);
    let mut text = String::with_capacity(source.len() + edits.len() * 40);
    let mut from = 0;
    for (at, new) in edits {
        text.push_str(&source[from..at.start]);
        text.push_str(&new);
        from = at.end;
    }
    text.push_str(&source[from..]);
    Cow::Owned(text)
}

/// The place of `text` without the spaces around it, and without the `\` before the `|`
/// of a link in a table.
fn trimmed(text: &str) -> Range<usize> {
    let end = trim(text);
    let end = trim(end.strip_suffix('\\').unwrap_or(end));
    let start = text.find(end).unwrap_or(0);
    start..start + end.len()
}

pub(crate) fn is_picture(target: &str) -> bool {
    let clean = clean_target(target).to_lowercase();
    let kinds = ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif"];
    clean.rsplit_once('.').is_some_and(|(name, kind)| !name.is_empty() && kinds.contains(&kind))
}

/// The lines of a text, each looked at once: one may have thousands of links.
struct Lines<'t> {
    text: &'t str,
    known: Range<usize>,
    in_table: bool,
}

impl Lines<'_> {
    /// Whether the line has a `|` that is not in a link: there one in a link needs a `\`.
    fn in_table(&mut self, at: usize) -> bool {
        if !self.known.contains(&at) {
            let start = self.text[..at].rfind('\n').map_or(0, |at| at + 1);
            let end = self.text[at..].find('\n').map_or(self.text.len(), |long| at + long);
            self.in_table = has_cells(&self.text[start..end]);
            self.known = start..end;
        }
        self.in_table
    }
}

fn has_cells(line: &str) -> bool {
    let mut inside = 0_i32;
    let mut before = ' ';
    for c in line.chars() {
        match (before, c) {
            ('[', '[') => inside += 1,
            (']', ']') => inside -= 1,
            (last, '|') if inside <= 0 && last != '\\' => return true,
            _ => {}
        }
        before = c;
    }
    false
}

/// What is said in quotes, and where in `inner` each byte of it is, and its end.
fn unquoted(inner: &str, quote: Option<char>) -> (String, Vec<usize>) {
    let mut read = String::with_capacity(inner.len());
    let mut from = Vec::with_capacity(inner.len() + 1);
    let mut signs = inner.char_indices().peekable();
    while let Some((at, mut c)) = signs.next() {
        let next = signs.peek().map(|(_, next)| *next);
        let stands_for = match (quote, c, next) {
            (Some('\''), '\'', Some('\'')) => next,
            (Some('"'), '\\', Some('"' | '\\' | '/')) => next,
            _ => None,
        };
        if let Some(other) = stands_for {
            c = other;
            signs.next();
        }
        read.push(c);
        from.resize(read.len(), at);
    }
    from.push(inner.len());
    (read, from)
}

/// The value on a line of properties, where it stands without quotes and could be put in some.
fn plain_value(line: &str) -> Option<Range<usize>> {
    if !line.contains("[[") {
        return None;
    }
    let mut start = line.len() - line.trim_start_matches(' ').len();
    let mut found = false;
    while let Some(rest) = line[start..].strip_prefix("- ") {
        start = line.len() - rest.trim_start_matches(' ').len();
        found = true;
    }
    if let Some(at) = line[start..].find(": ").filter(|at| !line[start..start + at].contains("[[")) {
        start = line.len() - line[start + at + 2..].trim_start_matches(' ').len();
        found = true;
    }
    let value = &line[start..];
    let end = value.find(" #").unwrap_or(value.len());
    let value = value[..end].trim_end();
    let is_plain =
        !value.starts_with(['>', '|', '*', '&', '!', '%', '@', '`', '\'', '"', '[', '{', ']', '}', ',', '#']);
    (found && is_plain && !value.contains(": ")).then_some(start..start + value.len())
}

/// The `[[…]]` in a line of properties, with the quotes each stands in.
fn quoted_links(line: &str) -> Vec<(Range<usize>, Option<char>)> {
    let mut found = Vec::new();
    if !line.contains("[[") || line.trim_start().starts_with('#') {
        return found;
    }
    // `related: [[A]]` and `- [[A]]` are lists in lists.
    let value = line.split_once(": ").map_or(line, |(_, value)| value);
    let value = value.trim_start().trim_start_matches("- ").trim_start();
    let listed = value.starts_with('[');
    let bytes = line.as_bytes();
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i] as char;
        match quote {
            Some('"') if c == '\\' => i += 1,
            Some(open) if c == open => quote = None,
            None if matches!(c, '"' | '\'') => {
                let before = line[..i].trim_end_matches(' ');
                if before.is_empty() || before.ends_with([':', '-', '[', ',', '{']) {
                    quote = Some(c);
                }
            }
            _ if line[i..].starts_with("[[") && (quote.is_some() || !listed) => {
                let start = i + 2;
                let end = start + line[start..].find(['[', ']', '\n']).unwrap_or(line.len() - start);
                if line[end..].starts_with("]]") {
                    found.push((start..end, quote));
                    i = end + 1;
                }
            }
            _ => {}
        }
        i += 1;
        while i < bytes.len() && !line.is_char_boundary(i) {
            i += 1;
        }
    }
    found
}

/// What is between the lines of each block of code called `base`, also in a quote.
/// One that is shown in another block of code is a sample.
fn base_blocks(text: &str) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    if !text.contains("```base") && !text.contains("~~~base") {
        return found;
    }
    // The signs that began it, whether it is a base, and where its text starts.
    let mut open: Option<(&str, bool, usize)> = None;
    let mut start = 0;
    for line in text.split_inclusive('\n') {
        let end = start + line.len();
        let bare = line.trim_start_matches([' ', '\t', '>']).trim_end();
        let sign = bare.chars().next().filter(|c| matches!(c, '`' | '~'));
        let (signs, info) = bare.split_at(sign.map_or(0, |sign| bare.len() - bare.trim_start_matches(sign).len()));
        match open {
            Some((began, is_base, from)) if signs.starts_with(began) && info.is_empty() => {
                if is_base {
                    found.push(from..start);
                }
                open = None;
            }
            None if signs.len() >= 3 && !(sign == Some('`') && info.contains('`')) => {
                open = Some((signs, info.split_whitespace().next() == Some("base"), end));
            }
            _ => {}
        }
        start = end;
    }
    found
}

/// The address of a link as the name it stands for.
pub(crate) fn decoded(address: &str) -> String {
    let mut plain = String::with_capacity(address.len());
    let mut signs = address.chars().peekable();
    while let Some(c) = signs.next() {
        // `\(` is a bracket that belongs to the name.
        if c == '\\' && signs.peek().is_some_and(char::is_ascii_punctuation) {
            continue;
        }
        plain.push(c);
    }
    let plain = plain.replace("&amp;", "&");
    percent_decode_str(&plain).decode_utf8().map(Cow::into_owned).unwrap_or(plain)
}

/// A path as the address of a link. Letters of any language stay: they can be read.
fn encoded(path: &str, angled: bool) -> String {
    let mut address = String::with_capacity(path.len());
    for c in path.chars() {
        let needs = match c {
            '%' | '<' | '>' | '#' | '\\' | '&' | '`' => true,
            '(' | ')' | '"' | '?' | '[' | ']' | '|' | '^' | '{' | '}' => !angled,
            c => c.is_control() || (c.is_whitespace() && !angled),
        };
        if needs {
            let mut bytes = [0; 4];
            c.encode_utf8(&mut bytes).bytes().for_each(|byte| address.push_str(&format!("%{byte:02X}")));
        } else {
            address.push(c);
        }
    }
    address
}
