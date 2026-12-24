//! A view that is asked for in three short texts, and not in a file: a filter,
//! columns and an order. And what is told an AI on top of the app's sentences,
//! since it writes formulas from memory, and that of other programs.

use crate::file::{Base, Filter, Sort, View, id_of};
use crate::functions::{Function, Method};
use crate::lex::{Token, Word, name_in, tokens_of};
use crate::parse::parse;
use crate::value::{Kind, Text, trim};

/// The base for a filter alone: over notes, unless the filter itself says which kind of file it wants.
pub fn asked(filter: &str, columns: &str, sort: &str) -> Result<Base, String> {
    let mut base = Base { views: vec![View::table()], ..Base::default() }.narrowed(0, filter, columns, sort)?;
    if !names_kind_of_file(filter) {
        let notes = Filter::Text("file.ext == \"md\"".into());
        base.filters = Some(match base.filters.take() {
            // First, as it is quick and keeps the other files out of the rest.
            Some(filter) => Filter::And(vec![notes, filter]),
            None => notes,
        });
    }
    Ok(base)
}

impl Base {
    /// Only the view at the place `view`, with a filter on top of its own, and
    /// with these columns and this order instead of its own. An empty text changes nothing.
    pub fn narrowed(&self, view: usize, filter: &str, columns: &str, sort: &str) -> Result<Base, String> {
        let mut view = self.views.get(view).cloned().unwrap_or_else(View::table);
        let mut base = Base { views: Vec::new(), ..self.clone() };
        if !trim(filter).is_empty() {
            parse(filter).map_err(|sentence| format!("The filter cannot be read: {}", explained_filter(&sentence)))?;
            let filter = Filter::Text(filter.into());
            base.filters = Some(match base.filters.take() {
                Some(own) => Filter::And(vec![own, filter]),
                None => filter,
            });
        }

        if !trim(columns).is_empty() {
            view.order = vec!["file.name".into()];
            for column in split(columns, "columns")? {
                let id = column_of(&mut base, column, "column")?;
                if !view.order.contains(&id) {
                    view.order.push(id);
                }
            }
        }

        if !trim(sort).is_empty() {
            view.sort.clear();
            for part in split(sort, "sort")? {
                let (part, descending) = direction_of(part);
                view.sort.push(Sort { property: column_of(&mut base, part, "sort")?, descending });
            }
        }
        base.views.push(view);
        Ok(base)
    }

    /// What stands over a column.
    pub fn heading(&self, id: &str) -> Text {
        if let Some(name) = self.display_names.get(id).filter(|name| !name.is_empty()) {
            return name.clone();
        }
        let known = match id {
            "file.name" => "Name",
            "file.basename" => "Name without extension",
            "file.path" => "Path",
            "file.folder" => "Folder",
            "file.ext" => "Extension",
            "file.size" => "Size",
            "file.mtime" => "Modified time",
            "file.ctime" => "Created time",
            "file.tags" => "Tags of the file",
            "file.links" => "Links",
            "file.embeds" => "Embeds",
            _ => id.split_once('.').map_or(id, |(_, name)| name),
        };
        known.into()
    }
}

/// The properties of a note that `formula` names, each once.
pub fn properties_in(formula: &str) -> Vec<String> {
    let tokens = tokens_of(formula).unwrap_or_default();
    let word = |nth: usize| tokens.get(nth).map(|token| &token.word);
    let mut found = Vec::new();
    for (nth, token) in tokens.iter().enumerate() {
        let Word::Name(name) = &token.word else { continue };
        let behind_dot = nth > 0 && matches!(word(nth - 1), Some(Word::Sign(".")));
        let of_note = nth > 1 && matches!(word(nth - 2), Some(Word::Name(first)) if first == "note");
        let is_other = match word(nth + 1) {
            Some(Word::Sign("(" | ":")) => true,
            Some(Word::Sign(".")) if name == "note" => true,
            _ => !behind_dot && NO_PROPERTIES.contains(&name.as_str()),
        };
        if !is_other && (!behind_dot || of_note) && !found.contains(name) {
            found.push(name.clone());
        }
    }
    found
}

/// Names that mean something else when they stand alone.
const NO_PROPERTIES: [&str; 10] = ["note", "file", "this", "formula", "true", "false", "null", "value", "index", "acc"];

/// `text` at its commas, but not at those in brackets or quotes.
fn split<'t>(text: &'t str, what: &str) -> Result<Vec<&'t str>, String> {
    let tokens = tokens_of(text).map_err(|sentence| format!("The {what} cannot be read: {sentence}"))?;
    let mut parts = Vec::new();
    let (mut depth, mut from) = (0_usize, 0);
    for Token { word, from: at, to } in tokens {
        match word {
            Word::Sign("(" | "[" | "{") => depth += 1,
            Word::Sign(")" | "]" | "}") => depth = depth.saturating_sub(1),
            Word::Sign(",") if depth == 0 => {
                parts.push(&text[from..at]);
                from = to;
            }
            _ => {}
        }
    }
    parts.push(&text[from..]);
    // One comma too many is no reason to refuse.
    Ok(parts.into_iter().map(trim).filter(|part| !part.is_empty()).collect())
}

/// The id of a property that is only named. Anything else becomes a formula of
/// the base, with what was written as its heading.
fn column_of(base: &mut Base, written: &str, what: &str) -> Result<Text, String> {
    let is_name = |text: &str| !text.is_empty() && name_in(text) == text;
    match written.split_once('.') {
        None if is_name(written)
            && !matches!(written, "note" | "file" | "this" | "formula" | "true" | "false" | "null") =>
        {
            return Ok(id_of(&written.into()));
        }
        Some(("note" | "file" | "formula", name)) if is_name(name) => return Ok(written.into()),
        _ => {}
    }
    parse(written)
        .map_err(|sentence| format!("The {what} \"{}\" cannot be read: {}", cut(written), explained(&sentence)))?;
    // The base may have a formula of its own that is called like this one is written.
    let mut name = written.to_string();
    while base.formulas.get(name.as_str()).is_some_and(|formula| formula.as_str() != written) {
        name.push('\'');
    }
    let id: Text = format!("formula.{name}").into();
    base.formulas.insert(name.into(), written.into());
    base.display_names.insert(id.clone(), written.into());
    Ok(id)
}

fn cut(text: &str) -> String {
    let short: String = text.chars().take(40).collect();
    if short.len() < text.len() { short + "…" } else { short }
}

/// `rating desc`.
fn direction_of(part: &str) -> (&str, bool) {
    if let Some((rest, last)) = part.rsplit_once(char::is_whitespace) {
        let descending = last.eq_ignore_ascii_case("desc");
        if descending || last.eq_ignore_ascii_case("asc") {
            return (trim(rest), descending);
        }
    }
    (part, false)
}

fn names_kind_of_file(filter: &str) -> bool {
    let tokens = tokens_of(filter).unwrap_or_default();
    tokens.windows(3).any(|three| {
        let [Token { word: Word::Name(file), .. }, dot, last] = three else { return false };
        file == "file"
            && match (&dot.word, &last.word) {
                (Word::Sign("."), Word::Name(name)) => name == "ext",
                (Word::Sign("["), Word::Text(name)) => name == "ext",
                _ => false,
            }
    })
}

/* ---- sentences ---- */

const ONE_CONDITION: &str = "A filter is one condition, such as status == \"open\" && file.inFolder(\"Work\").";

fn explained_filter(sentence: &str) -> String {
    if sentence.ends_with(" is not expected here.") {
        return format!("{sentence} {ONE_CONDITION}");
    }
    explained(sentence)
}

/// A sentence of the language about a formula that cannot be read, and what the
/// writer may have meant. The app shows the sentence alone.
pub fn explained(sentence: &str) -> String {
    let name = sentence.strip_prefix("Unknown function \"").and_then(|rest| rest.strip_suffix("\"."));
    match name {
        Some(name) => format!("{sentence} {}", instead_of(name)).trim_end().to_string(),
        None => sentence.to_string(),
    }
}

/// Names that other programs have for a thing, in small letters and without `_`.
fn elsewhere(name: &str) -> Option<(&'static str, &'static str)> {
    const DATE: &str = "A date takes \"+\": today() + \"7d\".";
    Some(match name {
        "dateadd" | "adddays" | "addmonths" | "datesub" | "subdays" | "subtractdays" | "datemodify" => {
            ("date, duration", DATE)
        }
        "datediff" | "daysbetween" | "diffdays" => {
            ("date, duration", "Dates are subtracted: (due - today()).days < 7.")
        }
        "currentdate" | "getdate" | "date_today" => ("today, now", ""),
        "count" | "length" | "len" | "size" => ("", "A text and a list have a length: tags.length > 1."),
        "lowercase" | "tolowercase" | "lcase" => ("lower", ""),
        "includes" | "has" | "in" | "like" => ("contains", "Write status.contains(\"open\")."),
        "average" | "avg" => ("mean", ""),
        "isnull" | "isblank" | "exists" | "coalesce" => ("isEmpty", "Write due.isEmpty()."),
        "tag" | "tags" => ("hasTag", "Write file.hasTag(\"x\")."),
        "folder" => ("inFolder", "Write file.inFolder(\"Work\")."),
        "regexmatch" | "regextest" | "match" | "test" => ("matches", "Write /^A/.matches(status)."),
        _ => return None,
    })
}

fn instead_of(name: &str) -> String {
    if let Some((method, needs)) = Method::named(name) {
        let of = match method.kinds() {
            Some([Kind::File]) => "file",
            Some([Kind::List]) => "tags",
            Some([Kind::Number]) => "price",
            Some([Kind::Link, ..]) => "link(\"Note\")",
            Some([Kind::Object]) => "note",
            Some([Kind::Regexp]) => "/^A/",
            Some([Kind::String, ..]) => "status",
            _ => "due",
        };
        return format!("Write {of}.{name}({}).", if needs == 0 { "" } else { "…" });
    }
    if Function::named(name).is_some() {
        return format!("Write {name}(…), with the value in the brackets.");
    }
    let small: String = name.chars().filter(|c| *c != '_').collect::<String>().to_lowercase();
    let (closest, hint) = match elsewhere(&small) {
        Some((closest, hint)) => (closest.to_string(), hint),
        None => (closest_to(&small).join(", "), ""),
    };
    let closest = if closest.is_empty() { closest } else { format!("Closest: {closest}.") };
    format!("{closest} {hint}").trim().to_string()
}

/// Up to three names that are written nearly so.
fn closest_to(small: &str) -> Vec<&'static str> {
    if small.chars().count() > 40 {
        return Vec::new();
    }
    let mut found: Vec<(usize, &str)> = Vec::new();
    for known in Function::NAMES.iter().chain(Method::NAMES) {
        let lower = known.to_lowercase();
        let far = distance(small, &lower);
        let inside = lower.len() > 3 && small.len() > 3 && (small.contains(&lower) || lower.contains(small));
        if (inside || far <= 1 + small.len() / 4) && !found.iter().any(|(_, name)| name == known) {
            found.push((far, known));
        }
    }
    found.sort();
    found.into_iter().take(3).map(|(_, name)| name).collect()
}

/// How many letters have to be put in, left out or changed.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, one) in a.chars().enumerate() {
        let mut before = row[0];
        row[0] = i + 1;
        for (j, other) in b.iter().enumerate() {
            let changed = before + usize::from(one != *other);
            before = row[j + 1];
            row[j + 1] = changed.min(before + 1).min(row[j] + 1);
        }
    }
    row[b.len()]
}
