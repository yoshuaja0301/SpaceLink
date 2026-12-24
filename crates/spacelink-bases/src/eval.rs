//! Formulas and filters: read once, then run for each file.
//!
//! A formula sees nothing but the tables of functions.rs and what is known of
//! the files. Each part of it that runs counts as a step, and a cell has only so
//! many of them, whatever is written in it.

use std::cell::{Cell, RefCell};
use std::cmp::Ordering;
use std::collections::HashMap;

use indexmap::{IndexMap, IndexSet};

use crate::dates::{date_minus_date, move_date, read_date, read_duration};
use crate::facts::{Facts, Moment, Vault};
use crate::lex::Unread;
use crate::parse::{Local, Root, Sign, Step, Tree, formulas_in, parse};
use crate::value::{
    Date, Duration, Kind, MAX_DEPTH, MAX_LIST, MAX_TEXT, Object, Text, Value, as_numeric, by_units, finite, full_text,
    is_address, read_link, trim, value_of,
};

/// What a cell may cost.
pub(crate) const STEPS: f64 = 20_000.0;
pub(crate) const TOO_LONG: &str = "This formula takes too long.";
/// Formulas that ask for formulas, very many of them deep. In the app the
/// browser gives up somewhere further on; for a program it would be the end. A
/// level takes up to 10 KB of the stack in a build for tests, and a thread that
/// nobody thought about has 2 MB.
const MAX_NESTED: usize = 150;
/// So many steps pass until somebody is asked whether to stop.
const LOOK_EVERY: u32 = 256;

/// Why a formula has no value.
#[derive(Debug, Clone)]
pub(crate) enum Fault {
    /// A sentence; an error value by the time anybody else sees it.
    Said(Text),
    /// The whole view ends.
    Stopped,
}

impl Fault {
    pub(crate) fn said(message: impl Into<Text>) -> Fault {
        Fault::Said(message.into())
    }
}

pub(crate) type Answer = Result<Value, Fault>;

/* ---- what is there ---- */

/// The files, and what else is the same for all cells of a view.
pub(crate) struct World<'a> {
    pub vault: &'a dyn Vault,
    pub files: &'a [Facts],
    by_path: HashMap<&'a str, usize>,
    pub moment: &'a Moment<'a>,
    pub now: i64,
    unasked: Cell<u32>,
}

impl<'a> World<'a> {
    pub(crate) fn new(vault: &'a dyn Vault, moment: &'a Moment<'a>) -> World<'a> {
        let files = vault.files();
        World {
            vault,
            files,
            by_path: files.iter().enumerate().map(|(i, facts)| (facts.path.as_str(), i)).collect(),
            moment,
            now: moment.now.timestamp_millis(),
            unasked: Cell::new(0),
        }
    }

    pub(crate) fn index(&self, path: &str) -> Option<usize> {
        self.by_path.get(path).copied()
    }

    pub(crate) fn facts(&self, path: &str) -> Option<&'a Facts> {
        self.index(path).map(|i| &self.files[i])
    }

    pub(crate) fn look_now(&self) -> Result<(), Fault> {
        self.unasked.set(0);
        if (self.moment.stop)() { Err(Fault::Stopped) } else { Ok(()) }
    }

    /// Asks now and then: a look at the clock takes longer than many a step.
    pub(crate) fn look(&self) -> Result<(), Fault> {
        self.unasked.set(self.unasked.get() + 1);
        if self.unasked.get() >= LOOK_EVERY { self.look_now() } else { Ok(()) }
    }
}

/// One cell, or one answer of a filter, while it is worked out.
pub(crate) struct Context<'a> {
    pub world: &'a World<'a>,
    pub file: &'a Facts,
    /// What `this` means here.
    pub own: Option<&'a Facts>,
    pub formulas: &'a Formulas,
    /// What `values` means in a formula of `summaries`: a list of them all.
    pub values: Option<Value>,
    /// Counted down, so that no formula runs for ever.
    left: Cell<f64>,
    nested: Cell<usize>,
    /// What the formulas gave, so that one which others ask for often is worked out once.
    results: RefCell<HashMap<usize, Value>>,
    /// Lists and objects of the notes as values. A formula may ask for the same one thousands of times.
    read: RefCell<HashMap<usize, Value>>,
}

pub(crate) struct Scope {
    pub value: Value,
    pub index: Value,
    pub acc: Value,
}

impl<'a> Context<'a> {
    pub(crate) fn new(
        world: &'a World<'a>,
        file: &'a Facts,
        own: Option<&'a Facts>,
        formulas: &'a Formulas,
        steps: f64,
    ) -> Context<'a> {
        Context {
            world,
            file,
            own,
            formulas,
            values: None,
            left: Cell::new(steps),
            nested: Cell::new(0),
            results: RefCell::default(),
            read: RefCell::default(),
        }
    }

    /// The next filter of the same file begins anew.
    pub(crate) fn refill(&self, steps: f64) {
        self.left.set(steps);
        self.nested.set(0);
    }

    /// Count work against the cell it is done for.
    pub(crate) fn spend(&self, work: f64) -> Result<(), Fault> {
        self.left.set(self.left.get() - work);
        if self.left.get() < 0.0 {
            return Err(Fault::said(TOO_LONG));
        }
        self.world.look()
    }

    /// `full_text` inside a formula, where a text that is too long is not cut but refused.
    pub(crate) fn shown(&self, value: &Value) -> Result<Text, Fault> {
        let text = full_text(value, self.world.moment.zone);
        self.spend(text.units() as f64 / 100.0)?;
        checked(text)
    }

    pub(crate) fn date(&self, text: &str) -> Option<Date> {
        read_date(text, self.world.moment.zone)
    }

    /// The file a target leads to. Paths come first, as that is what `file.links` holds.
    pub(crate) fn leads_to(&self, target: &str) -> Option<usize> {
        if trim(target).is_empty() || is_address(target) {
            return None;
        }
        self.world.index(target).or_else(|| self.world.vault.resolve(target, &self.file.path))
    }

    pub(crate) fn property(&self, facts: &'a Facts, name: &str) -> Value {
        let Value::Object(entries) = &facts.properties else { return Value::Null };
        entries.get(name).map_or(Value::Null, |raw| self.value_of(raw))
    }

    pub(crate) fn value_of(&self, raw: &'a Value) -> Value {
        let zone = self.world.moment.zone;
        if !matches!(raw, Value::List(_) | Value::Object(_)) {
            return value_of(raw, zone);
        }
        self.read.borrow_mut().entry(std::ptr::from_ref(raw).addr()).or_insert_with(|| value_of(raw, zone)).clone()
    }

    fn formula(&self, name: &str) -> Answer {
        let Some((index, _, formula)) = self.formulas.0.get_full(name) else {
            return Err(Fault::said(format!("There is no formula \"{name}\".")));
        };
        let known = self.results.borrow().get(&index).cloned();
        let value = match known {
            Some(value) => value,
            None => {
                let value = self.safely(|| formula.run(self))?;
                self.results.borrow_mut().insert(index, value.clone());
                value
            }
        };
        if let Value::Error(message) = value { Err(Fault::Said(message)) } else { Ok(value) }
    }

    /// What goes wrong is a value from here on; only the end of the view goes further.
    pub(crate) fn safely(&self, run: impl FnOnce() -> Answer) -> Answer {
        let nested = self.nested.get();
        match run() {
            Err(Fault::Said(message)) => {
                self.nested.set(nested);
                Ok(Value::Error(message))
            }
            other => other,
        }
    }

    /// A property by its id: `note.status`, `file.name`, `formula.price`.
    pub(crate) fn property_by_id(&self, id: &str) -> Answer {
        self.world.look()?;
        self.safely(|| match id.split_once('.') {
            // What another program knows of a file and SpaceLink does not is nothing, not an error in each row.
            Some(("file", name)) => self.file_field(self.file, name).unwrap_or(Ok(Value::Null)),
            Some(("formula", name)) => self.formula(name),
            Some(("note", name)) => Ok(self.property(self.file, name)),
            _ => Ok(self.property(self.file, id)),
        })
    }

    /* ---- a tree, run ---- */

    /// Each part of a formula counts, before it does anything.
    pub(crate) fn run(&self, tree: &Tree, scope: &Scope) -> Answer {
        self.spend(1.0)?;
        let nested = self.nested.get() + 1;
        if nested > MAX_NESTED {
            return Err(Fault::said(TOO_LONG));
        }
        self.nested.set(nested);
        let value = self.bare(tree, scope)?;
        self.nested.set(nested - 1);
        Ok(value)
    }

    pub(crate) fn run_all(&self, trees: &[Tree], scope: &Scope) -> Result<Vec<Value>, Fault> {
        let mut values = Vec::with_capacity(trees.len());
        for tree in trees {
            values.push(self.run(tree, scope)?);
        }
        Ok(values)
    }

    // The larger parts are functions of their own: what this one needs of the
    // stack is needed for every level of a formula.
    fn bare(&self, tree: &Tree, scope: &Scope) -> Answer {
        match tree {
            Tree::Value(value) => Ok(value.clone()),
            Tree::List(items) => self.list(items, scope),
            Tree::Object(items) => self.object(items, scope),
            Tree::Local(Local::Value) => Ok(scope.value.clone()),
            Tree::Local(Local::Index) => Ok(scope.index.clone()),
            Tree::Local(Local::Acc) => Ok(scope.acc.clone()),
            Tree::Property(name) => Ok(self.named(name)),
            Tree::Own(name) => Ok(self.own_property(name)),
            Tree::Root(root) => self.root(*root),
            Tree::Formula(name) => self.formula(name),
            Tree::And(items) => self.until(items, false, scope),
            Tree::Or(items) => self.until(items, true, scope),
            Tree::Not(of) => Ok(Value::Bool(!self.run(of, scope)?.is_truthy())),
            Tree::Minus(of) => minus(self.run(of, scope)?),
            Tree::Binary(first, rest) => self.binary(first, rest, scope),
            Tree::Call(function, args) => self.call(*function, args, scope),
            Tree::Steps(first, steps) => self.steps(first, steps, scope),
        }
    }

    fn list(&self, items: &[Tree], scope: &Scope) -> Answer {
        Ok(self.run_all(items, scope)?.into())
    }

    fn object(&self, items: &[(Text, Tree)], scope: &Scope) -> Answer {
        let mut entries = Vec::with_capacity(items.len());
        for (name, item) in items {
            entries.push((name.clone(), self.run(item, scope)?));
        }
        Ok(Value::Object(Object::from_iter(entries)))
    }

    fn named(&self, name: &str) -> Value {
        match &self.values {
            Some(values) if name == "values" => values.clone(),
            _ => self.property(self.file, name),
        }
    }

    fn own_property(&self, name: &str) -> Value {
        match self.own {
            None => Value::Null,
            Some(own) if name == "file" => Value::File(own.path.as_str().into()),
            Some(own) => self.property(own, name),
        }
    }

    fn root(&self, root: Root) -> Answer {
        match root {
            Root::Note => self.file_field(self.file, "properties").unwrap_or(Ok(Value::Null)),
            Root::File => Ok(Value::File(self.file.path.as_str().into())),
            Root::This => Ok(self.own.map_or(Value::Null, |own| Value::File(own.path.as_str().into()))),
        }
    }

    /// The parts are run until one settles it, and that one is the value.
    fn until(&self, items: &[Tree], settles: bool, scope: &Scope) -> Answer {
        let mut value = Value::Null;
        for item in items {
            value = self.run(item, scope)?;
            if value.is_truthy() == settles {
                break;
            }
        }
        Ok(value)
    }

    fn binary(&self, first: &Tree, rest: &[(Sign, Tree)], scope: &Scope) -> Answer {
        let mut value = self.run(first, scope)?;
        for (sign, right) in rest {
            self.spend(1.0)?;
            let right = self.run(right, scope)?;
            value = self.operate(*sign, value, right)?;
        }
        Ok(value)
    }

    fn steps(&self, first: &Tree, steps: &[Step], scope: &Scope) -> Answer {
        let mut value = self.run(first, scope)?;
        for step in steps {
            self.spend(1.0)?;
            value = match step {
                Step::Field(name) => self.field(&value, name)?,
                Step::Method(method, args) => self.method(*method, value, args, scope)?,
                Step::Index(of) => {
                    let at = self.run(of, scope)?;
                    self.item(&value, &at)?
                }
            };
        }
        Ok(value)
    }

    fn item(&self, value: &Value, at: &Value) -> Answer {
        let at = match at {
            Value::Text(name) => return self.field(value, name),
            Value::Number(at) if *at >= 0.0 && at.fract() == 0.0 => *at as usize,
            _ => return Ok(Value::Null),
        };
        Ok(match value {
            Value::List(items) => items.get(at).cloned().unwrap_or_default(),
            Value::Text(text) if at < text.units() => Value::Text(text.slice(at, at + 1)),
            _ => Value::Null,
        })
    }

    /* ---- operators ---- */

    fn operate(&self, sign: Sign, a: Value, b: Value) -> Answer {
        let order = |is: fn(Ordering) -> bool| Ok(Value::Bool(self.compared(&a, &b).is_some_and(is)));
        match sign {
            Sign::Plus => self.add(&a, &b),
            Sign::Minus => self.subtract(&a, &b),
            Sign::Times | Sign::Divided | Sign::Rest => multiply(sign, &a, &b),
            Sign::Equal => Ok(Value::Bool(self.equal(&a, &b, 0)?)),
            Sign::Not => Ok(Value::Bool(!self.equal(&a, &b, 0)?)),
            Sign::More => order(Ordering::is_gt),
            Sign::Less => order(Ordering::is_lt),
            Sign::MoreOrEqual => order(Ordering::is_ge),
            Sign::LessOrEqual => order(Ordering::is_le),
        }
    }

    fn moved(&self, date: Date, duration: Duration, sign: f64) -> Answer {
        move_date(date, duration, sign, self.world.moment.zone)
            .map(Value::Date)
            .ok_or_else(|| Fault::said("This date is out of range."))
    }

    fn add(&self, a: &Value, b: &Value) -> Answer {
        if let (Value::Number(a), Value::Number(b)) = (a, b) {
            return Ok(finite(a + b));
        }
        // `"1d" + due` is the same as `due + "1d"`.
        if let (Value::Date(date), other) | (other, Value::Date(date)) = (a, b)
            && let Some(duration) = as_duration(other)
        {
            return self.moved(*date, duration, 1.0);
        }
        match (a, b) {
            (Value::Text(_), _) | (_, Value::Text(_)) => {
                let text = format!("{}{}", self.shown(a)?, self.shown(b)?);
                Ok(Value::Text(self.shown(&Value::from(text))?))
            }
            (Value::Null, _) | (_, Value::Null) => Ok(Value::Null),
            (Value::Duration(a), Value::Duration(b)) => {
                Ok(Value::Duration(Duration { ms: a.ms + b.ms, months: a.months + b.months }))
            }
            (Value::List(a), Value::List(b)) => {
                if a.len() + b.len() > MAX_LIST {
                    return Err(Fault::said("The list is too long."));
                }
                self.spend((a.len() + b.len()) as f64 / 10.0)?;
                Ok([&a[..], &b[..]].concat().into())
            }
            _ => Err(wrong("+", a, b)),
        }
    }

    fn subtract(&self, a: &Value, b: &Value) -> Answer {
        match (a, b) {
            (Value::Number(a), Value::Number(b)) => return Ok(finite(a - b)),
            (Value::Null, _) | (_, Value::Null) => return Ok(Value::Null),
            (Value::Date(date), other) => {
                if let Some(duration) = as_duration(other) {
                    return self.moved(*date, duration, -1.0);
                }
            }
            _ => {}
        }
        if let (Some(from), Some(to)) = (self.as_date(a), self.as_date(b)) {
            return Ok(Value::Duration(date_minus_date(from, to, self.world.moment.zone)));
        }
        match (a, b) {
            (Value::Duration(a), Value::Duration(b)) => {
                Ok(Value::Duration(Duration { ms: a.ms - b.ms, months: a.months - b.months }))
            }
            _ => Err(wrong("-", a, b)),
        }
    }

    fn as_date(&self, value: &Value) -> Option<Date> {
        match value {
            Value::Date(date) => Some(*date),
            Value::Text(text) => self.date(text),
            _ => None,
        }
    }

    /// Nothing when the two have no order between them.
    fn compared(&self, a: &Value, b: &Value) -> Option<Ordering> {
        match (a, b) {
            (Value::Number(a), Value::Number(b)) => a.partial_cmp(b),
            (Value::Text(a), Value::Text(b)) => Some(by_units(a, b)),
            // What `toFixed` gives is a text, and is meant as the number it shows.
            (Value::Text(a), Value::Number(b)) => as_numeric(a)?.partial_cmp(b),
            (Value::Number(a), Value::Text(b)) => a.partial_cmp(&as_numeric(b)?),
            (Value::Date(_), _) | (_, Value::Date(_)) => Some(self.as_date(a)?.at.cmp(&self.as_date(b)?.at)),
            (Value::Duration(a), Value::Duration(b)) => a.length().partial_cmp(&b.length()),
            _ => None,
        }
    }

    /// By content. Counted against the cell, so it may end it.
    pub(crate) fn equal(&self, a: &Value, b: &Value, depth: usize) -> Result<bool, Fault> {
        self.spend(0.2)?;
        match (a, b) {
            (Value::Null, Value::Null) => return Ok(true),
            (Value::Bool(a), Value::Bool(b)) => return Ok(a == b),
            (Value::Number(a), Value::Number(b)) => return Ok(a == b),
            (Value::Text(a), Value::Text(b)) => {
                let same = a == b;
                if !same && a.units() == b.units() {
                    self.spend(a.units() as f64 / 1000.0)?;
                }
                return Ok(same);
            }
            (Value::Text(text), other) | (other, Value::Text(text)) => return Ok(self.equals_text(other, text)),
            (Value::Link(a), Value::Link(b)) => return Ok(self.same_target(&a.target, &b.target)),
            (Value::Link(link), Value::File(path)) | (Value::File(path), Value::Link(link)) => {
                return Ok(self.leads_to(&link.target).is_some_and(|to| self.world.files[to].path == path.as_str()));
            }
            (Value::List(a), Value::List(b)) if a.is(b) => return Ok(true),
            (Value::Object(a), Value::Object(b)) if a.is(b) => return Ok(true),
            _ => {}
        }
        if a.kind() != b.kind() || depth > MAX_DEPTH {
            return Ok(false);
        }
        match (a, b) {
            (Value::Date(a), Value::Date(b)) => Ok(a.at == b.at),
            (Value::Duration(a), Value::Duration(b)) => Ok(a == b),
            (Value::File(a), Value::File(b)) => Ok(a == b),
            (Value::List(a), Value::List(b)) => {
                if a.len() != b.len() {
                    return Ok(false);
                }
                for (one, other) in a.iter().zip(b.iter()) {
                    if !self.equal(one, other, depth + 1)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            (Value::Object(a), Value::Object(b)) => {
                if a.len() != b.len() {
                    return Ok(false);
                }
                for (name, one) in a.iter() {
                    let Some(other) = b.get(name) else { return Ok(false) };
                    if !self.equal(one, other, depth + 1)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            _ => {
                let zone = self.world.moment.zone;
                Ok(full_text(a, zone) == full_text(b, zone))
            }
        }
    }

    fn same_target(&self, a: &str, b: &str) -> bool {
        a == b || self.leads_to(a).is_some_and(|file| self.leads_to(b) == Some(file))
    }

    fn equals_text(&self, value: &Value, text: &Text) -> bool {
        match value {
            Value::Date(date) => self.date(text).is_some_and(|other| other.at == date.at),
            Value::Link(link) => match read_link(text) {
                Some(other) => self.same_target(&link.target, &other.target),
                None => link.target == *text,
            },
            _ => false,
        }
    }
}

/// A `Duration`, or a text that is one.
fn as_duration(value: &Value) -> Option<Duration> {
    match value {
        Value::Duration(duration) => Some(*duration),
        Value::Text(text) => read_duration(text),
        _ => None,
    }
}

fn wrong(sign: &str, a: &Value, b: &Value) -> Fault {
    Fault::said(format!("\"{sign}\" does not work on {} and {}.", a.kind().name(), b.kind().name()))
}

fn minus(value: Value) -> Answer {
    match value {
        Value::Null => Ok(Value::Null),
        Value::Number(number) => Ok(Value::Number(0.0 - number)),
        Value::Duration(Duration { ms, months }) => {
            Ok(Value::Duration(Duration { ms: 0.0 - ms, months: 0.0 - months }))
        }
        other => Err(Fault::said(format!("\"-\" does not work on {}.", other.kind().name()))),
    }
}

fn multiply(sign: Sign, a: &Value, b: &Value) -> Answer {
    let written = match sign {
        Sign::Times => "*",
        Sign::Divided => "/",
        _ => "%",
    };
    match (a, b) {
        (Value::Null, _) | (_, Value::Null) => Ok(Value::Null),
        (Value::Number(a), Value::Number(b)) => Ok(finite(match sign {
            Sign::Times => a * b,
            Sign::Divided => a / b,
            _ => a % b,
        })),
        (Value::Duration(a), Value::Number(b)) if sign != Sign::Rest => {
            let by = if sign == Sign::Times { *b } else { 1.0 / b };
            let longer = Duration { ms: a.ms * by + 0.0, months: a.months * by + 0.0 };
            let there = longer.ms.is_finite() && longer.months.is_finite();
            Ok(if there { Value::Duration(longer) } else { Value::Null })
        }
        (Value::Number(_), Value::Duration(_)) if sign == Sign::Times => {
            Err(Fault::said("Write the duration first, such as duration(\"5h\") * 2."))
        }
        _ => Err(wrong(written, a, b)),
    }
}

pub(crate) fn checked(text: Text) -> Result<Text, Fault> {
    if text.units() > MAX_TEXT { Err(Fault::said("The text is too long.")) } else { Ok(text) }
}

/* ---- what the others use ---- */

/// A formula or a filter, ready to run.
#[derive(Debug)]
pub(crate) struct Compiled(Tree);

pub(crate) fn compile(source: &str) -> Result<Compiled, Unread> {
    parse(source).map(Compiled)
}

impl Compiled {
    fn run(&self, context: &Context<'_>) -> Answer {
        context.run(&self.0, &Scope { value: Value::Null, index: Value::Null, acc: Value::Null })
    }

    /// Its value. What goes wrong is one too.
    pub(crate) fn value(&self, context: &Context<'_>) -> Answer {
        context.safely(|| self.run(context))
    }
}

/// A formula of a base, or why it has no value.
#[derive(Debug)]
enum Formula {
    Ready(Compiled),
    Problem(Text),
}

impl Formula {
    fn run(&self, context: &Context<'_>) -> Answer {
        match self {
            Formula::Ready(compiled) => compiled.run(context),
            Formula::Problem(message) => Err(Fault::Said(message.clone())),
        }
    }
}

/// All formulas of a base. One that cannot be read gives its problem as an error
/// in every cell, also in those of the formulas that ask for it.
#[derive(Debug, Default)]
pub(crate) struct Formulas(IndexMap<Text, Formula>);

impl Formulas {
    pub(crate) fn new<'t>(sources: impl IntoIterator<Item = (&'t Text, &'t Text)>) -> Formulas {
        let mut asks: HashMap<Text, IndexSet<Text>> = HashMap::new();
        let mut formulas: IndexMap<Text, Formula> = IndexMap::new();
        for (name, source) in sources {
            let formula = match parse(source) {
                Ok(tree) => {
                    let mut asked = IndexSet::new();
                    formulas_in(&tree, &mut asked);
                    asks.insert(name.clone(), asked);
                    Formula::Ready(Compiled(tree))
                }
                Err(message) => Formula::Problem(message.into()),
            };
            formulas.insert(name.clone(), formula);
        }
        for (name, formula) in &mut formulas {
            if let Some(circle) = asks.contains_key(name).then(|| circle_of(name, &asks)).flatten() {
                let message = format!("The formula goes round in a circle: {}.", circle.join(", "));
                *formula = Formula::Problem(message.into());
            }
        }
        Formulas(formulas)
    }
}

/// The shortest way from a formula back to itself.
fn circle_of<'t>(name: &'t Text, asks: &'t HashMap<Text, IndexSet<Text>>) -> Option<Vec<&'t str>> {
    let mut from: HashMap<&Text, &Text> = HashMap::new();
    let mut next = vec![name];
    let mut done = 0;
    while let Some(one) = next.get(done).copied() {
        done += 1;
        for asked in asks.get(one).into_iter().flatten() {
            if asked == name {
                let mut way = vec![name.as_str()];
                let mut at = one;
                while at != name {
                    way.push(at);
                    at = from[at];
                }
                way.push(name);
                way.reverse();
                return Some(way);
            }
            if !from.contains_key(asked) {
                from.insert(asked, one);
                next.push(asked);
            }
        }
    }
    None
}

/// How the kinds a function works on are told, where it does not work on this one.
pub(crate) fn not_for(name: &str, value: &Value, on_lists: bool) -> Fault {
    // The usual cause: a property that is a list in one note and a single value in the next.
    let hint = if on_lists && value.kind() != Kind::List { " Put list(…) around it to make it one." } else { "" };
    Fault::said(format!("\"{name}\" does not work on {}.{hint}", value.kind().name()))
}

/// One formula for one file, by its place among those of the vault. What goes
/// wrong while it runs is an error value; a sentence is why it cannot be read.
pub fn work_out(
    formula: &str,
    file: usize,
    own: Option<usize>,
    vault: &dyn Vault,
    at: &Moment,
) -> Result<Value, String> {
    let compiled = compile(formula)?;
    let world = World::new(vault, at);
    let formulas = Formulas::default();
    let own = own.map(|own| &world.files[own]);
    let context = Context::new(&world, &world.files[file], own, &formulas, STEPS);
    Ok(compiled.value(&context).unwrap_or_else(|_| Value::error(TOO_LONG)))
}
