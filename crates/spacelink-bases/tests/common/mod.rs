//! What the tests of the language and of whole views share.
#![allow(dead_code)]

use chrono::{Datelike, Local, LocalResult, NaiveDateTime, TimeZone, Timelike};
use serde_json::{Map, Value as Json, json};
use spacelink_bases::{Facts, Kind, Object, Value, Vault, Zone, number_text};

/// Files in memory, found by their path, then by their name.
pub struct Files {
    pub all: Vec<Facts>,
}

fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

impl Files {
    pub fn index(&self, path: &str) -> Option<usize> {
        self.all.iter().position(|file| file.path == path)
    }
}

impl Vault for Files {
    fn files(&self) -> &[Facts] {
        &self.all
    }

    fn resolve(&self, target: &str, _from: &str) -> Option<usize> {
        let wanted = target.to_lowercase();
        let by_path = |file: &Facts| {
            let path = file.path.to_lowercase();
            path == wanted || path.strip_suffix(".md") == Some(&wanted)
        };
        let by_name = |file: &Facts| stem(&file.path).to_lowercase() == wanted;
        self.all.iter().position(by_path).or_else(|| self.all.iter().position(by_name))
    }

    fn backlinks(&self, file: usize) -> Vec<usize> {
        let path = &self.all[file].path;
        (0..self.all.len()).filter(|other| self.all[*other].links.contains(path)).collect()
    }
}

pub fn texts(json: &Json) -> Vec<String> {
    json.as_array().into_iter().flatten().filter_map(Json::as_str).map(str::to_string).collect()
}

/// A file as the examples write it.
pub fn facts(file: &Json) -> Facts {
    Facts {
        path: file["path"].as_str().unwrap().to_string(),
        size: file["size"].as_u64().unwrap(),
        mtime: local(file["mtime"].as_str().unwrap()),
        ctime: file["ctime"].as_str().map(local),
        tags: texts(&file["tags"]),
        links: texts(&file["links"]),
        embeds: texts(&file["embeds"]),
        properties: from_json(&file["properties"]),
    }
}

pub fn files(json: &Json) -> Files {
    Files { all: json.as_array().unwrap().iter().map(facts).collect() }
}

pub fn from_json(json: &Json) -> Value {
    match json {
        Json::Null => Value::Null,
        Json::Bool(yes) => Value::Bool(*yes),
        Json::Number(number) => Value::Number(number.as_f64().unwrap()),
        Json::String(text) => Value::from(text.as_str()),
        Json::Array(items) => items.iter().map(from_json).collect::<Vec<_>>().into(),
        Json::Object(entries) => Value::Object(
            entries.iter().map(|(name, item)| (name.as_str().into(), from_json(item))).collect::<Object>(),
        ),
    }
}

/// `2026-01-15T10:30:00` where this program runs.
pub fn local(text: &str) -> i64 {
    let text = text.trim_end_matches('Z');
    let at = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f").unwrap();
    match Local.from_local_datetime(&at) {
        LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => at.timestamp_millis(),
        LocalResult::None => panic!("no such time here: {text}"),
    }
}

/// A number as JSON has it, whole where it is whole.
fn number(value: f64) -> Json {
    serde_json::from_str(&number_text(value)).unwrap()
}

/// A value as `gives` writes it.
pub fn given(value: &Value) -> Json {
    match value {
        Value::Null => Json::Null,
        Value::Bool(yes) => json!(yes),
        Value::Number(value) => number(*value),
        Value::Text(text) => json!(text.as_str()),
        Value::Date(date) => {
            let at = Local.timestamp_millis_opt(date.at).unwrap();
            let day = format!("{:04}-{:02}-{:02}", at.year(), at.month(), at.day());
            let time = format!("T{:02}:{:02}:{:02}", at.hour(), at.minute(), at.second());
            json!({ "date": if date.time { day + &time } else { day } })
        }
        Value::Duration(length) => {
            json!({ "duration": { "months": number(length.months), "ms": number(length.ms) } })
        }
        Value::List(items) => items.iter().map(given).collect(),
        Value::Object(entries) => {
            let entries: Map<String, Json> =
                entries.iter().map(|(name, item)| (name.to_string(), given(item))).collect();
            json!({ "object": entries })
        }
        Value::Link(link) => match &link.display {
            Some(display) => json!({ "link": link.target.as_str(), "display": display.as_str() }),
            None => json!({ "link": link.target.as_str() }),
        },
        Value::File(path) => json!({ "file": path.as_str() }),
        Value::Pattern(pattern) => json!({ "regexp": pattern.source.as_str(), "flags": pattern.flags.as_str() }),
        Value::Image(source) => json!({ "image": source.as_str() }),
        Value::Icon(name) => json!({ "icon": name.as_str() }),
        Value::Html(html) => json!({ "html": html.as_str() }),
        Value::Error(message) => json!({ "error": message.as_str() }),
    }
}

/// The same but for how a number is written: 1 and 1.0.
pub fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => a.as_f64() == b.as_f64(),
        (Json::Array(a), Json::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Json::Object(a), Json::Object(b)) => {
            a.len() == b.len() && a.iter().all(|(name, a)| b.get(name).is_some_and(|b| same(a, b)))
        }
        _ => a == b,
    }
}

pub const HERE: Zone = Zone::Local;

pub fn is_error(value: &Value) -> bool {
    value.kind() == Kind::Error
}

/// A value to the millisecond, and with the order of its names.
pub fn exactly(value: &Value) -> Json {
    // What JSON has no word for.
    let number = |value: f64| if value.is_finite() { number(value) } else { json!(number_text(value)) };
    match value {
        Value::Number(value) if *value == 0.0 && value.is_sign_negative() => json!({ "minuszero": true }),
        Value::Date(date) => json!({ "date": date.at, "time": date.time }),
        Value::Duration(length) => json!({ "duration": [number(length.months), number(length.ms)] }),
        Value::List(items) => items.iter().map(exactly).collect(),
        Value::Object(entries) => {
            let entries: Vec<Json> = entries.iter().map(|(name, item)| json!([name.as_str(), exactly(item)])).collect();
            json!({ "object": entries })
        }
        other => given(other),
    }
}

/// Runs the rest of a test again in a program of its own, where the clock is set
/// for another place. Only there: a zone counts for all that runs beside it.
pub fn in_zone(zone: &str, test: &str, run: impl FnOnce()) {
    const SET: &str = "BASES_TEST_ZONE";
    if std::env::var(SET).is_ok_and(|set| set == zone) {
        return run();
    }
    if std::env::var(SET).is_ok() || !cfg!(unix) {
        return;
    }
    let program = std::env::current_exe().unwrap();
    let done = std::process::Command::new(program)
        .args([test, "--exact", "--nocapture"])
        .env("TZ", zone)
        .env(SET, zone)
        .output()
        .unwrap();
    let told = String::from_utf8_lossy(&done.stdout);
    let wrong = String::from_utf8_lossy(&done.stderr);
    assert!(done.status.success() && told.contains("1 passed"), "in {zone}:\n{told}\n{wrong}");
}
