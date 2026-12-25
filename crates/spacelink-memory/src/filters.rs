//! The parts of a search that take or leave out notes: `[status:open]`, `tag:x`,
//! `-[done]`. By the rules of the app's search (`src/core/search/engine.ts`), and
//! held to them by `src/core/search/filter-cases.json`, which both run.
//!
//! What is left of the query is searched for as ever.

use std::collections::HashSet;

use percent_encoding::percent_decode_str;
use spacelink_bases::{Value, Zone, shown};

use crate::index::Note;
use crate::prose;
use crate::table::plain;
use crate::text;

/// The longest query that is taken apart, in bytes.
const LONGEST: usize = 10_000;

#[derive(Debug, Clone, PartialEq)]
enum Test {
    /// Whatever it says.
    There,
    Empty,
    Like(String),
    Than {
        less: bool,
        same: bool,
        than: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
struct Property {
    /// In small letters.
    name: String,
    test: Test,
}

/// A query taken apart.
#[derive(Debug, Default)]
pub(crate) struct Query {
    /// What is searched for in the text.
    pub(crate) words: String,
    tags: Vec<String>,
    paths: Vec<String>,
    /// Whole paths from the top, without a `/` at either end.
    folders: Vec<String>,
    files: Vec<String>,
    wanted: Vec<Property>,
    unwanted: Vec<Property>,
    /// No note may have these texts.
    excluded: Vec<String>,
    /// Words a note has to have, beside being close in meaning.
    needed: Vec<String>,
    /// The name behind `saved:`, and what stood around it.
    pub(crate) saved: Option<String>,
    /// What the notes are to be close to in meaning.
    pub(crate) meaning: Option<String>,
    pub(crate) has_pattern: bool,
    /// Whether some of the words stood in quotes, as one phrase.
    pub(crate) has_phrase: bool,
    /// The first word such as `status:open`, by name and value. Only in brackets
    /// is it a property.
    pub(crate) bare: Option<(String, String)>,
    /// The first of `-tag:x`, `-path:x`, `-folder:x` and `-file:x`, without the `-`. It leaves
    /// out notes that say so, not notes with the tag.
    pub(crate) bare_out: Option<String>,
}

/// What JavaScript takes for white space.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn is_gap(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

/// One part of a query, up to a space that is not in quotes.
struct Token<'q> {
    text: String,
    starts_quoted: bool,
    rest: &'q str,
}

fn token(query: &str) -> Token<'_> {
    let (mut text, mut quoted) = (String::new(), false);
    for (at, c) in query.char_indices() {
        match c {
            '"' => quoted = !quoted,
            c if !quoted && is_gap(c) => {
                return Token { text, starts_quoted: query.starts_with('"'), rest: &query[at..] };
            }
            c => text.push(c),
        }
    }
    Token { text, starts_quoted: query.starts_with('"'), rest: "" }
}

/// `/pattern/flags`: the pattern, and what follows it.
fn pattern(query: &str) -> Option<(&str, &str)> {
    let body = query.strip_prefix('/')?;
    let (mut in_class, mut skip) = (false, false);
    let end = body.char_indices().find(|(_, c)| {
        match c {
            _ if skip => skip = false,
            '\\' => skip = true,
            '[' => in_class = true,
            ']' => in_class = false,
            '/' => return !in_class,
            _ => {}
        }
        false
    });
    let (body, rest) = (&body[..end?.0], &body[end?.0 + 1..]);
    let flags = rest.chars().take_while(char::is_ascii_alphabetic).count();
    let good = rest[..flags].chars().enumerate().all(|(nth, c)| "dgimsuvy".contains(c) && !rest[..nth].contains(c));
    (!body.is_empty() && good).then_some((body, &rest[flags..]))
}

/// What a pattern says without its signs, as far as it can be told.
fn words_of(pattern: &str) -> String {
    let mut out = String::new();
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.push(chars.next().filter(|c| !c.is_alphanumeric()).unwrap_or(' ')),
            c if c.is_alphanumeric() || c == '-' => out.push(c),
            _ => out.push(' '),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `[name:value]`, and what follows it. Nothing for any other use of a bracket.
fn property(query: &str) -> Option<(Property, &str)> {
    let rest = query.strip_prefix('[')?.trim_start_matches(is_space);
    let (name, rest) = match rest.strip_prefix('"') {
        Some(inside) => inside.split_once('"')?,
        None if rest.starts_with([']', ':', '[']) => return None,
        None => rest.split_at(rest.find(['[', ']', ':'])?),
    };
    let name = name.trim_matches(is_space).to_lowercase();
    if name.is_empty() {
        return None;
    }
    let mut rest = rest.trim_start_matches(is_space);
    let mut test = Test::There;
    if let Some(behind) = rest.strip_prefix(':') {
        let behind = behind.trim_start_matches(is_space);
        (test, rest) = match behind.strip_prefix('"') {
            Some(inside) => {
                let (value, rest) = inside.split_once('"')?;
                (if value.is_empty() { Test::Empty } else { Test::Like(value.into()) }, rest)
            }
            None => {
                let (value, rest) = behind.split_at(behind.find(['[', ']'])?);
                (test_of(value.trim_end_matches(is_space)), rest)
            }
        };
    }
    let rest = rest.trim_start_matches(is_space).strip_prefix(']')?;
    (rest.is_empty() || rest.starts_with(is_space)).then_some((Property { name, test }, rest))
}

fn test_of(bare: &str) -> Test {
    // `[status:` with its value still to come is about the property.
    if bare.is_empty() {
        return Test::There;
    }
    if bare.eq_ignore_ascii_case("null") {
        return Test::Empty;
    }
    if let Some(behind) = bare.strip_prefix(['<', '>']) {
        let than = behind.strip_prefix('=').unwrap_or(behind);
        let same = than.len() < behind.len();
        let than = than.trim_start_matches(is_space);
        if number(than).is_some() || is_day(than) {
            return Test::Than { less: bare.starts_with('<'), same, than: than.into() };
        }
    }
    Test::Like(bare.into())
}

/// A text that is a number to JavaScript, and one that ends.
fn number(text: &str) -> Option<f64> {
    let text = text.trim_matches(is_space);
    let digits = |radix| u64::from_str_radix(text.get(2..)?, radix).ok().map(|number| number as f64);
    match text.get(..2).map(str::to_ascii_lowercase).as_deref() {
        Some("0x") => return digits(16),
        Some("0b") => return digits(2),
        Some("0o") => return digits(8),
        _ => {}
    }
    let plain = text.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'e' | b'E'));
    text.parse().ok().filter(|number: &f64| plain && number.is_finite())
}

/// `2026-01-31`, whatever follows it.
fn is_day(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() >= 10
        && bytes[..10].iter().enumerate().all(|(nth, byte)| match nth {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

fn tag_of(text: &str) -> String {
    text.trim_matches(is_space).to_lowercase().trim_start_matches('#').trim_end_matches('/').to_string()
}

/// Reads a query. `saved:` counts only when `follow` says so: one saved search does
/// not lead to the next.
pub(crate) fn read(query: &str, follow: bool) -> Query {
    let mut out = Query::default();
    // Nobody means filters by a text of that length.
    if query.len() > LONGEST {
        out.words = query.to_string();
        return out;
    }
    let mut words: Vec<String> = Vec::new();
    let mut rest = query;
    loop {
        rest = rest.trim_start_matches(is_gap);
        if rest.is_empty() {
            break;
        }
        // A `-` alone is a word.
        let negated = rest.strip_prefix('-').filter(|rest| !rest.is_empty() && !rest.starts_with(is_gap));
        rest = negated.unwrap_or(rest);
        let negated = negated.is_some();
        if let Some((body, after)) = pattern(rest).filter(|_| !negated) {
            words.push(words_of(body));
            out.has_pattern = true;
            rest = after;
            continue;
        }
        if let Some((property, after)) = property(rest) {
            (if negated { &mut out.unwanted } else { &mut out.wanted }).push(property);
            rest = after;
            continue;
        }
        let written = rest;
        let token = token(rest);
        rest = token.rest;
        if token.text.is_empty() {
            continue;
        }
        let field = token.text.split_once(':').filter(|_| !token.starts_quoted);
        if let Some((name, value)) = field.filter(|(name, value)| !name.is_empty() && !value.is_empty()) {
            let is_filter = ["tag", "path", "folder", "file"].contains(&name.to_lowercase().as_str());
            if is_filter && negated {
                out.bare_out.get_or_insert_with(|| token.text.clone());
            } else if !is_filter {
                out.bare.get_or_insert_with(|| (name.to_string(), value.to_string()));
            }
        }
        if negated {
            out.excluded.push(token.text.to_lowercase());
            continue;
        }
        match field.map(|(name, value)| (name.to_lowercase(), value)).as_ref().map(|(name, value)| (&**name, *value)) {
            Some(("saved", value)) if follow => {
                // All that follows is the name, unless it is in quotes.
                let behind = &written["saved:".len()..];
                let quoted = behind.starts_with('"');
                out.saved = Some(if quoted { value } else { behind }.trim().to_string());
                if !quoted {
                    rest = "";
                }
            }
            Some(("tag", value)) => out.tags.extend(Some(tag_of(value)).filter(|tag| !tag.is_empty())),
            Some(("path", value)) => out.paths.extend(Some(value.to_lowercase()).filter(|path| !path.is_empty())),
            Some(("folder", value)) => {
                let folder = value.to_lowercase().trim_matches('/').to_string();
                out.folders.extend(Some(folder).filter(|folder| !folder.is_empty()));
            }
            Some(("file", value)) => out.files.extend(Some(value.to_lowercase()).filter(|file| !file.is_empty())),
            Some(("meaning", value)) => match value.trim() {
                "" => {}
                value if out.meaning.is_none() => out.meaning = Some(value.into()),
                value => words.push(value.into()),
            },
            _ => {
                // No tag is a number: `invoice #1042` asks for the number.
                let tag = token.text.strip_prefix('#').filter(|tag| !token.starts_quoted && !tag.is_empty());
                match tag.filter(|tag| !tag.chars().all(char::is_numeric)).map(tag_of) {
                    Some(tag) => out.tags.extend(Some(tag).filter(|tag| !tag.is_empty())),
                    None => {
                        out.has_phrase |= token.starts_quoted && token.text.contains(is_space);
                        words.push(token.text);
                    }
                }
            }
        }
    }
    out.words = words.join(" ");
    out
}

/// The single values in a value: the items of a list, and what is in the levels below.
fn each(value: &Value, act: &mut dyn FnMut(&Value) -> bool) -> bool {
    match value {
        Value::List(items) => items.iter().any(|item| each(item, act)),
        Value::Object(entries) => entries.iter().any(|(_, item)| each(item, act)),
        single => act(single),
    }
}

impl Test {
    fn holds(&self, value: &Value) -> bool {
        match self {
            Test::There => true,
            Test::Empty => !each(value, &mut |single| match single {
                Value::Null => false,
                Value::Text(text) => !text.as_str().is_empty(),
                _ => true,
            }),
            Test::Like(wanted) => each(value, &mut |single| match single {
                // 3 is not in 13.
                Value::Number(there) => number(wanted) == Some(*there),
                Value::Bool(there) => wanted.to_lowercase() == there.to_string(),
                Value::Text(there) => there.as_str().to_lowercase().contains(&wanted.to_lowercase()),
                _ => false,
            }),
            Test::Than { less, same, than } => each(value, &mut |single| {
                let order = match (number(than), single) {
                    (Some(than), Value::Number(there)) => there.partial_cmp(&than),
                    (Some(than), Value::Text(there)) => {
                        number(there.as_str()).and_then(|there| there.partial_cmp(&than))
                    }
                    (None, Value::Text(there)) if is_day(there.as_str()) => {
                        // As exactly as was asked: a time on the day itself is not after it.
                        let than = than.replacen(' ', "T", 1);
                        let there = there.as_str().replacen(' ', "T", 1);
                        let there: String = there.chars().take(than.chars().count()).collect();
                        Some(there.cmp(&than))
                    }
                    _ => None,
                };
                order.is_some_and(|order| match (less, same) {
                    (true, false) => order.is_lt(),
                    (true, true) => order.is_le(),
                    (false, false) => order.is_gt(),
                    (false, true) => order.is_ge(),
                })
            }),
        }
    }
}

impl Property {
    fn fits(&self, note: &Note) -> bool {
        let there = note.own().properties.iter().filter(|(name, _)| name.as_str().to_lowercase() == self.name);
        there.into_iter().any(|(_, value)| self.test.holds(value))
    }
}

impl Query {
    /// What fits both.
    pub(crate) fn and(mut self, other: Query) -> Query {
        self.words = format!("{} {}", self.words, other.words).trim().to_string();
        self.tags.extend(other.tags);
        self.paths.extend(other.paths);
        self.folders.extend(other.folders);
        self.files.extend(other.files);
        self.wanted.extend(other.wanted);
        self.unwanted.extend(other.unwanted);
        self.excluded.extend(other.excluded);
        // The first one counts, a further one is words.
        match (&self.meaning, other.meaning) {
            (None, meaning) => self.meaning = meaning,
            (Some(_), Some(more)) => self.words = format!("{} {more}", self.words).trim().to_string(),
            _ => {}
        }
        self.has_pattern |= other.has_pattern;
        self.has_phrase |= other.has_phrase;
        self.bare = self.bare.or(other.bare);
        self.bare_out = self.bare_out.or(other.bare_out);
        self
    }

    /// Whether it takes or leaves out notes by more than the words it looks for.
    pub(crate) fn filters(&self) -> bool {
        let lists = [&self.tags, &self.paths, &self.folders, &self.files, &self.excluded, &self.needed];
        lists.iter().any(|list| !list.is_empty()) || !(self.wanted.is_empty() && self.unwanted.is_empty())
    }

    /// Every one of these words has to be there.
    pub(crate) fn need(&mut self, words: &str) {
        self.needed.extend(text::words(words));
    }

    pub(crate) fn fits(&self, note: &Note) -> bool {
        let path = note.path.to_lowercase();
        let file = path.rsplit('/').next().unwrap_or(&path);
        self.paths.iter().all(|part| path.contains(part))
            && self
                .folders
                .iter()
                .all(|folder| path.strip_prefix(folder.as_str()).is_some_and(|rest| rest.starts_with('/')))
            && self.files.iter().all(|part| file.contains(part))
            && self.tags.iter().all(|wanted| {
                note.own().tags.iter().any(|tag| {
                    let tag = tag.to_lowercase();
                    tag.strip_prefix(wanted).is_some_and(|deeper| deeper.is_empty() || deeper.starts_with('/'))
                })
            })
            && self.wanted.iter().all(|property| property.fits(note))
            && !self.unwanted.iter().any(|property| property.fits(note))
            && (self.excluded.is_empty() && self.needed.is_empty() || {
                let text = note.text.to_lowercase();
                !self.excluded.iter().any(|out| text.contains(out) || path.contains(out))
                    && (self.needed.is_empty() || {
                        let there: HashSet<String> =
                            [&note.text, &note.path].map(|text| text::words(text)).into_iter().flatten().collect();
                        self.needed.iter().all(|word| there.contains(word))
                    })
            })
    }

    /// The names of the properties a note has to have, in small letters.
    pub(crate) fn properties(&self) -> Vec<String> {
        self.wanted.iter().map(|property| property.name.clone()).collect()
    }

    /// `status: open, due: 2027-01-01`: what a note says to the properties asked for.
    pub(crate) fn said(&self, note: &Note) -> String {
        let mut out: Vec<String> = Vec::new();
        for (name, value) in note.own().properties.iter() {
            if self.wanted.iter().any(|property| property.name == name.as_str().to_lowercase()) {
                let value = shown(value, Zone::Local);
                let value: String = value.chars().take(100).collect();
                out.push(format!("{}: {}", plain(name), plain(&value)));
            }
        }
        out.join(", ")
    }
}

/// The searches among the bookmarks: a list item that is nothing but a link to
/// `spacelink:search?q=…` (`src/core/bookmarks.ts`), as name and query.
pub(crate) fn saved(note: &str) -> Vec<(String, String)> {
    let hidden = prose::hide_comments(note);
    let hidden = String::from_utf8_lossy(&hidden);
    let mut fence = text::Fence::default();
    let mut found = Vec::new();
    for line in hidden.lines() {
        if fence.holds(line) {
            continue;
        }
        let Some(item) = text::list_item(line.trim_start()) else { continue };
        let item: String = item.chars().filter(|c| *c != '\u{fffd}').collect();
        found.extend(search_link(item.trim()));
    }
    found
}

fn search_link(item: &str) -> Option<(String, String)> {
    let inside = item.strip_prefix('[')?;
    let (mut name, mut chars) = (String::new(), inside.char_indices());
    let end = loop {
        match chars.next()? {
            (_, '\\') => name.push(chars.next()?.1),
            (at, ']') => break at,
            (_, '[') => return None,
            (_, c) => name.push(c),
        }
    };
    let link = inside[end..].strip_prefix("](")?.strip_suffix(')')?;
    let link = link.strip_prefix('<').and_then(|link| link.strip_suffix('>')).unwrap_or(link);
    let asked =
        link.get(.."spacelink:search?".len()).filter(|start| start.eq_ignore_ascii_case("spacelink:search?"))?;
    let query = link[asked.len()..].split('&').find_map(|part| part.strip_prefix("q="))?;
    let query = percent_decode_str(&query.replace('+', " ")).decode_utf8_lossy().into_owned();
    let name = name.trim();
    Some((if name.is_empty() { query.clone() } else { name.to_string() }, query))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::Index;

    /// The app runs the same in `src/core/search/filterCases.test.ts`.
    #[test]
    fn takes_and_leaves_out_what_the_app_does() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/core/search/filter-cases.json");
        let cases: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let word = |value: &serde_json::Value| value.as_str().unwrap().to_string();
        let notes: Vec<Note> = cases["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|note| Index::one(&word(&note["path"]), &word(&note["text"])))
            .collect();
        let cases = cases["cases"].as_array().unwrap();
        assert!(cases.len() >= 60);
        for case in cases {
            let query = read(case["query"].as_str().unwrap(), true);
            assert!(query.filters() && query.words.is_empty(), "{}", case["query"]);
            let mut fits: Vec<&str> =
                notes.iter().filter(|note| query.fits(note)).map(|note| note.path.as_str()).collect();
            fits.sort_unstable();
            assert_eq!(serde_json::json!(fits), case["fits"], "{}", case["query"]);
        }
    }

    #[test]
    fn leaves_the_rest_to_be_searched_for() {
        for (query, words, filters) in [
            ("hall price", "hall price", false),
            ("hall [status:open] price", "hall price", true),
            ("[[Hall]] - price", "[[Hall]] - price", false),
            ("\"two words\" tag:", "two words", false),
            ("invoice #1042", "invoice #1042", false),
            ("invoice #work", "invoice", true),
            ("well-known -draft", "well-known", true),
            ("/ab\\d+[/x]c/i hall", "ab x c hall", false),
            ("/etc/hosts", "/etc/hosts", false),
            ("[link](x.md)", "[link](x.md)", false),
            ("meaning:car meaning:\"old bike\" x", "old bike x", false),
        ] {
            let read = read(query, true);
            assert_eq!((read.words.as_str(), read.filters()), (words, filters), "{query}");
        }
        assert!(read("/ab/ x", true).has_pattern);
        assert_eq!(read("meaning:\"broken car\"", true).meaning.as_deref(), Some("broken car"));
    }

    #[test]
    fn a_saved_search_has_a_name() {
        let name = |query| read(query, true).saved;
        assert_eq!(name("saved:Open tasks").as_deref(), Some("Open tasks"));
        assert_eq!(name("Saved: Open tasks").as_deref(), Some("Open tasks"));
        let both = read("saved:\"Open tasks\" [due]", true);
        assert_eq!((both.saved.as_deref(), both.filters()), (Some("Open tasks"), true));
        assert_eq!(read("saved:Other", false).saved, None);
        let note = "# Bookmarks\n\n- [Open tasks](spacelink:search?q=%5Bstatus%3Aopen%5D)\n- Group\n  - [A \\[b\\]](<spacelink:search?q=a+b>)\n\
            - see [x](spacelink:search?q=x)\n- [Graph](spacelink:graph)\n```\n- [c](spacelink:search?q=c)\n```\n%%\n- [d](spacelink:search?q=d)\n%%\n";
        let expected = [("Open tasks", "[status:open]"), ("A [b]", "a b")];
        assert_eq!(saved(note), expected.map(|(name, query)| (name.to_string(), query.to_string())));
    }
}
