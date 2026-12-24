//! The examples of the app: `src/core/bases/conformance.json`, all of them.

mod common;

use chrono::{Local, TimeZone};
use common::{files, from_json, given, local, same};
use serde_json::{Value as Json, json};
use spacelink_bases::{Moment, Zone, work_out};

#[test]
fn gives_what_the_app_gives() {
    let text = include_str!("../../../src/core/bases/conformance.json");
    let examples: Json = serde_json::from_str(text).unwrap();
    let of = |name: &str| examples[name].as_str().unwrap();
    let mut files = files(&examples["files"]);
    let (file, own) = (files.index(of("file")).unwrap(), files.index(of("this")));
    let cases = examples["cases"].as_array().unwrap();
    assert!(cases.len() >= 587);
    let mut wrong = Vec::new();
    for case in cases {
        let formula = case["expression"].as_str().unwrap();
        files.all[file].properties = from_json(case.get("properties").unwrap_or(&json!({})));
        let now = local(case.get("now").and_then(Json::as_str).unwrap_or(of("now")));
        let now = Local.timestamp_millis_opt(now).unwrap().fixed_offset();
        let at = Moment { now, zone: Zone::Local, random: &|| 0.5, stop: &|| false };
        let found = match work_out(formula, file, own, &files, &at) {
            Ok(value) => given(&value),
            Err(message) => json!({ "cannotRead": message }),
        };
        if !same(&found, &case["gives"]) {
            wrong.push(format!("{formula}\n  gives {found}\n  not   {}", case["gives"]));
        }
    }
    assert!(wrong.is_empty(), "{} of {} are wrong:\n{}", wrong.len(), cases.len(), wrong.join("\n"));
}
