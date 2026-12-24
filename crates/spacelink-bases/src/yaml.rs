//! YAML as the app reads it: one document, by the core rules of YAML 1.2.
//!
//! The parser gives one event after the other, and what is asked of a file is
//! asked while they come in: no file, however it is made, takes more than its
//! own size some times over. A syntax error counts before all that, wherever it
//! is, as it does in the app.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use saphyr_parser::{Event, Marker, Parser, ScalarStyle, ScanError, Tag};

use crate::value::{Text, Value, number_text};

/// Levels of any kind. A real base has about eight.
const MAX_LEVELS: usize = 100;
/// How often something may be repeated by its anchor, counted with what is repeated inside it.
const MAX_REPEATS: u64 = 100;
/// What all the repeats together may stand for: names, texts, lists.
const MAX_REPEATED: usize = 100_000;

/// Why a file cannot be read, and the line, from 1.
#[derive(Debug, Clone)]
pub(crate) struct Unread {
    pub line: usize,
    pub message: String,
}

impl Unread {
    pub(crate) fn new(line: usize, message: impl Into<String>) -> Unread {
        Unread { line, message: message.into() }
    }
}

/// Something in a file, and the line where it stands.
#[derive(Debug, Clone)]
pub(crate) struct Node {
    pub line: usize,
    /// It stands elsewhere and is only repeated here.
    pub repeated: bool,
    pub what: What,
}

#[derive(Debug, Clone)]
pub(crate) enum What {
    /// Nothing, yes or no, a number or a text.
    Plain(Value),
    List(Arc<Vec<Node>>),
    Names(Arc<Vec<(Text, Node)>>),
}

impl Node {
    /// What is in it without the lines.
    pub(crate) fn value(&self) -> Value {
        match &self.what {
            What::Plain(value) => value.clone(),
            What::List(items) => items.iter().map(Node::value).collect::<Vec<_>>().into(),
            What::Names(entries) => {
                Value::Object(entries.iter().map(|(name, item)| (name.clone(), item.value())).collect())
            }
        }
    }
}

/// What an anchor stands for, and how often it was used.
struct Anchor {
    /// Nothing as long as it is being read: then it would stand in itself.
    node: Option<Node>,
    used: u64,
    /// The most that something inside it is repeated.
    inside: u64,
    size: usize,
}

/// A list or names that are being read.
struct Open {
    line: usize,
    anchor: usize,
    items: Items,
    inside: u64,
    size: usize,
}

enum Items {
    List(Vec<Node>),
    /// With the name whose value comes next.
    Names(Vec<(Text, Node)>, HashSet<Text>, Option<Text>),
}

#[derive(Default)]
struct Reader {
    open: Vec<Open>,
    anchors: HashMap<usize, Anchor>,
    root: Option<Node>,
    /// The first thing that is wrong beside the syntax. From then on nothing is kept.
    wrong: Option<Unread>,
    /// The same for what is repeated, which counts after everything else.
    wrong_repeat: Option<Unread>,
    repeated: usize,
    level: usize,
}

/// What a text of YAML says; nothing at all for an empty one.
pub(crate) fn read(text: &str) -> Result<Option<Node>, Unread> {
    let mut reader = Reader::default();
    let mut documents = 0;
    let mut parser = Parser::new_from_str(text);
    while let Some(next) = parser.next_event() {
        let (event, span) = match next {
            Ok(found) => found,
            Err(error) => {
                reader.stopped(&error)?;
                break;
            }
        };
        let line = span.start.line();
        match event {
            Event::DocumentStart(_) => {
                documents += 1;
                if documents > 1 {
                    let message = "This is not YAML that can be read: there is more than one document in it.";
                    return Err(Unread::new(line, message));
                }
            }
            Event::Scalar(text, style, anchor, tag) => {
                // The parser writes `~` for what is not there.
                let missing = style == ScalarStyle::Plain && span.start.index() == span.end.index();
                let value = plain(if missing { "" } else { &text }, style, tag.as_deref());
                reader.add(What::Plain(value), line, anchor, 1, 1);
            }
            Event::Alias(anchor) => reader.repeat(anchor, line),
            Event::SequenceStart(anchor, _) => reader.begin(Items::List(Vec::new()), line, anchor),
            Event::MappingStart(anchor, _) => {
                reader.begin(Items::Names(Vec::new(), HashSet::new(), None), line, anchor);
            }
            Event::SequenceEnd | Event::MappingEnd => reader.end(),
            _ => {}
        }
    }
    match reader.wrong.or(reader.wrong_repeat) {
        Some(wrong) => Err(wrong),
        None => Ok(reader.root),
    }
}

const REPEATS: &str = "This base repeats parts of itself in a way SpaceLink cannot read.";
const TOO_DEEP: &str = "This base has too many levels inside each other.";

impl Reader {
    /// The parser gave up. Two of its reasons are none in the syntax, and have a sentence of their own.
    fn stopped(&mut self, error: &ScanError) -> Result<(), Unread> {
        let marker: &Marker = error.marker();
        if error.info().contains("unknown anchor") {
            self.wrong_repeat.get_or_insert(Unread::new(1, REPEATS));
            return Ok(());
        }
        if error.info().contains("recursion limit") {
            self.wrong.get_or_insert(Unread::new(marker.line(), TOO_DEEP));
            return Ok(());
        }
        let why = error.info().trim_end_matches(['.', ':']);
        Err(Unread::new(marker.line(), format!("This is not YAML that can be read: {why}.")))
    }

    fn fail(&mut self, line: usize, message: impl Into<String>) {
        if self.wrong.is_none() {
            self.wrong = Some(Unread::new(line, message));
        }
        self.open.clear();
        self.anchors.clear();
    }

    /// Whether a name is what must come next.
    fn at_name(&self) -> bool {
        matches!(self.open.last(), Some(Open { items: Items::Names(_, _, None), .. }))
    }

    fn begin(&mut self, items: Items, line: usize, anchor: usize) {
        self.level += 1;
        if self.wrong.is_some() {
            return;
        }
        if self.at_name() {
            return self.fail(line, "A name in this base is not a text.");
        }
        // The first is not inside anything.
        if self.level - 1 > MAX_LEVELS {
            return self.fail(line, TOO_DEEP);
        }
        if anchor > 0 {
            self.anchors.insert(anchor, Anchor { node: None, used: 1, inside: 0, size: 0 });
        }
        self.open.push(Open { line, anchor, items, inside: 0, size: 1 });
    }

    fn end(&mut self) {
        self.level -= 1;
        let Some(done) = self.open.pop() else { return };
        let what = match done.items {
            // A file can hold 200,000 small ones: without the room that is left over in each.
            Items::List(mut items) => {
                items.shrink_to_fit();
                What::List(Arc::new(items))
            }
            Items::Names(mut entries, _, _) => {
                entries.shrink_to_fit();
                What::Names(Arc::new(entries))
            }
        };
        self.add(what, done.line, done.anchor, done.inside, done.size);
    }

    fn add(&mut self, what: What, line: usize, anchor: usize, inside: u64, size: usize) {
        if self.wrong.is_some() {
            return;
        }
        if self.at_name() {
            let What::Plain(value) = &what else { return };
            self.name(value, line);
        } else if self.level > MAX_LEVELS {
            // A plain value has one level more than the list that it is in.
            return self.fail(line, TOO_DEEP);
        } else {
            self.place(Node { line, repeated: false, what: what.clone() }, inside, size);
        }
        if anchor > 0 && self.wrong.is_none() {
            let node = Some(Node { line, repeated: false, what });
            let used = self.anchors.get(&anchor).map_or(1, |known| known.used);
            self.anchors.insert(anchor, Anchor { node, used, inside, size });
        }
    }

    fn name(&mut self, value: &Value, line: usize) {
        let (name, called) = name_of(value);
        if let Some(Open { items: Items::Names(_, names, next), .. }) = self.open.last_mut() {
            *next = Some(name);
            if !names.insert(called.clone()) {
                self.fail(line, format!("\"{called}\" is there twice."));
            }
        }
    }

    fn place(&mut self, node: Node, inside: u64, size: usize) {
        let Some(open) = self.open.last_mut() else {
            self.root = Some(node);
            return;
        };
        match &mut open.items {
            Items::List(items) => items.push(node),
            Items::Names(entries, _, next) => {
                if let Some(name) = next.take() {
                    entries.push((name, node));
                }
            }
        }
        open.inside = open.inside.max(inside);
        open.size += size;
    }

    fn repeat(&mut self, anchor: usize, line: usize) {
        if self.wrong.is_some() {
            return;
        }
        if self.at_name() {
            return self.fail(line, "A name in this base is not a text.");
        }
        let nothing = Node { line, repeated: true, what: What::Plain(Value::Null) };
        let known = self.anchors.get_mut(&anchor);
        let Some((anchor, node)) = known.and_then(|known| known.node.clone().map(|node| (known, node))) else {
            self.wrong_repeat.get_or_insert(Unread::new(1, REPEATS));
            return self.place(nothing, 0, 1);
        };
        anchor.used += 1;
        let inside = anchor.used.saturating_mul(anchor.inside.max(1));
        let size = anchor.size;
        self.repeated += size;
        if inside > MAX_REPEATS || self.repeated > MAX_REPEATED {
            self.wrong_repeat.get_or_insert(Unread::new(1, REPEATS));
            return self.place(nothing, 0, 1);
        }
        self.place(Node { line, repeated: true, ..node }, inside, size);
    }
}

/// A name as it is kept, and as it is looked for twice: nothing is the empty name, but called `null`.
fn name_of(value: &Value) -> (Text, Text) {
    let name = match value {
        Value::Null => return (Text::default(), "null".into()),
        Value::Bool(yes) => yes.to_string().into(),
        Value::Number(number) => number_text(*number).into(),
        Value::Text(text) => text.clone(),
        _ => Text::default(),
    };
    (name.clone(), name)
}

/// What a text stands for: only one without quotes can be anything else than a text.
fn plain(text: &str, style: ScalarStyle, tag: Option<&Tag>) -> Value {
    let known = [null, yes_or_no, number];
    let kinds: &[fn(&str) -> Option<Value>] = match tag {
        None if style == ScalarStyle::Plain => &known,
        None => &[],
        Some(tag) => match (tag.handle.as_str(), tag.suffix.as_str()) {
            ("tag:yaml.org,2002:", "null") => &known[..1],
            ("tag:yaml.org,2002:", "bool") => &known[1..2],
            ("tag:yaml.org,2002:", "int") => &[whole_number],
            ("tag:yaml.org,2002:", "float") => &[broken_number],
            _ => &[],
        },
    };
    kinds.iter().find_map(|kind| kind(text)).unwrap_or_else(|| text.into())
}

fn null(text: &str) -> Option<Value> {
    matches!(text, "" | "~" | "null" | "Null" | "NULL").then_some(Value::Null)
}

fn yes_or_no(text: &str) -> Option<Value> {
    match text {
        "true" | "True" | "TRUE" => Some(Value::Bool(true)),
        "false" | "False" | "FALSE" => Some(Value::Bool(false)),
        _ => None,
    }
}

fn number(text: &str) -> Option<Value> {
    whole_number(text).or_else(|| broken_number(text))
}

fn whole_number(text: &str) -> Option<Value> {
    for (sign, base) in [("0o", 8), ("0x", 16)] {
        if let Some(digits) = text.strip_prefix(sign).filter(|digits| !digits.is_empty()) {
            let mut value = 0.0;
            for digit in digits.chars() {
                value = value * f64::from(base) + f64::from(digit.to_digit(base)?);
            }
            return Some(Value::Number(value));
        }
    }
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    let whole = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    if whole { text.parse().ok().map(Value::Number) } else { None }
}

fn broken_number(text: &str) -> Option<Value> {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    if matches!(digits, ".inf" | ".Inf" | ".INF") {
        return Some(Value::Number(if text.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY }));
    }
    if matches!(text, ".nan" | ".NaN" | ".NAN") {
        return Some(Value::Number(f64::NAN));
    }
    let shaped = digits.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && digits.contains(['.', 'e', 'E'])
        && digits.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'));
    if shaped { text.parse().ok().map(Value::Number) } else { None }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value as Json, json};

    use super::*;

    fn exactly(value: &Value) -> Json {
        match value {
            Value::Bool(yes) => json!(yes),
            Value::Number(number) if number.is_finite() => json!(number + 0.0),
            // What JSON has no word for.
            Value::Number(number) => json!(number_text(*number)),
            Value::Text(text) => json!(text.as_str()),
            Value::List(items) => items.iter().map(exactly).collect(),
            Value::Object(entries) => {
                let entries: Vec<Json> =
                    entries.iter().map(|(name, item)| json!([name.as_str(), exactly(item)])).collect();
                json!({ "object": entries })
            }
            _ => Json::Null,
        }
    }

    fn same(a: &Json, b: &Json) -> bool {
        match (a, b) {
            (Json::Number(a), Json::Number(b)) => a.as_f64() == b.as_f64(),
            (Json::Array(a), Json::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
            (Json::Object(a), Json::Object(b)) => {
                a.len() == b.len() && a.iter().all(|(n, a)| b.get(n).is_some_and(|b| same(a, b)))
            }
            _ => a == b,
        }
    }

    /// Read by one and not by the other, or not in the same way. Nobody writes these on purpose.
    const APART: [&str; 5] = [
        // The app has a list without an end then, and can do nothing with it either.
        "an alias that stands in itself",
        // The app goes by the older version when a file asks for it: `yes` is true there.
        "a directive of the older version",
        "a mark inside",
        "a zero",
        // The end of a line on computers of before 2001.
        "an old line end",
    ];

    /// `src/core/bases/queryCases.test.ts` tells where `yaml.json` comes from.
    #[test]
    fn reads_what_the_app_reads() {
        // Another file can be given, for a longer run.
        let cases = match std::env::var("BASES_YAML") {
            Ok(path) => std::fs::read_to_string(path).unwrap(),
            Err(_) => include_str!("../tests/yaml.json").to_string(),
        };
        let cases: Vec<Json> = serde_json::from_str(&cases).unwrap();
        let mut wrong = Vec::new();
        for case in cases.iter().filter(|case| !APART.iter().any(|name| case["name"] == *name)) {
            let text = case["text"].as_str().unwrap();
            let found = read(text.strip_prefix('\u{feff}').unwrap_or(text));
            let found = found.map(|root| root.map_or(Json::Null, |root| exactly(&root.value())));
            match (&found, case.get("raw")) {
                (Ok(found), Some(raw)) if same(found, raw) => {}
                (Err(_), None) => {}
                // Read by the library, and refused by the app afterwards.
                (Err(_), Some(_)) if case["base"]["ok"] == json!(false) => {}
                (_, raw) => wrong.push(format!("{} {text:?}\n  gives {found:?}\n  not   {raw:?}", case["name"])),
            }
        }
        assert!(wrong.is_empty(), "{} of {} are wrong:\n{}", wrong.len(), cases.len(), wrong.join("\n"));
    }
}
