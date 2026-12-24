//! Whole views, and what a base knows of a note: `src/core/bases/query-cases.json`, all of it.

mod common;

use chrono::{Local, TimeZone};
use common::{HERE, exactly, files, from_json, given, local, same, texts};
use serde_json::{Map, Value as Json, json};
use spacelink_bases::{Date, Moment, Named, Object, Value, Written, created, links_of, properties_of, read_base, run};

fn examples() -> Json {
    let text = match std::env::var("BASES_VIEWS") {
        // Another file can be given, for a longer run.
        Ok(path) => std::fs::read_to_string(path).unwrap(),
        Err(_) => include_str!("../../../src/core/bases/query-cases.json").to_string(),
    };
    serde_json::from_str(&text).unwrap()
}

fn summed(summaries: &Named<Value>) -> Json {
    Json::Object(summaries.iter().map(|(id, value)| (id.to_string(), given(value))).collect::<Map<_, _>>())
}

fn check(wrong: &[String], all: usize) {
    assert!(wrong.is_empty(), "{} of {all} are wrong:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn shows_what_the_app_shows() {
    let examples = examples();
    let files = files(&examples["files"]);
    let now = Local.timestamp_millis_opt(local(examples["now"].as_str().unwrap())).unwrap().fixed_offset();
    let at = Moment { now, zone: HERE, random: &|| 0.5, stop: &|| false };
    let cases = examples["cases"].as_array().unwrap();
    assert!(cases.len() >= 35);
    let mut wrong = Vec::new();
    for case in cases {
        let text = texts(&case["base"]).join("\n");
        let view = case["view"].as_u64().unwrap_or(0) as usize;
        let own = case["this"].as_str().and_then(|path| files.index(path));
        let found = match read_base(&text) {
            Err(error) => json!({ "cannotRead": error.message, "line": error.line }),
            Ok(base) => {
                let table = run(&base, view, own, &files, &at);
                let row = |row: &usize| {
                    let cells = table.cells(*row).unwrap();
                    let path = [files.all[*row].path.clone()];
                    path.into_iter().chain(cells.iter().map(ToString::to_string)).collect::<Vec<_>>()
                };
                let groups = table.groups.iter().map(|group| {
                    json!({
                        "key": group.key.as_deref(),
                        "label": group.label.as_str(),
                        "value": given(&group.value),
                        "rows": group.rows.iter().map(row).collect::<Vec<_>>(),
                        "summaries": summed(&group.summaries),
                    })
                });
                json!({
                    "groups": groups.collect::<Vec<_>>(),
                    "total": table.total,
                    "shown": table.shown,
                    "summaries": summed(&table.summaries),
                    "problems": table.problems,
                })
            }
        };
        if !same(&found, &case["gives"]) {
            wrong.push(format!("{}\n{text}\n  gives {found}\n  not   {}", case["name"], case["gives"]));
        }
    }
    check(&wrong, cases.len());
}

fn object(json: &Json) -> Object {
    let Value::Object(object) = from_json(json) else { panic!("{json} has no names") };
    object
}

#[test]
fn has_the_properties_that_the_app_has() {
    let examples = examples();
    let cases = examples["properties"].as_array().unwrap();
    assert!(cases.len() >= 20);
    let mut wrong = Vec::new();
    for case in cases {
        let found = exactly(&Value::Object(properties_of(&object(&case["yaml"]))));
        if !same(&found["object"], &case["gives"]) {
            wrong.push(format!("{}\n  gives {}\n  not   {}", case["text"], found["object"], case["gives"]));
        }
    }
    check(&wrong, cases.len());
}

#[test]
fn finds_the_links_that_the_app_finds() {
    let examples = examples();
    let cases = examples["notes"].as_array().unwrap();
    let mut wrong = Vec::new();
    for case in cases {
        let mut paths = texts(&examples["vault"]);
        paths.push(case["path"].as_str().unwrap().to_string());
        let lead = |target: &str| {
            let wanted = target.to_lowercase();
            let known = |path: &str| path == wanted || path.strip_suffix(".md") == Some(&wanted);
            let by_path = paths.iter().find(|path| known(&path.to_lowercase()));
            let by_name = || paths.iter().find(|path| known(path.to_lowercase().rsplit('/').next().unwrap()));
            by_path.or_else(by_name).cloned()
        };
        let read = &case["read"];
        let (links, embeds, urls) = (texts(&read["links"]), texts(&read["embeds"]), texts(&read["urls"]));
        fn all(list: &[String]) -> Vec<&str> {
            list.iter().map(String::as_str).collect()
        }
        let written = Written { links: all(&links), embeds: all(&embeds), urls: all(&urls) };
        let properties = properties_of(&object(&read["yaml"]));
        let (links, embeds) = links_of(&properties, &written, lead);
        let ctime = created(&properties, HERE).map(|at| given(&Value::Date(Date { at, time: true })));
        let found = json!({ "links": links, "embeds": embeds, "ctime": ctime });
        if !same(&found, &case["facts"]) {
            wrong.push(format!("{}\n  gives {found}\n  not   {}", case["name"], case["facts"]));
        }
    }
    check(&wrong, cases.len());
}
