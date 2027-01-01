//! The built program with `record`, over a home folder with sessions in it, and with
//! settings.json as the app writes it.
#![cfg(target_os = "linux")]

use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime};

use spacelink_desktop::config::{self, Config};
use spacelink_desktop::recorder::{From, Recording};

const SESSION: &str = concat!(
    r#"{"type":"user","timestamp":"2026-12-30T02:00:00Z","cwd":"/w","message":{"content":"Cek login"}}"#,
    "\n",
    r#"{"type":"assistant","timestamp":"2026-12-30T02:00:09Z","message":{"id":"1","content":[{"type":"text","text":"Login jalan."}],"stop_reason":"end_turn"}}"#,
    "\n",
);

fn record(home: &Path, words: &[&str]) -> Result<String, String> {
    let done = Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"))
        .arg("record")
        .args(words)
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home.join("config"))
        .env("TZ", "Asia/Jakarta")
        .env_remove("CLAUDE_CONFIG_DIR")
        .env_remove("CODEX_HOME")
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .output()
        .unwrap();
    let text = |bytes| String::from_utf8(bytes).unwrap().trim().to_string();
    if done.status.success() { Ok(text(done.stdout)) } else { Err(text(done.stderr)) }
}

#[test]
fn it_records_once_it_is_turned_on() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let file = home.join(".claude/projects/-w/s.jsonl");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::create_dir(home.join("notes")).unwrap();
    fs::write(&file, SESSION).unwrap();
    let before = SystemTime::now() - Duration::from_secs(60);
    fs::File::options().write(true).open(&file).unwrap().set_modified(before).unwrap();

    let mut config = Config::fresh();
    config.vault = Some(home.join("notes"));
    config.port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let save = |config: &Config| {
        config::save(&home.join("config/md.spacelink.desktop").join(config::FILE_NAME), config).unwrap();
    };
    save(&config);
    assert!(record(home, &[]).unwrap_err().contains("AI memory is turned off"));
    config.assistant.enabled = true;
    save(&config);
    assert!(record(home, &[]).unwrap_err().contains("Recording is turned off"));
    let on = Recording { enabled: true, ..Recording::default() };
    config.recorder = on.checked(&Recording::default());
    save(&config);
    assert_eq!(record(home, &[]).unwrap(), "0 questions written down.", "it was before");
    config.recorder.from = From::All;
    save(&config);
    let note = "Memory/Conversations/Recorded/2026-12-30 Cek login (Claude Code).md";
    assert_eq!(record(home, &[]).unwrap(), format!("1 questions written down.\n{note}"));
    let text = fs::read_to_string(home.join("notes").join(note)).unwrap();
    assert!(text.ends_with("## 09:00, Claude Code\n\n> Cek login\n\nLogin jalan.\n"), "{text}");
    assert!(record(home, &["--bring", "/nowhere.zip"]).unwrap_err().contains("could not be read"));
    assert!(record(home, &["--what"]).unwrap_err().contains("--bring"));
}
