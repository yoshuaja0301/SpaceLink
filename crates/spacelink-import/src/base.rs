//! The parts of a `.base` file that name files and folders. A base is changed as
//! text: whatever it is laid out like, and with the comments in it, only what
//! stands in the quotes becomes another.
//!
//! ```yaml
//! filters:
//!   and:
//!     - file.inFolder("Projects")
//!     - 'file.hasLink("Projects/Plan")'
//! ```

use std::borrow::Cow;
use std::ops::Range;

/// What stands in the quotes, and what it is taken for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Names {
    /// A note or file, as in a link.
    File,
    /// `[[…]]` in a text: the place is of what is in the brackets.
    Link,
    /// A folder, whole from the top.
    Folder,
    /// The whole path of a file, or how one begins.
    Path,
}

/// How a formula is written in the YAML around it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Style {
    Plain,
    /// Without quotes in a list `[a, b]`, where a comma ends it.
    Listed,
    /// `'…'`, where `'` is written `''`.
    Single,
    /// `"…"`, where `"` is written `\"`.
    Double,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Name {
    pub(crate) place: Range<usize>,
    pub(crate) names: Names,
    style: Style,
    /// The quotes of the formula it stands in.
    quote: Option<char>,
}

impl Name {
    /// What `text` says there.
    pub(crate) fn read<'t>(&self, text: &'t str) -> Cow<'t, str> {
        let raw = &text[self.place.clone()];
        if self.style == Style::Single && raw.contains("''") { raw.replace("''", "'").into() } else { raw.into() }
    }

    /// `name` as it is written there; `None` when it would end what it stands in.
    pub(crate) fn written(&self, name: &str) -> Option<String> {
        let ends: &[&str] = match self.style {
            Style::Plain => &[" #", ": "],
            Style::Listed => &[" #", ": ", ",", "[", "]", "{", "}"],
            Style::Single | Style::Double => &[],
        };
        let quoted = name.contains(['"', '\\']) || (self.quote == Some('\'') && name.contains('\''));
        if quoted || ends.iter().any(|end| name.contains(end)) {
            return None;
        }
        Some(if self.style == Style::Single { name.replace('\'', "''") } else { name.to_string() })
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Parts {
    pub(crate) found: Vec<Name>,
    /// It works with paths in a way that nobody can follow from outside.
    pub(crate) unclear: bool,
}

const CALLS: [(&str, Names); 5] = [
    ("link", Names::File),
    ("file", Names::File),
    ("image", Names::File),
    ("hasLink", Names::File),
    ("inFolder", Names::Folder),
];

/// What can be asked of a path without knowing where it begins.
const HARMLESS: [&str; 8] =
    ["contains", "containsAny", "containsAll", "endsWith", "isEmpty", "isTruthy", "lower", "title"];

pub(crate) fn parts(text: &str) -> Parts {
    let mut parts = Parts::default();
    let scalars = scalars(text);
    let within = |at: usize| {
        let nth = scalars.partition_point(|(place, _)| place.end < at);
        scalars.get(nth).filter(|(place, _)| place.start <= at)
    };
    let literal = |from: usize| literal(text, from, within(from).map_or(Style::Plain, |(_, style)| *style));
    for (at, _) in text.match_indices('(') {
        let before = text[..at].trim_end_matches(' ');
        let name = &before[word_before(before)..];
        let Some((_, names)) = CALLS.iter().find(|(call, _)| *call == name) else { continue };
        parts.take(text, literal(at + 1), *names);
    }
    for (path, names) in [("file.folder", Names::Folder), ("file.path", Names::Path)] {
        for (at, _) in text.match_indices(path) {
            let end = at + path.len();
            let rest = &text[end..];
            if text[..at].ends_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '.')) {
                continue;
            }
            let spaces = rest.len() - rest.trim_start_matches(' ').len();
            let asked = &rest[spaces..];
            let place = if asked.starts_with("==") || asked.starts_with("!=") {
                literal(end + spaces + 2)
            } else if rest.starts_with(".startsWith(") {
                literal(end + ".startsWith(".len())
            } else {
                let method = rest
                    .strip_prefix('.')
                    .map(|rest| &rest[..rest.len() - rest.trim_start_matches(char::is_alphanumeric).len()]);
                parts.unclear |= rest.starts_with('[') || method.is_some_and(|name| !HARMLESS.contains(&name));
                continue;
            };
            parts.take(text, place, names);
        }
    }
    let mut from = 0;
    // The last quotes before it: they may be those it stands in.
    let mut last = None;
    while let Some(start) = text[from..].find("[[").map(|at| from + at + 2) {
        last = text[from..start].rfind(['"', '\'']).map(|at| from + at).or(last);
        let end = start + text[start..].find(['[', ']', '\n']).unwrap_or(text.len() - start);
        if text[end..].starts_with("]]") {
            let scalar = within(start);
            let opens = scalar.map_or(0, |(place, _)| place.start);
            let quote = last.filter(|at| *at >= opens).map(|at| char::from(text.as_bytes()[at]));
            let style = scalar.map_or(Style::Plain, |(_, style)| *style);
            parts.found.push(Name { place: start..end, names: Names::Link, style, quote });
        }
        from = end.max(start);
    }
    parts.found.sort_by_key(|name| name.place.start);
    parts
}

impl Parts {
    fn take(&mut self, text: &str, literal: Literal, names: Names) {
        match literal {
            // `link("[[A]]")` is found by its brackets.
            Literal::Clear(place, ..) if names == Names::File && text[place.clone()].contains("[[") => {}
            Literal::Clear(place, style, quote) => {
                self.found.push(Name { place, names, style, quote: Some(quote) });
            }
            Literal::Unclear => self.unclear = true,
            Literal::None => {}
        }
    }
}

/// Where the word at the end of `text` begins.
fn word_before(text: &str) -> usize {
    text.len() - text.bytes().rev().take_while(u8::is_ascii_alphanumeric).count()
}

enum Literal {
    /// What is in the quotes, and which they are.
    Clear(Range<usize>, Style, char),
    /// With signs in it that mean something else.
    Unclear,
    None,
}

/// The text in quotes that begins at `from`.
fn literal(text: &str, from: usize, style: Style) -> Literal {
    let rest = &text[from..];
    let start = from + rest.len() - rest.trim_start_matches(' ').len();
    let quotes = match style {
        Style::Plain | Style::Listed => [("\"", '"'), ("'", '\'')],
        Style::Single => [("\"", '"'), ("''", '\'')],
        Style::Double => [("\\\"", '"'), ("'", '\'')],
    };
    let Some((signs, quote)) = quotes.into_iter().find(|(signs, _)| text[start..].starts_with(signs)) else {
        return Literal::None;
    };
    let start = start + signs.len();
    let Some(long) = text[start..].find(signs) else { return Literal::None };
    if text[start..start + long].contains(['\\', '\n']) {
        Literal::Unclear
    } else {
        Literal::Clear(start..start + long, style, quote)
    }
}

/// The texts of a YAML file that are written in quotes or in a list `[a, b]`, in
/// their order. All others are plain. In a quote of Markdown each line has a `>`.
fn scalars(text: &str) -> Vec<(Range<usize>, Style)> {
    let bytes = text.as_bytes();
    let line_end = |from: usize| text[from..].find('\n').map_or(text.len(), |long| from + long);
    let deep = |from: usize| bytes[from..].iter().take_while(|byte| matches!(byte, b' ' | b'\t' | b'>')).count();
    let spaced = |i: usize| bytes.get(i).is_none_or(u8::is_ascii_whitespace);
    let mut found = Vec::new();
    let (mut indent, mut lists) = (deep(0), 0_usize);
    let mut i = indent;
    // Quotes that nobody closed are looked for once.
    let mut unclosed = Vec::new();
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                indent = deep(i + 1);
                i += 1 + indent;
            }
            b' ' | b'\t' | b'\r' => i += 1,
            b'-' | b'?' | b':' if spaced(i + 1) => i += 1,
            b'#' => i = line_end(i),
            b'[' | b'{' => (i, lists) = (i + 1, lists + 1),
            b']' | b'}' if lists > 0 => (i, lists) = (i + 1, lists - 1),
            b',' if lists > 0 => i += 1,
            // A text of several lines, all as they are.
            b'|' | b'>' if lists == 0 => {
                i = line_end(i);
                while i < bytes.len() && (deep(i + 1) > indent || i + 1 + deep(i + 1) == line_end(i + 1)) {
                    i = line_end(i + 1);
                }
            }
            quote @ (b'\'' | b'"') if !unclosed.contains(&quote) => match closed(bytes, i + 1, quote) {
                Some(end) => {
                    found.push((i + 1..end, if quote == b'"' { Style::Double } else { Style::Single }));
                    i = end + 1;
                }
                None => unclosed.push(quote),
            },
            _ => {
                let start = i;
                // Whatever it is, it is no sign of its own here.
                i += 1;
                while i < bytes.len()
                    && bytes[i] != b'\n'
                    && !(bytes[i] == b':' && spaced(i + 1))
                    && !(bytes[i] == b'#' && spaced(i - 1))
                    && !(lists > 0 && b",[]{}".contains(&bytes[i]))
                {
                    i += 1;
                }
                if lists > 0 {
                    found.push((start..i, Style::Listed));
                }
            }
        }
    }
    found
}

/// Where the `quote` is that ends a text in quotes.
fn closed(bytes: &[u8], from: usize, quote: u8) -> Option<usize> {
    let mut i = from;
    while i < bytes.len() {
        i += match bytes[i] {
            b'\\' if quote == b'"' => 2,
            b'\'' if quote == b'\'' && bytes.get(i + 1) == Some(&quote) => 2,
            c if c == quote => return Some(i),
            _ => 1,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> Vec<(&str, Names)> {
        parts(text).found.into_iter().map(|name| (&text[name.place], name.names)).collect()
    }

    #[test]
    fn finds_what_names_files_and_folders() {
        use Names::*;
        for (text, names) in [
            (r#"file.inFolder("Projects/A")"#, vec![("Projects/A", Folder)]),
            (r#"- "file.hasLink(\"Plan\")""#, vec![("Plan", File)]),
            (r#"- 'link( ''Plan'', "words") == this.x'"#, vec![("Plan", File)]),
            ("inFolder('')", vec![("", Folder)]),
            ("- '!inFolder('''')'", vec![("", Folder)]),
            (r#"- file.inFolder("Ben's")"#, vec![("Ben's", Folder)]),
            (r#"file.folder == "A" && file.path.startsWith("B/")"#, vec![("A", Folder), ("B/", Path)]),
            (r#"author == "[[Frank|F]]""#, vec![("Frank|F", Link)]),
            (r#"link("[[Frank]]")"#, vec![("Frank", Link)]),
            (r#"myfile("A") + x.link(y) + note.file.folder"#, vec![]),
            ("order:\n  - file.folder\n  - file.path\n", vec![]),
        ] {
            assert_eq!(found(text), names, "{text}");
            assert!(!parts(text).unclear, "{text}");
        }
        for text in [r#"file.folder.split("/")[0]"#, r#"inFolder("a\"b")"#, "file.path.replace(/a/, 'b')"] {
            assert!(parts(text).unclear, "{text}");
        }
    }

    #[test]
    fn writes_a_name_so_that_it_ends_nothing() {
        for (text, name, written) in [
            (r#"- '!hasLink("A")'"#, "Ben's", Some("Ben''s")),
            (r#"- "hasLink(\"A\")""#, "Ben's", Some("Ben's")),
            (r#"- hasLink("A")"#, "Ben's", Some("Ben's")),
            ("- hasLink('A')", "Ben's", None),
            (r#"- hasLink("A")"#, "C # x", None),
            (r#"- 'hasLink("A")'"#, "C # x", Some("C # x")),
            (r#"a: ['x', hasLink("A")]"#, "a, b", None),
            (r#"a: ['x', 'hasLink("A")'] # it's"#, "a, b", Some("a, b")),
            ("a: |\n  'b' == hasLink(\"A\")\nc: 'd'", "Ben's", Some("Ben's")),
            ("- x == '[[A]]'", "Ben's", None),
            (r#"- 'x == "[[A]]"'"#, "Ben's", Some("Ben''s")),
            (r#"- "[[A]]""#, "Ben's", Some("Ben's")),
            (r#"- '[[A]]'"#, "Ben's", Some("Ben''s")),
        ] {
            let found = parts(text).found;
            assert_eq!((found.len(), &*found[0].read(text)), (1, "A"), "{text}");
            assert_eq!(found[0].written(name).as_deref(), written, "{text}");
        }
    }

    #[test]
    fn takes_any_text() {
        let signs = [
            "'",
            "\"",
            "\\",
            "[",
            "]",
            "{",
            ",",
            ":",
            " ",
            "\n",
            "#",
            "-",
            "|",
            ">",
            "é",
            "[[a]]",
            "file.path=='",
            "link(",
        ];
        let mut number = 7_u64;
        for _ in 0..20_000 {
            let mut text = String::new();
            for _ in 0..12 {
                number = number.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                text.push_str(signs[(number >> 33) as usize % signs.len()]);
            }
            parts(&text).found.iter().for_each(|name| _ = name.read(&text));
        }
    }
}
