//! A view of a base, worked out: which files, in which order, in which groups.
//!
//! The filters run for every file, and the cells only when somebody asks for
//! them (`Table::cells`): of 5,000 rows an answer holds a few dozen.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::time::Duration as Time;

use indexmap::{IndexMap, IndexSet};

use crate::eval::{Compiled, Context, Fault, Formulas, STEPS, World, compile};
use crate::facts::{Facts, Moment, Vault};
use crate::file::{Base, Filter, Named, Sort, View};
use crate::functions::number_of;
use crate::paths::display_name;
use crate::summaries::summarize;
use crate::value::{
    Link, List, Text, Value, alphabet, by_units, compare_values, from_text, read_link, shown, sort_by, trim,
};

/// Said when a view is given up.
pub const TAKES_TOO_LONG: &str = "This view takes too long to work out, so it is not shown.";

/// All cells and summaries of a view together. Each is within its limits, and so
/// are 200 formulas; what they make for 5,000 files need not be.
const MAX_KEPT: usize = 16 * 1024 * 1024;

/// About what it takes to keep a value under its name, on top of the value.
const KEEPING: usize = 64;

/// What a summary may cost for each value that goes into it, on top of a cell.
const STEPS_FOR_EACH: f64 = 50.0;

/// How long a view over so many files may take. `Moment::stop` says yes after that.
pub fn longest(files: usize) -> Time {
    Time::from_secs(2) + Time::from_micros(500).saturating_mul(u32::try_from(files).unwrap_or(u32::MAX))
}

/// Why there are no rows, where that is not because none fit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failed {
    /// A filter cannot be read. Without it a view would show files it is meant to keep out.
    Filter,
    TooLong,
}

#[derive(Debug, Clone)]
pub struct Group {
    /// The value as shown; nothing for the files without one.
    pub key: Option<Text>,
    /// Empty when the view is not grouped.
    pub label: Text,
    pub value: Value,
    /// The files, by their places in `Vault::files`.
    pub rows: Vec<usize>,
    /// Of all rows of the group, also those behind the limit.
    pub summaries: Named<Value>,
}

/// What a view shows.
pub struct Table<'a> {
    /// The properties that are shown, by their ids.
    pub columns: Vec<Text>,
    /// One with the key nothing and an empty label when the view is not grouped.
    pub groups: Vec<Group>,
    /// After the filters, before the limit.
    pub total: usize,
    pub shown: usize,
    pub summaries: Named<Value>,
    /// What the reader has to know: first among them why there are no rows.
    pub problems: Vec<String>,
    pub failed: Option<Failed>,
    /// The first file a filter failed for, and what was wrong there.
    pub left_out: Option<(usize, Text)>,
    reader: Reader<'a>,
}

impl Table<'_> {
    /// The rows in their order, through all groups.
    pub fn rows(&self) -> impl Iterator<Item = usize> {
        self.groups.iter().flat_map(|group| group.rows.iter().copied())
    }

    /// A value of a row. It fails when the view takes too long or too much (`TAKES_TOO_LONG`).
    pub fn value(&self, row: usize, id: &str) -> Result<Value, &'static str> {
        self.reader.value(row, id).map_err(|_| TAKES_TOO_LONG)
    }

    /// What a cell shows. A note goes by its name everywhere, and not by that of its file.
    pub fn cell(&self, row: usize, id: &str) -> Result<Text, &'static str> {
        if id == "file.name" {
            return Ok(display_name(&self.reader.world.files[row].path).into());
        }
        self.value(row, id).map(|value| shown(&value, self.reader.world.moment.zone))
    }

    /// The columns of a row as they are shown.
    pub fn cells(&self, row: usize) -> Result<Vec<Text>, &'static str> {
        self.columns.iter().map(|id| self.cell(row, id)).collect()
    }
}

/* ---- values ---- */

/// The files of one run of a view as rows.
struct Reader<'a> {
    world: World<'a>,
    own: Option<usize>,
    formulas: Formulas,
    /// A summary is of all the files and of none, so there is no file for `file` to mean.
    nobody: Facts,
    /// A value once asked for stays: `random()` in a group is the same as in the
    /// cell. Not those of the notes, which are found as quickly as they would be here.
    known: RefCell<HashMap<Text, HashMap<usize, Value>>>,
    kept: Cell<usize>,
}

impl Reader<'_> {
    fn context<'c>(&'c self, file: &'c Facts, steps: f64) -> Result<Context<'c>, Fault> {
        self.world.look_now()?;
        Ok(Context::new(&self.world, file, self.own.map(|own| &self.world.files[own]), &self.formulas, steps))
    }

    fn fresh(&self, row: usize, id: &str) -> Result<Value, Fault> {
        let value = self.context(&self.world.files[row], STEPS)?.property_by_id(id)?;
        if id.starts_with("note.") {
            return Ok(value);
        }
        let value = if let Value::Text(text) = &value { Value::Text(text.alone()) } else { value };
        self.keep(&value)?;
        Ok(value)
    }

    fn value(&self, row: usize, id: &str) -> Result<Value, Fault> {
        if id.starts_with("note.") {
            return self.fresh(row, id);
        }
        if let Some(value) = self.known.borrow().get(id).and_then(|column| column.get(&row)) {
            return Ok(value.clone());
        }
        let value = self.fresh(row, id)?;
        self.known.borrow_mut().entry(id.into()).or_default().insert(row, value.clone());
        Ok(value)
    }

    fn keep(&self, value: &Value) -> Result<(), Fault> {
        let kept = self.kept.get() + KEEPING + weight(value, MAX_KEPT);
        if kept > MAX_KEPT {
            return Err(Fault::Stopped);
        }
        self.kept.set(kept);
        Ok(())
    }

    fn shown(&self, value: &Value) -> Text {
        shown(value, self.world.moment.zone)
    }
}

/// About how many bytes a value takes, counted no further than `most`.
fn weight(value: &Value, most: usize) -> usize {
    let mut bytes = 0;
    let mut waiting = vec![value];
    // A list that stands in a list many times is there once, and so is a text with many parts.
    let mut seen: HashSet<*const u8> = HashSet::new();
    while let Some(value) = waiting.pop() {
        bytes += size_of::<Value>();
        let mut held = |text: &Text| {
            let (place, length) = text.held();
            if seen.insert(place) { length } else { 0 }
        };
        match value {
            Value::Text(text)
            | Value::File(text)
            | Value::Image(text)
            | Value::Icon(text)
            | Value::Html(text)
            | Value::Error(text) => bytes += held(text),
            Value::Link(link) => bytes += held(&link.target) + link.display.as_ref().map_or(0, &mut held),
            Value::List(items) if seen.insert(items.as_ptr().cast()) => waiting.extend(items.iter()),
            Value::Object(entries) => {
                for (i, (name, item)) in entries.iter().enumerate() {
                    if i == 0 && !seen.insert(std::ptr::from_ref(item).cast()) {
                        break;
                    }
                    bytes += size_of::<Text>() + name.len();
                    waiting.push(item);
                }
            }
            _ => {}
        }
        if bytes > most {
            break;
        }
    }
    bytes
}

/* ---- filters ---- */

/// Nothing: the filter failed for this file.
type Said = Option<bool>;

enum Test {
    Formula(Compiled),
    /// The parts are asked until one gives `settles`. One that failed settles
    /// nothing: a file that another part keeps out is out, whichever comes first.
    Until {
        parts: Vec<Test>,
        settles: bool,
        not: bool,
    },
}

impl Test {
    /// Nothing for a filter with nothing in it, such as a group somebody has just added: it keeps no file out.
    fn of(filter: &Filter) -> Result<Option<Test>, String> {
        let (filters, settles, not) = match filter {
            Filter::Text(text) if trim(text).is_empty() => return Ok(None),
            Filter::Text(text) => return compile(text).map(|compiled| Some(Test::Formula(compiled))),
            Filter::And(filters) => (filters, false, false),
            Filter::Or(filters) => (filters, true, false),
            Filter::Not(filters) => (filters, true, true),
        };
        let mut parts = Vec::with_capacity(filters.len());
        for filter in filters {
            parts.extend(Test::of(filter)?);
        }
        Ok((!parts.is_empty()).then_some(Test::Until { parts, settles, not }))
    }

    fn ask(&self, context: &Context<'_>) -> Result<Said, Fault> {
        match self {
            Test::Formula(compiled) => {
                context.world.look_now()?;
                context.refill(STEPS);
                Ok(match compiled.value(context)? {
                    Value::Error(_) => None,
                    value => Some(value.is_truthy()),
                })
            }
            Test::Until { parts, settles, not } => {
                let mut failed = false;
                for part in parts {
                    match part.ask(context)? {
                        Some(answer) if answer == *settles => return Ok(Some(settles ^ not)),
                        Some(_) => {}
                        None => failed = true,
                    }
                }
                Ok((!failed).then_some(!settles ^ not))
            }
        }
    }

    /// What `ask` failed of, the first of it.
    fn why(&self, context: &Context<'_>) -> Result<Option<Text>, Fault> {
        match self {
            Test::Formula(compiled) => {
                context.refill(STEPS);
                Ok(match compiled.value(context)? {
                    Value::Error(message) => Some(message),
                    _ => None,
                })
            }
            Test::Until { parts, .. } => {
                for part in parts {
                    if let Some(why) = part.why(context)? {
                        return Ok(Some(why));
                    }
                }
                Ok(None)
            }
        }
    }
}

/* ---- order ---- */

/// Equal values have the same place. Nothing goes last in both directions, so it has none.
type Place = Option<usize>;

fn sorted(rows: Vec<usize>, view: &View, reader: &Reader<'_>) -> Result<Vec<usize>, Fault> {
    let zone = reader.world.moment.zone;
    let look = || reader.world.look_now();
    let mut places: HashMap<usize, Vec<Place>> = rows.iter().map(|row| (*row, Vec::new())).collect();
    for Sort { property, .. } in &view.sort {
        let before = reader.kept.get();
        let mut values = Vec::with_capacity(rows.len());
        for row in &rows {
            values.push((*row, reader.fresh(*row, property)?));
        }
        let values = sort_by(values, |(_, a), (_, b)| compare_values(a, b, zone), look)?;
        let mut place = 0;
        for (i, (row, value)) in values.iter().enumerate() {
            if i > 0 && compare_values(&values[i - 1].1, value, zone).is_ne() {
                place = i;
            }
            places.get_mut(row).expect("one for each row").push((!value.is_empty()).then_some(place));
        }
        // They go again: only their places were wanted.
        reader.kept.set(before);
    }

    let path = |row: usize| reader.world.files[row].path.as_str();
    let compare = |a: &usize, b: &usize| {
        for ((mine, other), sort) in places[a].iter().zip(&places[b]).zip(&view.sort) {
            let order = match (mine, other) {
                (Some(mine), Some(other)) if sort.descending => other.cmp(mine),
                (Some(mine), Some(other)) => mine.cmp(other),
                (mine, other) => mine.is_none().cmp(&other.is_none()),
            };
            if order.is_ne() {
                return order;
            }
        }
        alphabet().compare(path(*a), path(*b)).then_with(|| by_units(path(*a), path(*b)))
    };
    sort_by(rows, compare, look)
}

/* ---- groups ---- */

/// A group before its rows are cut to the limit.
struct Gathered {
    key: Option<Text>,
    value: Value,
    rows: Vec<usize>,
}

/// The value of a group no file is in, of which only the text is known. It gets
/// the kind of the `others`.
fn value_like(key: &Text, others: &[Value], zone: crate::dates::Zone) -> Value {
    let all = |test: fn(&Value) -> bool| !others.is_empty() && others.iter().all(test);
    if all(|value| matches!(value, Value::Number(_)))
        && let Some(number) = number_of(key)
    {
        return Value::Number(number);
    }
    if all(|value| matches!(value, Value::Bool(_))) && (key.as_str() == "true" || key.as_str() == "false") {
        return Value::Bool(key.as_str() == "true");
    }
    if all(|value| matches!(value, Value::Link(_))) {
        return Value::Link(read_link(key).unwrap_or_else(|| Link { target: key.clone(), display: None }));
    }
    if all(|value| matches!(value, Value::List(_))) {
        return key.split(',').map(|item| Value::from(trim(item))).collect::<Vec<_>>().into();
    }
    from_text(key, zone)
}

fn gather(rows: Vec<usize>, view: &View, reader: &Reader<'_>) -> Result<Vec<Gathered>, Fault> {
    let Some(Sort { property, descending }) = &view.group_by else {
        return Ok(vec![Gathered { key: None, value: Value::Null, rows }]);
    };
    let zone = reader.world.moment.zone;
    let mut found: IndexMap<Option<Text>, Gathered> = IndexMap::new();
    for row in rows {
        let value = reader.value(row, property)?;
        let key = Some(reader.shown(&value)).filter(|key| !key.is_empty());
        let group = found.entry(key.clone()).or_insert_with(|| {
            let value = if key.is_none() { Value::Null } else { value };
            Gathered { key, value, rows: Vec::new() }
        });
        group.rows.push(row);
    }

    let Some(order) = &view.group_order else {
        let compare = |a: &Gathered, b: &Gathered| {
            let (first, second) =
                if *descending && !a.value.is_empty() && !b.value.is_empty() { (b, a) } else { (a, b) };
            let name = |group: &Gathered| group.key.clone().unwrap_or_default();
            compare_values(&first.value, &second.value, zone).then_with(|| by_units(&name(a), &name(b)))
        };
        return sort_by(found.into_values().collect(), compare, || reader.world.look_now());
    };

    let mut others: Vec<Value> =
        found.values().filter(|group| group.key.is_some()).map(|group| group.value.clone()).collect();
    if others.is_empty() && property.starts_with("note.") {
        // Every column may be empty by now: then what the property is in any other file tells its kind.
        for row in 0..reader.world.files.len() {
            let value = reader.fresh(row, property)?;
            if !reader.shown(&value).is_empty() {
                others.push(value);
            }
        }
    }
    let order: IndexSet<&Option<Text>> = order.iter().collect();
    let mut taken: HashSet<Text> = HashSet::new();
    let mut groups = Vec::with_capacity(order.len());
    for wanted in &order {
        let Some(key) = wanted else {
            let none = found.shift_remove(*wanted);
            groups.push(none.unwrap_or(Gathered { key: None, value: Value::Null, rows: Vec::new() }));
            continue;
        };
        let mut group = found.get(*wanted).map(|group| (group.value.clone(), group.rows.clone()));
        if group.is_none() {
            // Another program may write the group as the notes do: `[[Ann]]`, and not the `Ann` that is shown.
            let shown = reader.shown(&from_text(key, zone));
            if (shown != *key && order.contains(&Some(shown.clone()))) || !taken.insert(shown.clone()) {
                continue;
            }
            group = found.get(&Some(shown)).map(|group| (group.value.clone(), group.rows.clone()));
        }
        let (value, rows) = group.unwrap_or_else(|| (value_like(key, &others, zone), Vec::new()));
        groups.push(Gathered { key: Some(key.clone()), value, rows });
    }
    Ok(groups)
}

/* ---- summaries ---- */

enum Summary<'a> {
    /// One of the base's own goes first, also when it is called as one of ours.
    Own(Result<Compiled, String>),
    Ours(&'a Text),
}

impl Summary<'_> {
    fn of(&self, values: Vec<Value>, reader: &Reader<'_>) -> Result<Value, Fault> {
        match self {
            Summary::Own(Err(message)) => Ok(Value::error(message.as_str())),
            Summary::Own(Ok(compiled)) => {
                // What is enough for a cell is not for a formula that goes over the values of every file.
                let steps = STEPS + STEPS_FOR_EACH * values.len() as f64;
                let mut context = reader.context(&reader.nobody, steps)?;
                context.values = Some(Value::List(List::from(values)));
                compiled.value(&context)
            }
            Summary::Ours(name) => {
                let value = summarize(name, &values, reader.world.moment.zone);
                Ok(value.unwrap_or_else(|| Value::error(format!("This base has no summary called \"{name}\"."))))
            }
        }
    }
}

/* ---- the view ---- */

/// The rows of the view at the place `view`, in their groups. `own` is the file
/// that `this` means, by its place in `Vault::files`.
///
/// The formulas of an AI or of a stranger's base go through many calls deep:
/// up to 1.5 MB of the stack are used, which every thread of Rust has.
pub fn run<'a>(base: &Base, view: usize, own: Option<usize>, vault: &'a dyn Vault, at: &'a Moment<'a>) -> Table<'a> {
    let mut table = Table {
        columns: Vec::new(),
        groups: Vec::new(),
        total: 0,
        shown: 0,
        summaries: Named::new(),
        problems: Vec::new(),
        failed: None,
        left_out: None,
        reader: Reader {
            world: World::new(vault, at),
            own,
            // One that cannot be read says so in its cells, and stops nothing else.
            formulas: Formulas::new(&base.formulas),
            nobody: Facts::default(),
            known: RefCell::default(),
            kept: Cell::new(0),
        },
    };
    let Some(view) = base.views.get(view) else { return table };
    table.columns.clone_from(&view.order);

    let mut tests = Vec::new();
    for (filter, of) in [(&base.filters, "all views"), (&view.filters, "this view")] {
        match filter.as_ref().map_or(Ok(None), Test::of) {
            Ok(test) => tests.extend(test),
            Err(message) => table.problems.push(format!("The filter of {of} cannot be read: {message}")),
        }
    }
    if !table.problems.is_empty() {
        table.failed = Some(Failed::Filter);
        return table;
    }
    if fill(&mut table, &Test::Until { parts: tests, settles: false, not: false }, base, view).is_err() {
        // What there is of it by now is not what the view shows.
        table.groups.clear();
        table.summaries.clear();
        (table.total, table.shown) = (0, 0);
        table.problems = vec![TAKES_TOO_LONG.to_string()];
        table.failed = Some(Failed::TooLong);
    }
    table
}

fn fill(table: &mut Table<'_>, passes: &Test, base: &Base, view: &View) -> Result<(), Fault> {
    let reader = &table.reader;
    let mut rows = Vec::new();
    let mut failed = 0;
    for (row, facts) in reader.world.files.iter().enumerate() {
        match passes.ask(&reader.context(facts, STEPS)?)? {
            Some(true) => rows.push(row),
            Some(false) => {}
            None => {
                if failed == 0 {
                    table.left_out = passes.why(&reader.context(facts, STEPS)?)?.map(|why| (row, why));
                }
                failed += 1;
            }
        }
    }
    match failed {
        0 => {}
        1 => table.problems.push("1 file was left out because the filter failed for it.".to_string()),
        _ => table.problems.push(format!("{failed} files were left out because the filter failed for them.")),
    }

    let summaries: Vec<(&Text, Summary<'_>)> = view
        .summaries
        .iter()
        .map(|(id, name)| {
            let own = base.summaries.get(name).map(|source| Summary::Own(compile(source)));
            (id, own.unwrap_or(Summary::Ours(name)))
        })
        .collect();
    let summarise = |rows: &[usize]| -> Result<Named<Value>, Fault> {
        let mut found = Named::new();
        for (id, summary) in &summaries {
            let values = rows.iter().map(|row| reader.value(*row, id)).collect::<Result<Vec<_>, _>>()?;
            let value = summary.of(values, reader)?;
            // Many groups with many summaries each are more than all their rows.
            reader.keep(&value)?;
            found.insert((*id).clone(), value);
        }
        Ok(found)
    };

    table.total = rows.len();
    table.summaries = summarise(&rows)?;
    let mut left = view.limit.unwrap_or(usize::MAX);
    for Gathered { key, value, mut rows } in gather(sorted(rows, view, reader)?, view, reader)? {
        let summaries = summarise(&rows)?;
        rows.truncate(left);
        left -= rows.len();
        table.shown += rows.len();
        // Emptied by the limit alone, and nobody asked for it by name: only a heading over nothing.
        if view.group_by.is_some() && view.group_order.is_none() && rows.is_empty() {
            continue;
        }
        let label = match &key {
            _ if view.group_by.is_none() => Text::default(),
            None => "None".into(),
            Some(key) => Some(reader.shown(&value)).filter(|label| !label.is_empty()).unwrap_or_else(|| key.clone()),
        };
        table.groups.push(Group { key, label, value, rows, summaries });
    }
    Ok(())
}
