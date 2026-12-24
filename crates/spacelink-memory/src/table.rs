//! `table`: notes as rows by their properties. A `.base` file says which, or a
//! filter in the call does, or both. The language is in `spacelink-bases`; here
//! a base is found, and what comes out is written down.
//!
//! What cells, headings and groups say is what the notes say. It is kept to its
//! place in the table, and nothing in it can become a picture where an AI app
//! puts the table: its address would be asked for on opening, and can hold what
//! another note says.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::time::Instant;

use chrono::Local;
use spacelink_bases::{Base, Failed, Moment, TAKES_TOO_LONG, Table, Vault as _, Zone, asked, longest, read_base, run};
use spacelink_server::common::util::random_hex;

use crate::access::key;
use crate::client::{Text, VaultError};
use crate::index::Index;
use crate::memory::{Answer, View, failed, many};
use crate::tasks::quotable;
use crate::text;

/// What is asked for. An empty text was not given.
#[derive(Debug, Clone, Copy, Default)]
pub struct Asked<'a> {
    /// A `.base` file, with `#View` for one of its views.
    pub base: &'a str,
    pub filter: &'a str,
    pub columns: &'a str,
    pub sort: &'a str,
    pub offset: usize,
}

/// The most letters a cell shows.
const LONGEST_CELL: usize = 200;
/// The most bases or views that are named when another was asked for.
const NAMED: usize = 10;
/// As many properties, when none is called as the filter says.
const PROPERTIES: usize = 15;
/// What a formula may go down into itself needs more room than a thread has by itself,
/// and on Windows the first thread has the least.
const STACK: usize = 8 << 20;

/// Does it where there is room for a base, however deep it is.
pub(crate) fn with_room<T: Send>(act: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|scope| {
        let thread = std::thread::Builder::new().stack_size(STACK).spawn_scoped(scope, act);
        match thread.expect("no thread could be started").join() {
            Ok(done) => done,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    })
}

/// Reads a base, or says what is wrong in the words behind its name.
pub(crate) fn base_of(text: &str) -> Result<Base, String> {
    with_room(|| read_base(text)).map_err(|why| ended(&why.to_string()))
}

/// With a full stop, once.
fn ended(sentence: &str) -> String {
    if sentence.ends_with(['.', '!', '?', '"']) { sentence.to_string() } else { format!("{sentence}.") }
}

/// What stands in one line and shows no picture.
pub(crate) fn plain(text: &str) -> String {
    let is_end = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
    let parts: Vec<&str> = text.split(is_end).map(str::trim).filter(|part| !part.is_empty()).collect();
    let line = parts.join(" ");
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match (c, chars.peek()) {
            ('<', Some(next)) if next.is_ascii_alphabetic() => out.push_str("&lt;"),
            ('!', Some('[')) => out.push_str("&#33;"),
            _ => out.push(c),
        }
    }
    out
}

/// The same for a cell of a Markdown table. The signs before a `|` are doubled, or
/// `\|` would read as a `\` and then the end of the cell.
fn cell(text: &str, most: usize) -> String {
    let start = text.trim_start();
    let cut = start.char_indices().nth(most).map(|(at, _)| at);
    let text = plain(&start[..cut.unwrap_or(start.len())]);
    let mut out = String::with_capacity(text.len());
    let mut signs = 0;
    for c in text.chars() {
        if c == '|' {
            out.push_str(&"\\".repeat(signs + 1));
        }
        signs = if c == '\\' { signs + 1 } else { 0 };
        out.push(c);
    }
    if cut.is_some() {
        out.push('…');
    }
    out
}

fn line(cells: impl IntoIterator<Item = String>) -> String {
    format!("| {} |\n", cells.into_iter().collect::<Vec<_>>().join(" | "))
}

/// The bases, the one changed last first.
fn bases(index: &Index) -> Vec<&str> {
    let mut bases: Vec<_> = index.files().values().filter(|file| is_base(&file.path)).collect();
    bases.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.path.cmp(&b.path)));
    bases.into_iter().map(|file| file.path.as_str()).collect()
}

pub(crate) fn is_base(path: &str) -> bool {
    path.len() > 5 && path.as_bytes()[path.len() - 5..].eq_ignore_ascii_case(b".base")
}

pub(crate) fn is_canvas(path: &str) -> bool {
    path.len() > 7 && path.as_bytes()[path.len() - 7..].eq_ignore_ascii_case(b".canvas")
}

/// The file of one of these that `name` means, with or without its ending: by its
/// path, or by the end of it, as a note is found.
pub(crate) fn file_called<'a>(files: impl Iterator<Item = &'a str>, name: &str, ending: &str) -> Option<&'a str> {
    let name = name.trim();
    let name = name.strip_prefix("[[").and_then(|link| link.strip_suffix("]]")).unwrap_or(name);
    let has_it = name.len() > ending.len()
        && name.is_char_boundary(name.len() - ending.len())
        && name[name.len() - ending.len()..].eq_ignore_ascii_case(ending);
    let full = if has_it { name.to_string() } else { format!("{name}{ending}") };
    let wanted = key(&full)?;
    let fits = files.filter_map(|path| {
        let own = key(path)?;
        let elsewhere = own != wanted;
        own.ends_with(&wanted).then_some(((path != full, elsewhere, own.len(), path), path))
    });
    fits.min_by(|(a, _), (b, _)| a.cmp(b)).map(|(_, path)| path)
}

impl View<'_> {
    /// The base that is meant, and the name of a view when one is said.
    fn base_called<'n>(&self, name: &'n str) -> Result<(&str, Option<&'n str>), String> {
        let name = name.trim();
        let name = name.strip_prefix("[[").and_then(|link| link.strip_suffix("]]")).unwrap_or(name);
        let there = |name: &str| {
            let path = self.inside(name).ok()?;
            file_called(bases(self.index).into_iter(), &path, ".base")
        };
        // A `#` may be part of a name too, so the longest name that is there counts.
        if let Some(path) = there(name) {
            return Ok((path, None));
        }
        for (at, _) in name.rmatch_indices('#') {
            if let Some(path) = there(&name[..at]) {
                return Ok((path, Some(name[at + 1..].trim()).filter(|view| !view.is_empty())));
            }
        }
        let asked = name.split('#').next().unwrap_or(name).trim();
        let named = if is_base(asked) { asked.to_string() } else { format!("{asked}.base") };
        Err(self.maybe_waits(&named, self.no_base(asked)))
    }

    fn no_base(&self, name: &str) -> String {
        let mut there = bases(self.index);
        there.truncate(NAMED);
        let others = if there.is_empty() { String::new() } else { format!(" Those you can: {}.", there.join(", ")) };
        format!("There is no base \"{name}\" you can read.{others}")
    }

    pub(crate) fn table(&self, asked_for: &Asked<'_>, budget: usize) -> Answer {
        let Asked { base, filter, columns, sort, .. } = *asked_for;
        if base.trim().is_empty() {
            let base = asked(filter, columns, sort)?;
            return self.rows(&base, None, "", asked_for, budget);
        }
        let (path, view) = self.base_called(base)?;
        let name = crate::index::title(path);
        let name = if is_base(name) { &name[..name.len() - 5] } else { name };
        let text = match self.vault.read(path) {
            Ok(Text { text, .. }) => text,
            Err(VaultError::NotFound) => return Err(self.no_base(path)),
            Err(error) => return Err(failed(path, &error)),
        };
        let base = base_of(&text).map_err(|why| format!("\"{path}\" cannot be read. {}", plain(&why)))?;
        let nth = match view {
            None => 0,
            Some(view) => base.view_called(view).ok_or_else(|| {
                let views = base.views.iter().map(|view| plain(&view.name)).collect::<Vec<_>>();
                let more = if views.len() > NAMED * 2 { ", …" } else { "" };
                let views = views[..views.len().min(NAMED * 2)].join(", ");
                format!("\"{name}\" has no view \"{}\". Its views: {views}{more}.", plain(view))
            })?,
        };
        let head =
            format!("{path}, view \"{}\": ", base.views.get(nth).map_or("Table".into(), |view| plain(&view.name)));
        let base = base.narrowed(nth, filter, columns, sort)?;
        self.rows(&base, Some(path), &head, asked_for, budget)
    }

    /// `base` has one view, which is worked out. `head` says what it is.
    fn rows(&self, base: &Base, own: Option<&str>, head: &str, asked: &Asked<'_>, budget: usize) -> Answer {
        let too_long =
            || format!("{TAKES_TOO_LONG} A narrower filter, such as file.inFolder(\"Work\"), may help: put it first.");
        let files = self.index.facts();
        let (begun, most) = (Instant::now(), longest(self.index.known().len()));
        let stop = || begun.elapsed() > most || (self.stopped)();
        // The first 13 digits of it are as many as a number holds exactly.
        let random = || u64::from_str_radix(&random_hex(8)[..13], 16).unwrap_or(0) as f64 / (1_u64 << 52) as f64;
        let moment = Moment { now: Local::now().fixed_offset(), zone: Zone::Local, random: &random, stop: &stop };
        let own_place = own.and_then(|path| self.index.known().place(path));
        let table = run(base, 0, own_place, &files, &moment);
        let mut out = String::new();
        // About filters above all: without them more rows are there than was meant.
        for problem in base.warnings.iter().chain(&table.problems) {
            let problem = plain(problem);
            if out.contains(&problem) {
                continue;
            }
            if text::tokens(&out) + text::tokens(&problem) > budget / 4 {
                out.push_str("There is more like this.\n");
                break;
            }
            let _ = writeln!(out, "{problem}");
        }
        match table.failed {
            Some(Failed::Filter) => return Err(out.trim_end().to_string()),
            Some(Failed::TooLong) => return Err(too_long()),
            None => {}
        }
        if let Some((row, why)) = &table.left_out {
            let _ = writeln!(out, "In {}: {}", plain(&files.files()[*row].path), plain(ended(why).as_str()));
        }
        if table.shown == 0 {
            let named = spacelink_bases::properties_in(asked.filter);
            out.push_str(&self.none_fit(&named, |own, named| own == named));
            return Ok(out);
        }
        if asked.offset >= table.shown {
            return Err(format!("There are only {}.", many(table.shown, "row")));
        }
        let paths: Vec<&str> = files.files().iter().map(|file| file.path.as_str()).collect();
        let of_rows: HashSet<&str> = table.rows().map(|row| paths[row]).chain(own).collect();
        let waits = self.waits_for_rows(&of_rows).map(|line| format!("\n{line}\n")).unwrap_or_default();
        let sums = sums(base, &table, budget / 4);
        let room = budget.saturating_sub(text::tokens(&format!("{out}{head}{waits}{sums}")) + 45);
        let (rows, end) = written(base, &table, &paths, asked.offset, room).map_err(|_| too_long())?;
        out.push_str(head);
        let _ = match asked.offset {
            0 => write!(out, "{end} of {}.", many(table.shown, "row")),
            from if from + 1 == end => write!(out, "row {end} of {}.", table.shown),
            from => write!(out, "rows {} to {end} of {}.", from + 1, table.shown),
        };
        if end < table.shown {
            let _ = write!(out, " Call again with offset {end} for the rest.");
        }
        if table.shown < table.total {
            let _ = write!(out, " {} fit, and the view shows no more of them.", table.total);
        }
        let _ = write!(out, "\n{rows}{sums}{waits}");
        Ok(out.trim_end().to_string())
    }
}

impl View<'_> {
    /// That nothing fits, and when no note has a property the filter names, which there
    /// are: a name that is only guessed would read as "there are none".
    pub(crate) fn none_fit(&self, named: &[String], same: impl Fn(&str, &str) -> bool) -> String {
        let mut out = format!("No notes fit. {} looked at.", were(self.index.len()));
        let mut there: HashMap<&str, usize> = HashMap::new();
        for note in self.index.notes().filter(|_| !named.is_empty()) {
            for (name, _) in note.own().properties.iter() {
                *there.entry(name).or_default() += 1;
            }
        }
        let missing: Vec<&String> = named.iter().filter(|named| !there.keys().any(|own| same(own, named))).collect();
        if let Some(first) = missing.first() {
            let _ = write!(out, " No note has the property \"{}\".", plain(&quotable(first, 40)));
            let mut there: Vec<(&str, usize)> = there.into_iter().collect();
            there.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let names: Vec<String> =
                there.iter().take(PROPERTIES).map(|(name, _)| plain(&quotable(name, 40))).collect();
            if !names.is_empty() {
                let more = if there.len() > names.len() { ", …" } else { "" };
                let _ = write!(out, " There are: {}{more}.", names.join(", "));
            }
        }
        out
    }
}

pub(crate) fn were(notes: usize) -> String {
    if notes == 1 { "1 note was".into() } else { format!("{notes} notes were") }
}

/// The rows from `offset` on that fit into `room`, never a part of one, and the place
/// after the last. One comes always, with shorter cells if it has to be.
fn written(
    base: &Base,
    table: &Table<'_>,
    paths: &[&str],
    offset: usize,
    room: usize,
) -> Result<(String, usize), &'static str> {
    // The whole path stands first, so that read_note can follow.
    let is_path = |id: &str| matches!(id, "file.name" | "file.path" | "file.file");
    let columns: Vec<&str> = table.columns.iter().map(|id| id.as_str()).filter(|id| !is_path(id)).collect();
    let mut most = LONGEST_CELL;
    loop {
        let heads = columns.iter().map(|id| cell(&base.heading(id), most));
        let heads = line(["file".to_string()].into_iter().chain(heads));
        let heads = format!("\n{heads}{}", line(vec!["---".to_string(); columns.len() + 1]));
        let (mut out, mut at, mut end) = (String::new(), 0, offset);
        let mut took = 0;
        'groups: for group in &table.groups {
            let from = offset.saturating_sub(at).min(group.rows.len());
            at += group.rows.len();
            let is_group = table.groups.len() > 1 || !group.label.is_empty();
            for (nth, row) in group.rows.iter().enumerate().skip(from) {
                let mut next = String::new();
                if nth == from {
                    if is_group {
                        let label = cell(&group.label, LONGEST_CELL);
                        let _ = write!(next, "\n## {label} ({})\n", many(group.rows.len(), "row"));
                    }
                    next.push_str(&heads);
                }
                let mut cells = vec![cell(paths[*row], usize::MAX)];
                for id in &columns {
                    cells.push(cell(&table.cell(*row, id)?, most));
                }
                next.push_str(&line(cells));
                let more = text::tokens(&next);
                if took + more > room && (end > offset || most > 5) {
                    break 'groups;
                }
                took += more;
                out.push_str(&next);
                end += 1;
            }
        }
        if end > offset {
            return Ok((out, end));
        }
        most /= 3;
    }
}

/// `Sum of amount: 4750`, one line for each, over all rows and not only those shown.
fn sums(base: &Base, table: &Table<'_>, room: usize) -> String {
    let mut out = String::new();
    for (id, value) in &table.summaries {
        let what = base.views.first().and_then(|view| view.summaries.get(id)).map(|name| plain(name));
        let what = what.unwrap_or_default();
        let value = spacelink_bases::shown(value, Zone::Local);
        let next = format!("\n{what} of {}: {}", plain(&base.heading(id)), cell(&value, LONGEST_CELL));
        if text::tokens(&out) + text::tokens(&next) > room {
            out.push_str("\nThere are more sums than fit here.");
            break;
        }
        out.push_str(&next);
    }
    if out.is_empty() { out } else { format!("{out}\n") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cell_stays_in_its_place() {
        assert_eq!(cell("a | b", 200), r"a \| b");
        assert_eq!(cell(r"a \| b", 200), r"a \\\| b");
        assert_eq!(cell("a\r\n  ## b\u{2028}c", 200), "a ## b c");
        assert_eq!(
            cell("![x](https://example.com/?q=1) <img src=x> 1 < 2", 200),
            "&#33;[x](https://example.com/?q=1) &lt;img src=x> 1 < 2"
        );
        assert_eq!(cell(&"é".repeat(300), 200), format!("{}…", "é".repeat(200)));
    }

    #[test]
    fn a_file_is_found_as_a_note_is() {
        let files = ["Work/Invoices.base", "Books.base", "work/deep/books.base"];
        let find = |name| file_called(files.into_iter(), name, ".base");
        assert_eq!(find("Work/Invoices.base"), Some("Work/Invoices.base"));
        assert_eq!(find("invoices"), Some("Work/Invoices.base"));
        assert_eq!(find("[[books]]"), Some("Books.base"));
        assert_eq!(find("deep/Books.BASE"), Some("work/deep/books.base"));
        assert_eq!(find("voices"), None);
        assert_eq!(find("Home/Books.base"), None);
    }
}
