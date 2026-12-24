//! The values a base works with: read from properties, compared, and written as
//! they are shown.
//!
//! A formula may copy a value thousands of times, as in `list.map(text)`. In the
//! app that costs nothing, so it costs nothing here either: texts, lists and
//! objects are shared and never changed.

use std::borrow::Borrow;
use std::cmp::Ordering;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::mem;
use std::ops::Deref;
use std::sync::{Arc, OnceLock};

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use indexmap::IndexMap;

use crate::dates::{DAY, MONTH, Zone, date_text, read_date};
use crate::paths;
use crate::regexp::Pattern;

pub(crate) const MAX_TEXT: usize = 100_000;
pub(crate) const MAX_LIST: usize = 10_000;
/// Lists in lists, from a formula as well as from a note.
pub(crate) const MAX_DEPTH: usize = 64;

/* ---- texts ---- */

/// A text, or a part of one, that is shared and not copied.
///
/// It knows its length as JavaScript counts it, in units of UTF-16: a formula
/// that asks for `length` gets the number the app gives.
#[derive(Clone)]
pub struct Text {
    whole: Arc<str>,
    from: usize,
    to: usize,
    units: usize,
}

impl Text {
    pub fn as_str(&self) -> &str {
        &self.whole[self.from..self.to]
    }

    /// Its length in units of UTF-16.
    pub fn units(&self) -> usize {
        self.units
    }

    /// Then a unit is a byte: any other character takes more bytes than units.
    pub(crate) fn is_ascii(&self) -> bool {
        self.units == self.to - self.from
    }

    /// A part, from one byte to another. Both must be where a character begins.
    pub(crate) fn part(&self, from: usize, to: usize) -> Text {
        let units = if self.is_ascii() { to - from } else { units_of(&self.as_str()[from..to]) };
        Text { whole: self.whole.clone(), from: self.from + from, to: self.from + to, units }
    }

    /// Where the text is that this is a part of, and how long that one is: so much stays while this does.
    pub(crate) fn held(&self) -> (*const u8, usize) {
        (self.whole.as_ptr(), self.whole.len())
    }

    /// The same without the rest of a text that it was a small part of.
    pub(crate) fn alone(&self) -> Text {
        let small = self.whole.len() > 2 * (self.to - self.from) + 64;
        if small { Text::from(self.as_str()) } else { self.clone() }
    }

    /// The units from one to another. Half a character comes out as U+FFFD.
    pub(crate) fn slice(&self, from: usize, to: usize) -> Text {
        let (from, to) = (from.min(self.units), to.min(self.units));
        if from >= to {
            return Text::default();
        }
        if self.is_ascii() {
            return self.part(from, to);
        }
        let mut start = None;
        let mut end = None;
        let mut unit = 0;
        for (byte, c) in self.as_str().char_indices() {
            if unit == from {
                start = Some(byte);
            }
            if unit == to {
                end = Some(byte);
                break;
            }
            unit += c.len_utf16();
        }
        if unit == to && end.is_none() {
            end = Some(self.to - self.from);
        }
        match (start, end) {
            (Some(start), Some(end)) => {
                Text { whole: self.whole.clone(), from: self.from + start, to: self.from + end, units: to - from }
            }
            _ => {
                let units: Vec<u16> = self.as_str().encode_utf16().skip(from).take(to - from).collect();
                String::from_utf16_lossy(&units).into()
            }
        }
    }
}

pub(crate) fn units_of(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.chars().map(char::len_utf16).sum() }
}

impl Default for Text {
    fn default() -> Text {
        Text::from("")
    }
}
impl From<&str> for Text {
    fn from(text: &str) -> Text {
        Text { whole: text.into(), from: 0, to: text.len(), units: units_of(text) }
    }
}
impl From<String> for Text {
    fn from(text: String) -> Text {
        Text::from(text.as_str())
    }
}
impl Deref for Text {
    type Target = str;
    fn deref(&self) -> &str {
        self.as_str()
    }
}
impl PartialEq for Text {
    fn eq(&self, other: &Text) -> bool {
        self.as_str() == other.as_str()
    }
}
impl Eq for Text {}
impl Hash for Text {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_str().hash(state);
    }
}
impl Borrow<str> for Text {
    fn borrow(&self) -> &str {
        self.as_str()
    }
}
impl fmt::Debug for Text {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.as_str().fmt(f)
    }
}
impl fmt::Display for Text {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The order JavaScript has between two texts: by units of UTF-16.
pub(crate) fn by_units(a: &str, b: &str) -> Ordering {
    if a.is_ascii() || b.is_ascii() { a.cmp(b) } else { a.encode_utf16().cmp(b.encode_utf16()) }
}

/// What JavaScript takes for white space: with the byte order mark, without U+0085.
pub(crate) fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// A number as JavaScript writes it: `1e+21`, `1e-7`, and no zero below zero.
pub fn number_text(value: f64) -> String {
    ryu_js::Buffer::new().format(value).to_string()
}

/// `10,000`, for a sentence.
pub(crate) fn with_commas(value: usize) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/* ---- lists and objects ---- */

/// A list that is shared and not copied.
#[derive(Clone, Default)]
pub struct List(Arc<Vec<Value>>);

impl List {
    pub(crate) fn is(&self, other: &List) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}
impl From<Vec<Value>> for List {
    fn from(items: Vec<Value>) -> List {
        List(Arc::new(items))
    }
}
impl Deref for List {
    type Target = [Value];
    fn deref(&self) -> &[Value] {
        &self.0
    }
}
impl fmt::Debug for List {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// Entries by name, shared and not copied. They are listed as JavaScript lists
/// them: names that are whole numbers first, by size, and the rest as written.
#[derive(Clone, Default)]
pub struct Object(Arc<IndexMap<Text, Value>>);

impl Object {
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name)
    }
    pub fn iter(&self) -> impl Iterator<Item = (&Text, &Value)> {
        self.0.iter()
    }
    pub fn len(&self) -> usize {
        self.0.len()
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub(crate) fn is(&self, other: &Object) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// Of two entries with one name the later one counts, in the place of the first.
impl FromIterator<(Text, Value)> for Object {
    fn from_iter<I: IntoIterator<Item = (Text, Value)>>(entries: I) -> Object {
        Object(Arc::new(in_order(entries.into_iter().collect())))
    }
}
impl fmt::Debug for Object {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// Entries in the order JavaScript lists them.
pub(crate) fn in_order<V>(mut entries: IndexMap<Text, V>) -> IndexMap<Text, V> {
    if entries.keys().any(|name| array_index(name).is_some()) {
        // Stable, so those that are no numbers stay as they were.
        entries.sort_by_key(|name, _| array_index(name).unwrap_or(u32::MAX));
    }
    entries
}

/// The name as a place in a list, if it is one: `0`, or digits that do not begin with one.
fn array_index(name: &str) -> Option<u32> {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 10 || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if bytes.len() > 1 && bytes[0] == b'0' {
        return None;
    }
    name.parse().ok().filter(|index| *index != u32::MAX)
}

/// `reduce([acc], 1)` makes a list some thousand levels deep. To let go of it one
/// level inside the other would use up the stack, so it is done one by one.
fn let_go(mut waiting: Vec<Value>) {
    while let Some(mut value) = waiting.pop() {
        match &mut value {
            Value::List(list) => {
                if let Some(items) = Arc::get_mut(&mut list.0) {
                    waiting.append(items);
                }
            }
            Value::Object(object) => {
                if let Some(entries) = Arc::get_mut(&mut object.0) {
                    waiting.extend(entries.drain(..).map(|(_, item)| item));
                }
            }
            _ => {}
        }
    }
}

fn is_nest(value: &Value) -> bool {
    matches!(value, Value::List(_) | Value::Object(_))
}

impl Drop for List {
    fn drop(&mut self) {
        if let Some(items) = Arc::get_mut(&mut self.0).filter(|items| items.iter().any(is_nest)) {
            let_go(mem::take(items));
        }
    }
}

impl Drop for Object {
    fn drop(&mut self) {
        if let Some(entries) = Arc::get_mut(&mut self.0).filter(|entries| entries.values().any(is_nest)) {
            let_go(entries.drain(..).map(|(_, item)| item).collect());
        }
    }
}

/* ---- values ---- */

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Date {
    /// Milliseconds since 1970, in UTC.
    pub at: i64,
    /// Whether it has a time of day, or is a whole day.
    pub time: bool,
}

/// Months apart from the rest: they move by the calendar and have no fixed length.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Duration {
    pub ms: f64,
    pub months: f64,
}

impl Duration {
    pub(crate) fn length(self) -> f64 {
        self.months * MONTH + self.ms
    }
}

#[derive(Debug, Clone)]
pub struct Link {
    pub target: Text,
    pub display: Option<Text>,
}

/// What a property holds or a formula gives.
#[derive(Debug, Clone, Default)]
pub enum Value {
    #[default]
    Null,
    Bool(bool),
    Number(f64),
    Text(Text),
    Date(Date),
    Duration(Duration),
    List(List),
    Object(Object),
    Link(Link),
    /// A file, by its path.
    File(Text),
    Pattern(Arc<Pattern>),
    Image(Text),
    Icon(Text),
    Html(Text),
    /// Why there is no value, as a sentence.
    Error(Text),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Null,
    Boolean,
    Number,
    String,
    Date,
    Duration,
    List,
    Object,
    Link,
    File,
    Regexp,
    Image,
    Icon,
    Html,
    Error,
}

impl Kind {
    /// The word `isType` knows it by.
    pub fn word(self) -> &'static str {
        match self {
            Kind::Null => "null",
            Kind::Boolean => "boolean",
            Kind::Number => "number",
            Kind::String => "string",
            Kind::Date => "date",
            Kind::Duration => "duration",
            Kind::List => "list",
            Kind::Object => "object",
            Kind::Link => "link",
            Kind::File => "file",
            Kind::Regexp => "regexp",
            Kind::Image => "image",
            Kind::Icon => "icon",
            Kind::Html => "html",
            Kind::Error => "error",
        }
    }

    /// How it is called in a sentence.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Kind::Null => "nothing",
            Kind::Boolean => "yes or no",
            Kind::Number => "a number",
            Kind::String => "a text",
            Kind::Date => "a date",
            Kind::Duration => "a duration",
            Kind::List => "a list",
            Kind::Object => "an object",
            Kind::Link => "a link",
            Kind::File => "a file",
            Kind::Regexp => "a pattern",
            Kind::Image => "a picture",
            Kind::Icon => "an icon",
            Kind::Html => "HTML",
            Kind::Error => "an error",
        }
    }
}

impl From<bool> for Value {
    fn from(value: bool) -> Value {
        Value::Bool(value)
    }
}
impl From<f64> for Value {
    fn from(value: f64) -> Value {
        Value::Number(value)
    }
}
impl From<&str> for Value {
    fn from(value: &str) -> Value {
        Value::Text(value.into())
    }
}
impl From<String> for Value {
    fn from(value: String) -> Value {
        Value::Text(value.into())
    }
}
impl From<Text> for Value {
    fn from(value: Text) -> Value {
        Value::Text(value)
    }
}
impl From<Vec<Value>> for Value {
    fn from(items: Vec<Value>) -> Value {
        Value::List(items.into())
    }
}

/// A number a formula gave, or nothing where there is none, as for 1 divided by 0.
/// Never a zero below zero.
pub(crate) fn finite(value: f64) -> Value {
    if value.is_finite() { Value::Number(value + 0.0) } else { Value::Null }
}

impl Value {
    pub fn kind(&self) -> Kind {
        match self {
            Value::Null => Kind::Null,
            Value::Bool(_) => Kind::Boolean,
            Value::Number(_) => Kind::Number,
            Value::Text(_) => Kind::String,
            Value::Date(_) => Kind::Date,
            Value::Duration(_) => Kind::Duration,
            Value::List(_) => Kind::List,
            Value::Object(_) => Kind::Object,
            Value::Link(_) => Kind::Link,
            Value::File(_) => Kind::File,
            Value::Pattern(_) => Kind::Regexp,
            Value::Image(_) => Kind::Image,
            Value::Icon(_) => Kind::Icon,
            Value::Html(_) => Kind::Html,
            Value::Error(_) => Kind::Error,
        }
    }

    /// Whether there is nothing in it. `0` and `false` are something.
    pub fn is_empty(&self) -> bool {
        match self {
            Value::Null => true,
            Value::Text(text) => text.units == 0,
            Value::List(items) => items.is_empty(),
            Value::Object(entries) => entries.is_empty(),
            _ => false,
        }
    }

    /// What `if`, `!` and a filter go by.
    pub fn is_truthy(&self) -> bool {
        match self {
            Value::Bool(yes) => *yes,
            Value::Number(number) => *number != 0.0,
            Value::Error(_) => false,
            _ => !self.is_empty(),
        }
    }

    pub(crate) fn error(message: impl Into<Text>) -> Value {
        Value::Error(message.into())
    }
}

/// Whether a text is a number and nothing else, such as the `6.25` that `toFixed(2)` gives.
pub(crate) fn as_numeric(text: &str) -> Option<f64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, part) = digits.split_once('.').unwrap_or((digits, "0"));
    let is_number = |digits: &str| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    if is_number(whole) && is_number(part) { text.parse().ok() } else { None }
}

/// `[[Note]]` or `[[Note|shown]]`, and nothing around it.
pub(crate) fn read_link(text: &Text) -> Option<Link> {
    let inside = text.strip_prefix("[[")?.strip_suffix("]]")?;
    if inside.is_empty() || inside.contains(['[', ']', '\n']) {
        return None;
    }
    let (target, display) = inside.split_once('|').unwrap_or((inside, ""));
    let (target, display) = (trim(target), trim(display));
    if target.is_empty() {
        return None;
    }
    Some(Link { target: target.into(), display: (!display.is_empty()).then(|| display.into()) })
}

/// A link out of the vault. To the functions it is a text.
pub(crate) fn is_address(target: &str) -> bool {
    if target.get(..7).is_some_and(|start| start.eq_ignore_ascii_case("mailto:")) {
        return true;
    }
    let Some((scheme, _)) = target.split_once("://") else { return false };
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
}

/// A property as it stands in the note: a text that is a date or a link becomes one.
pub(crate) fn value_of(property: &Value, zone: Zone) -> Value {
    fn read(property: &Value, zone: Zone, depth: usize) -> Value {
        match property {
            Value::Text(text) => from_text(text, zone),
            Value::Number(number) if !number.is_finite() => Value::Null,
            Value::List(_) | Value::Object(_) if depth > MAX_DEPTH => Value::Null,
            Value::List(items) => items.iter().map(|item| read(item, zone, depth + 1)).collect::<Vec<_>>().into(),
            Value::Object(entries) => {
                Value::Object(entries.iter().map(|(name, item)| (name.clone(), read(item, zone, depth + 1))).collect())
            }
            other => other.clone(),
        }
    }
    read(property, zone, 0)
}

pub(crate) fn from_text(text: &Text, zone: Zone) -> Value {
    // Every property of every row comes by here: look closer only at what can be one of the two.
    let read = match text.as_bytes().first() {
        Some(b'0'..=b'9') if text.units <= 40 => read_date(text, zone).map(Value::Date),
        Some(b'[') => read_link(text).map(Value::Link),
        _ => None,
    };
    read.unwrap_or_else(|| Value::Text(text.clone()))
}

/* ---- as shown ---- */

/// Written so that `duration()` reads it again; parts of a second only when there
/// is nothing longer.
fn duration_text(duration: Duration) -> String {
    let months = duration.months.trunc();
    let mut ms = js_round(duration.ms + (duration.months - months) * MONTH);
    if months != 0.0 || ms.abs() >= 1000.0 {
        ms = (ms / 1000.0).trunc() * 1000.0;
    }
    let mut out = String::new();
    let mut last = false;
    let mut add = |below: bool, amounts: &[(f64, &str)]| {
        for (amount, unit) in amounts {
            if *amount == 0.0 {
                continue;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            if below != last {
                out.push(if below { '-' } else { '+' });
            }
            last = below;
            out.push_str(&number_text(*amount));
            out.push(' ');
            out.push_str(unit);
            if *amount != 1.0 {
                out.push('s');
            }
        }
    };
    let (m, t) = (months.abs(), ms.abs());
    add(months < 0.0, &[((m / 12.0).floor(), "year"), (m % 12.0, "month")]);
    add(
        ms < 0.0,
        &[
            ((t / DAY).floor(), "day"),
            ((t % DAY / 3_600_000.0).floor(), "hour"),
            ((t % 3_600_000.0 / 60_000.0).floor(), "minute"),
            (t % 60_000.0 / 1000.0, "second"),
        ],
    );
    if out.is_empty() { "0 days".to_string() } else { out }
}

/// `Math.round`: up at a half, below zero too.
pub(crate) fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 { floor + 1.0 } else { floor }
}

struct Out {
    text: String,
    units: usize,
}

impl Out {
    fn add(&mut self, part: &str) {
        self.units += units_of(part);
        self.text.push_str(part);
    }
}

/// Adds the text of a value, and stops soon after the most it may be.
fn write(value: &Value, out: &mut Out, depth: usize, zone: Zone) {
    if out.units > MAX_TEXT {
        return;
    }
    match value {
        Value::Null => {}
        Value::Bool(yes) => out.add(if *yes { "true" } else { "false" }),
        Value::Number(number) => out.add(&number_text(*number)),
        Value::Text(text) | Value::Image(text) | Value::Icon(text) | Value::Html(text) => out.add(text),
        Value::Date(date) => out.add(&date_text(*date, zone)),
        Value::Duration(duration) => out.add(&duration_text(*duration)),
        Value::List(_) | Value::Object(_) if depth >= MAX_DEPTH => out.add("…"),
        Value::List(items) => {
            for (i, item) in items.iter().enumerate() {
                if out.units > MAX_TEXT {
                    return;
                }
                if i > 0 {
                    out.add(", ");
                }
                write(item, out, depth + 1, zone);
            }
        }
        Value::Object(entries) => {
            for (i, (name, item)) in entries.iter().enumerate() {
                if out.units > MAX_TEXT {
                    return;
                }
                if i > 0 {
                    out.add(", ");
                }
                out.add(name);
                out.add(": ");
                write(item, out, depth + 1, zone);
            }
        }
        Value::Link(link) => out.add(link.display.as_ref().unwrap_or(&link.target)),
        Value::File(path) => out.add(paths::display_name(path)),
        Value::Pattern(pattern) => {
            out.add("/");
            out.add(&pattern.source);
            out.add("/");
            out.add(&pattern.flags);
        }
        Value::Error(_) => out.add("Error"),
    }
}

/// As shown. Whether it was too long is for `Cell::shown` to say.
pub(crate) fn full_text(value: &Value, zone: Zone) -> Text {
    if let Value::Text(text) = value {
        return text.clone();
    }
    let mut out = Out { text: String::new(), units: 0 };
    write(value, &mut out, 0, zone);
    out.text.into()
}

/// A value as shown: in cells, groups and summaries.
pub fn shown(value: &Value, zone: Zone) -> Text {
    let text = full_text(value, zone);
    if text.units > MAX_TEXT { format!("{}…", text.slice(0, MAX_TEXT)).into() } else { text }
}

/* ---- order ---- */

/// The app goes by the browser's language; here it is the order that holds for all.
pub(crate) fn alphabet() -> &'static CollatorBorrowed<'static> {
    static ALPHABET: OnceLock<CollatorBorrowed<'static>> = OnceLock::new();
    ALPHABET.get_or_init(|| {
        let mut preferences = CollatorPreferences::default();
        preferences.numeric_ordering = Some(CollationNumericOrdering::True);
        let mut options = CollatorOptions::default();
        options.strength = Some(Strength::Primary);
        Collator::try_new(preferences, options).expect("the root rules are built in")
    })
}

fn rank_of(value: &Value) -> u8 {
    match value {
        _ if value.is_empty() => 4,
        Value::Number(_) => 0,
        Value::Date(_) => 1,
        Value::Text(_) | Value::Link(_) | Value::File(_) => 2,
        _ => 3,
    }
}

/// Numbers, dates, texts, the rest; and nothing always last, so whoever turns the
/// order leaves that where it is.
pub fn compare_values(a: &Value, b: &Value, zone: Zone) -> Ordering {
    let (rank, other) = (rank_of(a), rank_of(b));
    if rank != other || rank == 4 {
        return rank.cmp(&other);
    }
    let numbers = |a: f64, b: f64| a.partial_cmp(&b).unwrap_or(Ordering::Equal);
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => numbers(*a, *b),
        (Value::Bool(a), Value::Bool(b)) => a.cmp(b),
        (Value::Date(a), Value::Date(b)) => a.at.cmp(&b.at),
        (Value::Duration(a), Value::Duration(b)) => numbers(a.length(), b.length()),
        _ => alphabet().compare(&full_text(a, zone), &full_text(b, zone)),
    }
}

/// Sorts and keeps equal ones as they were. An own one, since that of Rust ends
/// the program when an order leads round in a circle, which `true`, `"1 day"` and
/// two durations can. `look` is asked now and then, and may end it.
pub(crate) fn sort_by<T, E>(
    items: Vec<T>,
    mut compare: impl FnMut(&T, &T) -> Ordering,
    mut look: impl FnMut() -> Result<(), E>,
) -> Result<Vec<T>, E> {
    let mut items: Vec<Option<T>> = items.into_iter().map(Some).collect();
    let count = items.len();
    let mut next: Vec<Option<T>> = Vec::with_capacity(count);
    let mut asked = 0_u32;
    let mut width = 1;
    while width < count {
        for start in (0..count).step_by(width * 2) {
            let (middle, end) = ((start + width).min(count), (start + width * 2).min(count));
            let (mut left, mut right) = (start, middle);
            while left < middle || right < end {
                let second = match (items.get(left).filter(|_| left < middle), items.get(right).filter(|_| right < end))
                {
                    (Some(Some(a)), Some(Some(b))) => {
                        asked += 1;
                        // Often enough also where each of the texts is a long one.
                        if asked.is_multiple_of(64) {
                            look()?;
                        }
                        compare(a, b) == Ordering::Greater
                    }
                    (None, _) => true,
                    _ => false,
                };
                let from = if second { &mut right } else { &mut left };
                next.push(items[*from].take());
                *from += 1;
            }
        }
        items.clear();
        mem::swap(&mut items, &mut next);
        width *= 2;
    }
    Ok(items.into_iter().flatten().collect())
}
