//! A view asked for in three short texts, and the sentences for one who writes
//! formulas from memory.

mod common;

use chrono::{Local, TimeZone};
use common::{Files, HERE};
use spacelink_bases::{Base, Facts, Moment, Object, Value, asked, explained, properties_in, read_base, run};

fn files() -> Files {
    let file = |path: &str, properties: &[(&str, Value)]| Facts {
        path: path.into(),
        properties: Value::Object(
            properties.iter().map(|(name, value)| ((*name).into(), value.clone())).collect::<Object>(),
        ),
        ..Facts::default()
    };
    Files {
        all: vec![
            file("Work/Alpha.md", &[("status", "open".into()), ("rating", Value::Number(2.0))]),
            file("Work/Beta.md", &[("status", "done".into()), ("rating", Value::Number(5.0))]),
            file("Home/Gamma.md", &[("status", "open".into()), ("rating", Value::Number(4.0))]),
            file("Work/Plan.canvas", &[]),
            file("Work/photo.png", &[]),
        ],
    }
}

/// The headings, and under them the cells of each row.
fn table(base: &Base) -> Vec<String> {
    let now = Local.timestamp_millis_opt(0).unwrap().fixed_offset();
    let at = Moment { now, zone: HERE, random: &|| 0.5, stop: &|| false };
    let files = files();
    let table = run(base, 0, None, &files, &at);
    assert_eq!(table.problems, Vec::<String>::new());
    let heading = base.views[0].order.iter().map(|id| base.heading(id).to_string()).collect::<Vec<_>>().join(" | ");
    let cells = |row| table.cells(row).unwrap().iter().map(ToString::to_string).collect::<Vec<_>>().join(" | ");
    std::iter::once(heading).chain(table.rows().map(cells)).collect()
}

fn shows(filter: &str, columns: &str, sort: &str) -> Vec<String> {
    table(&asked(filter, columns, sort).unwrap())
}

fn refused(filter: &str, columns: &str, sort: &str) -> String {
    asked(filter, columns, sort).err().unwrap()
}

#[test]
fn makes_a_view_of_three_texts() {
    assert_eq!(
        shows("status == \"open\"", "status, rating", "rating desc"),
        ["Name | status | rating", "Gamma | open | 4", "Alpha | open | 2"]
    );
    assert_eq!(shows("", "", "file.name desc"), ["Name", "Gamma", "Beta", "Alpha"]);
    // One comma too many, and a column that is there already.
    assert_eq!(shows("file.inFolder(\"Home\")", "file.name, , rating,", ""), ["Name | rating", "Gamma | 4"]);
    // A formula is a column under what was written, with commas of its own.
    assert_eq!(
        shows("rating > 2", "if(rating > 4, \"a, b\", \"c\"), rating * 2", "rating * -1"),
        ["Name | if(rating > 4, \"a, b\", \"c\") | rating * 2", "Beta | a, b | 10", "Gamma | c | 8"]
    );
}

#[test]
fn shows_notes_unless_another_kind_is_named() {
    assert_eq!(shows("file.inFolder(\"Work\")", "", "file.name"), ["Name", "Alpha", "Beta"]);
    assert_eq!(shows("file.ext == \"canvas\"", "", ""), ["Name", "Plan.canvas"]);
    assert_eq!(
        shows("file[\"ext\"] != \"md\"", "file.ext", "file.ext"),
        ["Name | Extension", "Plan.canvas | canvas", "photo.png | png"]
    );
    // It is the name of the property that counts, not the letters.
    assert_eq!(shows("status != \"file.ext\" && file.inFolder(\"Home\")", "", ""), ["Name", "Gamma"]);
}

#[test]
fn asks_a_base_for_less() {
    let base = "filters: file.inFolder(\"Work\")\nformulas: {twice: rating * 2, rating + 1: '0'}\nviews: [{type: table, order: [status], sort: [{property: rating, direction: DESC}], limit: 9}]";
    let base = read_base(base).unwrap();
    assert_eq!(table(&base.narrowed(0, "", "", "").unwrap()), table(&base));
    assert_eq!(
        table(&base.narrowed(0, "rating.isTruthy()", "formula.twice, rating + 1", "").unwrap()),
        // Its own formula of that name stays its own.
        ["Name | twice | rating + 1", "Beta | 10 | 6", "Alpha | 4 | 3"]
    );
    // The filter comes on top: nothing that the base keeps out comes back.
    assert_eq!(table(&base.narrowed(0, "file.inFolder(\"Home\") || true", "", "rating").unwrap()).len(), 5);
}

#[test]
fn says_what_to_write_instead() {
    let one = "A filter is one condition, such as status == \"open\" && file.inFolder(\"Work\").";
    assert_eq!(
        refused("SELECT status FROM \"Work\"", "", ""),
        format!("The filter cannot be read: \"status\" is not expected here. {one}")
    );
    assert_eq!(refused("status = \"open\"", "", ""), "The filter cannot be read: Use \"==\" to compare two values.");
    assert_eq!(
        refused("", "status, isEmpty(due)", ""),
        "The column \"isEmpty(due)\" cannot be read: Unknown function \"isEmpty\". Write due.isEmpty()."
    );
    assert_eq!(refused("", "", "(rating desc").split(" cannot").next(), Some("The sort \"(rating\""));
    for (sentence, more) in [
        ("Unknown function \"dateAdd\".", "Closest: date, duration. A date takes \"+\": today() + \"7d\"."),
        ("Unknown function \"isEmpty\".", "Write due.isEmpty()."),
        ("Unknown function \"contains\".", "Write status.contains(…)."),
        ("Unknown function \"hasTag\".", "Write file.hasTag(…)."),
        ("Unknown function \"inFolder\".", "Write file.inFolder(…)."),
        ("Unknown function \"DATEDIFF\".", "Closest: date, duration. Dates are subtracted: (due - today()).days < 7."),
        ("Unknown function \"to_lower_case\".", "Closest: lower."),
        ("Unknown function \"durations\".", "Closest: duration."),
        ("Unknown function \"zzzzzzzzzz\".", ""),
    ] {
        assert_eq!(explained(sentence), format!("{sentence} {more}").trim_end());
    }
    assert_eq!(explained("Use \"==\" to compare two values."), "Use \"==\" to compare two values.");
    // A name as long as a formula may be is not measured against all others.
    let long = format!("Unknown function \"{}\".", "é".repeat(9_000));
    assert_eq!(explained(&long), long);
}

#[test]
fn the_properties_a_filter_names() {
    for (filter, named) in [
        ("status == \"open\" && file.inFolder(\"Work\")", &["status"][..]),
        ("note.due < today() || due.isEmpty()", &["due"]),
        ("price.round(2) * note.price > formula.x.total", &["price"]),
        ("tags.filter(value != \"a\" && index > 0).length > 1 && !this.file", &["tags"]),
        ("list({a: b}).length > 0", &["b"]),
        // What cannot be read names nothing. It is refused with a reason before.
        ("status = 1", &[]),
        ("\"", &[]),
    ] {
        assert_eq!(properties_in(filter), named, "{filter}");
    }
}
