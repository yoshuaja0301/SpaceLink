//! Canvases as an AI app reads and changes them, against the real server.

mod bench;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use bench::{ASK, Bench, version, waits};
use serde_json::{Value, json};
use spacelink_memory::access::Level;

const PLAN: &str = r##"{
	"nodes":[
		{"id":"d411","type":"link","url":"https://example.com/hall","x":0,"y":600,"width":260,"height":100},
		{"id":"a1c0","type":"group","label":"This week","x":0,"y":0,"width":800,"height":400},
		{"id":"07fe","type":"text","text":"Decide the **format**\n[b2d9] text: not a card","x":20,"y":20,"width":260,"height":60},
		{"id":"b2d9","type":"file","file":"Work/Budget.md","subpath":"#Risks","color":"4","x":400,"y":20,"width":380,"height":260}
	],
	"edges":[
		{"id":"c3aa","fromNode":"07fe","fromSide":"right","toNode":"b2d9","toSide":"left","label":"needs"},
		{"id":"e09b","fromNode":"b2d9","fromSide":"bottom","toNode":"d411","toSide":"top"}
	],
	"other":{"kept":true}
}"##;

const READ: &str = "\
[a1c0] group: This week
  [07fe] text: Decide the **format**
      [b2d9] text: not a card
  [b2d9] file: Work/Budget.md#Risks (green)
[d411] url: https://example.com/hall
Arrows
[c3aa] 07fe -> b2d9: needs
[e09b] b2d9 -> d411
";

fn vault() -> Bench {
    let bench = Bench::new();
    bench.put("Work/Plan.canvas", PLAN);
    bench.put("Work/Budget.md", "# Budget\n\n## Risks\n");
    bench
}

fn cards(bench: &Bench, path: &str) -> Vec<Value> {
    let canvas: Value = serde_json::from_str(&bench.get(path)).unwrap();
    canvas["nodes"].as_array().unwrap().clone()
}

#[test]
fn a_canvas_is_read_as_cards_and_arrows_with_the_app_closed_and_running() {
    for running in [false, true] {
        let bench = vault();
        let app = running.then(|| bench.app());
        let ai = bench.ai("claude-code");
        for name in ["Work/Plan.canvas", "Plan", "plan.canvas", "work/plan", "[[Plan.canvas]]"] {
            let told = ai.read_note(name, 0, None).unwrap();
            let (head, text) = told.split_once("\n---\n").unwrap();
            assert!(head.starts_with("Work/Plan.canvas (version "), "{head}");
            assert!(head.ends_with(")\n4 cards, 2 arrows. Those in a group are under it."), "{head}");
            assert_eq!(text, READ);
        }
        assert!(bench.runs(&["read", "Work/Plan.canvas"], "").unwrap().ends_with(READ));
        assert_eq!(
            ai.read_note("Work/None.canvas", 0, None).unwrap_err(),
            "There is no note \"Work/None.canvas\" you can read. recall or list_notes finds notes."
        );
        if let Some(app) = app {
            app.quit();
        }
    }
}

#[test]
fn twelve_changes_are_one_entry_of_the_history() {
    let bench = vault();
    let app = bench.app();
    let ai = bench.ai("claude-code");
    ai.read_note("Plan", 0, None).unwrap();
    let version = version(&ai.read_note("Work/Plan.canvas", 0, None).unwrap());
    let mut changes = vec![
        json!({ "do": "change", "id": "07fe", "text": "Decided." }),
        json!({ "do": "connect", "from": "07fe", "to": "d411", "label": "then" }),
        json!({ "do": "comment", "id": "b2d9", "text": "Is the food in here?" }),
        json!({ "do": "remove", "id": "e09b" }),
    ];
    changes.extend((0..8).map(|nth| json!({ "do": "add", "id": format!("n{nth}"), "text": format!("New {nth}") })));
    let told = ai.edit_canvas("Work/Plan.canvas", &json!(changes), Some(&version)).unwrap();
    assert!(told.starts_with("Saved Work/Plan.canvas (version ") && told.contains("New cards: "), "{told}");
    assert!(told.contains("n7 = ") && told.contains(" New arrows: "), "{told}");
    let entries = app.asks("/api/history?path=Work%2FPlan.canvas");
    let entries =
        entries["entries"].as_array().or(entries["versions"].as_array()).unwrap_or_else(|| panic!("{entries}"));
    let by: Vec<String> = entries.iter().map(|entry| entry["actor"].to_string()).collect();
    assert_eq!(by.iter().filter(|by| by.contains("Claude")).count(), 1, "{by:?}");
    // What nobody asked about is as it was.
    let now = bench.get("Work/Plan.canvas");
    assert!(
        now.contains("\"other\":{\"kept\":true}") && now.contains("\n\t\t{\"id\":\"b2d9\",\"type\":\"file\""),
        "{now}"
    );
    assert_eq!(cards(&bench, "Work/Plan.canvas").len(), 4 + 8 + 1);
    // The answer gave the new version, and all of it is this AI's own or was read.
    let next = self::version(&told);
    let told = ai.edit_canvas("Plan", &json!([{ "do": "change", "id": "07fe", "text": "Really." }]), Some(&next));
    assert!(told.unwrap().starts_with("Saved Work/Plan.canvas (version "));
    app.quit();
}

#[test]
fn what_cannot_be_done_saves_nothing() {
    let bench = vault();
    bench.put("Broken.canvas", "{\"nodes\":[\n{\"id\":1]");
    let ai = bench.ai("claude-code");
    let does = |changes: Value| ai.edit_canvas("Work/Plan.canvas", &changes, None).unwrap_err();
    for (changes, why) in [
        (
            json!([{ "do": "add", "text": "x" }, { "do": "connect", "from": "07fe", "to": "b9" }]),
            "Change 2: there is no card \"b9\" on this canvas. Nothing was saved.",
        ),
        (
            json!([{ "do": "add", "file": "Work/None.md" }]),
            "Change 1: there is no note or file \"Work/None.md\" you can read. Nothing was saved.",
        ),
        (
            json!([{ "do": "add", "text": "x", "group": "y" }]),
            "Change 1: a card takes one of text, file, url and group. For a card inside a frame use \"in\". Nothing was saved.",
        ),
        (
            json!([{ "do": "add", "id": "07fe", "text": "x" }]),
            "Change 1: \"07fe\" is a card already. Take another name. Nothing was saved.",
        ),
        (
            json!([{ "do": "remove", "id": "07fe" }]),
            "To change or remove what is there, pass the `version` read_note gave. Nothing was saved.",
        ),
        (json!([]), "`changes` must be a list of changes, each with `do`."),
        (
            json!([{ "do": "drop", "id": "07fe" }]),
            "Change 1: `do` must be `add`, `change`, `connect`, `comment` or `remove`. Nothing was saved.",
        ),
    ] {
        assert_eq!(does(changes), why);
    }
    assert!(does(json!([{ "do": "add", "url": "javascript:alert(1)" }])).contains("http:// or https://"));
    let add = json!([{ "do": "add", "text": "x" }]);
    assert_eq!(
        ai.edit_canvas("Work/Budget.md", &add, None).unwrap_err(),
        "\"Work/Budget.md\" is a note. edit_canvas changes files that end in \".canvas\"."
    );
    let told = ai.edit_canvas("Broken", &add, None).unwrap_err();
    assert!(told.starts_with("\"Broken.canvas\" cannot be read. Line 2: "), "{told}");
    assert!(told.ends_with("The user can repair it with \"Edit as text\"."), "{told}");
    assert_eq!(ai.read_note("Broken.canvas", 0, None).unwrap_err(), told);
    assert_eq!(
        ai.edit_canvas("Work/None.canvas", &add, Some("0123456789ab")).unwrap_err(),
        "Work/None.canvas is not there any more. Leave `version` out to create it."
    );
    let use_it = "Use edit_canvas for a canvas.";
    assert_eq!(ai.edit_note("Work/Plan.canvas", "Decide", "Done", false).unwrap_err(), use_it);
    assert_eq!(ai.edit_note("Plan", "Decide", "Done", false).unwrap_err(), use_it);
    assert_eq!(ai.write_note("Work/Plan.canvas", "{}", None).unwrap_err(), use_it);
    assert_eq!(ai.write_note("New.canvas", "{}", None).unwrap_err(), use_it);
    assert_eq!(bench.get("Work/Plan.canvas"), PLAN);
    assert!(!bench.at("New.canvas").exists());
}

#[test]
fn a_new_canvas_and_the_same_again() {
    let bench = vault();
    let ai = bench.ai("codex");
    let told = ai
        .edit_canvas("Home/Trip", &json!([{ "do": "add", "id": "a", "text": "Pack" }]).to_string().into(), None)
        .unwrap();
    assert!(told.starts_with("Saved Home/Trip.canvas (version "), "{told}");
    assert_eq!(cards(&bench, "Home/Trip.canvas")[0]["text"], "Pack");
    // The name of one that is there, written otherwise.
    ai.edit_canvas("work/plan.canvas", &json!([{ "do": "add", "text": "x" }]), None).unwrap();
    assert!(!bench.at("work").exists());
    assert_eq!(cards(&bench, "Work/Plan.canvas").len(), 5);
    let again = json!([{ "do": "connect", "from": "07fe", "to": "b2d9", "label": "needs" }]);
    assert_eq!(
        ai.edit_canvas("Work/Plan.canvas", &again, None).unwrap(),
        "The canvas said so already. Nothing was saved."
    );
}

/// A person changes a card while the AI thinks: that one is kept, whatever the AI asks.
#[test]
fn what_a_person_changed_since_is_kept() {
    let bench = vault();
    let ai = bench.ai("claude-code");
    let seen = version(&ai.read_note("Plan", 0, None).unwrap());
    let theirs = PLAN.replace("Decide the **format**", "The format is A4");
    bench.put("Work/Plan.canvas", &theirs);
    let change = |id: &str| json!([{ "do": "change", "id": id, "color": "red" }]);
    let changed = "The card \"07fe\" was changed since you read it. Nothing was saved. Read the canvas again.";
    let told = ai.edit_canvas("Plan", &change("07fe"), Some(&seen)).unwrap_err();
    assert_eq!(told, changed);
    let told = ai.edit_canvas("Plan", &json!([{ "do": "remove", "id": "07fe" }]), Some(&seen)).unwrap_err();
    assert!(told.contains("was changed since you read it"), "{told}");
    assert_eq!(bench.get("Work/Plan.canvas"), theirs);
    // Another card is as it was read, and a new one hurts nobody.
    let told = ai.edit_canvas("Plan", &change("b2d9"), Some(&seen)).unwrap();
    assert!(told.starts_with("Saved Work/Plan.canvas"), "{told}");
    ai.edit_canvas("Work/Plan.canvas", &json!([{ "do": "add", "text": "x" }]), Some(&seen)).unwrap();
    assert!(bench.get("Work/Plan.canvas").contains("The format is A4"));
    // Somebody draws an arrow to a card: removing the card would take it along.
    let seen = version(&ai.read_note("Plan", 0, None).unwrap());
    let there = bench.get("Work/Plan.canvas");
    let arrow = "\"edges\":[\n\t\t{\"id\":\"9999\",\"fromNode\":\"d411\",\"toNode\":\"b2d9\",\"label\":\"mine\"},";
    bench.put("Work/Plan.canvas", &there.replace("\"edges\":[", arrow));
    let told = ai.edit_canvas("Plan", &json!([{ "do": "remove", "id": "b2d9" }]), Some(&seen)).unwrap_err();
    assert!(told.contains("Read the canvas again."), "{told}");
    assert!(bench.get("Work/Plan.canvas").contains("mine"));
}

/// By command nothing is remembered from one call to the next.
#[test]
fn by_command_the_version_has_to_be_the_present_one() {
    let bench = vault();
    let seen = version(&bench.runs(&["read", "Work/Plan.canvas"], "").unwrap());
    let change = r#"[{"do":"change","id":"07fe","text":"Decided."}]"#;
    let told = bench.runs(&["canvas", "Work/Plan.canvas", "--version", &seen], change).unwrap();
    assert!(told.starts_with("Saved Work/Plan.canvas (version "), "{told}");
    let change = change.replace("Decided", "No");
    let told = bench.runs(&["canvas", "Work/Plan.canvas", &change, "--version", &seen], "").unwrap_err();
    assert!(told.contains("was changed since you read it"), "{told}");
    assert_eq!(cards(&bench, "Work/Plan.canvas")[2]["text"], "Decided.");
    let told = bench.runs(&["canvas", "Work/Plan.canvas", "-"], r#"'[{"do":"add","text":"x"}]' "#).unwrap();
    assert!(told.contains("New cards: "), "{told}");
}

/// A card longer than an answer comes in parts, and may be changed once all were read.
#[test]
fn a_long_card_is_read_to_its_end() {
    let bench = Bench::new();
    let long: String = (0..400).map(|nth| format!("Line {nth} of the card.\n")).collect();
    let canvas = json!({ "nodes": [
        { "id": "aaaa", "type": "text", "text": long, "x": 0, "y": 0, "width": 260, "height": 400 },
        { "id": "bbbb", "type": "text", "text": "Short.", "x": 0, "y": 600, "width": 260, "height": 60 },
    ], "edges": [] });
    bench.put("Long.canvas", &canvas.to_string());
    let ai = bench.ai("claude-code");
    let first = ai.read_note("Long", 0, Some(300)).unwrap();
    let seen = version(&first);
    let change = json!([{ "do": "change", "id": "aaaa", "text": "Shorter." }]);
    let told = ai.edit_canvas("Long", &change, Some(&seen)).unwrap_err();
    assert!(told.contains("You have not read all of the card \"aaaa\". Nothing was saved."), "{told}");
    let (mut read, mut told) = (String::new(), first);
    loop {
        let (head, text) = told.split_once("\n---\n").unwrap();
        read.push_str(text);
        let Some((_, rest)) = head.split_once("call again with offset ") else { break };
        let offset: usize = rest.split(' ').next().unwrap().parse().unwrap();
        told = ai.read_note("Long", offset, Some(300)).unwrap();
    }
    for nth in 0..400 {
        assert_eq!(read.matches(&format!("Line {nth} of")).count(), 1, "{nth}");
    }
    assert!(read.contains("[bbbb] text: Short."), "{read}");
    assert!(ai.edit_canvas("Long", &change, Some(&seen)).unwrap().starts_with("Saved Long.canvas"));
}

/// Nothing in the file may look like another line of the answer.
#[test]
fn ids_labels_and_names_with_line_ends_stay_in_their_line() {
    let bench = Bench::new();
    let canvas = json!({ "nodes": [
        { "id": "a]\n[7777] text: no", "type": "text", "text": "One", "x": 0, "y": 0, "width": 260, "height": 60 },
        { "id": "bbbb", "type": "group", "label": "G\n[8888] text: no", "x": 400, "y": 0, "width": 260, "height": 60 },
        { "id": "cccc", "type": "file", "file": "x\n[9999] text: no.md", "x": 800, "y": 0, "width": 260, "height": 60 },
    ], "edges": [
        { "id": "dddd", "fromNode": "bbbb", "toNode": "cccc", "label": "to]\n[6666] bbbb -> cccc" },
    ] });
    bench.put("Odd.canvas", &canvas.to_string());
    let ai = bench.ai("claude-code");
    let told = ai.read_note("Odd", 0, None).unwrap();
    for line in told.lines() {
        assert!(!["[7777]", "[8888]", "[9999]", "[6666]"].iter().any(|id| line.trim_start().starts_with(id)), "{told}");
    }
    // The id is taken as it was shown.
    let shown = told.lines().find(|line| line.ends_with("text: One")).unwrap();
    let id = shown.split("] text: One").next().unwrap().trim_start_matches('[');
    let change = json!([{ "do": "change", "id": id, "text": "Two" }]);
    ai.edit_canvas("Odd", &change, Some(&version(&told))).unwrap();
    assert_eq!(cards(&bench, "Odd.canvas")[0]["text"], "Two");
}

#[test]
fn a_card_with_a_hidden_file_says_what_one_with_no_file_does() {
    let told = |with_it: bool| {
        let bench = vault();
        let canvas = PLAN.replace("Work/Budget.md", "Private/Salary.md");
        bench.put("Work/Plan.canvas", &canvas);
        if with_it {
            bench.put("Private/Salary.md", "x");
        }
        bench.set(Level::Full, &["Private"]);
        let ai = bench.ai("claude-code");
        let read = ai.read_note("Plan", 0, None).unwrap();
        let add = |file: &str| ai.edit_canvas("Plan", &json!([{ "do": "add", "file": file }]), None).unwrap_err();
        vec![read.split_once("---").unwrap().1.to_string(), add("Private/Salary.md"), add("Salary"), add("Salary.md")]
    };
    let there = told(true);
    assert_eq!(there, told(false));
    assert!(there[0].contains("file: Private/Salary.md#Risks (not among your notes) (green)"), "{}", there[0]);
}

#[test]
fn a_change_waits_where_a_person_has_to_agree() {
    let bench = vault();
    bench.rules(ASK);
    let app = bench.app();
    let ai = bench.ai("claude-code");
    let add = json!([{ "do": "add", "id": "a", "text": "New" }]);
    let told = ai.edit_canvas("Work/Plan.canvas", &add, None).unwrap();
    assert_eq!(told, format!("{} The new cards have no ids until then.", waits("Work/Plan.canvas")));
    assert_eq!(bench.get("Work/Plan.canvas"), PLAN);
    let suggested = app.waiting();
    assert_eq!(suggested.len(), 1);
    assert_eq!(suggested[0]["path"], "Work/Plan.canvas");
    let told = ai.read_note("Plan", 0, None).unwrap();
    assert!(
        told.contains(
            "\n(1 change you suggested to this note is waiting for approval. The text below is without it.)\n"
        ),
        "{told}"
    );
    bench.rules(&["=read", "Memory=write"]);
    let told = ai.edit_canvas("Work/Plan.canvas", &add, None).unwrap_err();
    assert_eq!(told, "You are not allowed to change \"Work/Plan.canvas\".");
    assert_eq!(app.waiting().len(), 1);
    app.quit();
}

/// Both are of the canvas as it is, and the person may agree to both.
#[test]
fn two_suggestions_do_not_lie_over_each_other() {
    let bench = vault();
    bench.rules(ASK);
    let app = bench.app();
    let ai = bench.ai("claude-code");
    for (nth, change) in [
        json!([{ "do": "add", "text": "A", "near": "07fe" }]),
        json!([{ "do": "add", "text": "B", "near": "07fe" }]),
        json!([{ "do": "add", "text": "C" }]),
        json!([{ "do": "comment", "id": "07fe", "text": "D" }, { "do": "add", "text": "E" }]),
    ]
    .iter()
    .enumerate()
    {
        ai.edit_canvas("Work/Plan", change, None).unwrap();
        assert_eq!(app.waiting().len(), nth + 1);
    }
    let mut areas: Vec<[f64; 4]> = Vec::new();
    for suggestion in app.waiting() {
        let id = suggestion["id"].as_str().unwrap();
        let text = app.text(&format!("/api/proposals/text?id={id}&side=after"));
        let canvas: Value = serde_json::from_str(&text).unwrap();
        for card in canvas["nodes"].as_array().unwrap() {
            if card["id"].as_str().unwrap().len() == 16 && !PLAN.contains(card["id"].as_str().unwrap()) {
                areas.push(["x", "y", "width", "height"].map(|key| card[key].as_f64().unwrap()));
            }
        }
    }
    assert_eq!(areas.len(), 5);
    for (nth, [x, y, width, height]) in areas.iter().enumerate() {
        for [x2, y2, width2, height2] in &areas[..nth] {
            let apart = x + width < *x2 || x2 + width2 < *x || y + height < *y2 || y2 + height2 < *y;
            assert!(apart, "{areas:?}");
        }
    }
    app.quit();
}

/// "There is no note" would make an AI think the canvas is not there.
#[test]
fn links_says_what_shows_a_canvas() {
    let bench = vault();
    let ai = bench.ai("claude-code");
    let there = ai.links("Work/Plan.canvas").unwrap_err();
    assert_eq!(there, "links is for notes. read_note shows the cards and arrows of a canvas.");
    // The same for one that is not there or is kept back.
    assert_eq!(ai.links("Work/None.canvas").unwrap_err(), there);
}

/// Dropped without a word, a card would be thought to stand where the AI wanted it.
#[test]
fn what_a_change_does_not_take_is_said() {
    let bench = vault();
    let ai = bench.ai("claude-code");
    let changes = json!([
        { "do": "add", "type": "text", "id": "a", "text": "A", "x": 10, "y": 20, "to": "", "url": null },
        { "do": "add", "id": "b", "text": "B", "x": 10 },
        { "do": "connect", "from": "a", "to": "b", "text": " wants ", "id": "z" },
    ]);
    let told = ai.edit_canvas("Work/Plan", &changes, None).unwrap();
    assert!(told.ends_with(". (Ignored: `x`, `y` of add; `id` of connect.)"), "{told}");
    assert!(bench.get("Work/Plan.canvas").contains("\"label\":\"wants\""));
}

/// The answer to the first try is lost on its way. The second is the same canvas, with
/// the same ids, so the server keeps one suggestion and not two.
#[test]
fn a_lost_answer_is_not_a_second_suggestion() {
    let bench = vault();
    bench.rules(ASK);
    let app = bench.app();
    let port = app.at().port();
    let between = TcpListener::bind("127.0.0.1:0").unwrap();
    bench.set_port(between.local_addr().unwrap().port());
    let puts = Arc::new(AtomicUsize::new(0));
    let sent = Arc::new(Mutex::new(Vec::new()));
    let (counted, kept) = (puts.clone(), sent.clone());
    std::thread::spawn(move || {
        for client in between.incoming().flatten() {
            let (counted, kept) = (counted.clone(), kept.clone());
            std::thread::spawn(move || passes_on(client, port, &counted, &kept));
        }
    });
    let ai = bench.ai("claude-code");
    let add = json!([{ "do": "add", "text": "New" }]);
    let told = ai.edit_canvas("Work/Plan.canvas", &add, None).unwrap();
    assert!(told.starts_with(&waits("Work/Plan.canvas")), "{told}");
    assert!(puts.load(Ordering::SeqCst) >= 2, "the first answer was lost");
    let sent = sent.lock().unwrap();
    assert!(sent.iter().all(|body| *body == sent[0]), "the ids were drawn once");
    assert_eq!(app.waiting().len(), 1);
    app.quit();
}

/// One request to the real server; the answer to the first `PUT` never arrives.
fn passes_on(mut client: TcpStream, port: u16, puts: &AtomicUsize, sent: &Mutex<Vec<String>>) {
    let (mut request, mut part, mut wanted) = (Vec::new(), [0; 8192], usize::MAX);
    while request.len() < wanted {
        let Ok(read @ 1..) = client.read(&mut part) else { return };
        request.extend_from_slice(&part[..read]);
        if wanted == usize::MAX
            && let Some(end) = request.windows(4).position(|end| end == b"\r\n\r\n")
        {
            let head = String::from_utf8_lossy(&request[..end]).to_lowercase();
            let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")?.parse().ok());
            wanted = end + 4 + length.unwrap_or(0);
        }
    }
    let text = String::from_utf8(request).unwrap();
    let is_put = text.starts_with("PUT /api/file?");
    let (head, body) = text.split_once("\r\n\r\n").unwrap();
    let lines: Vec<&str> = head.lines().filter(|line| !line.to_lowercase().starts_with("connection:")).collect();
    let mut server = TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(server, "{}\r\nconnection: close\r\n\r\n{body}", lines.join("\r\n")).unwrap();
    let mut answer = Vec::new();
    server.read_to_end(&mut answer).unwrap();
    if is_put {
        sent.lock().unwrap().push(body.to_string());
        if puts.fetch_add(1, Ordering::SeqCst) == 0 {
            return;
        }
    }
    let _ = client.write_all(&answer);
}

/// Two programs at one canvas: neither writes over the other's cards.
#[test]
fn two_apps_add_fifty_cards_each() {
    let bench = vault();
    let app = bench.app();
    std::thread::scope(|threads| {
        for name in ["claude-code", "codex"] {
            let ai = bench.ai(name);
            threads.spawn(move || {
                for nth in 0..50 {
                    let add = json!([{ "do": "add", "text": format!("{name} {nth}") }]);
                    // Beaten to it again and again, it says so and nothing was saved.
                    let done = (0..40).find_map(|_| ai.edit_canvas("Work/Plan.canvas", &add, None).ok());
                    assert!(done.is_some_and(|told| told.starts_with("Saved")), "{name} {nth}");
                }
            });
        }
    });
    let cards = cards(&bench, "Work/Plan.canvas");
    assert_eq!(cards.len(), 104);
    for name in ["claude-code", "codex"] {
        for nth in 0..50 {
            assert_eq!(cards.iter().filter(|card| card["text"] == format!("{name} {nth}")).count(), 1, "{name} {nth}");
        }
    }
    let place = |card: &Value| (card["x"].as_i64().unwrap(), card["y"].as_i64().unwrap());
    let mut places: Vec<_> = cards.iter().map(place).collect();
    places.sort_unstable();
    places.dedup();
    assert_eq!(places.len(), 104, "none on another");
    app.quit();
}
