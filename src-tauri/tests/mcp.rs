//! The built program with `mcp`, as an assistant app starts it: over pipes,
//! with no display, and with settings.json as the app writes it.
#![cfg(target_os = "linux")]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};
use spacelink_desktop::config::{self, Config};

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
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 9);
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
    assert_eq!(prompts["result"]["prompts"].as_array().unwrap().len(), 2);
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
