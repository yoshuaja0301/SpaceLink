//! The other names of a note, from the properties at its top. The reader is that
//! of the app (`src/core/markdown/parse.ts`): a name it does not see leads nowhere
//! there either. The same one, with writing, is in
//! `crates/spacelink-memory/src/front.rs`.

/// What a property holds.
#[derive(Debug, Clone, PartialEq)]
enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Value>),
    Map(Map),
}

/// Properties by name; of two with one name the last counts.
#[derive(Debug, Clone, Default, PartialEq)]
struct Map(Vec<(String, Value)>);

impl Map {
    fn get(&self, key: &str) -> Option<&Value> {
        self.0.iter().find(|(known, _)| known == key).map(|(_, value)| value)
    }

    fn set(&mut self, key: String, value: Value) {
        match self.0.iter_mut().find(|(known, _)| *known == key) {
            Some((_, there)) => *there = value,
            None => self.0.push((key, value)),
        }
    }
}

/// What is read at the top of a note.
#[derive(Debug, Default)]
pub(crate) struct Front {
    /// `aliases`, or else `alias`.
    pub(crate) aliases: Vec<String>,
    /// The names of the properties.
    pub(crate) names: Vec<String>,
}

pub(crate) fn read(source: &str) -> Front {
    let Some(at) = fences(source) else { return Front::default() };
    let map = read_yaml(&source[at.start..at.end]);
    let mut aliases = Vec::new();
    if let Some(value) = map.get("aliases").or_else(|| map.get("alias")) {
        aliases_in(value, 0, &mut aliases);
    }
    Front { aliases, names: map.0.into_iter().map(|(name, _)| name).collect() }
}

fn aliases_in(value: &Value, depth: usize, out: &mut Vec<String>) {
    match value {
        Value::Text(text) if depth == 0 => out.extend(text.split(',').map(|part| trim(part).to_string())),
        Value::Text(text) => out.push(trim(text).to_string()),
        Value::Number(number) => out.push(number.to_string()),
        Value::Bool(yes) => out.push(yes.to_string()),
        Value::List(items) if depth < DEPTH => items.iter().for_each(|item| aliases_in(item, depth + 1, out)),
        _ => {}
    }
}

/// The lines between the `---`, and where the text below them begins.
pub(crate) fn split(source: &str) -> (std::ops::Range<usize>, usize) {
    fences(source).map_or((0..0, 0), |at| (at.start..at.end, at.body))
}

/* ---- characters ---- */

/// What JavaScript takes for white space, with the byte order mark and without U+0085.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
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

/// `- item`, or a dash alone.
fn is_item(text: &str) -> bool {
    text.strip_prefix('-').is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_other_names_of_a_note() {
        for (text, names) in [
            ("---\naliases: [One, \"Two, too\", 3]\n---\n", vec!["One", "Two, too", "3"]),
            ("\u{feff}---\r\nalias: One, Two\r\n---\r\ntext", vec!["One", "Two"]),
            ("---\naliases:\n  - One\n  - 'It''s'\n---\n", vec!["One", "It's"]),
            ("---\naliases: One\n", vec![]),
            ("text\n---\naliases: One\n---\n", vec![]),
        ] {
            assert_eq!(read(text).aliases, names, "{text}");
        }
    }
}
