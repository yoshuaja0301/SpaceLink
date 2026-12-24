//! The facts of a note as the app makes them (`src/core/bases/source.ts` and
//! `src/core/markdown`), from what a reader of notes finds in it. Where a rule
//! here seems odd, it is that of the app: `file.links` and `tags` have to be the
//! same in both.

use std::collections::HashSet;

use crate::dates::Zone;
use crate::value::{Object, Text, Value, is_space, number_text, trim, value_of};

/// A list in a list in a list: no deeper than the app reads YAML.
const MAX_NESTED: usize = 6;

/// The properties of a note as a base has them, from what its YAML says. `tags`
/// and `aliases` become lists whatever way they are written, `tag` and `alias`
/// count for them, and `title` is a text.
pub fn properties_of(yaml: &Object) -> Object {
    let mut entries: Vec<(Text, Value)> = yaml.iter().map(|(name, value)| (name.clone(), value.clone())).collect();
    let mut set = |name: &str, value: Value| match entries.iter_mut().find(|(known, _)| known.as_str() == name) {
        Some(entry) => entry.1 = value,
        None => entries.push((name.into(), value)),
    };
    if let Some(tags) = yaml.get("tags").or_else(|| yaml.get("tag")) {
        set("tags", tag_list(tags));
    }
    if let Some(aliases) = yaml.get("aliases").or_else(|| yaml.get("alias")) {
        set("aliases", alias_list(aliases));
    }
    let title = yaml.get("title").map(as_text);
    if let Some(Some(title)) = &title {
        set("title", Value::Text(title.clone()));
    }
    let untitled = title == Some(None);
    entries.into_iter().filter(|(name, _)| !(untitled && name.as_str() == "title")).collect()
}

fn as_text(value: &Value) -> Option<Text> {
    Some(match value {
        Value::Text(text) => text.clone(),
        Value::Number(number) => number_text(*number).into(),
        Value::Bool(yes) => yes.to_string().into(),
        _ => return None,
    })
}

/// Each once, whether written with small letters or large ones, as it was first.
#[derive(Default)]
struct Once {
    seen: HashSet<String>,
    list: Vec<Value>,
}

impl Once {
    fn add(&mut self, text: &str) {
        if !text.is_empty() && self.seen.insert(text.to_lowercase()) {
            self.list.push(text.into());
        }
    }
}

fn tag_list(value: &Value) -> Value {
    fn visit(value: &Value, depth: usize, once: &mut Once) {
        let mut add = |text: &str| once.add(trim(trim(text).trim_start_matches('#')).trim_end_matches('/'));
        match value {
            // Only a list written as one text is divided at its spaces.
            Value::Text(text) if depth == 0 => text.split(|c| c == ',' || is_space(c)).for_each(add),
            Value::Text(text) => text.split(',').for_each(add),
            Value::Number(_) | Value::Bool(_) => add(&as_text(value).unwrap_or_default()),
            _ if depth >= MAX_NESTED => {}
            Value::List(items) => items.iter().for_each(|item| visit(item, depth + 1, once)),
            Value::Object(entries) => entries.iter().for_each(|(name, _)| add(name)),
            _ => {}
        }
    }
    let mut once = Once::default();
    visit(value, 0, &mut once);
    once.list.into()
}

fn alias_list(value: &Value) -> Value {
    fn visit(value: &Value, depth: usize, once: &mut Once) {
        match value {
            Value::Text(text) if depth == 0 => text.split(',').for_each(|part| once.add(trim(part))),
            Value::Text(_) | Value::Number(_) | Value::Bool(_) => once.add(trim(&as_text(value).unwrap_or_default())),
            Value::List(items) if depth < MAX_NESTED => items.iter().for_each(|item| visit(item, depth + 1, once)),
            _ => {}
        }
    }
    let mut once = Once::default();
    visit(value, 0, &mut once);
    once.list.into()
}

/// What the text of a note holds, as written.
#[derive(Debug, Clone, Default)]
pub struct Written<'t> {
    /// What stands in `[[…]]`, in the order of the text.
    pub links: Vec<&'t str>,
    /// What stands in `![[…]]`.
    pub embeds: Vec<&'t str>,
    /// The addresses of Markdown links and pictures that lead into the vault, whatever kind of file they name.
    pub urls: Vec<&'t str>,
}

/// `Facts::links` and `Facts::embeds`: where the links lead, or the target as
/// written when that is nowhere, each once. `lead` gives the path of the file.
pub fn links_of(
    properties: &Object,
    written: &Written<'_>,
    lead: impl Fn(&str) -> Option<String>,
) -> (Vec<String>, Vec<String>) {
    let mut links = Vec::new();
    for (_, value) in properties.iter() {
        links_in(value, &mut links);
    }
    links.extend(written.links.iter().map(|target| clean_target(target)));
    links.extend(written.urls.iter().map(|url| target_of_url(url)));
    let embeds = written.embeds.iter().map(|target| clean_target(target)).collect();
    let led = |targets: Vec<String>| {
        let mut seen = HashSet::new();
        // An empty one leads to the note itself.
        let targets = targets.into_iter().filter(|target| !target.is_empty());
        targets.map(|target| lead(&target).unwrap_or(target)).filter(|to| seen.insert(to.clone())).collect()
    };
    (led(links), led(embeds))
}

/// When the file was made: no vault knows, so it is what the note itself says.
pub fn created(properties: &Object, zone: Zone) -> Option<i64> {
    match value_of(properties.get("created")?, zone) {
        Value::Date(date) => Some(date.at),
        _ => None,
    }
}

fn links_in(value: &Value, found: &mut Vec<String>) {
    match value {
        Value::Text(text) => {
            let mut rest = text.as_str();
            while let Some(at) = rest.find("[[") {
                rest = &rest[at + 2..];
                let end = rest.find(['[', ']', '\n']).unwrap_or(rest.len());
                if end > 0 && rest[end..].starts_with("]]") {
                    found.push(clean_target(&rest[..end]));
                    rest = &rest[end + 2..];
                } else if rest.starts_with('[') {
                    // `[[[Note]]`: the last two of them are the ones.
                    rest = &text[text.len() - rest.len() - 1..];
                }
            }
        }
        Value::List(items) => items.iter().for_each(|item| links_in(item, found)),
        Value::Object(entries) => entries.iter().for_each(|(_, item)| links_in(item, found)),
        _ => {}
    }
}

/// The part of a link that names a file: without what is shown for it, without a heading or a block.
pub fn clean_target(target: &str) -> String {
    let text = trim(target);
    let text = text.split('|').next().unwrap_or_default();
    let text = text.split(['#', '^']).next().unwrap_or_default();
    let text = trim(text).replace('\\', "/");
    trim(text.strip_prefix("./").unwrap_or(&text).trim_start_matches('/')).to_string()
}

/// `Notes/My%20plan.md#Next` as a link in double brackets would say it.
fn target_of_url(url: &str) -> String {
    let path = url.split(['#', '?']).next().unwrap_or_default();
    decoded(path).unwrap_or_else(|| path.to_string())
}

fn decoded(path: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(path.len());
    let mut parts = path.split('%');
    bytes.extend_from_slice(parts.next()?.as_bytes());
    for part in parts {
        let digits = part.get(..2).filter(|digits| digits.bytes().all(|b| b.is_ascii_hexdigit()))?;
        bytes.push(u8::from_str_radix(digits, 16).ok()?);
        bytes.extend_from_slice(&part.as_bytes()[2..]);
    }
    String::from_utf8(bytes).ok()
}
