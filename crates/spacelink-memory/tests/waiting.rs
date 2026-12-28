//! What an assistant is told where a person has to agree to its changes first. With
//! the app running and closed, against the real server; and against one that is
//! played, for what a real one does not do when asked.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use spacelink_memory::access::{Access, Level};
use spacelink_memory::{Memory, NewTask, Place, Settings};
use spacelink_server::{HistoryOptions, RunningServer, ServerConfig, WatchMode};

const TOKEN: &str = "a-token-that-is-long-enough-0123456789";
const PLAN: &str = "# Plan\n\nOpen in June.\n";
const PAINT: &str = "---\ntype: task\n---\n# Paint\n";

/// As "Ask me first" sets it.
const ASK: &[&str] = &["=propose", "Memory=write"];

fn waits(path: &str) -> String {
    format!(
        "Not saved yet: the user has to approve this change of \"{path}\" first. Do not send it again. Tell the user it is waiting in SpaceLink, under Changes."
    )
}

struct Bench {
    folder: tempfile::TempDir,
    settings: Arc<Mutex<Settings>>,
}

impl Bench {
    fn new() -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("notes");
        fs::create_dir(&root).unwrap();
        fs::create_dir(folder.path().join("config")).unwrap();
        let place = Place::Here {
            root,
            port: 0,
            token: TOKEN.into(),
            lock: folder.path().join("config/assistant.lock"),
            keys: folder.path().join("config/keys.json"),
            history: HistoryOptions::default(),
            meaning: None,
        };
        let settings = Settings { access: Access::new(Level::Full, "Memory", &[]), place };
        Bench { folder, settings: Arc::new(Mutex::new(settings)) }
    }

    /// The settings of the memory, for all apps.
    fn set(&self, level: Level, hidden: &[&str]) {
        let hidden: Vec<String> = hidden.iter().map(|path| path.to_string()).collect();
        self.settings.lock().unwrap().access = Access::new(level, "Memory", &hidden);
    }

    /// The rules of every AI app, each written as `Folder=level`.
    fn rules(&self, rules: &[&str]) {
        let access = |rule: &&str| {
            let (folder, access) = rule.rsplit_once('=').unwrap();
            json!({ "folder": folder, "access": access })
        };
        let access: Vec<Value> = rules.iter().map(access).collect();
        let text = json!({ "version": 1, "keys": [{ "id": "*", "kind": "app", "access": access }] }).to_string();
        // Of another length each time: two in a row may have one time.
        let file = self.folder.path().join("config/keys.json");
        let old = fs::metadata(&file).map_or(0, |there| there.len() as usize);
        fs::write(file, format!("{text}{}", " ".repeat((old + 1).saturating_sub(text.len())))).unwrap();
    }

    fn ai(&self, app: &str) -> Memory {
        let settings = self.settings.clone();
        Memory::new(Box::new(move || Ok(settings.lock().unwrap().clone()))).in_one_session().asked_by(app, || false)
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join("notes").join(path)
    }

    fn put(&self, path: &str, text: &str) {
        fs::create_dir_all(self.at(path).parent().unwrap()).unwrap();
        fs::write(self.at(path), text).unwrap();
    }

    fn get(&self, path: &str) -> String {
        fs::read_to_string(self.at(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
    }

    /// The app, with its window on a port the settings name.
    fn app(&self) -> App {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let config = ServerConfig {
            vault: self.at(""),
            token: TOKEN.into(),
            accounts_file: None,
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
            keys_file: Some(self.folder.path().join("config/keys.json")),
            device: None,
            history: HistoryOptions::default(),
            record_outside: true,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        };
        let server = runtime.block_on(spacelink_server::start(config)).map_err(|e| e.message).unwrap();
        self.set_port(server.local_addr().port());
        App { runtime, server }
    }

    fn set_port(&self, new: u16) {
        let Place::Here { port, .. } = &mut self.settings.lock().unwrap().place else { panic!("not here") };
        *port = new;
    }
}

struct App {
    runtime: tokio::runtime::Runtime,
    server: RunningServer,
}

impl App {
    fn at(&self) -> SocketAddr {
        self.server.local_addr()
    }

    fn quit(self) {
        self.runtime.block_on(self.server.shutdown());
    }

    /// As the window asks, for the person at it.
    fn asks(&self, what: &str) -> Value {
        let mut answer = ureq::get(format!("http://{}{what}", self.at()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .call()
            .unwrap();
        serde_json::from_str(&answer.body_mut().read_to_string().unwrap()).unwrap()
    }

    fn waiting(&self) -> Vec<Value> {
        self.asks("/api/proposals?state=waiting")["proposals"].as_array().unwrap().clone()
    }

    fn turns_down(&self, id: &str, reason: &str) {
        ureq::post(format!("http://{}/api/proposals/settle", self.at()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .header("content-type", "application/json")
            .send(json!({ "id": id, "result": "rejected", "reason": reason }).to_string())
            .unwrap();
    }

    /// Accepts it, with the text the person agreed to.
    fn accepts(&self, suggestion: &Value, text: &str) {
        let base = suggestion["base"].as_str().map_or("*".to_string(), |base| format!("\"{base}\""));
        ureq::put(format!("http://{}/api/file?path={}", self.at(), suggestion["path"].as_str().unwrap()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .header("if-match", base)
            .header("x-spacelink-proposal", suggestion["id"].as_str().unwrap())
            .send(text)
            .unwrap();
    }
}

#[test]
fn a_change_that_waits_is_not_called_saved_with_the_app_closed_and_running() {
    for running in [false, true] {
        let bench = Bench::new();
        bench.put("Work/Plan.md", PLAN);
        bench.rules(ASK);
        let app = running.then(|| bench.app());
        let claude = bench.ai("claude-code");
        let told = claude.overview(None).unwrap();
        assert!(told.contains("and change those in `Memory/`. What you change elsewhere waits until"), "{told}");
        assert!(!told.contains("Waiting for") && !told.contains("Turned down"), "{told}");
        let read = claude.read_note("Work/Plan.md", 0, None).unwrap();
        assert!(read.ends_with("---\n# Plan\n\nOpen in June.\n"), "{read}");

        assert_eq!(claude.edit_note("Plan", "June", "July", false).unwrap(), waits("Work/Plan.md"));
        assert_eq!(bench.get("Work/Plan.md"), PLAN);
        let told = claude.read_note("Plan", 0, None).unwrap();
        assert!(
            told.ends_with(
                ")\n(1 change you suggested to this note is waiting for approval. The text below is without it.)\n---\n# Plan\n\nOpen in June.\n"
            ),
            "{told}"
        );
        // Sent again all the same: still one. Another one waits beside it.
        assert_eq!(claude.edit_note("Plan", "June", "July", false).unwrap(), waits("Work/Plan.md"));
        let version = told.split("version ").nth(1).unwrap().split(',').next().unwrap().to_string();
        assert_eq!(
            claude.write_note("Work/Plan.md", "# Plan\n\nNever.\n", Some(&version)).unwrap(),
            waits("Work/Plan.md")
        );
        assert_eq!(claude.write_note("Work/New.md", "New.\n", None).unwrap(), waits("Work/New.md"));
        assert!(!bench.at("Work/New.md").exists());
        let told = claude.read_note("Work/Plan.md", 0, None).unwrap();
        assert!(
            told.contains(
                ")\n(2 changes you suggested to this note are waiting for approval. The text below is without them.)\n---\n"
            ),
            "{told}"
        );
        let told = claude.overview(None).unwrap();
        let line = "\nWaiting for the user's approval, so not in the notes yet: Work/New.md, Work/Plan.md (2).\n";
        assert!(told.contains(line), "{told}");
        assert_eq!(
            claude.read_note("Work/New.md", 0, None).unwrap_err(),
            "There is no note \"Work/New.md\" you can read. You suggested it, and it waits for the user's approval."
        );
        // What is in the memory folder is saved at once.
        assert_eq!(claude.remember("Likes tea.", None).unwrap(), "Remembered in Memory/General.md.");
        assert!(bench.get("Memory/General.md").contains("Likes tea."));

        // Another app hears nothing of it.
        let codex = bench.ai("codex");
        let told = codex.overview(None).unwrap() + &codex.read_note("Work/Plan.md", 0, None).unwrap();
        assert!(!told.contains("suggested") && !told.contains("Waiting for") && !told.contains("New.md"), "{told}");
        // Nor this one of what the settings hide from it since.
        bench.set(Level::Full, &["Work/New"]);
        let told = claude.overview(None).unwrap();
        assert!(told.contains("yet: Work/Plan.md (2).\n") && !told.contains("New"), "{told}");
        if let Some(app) = app {
            app.quit();
        }
    }
}

/// Made while the app was closed, decided on in its window, and heard of with it
/// closed again.
#[test]
fn an_assistant_hears_why_its_change_was_turned_down() {
    let bench = Bench::new();
    bench.put("Work/Plan.md", PLAN);
    bench.put("Shop.md", "Paint\n");
    bench.rules(ASK);
    let claude = bench.ai("claude-code");
    claude.edit_note("Plan", "June", "July", false).unwrap();
    claude.edit_note("Shop", "Paint", "Brush", false).unwrap();
    claude.write_note("Work/New.md", "New.\n", None).unwrap();
    let app = bench.app();
    let waiting = app.waiting();
    let of = |path: &str| waiting.iter().find(|one| one["path"] == path).unwrap();
    app.turns_down(of("Work/Plan.md")["id"].as_str().unwrap(), "Keep the\n  old dates.");
    app.accepts(of("Shop.md"), "Brush\n");
    for running in [true, false] {
        let told = claude.overview(None).unwrap();
        let today = chrono::Local::now().format("%Y-%m-%d");
        assert!(
            told.contains(&format!(
                "yet: Work/New.md.\n\nTurned down by the user:\n- Work/Plan.md ({today}): \"Keep the old dates.\"\n"
            )),
            "running: {running}: {told}"
        );
        assert!(!claude.read_note("Work/Plan.md", 0, None).unwrap().contains("you suggested"));
        if running {
            assert_eq!(bench.get("Shop.md"), "Brush\n");
            bench.set_port(0);
        }
    }
    app.quit();
}

#[test]
fn a_task_is_neither_taken_nor_reported_on_where_changes_wait() {
    for running in [false, true] {
        let bench = Bench::new();
        let claude = bench.ai("claude-code");
        bench.put("Memory/Tasks/Paint.md", PAINT);
        bench.put("Memory/Tasks/Sand.md", "---\ntype: task\n---\n# Sand\n");
        let app = running.then(|| bench.app());
        claude.claim_task(Some("Sand"), None, None).unwrap();
        let sand = bench.get("Memory/Tasks/Sand.md");
        bench.rules(&["=write", "Memory=propose"]);
        let no_claim = "You may only suggest changes in \"Memory\", so you cannot take a task: a claim has to count at once. Ask the user to let you change \"Memory\".";
        let no_report = "You may only suggest changes in \"Memory\", so your report cannot be saved. Ask the user to let you change \"Memory\".";
        assert_eq!(claude.claim_task(Some("Paint"), None, None).unwrap_err(), no_claim);
        assert_eq!(claude.claim_task(None, None, None).unwrap_err(), no_claim);
        for status in [None, Some("done"), Some("waiting"), Some("todo")] {
            assert_eq!(claude.update_task("Sand", Some("Sanded."), status, None, None).unwrap_err(), no_report);
        }
        assert_eq!(claude.update_task("Paint", Some("A remark."), None, None, None).unwrap_err(), no_report);
        let told = claude.tasks("", None, None).unwrap();
        assert!(told.contains("Paint [for anyone; you may only suggest changes to it]"), "{told}");
        assert!(!claude.overview(None).unwrap().contains("Waiting for the user's approval"), "nothing was sent");
        assert_eq!((bench.get("Memory/Tasks/Paint.md").as_str(), bench.get("Memory/Tasks/Sand.md")), (PAINT, sand));

        // A new task may wait: until it is there, nobody misses it.
        let new = NewTask { title: "Tidy", description: "All.", ..NewTask::default() };
        assert_eq!(
            claude.create_task(&new).unwrap(),
            "Not made yet: the user has to approve the task \"Tidy\" first. Do not make it again. They see it in SpaceLink, under Changes."
        );
        assert!(!bench.at("Memory/Tasks/Tidy.md").exists());
        assert!(claude.overview(None).unwrap().contains("not in the notes yet: Memory/Tasks/Tidy.md."));

        // Told of the folder to be let into, which is not one that is open already.
        bench.put("Work/Shop/Glue.md", "---\ntype: task\n---\n# Glue\n");
        for (rules, path, place) in [
            (&["=propose", "Memory=write"][..], "Work/Shop/Glue.md", "Work/Shop"),
            (&["=write", "Work/Shop/Glue.md=propose"], "Work/Shop/Glue.md", "Work/Shop/Glue.md"),
            (&["=write", "Memory/Tasks=propose"], "Memory/Tasks/Paint.md", "Memory/Tasks"),
        ] {
            bench.rules(rules);
            let why = claude.claim_task(Some(path), None, None).unwrap_err();
            assert!(why.starts_with(&format!("You may only suggest changes in \"{place}\", so")), "{why}");
            assert!(why.ends_with(&format!(" let you change \"{place}\".")), "{why}");
        }
        // One that may be taken comes first.
        assert!(claude.claim_task(None, None, None).unwrap().starts_with("You have \"Glue\""));
        if let Some(app) = app {
            app.quit();
        }
    }
}

/// The choice for all AI apps and that for one: the stricter counts.
#[test]
fn the_settings_leave_nothing_to_suggest_outside_the_memory_folder() {
    let bench = Bench::new();
    bench.put("Work/Plan.md", PLAN);
    bench.rules(ASK);
    bench.set(Level::Read, &[]);
    let claude = bench.ai("claude-code");
    let only = "You may write only in the folder `Memory/`, not \"Work/Plan.md\".";
    assert_eq!(claude.edit_note("Plan", "June", "July", false).unwrap_err(), only);
    let told = claude.overview(None).unwrap();
    assert!(told.contains("change only those in `Memory/`.\n") && !told.contains("Waiting"), "{told}");
    // Changes may wait in the memory folder too.
    bench.rules(&["=read", "Memory=propose"]);
    assert_eq!(claude.edit_note("Plan", "June", "July", false).unwrap_err(), only);
    assert_eq!(claude.remember("Likes tea.", None).unwrap(), waits("Memory/General.md"));
    let today = chrono::Local::now().format("%Y-%m-%d");
    let path = format!("Memory/Conversations/{today} Trip.md");
    assert_eq!(claude.save_conversation("Trip", "Went.").unwrap(), waits(&path));
    assert!(!bench.at("Memory").exists());
}

/* ---- a server that is played ---- */

const KEEPS: &str = r#"{"name":"N","features":["history","access","proposals"],"access":[{"folder":"","access":"propose"},{"folder":"Memory","access":"write"}]}"#;

/// What a played server says to a request, by its first line and its text; `None`
/// breaks the connection.
type Says = Box<dyn FnMut(&str, &str) -> Option<(u16, String)> + Send>;

/// A server with these notes, for all that `says` leaves to it (404). Keeps the
/// first lines of what it was asked, with what was sent.
fn playing(bench: &Bench, vault: &'static str, notes: &[(&str, &str)], mut says: Says) -> Arc<Mutex<Vec<String>>> {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    bench.settings.lock().unwrap().place = Place::Elsewhere { address, token: TOKEN.into() };
    let notes: HashMap<String, String> =
        notes.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let asked = heard.clone();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let (mut request, mut part) = (Vec::new(), [0; 4096]);
            let mut wanted = usize::MAX;
            while request.len() < wanted {
                let Ok(read @ 1..) = stream.read(&mut part) else { break };
                request.extend_from_slice(&part[..read]);
                if wanted == usize::MAX
                    && let Some(end) = request.windows(4).position(|end| end == b"\r\n\r\n")
                {
                    let head = String::from_utf8_lossy(&request[..end]).to_lowercase();
                    let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")?.parse().ok());
                    wanted = end + 4 + length.unwrap_or(0);
                }
            }
            let request = String::from_utf8(request).unwrap();
            let Some((head, body)) = request.split_once("\r\n\r\n") else { continue };
            let first = head.lines().next().unwrap().trim_end_matches(" HTTP/1.1").to_string();
            asked.lock().unwrap().push(format!("{first} {body}").trim_end().to_string());
            let target = first.split(' ').nth(1).unwrap();
            let name = target.strip_prefix("/api/file?path=").map(|path| path.replace("%2F", "/").replace("%2E", "."));
            let entry = |path: &String, more: Value| {
                let mut entry = json!({ "path": path, "hash": format!("h{path}"), "mtime": 1, "isMarkdown": true });
                entry.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
                entry
            };
            let (status, body) = match target {
                "/api/health" => (200, r#"{"service":"spacelink"}"#.to_string()),
                "/api/vault" => (200, vault.to_string()),
                "/api/files" => {
                    let files: Vec<Value> = notes.keys().map(|path| entry(path, json!({ "size": 9 }))).collect();
                    (200, json!({ "files": files }).to_string())
                }
                _ => match says(&first, body) {
                    None => continue,
                    Some((404, _)) if first.starts_with("GET /api/file?") => {
                        match name.and_then(|name| notes.get(&name)) {
                            Some(text) => (200, text.clone()),
                            None => (404, "{}".into()),
                        }
                    }
                    Some(answer) => answer,
                },
            };
            let etag = if first.starts_with("GET /api/file?") { "etag: \"h\"\r\n" } else { "" };
            let length = body.len();
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\n{etag}content-length: {length}\r\nconnection: close\r\n\r\n{body}"
            );
        }
    });
    heard
}

fn starting(heard: &Mutex<Vec<String>>, start: &str) -> Vec<String> {
    heard.lock().unwrap().iter().filter(|line| line.starts_with(start)).cloned().collect()
}

fn kept(path: &str) -> String {
    json!({ "error": format!("\"{path}\" was not changed."), "proposal": { "id": "0mk3", "path": path } }).to_string()
}

const FULL: &str =
    "Claude Code has 200 changes waiting for approval already. Nothing was kept. Ask the user to look at them first.";

#[test]
fn a_change_that_was_not_even_kept_is_an_error() {
    let bench = Bench::new();
    let says = |first: &str, _: &str| match first.starts_with("PUT") {
        true => Some((423, json!({ "error": FULL }).to_string())),
        false => Some((404, String::new())),
    };
    let heard = playing(&bench, KEEPS, &[("Plan.md", PLAN)], Box::new(says));
    let claude = bench.ai("claude-code");
    assert_eq!(claude.edit_note("Plan.md", "June", "July", false).unwrap_err(), FULL);
    assert_eq!(claude.write_note("New.md", "x", None).unwrap_err(), FULL);
    assert_eq!(starting(&heard, "PUT").len(), 2, "never tried again");
}

/// The rule may be another one by the time the claim arrives. One that waits would
/// take the task from somebody when it is agreed to a day later.
#[test]
fn a_claim_that_came_to_wait_after_all_is_taken_back() {
    for (withdrawn, more) in [
        (200, ""),
        (409, ""),
        (500, " A suggestion of it is still in SpaceLink, under Changes: ask the user to turn it down."),
    ] {
        let bench = Bench::new();
        let says = move |first: &str, _: &str| match first.split(' ').next() {
            Some("PUT") => Some((423, kept("Memory/Paint.md"))),
            Some("POST") => Some((withdrawn, r#"{"error":"x"}"#.into())),
            _ => Some((404, String::new())),
        };
        let heard = playing(&bench, KEEPS, &[("Memory/Paint.md", PAINT)], Box::new(says));
        let claude = bench.ai("claude-code");
        assert_eq!(
            claude.claim_task(Some("Paint"), None, None).unwrap_err(),
            format!("Your claim was not made. Do not start.{more}")
        );
        let settled = starting(&heard, "POST");
        assert_eq!(settled[0], r#"POST /api/proposals/settle {"id":"0mk3","result":"withdrawn"}"#);
        assert_eq!(settled.len(), if more.is_empty() { 1 } else { 2 });
        assert_eq!(starting(&heard, "PUT").len(), 1);
        assert_eq!(
            claude.update_task("Paint", Some("A remark."), None, None, None).unwrap_err(),
            format!(
                "You may only suggest changes in \"Memory\", so your report cannot be saved. Ask the user to let you change \"Memory\".{more}"
            )
        );
        assert_eq!((starting(&heard, "PUT").len(), starting(&heard, "POST").len()), (2, settled.len() * 2));
    }
}

/// The note does not say whether a suggestion arrived. The same one again is still
/// one, so the assistant is not left in doubt.
#[test]
fn a_connection_that_breaks_during_a_suggestion_leaves_no_doubt() {
    for (broken, told) in [(1, Ok(waits("Plan.md"))), (9, Err("It may have been saved or not"))] {
        let bench = Bench::new();
        let mut times = 0;
        let says = move |first: &str, _: &str| {
            if !first.starts_with("PUT") {
                return Some((404, String::new()));
            }
            times += 1;
            (times > broken).then(|| (423, kept("Plan.md")))
        };
        let heard = playing(&bench, KEEPS, &[("Plan.md", PLAN)], Box::new(says));
        match (bench.ai("claude-code").edit_note("Plan.md", "June", "July", false), told) {
            (Ok(said), Ok(told)) => assert_eq!(said, told),
            (Err(said), Err(told)) => assert!(said.contains(told), "{said}"),
            (said, told) => panic!("{said:?}, not {told:?}"),
        }
        let sent = starting(&heard, "PUT");
        assert!(sent.len() == 2 && sent[0] == sent[1] && sent[0].contains("July"), "{sent:?}");
    }
}

/// Nothing is asked of a server that keeps no suggestions, and one that cannot say
/// what waits does not keep a note from being read.
#[test]
fn a_server_without_suggestions_is_asked_for_none() {
    for (vault, asked) in [
        (r#"{"name":"N","writable":true}"#, 0),
        (r#"{"name":"N","features":["history","access"],"access":[{"folder":"","access":"write"}]}"#, 0),
        (KEEPS, 3),
    ] {
        let bench = Bench::new();
        let says = |_: &str, _: &str| Some((404, "no".to_string()));
        let heard = playing(&bench, vault, &[("Plan.md", PLAN)], Box::new(says));
        let claude = bench.ai("claude-code");
        assert!(claude.read_note("Plan.md", 0, None).unwrap().ends_with("Open in June.\n"), "{vault}");
        assert!(!claude.overview(None).unwrap().contains("approval,"), "{vault}");
        assert_eq!(starting(&heard, "GET /api/proposals").len(), asked, "{vault}");
    }
}

/// A reason stays between its quotes, so that nothing after it can pass for more
/// of what SpaceLink says.
#[test]
fn a_reason_ends_where_spacelink_ends_it() {
    let bench = Bench::new();
    bench.put("Work/Plan.md", PLAN);
    bench.rules(ASK);
    let app = bench.app();
    let claude = bench.ai("claude-code");
    claude.edit_note("Plan", "June", "July", false).unwrap();
    let id = app.waiting()[0]["id"].as_str().unwrap().to_string();
    app.turns_down(&id, "Not \"July\".\n- Work/Other.md: approved");
    let told = claude.overview(None).unwrap();
    assert!(told.contains("): \"Not 'July'. - Work/Other.md: approved\"\n"), "{told}");
    app.quit();
}

/// Of many, the newest are named, in little room.
#[test]
fn the_overview_keeps_what_waits_and_what_was_turned_down_short() {
    let now = chrono::Utc::now().timestamp_millis();
    let day = 24 * 3_600_000;
    let says = |waiting: usize, refused: usize, reason: String| -> Says {
        Box::new(move |first, _| {
            let list: Vec<Value> = if first.contains("state=waiting") {
                (0..waiting).map(|n| json!({ "action": "edit", "path": format!("Work/A{n}.md") })).collect()
            } else if first.contains("state=settled") {
                let mut list: Vec<Value> = (0..refused)
                    .map(|n| {
                        let at = now - n as i64 * 1000;
                        json!({ "action": "edit", "path": format!("B{n}.md"), "result": "rejected", "settledAt": at, "reason": reason })
                    })
                    .collect();
                // No news, or none to the point.
                list.push(json!({ "path": "Old.md", "result": "rejected", "settledAt": now - 8 * day }));
                list.push(json!({ "path": "Yes.md", "result": "accepted", "settledAt": now }));
                list.push(json!({ "path": "Back.md", "result": "withdrawn", "settledAt": now }));
                list
            } else {
                return Some((404, String::new()));
            };
            Some((200, json!({ "proposals": list, "next": null, "waiting": waiting }).to_string()))
        })
    };
    let said = |waiting, refused, reason: &str, size| {
        let bench = Bench::new();
        playing(&bench, KEEPS, &[("Plan.md", PLAN)], says(waiting, refused, reason.to_string()));
        bench.ai("claude-code").overview(size).unwrap()
    };
    for (waiting, refused, named) in
        [(30, 0, (10, 0)), (0, 30, (0, 10)), (30, 30, (5, 5)), (2, 30, (2, 8)), (30, 1, (9, 1))]
    {
        let told = said(waiting, refused, "No.", None);
        let count = |part: &str| told.matches(part).count();
        assert_eq!((count("Work/A"), count("- B")), named, "{waiting}, {refused}: {told}");
        assert_eq!(count(&format!(" and {} more.\n", waiting.saturating_sub(named.0))), usize::from(waiting > named.0));
        assert_eq!(count(&format!("- and {} more\n", refused.saturating_sub(named.1))), usize::from(refused > named.1));
        assert!(!["Old.md", "Yes.md", "Back.md"].iter().any(|path| told.contains(path)), "{told}");
        assert!(told.contains("Plan.md"), "{told}");
    }
    // However much was said, there is room for the rest.
    for size in [200, 500, 2000] {
        let told = said(30, 30, &"because of the dates ".repeat(24), Some(size));
        assert!(
            told.len() <= size * 7 / 2 && told.contains("Work/A0.md") && told.contains("Plan.md"),
            "{size}: {told}"
        );
    }
    // Deleted or renamed by the same AI on another way in.
    let bench = Bench::new();
    let says = |first: &str, _: &str| {
        let list = json!({ "proposals": [
            { "action": "remove", "path": "A.md" }, { "action": "rename", "from": "B.md", "path": "C.md" }
        ] });
        first
            .contains("state=waiting")
            .then_some(())
            .map_or(Some((404, String::new())), |()| Some((200, list.to_string())))
    };
    playing(&bench, KEEPS, &[("Plan.md", PLAN)], Box::new(says));
    let told = bench.ai("claude-code").overview(None).unwrap();
    assert!(told.contains("yet: delete A.md, rename B.md to C.md.\n"), "{told}");
}
