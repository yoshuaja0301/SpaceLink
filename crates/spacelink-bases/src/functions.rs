//! The functions and fields of the language, each by its name and by the kind of
//! value it is asked of.

use std::collections::HashSet;

use crate::dates::{DAY, LAST_MOMENT, MONTH, Shown, YEAR, format_date, read_duration, relative, start_of_day};
use crate::eval::{Answer, Context, Fault, Scope, checked, not_for};
use crate::facts::Facts;
use crate::lex::is_letter;
use crate::parse::Tree;
use crate::paths;
use crate::regexp::{Match, Part, Pattern};
use crate::value::{
    Date, Kind, Link, List, MAX_LIST, MAX_TEXT, Text, Value, compare_values, finite, is_address, is_space, js_round,
    read_link, sort_by, trim, units_of, with_commas,
};

/// Names, what they are here, and the fewest values they need. More than they know are not looked at.
macro_rules! table {
    ($type:ident, $($name:literal $variant:ident $needs:literal),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub(crate) enum $type { $($variant),* }

        impl $type {
            pub(crate) const NAMES: &[&str] = &[$($name),*];

            pub(crate) fn named(name: &str) -> Option<($type, usize)> {
                match name {
                    $($name => Some(($type::$variant, $needs)),)*
                    _ => None,
                }
            }

            fn name(self) -> &'static str {
                match self {
                    $($type::$variant => $name),*
                }
            }
        }
    };
}

table! { Function,
    "date" Date 1,
    "duration" Duration 1,
    "escapeHTML" EscapeHtml 1,
    "file" File 1,
    "html" Html 1,
    "icon" Icon 1,
    "if" If 2,
    "image" Image 1,
    "link" Link 1,
    "list" List 1,
    "max" Max 1,
    "min" Min 1,
    "now" Now 0,
    "number" Number 1,
    "random" Random 0,
    "today" Today 0,
}

table! { Method,
    "isTruthy" IsTruthy 0,
    "isEmpty" IsEmpty 0,
    "toString" ToText 0,
    "isType" IsType 1,
    "contains" Contains 1,
    "containsAll" ContainsAll 1,
    "containsAny" ContainsAny 1,
    "startsWith" StartsWith 1,
    "endsWith" EndsWith 1,
    "lower" Lower 0,
    "trim" Trim 0,
    "title" Title 0,
    "reverse" Reverse 0,
    "slice" Slice 1,
    "replace" Replace 2,
    "repeat" Repeat 1,
    "split" Split 1,
    "abs" Abs 0,
    "ceil" Ceil 0,
    "floor" Floor 0,
    "round" Round 0,
    "toFixed" ToFixed 0,
    "date" Date 0,
    "format" Format 1,
    "time" Time 0,
    "relative" Relative 0,
    "filter" Filter 1,
    "map" Map 1,
    "reduce" Reduce 1,
    "flat" Flat 0,
    "join" Join 0,
    "sort" Sort 0,
    "unique" Unique 0,
    "sum" Sum 0,
    "mean" Mean 0,
    "min" Min 0,
    "max" Max 0,
    "asFile" AsFile 0,
    "linksTo" LinksTo 1,
    "asLink" AsLink 0,
    "hasLink" HasLink 1,
    "hasProperty" HasProperty 1,
    "hasTag" HasTag 1,
    "inFolder" InFolder 1,
    "keys" Keys 0,
    "values" Values 0,
    "matches" Matches 1,
}

impl Method {
    /// The kinds it works on; nothing for every kind.
    pub(crate) fn kinds(self) -> Option<&'static [Kind]> {
        use Method::*;
        Some(match self {
            IsTruthy | IsEmpty | ToText | IsType => return None,
            Contains | ContainsAll | ContainsAny | Reverse | Slice => &[Kind::String, Kind::List],
            StartsWith | EndsWith | Lower | Trim | Title | Replace | Repeat | Split => &[Kind::String],
            Abs | Ceil | Floor | Round | ToFixed => &[Kind::Number],
            Date | Format | Time | Relative => &[Kind::Date],
            Filter | Map | Reduce | Flat | Join | Sort | Unique | Sum | Mean | Min | Max => &[Kind::List],
            AsFile => &[Kind::Link, Kind::File],
            LinksTo => &[Kind::Link],
            AsLink | HasLink | HasProperty | HasTag | InFolder => &[Kind::File],
            Keys | Values => &[Kind::Object],
            Matches => &[Kind::Regexp],
        })
    }

    /// What it gives when it is asked of nothing. Without one, the values in its brackets are not even looked at.
    fn on_nothing(self) -> Option<Value> {
        use Method::*;
        match self {
            IsTruthy | Contains | ContainsAll | ContainsAny | StartsWith | EndsWith | LinksTo | HasLink
            | HasProperty | HasTag | InFolder | Matches => Some(Value::Bool(false)),
            IsEmpty => Some(Value::Bool(true)),
            ToText => Some(Value::from("")),
            IsType => None,
            _ => Some(Value::Null),
        }
    }
}

/* ---- small helpers ---- */

/// A text inside a sentence: not all of a long one.
fn quoted(text: &Text) -> String {
    if text.units() > 40 { format!("\"{}…\"", text.slice(0, 40)) } else { format!("\"{text}\"") }
}

fn number_arg(name: &str, value: Option<&Value>, otherwise: f64) -> Result<f64, Fault> {
    match value {
        None | Some(Value::Null) => Ok(otherwise),
        Some(Value::Number(number)) => Ok(number.trunc()),
        Some(other) => Err(Fault::said(format!("\"{name}\" needs a number, not {}.", other.kind().name()))),
    }
}

fn between(name: &str, value: f64, from: i32, to: i32) -> Result<i32, Fault> {
    if value < f64::from(from) || value > f64::from(to) {
        let to = with_commas(to.unsigned_abs() as usize);
        return Err(Fault::said(format!("\"{name}\" needs a number from {from} to {to}.")));
    }
    Ok(value as i32)
}

/// A place from the start, or from the end below zero, as `slice` counts them.
fn place(at: f64, length: usize) -> usize {
    let at = if at < 0.0 { (at + length as f64).max(0.0) } else { at };
    at.min(length as f64) as usize
}

/// Texts put together one by one, refused as soon as they are too long.
#[derive(Default)]
struct Pieces {
    text: String,
    units: usize,
}

impl Pieces {
    fn add(&mut self, part: &str) -> Result<(), Fault> {
        self.units += units_of(part);
        if self.units > MAX_TEXT {
            return Err(Fault::said("The text is too long."));
        }
        self.text.push_str(part);
        Ok(())
    }
}

/// 10 to the power of `digits`, to the last digit as the app has it. The browser
/// is a hair off for four of them, and it shows: `15000.round(-4)`.
fn power_of_ten(digits: i32) -> f64 {
    match digits {
        -20 => 1.000_000_000_000_000_1e-20,
        -17 => 9.999_999_999_999_999e-18,
        -5 => 0.000_009_999_999_999_999_999,
        -4 => 0.000_099_999_999_999_999_99,
        _ => format!("1e{digits}").parse().unwrap_or(1.0),
    }
}

fn round(number: f64, digits: i32) -> Value {
    let factor = power_of_ten(digits);
    match finite(js_round(number * factor) / factor) {
        // A number too large for that has no digits behind the point to lose.
        Value::Null => Value::Number(number),
        rounded => rounded,
    }
}

fn title(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut first = true;
    for c in text.chars() {
        if first && is_letter(c) {
            out.extend(c.to_uppercase())
        } else {
            out.push(c)
        }
        first = is_space(c);
    }
    out
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// A whole text as a number, written in any way that JavaScript has for one with a point.
fn number_in(text: &str) -> Option<f64> {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    let shaped = digits.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && digits.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'));
    if shaped { text.parse().ok().filter(|number: &f64| number.is_finite()) } else { None }
}

/// `Number(text)` of JavaScript, where that is a number.
pub(crate) fn number_of(text: &str) -> Option<f64> {
    let text = trim(text);
    let base = match text.get(..2).map(str::to_ascii_lowercase).as_deref() {
        Some("0x") => 16,
        Some("0o") => 8,
        Some("0b") => 2,
        _ => return number_in(text),
    };
    let digits: Option<Vec<u32>> = text[2..].chars().map(|c| c.to_digit(base)).collect();
    let digits = digits.filter(|digits| !digits.is_empty())?;
    let number = digits.iter().fold(0.0, |number, digit| number * f64::from(base) + f64::from(*digit));
    Some(number).filter(|number| number.is_finite())
}

fn without_hash(tag: &str) -> String {
    tag.strip_prefix('#').unwrap_or(tag).to_lowercase()
}

fn date_at(at: i64) -> Value {
    Value::Date(Date { at, time: true })
}

fn link_to(target: Text) -> Value {
    Value::Link(Link { target, display: None })
}

/// The numbers, or the dates, among `values`; what is nothing is passed over.
fn extreme<'v>(
    context: &Context<'_>,
    name: &str,
    values: impl IntoIterator<Item = &'v Value>,
    largest: bool,
) -> Answer {
    let mut best = &Value::Null;
    for value in values {
        match (best, value) {
            (_, Value::Null) => {}
            (Value::Null, Value::Number(_) | Value::Date(_)) => best = value,
            (_, Value::Number(_) | Value::Date(_)) if best.kind() != value.kind() => {
                return Err(Fault::said(format!("\"{name}\" cannot compare a number and a date.")));
            }
            (_, Value::Number(_) | Value::Date(_)) => {
                let order = compare_values(value, best, context.world.moment.zone);
                if if largest { order.is_gt() } else { order.is_lt() } {
                    best = value;
                }
            }
            _ => return Err(Fault::said(format!("\"{name}\" needs numbers, not {}.", value.kind().name()))),
        }
    }
    Ok(best.clone())
}

/* ---- patterns ---- */

const MAX_SEARCHED: usize = 10_000;

/// A text as units, and back.
struct Searched<'t> {
    text: &'t Text,
    units: Vec<u16>,
}

impl Searched<'_> {
    fn of(text: &Text) -> Result<Searched<'_>, Fault> {
        if text.units() > MAX_SEARCHED {
            return Err(Fault::said("This text is too long to look for a pattern in it."));
        }
        Ok(Searched { text, units: text.encode_utf16().collect() })
    }

    fn part(&self, (from, to): Part) -> Text {
        if from >= to {
            return Text::default();
        }
        if self.text.is_ascii() {
            self.text.part(from, to)
        } else {
            String::from_utf16_lossy(&self.units[from..to]).into()
        }
    }
}

/// Where to look on after a match; after an empty one, not at the same place again.
fn after(found: &Match) -> usize {
    if found.end > found.start { found.end } else { found.end + 1 }
}

/// `$1`, `$<name>`, `$&` and `$$` in what comes instead of a match.
fn fill_in(out: &mut Vec<u16>, template: &str, units: &[u16], found: &Match, pattern: &Pattern) {
    let part = |out: &mut Vec<u16>, part: Option<Part>| {
        if let Some((from, to)) = part.filter(|(from, to)| from < to) {
            out.extend_from_slice(&units[from..to]);
        }
    };
    let group = |number: usize| found.groups.get(number).copied().flatten();
    let mut rest = template;
    while let Some(at) = rest.find('$') {
        // Ten thousand times `$&` can come to gigabytes, and is refused anyway.
        if out.len() > MAX_TEXT {
            return;
        }
        out.extend(rest[..at].encode_utf16());
        rest = &rest[at + 1..];
        let digit = |at: usize| rest.as_bytes().get(at).filter(|b| b.is_ascii_digit()).map(|b| usize::from(b - b'0'));
        let is_group = |number: &usize| (1..=found.groups.len()).contains(number);
        let first = digit(0);
        let both = first.zip(digit(1)).map(|(first, second)| first * 10 + second);
        let used = if rest.starts_with('&') {
            part(out, Some((found.start, found.end)));
            1
        } else if let Some(number) = both.filter(is_group) {
            part(out, group(number - 1));
            2
        } else if let Some(number) = first.filter(is_group) {
            // `$12` with fewer groups is the first one and a 2.
            part(out, group(number - 1));
            1
        } else if let Some(end) = rest.find('>').filter(|_| pattern.has_names() && rest.starts_with('<')) {
            part(out, pattern.named(&rest[1..end]).and_then(group));
            end + 1
        } else {
            out.push(u16::from(b'$'));
            usize::from(rest.starts_with('$'))
        };
        rest = &rest[used..];
    }
    out.extend(rest.encode_utf16());
}

fn replace_pattern(context: &Context<'_>, text: &Text, pattern: &Pattern, by: &Text) -> Result<Text, Fault> {
    let units = &Searched::of(text)?.units;
    let mut search = pattern.on(units, |work| context.spend(work))?;
    // In units, as a pattern may take a character of two apart and leave both halves where they were.
    let mut out = Vec::new();
    let mut from = 0;
    let mut at = 0;
    while at <= units.len() && out.len() <= MAX_TEXT {
        let Some(found) = search.from(at)? else { break };
        context.spend(by.units() as f64 / 100.0)?;
        out.extend_from_slice(&units[from..found.start]);
        fill_in(&mut out, by, units, &found, pattern);
        from = found.end;
        at = after(&found);
        if !pattern.is_global() {
            break;
        }
    }
    out.extend_from_slice(&units[from..]);
    checked(String::from_utf16_lossy(&out).into())
}

fn split_pattern(context: &Context<'_>, text: &Text, pattern: &Pattern) -> Result<Vec<Value>, Fault> {
    let searched = Searched::of(text)?;
    let length = searched.units.len();
    let mut search = pattern.on(&searched.units, |work| context.spend(work))?;
    if length == 0 {
        return Ok(if search.from(0)?.is_some() { Vec::new() } else { vec![text.clone().into()] });
    }
    let mut items: Vec<Value> = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < length {
        let Some(found) = search.from(at)?.filter(|found| found.start < length) else { break };
        if found.end == from {
            at = found.start + 1;
            continue;
        }
        items.push(searched.part((from, found.start)).into());
        items.extend(found.groups.iter().map(|group| group.map_or(Value::Null, |part| searched.part(part).into())));
        if items.len() > MAX_LIST {
            break;
        }
        from = found.end;
        at = after(&found);
    }
    items.push(searched.part((from, length)).into());
    Ok(items)
}

/* ---- the functions ---- */

impl<'a> Context<'a> {
    fn limited(&self, items: Vec<Value>) -> Answer {
        if items.len() > MAX_LIST {
            return Err(Fault::said("The list is too long."));
        }
        self.spend(items.len() as f64 / 10.0)?;
        Ok(items.into())
    }

    /// Of a list as long as a note has it, only what a list may have.
    fn cut(&self, items: impl Iterator<Item = Value>) -> Answer {
        self.limited(items.take(MAX_LIST).collect())
    }

    /// The file a value names: a file, a link, or a path or name in a text.
    fn file_of(&self, value: &Value) -> Result<Option<usize>, Fault> {
        let target = match value {
            Value::Null => return Ok(None),
            Value::File(path) => return Ok(self.world.index(path)),
            Value::Link(link) => link.target.clone(),
            Value::Text(text) => read_link(text).map_or_else(|| text.clone(), |link| link.target),
            other => return Err(Fault::said(format!("A file cannot be made from {}.", other.kind().name()))),
        };
        Ok(self.leads_to(&target))
    }

    fn path_of(&self, file: Option<usize>) -> Value {
        file.map_or(Value::Null, |file| Value::File(self.world.files[file].path.as_str().into()))
    }

    /// Whether a file links to what `other` names. An unwritten note is known by its name only.
    fn links_to(&self, facts: &Facts, other: &Value) -> Result<bool, Fault> {
        if matches!(other, Value::Null) {
            return Ok(false);
        }
        // A file shown inside another is linked to as well: it is among that one's backlinks.
        let links = || facts.links.iter().chain(&facts.embeds);
        self.spend((facts.links.len() + facts.embeds.len()) as f64 / 10.0)?;
        if let Some(file) = self.file_of(other)? {
            let path = &self.world.files[file].path;
            if links().any(|link| link == path) {
                return Ok(true);
            }
            for link in links() {
                self.world.look()?;
                if self.leads_to(link) == Some(file) {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        let target = match other {
            Value::Link(link) => link.target.clone(),
            Value::Text(text) => read_link(text).map_or_else(|| text.clone(), |link| link.target),
            _ => return Ok(false),
        };
        Ok(target.units() > 0 && links().any(|link| *link == *target))
    }

    /* ---- fields: `x.length`, `due.year` ---- */

    /// What is known of a file by one name, or nothing when there is no such field.
    pub(crate) fn file_field(&self, facts: &'a Facts, name: &str) -> Option<Answer> {
        let path = || Text::from(facts.path.as_str());
        let links = |targets: &[String]| self.cut(targets.iter().map(|target| link_to(target.as_str().into())));
        Some(Ok(match name {
            "file" => Value::File(path()),
            "name" => paths::base_name(&facts.path).into(),
            "basename" => paths::stem(&facts.path).into(),
            "path" => path().into(),
            "folder" => paths::dir_name(&facts.path).into(),
            "ext" => paths::extension(&facts.path).into(),
            "size" => Value::Number(facts.size as f64),
            "mtime" => date_at(facts.mtime),
            "ctime" => facts.ctime.map_or(Value::Null, date_at),
            "tags" => return Some(self.cut(facts.tags.iter().map(|tag| tag.as_str().into()))),
            "links" => return Some(links(&facts.links)),
            "embeds" => return Some(links(&facts.embeds)),
            "backlinks" => {
                let from =
                    self.world.index(&facts.path).map(|file| self.world.vault.backlinks(file)).unwrap_or_default();
                return Some(self.cut(from.into_iter().map(|file| self.path_of(Some(file)))));
            }
            "properties" => {
                let count = if let Value::Object(entries) = &facts.properties { entries.len() } else { 0 };
                return Some(self.spend(count as f64).map(|()| self.value_of(&facts.properties)));
            }
            _ => return None,
        }))
    }

    pub(crate) fn field(&self, value: &Value, name: &str) -> Answer {
        let length = |length: usize| Ok(if name == "length" { Value::Number(length as f64) } else { Value::Null });
        let found = match value {
            Value::Text(text) => return length(text.units()),
            Value::List(items) => return length(items.len()),
            Value::Object(entries) => return Ok(entries.get(name).cloned().unwrap_or_default()),
            Value::Link(link) if is_address(&link.target) => return length(link.target.units()),
            Value::Date(date) => self.date_field(*date, name),
            Value::Duration(duration) => {
                let (months, ms) = (duration.months, duration.ms);
                let by = |unit: f64| Some(duration.length() / unit);
                match name {
                    // A year is twelve months, whatever 365.2425 days divided by it come to.
                    "years" => Some(months / 12.0 + ms / YEAR),
                    "months" => Some(months + ms / MONTH),
                    "weeks" => by(7.0 * DAY),
                    "days" => by(DAY),
                    "hours" => by(3_600_000.0),
                    "minutes" => by(60_000.0),
                    "seconds" => by(1000.0),
                    "milliseconds" => by(1.0),
                    _ => None,
                }
            }
            Value::File(path) => match self.world.facts(path) {
                Some(facts) => match self.file_field(facts, name) {
                    Some(answer) => return answer,
                    None => None,
                },
                None if FILE_FIELDS.contains(&name) => return Ok(Value::Null),
                None => None,
            },
            _ => return Ok(Value::Null),
        };
        found.map(Value::Number).ok_or_else(|| {
            let kind = value.kind().name().replacen('a', "A", 1);
            Fault::said(format!("{kind} has no \"{name}\"."))
        })
    }

    fn date_field(&self, date: Date, name: &str) -> Option<f64> {
        let at = Shown::of(date.at, self.world.moment.zone);
        Some(match name {
            "year" => at.year,
            "month" => at.month + 1,
            "day" => at.day,
            "hour" => at.hour,
            "minute" => at.minute,
            "second" => at.second,
            "millisecond" => at.ms,
            _ => return None,
        } as f64)
    }

    /* ---- functions without a value in front ---- */

    pub(crate) fn call(&self, function: Function, args: &[Tree], scope: &Scope) -> Answer {
        if function == Function::If {
            return match args {
                [condition, yes, ..] if self.run(condition, scope)?.is_truthy() => self.run(yes, scope),
                [_, _, no, ..] => self.run(no, scope),
                _ => Ok(Value::Null),
            };
        }
        let values = self.run_all(args, scope)?;
        self.function(function, &values)
    }

    fn function(&self, function: Function, values: &[Value]) -> Answer {
        let moment = self.world.moment;
        match function {
            Function::Now => return Ok(date_at(self.world.now)),
            Function::Today => return Ok(Value::Date(start_of_day(self.world.now, moment.zone))),
            Function::Random => return Ok(Value::Number((moment.random)())),
            Function::Max | Function::Min => return extreme(self, function.name(), values, function == Function::Max),
            _ => {}
        }
        let value = values.first().unwrap_or(&Value::Null);
        match (function, value) {
            (Function::List, Value::List(_)) => return Ok(value.clone()),
            (Function::List, _) => return Ok(vec![value.clone()].into()),
            (_, Value::Null) => return Ok(Value::Null),
            _ => {}
        }
        Ok(match function {
            Function::Date => self.to_date(value)?,
            Function::Duration => to_duration(value)?,
            Function::Number => self.to_number(value)?,
            Function::EscapeHtml => Value::Text(checked(escape_html(&self.shown(value)?).into())?),
            Function::File => match value {
                Value::File(_) => value.clone(),
                other => self.path_of(self.file_of(other)?),
            },
            Function::Html => Value::Html(self.shown(value)?),
            Function::Icon => Value::Icon(self.shown(value)?),
            Function::Image => match value {
                Value::Image(_) => value.clone(),
                Value::File(path) => Value::Image(path.clone()),
                Value::Link(link) => Value::Image(link.target.clone()),
                other => {
                    let source = self.shown(other)?;
                    Value::Image(read_link(&source).map_or(source, |link| link.target))
                }
            },
            _ => self.to_link(value, values.get(1))?,
        })
    }

    fn to_date(&self, value: &Value) -> Answer {
        match value {
            Value::Date(_) => Ok(value.clone()),
            Value::Number(at) if at.abs() < LAST_MOMENT as f64 => Ok(date_at(*at as i64)),
            Value::Number(_) => Ok(Value::Null),
            Value::Text(text) => match self.date(trim(text)) {
                Some(date) => Ok(Value::Date(date)),
                None => Err(Fault::said(format!("{} is not a date.", quoted(text)))),
            },
            other => Err(Fault::said(format!("A date cannot be made from {}.", other.kind().name()))),
        }
    }

    fn to_number(&self, value: &Value) -> Answer {
        Ok(Value::Number(match value {
            Value::Number(number) => *number,
            Value::Bool(yes) => f64::from(*yes),
            Value::Date(date) => date.at as f64,
            Value::Duration(duration) => duration.length(),
            Value::Text(text) => match number_in(trim(text)) {
                Some(number) => number,
                None => return Err(Fault::said(format!("{} is not a number.", quoted(text)))),
            },
            other => return Err(Fault::said(format!("A number cannot be made from {}.", other.kind().name()))),
        }))
    }

    fn to_link(&self, value: &Value, display: Option<&Value>) -> Answer {
        let link = match value {
            Value::Link(link) => link.clone(),
            Value::File(path) => Link { target: path.clone(), display: None },
            other => match read_link(&self.shown(other)?) {
                Some(link) => link,
                None => Link { target: self.shown(other)?, display: None },
            },
        };
        if trim(&link.target).is_empty() {
            return Ok(Value::Null);
        }
        let text = match display {
            None | Some(Value::Icon(_)) => Text::default(),
            Some(display) => self.shown(display)?,
        };
        Ok(Value::Link(if text.is_empty() { link } else { Link { target: link.target, display: Some(text) } }))
    }

    /* ---- functions of a value ---- */

    pub(crate) fn method(&self, method: Method, mut value: Value, args: &[Tree], scope: &Scope) -> Answer {
        if let (Value::Null, Some(nothing)) = (&value, method.on_nothing()) {
            return Ok(nothing);
        }
        if let Some(kinds) = method.kinds() {
            // To the functions that know no link, an address is a text.
            if let Value::Link(link) = &value
                && !kinds.contains(&Kind::Link)
                && is_address(&link.target)
            {
                value = Value::Text(link.target.clone());
            }
            if !kinds.contains(&value.kind()) {
                return Err(not_for(method.name(), &value, kinds.contains(&Kind::List)));
            }
        }
        let any = method.kinds().is_none();
        match (method, &value) {
            (Method::Filter | Method::Map | Method::Reduce, Value::List(items)) => {
                self.each(method, items, args, scope)
            }
            _ => {
                let args = self.run_all(args, scope)?;
                match &value {
                    _ if any => self.of_others(method, &value, &args),
                    Value::Text(text) => self.of_text(method, text, &args),
                    Value::List(items) => self.of_list(method, items, &args),
                    Value::Number(number) => of_number(method, *number, &args),
                    Value::File(path) => self.of_file(method, path, &args),
                    _ => self.of_others(method, &value, &args),
                }
            }
        }
    }

    /// `filter`, `map` and `reduce`: what is in their brackets is run for each item.
    fn each(&self, method: Method, items: &List, args: &[Tree], scope: &Scope) -> Answer {
        let Some((step, others)) = args.split_first() else { return Ok(Value::Null) };
        let others = self.run_all(others, scope)?;
        let at = |index: usize, value: &Value, acc: Value| Scope {
            value: value.clone(),
            index: Value::Number(index as f64),
            acc,
        };
        if method == Method::Reduce {
            let mut acc = others.into_iter().next().unwrap_or_default();
            for (index, value) in items.iter().enumerate() {
                acc = self.run(step, &at(index, value, acc))?;
            }
            return Ok(acc);
        }
        let mut out = Vec::new();
        for (index, value) in items.iter().enumerate() {
            // `acc` stays that of the `reduce` around it, where there is one.
            let found = self.run(step, &at(index, value, scope.acc.clone()))?;
            if method == Method::Map {
                out.push(found);
            } else if found.is_truthy() {
                out.push(value.clone());
            }
        }
        self.limited(out)
    }

    fn of_text(&self, method: Method, text: &Text, args: &[Value]) -> Answer {
        let cost = text.units() as f64 / 100.0;
        let first = args.first().unwrap_or(&Value::Null);
        Ok(match method {
            Method::Contains | Method::ContainsAll | Method::ContainsAny => {
                let any = method == Method::ContainsAny;
                for value in args {
                    self.spend(cost)?;
                    let has = !matches!(value, Value::Null) && text.contains(self.shown(value)?.as_str());
                    if has == any {
                        return Ok(Value::Bool(any));
                    }
                }
                Value::Bool(!any)
            }
            Method::StartsWith | Method::EndsWith => {
                if matches!(first, Value::Null) {
                    return Ok(Value::Bool(false));
                }
                let part = self.shown(first)?;
                Value::Bool(if method == Method::StartsWith {
                    text.starts_with(part.as_str())
                } else {
                    text.ends_with(part.as_str())
                })
            }
            Method::Lower | Method::Trim | Method::Title => {
                self.spend(cost)?;
                Value::Text(checked(match method {
                    Method::Lower => text.to_lowercase().into(),
                    Method::Title => title(text).into(),
                    _ => {
                        let from = text.len() - text.trim_start_matches(is_space).len();
                        text.part(from, from + trim(text).len())
                    }
                })?)
            }
            Method::Reverse => {
                self.spend(cost)?;
                text.chars().rev().collect::<String>().into()
            }
            Method::Slice => {
                let length = text.units();
                let from = number_arg("slice", args.first(), 0.0)?;
                let to = number_arg("slice", args.get(1), length as f64)?;
                text.slice(place(from, length), place(to, length)).into()
            }
            Method::Replace => return self.replace(text, first, args.get(1).unwrap_or(&Value::Null)),
            Method::Repeat => {
                let times = between("repeat", number_arg("repeat", args.first(), 0.0)?, 0, MAX_LIST as i32)? as usize;
                if text.units() * times > MAX_TEXT {
                    return Err(Fault::said("The text is too long."));
                }
                self.spend((text.units() * times) as f64 / 100.0)?;
                text.repeat(times).into()
            }
            _ => return self.split(text, first, args.get(1)),
        })
    }

    fn replace(&self, text: &Text, what: &Value, by: &Value) -> Answer {
        if matches!(what, Value::Null) {
            return Ok(Value::Text(text.clone()));
        }
        self.spend(text.units() as f64 / 100.0)?;
        let instead = self.shown(by)?;
        if let Value::Pattern(pattern) = what {
            return Ok(Value::Text(replace_pattern(self, text, pattern, &instead)?));
        }
        let what = self.shown(what)?;
        // Nothing to look for would be found between any two letters.
        if what.is_empty() {
            return Ok(Value::Text(text.clone()));
        }
        let count = text.matches(what.as_str()).count();
        if text.units() - count * what.units() + count * instead.units() > MAX_TEXT {
            return Err(Fault::said("The text is too long."));
        }
        Ok(text.replace(what.as_str(), &instead).into())
    }

    fn split(&self, text: &Text, separator: &Value, count: Option<&Value>) -> Answer {
        let most = number_arg("split", count, MAX_LIST as f64 + 1.0)?;
        self.spend(text.units() as f64 / 100.0)?;
        if matches!(separator, Value::Null) {
            return Ok(vec![Value::Text(text.clone())].into());
        }
        // Parts of the one text, so that ten thousand letters are not as many texts.
        let part = |piece: &str| {
            let from = piece.as_ptr().addr() - text.as_ptr().addr();
            Value::Text(text.part(from, from + piece.len()))
        };
        let mut items = if let Value::Pattern(pattern) = separator {
            split_pattern(self, text, pattern)?
        } else if self.shown(separator)?.is_empty() {
            let letters = text.char_indices().take(MAX_LIST + 1);
            letters.map(|(at, c)| Value::Text(text.part(at, at + c.len_utf8()))).collect()
        } else {
            let separator = self.shown(separator)?;
            text.split(separator.as_str()).take(MAX_LIST + 1).map(part).collect()
        };
        if most >= 0.0 {
            items.truncate(most as usize);
        }
        self.limited(items)
    }

    fn of_list(&self, method: Method, items: &List, args: &[Value]) -> Answer {
        let numbers =
            || items.iter().filter_map(|item| if let Value::Number(number) = item { Some(*number) } else { None });
        let sum = || numbers().fold(0.0, |sum, number| sum + number);
        match method {
            Method::Contains | Method::ContainsAll | Method::ContainsAny => {
                let any = method == Method::ContainsAny;
                for value in args {
                    if self.is_among(items, value)? == any {
                        return Ok(Value::Bool(any));
                    }
                }
                return Ok(Value::Bool(!any));
            }
            Method::Reverse => return self.limited(items.iter().rev().cloned().collect()),
            Method::Slice => {
                let from = place(number_arg("slice", args.first(), 0.0)?, items.len());
                let to = place(number_arg("slice", args.get(1), items.len() as f64)?, items.len());
                return self.limited(items[from.min(to)..to].to_vec());
            }
            _ => {}
        }
        self.spend(items.len() as f64 / 10.0)?;
        Ok(match method {
            Method::Flat => {
                let mut out = Vec::new();
                for item in items.iter() {
                    if let Value::List(inner) = item {
                        out.extend_from_slice(inner)
                    } else {
                        out.push(item.clone())
                    }
                    if out.len() > MAX_LIST {
                        break;
                    }
                }
                return self.limited(out);
            }
            Method::Join => {
                let between = match args.first() {
                    None | Some(Value::Null) => Text::from(","),
                    Some(separator) => self.shown(separator)?,
                };
                let mut out = Pieces::default();
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.add(&between)?;
                    }
                    out.add(&self.shown(item)?)?;
                }
                out.text.into()
            }
            Method::Sort => return self.sorted(items),
            Method::Unique => return self.unique(items),
            Method::Sum => finite(sum()),
            Method::Mean => finite(sum() / numbers().count() as f64),
            // The numbers or dates, whichever the first one is; the rest is passed over.
            _ => match items.iter().find(|item| matches!(item.kind(), Kind::Number | Kind::Date)) {
                None => Value::Null,
                Some(first) => {
                    let alike = items.iter().filter(|item| item.kind() == first.kind());
                    return extreme(self, method.name(), alike, method == Method::Max);
                }
            },
        })
    }

    fn is_among(&self, items: &[Value], value: &Value) -> Result<bool, Fault> {
        for item in items {
            if self.equal(item, value, 0)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Sorting compares each item about log2(n) times, and long texts take their time.
    fn sorted(&self, items: &List) -> Answer {
        let mut size = 0;
        for item in items.iter() {
            size += match item {
                Value::Text(text) => text.units(),
                Value::Null | Value::Bool(_) | Value::Number(_) => 0,
                other => self.shown(other)?.units(),
            };
        }
        let count = items.len() as f64;
        self.spend((count + 1.0).log2() * (count / 20.0 + size as f64 / 100.0))?;
        let zone = self.world.moment.zone;
        Ok(sort_by(items.to_vec(), |a, b| compare_values(a, b, zone), || self.world.look_now())?.into())
    }

    fn unique(&self, items: &List) -> Answer {
        let (mut nothing, mut answers, mut numbers, mut texts) = (false, [false; 2], HashSet::new(), HashSet::new());
        let mut kept: Vec<Value> = Vec::new();
        let mut others: Vec<Value> = Vec::new();
        for item in items.iter() {
            let new = match item {
                Value::Null => !std::mem::replace(&mut nothing, true),
                Value::Bool(yes) => !std::mem::replace(&mut answers[usize::from(*yes)], true),
                // Zero and zero below zero are one number.
                Value::Number(number) => numbers.insert((number + 0.0).to_bits()),
                // A text may be the same as a date or a link that is there already.
                Value::Text(text) => {
                    !texts.contains(text) && !self.is_among(&others, item)? && texts.insert(text.clone())
                }
                _ => {
                    let new = !self.is_among(&kept, item)?;
                    if new {
                        others.push(item.clone());
                    }
                    new
                }
            };
            if new {
                kept.push(item.clone());
            }
        }
        Ok(kept.into())
    }

    fn of_file(&self, method: Method, path: &Text, args: &[Value]) -> Answer {
        match method {
            Method::AsFile => return Ok(Value::File(path.clone())),
            Method::AsLink => {
                let display = args.first().map(|display| self.shown(display)).transpose()?;
                return Ok(Value::Link(Link {
                    target: path.clone(),
                    display: display.filter(|text| !text.is_empty()),
                }));
            }
            _ => {}
        }
        let Some(facts) = self.world.facts(path) else { return Ok(Value::Bool(false)) };
        let first = args.first().unwrap_or(&Value::Null);
        Ok(Value::Bool(match (method, first) {
            (Method::HasLink, other) => self.links_to(facts, other)?,
            (Method::HasProperty, Value::Text(name)) => {
                matches!(&facts.properties, Value::Object(entries) if entries.get(name).is_some())
            }
            (Method::HasTag, _) => {
                self.spend((facts.tags.len() * args.len()) as f64 / 10.0)?;
                let wanted: Vec<String> = args
                    .iter()
                    .filter_map(|tag| if let Value::Text(tag) = tag { Some(without_hash(tag)) } else { None })
                    .collect();
                facts.tags.iter().any(|tag| {
                    let own = without_hash(tag);
                    wanted
                        .iter()
                        .any(|one| own.strip_prefix(one).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
                })
            }
            // As written in the vault, whatever slashes stand around it.
            (Method::InFolder, Value::Text(folder)) => paths::in_folder(&facts.path, folder.trim_matches('/')),
            _ => false,
        }))
    }

    fn of_others(&self, method: Method, value: &Value, args: &[Value]) -> Answer {
        let zone = self.world.moment.zone;
        let first = args.first().unwrap_or(&Value::Null);
        Ok(match (method, value) {
            (Method::IsTruthy, _) => Value::Bool(value.is_truthy()),
            (Method::IsEmpty, _) => Value::Bool(value.is_empty()),
            (Method::ToText, _) => Value::Text(self.shown(value)?),
            (Method::IsType, _) => Value::Bool(match first {
                Value::Text(word) if word.as_str() == "url" => {
                    matches!(value, Value::Link(link) if is_address(&link.target))
                }
                Value::Text(word) => word.as_str() == value.kind().word(),
                _ => false,
            }),
            (Method::Date, Value::Date(date)) => Value::Date(start_of_day(date.at, zone)),
            (Method::Time, Value::Date(date)) => format_date("HH:mm:ss", date.at, zone).into(),
            (Method::Relative, Value::Date(date)) => relative(*date, self.world.now, zone).into(),
            (Method::Format, Value::Date(date)) => match first {
                Value::Null => Value::Null,
                format => Value::Text(checked(format_date(&self.shown(format)?, date.at, zone).into())?),
            },
            (Method::AsFile, Value::Link(link)) => self.path_of(self.leads_to(&link.target)),
            (Method::LinksTo, Value::Link(link)) => match self.leads_to(&link.target) {
                Some(file) => Value::Bool(self.links_to(&self.world.files[file], first)?),
                None => Value::Bool(false),
            },
            (Method::Keys, Value::Object(entries)) => {
                return self.limited(entries.iter().map(|(name, _)| name.clone().into()).collect());
            }
            (Method::Values, Value::Object(entries)) => {
                return self.limited(entries.iter().map(|(_, item)| item.clone()).collect());
            }
            (Method::Matches, Value::Pattern(pattern)) if !matches!(first, Value::Null) => {
                let text = self.shown(first)?;
                let searched = Searched::of(&text)?;
                let mut search = pattern.on(&searched.units, |work| self.spend(work))?;
                Value::Bool(search.from(0)?.is_some())
            }
            _ => Value::Bool(false),
        })
    }
}

const FILE_FIELDS: [&str; 14] = [
    "file",
    "name",
    "basename",
    "path",
    "folder",
    "ext",
    "size",
    "mtime",
    "ctime",
    "tags",
    "links",
    "embeds",
    "backlinks",
    "properties",
];

fn to_duration(value: &Value) -> Answer {
    match value {
        Value::Duration(_) => Ok(value.clone()),
        Value::Text(text) => match read_duration(text) {
            Some(duration) => Ok(Value::Duration(duration)),
            None => Err(Fault::said(format!("{} is not a duration.", quoted(text)))),
        },
        other => Err(Fault::said(format!("A duration cannot be made from {}.", other.kind().name()))),
    }
}

fn of_number(method: Method, number: f64, args: &[Value]) -> Answer {
    Ok(match method {
        Method::Abs => Value::Number(number.abs()),
        Method::Ceil => finite(number.ceil()),
        Method::Floor => finite(number.floor()),
        Method::Round => round(number, between("round", number_arg("round", args.first(), 0.0)?, -20, 20)?),
        _ => {
            let digits = between("toFixed", number_arg("toFixed", args.first(), 0.0)?, 0, 100)?;
            // For the numbers beyond 1e21 it has no way of its own to write them.
            ryu_js::Buffer::new().format_to_fixed(number, digits as u8).into()
        }
    })
}
