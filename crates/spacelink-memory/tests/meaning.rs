//! What `recall` makes of the server's search by meaning.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use spacelink_memory::access::{Access, Level};
use spacelink_memory::{Memory, Place, Settings};

const STILL: &str = "Search by meaning is still reading the notes, so some may be missing.";

/// What a server answers a search by meaning: status and body.
type Close = Arc<Mutex<(u16, String)>>;

/// A server with these notes, made for a test: only what `recall` asks for.
struct Fake {
    settings: Arc<Mutex<Settings>>,
    close: Close,
    /// The first line of each request on meaning, with its headers.
    heard: Arc<Mutex<Vec<String>>>,
}

fn hash(text: &str) -> String {
    format!("h{}-{}", text.len(), text.bytes().map(u64::from).sum::<u64>())
}

impl Fake {
    fn new(notes: &[(&str, &str)]) -> Fake {
        Fake::saying(json!({ "name": "N", "features": ["history", "proposals", "access", "meaning"] }), notes)
    }

    /// `vault` is what the server says of itself.
    fn saying(vault: Value, notes: &[(&str, &str)]) -> Fake {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let place =
            Place::Elsewhere { address: format!("http://{}", listener.local_addr().unwrap()), token: "t".into() };
        let settings = Settings { access: Access::new(Level::Read, "Memory", &[]), place };
        let close: Close = Arc::new(Mutex::new((409, off())));
        let heard = Arc::new(Mutex::new(Vec::new()));
        let vault = vault.to_string();
        // Long ago, so that no note is the better for being new, and one day everywhere.
        let file = |(path, text): &(&str, &str)| json!({ "path": path, "mtime": 36_000_000, "hash": hash(text), "size": text.len(), "isMarkdown": true });
        let files = json!({ "files": notes.iter().map(file).collect::<Vec<_>>() }).to_string();
        let line = |(path, text): &(&str, &str)| {
            json!({ "type": "note", "path": path, "text": text, "hash": hash(text), "mtime": 36_000_000 }).to_string()
        };
        let mut bundle: Vec<String> = notes.iter().map(line).collect();
        bundle.push(json!({ "type": "end" }).to_string());
        let bundle = bundle.join("\n") + "\n";
        let notes: Vec<(String, String)> =
            notes.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect();
        let (answers, asked) = (close.clone(), heard.clone());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = Vec::new();
                let mut part = [0; 4096];
                while !request.ends_with(b"\r\n\r\n") {
                    match stream.read(&mut part) {
                        Ok(read @ 1..) => request.extend_from_slice(&part[..read]),
                        _ => break,
                    }
                }
                let head = String::from_utf8(request).unwrap();
                let target = head.split(' ').nth(1).unwrap_or_default().to_string();
                let (status, hash, body) = match target.split('?').next().unwrap() {
                    "/api/health" => (200, String::new(), json!({ "service": "spacelink" }).to_string()),
                    "/api/vault" => (200, String::new(), vault.clone()),
                    "/api/files" => (200, String::new(), files.clone()),
                    "/api/bundle" => (200, String::new(), bundle.clone()),
                    "/api/file" => {
                        let path = percent_encoding::percent_decode_str(target.split("path=").nth(1).unwrap());
                        let path = path.decode_utf8().unwrap();
                        let (_, text) = notes.iter().find(|(known, _)| *known == path).unwrap();
                        (200, hash(text), text.clone())
                    }
                    "/api/meaning/search" => {
                        asked.lock().unwrap().push(head);
                        let (status, body) = answers.lock().unwrap().clone();
                        if status == 0 {
                            // No answer, and the connection stays open.
                            std::mem::forget(stream);
                            continue;
                        }
                        (status, String::new(), body)
                    }
                    other => panic!("{other} was asked for"),
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nx-spacelink-mtime: 36000000\r\netag: \"{hash}\"\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Fake { settings: Arc::new(Mutex::new(settings)), close, heard }
    }

    /// A memory that has read nothing yet.
    fn memory(&self) -> Memory {
        let settings = self.settings.clone();
        Memory::new(Box::new(move || Ok(settings.lock().unwrap().clone()))).set_up_as("claude-code")
    }

    fn answers(&self, status: u16, body: impl ToString) -> &Fake {
        *self.close.lock().unwrap() = (status, body.to_string());
        self
    }

    /// These notes are close, each at a line and with a score.
    fn finds(&self, complete: bool, hits: &[Value]) -> &Fake {
        self.answers(200, json!({ "complete": complete, "hits": hits }))
    }

    fn asked(&self) -> usize {
        self.heard.lock().unwrap().len()
    }

    fn recall(&self, query: &str) -> String {
        self.memory().recall(query, None, None).unwrap()
    }
}

fn off() -> String {
    json!({ "error": "Search by meaning is off on this server." }).to_string()
}

fn hit((path, text): (&str, &str), line: usize, score: f64) -> Value {
    json!({ "path": path, "line": line, "score": score, "hash": hash(text) })
}

/// The paths an answer shows, in its order.
fn paths(answer: &str) -> Vec<&str> {
    let heads = answer.lines().filter_map(|line| line.strip_prefix("## "));
    heads.map(|head| &head[..head.find(".md").unwrap() + 3]).collect()
}

const GARAGE: (&str, &str) = ("Car/Garage.md", "# Bengkel\n\nBengkel Pak Harto, ganti oli dan rem.\n");
const TAX: (&str, &str) = ("Car/Tax.md", "STNK habis bulan Mei.\n");
const BROKEN: (&str, &str) = ("Broken.md", "My car is broken again.\n");
const CAKE: (&str, &str) = ("Cake.md", "Flour, sugar and eggs.\n");
const NOTES: [(&str, &str); 4] = [GARAGE, TAX, BROKEN, CAKE];

#[test]
fn notes_close_in_meaning_and_notes_with_the_words_are_one_list() {
    let fake = Fake::new(&NOTES);
    // As it is found by words.
    assert_eq!(paths(&fake.recall("broken vehicle")), ["Broken.md"]);

    // `Broken` has one of the words, which is worth a little; `Cake` is not close.
    let hits = [hit(GARAGE, 3, 0.52), hit(TAX, 1, 0.5), hit(BROKEN, 1, 0.495), hit(CAKE, 1, 0.19)];
    let found = fake.finds(true, &hits).recall("broken vehicle");
    assert_eq!(paths(&found), ["Car/Garage.md", "Broken.md", "Car/Tax.md"], "{found}");
    assert!(found.starts_with("## Car/Garage.md > Bengkel (1970-01-01)\nBengkel Pak Harto, ganti oli dan rem.\n\n"));
    assert!(!found.contains(STILL) && !found.contains("0.5"), "{found}");

    // One the server did not name is there for its words, behind what is close.
    let found = fake.finds(true, &hits[..2]).recall("broken vehicle");
    assert_eq!(paths(&found), ["Car/Garage.md", "Car/Tax.md", "Broken.md"], "{found}");
    // One that has a word needs no more.
    let found = fake.finds(true, &[hit(BROKEN, 1, 0.01), hit(CAKE, 1, 0.2)]).recall("broken vehicle");
    assert_eq!(paths(&found), ["Cake.md", "Broken.md"], "{found}");
    // As close as another: by the name.
    let found = fake.finds(true, &[hit(TAX, 1, 0.3), hit(GARAGE, 3, 0.3)]).recall("anggur");
    assert_eq!(paths(&found), ["Car/Garage.md", "Car/Tax.md"], "{found}");
    // Named twice, it is there once, for the first.
    let found = fake.finds(true, &[hit(TAX, 1, 0.3), hit(GARAGE, 3, 0.25), hit(TAX, 1, 0.1)]).recall("anggur");
    assert_eq!(paths(&found), ["Car/Tax.md", "Car/Garage.md"], "{found}");
}

/// What a number or a name means is little, and the server gives 200 notes at
/// most: in a large vault the one note that has it would not be shown.
#[test]
fn the_note_with_exactly_the_words_is_not_lost_among_many_close_ones() {
    let text = "Nothing to do with it, but a little like it, says the model.\n".repeat(4);
    let many: Vec<(String, String)> = (0..200).map(|n| (format!("Docs/{n}.md"), format!("{text}{n}\n"))).collect();
    let claim = ("Claim.md", "The insurance has it as HX-2291.\n");
    let mut notes: Vec<(&str, &str)> = many.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let hits: Vec<Value> = notes.iter().enumerate().map(|(n, note)| hit(*note, 1, 0.6 - n as f64 / 1000.0)).collect();
    notes.push(claim);
    let fake = Fake::new(&notes);
    let found = fake.finds(true, &hits).recall("HX-2291");
    assert_eq!(paths(&found)[..2], ["Claim.md", "Docs/0.md"], "{found}");
    // Nor in a whole question, in words the note does not have. A year is no such number,
    // and with only one of the words it stays where its words put it.
    for query in ["berapa jumlah tagihan HX-2291", "who paid HX-2291"] {
        assert_eq!(paths(&fake.recall(query))[0], "Claim.md", "{query}");
    }
    for query in ["insurance zebra crossing", "insurance zebra 2024"] {
        let told = fake.recall(query);
        assert_eq!(paths(&told).last(), Some(&"Claim.md"), "{query}: {told}");
    }
}

/// Something is always a little close, also when nothing answers what was asked.
#[test]
fn notes_that_are_only_close_do_not_take_all_the_room() {
    let text = "Something was said here, at some length, that has none of the words. ".repeat(3);
    let many: Vec<(String, String)> = (0..40).map(|n| (format!("Notes/{n:02}.md"), format!("{text}{n}\n"))).collect();
    let mut notes: Vec<(&str, &str)> = many.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let hits: Vec<Value> = notes.iter().enumerate().map(|(n, note)| hit(*note, 1, 0.4 - n as f64 / 1000.0)).collect();
    let wine = ("Wine.md", "Red wine with the cheese.\n");
    notes.push(wine);
    let fake = Fake::new(&notes);
    fake.finds(true, &hits);
    let told = fake.recall("anggur");
    assert_eq!(paths(&told), ["Notes/00.md", "Notes/01.md", "Notes/02.md", "Notes/03.md", "Notes/04.md"], "{told}");
    // The next are named, so that none that is meant is lost.
    assert!(told.contains("\nMaybe close too: Notes/05.md, Notes/06.md, ") && told.contains("Notes/19.md\n"), "{told}");
    assert!(told.contains("\n20 matches more left out:") && tokens(&told) < 700, "{}: {told}", tokens(&told));
    // One with the words is shown after them, whatever is closer.
    assert_eq!(paths(&fake.recall("cheese and anggur")).last(), Some(&"Wine.md"));
}

#[test]
fn a_note_is_shown_at_its_closest_place_then_where_the_words_are() {
    let long = (
        "Day.md",
        "---\nmood: good\n---\n# Pagi\n\nKopi.\n\n## Siang\n\nRapat vendor.\n\n# Malam\n\nMobil mogok di tol.\n",
    );
    let fake = Fake::new(&[long]);
    let heads = |fake: &Fake, query: &str| -> Vec<String> {
        let found = fake.recall(query);
        found
            .lines()
            .filter(|line| line.starts_with("## "))
            .map(|line| line.trim_end_matches(" (1970-01-01)").into())
            .collect()
    };
    for (line, head) in [
        (14, "## Day.md > Malam"),
        (12, "## Day.md > Malam"),
        (6, "## Day.md > Pagi"),
        (8, "## Day.md > Pagi > Siang"),
        (2, "## Day.md"),
    ] {
        assert_eq!(heads(fake.finds(true, &[hit(long, line, 0.5)]), "anggur"), [head], "line {line}");
    }
    // The words are in another part than what is close.
    assert_eq!(heads(fake.finds(true, &[hit(long, 14, 0.5)]), "kopi"), ["## Day.md > Malam", "## Day.md > Pagi"]);
    assert_eq!(heads(fake.finds(true, &[hit(long, 6, 0.5)]), "kopi"), ["## Day.md > Pagi"]);
    // The line is one of a version this one has not: its first part, not the
    // fourteenth line of another text. Nor one it does not have.
    let stale = json!({ "path": "Day.md", "line": 14, "score": 0.5, "hash": "another" });
    for odd in [stale, hit(long, 99, 0.5), json!({ "path": "Day.md", "score": 0.5 })] {
        assert_eq!(heads(fake.finds(true, &[odd]), "anggur"), ["## Day.md > Pagi"]);
    }
}

#[test]
fn a_long_part_is_cut_around_the_line_that_is_close() {
    let filler = |n: usize| format!("- the {n}th thing that was said that day, at some length\n");
    let text = format!("{}- Mobil mogok di tol.\n", (0..18).map(filler).collect::<String>());
    let fake = Fake::new(&[("Day.md", &text)]);
    fake.finds(true, &[hit(("Day.md", &text), 19, 0.5)]);
    let found = fake.memory().recall("anggur", None, Some(200)).unwrap();
    assert!(found.contains("Mobil mogok di tol.") && found.contains("[…]"), "{found}");
    assert!(tokens(&found) <= 200, "{found}");
}

/// As the crate counts them.
fn tokens(text: &str) -> usize {
    let plain = text.chars().filter(char::is_ascii).count();
    (plain * 2).div_ceil(7) + text.chars().count() - plain
}

/// Off, not there, broken, silent: the search by words is as it was, to the byte.
#[test]
fn without_a_search_by_meaning_the_answer_is_as_before() {
    let old = Fake::saying(json!({ "name": "N", "features": ["history", "proposals", "access"] }), &NOTES);
    // Before the history, a server said nothing of what it can do.
    let released = Fake::saying(json!({ "name": "N" }), &NOTES);
    let queries = ["broken vehicle", "bengkel", "anggur", "yesterday", "yesterday broken", "habis Mei"];
    let expected: Vec<String> = queries.iter().map(|query| old.recall(query)).collect();
    assert!(expected[0].starts_with("## Broken.md"), "{expected:?}");
    assert_eq!(expected[2], "Nothing about \"anggur\" in the notes. Other words may find it.");
    let new = Fake::new(&NOTES);
    let error = |text: &str| json!({ "error": text }).to_string();
    let refusals = [
        (409, off()),
        (404, error("No such endpoint: GET /api/meaning/search")),
        (503, error("Search by meaning is not working: the server is stopping.")),
        (400, error("Say what to look for, as ?q=...")),
        (401, error("Not allowed.")),
        (500, "<h1>Bad gateway</h1>".into()),
        (302, String::new()),
        (200, "<h1>Sign in</h1>".into()),
        (200, r#"{"complete":true,"hits":[{"path":"Cake.md","score":null}]}"#.into()),
        (200, r#"{"complete":true,"hits":"#.into()),
        (200, r#"{"complete":true,"hits":[]}"#.into()),
    ];
    for (status, body) in refusals {
        new.answers(status, &body);
        for (query, expected) in queries.iter().zip(&expected) {
            assert_eq!(&new.recall(query), expected, "{status} {body}: {query}");
        }
    }
    for query in queries {
        released.recall(query);
    }
    assert_eq!((old.asked(), released.asked()), (0, 0), "a server that does not know it is not asked");
    // No answer: three seconds are waited for it, and no more.
    new.answers(0, "");
    let since = Instant::now();
    assert_eq!(new.recall("broken vehicle"), expected[0]);
    let took = since.elapsed();
    assert!((Duration::from_millis(2500)..Duration::from_secs(8)).contains(&took), "{took:?}");
}

#[test]
fn a_server_that_has_it_turned_off_is_not_asked_at_every_call() {
    for (status, again) in [(409, 1), (404, 1), (503, 3), (500, 3), (200, 3)] {
        let fake = Fake::new(&NOTES);
        fake.answers(status, json!({ "error": "No.", "hits": [], "complete": true }));
        let memory = fake.memory();
        for _ in 0..3 {
            memory.recall("bengkel", None, None).unwrap();
        }
        assert_eq!(fake.asked(), again, "{status}");
        // Another assistant asks for itself.
        fake.recall("bengkel");
        assert_eq!(fake.asked(), again + 1);
    }
}

/// The server leaves out what it hides. This one may hide more: the settings of
/// this PC, or a folder asked for. Such a note is as one that is not there.
#[test]
fn a_note_that_is_hidden_or_elsewhere_is_never_told_of() {
    let secret = ("Private/Diary.md", "Mobil Ana mogok.\n");
    let odd = ("Car/A\n## B.md", "Two lines.\n");
    let visible = [GARAGE, TAX, BROKEN, CAKE];
    let with_hidden = [GARAGE, secret, TAX, BROKEN, odd, CAKE];
    let without = Fake::new(&visible);
    let fake = Fake::new(&with_hidden);
    let hide =
        |fake: &Fake| fake.settings.lock().unwrap().access = Access::new(Level::Read, "Memory", &["Private".into()]);
    hide(&fake);
    hide(&without);
    without.finds(true, &[hit(GARAGE, 3, 0.4), hit(TAX, 1, 0.3)]);
    let gone = json!({ "path": "Gone.md", "line": 1, "score": 0.8, "hash": "x" });
    let hits = [hit(secret, 1, 0.9), gone, hit(odd, 1, 0.7), hit(GARAGE, 3, 0.4), hit(TAX, 1, 0.3)];
    fake.finds(true, &hits);
    for query in ["anggur", "mobil", "broken vehicle", "Ana"] {
        for size in [None, Some(200)] {
            let told = fake.memory().recall(query, None, size).unwrap();
            assert_eq!(told, without.memory().recall(query, None, size).unwrap(), "{query}");
            assert!(!told.contains("Diary") && !told.contains("Gone") && !told.contains("## B.md"), "{told}");
        }
    }
    // Only hidden notes are close.
    let told = fake.finds(true, &hits[..3]).recall("anggur");
    assert_eq!(told, "Nothing about \"anggur\" in the notes. Other words may find it.");
    // Asked for in one folder.
    fake.finds(true, &[hit(BROKEN, 1, 0.9), hit(TAX, 1, 0.3)]);
    assert_eq!(paths(&fake.memory().recall("anggur", Some("car"), None).unwrap()), ["Car/Tax.md"]);
    let told = fake.finds(true, &[hit(BROKEN, 1, 0.9)]).memory().recall("anggur", Some("Car"), None).unwrap();
    assert!(told.starts_with("Nothing about \"anggur\" in that folder."), "{told}");
    let told = fake.memory().recall("anggur", Some("Private"), None).unwrap();
    assert!(told.starts_with("There are no notes in \"Private\" you can read."), "{told}");
}

/// While the server is still reading, more may be there than it found.
#[test]
fn an_answer_says_that_not_all_notes_were_looked_at_yet() {
    let fake = Fake::new(&NOTES);
    let found = fake.finds(false, &[hit(GARAGE, 3, 0.4)]).recall("anggur");
    assert_eq!(paths(&found), ["Car/Garage.md"]);
    assert!(found.ends_with(&format!("\n\n{STILL}")), "{found}");
    let found = fake.finds(false, &[]).recall("anggur");
    assert_eq!(found, format!("Nothing about \"anggur\" in the notes. Other words may find it.\n\n{STILL}"));
}

#[test]
fn the_heading_is_true_of_notes_without_the_words() {
    let talk = ("Memory/Conversations/2026-01-05 Kitchen.md", "# Kitchen\n\n## 10:00\n\nTiles are ordered.\n");
    let fake = Fake::new(&[talk, ("Tiles.md", "The kitchen gets white tiles.\n"), GARAGE]);
    let says = |found: &str| {
        let heads = found.lines().filter(|line| line.starts_with("# Latest") || line.starts_with("# Notes"));
        heads.map(str::to_string).collect::<Vec<_>>()
    };
    let latest = "# Latest work on this, newest first";
    assert_eq!(says(&fake.recall("kitchen")), [latest, "# Notes with these words"]);
    let tiles = ("Tiles.md", "The kitchen gets white tiles.\n");
    let found = fake.finds(true, &[hit(tiles, 1, 0.6)]).recall("kitchen");
    assert_eq!(says(&found), [latest, "# Notes with these words"], "{found}");
    let found = fake.finds(true, &[hit(tiles, 1, 0.6), hit(GARAGE, 3, 0.3)]).recall("kitchen");
    assert_eq!(says(&found), [latest, "# Notes on this"], "{found}");
}

/// A day is not something a note is close to: what was done on it is told, and
/// nothing beside it.
#[test]
fn a_question_about_a_time_alone_is_not_one_of_meaning() {
    let fake = Fake::new(&NOTES);
    fake.finds(true, &[hit(CAKE, 1, 0.9)]);
    for query in ["yesterday", "what did we do last session", "kemarin", "apa yang dikerjakan hari ini"] {
        assert!(!fake.recall(query).contains("Cake.md"), "{query}");
    }
    assert_eq!(fake.asked(), 0);
    assert!(fake.recall("yesterday flour").contains("Cake.md"));
    assert_eq!(fake.asked(), 1);
}

#[test]
fn many_close_notes_take_no_more_room_than_was_asked_for() {
    let text = "Something was said here, at some length, that has none of the words. ".repeat(6);
    let many: Vec<(String, String)> = (0..200).map(|n| (format!("Notes/{n}.md"), format!("{text}{n}\n"))).collect();
    let notes: Vec<(&str, &str)> = many.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let hits: Vec<Value> = notes.iter().enumerate().map(|(n, note)| hit(*note, 1, 0.6 - n as f64 / 1000.0)).collect();
    let fake = Fake::new(&notes);
    let memory = fake.memory();
    for complete in [true, false] {
        fake.finds(complete, &hits);
        for size in [200, 300, 500, 2000, 4200] {
            let found = memory.recall("anggur", None, Some(size)).unwrap();
            assert!(tokens(&found) <= size, "{size}: {}", tokens(&found));
            assert_eq!(paths(&found)[0], "Notes/0.md");
            assert!(found.contains(" more left out: ask for something narrower"), "{found}");
            assert_eq!(found.ends_with(STILL), !complete);
        }
    }
}

/// The server answers by the rules of who asks, and gets a question as it was.
#[test]
fn the_server_is_told_who_asks_and_what() {
    let fake = Fake::new(&NOTES);
    fake.recall("  mobil & rusak?=100% 記憶  ");
    fake.recall(&"é".repeat(5000));
    let heard = fake.heard.lock().unwrap();
    let first = heard[0].to_lowercase();
    let q = "mobil%20%26%20rusak%3f%3d100%25%20%e8%a8%98%e6%86%b6";
    assert!(first.starts_with(&format!("get /api/meaning/search?q={q}&limit=200 http/1.1\r\n")), "{first}");
    assert!(
        first.contains("\r\nauthorization: bearer t\r\n") && first.contains("\r\nx-spacelink-actor: claude-code\r\n")
    );
    assert_eq!(heard[1].matches("%C3%A9").count(), 1000);
}

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../server/testing/fixtures/meaning");

/// While the app is closed: the server in this process, with the model of the
/// user's folder. Which model that is, is asked for in the environment, so this
/// runs as a program of its own.
#[test]
fn with_the_app_closed_the_model_of_this_pc_is_used() {
    let mut own = std::process::Command::new(std::env::current_exe().unwrap());
    own.args(["--exact", "--ignored", "--nocapture", "as_with_the_app_closed"]);
    let done = own.env("SPACELINK_MEANING_MANIFEST", format!("{FIXTURE}/manifest.json")).output().unwrap();
    let said = String::from_utf8_lossy(&done.stdout);
    assert!(done.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&done.stderr));
}

#[test]
#[ignore = "the test before it runs this one"]
fn as_with_the_app_closed() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().join("notes");
    std::fs::create_dir_all(root.join("Car")).unwrap();
    for (path, text) in
        [("Car/Garage.md", "Servis mobil di bengkel.\n"), ("Secret.md", "Mobil rusak.\n"), ("qqq.md", "qqq\n")]
    {
        std::fs::write(root.join(path), text).unwrap();
    }
    let models = folder.path().join("meaning");
    let here = |meaning| Place::Here {
        root: root.clone(),
        port: 0,
        token: "t".repeat(43),
        lock: folder.path().join("config/assistant.lock"),
        keys: folder.path().join("config/keys.json"),
        history: Default::default(),
        meaning,
    };
    let recall = |meaning: Option<&std::path::Path>| {
        let settings = Settings {
            access: Access::new(Level::Read, "Memory", &["Secret.md".into()]),
            place: here(meaning.map(Into::into)),
        };
        Memory::new(Box::new(move || Ok(settings.clone()))).recall("rumah", None, None).unwrap()
    };
    let nothing = "Nothing about \"rumah\" in the notes. Other words may find it.";
    assert_eq!(recall(None), nothing);
    assert_eq!(recall(Some(&models)), nothing, "not turned on");
    std::fs::create_dir_all(models.join("tiny-8")).unwrap();
    for name in ["model.safetensors", "tokenizer.json"] {
        std::fs::copy(format!("{FIXTURE}/{name}"), models.join("tiny-8").join(name)).unwrap();
    }
    let found = recall(Some(&models));
    assert_eq!(paths(&found), ["Car/Garage.md"], "{found}");
    assert!(!found.contains("Secret") && !found.contains(STILL), "{found}");
}

/// By hand, with a real server: `SPACELINK_ASK=<file>` holds its address, its
/// token and then a question a line. Prints each answer as a line of JSON.
#[test]
#[ignore = "by hand: asks the server a file names"]
fn questions_of_a_file() {
    let file = std::env::var("SPACELINK_ASK").expect("SPACELINK_ASK names the file");
    let file = std::fs::read_to_string(file).unwrap();
    let mut lines = file.lines();
    let mut next = || lines.next().unwrap().to_string();
    let place = Place::Elsewhere { address: next(), token: next() };
    let settings = Settings { access: Access::new(Level::Read, "Memory", &[]), place };
    let memory = Memory::new(Box::new(move || Ok(settings.clone())));
    for query in lines {
        let asked = Instant::now();
        let answer = memory.recall(query, None, None).unwrap_or_else(|why| why);
        let took = asked.elapsed().as_millis();
        println!("{}", serde_json::json!({ "query": query, "answer": answer, "ms": took }));
    }
}

/// `Review.md` and the notes of the weeks quote other notes: with the words of all of
/// them they would stand before the note that says it, or take its room.
#[test]
fn what_only_repeats_other_notes_is_told_after_them() {
    let line = "- [ ] 2026-12-20 (An app): outdated: Bengkel Pak Harto, ganti oli dan rem, bengkel oli rem.";
    let filed =
        format!("---\ntype: review\n---\n# Review bengkel oli rem\n\n{line} [[Car/Garage]] ^r-0000000000000001\n");
    let week = "---\ntype: review-week\n---\n# Bengkel oli rem\n\n- Bengkel, oli, rem: [[Car/Garage]]\n";
    let review = ("Memory/Review.md", filed.as_str());
    let elsewhere = ("Audit/Found.md", filed.as_str());
    let week = ("Memory/Review/2026-W51.md", week);
    let long = "Bengkel. This is about something else, and it goes on for a while about that.\n".repeat(12);
    let long = ("Long.md", long.as_str());
    // A person's own review of a book is a note like others.
    let book = ("Book.md", "---\ntype: review\n---\n# Bengkel\n\nA novel about a bengkel.\n");
    let plain = Fake::new(&[GARAGE, TAX, BROKEN, CAKE, long, book]);
    let fake = Fake::new(&[review, week, elsewhere, GARAGE, TAX, BROKEN, CAKE, long, book]);
    let repeats = ["Audit/Found.md", "Memory/Review.md", "Memory/Review/2026-W51.md"];
    let check = |told: &str, others: &[&str], what: &str| {
        let told = paths(told);
        assert_eq!(&told[..others.len()], others, "{what}: {told:?}");
        assert!(told[others.len()..].iter().all(|path| repeats.contains(path)), "{what}: {told:?}");
        assert!(told.len() > others.len(), "{what}: {told:?}");
    };
    // By words, and with what is close: the review note as the closest of all.
    for close in [false, true] {
        for query in ["bengkel oli rem", "bengkel Harto", "bengkel"] {
            let hits = [hit(TAX, 1, 0.4), hit(GARAGE, 3, 0.3), hit(BROKEN, 1, 0.25)];
            let mut all = vec![hit(review, 6, 0.9), hit(week, 6, 0.8)];
            all.extend(hits.clone());
            if close {
                plain.finds(true, &hits);
                fake.finds(true, &all);
            }
            let (without, with) = (plain.recall(query), fake.recall(query));
            // Whatever is found without them is found with them, before them.
            check(&with, &paths(&without), &format!("{query}, {close}"));
        }
    }
    // Where there is room for some only, it is not for these.
    let told = fake.answers(409, off()).memory().recall("bengkel", None, Some(200)).unwrap();
    assert!(paths(&told).iter().all(|path| !repeats.contains(path)), "{told}");
    // They are there by themselves when nothing else is, and by their path.
    let told = fake.memory().recall("bengkel", Some("Memory"), None).unwrap();
    assert_eq!(paths(&told), ["Memory/Review/2026-W51.md", "Memory/Review.md"], "{told}");
    assert!(fake.memory().read_note("Memory/Review.md", 0, None).unwrap().contains(line));
}

/// After a year fifty of these link to a note: its other links would not be told.
#[test]
fn linked_notes_are_others_before_those_that_repeat_them() {
    let weeks: Vec<String> = (1..13).map(|n| format!("Memory/Review/2026-W{n:02}.md")).collect();
    let mut notes = vec![("Car.md", "The mechanic knows it.\n"), ("Oil.md", "[[Car]]\n"), ("Zoo.md", "[[Car]]\n")];
    notes.extend(weeks.iter().map(|path| (path.as_str(), "---\ntype: review-week\n---\n[[Car]]\n")));
    let told = Fake::new(&notes).recall("mechanic");
    assert!(told.contains("\nLinked notes: Oil.md, Zoo.md, Memory/Review/2026-W01.md, "), "{told}");
}

/// The server may be behind: all it finds is of an older text, at lines that are not there
/// any more, or in notes that are gone.
#[test]
fn hits_that_are_out_of_date_break_nothing() {
    let many: Vec<(String, String)> =
        (0..200).map(|n| (format!("Notes/{n:03}.md"), format!("Something about subject {n}.\n"))).collect();
    let notes: Vec<(&str, &str)> = many.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let fake = Fake::new(&notes);
    let stale = |n: usize, path: &str| json!({ "path": path, "line": 900 + n, "score": 0.9 - n as f64 / 1000.0, "hash": "old" });
    let hits: Vec<Value> = notes.iter().enumerate().map(|(n, (path, _))| stale(n, path)).collect();
    fake.finds(true, &hits);
    let told = fake.recall("anggur");
    assert_eq!(paths(&told), ["Notes/000.md", "Notes/001.md", "Notes/002.md", "Notes/003.md", "Notes/004.md"]);
    assert!(told.contains("Something about subject 4.") && tokens(&told) < 700, "{told}");
    // Its words are told as they are without it.
    let before = {
        fake.answers(409, off());
        fake.recall("anggur")
    };
    let gone: Vec<Value> = (0..200).map(|n| stale(n, &format!("Gone/{n}.md"))).collect();
    fake.finds(true, &gone);
    assert_eq!(fake.recall("anggur"), before);
    assert!(!before.contains("Gone") && !before.contains("200"), "{before}");
}

/// What is close in meaning is a source too, at its own lines; and what is only named has
/// no number.
#[test]
fn a_source_is_found_by_its_meaning_too() {
    const LINKED: (&str, &str) = ("Car/Notes.md", "# Mobil\n\nLihat [[Tax]].\n\nBengkel di Jalan Merdeka.\n");
    const KEPT: (&str, &str) = ("Answers/Garage.md", "---\ntype: answer\n---\n\nThe garage is Pak Harto's.\n");
    let fake = Fake::new(&[GARAGE, TAX, LINKED, KEPT, CAKE]);
    let hits = [hit(KEPT, 5, 0.9), hit(LINKED, 5, 0.55), hit(GARAGE, 3, 0.52)];
    let said = fake.finds(true, &hits).memory().cite("where is the vehicle repaired", None, None).unwrap();
    assert_eq!(
        said,
        "## 1. Car/Notes.md:3-5 > Mobil (1970-01-01)
Lihat [[Tax]].

Bengkel di Jalan Merdeka.

## 2. Car/Garage.md:3 > Bengkel (1970-01-01)
Bengkel Pak Harto, ganti oli dan rem.

Put [[Car/Notes]] or the like beside each sentence. What no passage says, the notes do not say: tell the user so."
    );
    let said = fake.finds(false, &hits).memory().cite("where is the vehicle repaired", None, None).unwrap();
    assert!(said.ends_with(&format!("tell the user so.\n\n{STILL}")), "{said}");
}
