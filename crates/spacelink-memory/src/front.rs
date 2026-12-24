//! Changing one property of a note, and leaving the rest of it as it was, byte for
//! byte.
//!
//! The same rules as the app's (src/core/markdown/frontmatter.ts, and the reader in
//! src/core/markdown/parse.ts), so that each writes what the other reads: an edit
//! finds the lines of the one property and replaces those. What cannot be told to be
//! safe is refused, and what was written is read back before anyone gets it. The
//! cases both are held to are in tests/tasks/properties.json.
//!
//! Only the properties of a task are changed here. `tags`, `aliases` and `title`,
//! which the app reads in a way of their own, are read as they stand.

const UNSAFE: &str =
    "These properties are written in a way SpaceLink cannot change safely. Edit them in the text of the note.";
const LEVELS: &str = "This property has several levels. Edit it in the text of the note.";
const LINES: &str = "This property has several lines. Edit it in the text of the note.";

/// What a property holds.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Value>),
    Map(Map),
}

/// Properties by name; of two with one name the last counts.
#[derive(Debug, Clone, Default)]
pub(crate) struct Map(Vec<(String, Value)>);

impl Map {
    pub(crate) fn get(&self, key: &str) -> Option<&Value> {
        self.0.iter().find(|(known, _)| known == key).map(|(_, value)| value)
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.0.iter().map(|(key, value)| (key.as_str(), value))
    }

    fn set(&mut self, key: String, value: Value) {
        match self.0.iter_mut().find(|(known, _)| *known == key) {
            Some((_, there)) => *there = value,
            None => self.0.push((key, value)),
        }
    }
}

impl PartialEq for Map {
    /// Whatever order they are in.
    fn eq(&self, other: &Map) -> bool {
        self.0.len() == other.0.len() && self.0.iter().all(|(key, value)| other.get(key) == Some(value))
    }
}

/// What to write.
#[derive(Debug, Clone, Copy)]
pub(crate) enum New<'a> {
    Text(&'a str),
    List(&'a [String]),
}

impl New<'_> {
    fn value(&self) -> Value {
        match self {
            New::Text(text) => Value::Text(text.to_string()),
            New::List(items) => Value::List(items.iter().cloned().map(Value::Text).collect()),
        }
    }
}

/* ---- characters ---- */

/// What JavaScript takes for white space, with the byte order mark and without U+0085.
pub(crate) fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub(crate) fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}

fn is_gap(c: char) -> bool {
    matches!(c, ' ' | '\t')
}

fn starts_or_ends(text: &str, with: fn(char) -> bool) -> bool {
    text.chars().next().is_none_or(with)
}

fn without_ending(line: &str) -> &str {
    let line = line.strip_suffix('\n').unwrap_or(line);
    line.strip_suffix('\r').unwrap_or(line)
}

/// The line break a line has.
pub(crate) fn ending_of(line: &str) -> &'static str {
    if line.ends_with("\r\n") { "\r\n" } else { "\n" }
}

/// A line with a tab is not blank: YAML and its readers disagree about it.
fn is_blank(text: &str) -> bool {
    text.bytes().all(|b| b == b' ')
}

fn is_comment(text: &str) -> bool {
    text.trim_start_matches(is_gap).starts_with('#')
}

/// Nothing but spaces, or spaces and then a comment.
fn is_tail(text: &str) -> bool {
    let rest = text.trim_start_matches(is_gap);
    rest.is_empty() || (rest.len() < text.len() && rest.starts_with('#'))
}

/// `- item`, or a dash alone.
fn is_item(text: &str) -> bool {
    text.strip_prefix('-').is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
}

/// `|` or `>` with its signs: the text is on the lines below.
fn has_text_below(text: &str) -> bool {
    let Some(rest) = text.strip_prefix(['|', '>']) else { return false };
    is_tail(rest.trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, '-' | '+')))
}

/// The same with a `+`, at any level: blank lines at the end are part of the text.
fn keeps_blanks(text: &str) -> bool {
    let bytes = text.as_bytes();
    (0..bytes.len()).any(|at| {
        let begins = at == 0 || matches!(bytes[at - 1], b' ' | b'\t');
        let rest = &bytes[at + 1..];
        let rest = if rest.first().is_some_and(u8::is_ascii_digit) { &rest[1..] } else { rest };
        begins && matches!(bytes[at], b'|' | b'>') && rest.first() == Some(&b'+')
    })
}

/* ---- reading ---- */

/// Where the block of properties is: its first line, the end of its last, and where
/// the text below it begins.
#[derive(Clone, Copy)]
struct Fences {
    start: usize,
    end: usize,
    body: usize,
}

fn fences(source: &str) -> Option<Fences> {
    let is_fence = |line: &str, fences: &[&str]| fences.contains(&without_ending(line).trim_end_matches(is_gap));
    let mut lines = source.split_inclusive('\n');
    let first = lines.next()?;
    if !first.ends_with('\n') || !is_fence(first.strip_prefix('\u{feff}').unwrap_or(first), &["---"]) {
        return None;
    }
    let start = first.len();
    let mut end = start;
    for line in lines {
        if is_fence(line, &["---", "..."]) {
            return Some(Fences { start, end, body: end + line.len() });
        }
        end += line.len();
    }
    None
}

/// The lines between the `---`, and where the text below them begins.
pub(crate) fn split(source: &str) -> (&str, usize) {
    fences(source).map_or(("", 0), |at| (&source[at.start..at.end], at.body))
}

/// The properties of a note; none when it has no block, or one that never ends.
pub(crate) fn read(source: &str) -> Map {
    fences(source).map(|at| read_yaml(&source[at.start..at.end])).unwrap_or_default()
}

/// How deep maps and lists are followed, as in the app.
const DEPTH: usize = 6;
/// How deep brackets are: each level is a call within a call, and a line of nothing
/// but `[` would end the program.
const BRACKETS: usize = 64;

struct Line {
    indent: usize,
    text: String,
}

fn read_yaml(yaml: &str) -> Map {
    let mut lines = Vec::new();
    for line in yaml.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line).replace('\t', "  ");
        let text = line.trim_start_matches(' ');
        if !trim(&line).is_empty() && !text.starts_with('#') {
            lines.push(Line { indent: line.len() - text.len(), text: text.to_string() });
        }
    }
    let Some(first) = lines.first() else { return Map::default() };
    match read_node(&lines, 0, first.indent, 0).0 {
        Value::Map(map) => map,
        _ => Map::default(),
    }
}

/// The value that begins at the line `from`, and the line after it.
fn read_node(lines: &[Line], from: usize, indent: usize, depth: usize) -> (Value, usize) {
    if is_item(&lines[from].text) {
        return read_list(lines, from, indent, depth);
    }
    let (map, next) = read_map(lines, from, indent, depth);
    (Value::Map(map), next)
}

fn read_map(lines: &[Line], from: usize, indent: usize, depth: usize) -> (Map, usize) {
    let mut map = Map::default();
    let mut i = from;
    while let Some(line) = lines.get(i) {
        if line.indent < indent || (line.indent == indent && is_item(&line.text)) {
            break;
        }
        i += 1;
        // Deeper than its place, or no `key:`: it is passed over.
        let Some((key, rest)) = (line.indent == indent).then(|| split_key(&line.text)).flatten() else { continue };
        let value = if !rest.is_empty() {
            let bytes = rest.as_bytes();
            let below = matches!(bytes[0], b'|' | b'>')
                && (bytes.len() == 1 || (bytes.len() == 2 && matches!(bytes[1], b'-' | b'+')));
            if below {
                let to = lines[i..].iter().position(|line| line.indent <= indent).map_or(lines.len(), |n| i + n);
                let parts: Vec<&str> = lines[i..to].iter().map(|line| line.text.as_str()).collect();
                i = to;
                Value::Text(parts.join(if bytes[0] == b'>' { " " } else { "\n" }))
            } else {
                read_scalar(&rest, 0)
            }
        } else {
            let next = lines.get(i).filter(|_| depth < DEPTH);
            match next {
                Some(next) if next.indent > indent || (next.indent == indent && is_item(&next.text)) => {
                    let (value, after) = read_node(lines, i, next.indent, depth + 1);
                    i = after;
                    value
                }
                _ => Value::Null,
            }
        };
        map.set(key, value);
    }
    (map, i)
}

fn read_list(lines: &[Line], from: usize, indent: usize, depth: usize) -> (Value, usize) {
    let mut list = Vec::new();
    let mut i = from;
    while let Some(line) = lines.get(i).filter(|line| line.indent == indent && is_item(&line.text)) {
        let rest = strip_comment(trim(line.text.get(2..).unwrap_or_default()));
        i += 1;
        let to = lines[i..].iter().position(|line| line.indent <= indent).map_or(lines.len(), |n| i + n);
        let deeper = &lines[i..to];
        i = to;
        list.push(if rest.is_empty() {
            match deeper.first().filter(|_| depth < DEPTH) {
                Some(first) => read_node(deeper, 0, first.indent, depth + 1).0,
                None => Value::Null,
            }
        } else if depth < DEPTH && split_key(rest).is_some() {
            // `- key: value`, with any deeper lines as more keys beside it.
            let mut item = vec![Line { indent: 0, text: rest.to_string() }];
            item.extend(
                deeper.iter().map(|l| Line { indent: l.indent.saturating_sub(indent + 2), text: l.text.clone() }),
            );
            Value::Map(read_map(&item, 0, 0, depth + 1).0)
        } else {
            read_scalar(rest, 0)
        });
    }
    (Value::List(list), i)
}

/// Goes over a text outside of quotes: `each` gets the place and the character, and
/// ends it by saying so.
fn outside_quotes(text: &str, mut each: impl FnMut(usize, u8) -> bool) {
    let bytes = text.as_bytes();
    let mut quote = None;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        match quote {
            Some(open) => {
                if c == b'\\' && open == b'"' {
                    i += 1;
                } else if c == open {
                    quote = None;
                }
            }
            None if matches!(c, b'"' | b'\'') => quote = Some(c),
            None if each(i, c) => return,
            None => {}
        }
        i += 1;
    }
}

fn step(depth: &mut usize, c: u8) {
    match c {
        b'[' | b'{' => *depth += 1,
        b']' | b'}' => *depth = depth.saturating_sub(1),
        _ => {}
    }
}

/// Without a ` # comment` at the end, but for one in quotes or brackets.
fn strip_comment(text: &str) -> &str {
    if text.starts_with('#') {
        return "";
    }
    let mut depth = 0;
    let mut end = None;
    outside_quotes(text, |i, c| {
        step(&mut depth, c);
        if c == b'#' && depth == 0 && matches!(text.as_bytes()[i - 1], b' ' | b'\t') {
            end = Some(i);
        }
        end.is_some()
    });
    end.map_or(text, |end| text[..end].trim_end_matches(is_space))
}

fn unquote(text: &str) -> String {
    let inside = |quote: char| (text.len() >= 2).then(|| text.strip_prefix(quote)?.strip_suffix(quote)).flatten();
    if let Some(inside) = inside('"') {
        let mut out = String::new();
        let mut chars = inside.chars().peekable();
        while let Some(c) = chars.next() {
            let read = match chars.peek().filter(|_| c == '\\') {
                Some('n') => '\n',
                Some('r') => '\r',
                Some('t') => '\t',
                Some(c @ ('"' | '\\')) => *c,
                _ => {
                    out.push(c);
                    continue;
                }
            };
            chars.next();
            out.push(read);
        }
        return out;
    }
    inside('\'').map_or_else(|| text.to_string(), |inside| inside.replace("''", "'"))
}

/// `a, b, [c, d]` at its outer commas.
fn split_inline(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut depth, mut start) = (0, 0);
    outside_quotes(text, |i, c| {
        step(&mut depth, c);
        if c == b',' && depth == 0 {
            parts.push(&text[start..i]);
            start = i + 1;
        }
        false
    });
    parts.push(&text[start..]);
    parts.into_iter().map(trim).filter(|part| !part.is_empty()).collect()
}

/// `key: rest`, where a space or nothing follows the colon.
fn split_key(text: &str) -> Option<(String, String)> {
    let mut colon = None;
    outside_quotes(text, |i, c| {
        if c == b':' && starts_or_ends(&text[i + 1..], is_gap) {
            colon = Some(i);
        }
        colon.is_some()
    });
    let colon = colon?;
    let key = unquote(trim(&text[..colon]));
    (!key.is_empty()).then(|| (key, strip_comment(trim(&text[colon + 1..])).to_string()))
}

fn read_scalar(text: &str, depth: usize) -> Value {
    let text = trim(text);
    if text.is_empty() || text == "~" || text.eq_ignore_ascii_case("null") {
        return Value::Null;
    }
    for truth in [true, false] {
        if text.eq_ignore_ascii_case(&truth.to_string()) {
            return Value::Bool(truth);
        }
    }
    let within =
        |open: char, close: char| (text.len() >= 2).then(|| text.strip_prefix(open)?.strip_suffix(close)).flatten();
    if within('"', '"').is_some() || within('\'', '\'').is_some() {
        return Value::Text(unquote(text));
    }
    let brackets = within('[', ']').or_else(|| within('{', '}'));
    if let Some(inside) = brackets {
        if depth == BRACKETS {
            return Value::Null;
        }
        let parts = split_inline(inside);
        if text.starts_with('[') {
            return Value::List(parts.into_iter().map(|part| read_scalar(part, depth + 1)).collect());
        }
        let mut map = Map::default();
        for part in parts {
            match split_key(part) {
                Some((key, rest)) => map.set(key, read_scalar(&rest, depth + 1)),
                None => map.set(unquote(part), Value::Null),
            }
        }
        return Value::Map(map);
    }
    match text.parse::<f64>() {
        Ok(number) if is_number(text) && number.is_finite() => Value::Number(number),
        _ => Value::Text(text.to_string()),
    }
}

/// A number as JSON writes it: `007` and `.5` are text.
fn is_number(text: &str) -> bool {
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let text = text.strip_prefix('-').unwrap_or(text);
    let whole = digits(text);
    if whole == 0 || (whole > 1 && text.starts_with('0')) {
        return false;
    }
    let mut rest = &text[whole..];
    if let Some(after) = rest.strip_prefix('.') {
        let part = digits(after);
        if part == 0 {
            return false;
        }
        rest = &after[part..];
    }
    let Some(power) = rest.strip_prefix(['e', 'E']) else { return rest.is_empty() };
    let power = power.strip_prefix(['+', '-']).unwrap_or(power);
    !power.is_empty() && digits(power) == power.len()
}

/* ---- values as YAML ---- */

/// Characters YAML does not allow in a file, in any spelling the reader knows.
fn is_unprintable(c: char) -> bool {
    matches!(c, '\0'..='\x08' | '\x0b' | '\x0c' | '\x0e'..='\x1f' | '\x7f')
}

/// Whether a text means something other than itself without quotes. In doubt it does:
/// a text in quotes always reads back as itself.
fn needs_quotes(text: &str) -> bool {
    let Some(first) = text.chars().next() else { return true };
    let rest = &text[first.len_utf8()..];
    let pair = |a: char, b: char| (matches!(a, ':' | '#') && is_space(b)) || (is_space(a) && b == '#');
    is_space(first)
        || ">|*&!%@`'\"[{]},#-".contains(first)
        || (first == '?' && starts_or_ends(rest, is_space))
        || text.chars().zip(text.chars().skip(1)).any(|(a, b)| pair(a, b))
        || text.ends_with(':')
        || text.ends_with(is_space)
        || text.contains(['\t', '\r', '\n'])
        || is_not_text(text)
}

/// Text that some reader of YAML takes for a number, a truth or nothing.
fn is_not_text(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    if matches!(text.as_str(), "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "~" | ".nan") {
        return true;
    }
    let all = |text: &str, good: fn(&u8) -> bool| !text.is_empty() && text.bytes().all(|b| good(&b));
    if text.strip_prefix("0x").is_some_and(|hex| all(hex, u8::is_ascii_hexdigit))
        || text.strip_prefix("0o").is_some_and(|octal| all(octal, |b| matches!(b, b'0'..=b'7')))
    {
        return true;
    }
    let text = text.strip_prefix(['+', '-']).unwrap_or(&text);
    if text == ".inf" {
        return true;
    }
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let rest = match text.strip_prefix('.') {
        Some(after) if digits(after) > 0 => &after[digits(after)..],
        Some(_) => return false,
        None if digits(text) == 0 => return false,
        None => {
            let rest = text.trim_start_matches(|c: char| c.is_ascii_digit() || c == '_');
            rest.strip_prefix('.').map_or(rest, |after| &after[digits(after)..])
        }
    };
    let Some(power) = rest.strip_prefix('e') else { return rest.is_empty() };
    all(power.strip_prefix(['+', '-']).unwrap_or(power), u8::is_ascii_digit)
}

fn quoted(text: &str) -> String {
    // Single quotes need no escapes. Only double ones can hold a line break.
    if text.contains(['"', '\\']) && !text.contains(['\t', '\r', '\n']) {
        return format!("'{}'", text.replace('\'', "''"));
    }
    let escaped = text.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{}\"", escaped.replace('\n', "\\n").replace('\r', "\\r").replace('\t', "\\t"))
}

/// Where a value is written, which decides what it may hold without quotes.
#[derive(Clone, Copy, PartialEq)]
enum Where {
    Alone,
    /// Inside `[a, b]`.
    InBrackets,
    /// Followed by a comment on the same line.
    BeforeComment,
}

/// A text, quoted when it would not read back as itself.
fn scalar(text: &str, at: Where) -> String {
    let unclear = match at {
        Where::Alone => false,
        Where::InBrackets => text.contains([',', '[', ']', '{', '}', '"', '\'']),
        Where::BeforeComment => text.contains(['"', '\'', '[', ']', '{', '}']),
    };
    if unclear || needs_quotes(text) { quoted(text) } else { text.to_string() }
}

/// The lines of a new property, without their ends. `None` when a value has no
/// spelling. `key` is a plain word.
pub(crate) fn entry(key: &str, value: New<'_>) -> Option<Vec<String>> {
    let is_text = |text: &str| !text.contains(is_unprintable);
    Some(match value {
        New::Text(text) => vec![is_text(text).then(|| format!("{key}: {}", scalar(text, Where::Alone)))?],
        New::List([]) => vec![format!("{key}: []")],
        New::List(items) if items.iter().all(|item| is_text(item)) => {
            let items = items.iter().map(|item| format!("  - {}", scalar(item, Where::Alone)));
            std::iter::once(format!("{key}:")).chain(items).collect()
        }
        New::List(_) => return None,
    })
}

/* ---- the block, line by line ---- */

struct Block<'a> {
    /// Everything up to the first line of the block, a byte order mark included.
    open: &'a str,
    /// The lines between the fences, each with its line end.
    lines: Vec<&'a str>,
    /// The closing fence and everything after it.
    rest: &'a str,
    body: &'a str,
    values: Map,
}

fn block(source: &str) -> Option<Block<'_>> {
    let at = fences(source)?;
    let inside = &source[at.start..at.end];
    Some(Block {
        open: &source[..at.start],
        lines: inside.split_inclusive('\n').collect(),
        rest: &source[at.end..],
        body: &source[at.body..],
        values: read_yaml(inside),
    })
}

struct Key {
    key: String,
    /// Where the value begins: right after the colon.
    value_at: usize,
}

/// The key a text starts with, when it is `key:` followed by a space or nothing.
fn match_key(text: &str) -> Option<Key> {
    let is_colon = |rest: &str| rest.strip_prefix(':').is_some_and(|rest| starts_or_ends(rest, is_gap));
    if text.starts_with(['"', '\'']) {
        let (open, end, _) = consume(text, 0, Vec::new());
        let rest = text[end..].trim_start_matches(is_gap);
        if !open.is_empty() || !is_colon(rest) {
            return None;
        }
        let written = &text[..end];
        let key = read_yaml(&format!("{written}: 0")).0.into_iter().next().map(|(key, _)| key);
        return Some(Key { key: key.unwrap_or_else(|| written.to_string()), value_at: text.len() - rest.len() + 1 });
    }
    let first = text.chars().next()?;
    if is_space(first)
        || ",[]{}#&*!|>%@`".contains(first)
        || (matches!(first, '-' | '?' | ':') && starts_or_ends(&text[1..], is_space))
    {
        return None;
    }
    let colon = text.match_indices(':').map(|(at, _)| at).find(|at| is_colon(&text[*at..]))?;
    let key = text[..colon].trim_end_matches(is_space);
    let commented = key.chars().zip(key.chars().skip(1)).any(|(a, b)| is_space(a) && b == '#');
    (!key.contains('\t') && !commented).then(|| Key { key: key.to_string(), value_at: colon + 1 })
}

/// Reads on through quotes and brackets until the last one is closed: what is still
/// open then, where it stopped, and whether it met an anchor, an alias or a tag.
///
/// `open` holds what was open before. Stops at a comment, and at the end of the text.
fn consume(text: &str, from: usize, mut open: Vec<char>) -> (Vec<char>, usize, bool) {
    let mut anchored = false;
    // Quotes only mean something where a value may begin: `[it's, "b"]`.
    let mut begins = true;
    let mut before = text[..from].chars().next_back();
    let mut chars = text[from..].char_indices().map(|(at, c)| (from + at, c)).peekable();
    while let Some((i, c)) = chars.next() {
        let last = before.replace(c);
        let top = open.last().copied();
        if let Some(quote @ ('"' | '\'')) = top {
            if (quote == '"' && c == '\\') || (c == '\'' && quote == c && chars.peek().is_some_and(|next| next.1 == c))
            {
                before = chars.next().map(|next| next.1);
            } else if c == quote {
                open.pop();
                begins = false;
            }
        } else if c == '#' && last.is_none_or(is_space) {
            return (open, i, anchored);
        } else if matches!(c, '[' | '{') || (begins && matches!(c, '"' | '\'')) {
            open.push(c);
            begins = true;
            continue;
        } else if matches!(c, ']' | '}') {
            // The wrong bracket is left open, which refuses the block.
            if top == Some(if c == ']' { '[' } else { '{' }) {
                open.pop();
            }
        } else {
            anchored |= begins && matches!(c, '&' | '*' | '!');
            begins = matches!(c, ',' | ':') || (begins && is_space(c));
        }
        if open.is_empty() {
            return (open, i + c.len_utf8(), anchored);
        }
    }
    (open, text.len(), anchored)
}

/// Where a value is: on the line of the key, in `- item` lines, in a text under `|`
/// or `>`, in other lines below, or begun on the line of the key and ended on
/// another.
#[derive(Clone, Copy, PartialEq)]
enum Style {
    Line,
    List,
    Text,
    Below,
    Several,
}

struct Entry {
    key: String,
    value_at: usize,
    /// The line of the key, and the one after the last that belongs to it.
    start: usize,
    end: usize,
    style: Style,
    /// Uses `&`, `*` or `!`, so its meaning may lie elsewhere, or be used there.
    anchored: bool,
}

/// The entries of a block, or `None` when it is not plain `key: value` lines.
fn entries(lines: &[&str]) -> Option<Vec<Entry>> {
    let mut found: Vec<Entry> = Vec::new();
    let mut blanks_kept = false;
    for (i, line) in lines.iter().enumerate() {
        let text = without_ending(line);
        // A line end of an old Mac: YAML sees two lines where the reader sees one.
        if text.contains('\r') {
            return None;
        }
        let entry = found.last_mut();
        if is_blank(text) {
            if let Some(entry) = entry.filter(|entry| entry.end == i && blanks_kept) {
                entry.end = i + 1;
            }
            continue;
        }
        // In doubt it does: then a blank line stays that could have gone.
        blanks_kept = (blanks_kept && text.starts_with(is_gap)) || keeps_blanks(text);
        if text.starts_with(is_gap) {
            // A comment that is indented is about the value above, not the key below.
            if is_comment(text) {
                if let Some(entry) = entry {
                    entry.end = i + 1;
                }
                continue;
            }
            let entry = entry?;
            if entry.style == Style::Line {
                // The text left under a key that was made a comment: YAML reads it
                // while nothing follows, and gives up on the block once something does.
                let item = is_item(text.trim_start_matches(' '));
                let is_text = !item && match_key(trim(text)).is_none();
                if is_text && lines[entry.start + 1..i].iter().any(|one| one.starts_with('#')) {
                    return None;
                }
                entry.style = match (value_of(lines, entry).text.is_empty(), item) {
                    (false, _) => Style::Several,
                    (true, true) => Style::List,
                    (true, false) => Style::Below,
                };
            }
            entry.end = i + 1;
            continue;
        }
        if text.starts_with('#') {
            continue;
        }
        if is_item(text) {
            let entry = entry?;
            if entry.style == Style::Line && value_of(lines, entry).text.is_empty() {
                entry.style = Style::List;
            } else if entry.style != Style::List || !lines[entry.start..i].iter().any(|one| one.starts_with('-')) {
                return None;
            }
            entry.end = i + 1;
            continue;
        }
        if text.starts_with([']', '}'])
            && let Some(entry) = entry
            && !value_of(lines, entry).text.is_empty()
        {
            if entry.style == Style::Line {
                entry.style = Style::Several;
            }
            entry.end = i + 1;
            continue;
        }
        let Key { key, value_at } = match_key(text)?;
        let below = has_text_below(text[value_at..].trim_start_matches(is_space));
        let style = if below { Style::Text } else { Style::Line };
        found.push(Entry { key, value_at, start: i, end: i + 1, style, anchored: false });
    }
    found.iter_mut().all(|entry| is_whole(lines, entry)).then_some(found)
}

/// Whether every quote and bracket of an entry is closed inside it.
///
/// If one is not, the next `key:` line may be text of this value, and nobody can say
/// where the entry ends. Notes the anchors on the way.
fn is_whole(lines: &[&str], entry: &mut Entry) -> bool {
    let mut open: Vec<char> = Vec::new();
    // Lines indented more than this are text under a `|`.
    let mut text_under = None;
    let mut text_indent = 0;
    let mut ended = false;
    for (i, line) in lines.iter().enumerate().take(entry.end).skip(entry.start) {
        let text = without_ending(line);
        if is_blank(text) {
            continue;
        }
        let indent = text.len() - text.trim_start_matches(' ').len();
        if let Some(under) = text_under {
            if indent > under {
                if text_indent == 0 {
                    text_indent = indent;
                }
                // Indented less than the text, and more than its key: it is neither.
                if indent < text_indent {
                    return false;
                }
                continue;
            }
            text_under = None;
        }
        if text[indent..].starts_with('\t') {
            return false;
        }
        if open.is_empty() && is_comment(text) {
            continue;
        }
        // The value on the line of the key is over: this belongs to nothing.
        if ended {
            return false;
        }
        let begun_above = i != entry.start && !open.is_empty();
        let mut at = 0;
        if open.is_empty() {
            let mut parent = indent;
            at = if i == entry.start { entry.value_at } else { indent };
            if i != entry.start {
                while is_item(&text[at..]) {
                    parent = at;
                    at += 1;
                    at += text[at..].len() - text[at..].trim_start_matches(' ').len();
                }
                if let Some(key) = match_key(&text[at..]) {
                    parent = at;
                    at += key.value_at;
                }
            }
            at = text.len() - text[at..].trim_start_matches(is_gap).len();
            entry.anchored |= text[at..].starts_with(['&', '*', '!']);
            // `&name` and `!tag` stand before the value.
            while text[at..].starts_with(['&', '!']) {
                let after = text[at..].trim_start_matches(|c| !is_space(c));
                let value = after.trim_start_matches(is_gap);
                if value.len() == after.len() {
                    break;
                }
                at = text.len() - value.len();
            }
            let value = &text[at..];
            if has_text_below(value) {
                text_under = Some(parent);
                text_indent = 0;
                continue;
            }
            if value.starts_with([']', '}'])
                || value.strip_prefix(':').is_some_and(|rest| starts_or_ends(rest, is_space))
            {
                return false;
            }
            if !value.starts_with(['"', '\'', '[', '{']) {
                continue;
            }
        }
        let (still, end, anchored) = consume(text, at, open);
        open = still;
        entry.anchored |= anchored;
        if open.is_empty() {
            ended = entry.style == Style::Several;
            let rest = &text[end..];
            let closing = rest.trim_start_matches(is_gap).trim_start_matches([',', ']', '}']).is_empty();
            if begun_above && !closing && !is_tail(rest) {
                return false;
            }
        }
    }
    open.is_empty()
}

/* ---- one value ---- */

/// What stands after a colon or a dash: spaces, the value, and a comment.
struct Piece<'a> {
    lead: &'a str,
    text: &'a str,
    /// The spaces and the comment after the value.
    tail: &'a str,
    /// False when the reader would take it for something else than YAML does.
    clear: bool,
}

/// One value, read alone.
fn read_x(text: &str) -> Value {
    read_yaml(&format!("x: {text}")).get("x").cloned().unwrap_or(Value::Null)
}

fn piece_of(rest: &str) -> Piece<'_> {
    let from = rest.trim_start_matches(is_gap);
    if from.starts_with('#') {
        return Piece { lead: "", text: "", tail: rest, clear: true };
    }
    let mut clear = true;
    let mut end;
    if from.starts_with(['"', '\'', '[', '{']) {
        let (open, to, _) = consume(from, 0, Vec::new());
        end = to;
        // Not closed here: it goes on in the lines below, one that begins with # included.
        clear = open.is_empty() && is_tail(&from[end..]);
        if !clear {
            end = from.len();
        }
        // The reader knows no other escapes than these.
        if from.starts_with('"') {
            let mut chars = from[..end].chars();
            while let Some(c) = chars.next() {
                clear &= c != '\\' || matches!(chars.next(), Some('"' | '\\' | 'n' | 'r' | 't'));
            }
        }
    } else {
        let comment = from.as_bytes().windows(2).position(|two| matches!(two, b" #" | b"\t#"));
        end = from[..comment.unwrap_or(from.len())].trim_end_matches(is_gap).len();
    }
    let (text, tail) = from.split_at(end);
    if text.contains('\t') || (tail.contains('#') && read_x(text) != read_x(from)) {
        clear = false;
    }
    Piece { lead: &rest[..rest.len() - from.len()], text, tail, clear }
}

fn value_of<'a>(lines: &[&'a str], entry: &Entry) -> Piece<'a> {
    piece_of(&without_ending(lines[entry.start])[entry.value_at..])
}

struct Item<'a> {
    piece: Piece<'a>,
    /// The comments above it. Only for `- item` lines, as the next.
    above: String,
    indent: &'a str,
}

/// One item of a list, as the reader takes it.
fn item_value(text: &str) -> Option<Value> {
    match read_yaml(&format!("x:\n  - {text}")).get("x") {
        Some(Value::List(list)) if list.len() == 1 => list.first().cloned(),
        _ => None,
    }
}

/// The items between the brackets of `[a, b]`.
fn inline_items(text: &str) -> Vec<Item<'_>> {
    let mut items = Vec::new();
    // Not closed on this line, it may end in anything.
    let inside = text.get(1..text.len() - text.chars().next_back().map_or(0, char::len_utf8)).unwrap_or_default();
    let mut from = 0;
    while from < inside.len() {
        let part = &inside[from..];
        let start = part.len() - part.trim_start_matches(is_space).len();
        let part = &part[start..];
        let closed = if part.starts_with(['"', '\'', '[', '{']) { consume(part, 0, Vec::new()).1 } else { 0 };
        let end = part[closed..].find(',').map_or(part.len(), |at| closed + at);
        let piece = piece_of(&part[..end]);
        if !piece.text.is_empty() {
            items.push(Item { piece, above: String::new(), indent: "" });
        }
        from += start + end + 1;
    }
    items
}

/// The `- item` lines of an entry and the comments after the last, or `None` when an
/// item is more than one line.
fn list_items<'a>(lines: &[&'a str], entry: &Entry) -> Option<(Vec<Item<'a>>, String)> {
    let mut items: Vec<Item<'_>> = Vec::new();
    let mut above = String::new();
    for line in &lines[entry.start + 1..entry.end] {
        let text = without_ending(line);
        if is_blank(text) || is_comment(text) {
            above.push_str(line);
            continue;
        }
        let bare = text.trim_start_matches(' ');
        let indent = &text[..text.len() - bare.len()];
        if !is_item(bare) || items.first().is_some_and(|first| first.indent != indent) {
            return None;
        }
        let mut piece = piece_of(&bare[1..]);
        // What looks like a comment below it is its text.
        if has_text_below(piece.text) {
            return None;
        }
        // `- - a` is a list in a list, which the reader takes for text.
        if piece.text.strip_prefix(['-', '?']).is_some_and(|rest| rest.is_empty() || rest.starts_with(' ')) {
            piece.clear = false;
        }
        items.push(Item { piece, above: std::mem::take(&mut above), indent });
    }
    Some((items, above))
}

/// Why the value of an entry cannot be replaced, if it cannot.
fn obstacle(lines: &[&str], entry: &Entry) -> Option<&'static str> {
    if entry.anchored {
        return Some(UNSAFE);
    }
    if entry.style == Style::Text {
        return None;
    }
    let first = &lines[entry.start][entry.value_at..];
    // Most values: one line of plain text, with nothing to misread.
    if entry.style == Style::Line && !first.contains(['"', '\'', '[', ']', '{', '}', '#', '\t']) {
        return None;
    }
    let whole = format!("x:{first}{}", lines[entry.start + 1..entry.end].concat());
    let value = read_yaml(without_ending(&whole)).get("x").cloned().unwrap_or(Value::Null);
    // Text that begins on the next line is read as a map without keys.
    if entry.style == Style::Below && value == Value::Map(Map::default()) {
        return Some(LINES);
    }
    let has_levels = |value: &Value| matches!(value, Value::List(_) | Value::Map(_));
    let deep = match &value {
        Value::List(items) => items.iter().any(has_levels),
        value => has_levels(value),
    };
    if deep {
        return Some(LEVELS);
    }
    if matches!(entry.style, Style::Below | Style::Several) {
        return Some(LINES);
    }
    let piece = value_of(lines, entry);
    if !piece.clear {
        return Some(UNSAFE);
    }
    let mut items = Vec::new();
    if entry.style == Style::List {
        match list_items(lines, entry) {
            Some((found, _)) => items = found,
            None => return Some(LINES),
        }
    } else if piece.text.starts_with('[') {
        items = inline_items(piece.text);
        // Where the two disagree, the reader has read the list wrongly.
        let read: Option<Vec<Value>> = items.iter().map(|item| item_value(item.piece.text)).collect();
        if read.map(Value::List) != Some(value) {
            return Some(UNSAFE);
        }
    }
    items.iter().any(|item| !item.piece.clear).then_some(UNSAFE)
}

/* ---- changing one entry ---- */

/// The line of the key with another value on it; its spaces and comment stay.
fn key_line(lines: &[&str], entry: &Entry, write: impl FnOnce(Where) -> String) -> String {
    let line = lines[entry.start];
    let piece = value_of(lines, entry);
    let comment = if piece.tail.contains('#') { piece.tail } else { "" };
    let text = write(if comment.is_empty() { Where::Alone } else { Where::BeforeComment });
    let lead = match (text.is_empty(), piece.lead) {
        (true, _) => "",
        (false, "") => " ",
        (false, lead) => lead,
    };
    format!("{}{lead}{text}{comment}{}", &line[..entry.value_at], ending_of(line))
}

/// Which old item each wanted one is written over, and whether that has this very
/// value and so keeps its characters: the same one, else the one in its place.
fn match_items(items: &[Item<'_>], wanted: &[String]) -> Vec<Option<(usize, bool)>> {
    let has = |at: usize, want: &String| item_value(items[at].piece.text) == Some(Value::Text(want.clone()));
    let mut free = vec![true; items.len()];
    let mut found: Vec<Option<usize>> =
        wanted.iter().enumerate().map(|(i, want)| (i < items.len() && has(i, want)).then_some(i)).collect();
    found.iter().flatten().for_each(|at| free[*at] = false);
    for (i, want) in wanted.iter().enumerate() {
        if found[i].is_none()
            && let Some(at) = (0..items.len()).find(|at| free[*at] && has(*at, want))
        {
            free[at] = false;
            found[i] = Some(at);
        }
    }
    let over = |(i, at): (usize, Option<usize>)| match at {
        Some(at) => Some((at, true)),
        None => (i < items.len() && std::mem::take(&mut free[i])).then_some((i, false)),
    };
    found.into_iter().enumerate().map(over).collect()
}

/// The lines of an entry with another value.
fn changed(lines: &[&str], entry: &Entry, value: New<'_>) -> String {
    // Under a value of one line there are only comments.
    let under = if entry.style == Style::Line { lines[entry.start + 1..entry.end].concat() } else { String::new() };
    let wanted = match value {
        New::Text(text) => return key_line(lines, entry, |at| scalar(text, at)) + &under,
        New::List(wanted) => wanted,
    };
    let piece = value_of(lines, entry);
    let inline =
        if entry.style == Style::Line && piece.text.starts_with('[') { inline_items(piece.text) } else { Vec::new() };
    if !inline.is_empty() && !wanted.is_empty() {
        let inside = piece.text[1..piece.text.len() - 1].trim_start_matches(is_space);
        let open = &piece.text[..piece.text.len() - 1 - inside.len()];
        let bare = inside.trim_end_matches(is_space);
        let close = &piece.text[open.len() + bare.len()..];
        let comma = if inline.len() > 1 && !bare.contains(", ") { "," } else { ", " };
        let texts: Vec<String> = match_items(&inline, wanted)
            .into_iter()
            .zip(wanted)
            .map(|(over, want)| match over {
                Some((at, true)) => inline[at].piece.text.to_string(),
                _ => scalar(want, Where::InBrackets),
            })
            .collect();
        return key_line(lines, entry, |_| format!("{open}{}{close}", texts.join(comma))) + &under;
    }
    if wanted.is_empty() {
        return key_line(lines, entry, |_| "[]".into()) + &under;
    }
    let list = if entry.style == Style::List { list_items(lines, entry) } else { None };
    let (items, after) = list.unwrap_or_default();
    let ending = ending_of(lines[entry.start]);
    let mut out = key_line(lines, entry, |_| String::new());
    for (over, want) in match_items(&items, wanted).into_iter().zip(wanted) {
        let Some((at, kept)) = over else {
            let (indent, lead) = items.first().map_or(("  ", " "), |first| (first.indent, first.piece.lead));
            let lead = if lead.is_empty() { " " } else { lead };
            out += &format!("{indent}-{lead}{}{ending}", scalar(want, Where::Alone));
            continue;
        };
        let Item { piece, above, indent } = &items[at];
        out += &format!("{above}{indent}-");
        if kept {
            out += &format!("{}{}{}{ending}", piece.lead, piece.text, piece.tail);
            continue;
        }
        let lead = if piece.lead.is_empty() { " " } else { piece.lead };
        let (place, tail) =
            if piece.tail.contains('#') { (Where::BeforeComment, piece.tail) } else { (Where::Alone, "") };
        out += &format!("{lead}{}{tail}{ending}", scalar(want, place));
    }
    out + if entry.style == Style::Line { &under } else { &after }
}

/// The first line that goes when an entry is removed: that of its comments.
fn first_line_of(lines: &[&str], entry: &Entry, after: usize) -> usize {
    let mut from = entry.start;
    while from > after && lines[from - 1].starts_with('#') {
        from -= 1;
    }
    while from > after && is_blank(without_ending(lines[from - 1])) {
        from -= 1;
    }
    from
}

fn mark_of(source: &str) -> &str {
    if source.starts_with('\u{feff}') { "\u{feff}" } else { "" }
}

/// A note without its block, and without the blank line that followed it.
fn without_block(block: &Block<'_>) -> String {
    let body = block.body.strip_prefix('\r').filter(|rest| rest.starts_with('\n')).unwrap_or(block.body);
    let body = body.strip_prefix('\n').unwrap_or(body);
    // A body that begins with a line of its own would become the block.
    if fences(body).is_some() {
        return format!("{}{}", block.open, block.rest);
    }
    format!("{}{body}", mark_of(block.open))
}

/// A note that had no block, with one.
fn with_new_block(source: &str, yaml: &[String]) -> String {
    let mark = mark_of(source);
    let body = &source[mark.len()..];
    let ending = ending_of(body.split_inclusive('\n').next().unwrap_or_default());
    // A blank line after it, unless the body opens with one or there is no body.
    let gap = if body.is_empty() || body.starts_with('\n') || body.starts_with("\r\n") { "" } else { ending };
    let yaml: String = yaml.iter().map(|line| format!("{line}{ending}")).collect();
    format!("{mark}---{ending}{yaml}---{ending}{gap}{body}")
}

/// Whether `source` is the old block with only one entry changed. `was` says whether
/// the entry was there before; `value` is what it must hold now, `None` for gone.
fn proved(before: Option<&Block<'_>>, source: &str, key: &str, was: bool, value: Option<&Value>) -> bool {
    let Some(next) = block(source) else { return value.is_none() };
    let Some(after) = entries(&next.lines) else { return false };
    if before.is_some_and(|before| before.rest != next.rest) || value.is_some_and(|v| next.values.get(key) != Some(v)) {
        return false;
    }
    let others = |lines: &[&str], list: Vec<Entry>, without: bool| -> Vec<(String, String)> {
        let list = list.into_iter().filter(|one| !(without && one.key == key));
        list.map(|one| (lines[one.start..one.end].concat(), one.key)).collect()
    };
    let old = before.map(|before| others(&before.lines, entries(&before.lines).unwrap_or_default(), was));
    let old = old.unwrap_or_default();
    let values = |name: &str| before.is_some_and(|before| before.values.get(name) == next.values.get(name));
    old == others(&next.lines, after, value.is_some()) && old.iter().all(|(_, name)| values(name))
}

/// `source` with one property set, or taken out (`None`).
///
/// A property keeps its place, and a new one goes last. When it cannot be done safely
/// the answer is the sentence that says so. `key` is a plain word.
pub(crate) fn edit(source: &str, key: &str, value: Option<New<'_>>) -> Result<String, String> {
    write(source, key, value, false)
}

/// `source` without a property, but with the comments above it. They are about it as
/// a rule and go with it, but a claim is put below whatever a person wrote last.
pub(crate) fn take_out(source: &str, key: &str) -> Result<String, String> {
    write(source, key, None, true)
}

fn write(source: &str, key: &str, value: Option<New<'_>>, keeps_comments: bool) -> Result<String, String> {
    let block = block(source);
    let refuse = || UNSAFE.to_string();
    let all = match &block {
        Some(block) => entries(&block.lines).ok_or_else(refuse)?,
        None => Vec::new(),
    };
    let mut mine = all.iter().enumerate().filter(|(_, one)| one.key == key);
    let entry = mine.next();
    if mine.next().is_some() {
        return Err(format!("\"{key}\" is there twice. Edit the properties in the text of the note."));
    }

    let Some(new) = value else {
        let (Some(block), Some((nth, entry))) = (&block, entry) else { return Ok(source.to_string()) };
        if entry.anchored {
            return Err(refuse());
        }
        let after = nth.checked_sub(1).map_or(0, |before| all[before].end);
        let mut from = first_line_of(&block.lines, entry, after);
        if keeps_comments && block.lines[from..entry.start].iter().any(|line| line.starts_with('#')) {
            from = entry.start;
        }
        let mut left = block.lines[..from].to_vec();
        left.extend(&block.lines[entry.end..]);
        let next = if left.iter().all(|line| is_blank(without_ending(line))) {
            without_block(block)
        } else {
            format!("{}{}{}", block.open, left.concat(), block.rest)
        };
        return if proved(Some(block), &next, key, true, None) { Ok(next) } else { Err(refuse()) };
    };

    // What must be read back, checked first on the property alone.
    let alone = self::entry(key, new).ok_or_else(refuse)?;
    let wanted = new.value();
    if read_yaml(&alone.join("\n")).get(key) != Some(&wanted) {
        return Err(refuse());
    }
    let next = match (&block, entry) {
        (None, _) => with_new_block(source, &alone),
        (Some(block), None) => {
            let ending = ending_of(block.open);
            let lines: String = alone.iter().map(|line| format!("{line}{ending}")).collect();
            format!("{}{}{lines}{}", block.open, block.lines.concat(), block.rest)
        }
        (Some(block), Some((_, entry))) => {
            if block.values.get(key) == Some(&wanted) {
                return Ok(source.to_string());
            }
            if let Some(why) = obstacle(&block.lines, entry) {
                return Err(why.into());
            }
            let (above, below) = (block.lines[..entry.start].concat(), block.lines[entry.end..].concat());
            format!("{}{above}{}{below}{}", block.open, changed(&block.lines, entry, new), block.rest)
        }
    };
    if proved(block.as_ref(), &next, key, entry.is_some(), Some(&wanted)) { Ok(next) } else { Err(refuse()) }
}

#[cfg(test)]
mod tests {
    use serde_json::Value as Json;

    use super::*;

    /// The lines of a case, and its `key` with the line ends it asks for.
    fn text(case: &Json, key: &str) -> String {
        let lines: Vec<&str> = case[key].as_array().unwrap().iter().map(|line| line.as_str().unwrap()).collect();
        lines.join(if case["crlf"] == true { "\r\n" } else { "\n" })
    }

    fn list(value: &Json) -> Vec<String> {
        value.as_array().into_iter().flatten().map(|item| item.as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn a_property_changes_as_it_does_in_the_app() {
        let cases: Vec<Json> = serde_json::from_str(include_str!("../tests/tasks/properties.json")).unwrap();
        assert!(cases.len() > 100);
        for case in cases {
            let (before, key) = (text(&case, "text"), case["key"].as_str().unwrap());
            let items = list(&case["value"]);
            let value = match &case["value"] {
                Json::Null => None,
                Json::String(value) => Some(New::Text(value)),
                _ => Some(New::List(&items)),
            };
            let got = edit(&before, key, value);
            let want = match case["refused"].as_str() {
                Some(why) => Err(why.to_string()),
                None => Ok(text(&case, "want")),
            };
            assert_eq!(got, want, "{}", case["name"]);
        }
    }

    #[test]
    fn a_comment_above_can_stay() {
        let note = "---\na: 1\n\n# Ask Ann.\nclaim: x\n\nb: 2\n\nclaimed_by: y\n---\n";
        let without = take_out(note, "claim").unwrap();
        assert_eq!(without, "---\na: 1\n\n# Ask Ann.\n\nb: 2\n\nclaimed_by: y\n---\n");
        assert_eq!(take_out(&without, "claimed_by").unwrap(), "---\na: 1\n\n# Ask Ann.\n\nb: 2\n---\n");
        assert_eq!(take_out(&without, "claim").unwrap(), without);
    }

    #[test]
    fn a_value_is_read_as_the_app_reads_it() {
        let block = "a: 1\nb: 007\nc: Yes\nd: TRUE\ne: ~\nf: \"x\\ty\"\ng: 'it''s'\nh: {k: [1, a], l}\ni:\n  - n: 1\n    m: 2\n  -\n    x\nj: >\n  one\n  two\n";
        let map = read(&format!("---\n{block}---\n"));
        let text = |text: &str| Value::Text(text.into());
        assert_eq!(map.get("a"), Some(&Value::Number(1.0)));
        assert_eq!(map.get("b"), Some(&text("007")));
        assert_eq!(map.get("c"), Some(&text("Yes")));
        assert_eq!(map.get("d"), Some(&Value::Bool(true)));
        assert_eq!(map.get("e"), Some(&Value::Null));
        assert_eq!(map.get("f"), Some(&text("x\ty")));
        assert_eq!(map.get("g"), Some(&text("it's")));
        let inner =
            Map(vec![("l".into(), Value::Null), ("k".into(), Value::List(vec![Value::Number(1.0), text("a")]))]);
        assert_eq!(map.get("h"), Some(&Value::Map(inner)));
        let first = Map(vec![("n".into(), Value::Number(1.0)), ("m".into(), Value::Number(2.0))]);
        assert_eq!(map.get("i"), Some(&Value::List(vec![Value::Map(first), Value::Map(Map::default())])));
        assert_eq!(map.get("j"), Some(&text("one two")));
    }

    #[test]
    fn a_line_of_nothing_but_brackets_ends_nothing() {
        let note = format!("---\na: {}{}\nowner: x\n---\n", "[".repeat(100_000), "]".repeat(100_000));
        assert_eq!(read(&note).get("owner"), Some(&Value::Text("x".into())));
        let _ = edit(&note, "owner", Some(New::Text("y")));
        let _ = edit(&note, "a", Some(New::Text("y")));
    }
}
