//! The built program with `mcp`, as an assistant app starts it: over pipes,
//! with no display, and with settings.json as the app writes it.
#![cfg(target_os = "linux")]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};
use spacelink_desktop::config::{self, Config, Role};
use spacelink_memory::access::Level;
use spacelink_server::{HistoryOptions, RunningServer, ServerConfig, WatchMode};

struct Program {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
}

impl Program {
    fn start(home: &Path) -> Program {
        Program::start_with(home, &[])
    }

    fn start_with(home: &Path, words: &[&str]) -> Program {
        let mut child = Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"))
            .arg("mcp")
            .args(words)
            .env("XDG_CONFIG_HOME", home)
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let output = BufReader::new(child.stdout.take().unwrap());
        Program { child, input, output }
    }

    fn send(&mut self, message: &Value) {
        writeln!(self.input.as_mut().unwrap(), "{message}").unwrap();
    }

    fn ask(&mut self, id: u32, method: &str, params: Value) -> Value {
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        self.answer(id)
    }

    /// Of an AI app that calls itself `client`, and has said hello.
    fn of(home: &Path, client: &str) -> Program {
        let mut program = Program::start(home);
        let hello = json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": client, "version": "1" } });
        program.ask(1, "initialize", hello);
        program.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        program
    }

    /// Asks for a tool and does not wait: others can be asked meanwhile.
    fn call(&mut self, name: &str, arguments: Value) {
        let params = json!({ "name": name, "arguments": arguments });
        self.send(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": params }));
    }

    /// What the tool said, or why not.
    fn said(&mut self) -> Result<String, String> {
        let answer = self.answer(2);
        let text = answer["result"]["content"][0]["text"].as_str().unwrap_or_else(|| panic!("{answer}")).to_string();
        if answer["result"]["isError"] == true { Err(text) } else { Ok(text) }
    }

    fn does(&mut self, name: &str, arguments: Value) -> Result<String, String> {
        self.call(name, arguments);
        self.said()
    }

    fn answer(&mut self, id: u32) -> Value {
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        let answer: Value = serde_json::from_str(&line).unwrap_or_else(|_| panic!("not a message: {line:?}"));
        assert_eq!(answer["id"], id, "{answer}");
        answer
    }

    /// The app closes its end; the program has to stop by itself.
    fn finish(mut self) {
        drop(self.input.take());
        assert!(self.child.wait().unwrap().success());
    }
}

fn set_up(home: &Path, enabled: bool) -> std::path::PathBuf {
    let notes = home.join("notes");
    fs::create_dir_all(&notes).unwrap();
    let mut config = Config::fresh();
    config.vault = Some(notes.clone());
    // Where nothing listens: the app is closed.
    config.port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    config.assistant.enabled = enabled;
    config::save(&home.join("md.spacelink.desktop").join(config::FILE_NAME), &config).unwrap();
    notes
}

#[test]
fn an_app_of_the_older_protocol_remembers_and_recalls() {
    let home = tempfile::tempdir().unwrap();
    let notes = set_up(home.path(), true);
    let mut program = Program::start(home.path());
    let hello =
        json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } });
    let hello = program.ask(1, "initialize", hello);
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18", "{hello}");
    assert_eq!(hello["result"]["serverInfo"]["name"], "spacelink");
    assert!(hello["result"]["instructions"].as_str().unwrap().contains("memory_overview"));
    program.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
    let tools = program.ask(2, "tools/list", json!({}));
    let names: Vec<&str> =
        tools["result"]["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), 17, "{names:?}");
    assert!(names.contains(&"table") && names.contains(&"edit_canvas"), "{names:?}");
    let call = |name: &str, arguments: Value| json!({ "name": name, "arguments": arguments });
    let done = program.ask(3, "tools/call", call("remember", json!({ "text": "Likes tea." })));
    assert_eq!(done["result"]["isError"], false, "{done}");
    assert!(fs::read_to_string(notes.join("Memory/General.md")).unwrap().contains("Likes tea."));
    let found = program.ask(4, "tools/call", call("recall", json!({ "query": "tea" })));
    assert!(found["result"]["content"][0]["text"].as_str().unwrap().contains("Likes tea."), "{found}");
    let refused = program.ask(5, "tools/call", call("read_note", json!({ "path": "None" })));
    assert_eq!(refused["result"]["isError"], true);
    let unknown = program.ask(6, "tools/call", call("nothing", json!({})));
    assert_eq!(unknown["error"]["code"], -32602, "{unknown}");
    let prompts = program.ask(7, "prompts/list", json!({}));
    assert_eq!(prompts["result"]["prompts"].as_array().unwrap().len(), 4);
    program.finish();
}

#[test]
fn an_app_of_the_2026_07_28_protocol_needs_no_opening() {
    let home = tempfile::tempdir().unwrap();
    set_up(home.path(), false);
    let mut program = Program::start(home.path());
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "t", "version": "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let found = program.ask(1, "server/discover", json!({ "_meta": meta }));
    assert!(found["result"]["supportedVersions"].as_array().unwrap().contains(&json!("2026-07-28")), "{found}");
    let tools = program.ask(2, "tools/list", json!({ "_meta": meta }));
    assert_eq!(tools["result"]["resultType"], "complete", "{tools}");
    let off = program.ask(3, "tools/call", json!({ "_meta": meta, "name": "memory_overview", "arguments": {} }));
    assert!(off["result"]["content"][0]["text"].as_str().unwrap().contains("turned off"), "{off}");
    // Turned on in the app, it works at once.
    set_up(home.path(), true);
    let on = program.ask(4, "tools/call", json!({ "_meta": meta, "name": "memory_overview", "arguments": {} }));
    assert_eq!(on["result"]["isError"], false, "{on}");
    program.finish();
}

#[test]
fn opened_and_closed_without_a_word_it_stops() {
    let home = tempfile::tempdir().unwrap();
    Program::start(home.path()).finish();
}

/// Under the id its command gives, or the name the app gives itself, and with
/// one session for each program; the app of SpaceLink is closed all the while.
#[test]
fn what_an_app_changes_is_in_the_history_under_its_name() {
    let home = tempfile::tempdir().unwrap();
    let notes = set_up(home.path(), true);
    let runs = [
        (&["--app", "claude-desktop"][..], "claude-ai", "claude-desktop", "Claude"),
        (&[], "codex-mcp-client", "codex", "ChatGPT Codex"),
        (&["--app"], "Open Bot", "open-bot", "Open Bot"),
    ];
    for (words, client, ..) in runs {
        let mut program = Program::start_with(home.path(), words);
        let hello = json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": client, "version": "1" } });
        program.ask(1, "initialize", hello);
        program.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        for (id, fact) in [(2, "one"), (3, "two")] {
            let fact = json!({ "name": "remember", "arguments": { "text": format!("{client} knows {fact}.") } });
            let said = program.ask(id, "tools/call", fact);
            assert_eq!(said["result"]["isError"], false, "{said}");
        }
        program.finish();
    }
    let logs = fs::read_dir(notes.join(".spacelink/history")).unwrap().map(|entry| entry.unwrap().path());
    let logs: Vec<_> = logs.filter(|path| path.extension().is_some_and(|end| end == "ndjson")).collect();
    assert_eq!(logs.len(), 1, "one for this PC: {logs:?}");
    let log = fs::read_to_string(&logs[0]).unwrap();
    let entries: Vec<Value> =
        log.lines().filter(|line| !line.is_empty()).map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(entries.len(), 6, "{log}");
    let mut sessions = Vec::new();
    for ((.., id, name), entries) in runs.iter().zip(entries.chunks(2)) {
        for entry in entries {
            assert_eq!(entry["actor"], json!({ "kind": "ai", "id": id, "name": name, "via": "app" }));
        }
        assert_eq!(entries[0]["session"], entries[1]["session"]);
        sessions.push(entries[0]["session"].to_string());
    }
    sessions.dedup();
    assert!(sessions.len() == 3 && !sessions.contains(&json!("none").to_string()), "{sessions:?}");
}

/// Where the notes are for those who share a task.
#[derive(Debug, Clone, Copy, PartialEq)]
enum With {
    /// On this PC, each program with a server of its own for the moment.
    AppClosed,
    AppOpen,
    /// On another PC, each program on one of its own: no lock file is shared.
    OtherPcs,
}

/// A notes folder and as many programs, each of an AI app, as asked for.
struct Office {
    home: tempfile::TempDir,
    notes: PathBuf,
    app: Option<(tokio::runtime::Runtime, RunningServer)>,
    programs: Vec<Program>,
}

impl Office {
    fn new(with: With, clients: &[&str]) -> Office {
        let home = tempfile::tempdir().unwrap();
        let notes = set_up(home.path(), true);
        let file = |home: &Path| home.join("md.spacelink.desktop").join(config::FILE_NAME);
        let mut config = config::peek(&file(home.path())).unwrap();
        let app = (with != With::AppClosed).then(|| {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            let server = ServerConfig {
                vault: notes.clone(),
                token: config.token.clone(),
                accounts_file: None,
                dist_dir: PathBuf::new(),
                host: "127.0.0.1".into(),
                port: 0,
                tls: None,
                watch_mode: WatchMode::platform_default(),
                keys_file: Some(config::keys_file(&file(home.path()))),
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
            let server = runtime.block_on(spacelink_server::start(server)).map_err(|error| error.message).unwrap();
            (runtime, server)
        });
        if let Some((_, server)) = &app {
            config.port = server.local_addr().port();
        }
        if with == With::OtherPcs {
            config.role = Role::Client;
            config.assistant.address = format!("http://127.0.0.1:{}", config.port);
            config.assistant.token = config.token.clone();
        }
        config::save(&file(home.path()), &config).unwrap();
        let programs = clients.iter().enumerate().map(|(nth, client)| {
            if with != With::OtherPcs {
                return Program::of(home.path(), client);
            }
            let pc = home.path().join(format!("pc{nth}"));
            config::save(&file(&pc), &config).unwrap();
            Program::of(&pc, client)
        });
        let programs = programs.collect();
        Office { home, notes, app, programs }
    }

    fn task(&self, title: &str) -> String {
        fs::read_to_string(self.notes.join(format!("Memory/Tasks/{title}.md"))).unwrap()
    }

    fn close(self) {
        self.programs.into_iter().for_each(Program::finish);
        if let Some((runtime, server)) = self.app {
            runtime.block_on(server.shutdown());
        }
        drop(self.home);
    }
}

/// The hardest case: eight of the same app, so that but for the id all of them
/// would write the same text in the same second.
const EIGHT: [&str; 8] = ["codex-mcp-client"; 8];

#[test]
fn of_eight_programs_that_claim_a_task_at_once_one_has_it() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &EIGHT);
        for round in 0..rounds() {
            let title = format!("Task {round}");
            office.programs[round % 8].does("create_task", json!({ "title": title })).unwrap();
            for program in &mut office.programs {
                program.call("claim_task", json!({ "task": title }));
            }
            let said: Vec<_> = office.programs.iter_mut().map(Program::said).collect();
            let won: Vec<&String> = said.iter().filter_map(|said| said.as_ref().ok()).collect();
            assert_eq!(won.len(), 1, "{with:?}, {title}: {said:#?}");
            for why in said.iter().filter_map(|said| said.as_ref().err()) {
                assert!(why.contains("is being done by ChatGPT Codex until"), "{with:?}, {title}: {why}");
            }
            // The one that was told so is the one the note names.
            let note = office.task(&title);
            let claim = won[0].split("Your claim is ").nth(1).and_then(|rest| rest.split('.').next()).unwrap();
            assert!(note.contains(&format!("\nclaim: {claim}\n")), "{with:?}: {claim}\n{note}");
            assert_eq!(note.matches("): Claimed.").count(), 1, "{with:?}: {note}");
        }
        office.close();
    }
}

/// What is told beside a change: the reason the app gives, and by itself the task it
/// has taken.
#[test]
fn a_change_has_its_reason_and_the_task_it_is_for() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &["claude-code", "codex-mcp-client"]);
        let [ai, other] = &mut office.programs[..] else { unreachable!() };
        ai.does("create_task", json!({ "title": "Check the contracts" })).unwrap();
        ai.does("write_note", json!({ "path": "Memory/Prices.md", "content": "12 euro" })).unwrap();
        ai.does("claim_task", json!({ "task": "Check the contracts" })).unwrap();
        let edit =
            |why: &str| json!({ "path": "Memory/Prices.md", "old_text": "euro", "new_text": "euro.", "why": why });
        ai.does("edit_note", edit("The contract runs until June \u{2013} \"fixed\".")).unwrap();
        other.does("write_note", json!({ "path": "Memory/Other.md", "content": "x", "reason": "Asked for." })).unwrap();
        let logs = fs::read_dir(office.notes.join(".spacelink/history")).unwrap().map(|entry| entry.unwrap().path());
        let logs = logs.filter(|path| path.extension().is_some_and(|end| end == "ndjson"));
        let logs: String = logs.map(|path| fs::read_to_string(path).unwrap()).collect();
        let entries = logs.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok());
        let told: Vec<_> = entries
            .filter(|entry| !entry["path"].as_str().unwrap().contains("Tasks"))
            .map(|entry| (entry["path"].clone(), entry["why"].clone(), entry["task"].clone()))
            .collect();
        let task = json!("Memory/Tasks/Check the contracts.md");
        assert_eq!(
            told,
            [
                (json!("Memory/Prices.md"), Value::Null, Value::Null),
                (json!("Memory/Prices.md"), json!("The contract runs until June \u{2013} \"fixed\"."), task),
                (json!("Memory/Other.md"), json!("Asked for."), Value::Null),
            ],
            "{with:?}"
        );
        office.close();
    }
}

/// How often what must never happen is tried; `SPACELINK_ROUNDS` for more.
fn rounds() -> usize {
    std::env::var("SPACELINK_ROUNDS").ok().and_then(|rounds| rounds.parse().ok()).unwrap_or(10)
}

#[test]
fn eight_programs_that_ask_for_the_next_task_do_none_twice() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &EIGHT);
        for nth in 0..40 {
            let done = office.programs[0].does("create_task", json!({ "title": format!("Task {nth}") }));
            done.unwrap();
        }
        let mut done: Vec<String> = std::thread::scope(|scope| {
            let work = office.programs.iter_mut().enumerate().map(|(who, program)| {
                scope.spawn(move || {
                    let mut done = Vec::new();
                    loop {
                        let said = match program.does("claim_task", json!({})) {
                            Ok(said) => said,
                            Err(why) if why.starts_with("No task is free for you right now.") => return done,
                            // Told that nothing was saved: tried again.
                            Err(why) => panic!("{with:?}, {who}: {why}"),
                        };
                        let title = said.split('"').nth(1).unwrap().to_string();
                        let result = json!({ "task": title, "text": format!("Done by {who}."), "status": "done" });
                        let said = program.does("update_task", result).unwrap();
                        assert_eq!(said, format!("Saved. \"{title}\" is done."));
                        done.push(title);
                    }
                })
            });
            let work: Vec<_> = work.collect();
            work.into_iter().flat_map(|work| work.join().unwrap()).collect()
        });
        done.sort();
        let mut all: Vec<String> = (0..40).map(|nth| format!("Task {nth}")).collect();
        all.sort();
        assert_eq!(done, all, "{with:?}");
        for title in &all {
            let note = office.task(title);
            assert!(note.contains("\nstatus: done\n") && !note.contains("\nclaim: "), "{with:?}: {note}");
            assert_eq!((note.matches("): Claimed.").count(), note.matches("): Done by ").count()), (1, 1), "{note}");
        }
        office.close();
    }
}

/// Killed at its work, an AI keeps its task no longer than it said it would.
#[test]
fn the_task_of_a_program_that_died_is_free_when_its_time_is_over() {
    for with in [With::AppClosed, With::AppOpen] {
        let mut office = Office::new(with, &["claude-code", "codex-mcp-client"]);
        office.programs[0].does("create_task", json!({ "title": "Move" })).unwrap();
        office.programs[0].does("claim_task", json!({ "task": "Move", "hours": 1 })).unwrap();
        let mut first = office.programs.remove(0);
        first.child.kill().unwrap();
        first.child.wait().unwrap();
        let codex = &mut office.programs[0];
        let why = codex.does("claim_task", json!({ "task": "Move" })).unwrap_err();
        assert!(why.starts_with("\"Move\" is being done by Claude Code until "), "{why}");
        // An hour goes by.
        let path = office.notes.join("Memory/Tasks/Move.md");
        let note = fs::read_to_string(&path).unwrap();
        let line = note.lines().find(|line| line.starts_with("claimed_until: ")).unwrap();
        fs::write(&path, note.replace(line, "claimed_until: 2026-01-01T00:00:00Z")).unwrap();
        let codex = &mut office.programs[0];
        let said = codex.does("claim_task", json!({})).unwrap();
        assert!(said.starts_with("You have \"Move\" until "), "{with:?}: {said}");
        assert!(office.task("Move").contains("): Claimed. The claim of Claude Code ended at "), "{with:?}");
        assert_eq!(
            office.programs[0]
                .does("update_task", json!({ "task": "Move", "text": "Moved.", "status": "done" }))
                .unwrap(),
            "Saved. \"Move\" is done."
        );
        office.close();
    }
}

/// Each command is a program of its own: what one took, the next reports on.
#[test]
fn a_task_is_made_taken_and_finished_by_commands() {
    let home = tempfile::tempdir().unwrap();
    let notes = set_up(home.path(), true);
    let memory = |words: &[&str]| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"));
        let ran = command.arg("memory").args(words).env("XDG_CONFIG_HOME", home.path()).output().unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap().trim_end().to_string();
        if ran.status.success() { Ok(text(ran.stdout)) } else { Err(text(ran.stderr)) }
    };
    memory(&["task-add", "Paint the shed", "Green.", "--owner", "OpenBot", "--as", "Codex"]).unwrap();
    let listed = memory(&["tasks", "--as", "OpenBot"]).unwrap();
    assert!(listed.contains("Paint the shed") && listed.contains("You are OpenBot."), "{listed}");
    let taken = memory(&["task-claim", "--as", "OpenBot"]).unwrap();
    let claim = taken.split(" --claim ").nth(1).and_then(|rest| rest.split(' ').next()).unwrap();
    let done = ["task-update", "Paint the shed", "Painted.", "--status", "done", "--as", "OpenBot"];
    let why = memory(&done).unwrap_err();
    assert!(why.contains("You have not claimed \"Paint the shed\"."), "{why}");
    let done = [&done[..], &["--claim", claim]].concat();
    assert_eq!(memory(&done).unwrap(), "Saved. \"Paint the shed\" is done.");
    let note = fs::read_to_string(notes.join("Memory/Tasks/Paint the shed.md")).unwrap();
    assert!(note.contains("\nstatus: done\n") && note.contains(" (OpenBot): Painted."), "{note}");
}

/// The rules in the app's keys file, as its settings window writes them, hold for
/// every AI app: with the app closed, with it running, from another PC, and for
/// one that was connected before there were any.
#[test]
fn an_ai_app_is_held_to_its_rules() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &["claude-code", "codex-mcp-client", ""]);
        let rules = |id: &str, rest: &str| {
            let list = json!([
                { "folder": "", "access": rest }, { "folder": "Memory", "access": "write" }, { "folder": "Private", "access": "none" }
            ]);
            json!({ "id": id, "kind": "app", "name": id, "access": list })
        };
        let keys = json!({ "version": 1, "keys": [rules("*", "read"), rules("codex", "none")] });
        let settings = office.home.path().join("md.spacelink.desktop").join(config::FILE_NAME);
        fs::write(config::keys_file(&settings), keys.to_string()).unwrap();
        fs::create_dir_all(office.notes.join("Private")).unwrap();
        fs::write(office.notes.join("Private/Diary.md"), "---\ntype: task\n---\n# Zebra secret\n").unwrap();
        fs::write(office.notes.join("Zoo.md"), "---\ntype: task\n---\n# Zebra pen\n").unwrap();
        for (nth, may) in [(0, true), (1, false), (2, true)] {
            let program = &mut office.programs[nth];
            let asked = [
                program.does("memory_overview", json!({})).unwrap(),
                program.does("recall", json!({ "query": "zebra" })).unwrap(),
                program.does("list_notes", json!({})).unwrap(),
                program.does("tasks", json!({ "show": "all" })).unwrap(),
            ];
            for said in &asked {
                assert!(!said.contains("Private") && !said.contains("secret"), "{with:?}, {nth}: {said}");
            }
            for said in &asked[1..] {
                assert_eq!(said.contains("Zoo.md"), may, "{with:?}, {nth}: {said}");
            }
            let reach = if may {
                "and change only those in `Memory/`"
            } else {
                "You can see and change only the folder `Memory/`."
            };
            assert!(asked[0].contains(reach), "{with:?}, {nth}: {}", asked[0]);
            let why = program.does("claim_task", json!({ "task": "Zebra pen" })).unwrap_err();
            assert_eq!(why.contains("only there"), may, "{with:?}, {nth}: {why}");
            assert_eq!(why.starts_with("There is no task"), !may, "{with:?}, {nth}: {why}");
            program.does("remember", json!({ "text": format!("Fact {nth}.") })).unwrap();
        }
        let zoo = fs::read_to_string(office.notes.join("Zoo.md")).unwrap();
        assert_eq!(zoo, "---\ntype: task\n---\n# Zebra pen\n");
        office.close();
    }
}

/// "Ask me first", as *Add an AI…* sets it: the change of an AI app waits in the
/// notes folder, wherever the app is, and only the one that made it hears of it.
#[test]
fn a_change_of_an_ai_app_waits_for_the_user() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &["claude-code", "codex-mcp-client"]);
        let access = json!([{ "folder": "", "access": "propose" }, { "folder": "Memory", "access": "write" }]);
        let keys = json!({ "version": 1, "keys": [{ "id": "*", "kind": "app", "name": "*", "access": access }] });
        let settings = office.home.path().join("md.spacelink.desktop").join(config::FILE_NAME);
        fs::write(config::keys_file(&settings), keys.to_string()).unwrap();
        // The choice for all AI apps, which every PC has for itself, leaves it to that.
        for pc in ["", "pc0", "pc1"] {
            let file = office.home.path().join(pc).join("md.spacelink.desktop").join(config::FILE_NAME);
            if file.exists() {
                let mut config = config::peek(&file).unwrap();
                config.assistant.access = Level::Full;
                config::save(&file, &config).unwrap();
            }
        }
        fs::write(office.notes.join("Plan.md"), "Open in June.\n").unwrap();

        let claude = &mut office.programs[0];
        claude.does("read_note", json!({ "path": "Plan.md" })).unwrap();
        let change = json!({ "path": "Plan.md", "old_text": "June", "new_text": "July" });
        let told = claude.does("edit_note", change).unwrap();
        assert!(told.starts_with("Not saved yet: the user has to approve this change of \"Plan.md\" first."), "{told}");
        let told = claude.does("read_note", json!({ "path": "Plan.md" })).unwrap();
        assert!(told.contains("Open in June.") && told.contains("(1 change you suggested to this note"), "{told}");
        let told = claude.does("memory_overview", json!({})).unwrap();
        assert!(told.contains("not in the notes yet: Plan.md."), "{with:?}: {told}");
        claude.does("remember", json!({ "text": "Likes tea." })).unwrap();

        let told = office.programs[1].does("memory_overview", json!({})).unwrap();
        assert!(!told.contains("not in the notes yet"), "{with:?}: {told}");
        assert_eq!(fs::read_to_string(office.notes.join("Plan.md")).unwrap(), "Open in June.\n");
        let kept = fs::read_dir(office.notes.join(".spacelink/proposals")).unwrap();
        let kept = kept.filter(|file| file.as_ref().unwrap().path().extension().is_some_and(|kind| kind == "json"));
        assert_eq!(kept.count(), 1);
        office.close();
    }
}

const WEBSITE: &str = "# Website\n\n- 2026-10-02 (Claude): The site runs on the old server.\n";
const SERVERS: &str = "# Servers\n\n- 2026-12-20 (ChatGPT Codex): The website was moved to the new server.\n";
const NOTHING: &str = "There is nothing to judge: no two statements look as if they might disagree.";

/// The ids of the pairs in an answer of `review`.
fn pairs(told: &str) -> Vec<String> {
    let id = |line: &str| line.strip_prefix("[p-").and_then(|line| line.strip_suffix(']')).map(|id| format!("p-{id}"));
    told.lines().filter_map(id).collect()
}

/// Four AI apps are given the same pairs and file all of them in the same moment: each
/// is filed once, under one name, and each app is told rightly which were its own.
#[test]
fn four_ai_apps_that_file_at_once_file_each_pair_once() {
    let clients = ["claude-code", "codex-mcp-client", "gemini-cli", "Open Bot"];
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &clients);
        fs::create_dir_all(office.notes.join("Memory")).unwrap();
        let rounds = rounds().min(20);
        for round in 0..rounds {
            // Two statements of one thing, and eight things that share no word.
            let lines = |what: &str| -> String {
                (0..8)
                    .map(|n| format!("- Door{round}x{n} hinge{round}x{n} paint{round}x{n} {what}{round}x{n}.\n"))
                    .collect()
            };
            fs::write(office.notes.join(format!("Memory/A{round}.md")), lines("blue")).unwrap();
            fs::write(office.notes.join(format!("Memory/B{round}.md")), lines("green")).unwrap();
            let told = office.programs[round % 4].does("review", json!({ "limit": 30 })).unwrap();
            let ids = pairs(&told);
            assert_eq!(ids.len(), 8, "{with:?}: {told}");
            for (nth, program) in office.programs.iter_mut().enumerate() {
                let verdict = ["contradiction", "fine", "outdated", "fine"][nth];
                let one = |id: &String| json!({ "id": id, "verdict": verdict, "why": format!("Said by {nth}.") });
                program.call("file_review", json!({ "findings": ids.iter().map(one).collect::<Vec<_>>() }));
            }
            let mut filed = 0;
            for said in office.programs.iter_mut().map(Program::said).collect::<Vec<_>>() {
                match said {
                    Ok(said) => {
                        let n = said.strip_prefix("Filed ").and_then(|rest| rest.split(':').next()).unwrap();
                        filed += n.parse::<usize>().unwrap();
                    }
                    Err(why) => {
                        assert!(
                            why.starts_with("Nothing was filed. ") && why.ends_with(": it is filed already."),
                            "{why}"
                        );
                    }
                }
            }
            assert_eq!(filed, ids.len(), "{with:?}");
            let note = fs::read_to_string(office.notes.join("Memory/Review.md")).unwrap();
            for id in &ids {
                assert_eq!(note.matches(&format!(" ^{id}\n")).count(), 1, "{with:?}: {note}");
            }
            for program in &mut office.programs {
                assert_eq!(program.does("review", json!({})).unwrap(), NOTHING, "{with:?}");
            }
        }
        office.close();
    }
}

/// Many findings, each in a call of its own, all go into the one review note: an app that
/// is overtaken by the others again and again still gets its turn.
#[test]
fn four_ai_apps_that_file_many_in_calls_of_their_own_all_get_their_turn() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &["claude-code", "codex-mcp-client", "gemini-cli", "Open Bot"]);
        fs::create_dir_all(office.notes.join("Memory")).unwrap();
        let lines = |what: &str| -> String {
            (0..28).map(|n| format!("- Door{n}x hinge{n}x paint{n}x {what}{n}x.\n")).collect()
        };
        fs::write(office.notes.join("Memory/A.md"), lines("blue")).unwrap();
        fs::write(office.notes.join("Memory/B.md"), lines("green")).unwrap();
        let ids = pairs(&office.programs[0].does("review", json!({ "limit": 30, "max_tokens": 4000 })).unwrap());
        assert_eq!(ids.len(), 28);
        for (nth, id) in ids.iter().enumerate() {
            let finding = json!({ "findings": [{ "id": id, "verdict": "outdated", "why": "It moved." }] });
            let call = json!({ "name": "file_review", "arguments": finding });
            office.programs[nth % 4]
                .send(&json!({ "jsonrpc": "2.0", "id": 10 + nth, "method": "tools/call", "params": call }));
        }
        for nth in 0..ids.len() {
            // In whichever order they are done.
            let mut line = String::new();
            office.programs[nth % 4].output.read_line(&mut line).unwrap();
            assert!(line.contains("Filed 1: 1 outdated."), "{with:?}: {line}");
        }
        let note = fs::read_to_string(office.notes.join("Memory/Review.md")).unwrap();
        for id in &ids {
            assert_eq!(note.matches(&format!(" ^{id}\n")).count(), 1, "{with:?}: {note}");
        }
        office.close();
    }
}

/// Where an AI app has to ask before it writes in the memory folder, what it files waits
/// as one suggestion, and nothing goes into the notes behind the user's back.
#[test]
fn what_is_filed_waits_where_an_ai_app_has_to_ask() {
    for with in [With::AppClosed, With::AppOpen, With::OtherPcs] {
        let mut office = Office::new(with, &["claude-code"]);
        fs::create_dir_all(office.notes.join("Memory")).unwrap();
        fs::write(office.notes.join("Memory/Website.md"), WEBSITE).unwrap();
        fs::write(office.notes.join("Memory/Servers.md"), SERVERS).unwrap();
        let keys = json!({ "version": 1, "keys": [{ "id": "*", "kind": "app", "name": "*", "access": [{ "folder": "", "access": "propose" }] }] });
        let settings = office.home.path().join("md.spacelink.desktop").join(config::FILE_NAME);
        fs::write(config::keys_file(&settings), keys.to_string()).unwrap();
        let claude = &mut office.programs[0];
        let id = pairs(&claude.does("review", json!({})).unwrap()).remove(0);
        let finding = json!({ "findings": [{ "id": id, "verdict": "fine" }] });
        let told = claude.does("file_review", finding.clone()).unwrap();
        assert!(told.starts_with("Not saved yet: the user has to approve"), "{with:?}: {told}");
        let told = claude.does("file_review", finding).unwrap_err();
        assert!(told.starts_with("What you filed last still waits for the user's approval"), "{with:?}: {told}");
        assert!(!office.notes.join("Memory/Review.md").exists());
        let kept = fs::read_dir(office.notes.join(".spacelink/proposals")).unwrap();
        let kept = kept.filter(|file| file.as_ref().unwrap().path().extension().is_some_and(|kind| kind == "json"));
        assert_eq!(kept.count(), 1);
        office.close();
    }
}

/// By commands, with the list as a word and from standard input.
#[test]
fn pairs_are_judged_by_commands() {
    let home = tempfile::tempdir().unwrap();
    let notes = set_up(home.path(), true);
    fs::create_dir_all(notes.join("Memory")).unwrap();
    fs::write(notes.join("Memory/Website.md"), WEBSITE).unwrap();
    fs::write(notes.join("Memory/Servers.md"), SERVERS).unwrap();
    let memory = |words: &[&str], input: &str| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"));
        command.arg("memory").args(words).env("XDG_CONFIG_HOME", home.path());
        let pipes = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = pipes.spawn().unwrap();
        // One that does not read it may have ended.
        let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
        let ran = child.wait_with_output().unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap().trim_end().to_string();
        if ran.status.success() { Ok(text(ran.stdout)) } else { Err(text(ran.stderr)) }
    };
    let told = memory(&["review", "--limit", "5"], "").unwrap();
    assert!(told.contains("\nFile them by command: echo '[{\"id\": "), "{told}");
    let id = pairs(&told).remove(0);
    let finding = json!([{ "id": id, "verdict": "outdated", "why": "It moved." }]).to_string();
    let why = memory(&["file-review", "-"], "").unwrap_err();
    assert!(why.contains("`findings` must be a list such as"), "{why}");
    assert_eq!(memory(&["file-review", "-", "--as", "OpenBot"], &finding).unwrap(), "Filed 1: 1 outdated.");
    let why = memory(&["file-review", &finding], "").unwrap_err();
    assert!(why.ends_with(&format!("Nothing was filed. {id}: it is filed already.")), "{why}");
    assert_eq!(memory(&["review"], "").unwrap(), NOTHING);
    let note = fs::read_to_string(notes.join("Memory/Review.md")).unwrap();
    assert!(
        note.contains(&format!(" (OpenBot): outdated: It moved. [[Memory/Website]] [[Memory/Servers]] ^{id}\n")),
        "{note}"
    );
}

/// Asked over a connection without a screen, the program cannot open its window.
#[test]
fn the_program_says_what_it_can_do_without_a_screen() {
    for word in ["--help", "-h", "--version"] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"));
        let ran = command.arg(word).env_remove("DISPLAY").env_remove("WAYLAND_DISPLAY").output().unwrap();
        let told = String::from_utf8(ran.stdout).unwrap();
        assert!(ran.status.success() && told.starts_with("SpaceLink "), "{word}: {told}");
        let names = ["memory", "import"].iter().all(|name| told.contains(&format!("spacelink-desktop {name}")));
        assert_eq!(names, word != "--version", "{told}");
    }
}
