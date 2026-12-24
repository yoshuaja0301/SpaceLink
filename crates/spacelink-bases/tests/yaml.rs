//! `.base` files, right and wrong, with what the app makes of them.

mod common;

use common::{exactly, same};
use serde_json::{Value as Json, json};
use spacelink_bases::{Base, Filter, Object, Sort, View, read_base};

fn filter(filter: &Filter) -> Json {
    let (kind, items) = match filter {
        Filter::Text(text) => return json!(text.as_str()),
        Filter::And(items) => ("and", items),
        Filter::Or(items) => ("or", items),
        Filter::Not(items) => ("not", items),
    };
    let items: Vec<Json> = items.iter().map(self::filter).collect();
    json!({ "object": [[kind, items]] })
}

fn sort(sort: &Sort) -> Json {
    let direction = if sort.descending { "DESC" } else { "ASC" };
    json!({ "object": [["property", sort.property.as_str()], ["direction", direction]] })
}

fn view(view: &View) -> Json {
    let extra = exactly(&spacelink_bases::Value::Object(Object::clone(&view.extra)));
    let order = |keys: &Vec<Option<_>>| {
        json!(keys.iter().map(|key: &Option<spacelink_bases::Text>| key.as_deref()).collect::<Vec<_>>())
    };
    json!({ "object": [
        ["type", view.kind.as_str()],
        ["name", view.name.as_str()],
        ["filters", view.filters.as_ref().map(filter)],
        ["groupBy", view.group_by.as_ref().map(sort)],
        ["groupOrder", view.group_order.as_ref().map(order)],
        ["order", view.order.iter().map(|id| id.as_str()).collect::<Vec<_>>()],
        ["sort", view.sort.iter().map(sort).collect::<Vec<_>>()],
        ["limit", view.limit],
        ["summaries", names(&view.summaries)],
        ["extra", extra["object"]],
    ] })
}

fn names(names: &spacelink_bases::Named<spacelink_bases::Text>) -> Json {
    names.iter().map(|(name, text)| json!([name.as_str(), text.as_str()])).collect()
}

fn whole(base: &Base) -> Json {
    json!({ "object": [
        ["filters", base.filters.as_ref().map(filter)],
        ["formulas", names(&base.formulas)],
        ["names", names(&base.display_names)],
        ["summaries", names(&base.summaries)],
        ["warnings", base.warnings],
        ["views", base.views.iter().map(view).collect::<Vec<_>>()],
    ] })
}

/// Why these are not the same is told in `yaml.rs`.
const APART: [&str; 5] = [
    "an alias that stands in itself",
    "a mark inside",
    "a zero",
    "an old line end",
    // Both are wrong with it, and only one is told.
    "a name twice and an alias to nowhere",
];

/// `src/core/bases/queryCases.test.ts` tells where `yaml.json` comes from.
#[test]
fn makes_of_a_file_what_the_app_makes() {
    const SYNTAX: &str = "This is not YAML that can be read: ";
    let text = match std::env::var("BASES_YAML") {
        // Another file can be given, for a longer run.
        Ok(path) => std::fs::read_to_string(path).unwrap(),
        Err(_) => include_str!("yaml.json").to_string(),
    };
    let cases: Vec<Json> = serde_json::from_str(&text).unwrap();
    assert!(cases.len() >= 120);
    let mut wrong = Vec::new();
    for case in cases.iter().filter(|case| !APART.iter().any(|name| case["name"] == *name)) {
        let found = match read_base(case["text"].as_str().unwrap()) {
            Ok(base) => whole(&base),
            Err(error) => json!({ "ok": false, "line": error.line, "message": error.message }),
        };
        // Each library says in its own words what is wrong with the YAML, and one notices it a line later.
        let alike = |a: &Json, b: &Json| {
            let line = |json: &Json| {
                let message = json["message"].as_str().filter(|message| message.starts_with(SYNTAX));
                message.and(json["line"].as_u64())
            };
            line(a).zip(line(b)).is_some_and(|(a, b)| a.abs_diff(b) <= 2)
        };
        if !same(&found, &case["base"]) && !alike(&found, &case["base"]) {
            wrong.push(format!("{}\n  gives {found}\n  not   {}", case["name"], case["base"]));
        }
    }
    assert!(wrong.is_empty(), "{} of {} are wrong:\n{}", wrong.len(), cases.len(), wrong.join("\n"));
}
