//! The history on a disk. A test does the work of the thread itself, and sets
//! the clock.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::*;
use crate::common::Via;
use crate::common::util::{now_ms, sha256_hex};

const SECOND: i64 = 1000;
const MINUTE: i64 = 60 * SECOND;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const DEVICE: &str = "1a2b3c4d";

struct Vault {
    folder: tempfile::TempDir,
}

/// One server's look at a vault, and what it told.
struct Server {
    root: PathBuf,
    history: History,
    told: Arc<Mutex<Vec<Entry>>>,
}

fn person() -> By {
    let actor = Actor {
        kind: ActorKind::Person,
        id: "owner".into(),
        name: "Owner".into(),
        via: Some(Via::Token),
        device: None,
    };
    By { actor, client: Some("app-1".into()), session: None, undoes: Vec::new(), restores: None, accepts: None }
}

fn ai() -> By {
    let actor =
        Actor { kind: ActorKind::Ai, id: "robot".into(), name: "Robot".into(), via: Some(Via::Key), device: None };
    By { actor, client: None, session: Some("s1".into()), undoes: Vec::new(), restores: None, accepts: None }
}

fn version(text: &str) -> Version {
    Version { hash: sha256_hex(text.as_bytes()), body: Some(text.to_string().into()), size: text.len() as u64 }
}

impl Vault {
    fn new() -> Vault {
        Vault { folder: tempfile::tempdir().unwrap() }
    }

    fn root(&self) -> PathBuf {
        self.folder.path().to_path_buf()
    }

    fn history(&self) -> PathBuf {
        self.root().join(".spacelink").join("history")
    }

    /// Changes a file as another program would.
    fn write(&self, path: &str, text: &str) {
        let file = self.root().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn open(&self) -> Server {
        self.open_as(DEVICE, HistoryOptions { days: 90, megabytes: 1000 })
    }

    fn open_as(&self, device: &str, options: HistoryOptions) -> Server {
        let history = History::new(self.root(), options, Some(device.into()), true);
        history.recorder.by_hand.store(true, Ordering::Relaxed);
        let told: Arc<Mutex<Vec<Entry>>> = Arc::default();
        let into = Arc::clone(&told);
        history.on_entry(Box::new(move |entry| into.lock().unwrap().push(entry.clone())));
        Server { root: self.root(), history, told }
    }

    /// Every line of the logs, by the name of its log.
    fn lines(&self) -> Vec<String> {
        let mut logs: Vec<PathBuf> = fs::read_dir(self.history()).unwrap().map(|item| item.unwrap().path()).collect();
        logs.retain(|file| file.extension().is_some_and(|extension| extension == "ndjson"));
        logs.sort();
        let whole = logs
            .iter()
            .flat_map(|log| fs::read_to_string(log).unwrap().lines().map(str::to_string).collect::<Vec<_>>());
        whole.filter(|line| !line.is_empty()).collect()
    }

    fn lines_or_none(&self) -> Vec<String> {
        if self.history().exists() { self.lines() } else { Vec::new() }
    }

    fn keeps(&self, text: &str) -> bool {
        let hash = sha256_hex(text.as_bytes());
        self.history().join("texts").join(&hash[..2]).join(format!("{hash}.gz")).exists()
    }
}

impl Server {
    fn wait(&self, ms: i64) {
        self.history.recorder.ahead.fetch_add(ms, Ordering::Relaxed);
    }

    fn compare(&self) {
        self.history.recorder.catch_up(false);
    }

    fn tick(&self) {
        self.history.recorder.tick();
    }

    fn there(&self, path: &str) -> Option<Version> {
        fs::read_to_string(self.root.join(path)).ok().map(|text| version(&text))
    }

    fn change(&self, action: Action, path: &str, after: Option<Version>) -> Change {
        let before = self.there(path).map_or(Before::Nothing, Before::Version);
        Change { action, path: path.into(), from: None, before, after }
    }

    /// Saves as the store does.
    fn try_save(&self, path: &str, text: &str, by: &By) -> Result<Token, VaultError> {
        let action = if self.root.join(path).exists() { Action::Edit } else { Action::Create };
        let token = self.history.prepare(self.change(action, path, Some(version(text))), by)?;
        fs::create_dir_all(self.root.join(path).parent().unwrap()).unwrap();
        fs::write(self.root.join(path), text).unwrap();
        Ok(token)
    }

    fn save(&self, path: &str, text: &str, by: &By) -> Token {
        self.try_save(path, text, by).unwrap()
    }

    fn remove(&self, path: &str, by: &By) -> Token {
        let token = self.history.prepare(self.change(Action::Remove, path, None), by).unwrap();
        fs::remove_file(self.root.join(path)).unwrap();
        token
    }

    fn rename(&self, from: &str, to: &str, by: &By) -> Token {
        let after = self.there(from).map(|version| Version { body: None, ..version });
        let change =
            Change { action: Action::Rename, path: to.into(), from: Some(from.into()), before: Before::Nothing, after };
        let token = self.history.prepare(change, by).unwrap();
        fs::rename(self.root.join(from), self.root.join(to)).unwrap();
        token
    }

    /// What the watcher says of a path.
    fn sees(&self, path: &str) {
        self.history.outside(path, self.there(path));
    }

    fn all(&self, query: Query) -> Vec<Listed> {
        self.history.list(&Query { limit: 500, ..query }, &|_| true).unwrap().entries
    }

    /// The entries as one word each, the oldest first.
    fn story(&self) -> Vec<String> {
        let mut entries = self.all(Query::default());
        entries.reverse();
        entries.iter().map(|listed| told(&listed.entry)).collect()
    }

    fn text(&self, id: &str, side: Side) -> Option<String> {
        let kept = self.history.text(id, side, &|_| true).unwrap().expect("no such entry");
        kept.body.map(|body| String::from_utf8(body.to_vec()).unwrap())
    }

    fn said(&self) -> Vec<String> {
        self.told.lock().unwrap().iter().map(told).collect()
    }
}

fn told(entry: &Entry) -> String {
    let who = entry.actor.id.as_str();
    let what = format!("{:?}", entry.action).to_lowercase();
    let from = entry.from.as_ref().map(|from| format!("{from} > ")).unwrap_or_default();
    let late = if entry.late { " late" } else { "" };
    format!("{who} {what} {from}{}{late}", entry.path)
}

fn refusal(error: VaultError) -> (u16, String) {
    match error {
        VaultError::Refused { status, message } => (status, message),
        other => panic!("{other:?}"),
    }
}

/* ------------------------------------------------------------------ *
 * The shared log
 * ------------------------------------------------------------------ */

#[derive(Deserialize)]
struct Expected {
    now: i64,
    files: BTreeMap<String, String>,
    lists: Vec<ExpectedList>,
    undone: Vec<String>,
    joined: Joined,
    #[serde(rename = "leftOut")]
    left_out: BTreeMap<String, String>,
    texts: Vec<ExpectedText>,
}

#[derive(Deserialize)]
struct ExpectedList {
    about: String,
    #[serde(default)]
    rules: Vec<Rule>,
    query: Asked,
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct Rule {
    folder: String,
    access: String,
}

#[derive(Deserialize)]
struct Asked {
    path: Option<String>,
    actor: Option<String>,
    kind: Option<ActorKind>,
    session: Option<String>,
    since: Option<i64>,
    until: Option<i64>,
    before: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct Joined {
    id: String,
    after: String,
    until: i64,
    saves: u32,
}

#[derive(Deserialize)]
struct ExpectedText {
    about: String,
    id: String,
    side: String,
    text: Option<String>,
}

fn copy_folder(from: &std::path::Path, to: &std::path::Path) {
    fs::create_dir_all(to).unwrap();
    for item in fs::read_dir(from).unwrap() {
        let item = item.unwrap();
        let target = to.join(item.file_name());
        if item.file_type().unwrap().is_dir() {
            copy_folder(&item.path(), &target);
        } else {
            fs::copy(item.path(), target).unwrap();
        }
    }
}

#[test]
fn the_log_both_servers_share_reads_as_it_should() {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../server/testing/fixtures/history-log");
    let expected: Expected = serde_json::from_str(&fs::read_to_string(fixture.join("expected.json")).unwrap()).unwrap();
    let vault = Vault::new();
    expected.files.iter().for_each(|(path, text)| vault.write(path, text));
    copy_folder(&fixture.join("history"), &vault.history());
    let lines = vault.lines();
    let server = vault.open();
    server.wait(expected.now - now_ms());
    server.compare();
    assert_eq!(vault.lines(), lines, "nothing is new");

    for list in &expected.lists {
        let asked = &list.query;
        let query = Query {
            path: asked.path.clone(),
            actor: asked.actor.clone(),
            kind: asked.kind,
            session: asked.session.clone(),
            since: asked.since,
            until: asked.until,
            before: asked.before.clone(),
            limit: asked.limit.unwrap_or(100),
        };
        let hidden: Vec<String> =
            list.rules.iter().filter(|rule| rule.access == "none").map(|rule| format!("{}/", rule.folder)).collect();
        let can = |path: &str| !hidden.iter().any(|folder| path.starts_with(folder.as_str()));
        let page = server.history.list(&query, &can).unwrap();
        let ids: Vec<&String> = page.entries.iter().map(|listed| &listed.entry.id).collect();
        assert_eq!(ids, list.ids.iter().collect::<Vec<_>>(), "{}", list.about);
    }
    let all = server.all(Query::default());
    let mut undone: Vec<&String> = all.iter().filter(|listed| listed.undone).map(|listed| &listed.entry.id).collect();
    undone.sort();
    let mut wanted: Vec<&String> = expected.undone.iter().collect();
    wanted.sort();
    assert_eq!(undone, wanted);
    let joined = &all.iter().find(|listed| listed.entry.id == expected.joined.id).unwrap().entry;
    assert_eq!(
        (joined.after.as_ref(), joined.until, joined.saves),
        (Some(&expected.joined.after), Some(expected.joined.until), Some(expected.joined.saves))
    );
    assert!(
        !expected.left_out.is_empty() && all.iter().all(|listed| !expected.left_out.contains_key(&listed.entry.id))
    );
    for text in &expected.texts {
        let side = if text.side == "before" { Side::Before } else { Side::After };
        assert_eq!(server.text(&text.id, side), text.text, "{}", text.about);
    }
}

/* ------------------------------------------------------------------ *
 * Changes through a server
 * ------------------------------------------------------------------ */

#[test]
fn every_change_is_one_line_with_the_text_from_before() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("A.md", "one", &ai());
    let edit = server.save("A.md", "two", &ai()).entry.unwrap();
    server.rename("A.md", "B.md", &ai());
    let remove = server.remove("B.md", &ai()).entry.unwrap();
    assert_eq!(
        server.story(),
        ["robot create A.md", "robot edit A.md", "robot rename A.md > B.md", "robot remove B.md"]
    );
    assert_eq!(server.text(&edit.id, Side::Before).as_deref(), Some("one"));
    assert_eq!(server.text(&edit.id, Side::After).as_deref(), Some("two"));
    assert_eq!(server.text(&remove.id, Side::Before).as_deref(), Some("two"));
    assert!(server.said().is_empty(), "who made a change tells of it");
    let line = &vault.lines()[1];
    let hash = |text: &str| sha256_hex(text.as_bytes());
    let (id, time) = (&edit.id, edit.time);
    assert_eq!(
        line,
        &format!(
            r#"{{"v":1,"id":"{id}","time":{time},"action":"edit","path":"A.md","before":"{}","after":"{}","size":3,"actor":{{"kind":"ai","id":"robot","name":"Robot","via":"key"}},"session":"s1"}}"#,
            hash("one"),
            hash("two")
        )
    );
    assert_eq!(super::files::time_of(id), Some(time));
}

#[test]
fn saves_of_one_person_in_one_app_are_one_entry_until_they_pause() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let server = vault.open();
    server.compare();
    assert!(server.save("A.md", "1", &person()).entry.is_some());
    for text in ["2", "3", "4"] {
        server.wait(MINUTE / 2);
        assert!(server.save("A.md", text, &person()).entry.is_none(), "it stands in the first one");
    }
    let [run] = &server.all(Query::default())[..] else { panic!("{:?}", server.story()) };
    assert_eq!(run.entry.saves, Some(4));
    assert!(run.entry.until.unwrap() >= run.entry.time + 3 * MINUTE / 2);
    assert_eq!(server.text(&run.entry.id, Side::Before).as_deref(), Some("0"));
    assert_eq!(server.text(&run.entry.id, Side::After).as_deref(), Some("4"), "before it is written, too");
    // Another app, an AI, and a pause each begin a new one.
    server.save("A.md", "5", &By { client: Some("app-2".into()), ..person() });
    server.save("A.md", "6", &ai());
    server.save("A.md", "7", &person());
    server.wait(10 * MINUTE);
    server.save("A.md", "8", &person());
    let saves: Vec<Option<u32>> = server.all(Query::default()).iter().map(|listed| listed.entry.saves).collect();
    assert_eq!(saves, [None, None, None, None, Some(4)]);
    // The text an AI wrote over is there, though no minute had passed.
    assert!(vault.keeps("5"));
}

#[test]
fn a_run_ends_after_an_hour_and_is_written_down_each_minute() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let server = vault.open();
    server.compare();
    for minute in 1..=61 {
        server.save("A.md", &minute.to_string(), &person());
        server.wait(MINUTE);
        server.tick();
        if minute == 2 {
            assert!(vault.lines().last().unwrap().contains(r#""saves":2"#), "a crash costs a minute at most");
            assert!(vault.keeps("2"));
        }
    }
    let saves: Vec<Option<u32>> = server.all(Query::default()).iter().map(|listed| listed.entry.saves).collect();
    assert_eq!(saves, [None, Some(60)]);
}

#[test]
fn a_change_that_did_not_happen_is_taken_back() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let server = vault.open();
    server.compare();
    for by in [ai(), person()] {
        let token = server.history.prepare(server.change(Action::Edit, "A.md", Some(version("no"))), &by).unwrap();
        server.history.failed(token);
    }
    assert!(server.story().is_empty());
    assert!(vault.lines().last().unwrap().ends_with(r#""void":true}"#));
    server.save("A.md", "1", &person());
    let token = server.history.prepare(server.change(Action::Edit, "A.md", Some(version("no"))), &person()).unwrap();
    server.history.failed(token);
    server.save("A.md", "2", &person());
    let [run] = &server.all(Query::default())[..] else { panic!("{:?}", server.story()) };
    assert_eq!((run.entry.saves, server.text(&run.entry.id, Side::After).as_deref()), (Some(2), Some("2")));
    server.compare();
    assert_eq!(server.story(), ["owner edit A.md"], "what is known went back with it");
}

#[test]
fn what_nobody_saw_is_written_down_before_the_change() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    vault.write("B.md", "b");
    vault.write("C.md", "c");
    let server = vault.open();
    server.compare();
    vault.write("A.md", "outside");
    server.save("A.md", "1", &ai());
    vault.write("B.md", "outside b");
    server.rename("B.md", "D.md", &ai());
    fs::remove_file(vault.root().join("C.md")).unwrap();
    server.save("C.md", "again", &ai());
    let story = [
        "outside edit A.md late",
        "robot edit A.md",
        "outside edit B.md late",
        "robot rename B.md > D.md",
        "outside remove C.md late",
        "robot create C.md",
    ];
    assert_eq!(server.story(), story);
    assert_eq!(server.said(), [story[0], story[2], story[4]]);
    assert!(vault.keeps("outside b"), "the undo of a rename has a text");
}

#[test]
fn an_ai_is_refused_what_cannot_be_undone_and_a_person_nothing() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    let big = || Version { hash: String::new(), body: None, size: MAX_KEPT_BYTES + 1 };
    let remove = |by: &By| {
        let before = Before::Version(big());
        let change = Change { action: Action::Remove, path: "film.mp4".into(), from: None, before, after: None };
        server.history.prepare(change, by)
    };
    let too_big = r#""film.mp4" is too big to keep a copy of, so an AI cannot change or delete it."#;
    assert_eq!(refusal(remove(&ai()).unwrap_err()), (413, too_big.into()));
    let entry = remove(&person()).unwrap().entry.unwrap();
    assert_eq!((entry.no_before, entry.size, entry.before), (Some(NoText::TooBig), Some(MAX_KEPT_BYTES + 1), None));
    let unreadable = |by: &By| {
        let before = Before::Unreadable("EACCES".into());
        let after = Some(version("x"));
        server.history.prepare(Change { action: Action::Edit, path: "A.md".into(), from: None, before, after }, by)
    };
    let not_kept = "The change was not saved, because its history could not be kept. (EACCES)";
    assert_eq!(refusal(unreadable(&ai()).unwrap_err()), (503, not_kept.into()));
    assert_eq!(unreadable(&person()).unwrap().entry.unwrap().no_before, Some(NoText::Unknown));
}

#[cfg(unix)]
#[test]
fn a_history_that_cannot_be_kept_stops_an_ai_only_and_works_again_by_itself() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let elsewhere = tempfile::tempdir().unwrap();
    fs::create_dir(vault.root().join(".spacelink")).unwrap();
    std::os::unix::fs::symlink(elsewhere.path(), vault.history()).unwrap();
    let server = vault.open();
    server.compare();
    let (status, message) = refusal(server.try_save("A.md", "1", &ai()).unwrap_err());
    assert_eq!(status, 503);
    assert_eq!(message, "The change was not saved, because its history could not be kept. (ENOTDIR)");
    assert!(server.try_save("A.md", "1", &person()).unwrap().entry.is_none());
    let problem = "History cannot be kept (ENOTDIR). Notes are saved as usual; AI changes are refused.";
    assert_eq!(server.history.working(), Working { working: false, days: 90, problem: Some(problem.into()) });
    assert!(fs::read_dir(elsewhere.path()).unwrap().next().is_none(), "nothing is written through a link");
    assert_eq!(server.history.list(&Query::default(), &|_| true).unwrap(), Page::default());

    fs::remove_file(vault.history()).unwrap();
    assert_eq!(server.history.working(), Working { working: true, days: 90, problem: None });
    server.save("A.md", "2", &ai());
    assert_eq!(server.story(), ["robot edit A.md"]);
}

/* ------------------------------------------------------------------ *
 * Changes outside
 * ------------------------------------------------------------------ */

#[test]
fn what_other_programs_do_is_written_down_and_told() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    vault.write("Old/B.md", "b");
    vault.write("C.md", "c");
    let server = vault.open();
    server.compare();
    assert!(vault.lines_or_none().is_empty(), "the first look makes no entries");
    vault.write("A.md", "1");
    server.sees("A.md");
    server.sees("A.md");
    vault.write("New/B.md", "b");
    fs::remove_file(vault.root().join("Old/B.md")).unwrap();
    server.sees("Old/B.md");
    server.sees("New/B.md");
    fs::remove_file(vault.root().join("C.md")).unwrap();
    server.sees("C.md");
    assert_eq!(server.story(), ["outside edit A.md", "outside rename Old/B.md > New/B.md"], "C may come back");
    server.wait(2 * SECOND);
    server.tick();
    let story = ["outside edit A.md", "outside rename Old/B.md > New/B.md", "outside remove C.md"];
    assert_eq!(server.story(), story);
    assert_eq!(server.said(), story);
    let all = server.all(Query::default());
    assert!(all.iter().all(|listed| listed.text_kept && listed.entry.session == all[0].entry.session));
    assert!(all[0].entry.session.as_ref().unwrap().starts_with("out-"));
    assert_eq!(server.text(&all[2].entry.id, Side::Before).as_deref(), Some("0"), "copied before anybody changed it");
    server.wait(5 * SECOND);
    vault.write("N.md", "new");
    server.sees("N.md");
    let last = server.all(Query::default()).remove(0).entry;
    assert_eq!((last.action, last.no_before), (Action::Create, None));
    assert_ne!(last.session, all[0].entry.session);
}

#[test]
fn a_file_that_goes_and_comes_back_is_an_edit_or_nothing() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    vault.write("B.md", "b");
    let server = vault.open();
    server.compare();
    for (path, text) in [("A.md", "1"), ("B.md", "b")] {
        fs::remove_file(vault.root().join(path)).unwrap();
        server.sees(path);
        vault.write(path, text);
        server.sees(path);
    }
    server.wait(MINUTE);
    server.tick();
    assert_eq!(server.story(), ["outside edit A.md"]);
    // And when the next thing that happens to it comes through a server.
    fs::remove_file(vault.root().join("A.md")).unwrap();
    server.sees("A.md");
    vault.write("A.md", "2");
    server.save("A.md", "3", &ai());
    assert_eq!(server.story(), ["outside edit A.md", "outside edit A.md", "robot edit A.md"]);
}

/// Most programs empty a file, and then write it. The watcher can look in between.
#[test]
fn a_note_seen_while_it_is_being_written_was_not_emptied() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    vault.write("B.md", "0");
    vault.write("C.md", "0");
    let server = vault.open();
    server.compare();
    for path in ["A.md", "B.md", "C.md"] {
        vault.write(path, "");
        server.sees(path);
        server.sees(path);
    }
    vault.write("A.md", "1");
    server.sees("A.md");
    vault.write("B.md", "1");
    server.save("B.md", "2", &ai());
    assert_eq!(server.story(), ["outside edit A.md", "outside edit B.md", "robot edit B.md"]);
    // One that is empty and stays so was emptied.
    server.wait(2 * SECOND);
    server.tick();
    let all = server.all(Query::default());
    let last = &all[0].entry;
    assert_eq!((all.len(), told(last).as_str(), last.size), (4, "outside edit C.md", Some(0)));
    assert!(all.iter().all(|listed| listed.entry.path == "C.md" || listed.entry.size == Some(1)));
}

#[test]
fn an_attachment_is_written_down_once_it_is_whole() {
    let vault = Vault::new();
    vault.write("old.png", "o");
    let server = vault.open();
    server.compare();
    for text in ["a", "ab", "abc"] {
        vault.write("new.png", text);
        server.sees("new.png");
        server.wait(SECOND);
        server.tick();
    }
    assert!(server.story().is_empty());
    server.wait(SECOND);
    vault.write("old.png", "changed");
    server.sees("old.png");
    server.wait(2 * SECOND);
    server.tick();
    let all = server.all(Query::default());
    assert_eq!(server.story(), ["outside create new.png", "outside edit old.png"]);
    assert_eq!(server.text(&all[1].entry.id, Side::After).as_deref(), Some("abc"));
    assert_eq!((all[0].entry.no_before, all[0].text_kept), (Some(NoText::Unknown), false));
}

#[test]
fn what_changed_while_no_server_ran_is_found() {
    let vault = Vault::new();
    for (path, text) in [("A.md", "a"), ("B.md", "b"), ("C.md", "c"), ("D.md", "d"), ("E.canvas", "{}")] {
        vault.write(path, text);
    }
    let server = vault.open();
    server.compare();
    server.save("A.md", "a2", &person());
    drop(server);
    assert!(!vault.history().join(format!("watch.{DEVICE}.lock")).exists());
    vault.write("B.md", "b2");
    fs::remove_file(vault.root().join("C.md")).unwrap();
    fs::rename(vault.root().join("D.md"), vault.root().join("Moved.md")).unwrap();
    vault.write("New.md", "n");
    let server = vault.open();
    server.compare();
    let mut story = server.story();
    story.sort();
    let late = [
        "outside create New.md late",
        "outside edit B.md late",
        "outside remove C.md late",
        "outside rename D.md > Moved.md late",
        "owner edit A.md",
    ];
    assert_eq!(story, late);
    assert!(server.said().is_empty(), "nobody is told of what is found at the start");
    drop(server);
    let server = vault.open();
    server.compare();
    assert_eq!(server.story().len(), late.len(), "it is found once");
}

/// A change made after the last writing down of the hashes, and then one outside.
#[test]
fn a_change_outside_after_one_through_a_server_that_was_killed_is_found() {
    let vault = Vault::new();
    vault.write("A.md", "a");
    let server = vault.open();
    server.compare();
    server.save("A.md", "b", &ai());
    std::mem::forget(server);
    vault.write("A.md", "c");
    let server = vault.open();
    server.wait(16 * SECOND);
    server.compare();
    assert_eq!(server.story(), ["robot edit A.md", "outside edit A.md late"]);
}

#[test]
fn a_folder_that_cannot_be_looked_at_is_not_one_without_notes() {
    let vault = Vault::new();
    vault.write("A.md", "a");
    let server = vault.open();
    server.compare();
    // Another folder is at the place: an empty mount point.
    let away = tempfile::tempdir().unwrap();
    let aside = away.path().join("vault");
    fs::rename(vault.root(), &aside).unwrap();
    server.compare();
    assert!(!vault.root().exists(), "the folder of notes is never made");
    fs::create_dir(vault.root()).unwrap();
    server.history.recorder.catch_up(true);
    assert!(!vault.root().join(".spacelink").join("history").join("2026-01").exists());
    fs::remove_dir_all(vault.root()).unwrap();
    fs::rename(&aside, vault.root()).unwrap();
    server.history.recorder.catch_up(true);
    assert!(server.story().is_empty(), "{:?}", server.story());
}

/* ------------------------------------------------------------------ *
 * Others on the same vault
 * ------------------------------------------------------------------ */

#[test]
fn one_process_of_a_pc_records_what_changes_outside() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let (first, second) = (vault.open(), vault.open());
    first.compare();
    second.compare();
    vault.write("A.md", "1");
    first.sees("A.md");
    second.sees("A.md");
    assert_eq!(first.story(), ["outside edit A.md"]);
    // What one saves is no news to the other, not even when the other is behind.
    for text in ["2", "3", "4"] {
        second.save("A.md", text, &ai());
    }
    let last = version("3");
    first.history.outside("A.md", Some(last));
    first.sees("A.md");
    assert_eq!(first.story().len(), 4);
    // A person's saves are joined only by the one that has the lock.
    assert!(second.save("A.md", "5", &person()).entry.is_some());
    assert!(second.save("A.md", "6", &person()).entry.is_some());
    // The first one is killed, and the second takes over.
    std::mem::forget(first);
    vault.write("A.md", "7");
    second.wait(16 * SECOND);
    second.tick();
    assert_eq!(second.story().last().unwrap(), "outside edit A.md late");
    assert_eq!(second.story().len(), 7);
}

/// The log is up to a minute behind what a person types, and an assistant has a
/// server of its own, which knows only the log.
#[test]
fn what_a_person_types_is_no_change_from_outside_to_the_server_an_ai_writes_through() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let (first, second) = (vault.open(), vault.open());
    first.compare();
    second.compare();
    // Entries two processes make in one millisecond stand in any order.
    let turn = || [&first, &second].map(|server| server.wait(2));
    for text in ["1", "2", "3"] {
        first.save("A.md", text, &person());
    }
    turn();
    second.save("A.md", "ai", &ai());
    turn();
    for text in ["4", "5"] {
        first.save("A.md", text, &person());
    }
    turn();
    let last = second.save("A.md", "ai again", &ai()).entry.unwrap();
    let expected = ["owner edit A.md", "robot edit A.md", "owner edit A.md", "robot edit A.md"];
    assert_eq!(first.story(), expected);
    assert_eq!(second.text(&last.id, Side::Before).as_deref(), Some("5"));

    // Nobody types into the note any more: then it was somebody else.
    vault.write("A.md", "elsewhere");
    turn();
    second.save("A.md", "ai once more", &ai());
    assert_eq!(first.story()[4..], ["outside edit A.md late", "robot edit A.md"]);

    // Nor does anybody whose server was killed.
    turn();
    first.save("A.md", "typed", &person());
    first.save("A.md", "typed on", &person());
    std::mem::forget(first);
    vault.write("A.md", "elsewhere again");
    second.wait(16 * SECOND);
    second.save("A.md", "the last", &ai());
    assert_eq!(second.story()[7..], ["outside edit A.md late", "robot edit A.md"]);
}

#[test]
fn a_change_of_another_pc_in_a_synced_folder_is_not_one_from_outside() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let (here, there) = (vault.open(), vault.open_as("9f8e7d6c", HistoryOptions { days: 90, megabytes: 1000 }));
    here.compare();
    there.compare();
    // Its log came first.
    there.save("A.md", "1", &ai());
    here.sees("A.md");
    // The file came first: seen, and left out once the log says who made it.
    vault.write("A.md", "2");
    here.sees("A.md");
    vault.write("A.md", "1");
    there.save("A.md", "2", &ai());
    assert_eq!(here.story(), ["robot edit A.md", "robot edit A.md"]);
    assert_eq!(vault.lines().len(), 3);
}

#[test]
fn a_torn_line_costs_only_itself() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("A.md", "1", &ai());
    let log = fs::read_dir(vault.history()).unwrap().map(|item| item.unwrap().path());
    let log = log.into_iter().find(|file| file.extension().is_some_and(|extension| extension == "ndjson")).unwrap();
    let mut text = fs::read_to_string(&log).unwrap();
    text.push_str("\n{\"v\":1,\"id\":\"0mx");
    fs::write(&log, text).unwrap();
    server.save("A.md", "2", &ai());
    assert_eq!(server.story(), ["robot create A.md", "robot edit A.md"]);
    drop(server);
    assert_eq!(vault.open().story().len(), 2);
}

/* ------------------------------------------------------------------ *
 * Asking, erasing and clearing
 * ------------------------------------------------------------------ */

#[test]
fn an_undone_change_says_so_until_its_undo_is_undone() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("A.md", "1", &ai());
    let edit = server.save("A.md", "2", &ai()).entry.unwrap();
    let undo = server.save("A.md", "1", &By { undoes: vec![edit.id.clone()], ..person() }).entry.unwrap();
    let undone = |server: &Server| -> Vec<String> {
        server.all(Query::default()).into_iter().filter(|listed| listed.undone).map(|listed| listed.entry.id).collect()
    };
    assert_eq!(undone(&server), std::slice::from_ref(&edit.id));
    server.save("A.md", "2", &By { undoes: vec![undo.id.clone()], ..person() });
    assert_eq!(undone(&server), [undo.id]);
}

/// What somebody hears who may not see `Private`.
fn open(path: &str) -> bool {
    !path.starts_with("Private/")
}

#[test]
fn a_hidden_change_is_told_by_nothing() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("Open.md", "1", &person());
    let hidden = server.save("Private/A.md", "secret", &person()).entry.unwrap();
    // Two that undo, or bring back, across that line, either way.
    let marks = By { undoes: vec![hidden.id.clone()], restores: Some(hidden.id.clone()), ..person() };
    let edit = server.save("Open.md", "2", &marks).entry.unwrap();
    server.save("Private/A.md", "more", &By { undoes: vec![edit.id.clone()], ..person() });
    let moved = server.rename("Private/A.md", "Out.md", &person()).entry.unwrap();
    let after = server.save("Out.md", "out", &ai()).entry.unwrap();

    let page = server.history.list_for(&Query { limit: 500, ..Query::default() }, &open).unwrap();
    let told = serde_json::to_string(&page).unwrap();
    assert_eq!(page.entries.len(), 3, "{told}");
    for secret in ["Private", hidden.id.as_str(), moved.id.as_str(), "undoes", "restores", "\"undone\":true"] {
        assert!(!told.contains(secret), "{secret} in {told}");
    }
    // Its story begins where it can be seen.
    let of = |path: &str| {
        let page = server.history.list_for(&Query { path: Some(path.into()), limit: 500, ..Query::default() }, &open);
        page.unwrap().entries.iter().map(|listed| listed.entry.id.clone()).collect::<Vec<_>>()
    };
    assert_eq!(of("Out.md"), std::slice::from_ref(&after.id));
    assert_eq!(of("Private/A.md"), Vec::<String>::new());

    let text = |id: &str, side| server.history.text(id, side, &open).unwrap().is_some();
    assert!(text(&after.id, Side::Before) && !text(&hidden.id, Side::After) && !text(&moved.id, Side::After));
    // Somebody who may see it all is told all of it.
    let whole = server.history.list(&Query { limit: 500, ..Query::default() }, &|_| true).unwrap();
    let edit = whole.entries.iter().find(|listed| listed.entry.id == edit.id).unwrap();
    assert!(edit.undone && edit.entry.undoes == [hidden.id.as_str()] && edit.entry.restores.is_some());
}

#[test]
fn erasing_leaves_what_was_in_a_folder_that_may_not_be_changed() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("Private/A.md", "secret", &person());
    server.rename("Private/A.md", "Out.md", &person());
    server.save("Out.md", "out", &person());
    // Counted is what they may see.
    assert_eq!(server.history.forget("Out.md", &person(), &|path, _| open(path)).unwrap(), 1);
    let left = server.story();
    assert!(left.iter().any(|one| one.ends_with("create Private/A.md")), "{left:?}");
    assert!(!left.iter().any(|one| one.ends_with("edit Out.md")), "{left:?}");
}

#[test]
fn pages_follow_one_another_over_months() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.wait(-80 * DAY);
    for number in 0..8 {
        server.save(&format!("{number}.md"), "x", &ai());
        server.wait(10 * DAY);
    }
    let mut query = Query { limit: 3, ..Query::default() };
    let mut seen = Vec::new();
    loop {
        let page = server.history.list(&query, &|path| path != "5.md").unwrap();
        seen.extend(page.entries.into_iter().map(|listed| listed.entry.path));
        let Some(next) = page.next else { break };
        query.before = Some(next);
    }
    assert_eq!(seen, ["7.md", "6.md", "4.md", "3.md", "2.md", "1.md", "0.md"]);
    // In a history that was just opened, too.
    drop(server);
    assert_eq!(vault.open().all(Query { path: Some("0.md".into()), ..Query::default() }).len(), 1);
    assert_eq!(server_after(&vault, 15 * DAY).all(Query::default()).len(), 7, "what is too old is not listed");
}

/// How far away the next month is, from ten minutes before it on.
fn to_the_end_of_the_month() -> i64 {
    files::span_of(&files::month_of(now_ms())).unwrap().1 - 10 * MINUTE - now_ms()
}

#[test]
fn a_clock_put_back_into_the_month_before_hides_nothing() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.wait(to_the_end_of_the_month() + 15 * MINUTE);
    server.save("A.md", "one", &ai());
    server.save("B.md", "new", &person());
    server.wait(-15 * MINUTE);
    let second = server.save("A.md", "two", &ai()).entry.unwrap();
    server.save("A.md", "one", &By { undoes: vec![second.id.clone()], ..ai() });
    assert_eq!(server.text(&second.id, Side::After).as_deref(), Some("two"));
    assert_eq!(server.story(), ["robot create A.md", "owner create B.md", "robot edit A.md", "robot edit A.md"]);
    let all = server.all(Query::default());
    assert_eq!(all.iter().map(|listed| listed.undone).collect::<Vec<_>>(), [false, true, false, false]);
    for listed in &all {
        assert_eq!(files::time_of(&listed.entry.id), Some(listed.entry.time));
    }
    server.save("B.md", "new 1", &person());
    server.save("B.md", "new 12", &person());
    let typed = server.all(Query { path: Some("B.md".into()), ..Query::default() });
    assert_eq!(typed.iter().map(|listed| listed.entry.saves).collect::<Vec<_>>(), [Some(2), None]);
    assert_eq!(server.history.forget("A.md", &person(), &|_, _| true).unwrap(), 3);
    assert!(server.all(Query { path: Some("A.md".into()), ..Query::default() }).is_empty());
}

#[test]
fn erasing_reaches_what_a_pc_with_a_clock_that_is_ahead_wrote_down() {
    let vault = Vault::new();
    let theirs = vault.open_as("0a0b0c0d", HistoryOptions { days: 90, megabytes: 1000 });
    theirs.wait(to_the_end_of_the_month() + 15 * MINUTE);
    theirs.save("A.md", "theirs", &ai());
    let server = vault.open();
    server.wait(to_the_end_of_the_month());
    assert_eq!(server.story(), ["robot create A.md"]);
    assert_eq!(server.history.forget("A.md", &person(), &|_, _| true).unwrap(), 1);
    assert!(server.story().is_empty());
}

fn server_after(vault: &Vault, ms: i64) -> Server {
    let server = vault.open();
    server.wait(ms);
    server
}

/// The logs are read whole first, which takes a while in an old vault.
#[test]
fn erasing_leaves_a_text_that_another_note_takes_up_meanwhile() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    for text in ["shared", "secret", "own"] {
        server.save("A.md", text, &ai());
    }
    let recorder = &server.history.recorder;
    let erased = recorder.erase("A.md", &person(), &|_, _| true).unwrap();
    assert_eq!((erased.count, erased.texts.len()), (3, 2));
    server.save("B.md", "shared", &ai());
    let gone = server.remove("B.md", &ai()).entry.unwrap();
    recorder.drop_erased(&erased).unwrap();
    assert_eq!(server.text(&gone.id, Side::Before).as_deref(), Some("shared"));
    assert!(!vault.keeps("secret"));
    assert_eq!(server.story(), ["robot create B.md", "robot remove B.md"]);
}

#[test]
fn erasing_a_note_takes_its_names_and_texts_but_not_what_others_need() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("Secret.md", "password", &person());
    for text in ["password 1", "password 2", "shared"] {
        server.save("Secret.md", text, &person());
        server.wait(MINUTE);
        server.tick();
    }
    server.rename("Secret.md", "Plain.md", &person());
    server.save("Other.md", "shared", &ai());
    server.save("Other.md", "else", &ai());
    server.save("Plain.md", "now", &person());
    assert!(vault.keeps("password 1"));
    assert_eq!(refusal(server.history.forget("Plain.md", &ai(), &|_, _| true).unwrap_err()).0, 403);
    assert_eq!(server.history.forget("Plain.md", &person(), &|_, _| true).unwrap(), 4);
    assert_eq!(server.story(), ["robot create Other.md", "robot edit Other.md"]);
    for gone in ["password", "password 1", "password 2"] {
        assert!(!vault.keeps(gone), "{gone}");
    }
    assert!(vault.keeps("shared") && vault.keeps("else"));
    let line: Entry = serde_json::from_str(vault.lines().last().unwrap()).unwrap();
    assert_eq!((line.action, line.names), (Action::Forget, vec!["Plain.md".into(), "Secret.md".into()]));
    server.save("Plain.md", "after", &ai());
    assert_eq!(server.story().last().unwrap(), "robot edit Plain.md");
    server.compare();
    assert_eq!(server.story().len(), 3);
}

/// Text that does not pack well.
fn noise(seed: u32, length: usize) -> String {
    let mut state = seed.wrapping_mul(2_654_435_761) | 1;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        char::from(33 + (state % 90) as u8)
    };
    (0..length).map(|_| next()).collect()
}

#[test]
fn old_texts_make_room_and_young_ones_do_not() {
    let vault = Vault::new();
    let server = vault.open_as(DEVICE, HistoryOptions { days: 90, megabytes: 1 });
    server.compare();
    server.wait(-30 * DAY);
    let texts: Vec<String> = (1..=8).map(|seed| noise(seed, 500_000)).collect();
    for text in &texts[..4] {
        server.save("A.md", text, &ai());
    }
    server.wait(30 * DAY);
    server.history.recorder.make_room().unwrap();
    assert!(!vault.keeps(&texts[0]) && vault.keeps(&texts[2]) && vault.keeps(&texts[3]), "the oldest goes");
    assert_eq!(server.all(Query::default()).last().unwrap().entry.path, "A.md", "its entry stays");
    let mut saved = 0;
    let refused = texts[4..].iter().chain(&texts[..2]).find_map(|text| match server.try_save("A.md", text, &ai()) {
        Ok(_) => {
            saved += 1;
            server.wait(MINUTE);
            None
        }
        Err(error) => Some(refusal(error)),
    });
    let full = "The change was not saved, because its history is full. The user can give it more room in the settings of SpaceLink.";
    assert_eq!(refused, Some((503, full.into())), "{saved} saved");
    let working = server.history.working();
    let problem = "History is full. Notes are saved as usual; AI changes are refused until it is given more room in the settings of SpaceLink.";
    assert_eq!(working.problem.as_deref(), Some(problem));
    assert!(server.try_save("A.md", "a person", &person()).unwrap().entry.is_some());
    // A week later those are old, too.
    server.wait(8 * DAY);
    server.save("A.md", "again", &ai());
    assert!(server.history.working().working);
}

#[test]
fn the_sweep_takes_what_is_too_old_and_what_nothing_names() {
    let vault = Vault::new();
    vault.write("Still.md", "still");
    let server = vault.open();
    server.compare();
    server.wait(-120 * DAY);
    server.save("A.md", "old", &ai());
    server.save("A.md", "kept", &ai());
    let other = vault.history().join("2020-01.9f8e7d6c.ndjson");
    fs::write(&other, "\n").unwrap();
    let foreign = vault.history().join("texts").join("00");
    fs::create_dir_all(&foreign).unwrap();
    server.wait(60 * DAY);
    server.save("A.md", "newer", &ai());
    server.wait(60 * DAY);
    let hash = sha256_hex(b"new");
    server.history.recorder.keep(&hash, b"new", false).unwrap();
    server.history.recorder.sweep().unwrap();
    assert_eq!(server.story(), ["robot edit A.md"]);
    assert_eq!(vault.lines().len(), 1);
    assert!(!other.exists());
    assert!(!vault.keeps("old"));
    assert!(vault.keeps("kept") && vault.keeps("newer") && vault.keeps("still"));
    assert!(vault.keeps("new"), "its log may still come");
}

#[test]
fn a_text_used_again_while_the_sweep_runs_stays() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    let recorder = &server.history.recorder;
    let hash = sha256_hex(b"text");
    recorder.keep(&hash, b"text", false).unwrap();
    let file = recorder.folder.text_file(&hash).unwrap();
    let old = now_ms() - 10 * DAY;
    let make_old = || fs::File::options().write(true).open(&file).unwrap().set_modified(super::files::at(old)).unwrap();
    // The sweep chose it, and then a change came that uses it.
    make_old();
    server.save("A.md", "text", &ai());
    recorder.drop_unless_named(&hash, &file, now_ms()).unwrap();
    assert!(vault.keeps("text"));
    // Of another process, whose line is not read yet and whose text is young.
    make_old();
    let other = vault.open();
    other.save("B.md", "text", &ai());
    assert!(!recorder.folder.drop_text(&file, now_ms() - 2 * DAY));
    assert!(vault.keeps("text"));
}

/* ------------------------------------------------------------------ *
 * With its thread
 * ------------------------------------------------------------------ */

#[test]
fn the_thread_does_all_this_by_itself() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    vault.write("B.md", "b");
    let history = History::new(vault.root(), HistoryOptions { days: 90, megabytes: 1000 }, Some(DEVICE.into()), true);
    let until = |what: &str, done: &dyn Fn() -> bool| {
        let began = Instant::now();
        while !done() {
            assert!(began.elapsed() < Duration::from_secs(20), "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    history.catch_up();
    until("the first copy", &|| vault.history().join(format!("known.{DEVICE}.json")).exists());
    assert!(vault.keeps("0") && vault.keeps("b"));
    fs::remove_file(vault.root().join("B.md")).unwrap();
    history.outside("B.md", None);
    until("a removal", &|| !history.list(&Query::default(), &|_| true).unwrap().entries.is_empty());
    let create = Change {
        action: Action::Create,
        path: "N.md".into(),
        from: None,
        before: Before::Nothing,
        after: Some(version("typed")),
    };
    history.prepare(create, &person()).unwrap();
    until("a person's text", &|| vault.keeps("typed"));
    drop(history);
    assert!(!vault.history().join(format!("watch.{DEVICE}.lock")).exists());
}

/// Requests that were under way are still answered while the server stops.
#[test]
fn a_save_made_while_the_history_is_closed_is_written_down() {
    let vault = Vault::new();
    for round in 0..60 {
        let path = format!("{round}.md");
        let history =
            History::new(vault.root(), HistoryOptions { days: 90, megabytes: 1000 }, Some(DEVICE.into()), true);
        let last = std::thread::scope(|scope| {
            let saves = scope.spawn(|| {
                let mut before = Before::Nothing;
                for save in 0..12 {
                    let after = version(&format!("{round} {save}"));
                    let action = if save == 0 { Action::Create } else { Action::Edit };
                    let change = Change { action, path: path.clone(), from: None, before, after: Some(after.clone()) };
                    history.prepare(change, &person()).unwrap();
                    before = Before::Version(after);
                }
            });
            std::thread::sleep(Duration::from_micros(100 * round));
            history.close();
            saves.join().unwrap();
            format!("{round} 11")
        });
        std::mem::forget(history);
        assert!(vault.keeps(&last), "the text of round {round}");
        let lines = vault.lines();
        assert!(lines.iter().any(|line| line.contains(&sha256_hex(last.as_bytes()))), "the entry of round {round}");
        assert!(!vault.history().join(format!("watch.{DEVICE}.lock")).exists(), "the lock of round {round}");
    }
}

/// Between the last writing down and the end of [`History::close`].
#[test]
fn nothing_is_left_in_memory_once_it_is_closed() {
    let vault = Vault::new();
    vault.write("A.md", "0");
    let server = vault.open();
    server.compare();
    server.save("A.md", "1", &person());
    server.history.recorder.closed.store(true, Ordering::Release);
    assert!(server.save("A.md", "2", &person()).entry.is_some(), "no part of one that is not written again");
    server.save("B.md", "b", &person());
    assert!(vault.keeps("1") && vault.keeps("2") && vault.keeps("b"));
    assert_eq!(vault.lines().len(), 3);
}

/// The first count is made beside the changes, but not only after a while.
#[test]
fn an_ai_that_floods_the_history_is_stopped_soon() {
    let vault = Vault::new();
    let history = History::new(vault.root(), HistoryOptions { days: 90, megabytes: 1 }, Some(DEVICE.into()), true);
    let mut before = Before::Nothing;
    let mut made = 0;
    let began = Instant::now();
    while began.elapsed() < Duration::from_secs(3) {
        let after = version(&noise(made + 1, 300_000));
        let action = if made == 0 { Action::Create } else { Action::Edit };
        let change = Change { action, path: "A.md".into(), from: None, before, after: Some(after.clone()) };
        if history.prepare(change, &ai()).is_err() {
            assert!(!history.working().working);
            return;
        }
        before = Before::Version(after);
        made += 1;
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("{made} changes, and room for four");
}
