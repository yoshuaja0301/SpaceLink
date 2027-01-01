//! The recorder over files as the AI apps write them, into notes on the real server.
//! Those in `real/` were written by the apps themselves, with a model that was played;
//! the one of Antigravity is written after its documentation.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Local, TimeZone as _, Utc};
use serde_json::{Value, json};
use spacelink_memory::access::{Access, Level};
use spacelink_memory::{Memory, Place, Settings};
use spacelink_recorder::{Options, Places, Recorder, Report, exports};
use spacelink_server::HistoryOptions;

const TOKEN: &str = "a-token-that-is-long-enough-0123456789";

struct Pc {
    folder: tempfile::TempDir,
    /// Why there is no memory now.
    off: Arc<Mutex<Option<String>>>,
    options: Options,
}

impl Pc {
    fn new() -> Pc {
        let folder = tempfile::tempdir().unwrap();
        for name in ["notes", "config", "home"] {
            fs::create_dir(folder.path().join(name)).unwrap();
        }
        let options = Options { secrets: vec![TOKEN.into()], ..Options::default() };
        Pc { folder, off: Arc::default(), options }
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join(path)
    }

    fn memory(&self) -> Memory {
        let place = Place::Here {
            root: self.at("notes"),
            port: 0,
            token: TOKEN.into(),
            lock: self.at("config/assistant.lock"),
            keys: self.at("config/keys.json"),
            history: HistoryOptions::default(),
            meaning: None,
        };
        let settings = Settings { access: Access::new(Level::Read, "Memory", &[]), place };
        let off = self.off.clone();
        Memory::new(Box::new(move || match off.lock().unwrap().clone() {
            Some(why) => Err(why),
            None => Ok(settings.clone()),
        }))
        .asked_by("SpaceLink recorder", || false)
    }

    /// Puts a file where an app has it, as if it was done with it `ago` seconds.
    fn put(&self, path: &str, text: &str, ago: u64) {
        let path = self.at("home").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        let time = SystemTime::now() - Duration::from_secs(ago);
        fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
    }

    fn record(&self) -> Result<Report, String> {
        let places = Places { home: self.at("home"), data: Some(self.at("home/data")), ..Places::default() };
        Recorder::open(&self.memory(), &self.at("config/recorder.json")).pass(&places, &self.options, &|| false)
    }

    /// All recorded notes, by name.
    fn notes(&self) -> BTreeMap<String, String> {
        let folder = self.at("notes/Memory/Conversations/Recorded");
        let all = fs::read_dir(folder).into_iter().flatten().flatten();
        all.map(|note| (note.file_name().to_string_lossy().into_owned(), fs::read_to_string(note.path()).unwrap()))
            .collect()
    }

    fn note(&self) -> String {
        let notes = self.notes();
        assert_eq!(notes.len(), 1, "{:?}", notes.keys());
        notes.into_values().next().unwrap()
    }
}

fn real(name: &str) -> String {
    fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/real").join(name)).unwrap()
}

/// A session of Claude Code: what was asked and answered, at which time.
fn claude(turns: &[(DateTime<Utc>, &str, &str)]) -> String {
    let mut lines = String::new();
    for (nth, (at, asked, answered)) in turns.iter().enumerate() {
        let at = at.to_rfc3339();
        let asked = json!({ "type": "user", "cwd": "/home/me/toko", "timestamp": at, "message": { "role": "user", "content": asked } });
        lines += &format!("{asked}\n");
        if !answered.is_empty() {
            let message = json!({ "id": nth.to_string(), "content": [{ "type": "text", "text": answered }], "stop_reason": "end_turn" });
            lines += &format!("{}\n", json!({ "type": "assistant", "timestamp": at, "message": message }));
        }
    }
    lines
}

const CLAUDE: &str = ".claude/projects/-home-me-toko/b0f5cd5f.jsonl";

fn at(day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
    Local.with_ymd_and_hms(2026, 12, day, hour, minute, 0).unwrap().with_timezone(&Utc)
}

#[test]
fn what_the_apps_themselves_wrote_is_recorded_once() {
    let pc = Pc::new();
    pc.put(CLAUDE, &real("claude-code-2.1.358.jsonl"), 60);
    pc.put(".codex/sessions/2027/01/01/rollout-x.jsonl", &real("codex-0.180.0.jsonl"), 60);
    pc.put(".gemini/tmp/toko/chats/session-x.jsonl", &real("gemini-cli-0.74.1.jsonl"), 60);
    pc.put(".gemini/tmp/toko/.project_root", "/home/me/toko", 60);
    let agy = ".gemini/antigravity/brain/3f1c/.system_generated/logs/transcript.jsonl";
    pc.put(agy, &real("antigravity-as-documented.jsonl"), 60);
    // Of helpers, which are not the user's.
    pc.put(".claude/projects/-home-me-toko/b0f5cd5f/subagents/agent-1.jsonl", &claude(&[(at(1, 9, 0), "x", "y")]), 60);
    let helper = json!({ "type": "session_meta", "payload": { "id": "h", "source": { "subagent": "review" } } });
    pc.put(".codex/sessions/2027/01/01/rollout-h.jsonl", &format!("{helper}\n"), 60);

    let report = pc.record().unwrap();
    assert_eq!((report.turns, report.notes.len(), report.not_understood.len()), (9, 4, 0), "{report:?}");
    let notes = pc.notes();
    let of = |app: &str| {
        let (name, note) = notes.iter().find(|(name, _)| name.contains(app)).unwrap_or_else(|| panic!("{app}"));
        assert!(name.starts_with("2027-01-01 "), "{name}");
        note.clone()
    };
    let note = of("(Claude Code)");
    assert!(
        note.contains("# Perbaiki login toko\n")
            && note.contains("> buat berkas pembayaran\n\nLogin toko sudah jalan."),
        "{note}"
    );
    assert!(note.contains("Files: `/home/me/toko/bayar.txt`") && note.contains("folder: \"/home/me/toko\""), "{note}");
    assert_eq!(note.matches("\n## ").count(), 3, "{note}");
    let note = of("(ChatGPT Codex)");
    assert!(
        note.contains("> buat berkas pengiriman\n\nLogin toko sudah jalan lewat Codex.")
            && note.contains("Files: `kirim.txt`"),
        "{note}"
    );
    assert!(note.contains("password: [secret left out]"), "{note}");
    let note = of("(Gemini)");
    assert!(note.contains("> Cek lagi\n\nLogin toko sudah jalan lewat Gemini."), "{note}");
    let note = of("(Gemini Antigravity)");
    assert!(
        note.contains("> Rapikan halaman produk\n\nHalaman produk sudah rapi.\n\nFiles: `/home/me/toko/produk.html`"),
        "{note}"
    );
    for (name, note) in &notes {
        for not in [
            "sk-contoh",
            "hunter2abc",
            "rahasia dapur",
            "tidak boleh ikut",
            "environment_context",
            "session_context",
            "File created",
            "background task",
            "Saya buat",
        ] {
            assert!(!note.contains(not), "{not} in {name}: {note}");
        }
    }

    assert_eq!(pc.record().unwrap(), Report::default());
    // Not even when it forgot all.
    fs::write(pc.at("config/recorder.json"), "{ broken").unwrap();
    pc.record().unwrap();
    assert_eq!(pc.notes(), notes);
    // An AI app is told of it as the latest work, and the history says whose it is.
    let told = pc.memory().overview(None).unwrap();
    assert!(told.contains("# Latest work") && told.contains("Login toko sudah jalan lewat"), "{told}");
}

#[test]
fn a_session_goes_on_in_its_note_and_the_users_words_stay() {
    let pc = Pc::new();
    let mut turns = vec![(at(30, 9, 0), "Satu", "Sudah satu")];
    pc.put(CLAUDE, &claude(&turns), 60);
    assert_eq!(pc.record().unwrap().turns, 1);
    let note = pc.at("notes/Memory/Conversations/Recorded/2026-12-30 Satu (Claude Code).md");
    fs::OpenOptions::new().append(true).open(&note).unwrap().write_all("\nCatatan saya sendiri.\n".as_bytes()).unwrap();

    turns.push((at(30, 9, 5), "Dua", "Sudah dua"));
    pc.put(CLAUDE, &claude(&turns), 50);
    assert_eq!(pc.record().unwrap().turns, 1);
    let text = pc.note();
    let places: Vec<usize> = ["Sudah satu", "Catatan saya sendiri.", "## 09:05, Claude Code\n\n> Dua\n\nSudah dua"]
        .iter()
        .map(|part| text.find(part).unwrap_or_else(|| panic!("{part}: {text}")))
        .collect();
    assert!(places.is_sorted() && text.matches("Sudah satu").count() == 1, "{text}");

    // Claude goes on by itself, when something it waited for is there.
    turns[1].2 = "Dua juga sudah diuji";
    pc.put(CLAUDE, &claude(&turns), 40);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.note().contains("## 09:05, Claude Code, went on\n\nDua juga sudah diuji"), "{}", pc.note());

    // What the user throws away stays away.
    fs::remove_file(&note).unwrap();
    turns.push((at(30, 9, 9), "Tiga", "Sudah tiga"));
    pc.put(CLAUDE, &claude(&turns), 30);
    assert_eq!(pc.record().unwrap().turns, 0);
    turns.push((at(30, 9, 10), "Empat", "Sudah empat"));
    pc.put(CLAUDE, &claude(&turns), 25);
    assert_eq!((pc.record().unwrap().turns, pc.notes().len()), (0, 0));
}

#[test]
fn each_day_has_its_note() {
    let pc = Pc::new();
    pc.put(CLAUDE, &claude(&[(at(30, 23, 50), "Malam", "Selesai"), (at(31, 0, 10), "Pagi", "Selesai juga")]), 60);
    let report = pc.record().unwrap();
    assert_eq!((report.turns, report.notes.len()), (2, 2));
    let names: Vec<String> = pc.notes().into_keys().collect();
    assert_eq!(names, ["2026-12-30 Malam (Claude Code).md", "2026-12-31 Malam (Claude Code).md"]);
    assert!(pc.notes()[&names[1]].contains("date: 2026-12-31") && !pc.notes()[&names[1]].contains("> Malam"));
}

#[test]
fn what_is_not_finished_waits() {
    let pc = Pc::new();
    let turns = [(at(30, 9, 0), "Satu", "Sudah satu"), (at(30, 9, 5), "Dua", "")];
    // It was written to a moment ago: the app may be in the middle of a line.
    pc.put(CLAUDE, &claude(&turns), 1);
    assert_eq!(pc.record().unwrap().turns, 0);
    pc.put(CLAUDE, &claude(&turns), 120);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(!pc.note().contains("Dua"));
    assert_eq!(pc.record().unwrap().turns, 0);
    // Nothing came for an hour: the app was closed, or the PC.
    pc.put(CLAUDE, &claude(&turns), 3600);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.note().ends_with("> Dua\n\n*No answer.*\n"), "{}", pc.note());
    // It was not: the same is not asked again, and the answer comes after it.
    pc.put(CLAUDE, &(claude(&turns) + "{\"type\":\"mode\"}\n"), 60);
    assert_eq!(pc.record().unwrap().turns, 0);
    pc.put(CLAUDE, &claude(&[turns[0], (turns[1].0, "Dua", "Sudah dua")]), 60);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.note().ends_with("*No answer.*\n\n## 09:05, Claude Code, went on\n\nSudah dua\n"), "{}", pc.note());
    // The user goes back to the first question, and asks something else.
    pc.put(CLAUDE, &claude(&turns[..1]), 50);
    assert_eq!(pc.record().unwrap().turns, 0);
    pc.put(CLAUDE, &claude(&[turns[0], (at(30, 9, 9), "Lain", "Sudah lain")]), 40);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.note().ends_with("> Lain\n\nSudah lain\n"), "{}", pc.note());
}

#[test]
fn only_from_then_on_and_not_of_folders_that_are_left_out() {
    let mut pc = Pc::new();
    pc.options.since = at(30, 9, 3);
    pc.put(CLAUDE, &claude(&[(at(30, 9, 0), "Dulu", "Lama"), (at(30, 9, 5), "Kini", "Baru")]), 60);
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(!pc.note().contains("Lama") && pc.note().contains("Baru"));

    pc.options.skip = vec!["Gaji".into()];
    let secret = claude(&[(at(30, 10, 0), "Hitung", "Sekian juta")]).replace("/home/me/toko", "/home/me/Gaji/2026");
    pc.put(".claude/projects/-home-me-Gaji-2026/c.jsonl", &secret, 60);
    assert_eq!((pc.record().unwrap().turns, pc.notes().len()), (0, 1));

    // Further back: a session that had nothing to record before has now.
    pc.put(".claude/projects/-home-me-toko/old.jsonl", &claude(&[(at(1, 9, 0), "Awal", "Mula")]), 60);
    assert_eq!(pc.record().unwrap().turns, 0);
    pc.options.since = DateTime::default();
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.notes().contains_key("2026-12-01 Awal (Claude Code).md"));
    assert!(!pc.notes().values().any(|note| note.contains("Sekian juta")));
}

#[test]
fn what_could_not_be_saved_comes_later() {
    let pc = Pc::new();
    pc.put(CLAUDE, &claude(&[(at(30, 9, 0), "Satu", "Sudah satu")]), 60);
    *pc.off.lock().unwrap() = Some("The other PC does not answer.".into());
    assert_eq!(pc.record().unwrap_err(), "The other PC does not answer.");
    *pc.off.lock().unwrap() = None;
    assert_eq!(pc.record().unwrap().turns, 1);

    // The user has every AI app ask first, also in the memory folder.
    let keys = json!({ "version": 1, "keys": [{ "id": "*", "kind": "app", "access": [{ "folder": "", "access": "propose" }] }] });
    fs::write(pc.at("config/keys.json"), keys.to_string()).unwrap();
    pc.put(CLAUDE, &claude(&[(at(30, 9, 0), "Satu", "Sudah satu"), (at(30, 9, 1), "Dua", "Sudah dua")]), 50);
    assert!(pc.record().unwrap_err().starts_with("The memory folder is set to ask first"));
    fs::remove_file(pc.at("config/keys.json")).unwrap();
    assert_eq!(pc.record().unwrap().turns, 1);
    assert!(pc.note().contains("Sudah dua"));
}

#[test]
fn a_format_that_is_not_known_is_told_of() {
    let pc = Pc::new();
    let line = json!({ "kind": "said", "body": "x".repeat(100) }).to_string() + "\n";
    pc.put(".codex/sessions/2027/01/01/rollout-n.jsonl", &line.repeat(40), 60);
    assert_eq!(pc.record().unwrap().not_understood, ["ChatGPT Codex"]);
}

#[test]
fn claude_cowork_on_this_pc() {
    let pc = Pc::new();
    let folder = "data/Claude/local-agent-mode-sessions/a/b";
    let lines = [
        json!({ "type": "system", "_audit_timestamp": "2026-12-30T02:00:00Z" }),
        json!({ "type": "user", "parent_tool_use_id": null, "_audit_timestamp": "2026-12-30T02:00:01Z", "message": { "content": "Rekap belanja" } }),
        json!({ "type": "assistant", "_audit_timestamp": "2026-12-30T02:00:09Z", "message": { "id": "1", "content": [{ "type": "text", "text": "Ini rekapnya." }], "stop_reason": "end_turn" } }),
    ];
    pc.put(&format!("{folder}/local_1/audit.jsonl"), &lines.map(|line| line.to_string()).join("\n"), 60);
    let about = json!({ "title": "Rekap harian", "cwd": "/sessions/x", "userSelectedFolders": ["/home/me/Belanja"] });
    pc.put(&format!("{folder}/local_1.json"), &about.to_string(), 60);
    assert_eq!(pc.record().unwrap().turns, 1);
    let note = pc.note();
    assert!(
        note.contains("# Rekap harian\n")
            && note.contains("folder: \"/home/me/Belanja\"")
            && note.contains("Ini rekapnya."),
        "{note}"
    );
}

#[test]
fn a_newer_export_adds_only_what_is_new() {
    let pc = Pc::new();
    let message = |sender: &str, text: &str, at: &str| json!({ "sender": sender, "text": text, "content": [{ "type": "text", "text": text }], "created_at": at });
    let mut messages = vec![
        message("human", "Resep rendang? password: hunter2", "2026-12-30T02:00:00Z"),
        message("assistant", "Santan dulu.", "2026-12-30T02:00:05Z"),
    ];
    let zip = |messages: &[Value], name: &str| {
        let chats =
            json!([{ "uuid": "u1", "name": "Resep", "created_at": "2026-12-30T02:00:00Z", "chat_messages": messages }]);
        let path = pc.at(name);
        let mut archive = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        for (name, text) in [("users.json", "[{}]".to_string()), ("conversations.json", chats.to_string())] {
            archive.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            archive.write_all(text.as_bytes()).unwrap();
        }
        archive.finish().unwrap();
        path
    };
    let bring = |path: &Path| {
        let chats = exports::read(path).unwrap();
        let mut far = Vec::new();
        let memory = pc.memory();
        let file = pc.at("config/recorder.json");
        let report =
            Recorder::open(&memory, &file).bring(&chats, &pc.options, &|| false, &mut |done| far.push(done)).unwrap();
        (report.turns, far)
    };
    let first = zip(&messages, "data-1.zip");
    assert_eq!(bring(&first), (1, vec![1]));
    assert_eq!(bring(&first), (0, vec![1]));
    messages.extend([
        message("human", "Berapa lama?", "2026-12-30T03:00:00Z"),
        message("assistant", "Empat jam.", "2026-12-30T03:00:05Z"),
    ]);
    assert_eq!(bring(&zip(&messages, "data-2.zip")), (1, vec![1]));
    let note = pc.note();
    assert!(note.contains("app: \"Claude\"") && note.contains("Empat jam.") && !note.contains("hunter2"), "{note}");
    assert_eq!(note.matches("Santan dulu.").count(), 1);
    // A look through the files of the apps does not forget the exports.
    pc.record().unwrap();
    assert_eq!(bring(&first).0, 0);

    fs::write(pc.at("else.json"), "{}").unwrap();
    assert!(exports::read(&pc.at("else.json")).unwrap_err().starts_with("There are no chats in it"));
}
