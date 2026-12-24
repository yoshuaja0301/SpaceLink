//! Formulas with what the app gives for each: thousands made by chance, and
//! those about the days when clocks change.
//! `src/core/bases/queryCases.test.ts` tells how the answers are written.

mod common;

use chrono::{Local, TimeZone};
use common::{HERE, exactly, files, from_json, in_zone, local};
use serde_json::{Value as Json, json};
use spacelink_bases::{Moment, shown, work_out};

fn compare(rows: &[Json], properties: &Json) {
    let examples: Json = serde_json::from_str(include_str!("../../../src/core/bases/conformance.json")).unwrap();
    let of = |name: &str| examples[name].as_str().unwrap();
    let mut files = files(&examples["files"]);
    let (file, own) = (files.index(of("file")).unwrap(), files.index(of("this")));
    files.all[file].properties = from_json(properties);
    let now = Local.timestamp_millis_opt(local(of("now"))).unwrap().fixed_offset();
    let at = Moment { now, zone: HERE, random: &|| 0.5, stop: &|| false };
    let mut wrong = Vec::new();
    for row in rows {
        let formula = row[0].as_str().unwrap();
        let (found, text) = match work_out(formula, file, own, &files, &at) {
            Ok(value) => (exactly(&value), json!(shown(&value, HERE).as_str())),
            Err(message) => (json!({ "cannotRead": message }), Json::Null),
        };
        if !common::same(&found, &row[1]) || (text != Json::Null && text != row[2]) {
            wrong.push(format!("{formula}\n  gives {found} {text}\n  not   {} {}", row[1], row[2]));
        }
    }
    assert!(wrong.is_empty(), "{} of {} are wrong:\n{}", wrong.len(), rows.len(), wrong.join("\n"));
}

#[test]
fn gives_what_the_app_gives() {
    in_zone("Europe/Berlin", "gives_what_the_app_gives", || {
        // Another file can be given, for a longer run.
        let answers = match std::env::var("BASES_FORMULAS") {
            Ok(path) => std::fs::read_to_string(path).unwrap(),
            Err(_) => include_str!("formulas.json").to_string(),
        };
        let answers: Json = serde_json::from_str(&answers).unwrap();
        let rows = answers["rows"].as_array().unwrap();
        assert!(rows.len() >= 1_000);
        compare(rows, &answers["properties"]);
    });
}

#[test]
fn knows_when_clocks_change() {
    let zones: Json = serde_json::from_str(include_str!("zones.json")).unwrap();
    let zones = zones.as_object().unwrap();
    assert!(zones.len() >= 4);
    for (zone, rows) in zones {
        in_zone(zone, "knows_when_clocks_change", || {
            compare(rows.as_array().unwrap(), &json!({ "at": "2026-03-29T01:30" }));
        });
    }
}
