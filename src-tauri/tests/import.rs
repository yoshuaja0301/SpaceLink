//! Bringing in notes from another app: the built program with `import`, and what the
//! settings window asks for, both against a real sync server.
#![cfg(target_os = "linux")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;
use std::time::{Duration, Instant};

use spacelink_desktop::assistant;
use spacelink_desktop::config::{self, Config, Role};
use spacelink_desktop::host::{Host, HostOptions};
use spacelink_desktop::import::{Importing, Step};
use spacelink_import::today;
use spacelink_memory::turn;
use spacelink_server::HistoryOptions;

struct Pc {
    home: tempfile::TempDir,
    config: Config,
}

impl Pc {
    fn new() -> Pc {
        let home = tempfile::tempdir().unwrap();
        let mut config = Config::fresh();
        config.vault = Some(home.path().join("notes"));
        // Where nothing listens: the app is closed.
        config.port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let pc = Pc { home, config };
        pc.write("notes/Ideas.md", "mine [[Plan]]");
        pc.write("Vault/.obsidian/app.json", "{}");
        pc.write("Vault/Ideas.md", "theirs");
        pc.write("Vault/Work/Note.md", "[[Ideas]] [[../Ideas]] ![[p.png]]");
        pc.write("Vault/p.png", "picture");
        pc.save();
        pc
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.home.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn settings(&self) -> PathBuf {
        self.home.path().join("md.spacelink.desktop").join(config::FILE_NAME)
    }

    fn save(&self) {
        config::save(&self.settings(), &self.config).unwrap();
    }

    fn run(&self, words: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_spacelink-desktop"))
            .arg("import")
            .args(words)
            .current_dir(self.home.path())
            .env("XDG_CONFIG_HOME", self.home.path())
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap()
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.home.path().join(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
    }

    /// The app is open.
    async fn host(&self) -> Host {
        let host = Host::start(HostOptions {
            vault: self.config.vault.clone().unwrap(),
            token: self.config.token.clone(),
            dist_dir: self.home.path().join("dist"),
            port: self.config.port,
            keys_file: Some(config::keys_file(&self.settings())),
            models_file: None,
            hidden_from_ais: Vec::new(),
            history: HistoryOptions::default(),
        });
        let host = host.await.unwrap();
        assert_eq!(host.port(), self.config.port);
        host
    }
}

fn said(output: &Output) -> (bool, String) {
    let text = [&output.stdout[..], &output.stderr].concat();
    (output.status.success(), String::from_utf8(text).unwrap())
}

fn into() -> String {
    format!("Imported/Obsidian {}", today())
}

fn wait_for(importing: &Importing, is_it: impl Fn(&Step) -> bool) -> Step {
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let step = importing.step();
        if is_it(&step) {
            return step;
        }
        assert!(Instant::now() < until, "still {step:?}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn is_over(step: &Step) -> bool {
    matches!(step, Step::Done { .. } | Step::Failed { .. })
}

#[test]
fn the_command_copies_while_the_app_is_closed() {
    let pc = Pc::new();
    let (ok, looked) = said(&pc.run(&["Vault", "--dry-run"]));
    assert!(ok && looked.starts_with("Obsidian folder: 2 notes, 1 picture or file\n"), "{looked}");
    assert!(looked.contains("1 note has the name of a note you have already, such as \"Ideas\""), "{looked}");
    assert!(looked.ends_with("Nothing was copied.\n") && !pc.home.path().join("notes/Imported").exists(), "{looked}");

    let (ok, text) = said(&pc.run(&["Vault"]));
    assert!(ok, "{text}");
    let warning = text.find("AI apps and people who may read all your notes can read these too.").unwrap();
    assert!(warning < text.find("Done. 3 files are in").unwrap(), "{text}");
    let into = into();
    assert_eq!(pc.read(&format!("notes/{into}/Ideas.md")), "theirs");
    assert_eq!(pc.read(&format!("notes/{into}/p.png")), "picture");
    // The way from the note's own folder is right as it is; the name alone is not.
    assert_eq!(
        pc.read(&format!("notes/{into}/Work/Note.md")),
        format!("[[{into}/Ideas|Ideas]] [[../Ideas]] ![[p.png]]")
    );
    assert_eq!(pc.read("notes/Ideas.md"), "mine [[Plan]]");
    assert!(pc.read(&format!("notes/{into}/Import report.md")).starts_with("# Import report\n\n3 files from"));
    // The history has it as the person's own writing.
    let logs =
        fs::read_dir(pc.home.path().join("notes/.spacelink/history")).unwrap().map(|entry| entry.unwrap().path());
    let logs: Vec<_> = logs.filter(|path| path.extension().is_some_and(|end| end == "ndjson")).collect();
    assert_eq!(logs.len(), 1, "{logs:?}");
    let log = fs::read_to_string(&logs[0]).unwrap();
    assert!(log.contains("Work/Note.md") && log.contains("owner") && !log.contains("\"ai\""), "{log}");

    let (ok, text) = said(&pc.run(&["Vault", "--into", "From Obsidian"]));
    assert!(ok && pc.read("notes/From Obsidian/Ideas.md") == "theirs", "{text}");
    let (ok, text) = said(&pc.run(&["Vault", "--into", "From Obsidian"]));
    assert!(!ok && text.contains("\"From Obsidian\" is there already"), "{text}");
}

/// A folder can be called anything, and a terminal obeys some of it.
#[cfg(unix)]
#[test]
fn a_name_gives_a_terminal_no_orders() {
    let pc = Pc::new();
    let whole = pc.home.path().join("V\u{1b}[2J\nDone.\u{202e}");
    fs::create_dir_all(whole.join(".obsidian")).unwrap();
    fs::create_dir(whole.join("Part")).unwrap();
    fs::write(whole.join("Part/Note.md"), "a").unwrap();
    let (ok, text) = said(&pc.run(&[whole.join("Part").to_str().unwrap(), "--dry-run"]));
    assert!(ok && text.contains("only a part of the Obsidian folder \"V [2J Done. \"."), "{text:?}");
    let (ok, text) = said(&pc.run(&[whole.join("Part").to_str().unwrap(), "--into", "\u{1b}[2J?"]));
    assert!(!ok && text.contains("\" [2J?\" cannot be the name") && !text.contains('\u{1b}'), "{text:?}");
}

#[test]
fn the_command_says_why_not() {
    let mut pc = Pc::new();
    let refusal = "SpaceLink: This folder holds your SpaceLink notes or is in them. Choose another.\n";
    for folder in ["notes", ".", "notes/../notes"] {
        assert_eq!(said(&pc.run(&[folder])), (false, refusal.into()), "{folder}");
    }
    assert!(said(&pc.run(&["gone"])).1.contains("not there"));
    assert!(said(&pc.run(&[])).1.contains("import <folder>"));
    pc.config.role = Role::Client;
    pc.save();
    let elsewhere = "SpaceLink: Notes can be brought in on the PC that keeps them.\n";
    assert_eq!(said(&pc.run(&["Vault"])), (false, elsewhere.into()));
    // A disk that is not plugged in is no empty folder.
    pc.config.role = Role::Host;
    pc.config.vault = Some(pc.home.path().join("unplugged"));
    pc.save();
    assert!(said(&pc.run(&["Vault"])).1.contains("is not there right now"));
    assert!(!pc.home.path().join("unplugged").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_command_asks_the_app_while_that_is_open() {
    let pc = Pc::new();
    let mut host = pc.host().await;
    let mut news = 0;
    let (ok, text) = tokio::task::block_in_place(|| said(&pc.run(&["Vault"])));
    assert!(ok, "{text}");
    // Another server would have a name of its own in the history, or write past this.
    for entry in fs::read_dir(pc.home.path().join("notes/.spacelink/history")).unwrap() {
        news += usize::from(entry.unwrap().path().extension().is_some_and(|end| end == "ndjson"));
    }
    assert_eq!(news, 1);
    assert_eq!(pc.read(&format!("notes/{}/Ideas.md", into())), "theirs");
    host.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_window_looks_first_and_copies_when_told() {
    let pc = Pc::new();
    let mut host = pc.host().await;
    tokio::task::block_in_place(|| {
        let importing = Arc::new(Importing::default());
        importing.start(pc.settings());
        assert_eq!(importing.step(), Step::None, "nothing was looked at");
        importing.look(pc.settings(), pc.home.path().join("Vault"));
        let Step::Found(found) = wait_for(&importing, |step| *step != Step::Looking) else { panic!() };
        let found = serde_json::to_value(found).unwrap();
        assert_eq!(found["folder"], into());
        assert!(!pc.home.path().join("notes/Imported").exists());
        importing.start(pc.settings());
        let done = wait_for(&importing, is_over);
        let report = format!("{}/Import report.md", into());
        let said = format!("Done. 3 files are in \"{}\".", into());
        assert_eq!(done, Step::Done { said, report: Some(report.clone()) });
        assert_eq!(importing.report(), Some(report));
        importing.stop();
        assert_eq!(importing.step(), Step::None);

        // Somebody else took the name that was shown: it goes nowhere else instead.
        importing.look(pc.settings(), pc.home.path().join("Vault"));
        wait_for(&importing, |step| *step != Step::Looking);
        pc.write(&format!("notes/{} 2/x.md", into()), "x");
        importing.start(pc.settings());
        let Step::Failed { why } = wait_for(&importing, is_over) else { panic!() };
        assert!(why.contains("is there already"), "{why}");
        assert!(!pc.home.path().join(format!("notes/{} 3", into())).exists());
    });
    host.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn others_get_their_turn_and_another_notes_folder_ends_it() {
    let mut pc = Pc::new();
    for number in 0..3000 {
        pc.write(&format!("Vault/Many/Note {number}.md"), &format!("[[Note {}]]", number + 1));
    }
    let mut host = pc.host().await;
    tokio::task::block_in_place(|| {
        let importing = Arc::new(Importing::default());
        importing.look(pc.settings(), pc.home.path().join("Vault"));
        wait_for(&importing, |step| *step != Step::Looking);
        importing.start(pc.settings());
        wait_for(&importing, |step| matches!(step, Step::Copying { copied, .. } if *copied > 20));
        for _ in 0..3 {
            let mine = turn::take(&assistant::lock(&pc.settings()), Duration::from_secs(5)).unwrap();
            assert!(mine.is_some(), "an AI app that saves, or the app itself, never had its turn");
        }
        // As the settings window does it: in a turn.
        let mine = turn::take(&assistant::lock(&pc.settings()), Duration::from_secs(5)).unwrap().unwrap();
        pc.config.vault = Some(pc.home.path().join("other"));
        pc.save();
        drop(mine);
        let Step::Done { said, .. } = wait_for(&importing, is_over) else { panic!("{:?}", importing.step()) };
        assert!(said.starts_with("Stopped. ") && said.contains("The notes folder was changed meanwhile."), "{said}");
        assert!(!pc.home.path().join("other").exists());
        assert!(pc.read(&format!("notes/{}/Import report.md", into())).contains("Not finished."));
    });
    host.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn it_stops_when_told_and_when_the_server_is_gone() {
    let pc = Pc::new();
    for number in 0..2000 {
        pc.write(&format!("Vault/Many/Note {number}.md"), "text");
    }
    let mut host = pc.host().await;
    let importing = Arc::new(Importing::default());
    let copying = |step: &Step| matches!(step, Step::Copying { copied, .. } if *copied > 20);
    tokio::task::block_in_place(|| {
        importing.look(pc.settings(), pc.home.path().join("Vault"));
        wait_for(&importing, |step| *step != Step::Looking);
        importing.start(pc.settings());
        wait_for(&importing, copying);
        // One at a time: another folder has to wait.
        importing.look(pc.settings(), Path::new("/").into());
        importing.stop();
        let Step::Done { said, report } = wait_for(&importing, is_over) else { panic!("{:?}", importing.step()) };
        assert!(said.contains(" of 2,003 files were copied") && said.contains("Delete that folder"), "{said}");
        assert!(pc.read(&format!("notes/{}", report.unwrap())).contains("Stopped: "));

        importing.look(pc.settings(), pc.home.path().join("Vault"));
        wait_for(&importing, |step| *step != Step::Looking);
        importing.start(pc.settings());
        wait_for(&importing, copying);
    });
    host.shutdown().await;
    tokio::task::block_in_place(|| {
        let Step::Done { said, .. } = wait_for(&importing, is_over) else { panic!("{:?}", importing.step()) };
        assert!(said.starts_with("Stopped. ") && said.contains("The report could not be finished."), "{said}");
    });
}
