//! Files that mean harm: each limit where it still holds and one past it, with a
//! clock and with the memory counted. The thread has less stack than one gets that
//! nobody thought about, and the build is the slow one.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use chrono::{Local, TimeZone};
use common::{Files, HERE};
use spacelink_bases::{Facts, Failed, Moment, Object, TAKES_TOO_LONG, Value, longest, read_base, run, shown, work_out};

struct Counting;

static HELD: AtomicUsize = AtomicUsize::new(0);
static MOST: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let held = HELD.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        MOST.fetch_max(held, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, place: *mut u8, layout: Layout) {
        HELD.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(place, layout) }
    }
}

#[global_allocator]
static MEMORY: Counting = Counting;

/// One at a time, as the memory is counted for the whole program.
static ALONE: Mutex<()> = Mutex::new(());

const MB: usize = 1024 * 1024;
/// A thread has 2 MB when nobody says otherwise, and whoever calls needs some of it.
const STACK: usize = 3 * MB / 2;

/// Runs it on a small stack, in no more than so long and with no more than so many bytes.
fn within(what: &str, time: Duration, bytes: usize, test: impl FnOnce() + Send) {
    let _alone = ALONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let before = HELD.load(Ordering::Relaxed);
    MOST.store(before, Ordering::Relaxed);
    let start = Instant::now();
    std::thread::scope(|scope| {
        std::thread::Builder::new().stack_size(STACK).spawn_scoped(scope, test).unwrap().join().unwrap();
    });
    let (took, most) = (start.elapsed(), MOST.load(Ordering::Relaxed) - before);
    println!("{what}: {took:?}, {} KB", most / 1024);
    assert!(took < time, "{what} takes {took:?}");
    assert!(most < bytes, "{what} takes {} KB", most / 1024);
}

fn vault(count: usize, properties: Value) -> Files {
    let one = |i: usize| Facts { path: format!("Notes/{i}.md"), properties: properties.clone(), ..Facts::default() };
    Files { all: (0..count).map(one).collect() }
}

/// What a cell with this formula shows, or why it cannot be read.
fn cell(formula: &str) -> String {
    let long = Value::from("a".repeat(100_000).as_str());
    let files = vault(1, Value::Object([("long".into(), long)].into_iter().collect::<Object>()));
    let now = Local.timestamp_millis_opt(0).unwrap().fixed_offset();
    let at = Moment { now, zone: HERE, random: &|| 0.5, stop: &|| false };
    match work_out(formula, 0, None, &files, &at) {
        Ok(Value::Error(message)) => format!("Error: {message}"),
        Ok(value) => shown(&value, HERE).to_string(),
        Err(message) => message,
    }
}

fn many(count: usize, of: &str) -> String {
    of.repeat(count)
}

/// What came of a view that may take only so long.
struct Ended {
    failed: Option<Failed>,
    problems: Vec<String>,
    shown: usize,
    /// The cells of the first rows, or why they are not there.
    cells: Result<Vec<Vec<String>>, &'static str>,
}

fn view(base: &str, files: &Files, limit: Duration) -> Ended {
    let now = Local.timestamp_millis_opt(0).unwrap().fixed_offset();
    let start = Instant::now();
    let stop = || start.elapsed() > limit;
    let at = Moment { now, zone: HERE, random: &|| 0.5, stop: &stop };
    let base = read_base(base).unwrap();
    let table = run(&base, 0, None, files, &at);
    let cells = table.rows().take(300).map(|row| table.cells(row));
    let cells = cells.map(|cells| cells.map(|cells| cells.iter().map(ToString::to_string).collect())).collect();
    Ended { failed: table.failed, problems: table.problems.clone(), shown: table.shown, cells }
}

/// 200 formulas of which each is made of its place.
fn formulas(of: impl Fn(usize) -> String) -> String {
    (0..200).fold("formulas:\n".to_string(), |all, i| all + &format!("  f{i}: '{}'\n", of(i)))
}

fn long_notes(count: usize) -> Files {
    let long = Value::from(many(100_000, "a").as_str());
    vault(
        count,
        Value::Object([("long".into(), long), ("n".into(), Value::Number(1.0))].into_iter().collect::<Object>()),
    )
}

const TOO_LONG: &str = "Error: This formula takes too long.";
const LONG_TEXT: &str = "Error: The text is too long.";
const LONG_LIST: &str = "Error: The list is too long.";
const TOO_DEEP: &str = "This formula has too many brackets inside each other.";
const TOO_SLOW: &str = "This pattern could run for a very long time.";

#[test]
fn a_formula_ends() {
    let doubled = many(60, ".map([value, value])");
    let cases: Vec<(String, &str)> = vec![
        (format!("1{} ", many(4_999, "+1")), "5000"),
        (format!("1{}", many(5_000, "+1")), "This formula is too long. It may have up to 10,000 characters."),
        (format!("{}1{}", many(63, "("), many(63, ")")), "1"),
        (format!("{}1{}", many(64, "("), many(64, ")")), TOO_DEEP),
        (many(9_999, "("), TOO_DEEP),
        (many(9_999, "[") + "1", TOO_DEEP),
        (many(9_999, "!") + "1", TOO_DEEP),
        (many(9_999, "-") + "1", TOO_DEEP),
        ("long.length".into(), "100000"),
        ("(long + \"a\").length".into(), LONG_TEXT),
        ("\"aaaaaaaaaa\".repeat(10000).length".into(), "100000"),
        ("\"aaaaaaaaaaa\".repeat(10000).length".into(), LONG_TEXT),
        ("long.slice(0, 10000).split(\"\").length".into(), "10000"),
        ("long.slice(0, 10001).split(\"\").length".into(), LONG_LIST),
        ("long.slice(0, 5000).split(\"\").map(value).length".into(), "5000"),
        ("long.slice(0, 5000).split(\"\").map(value + index).length".into(), TOO_LONG),
        ("long.slice(0, 1000).split(\"\").map(long.slice(0, 1000).split(\"\").map(1))".into(), TOO_LONG),
        (format!("long{}", many(1_200, ".trim()")), TOO_LONG),
        ("long.slice(0, 9000).split(\"\").map(long.lower().length)".into(), TOO_LONG),
        ("long.slice(0, 3000).split(\"\").reduce(acc + acc, \"a\").length".into(), LONG_TEXT),
        ("long.slice(0, 3000).split(\"\").reduce([acc, acc], 1).toString()".into(), LONG_TEXT),
        // Thousands of lists in each other: to compare them, to show them and to let go of them.
        ("long.slice(0, 3000).split(\"\").reduce([acc], 1) == 1".into(), "false"),
        ("long.slice(0, 3000).split(\"\").reduce([acc], 1).toString()".into(), "…"),
        (format!("[1]{doubled}.length"), "1"),
        (format!("[1]{doubled} == [1]{doubled}"), TOO_LONG),
        (format!("[[1]{doubled}, [1]{doubled}].unique()"), TOO_LONG),
        (format!("[[1]{doubled}, [1]{doubled}].sort()"), LONG_TEXT),
        ("long.replace(\"a\", \"bb\").length".into(), LONG_TEXT),
        ("long.slice(0, 10000).replace(/a/g, \"$&$&$&$&$&$&$&$&$&$&\").length".into(), "100000"),
        ("long.slice(0, 10000).replace(/a/g, \"$&$&$&$&$&$&$&$&$&$&$&\").length".into(), LONG_TEXT),
        (format!("/{}/.matches(\"a\")", many(200, "a")), "false"),
        (format!("/{}/.matches(\"a\")", many(201, "a")), "This pattern is too long. It may have up to 200 characters."),
        (format!("/{}a{}/.matches(\"a\")", many(99, "("), many(99, ")")), "true"),
        (format!("/{}a{}/.matches(\"a\")", many(49, "(?="), many(49, ")")), "true"),
        ("/a{1999}/.matches(\"a\")".into(), "false"),
        ("/a{2000}/.matches(\"a\")".into(), TOO_SLOW),
        ("/(a+)+$/.matches(long.slice(0, 100))".into(), TOO_SLOW),
        ("/b/.matches(long.slice(0, 10000))".into(), "false"),
        ("/b/.matches(long.slice(0, 10001))".into(), "Error: This text is too long to look for a pattern in it."),
        ("/a*a*a*a*a*a*a*b/.matches(long.slice(0, 10000))".into(), "false"),
        ("long.slice(0, 10000).replace(/a*a*a*b/g, \"\").length".into(), "10000"),
        (format!("/{}b/.matches(long.slice(0, 10000))", many(10, "(a|a|a|a)")), "false"),
    ];
    if let Ok(path) = std::env::var("BASES_LIMITS_OUT") {
        std::fs::write(path, serde_json::to_string(&cases).unwrap()).unwrap();
    }
    within("each formula at its limit", Duration::from_secs(5), 64 * MB, move || {
        for (formula, gives) in cases {
            assert_eq!(cell(&formula), gives, "{}", formula.chars().take(90).collect::<String>());
        }
    });
}

/// 200 formulas of which each asks for the next, as deep in brackets as they may be.
#[test]
fn no_formula_uses_up_the_stack() {
    let files = long_notes(1);
    for (before, after) in [
        ("[", "]"),
        ("{a: ", "}"),
        ("[1].map(", ")"),
        ("[1].filter(", ")"),
        ("[1].reduce(", ", 0)"),
        ("if(true, ", ")"),
        ("list(", ")"),
        ("max(1, ", ")"),
        ("(1 + ", ")"),
        ("-", ""),
        ("[1][", "]"),
        ("\"a\".replace(/a/, ", ")"),
        ("\"a\".replace(\"a\", ", ")"),
        ("[1].contains(", ")"),
        ("file.hasLink(", ")"),
        ("(", ").toString()"),
        ("date(", ")"),
    ] {
        let times = 40 / before.matches(['(', '[', '{', '-']).count();
        let chain = |i| match i {
            199 => "1".to_string(),
            _ => format!("{}formula.f{}{}", many(times, before), i + 1, many(times, after)),
        };
        let base = formulas(chain) + "views: [{type: table, order: [formula.f0, formula.f199]}]";
        within(before, Duration::from_secs(5), 64 * MB, || {
            let cells = view(&base, &files, Duration::from_secs(60)).cells.unwrap();
            assert_eq!(cells, [["Error", "1"]], "{before}");
        });
    }
    // Far more than anybody writes, and it still has its answer.
    let chain = |i| if i >= 48 { "1".to_string() } else { format!("if(true, formula.f{} + 1, 0)", i + 1) };
    let base = formulas(chain) + "views: [{type: table, order: [formula.f0]}]";
    within("48 that ask for the next", Duration::from_secs(5), 64 * MB, || {
        assert_eq!(view(&base, &files, Duration::from_secs(60)).cells.unwrap(), [["49"]]);
    });
}

#[test]
fn a_view_ends_in_time() {
    let files = long_notes(5_000);
    let all = |count: usize, of: &dyn Fn(usize) -> String| (0..count).map(|i| of(i) + ", ").collect::<String>();
    let slow = "long.slice(0, 2000).split(\"\").map(value + index).length > 5";
    let bases = [
        ("slow filters", format!("filters: {{and: [{}]}}", all(2_000, &|_| format!("'{slow}'")))),
        ("many filters", format!("filters: {{and: [{}]}}", all(100_000, &|_| "'n==1'".into()))),
        ("slow patterns", "filters: '/a*a*a*a*b/.matches(long.slice(0, 10000)) || n > 1'".into()),
        ("a slow order", format!("formulas: {{a: '{slow}'}}\nviews: [{{type: table, sort: [formula.a]}}]")),
        ("an order by long texts", "views: [{type: table, sort: [long]}]".into()),
        ("many orders", format!("views: [{{type: table, sort: [{}]}}]", many(100_000, "long, "))),
        (
            "many summaries",
            format!("views: [{{type: table, summaries: {{{}}}}}]", all(50_000, &|i| format!("a{i}: Sum"))),
        ),
        (
            "many summaries of many groups",
            format!(
                "views: [{{type: table, groupBy: file.path, summaries: {{{}}}}}]",
                all(50_000, &|i| format!("a{i}: Sum"))
            ),
        ),
        (
            "slow summaries",
            "summaries: {s: 'values.map(value + 1).sort().sort().sort().length'}\nviews: [{type: table, summaries: {"
                .to_string()
                + &all(2_000, &|i| format!("a{i}: s"))
                + "}}]",
        ),
    ];
    let limit = Duration::from_millis(300);
    for (what, base) in bases {
        // Reading the file and a look at the clock now and then come on top of it.
        within(what, limit + Duration::from_secs(2), 128 * MB, || {
            let ended = view(&base, &files, limit);
            assert_eq!((ended.failed, ended.shown), (Some(Failed::TooLong), 0), "{what}");
            assert_eq!(ended.problems, [TAKES_TOO_LONG], "{what}");
        });
    }
    assert_eq!(longest(0), Duration::from_secs(2));
    assert_eq!(longest(5_000), Duration::from_millis(4_500));
}

/// Every cell is within its limits, and all of them together would not be.
#[test]
fn a_view_keeps_only_so_much() {
    let files = long_notes(5_000);
    let limit = Duration::from_secs(60);
    let columns = (0..200).map(|i| format!("formula.f{i}, ")).collect::<String>();
    let view_of = |formula: &str, view: &str| {
        formulas(|i| formula.replace('#', &i.to_string())) + &format!("views: [{{type: table, {view}}}]")
    };
    for (what, base) in [
        ("texts", view_of("long.slice(0, 90000) + #", &format!("order: [{columns}]"))),
        ("lists", view_of("long.slice(0, 9000).split(\"\")", &format!("order: [{columns}]"))),
        ("lists of texts", view_of("[long.slice(0, 90000) + #, 1]", &format!("order: [{columns}]"))),
    ] {
        within(what, Duration::from_secs(5), 64 * MB, || {
            assert_eq!(view(&base, &files, limit).cells, Err(TAKES_TOO_LONG), "{what}");
        });
    }
    for (what, base) in [
        ("groups", view_of("file.path + long.slice(0, 90000)", "groupBy: formula.f0")),
        ("an order", view_of("file.path + long.slice(0, 90000)", "sort: [formula.f0]")),
        ("a summary", view_of("file.path + long.slice(0, 90000)", "summaries: {formula.f0: Unique}")),
    ] {
        within(what, Duration::from_secs(5), 64 * MB, || {
            assert_eq!(view(&base, &files, limit).failed, Some(Failed::TooLong), "{what}");
        });
    }
    // Small ones add up too: 200 sums for each of 2,000 groups.
    let sums = (0..200).map(|i| format!("a{i}: Sum, ")).collect::<String>();
    let groups = format!("views: [{{type: table, groupBy: file.path, summaries: {{{sums}}}}}]");
    within("many sums", Duration::from_secs(20), 64 * MB, || {
        assert_eq!(view(&groups, &long_notes(2_000), limit).failed, Some(Failed::TooLong));
    });
    // 160 texts of 100,000 are within it, and a small part of a long text does not keep the rest of it.
    let some = view_of("long.slice(1) + #", "order: [formula.f1]");
    within("160 long texts", Duration::from_secs(5), 64 * MB, || {
        assert_eq!(view(&some, &long_notes(160), limit).cells.unwrap().len(), 160);
        assert_eq!(view(&some, &long_notes(170), limit).cells, Err(TAKES_TOO_LONG));
        let parts = view_of("(long.slice(1) + #).slice(0, 1)", "order: [formula.f1]");
        assert_eq!(view(&parts, &long_notes(1_000), limit).cells.unwrap().len(), 300);
    });
}

/// What is said of a file: nothing when it can be read.
fn said(text: &str) -> String {
    read_base(text).err().map(|error| error.message).unwrap_or_default()
}

#[test]
fn a_file_has_its_limits() {
    const DEEP: &str = "This base has too many levels inside each other.";
    const REPEATS: &str = "This base repeats parts of itself in a way SpaceLink cannot read.";
    let nested = |count: usize, open: &str, close: &str| format!("{}a{}", many(count, open), many(count, close));
    let entries = |count: usize| (0..count).map(|i| format!("a{i}: 1, ")).collect::<String>();
    for (text, gives) in [
        (many(1_048_576, "#"), ""),
        (many(1_048_577, "#"), "This base is larger than 1 MB. SpaceLink reads up to 1 MB."),
        (format!("a: {}", nested(99, "[", "]")), ""),
        (format!("a: {}", nested(100, "[", "]")), DEEP),
        (format!("a: &a 1\nb: [{}]", many(99, "*a, ")), ""),
        (format!("a: &a 1\nb: [{}]", many(100, "*a, ")), REPEATS),
        (format!("views: [{}]", many(100, "{type: table}, ")), ""),
        (format!("views: [{}]", many(101, "{type: table}, ")), "This base has 101 views. SpaceLink reads up to 100."),
        (format!("formulas: {{{}}}", entries(200)), ""),
        (format!("formulas: {{{}}}", entries(201)), "This base has 201 formulas. SpaceLink reads up to 200."),
        (format!("filters: {}", nested(20, "{and: [", "]}")), ""),
        (
            format!("filters: {}", nested(21, "{and: [", "]}")),
            "The filters of this base are too deep. SpaceLink reads up to 20 levels.",
        ),
        ("a: 1\n---\nb: 2\n".into(), "This is not YAML that can be read: there is more than one document in it."),
        ("a: 1\na: 2\n".into(), "\"a\" is there twice."),
    ] {
        assert_eq!(said(&text), gives, "{}", text.chars().take(60).collect::<String>());
    }
}

/// 1 MB of the same, over and over: some of it is right and some is not, and none of it takes long.
#[test]
fn a_file_that_means_harm_is_read_quickly() {
    let full = |unit: &str| many(1_048_000 / unit.len(), unit);
    let grown = (1..9).map(|i| format!("a{i}: &a{i} [{}]\n", many(9, &format!("*a{}, ", i - 1)))).collect::<String>();
    let long = format!("a: &a \"{}\"\n", many(900_000, "a"));
    let mut files = vec![
        ("grown", format!("a0: &a0 [1, 1]\n{grown}")),
        ("a long name", format!("{long}views: [{{type: table, groupBy: a, groupOrder: [[{}]]}}]", many(98, "*a, "))),
        (
            "long formulas",
            format!("{long}formulas: {{{}}}", (0..98).map(|i| format!("f{i}: *a, ")).collect::<String>()),
        ),
        ("a quote", format!("\"{}\"", full("\\\n"))),
        ("a list", format!("[{}]", full("a, "))),
        ("pairs", format!("a: [\n{} ]", full(" a: b,\n"))),
        ("a folded text", format!("a: >\n{} x", full("\n"))),
        ("steps", (0..1_400).map(|i| format!("{}a:\n", many(i, " "))).collect()),
    ];
    for unit in [
        "[", "{", "{a: ", "- ", "? ", ": ", "- a\n", "#\n", " ", "\n", "\t", "a", "a ", "a\n", "\"", "!a ", "&a ",
        "%A b\n",
    ] {
        files.push((unit, full(unit)));
    }
    for (what, text) in files {
        // What a file repeats is not written out for each time.
        let most = if text.contains("&a") && text.len() > MB / 2 { 128 } else { 256 };
        within(what, Duration::from_secs(5), most * MB, || {
            said(&text);
        });
    }
}
