//! The program itself, run as a person or a launcher runs it: what only shows
//! in a process of its own. Each run has a home folder of its own.

use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};

/// The program, with `home` as the whole of what it knows.
fn program(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_spacelink-server"));
    command.args(args).env("HOME", home).env("USERPROFILE", home).current_dir(home);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    command
}

/// Runs a command to its end with `input` piped in.
fn run(home: &Path, args: &[&str], input: &[u8]) -> Output {
    let mut child = program(home, args).spawn().unwrap();
    // One that never asks may be gone before the input is written.
    let _ = child.stdin.take().unwrap().write_all(input);
    child.wait_with_output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[test]
fn a_piped_password_that_is_not_utf8_makes_no_account() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    let folder = vault.to_str().unwrap();
    let add = ["--vault", folder, "--add-account", "me@example.com"];
    // "crème brûlée" as a Latin-1 terminal sends it, twice the same.
    let refused = run(home.path(), &add, b"cr\xe8me br\xfbl\xe9e\ncr\xe8me br\xfbl\xe9e\n");
    assert_eq!(refused.status.code(), Some(1));
    assert_eq!(
        text(&refused.stderr),
        "\n  The password that was piped in is not UTF-8 text. Send it as UTF-8, or type it when asked.\n\n"
    );
    assert!(!home.path().join(".spacelink").join("accounts.json").exists());
    assert!(!vault.exists());

    let made = run(home.path(), &add, "crème brûlée\ncrème brûlée\n".as_bytes());
    assert_eq!(made.status.code(), Some(0), "{}", text(&made.stderr));
    assert!(text(&made.stdout).contains(&format!("notes  {folder} (new folder)")));
    assert!(vault.is_dir());
}

#[test]
fn a_damaged_accounts_file_keeps_the_server_from_starting() {
    let home = tempfile::tempdir().unwrap();
    let accounts = home.path().join("accounts.json");
    fs::write(&accounts, r#"{"accounts":{"id":"a","email":"me@example.com"}}"#).unwrap();
    let refused =
        run(home.path(), &["--vault", "Notes", "--port", "0", "--print-ready", "--accounts", "accounts.json"], b"");
    assert_eq!(refused.status.code(), Some(1));
    assert_eq!(
        text(&refused.stderr),
        "\n  accounts.json is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every account.\n\n"
    );
    assert_eq!(text(&refused.stdout), "");
}

#[test]
fn a_rule_that_is_none_is_refused_without_the_whole_help() {
    let home = tempfile::tempdir().unwrap();
    let refused = run(home.path(), &["--add-ai", "Claude", "--vault", "Notes", "--access", "Private=hide"], b"");
    assert_eq!(refused.status.code(), Some(1));
    assert_eq!(
        text(&refused.stderr),
        "\n  \"Private=hide\" is not a rule. Use none, read, propose or write, for example Private=none.\n\n"
    );
    assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
}

/// The access token works without any key, so the server is there for it.
#[cfg(unix)]
#[test]
fn a_damaged_keys_file_does_not_keep_the_server_from_starting() {
    let home = tempfile::tempdir().unwrap();
    fs::write(home.path().join("keys.json"), "{").unwrap();
    let args = ["--vault", "Notes", "--port", "0", "--print-ready", "--accounts", "accounts.json"];
    let (child, _out) = started(home.path(), &args, "{\"spacelink\":\"ready\"");
    signal(&child, "-TERM");
    let said = text(&child.wait_with_output().unwrap().stderr);
    let file = fs::canonicalize(home.path()).unwrap().join("keys.json");
    let why = "is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every key.";
    assert!(said.starts_with(&format!("SpaceLink: {} {why}\n", file.display())), "{said}");
    // Who has rules must never be a matter of who can read them.
    let mode = std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&file).unwrap().permissions());
    assert_eq!(mode & 0o777, 0o600);
}

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../server/testing/fixtures/meaning");

/// Puts the tiny model where one that was fetched would be.
fn put_model(home: &Path) -> std::path::PathBuf {
    let folder = home.join(".spacelink").join("meaning").join("tiny-8");
    fs::create_dir_all(&folder).unwrap();
    for name in ["model.safetensors", "tokenizer.json"] {
        fs::copy(format!("{FIXTURE}/{name}"), folder.join(name)).unwrap();
    }
    folder
}

#[test]
fn the_language_model_is_deleted_by_a_command_and_not_fetched_twice() {
    let home = tempfile::tempdir().unwrap();
    let model = put_model(home.path());
    // Nobody answers at the addresses in this list.
    let manifest = format!("{FIXTURE}/manifest.json");
    let said = |args: &[&str], manifest: &str| {
        let output = program(home.path(), args).env("SPACELINK_MEANING_MANIFEST", manifest).output().unwrap();
        (output.status.code(), text(&output.stdout), text(&output.stderr))
    };
    let ready = format!("\n  Search by meaning is ready. The model is in {}.\n\n", model.display());
    assert_eq!(said(&["--get-meaning"], &manifest), (Some(0), ready.clone(), String::new()));
    // With both, the first is done and no more.
    assert_eq!(said(&["--remove-meaning", "--get-meaning"], &manifest), (Some(0), ready, String::new()));
    assert!(model.exists());
    let off = "\n  Search by meaning is off. The model was deleted.\n\n".to_string();
    for _ in 0..2 {
        assert_eq!(said(&["--remove-meaning"], &manifest), (Some(0), off.clone(), String::new()));
        assert!(!model.exists());
    }

    let (code, out, error) = said(&["--get-meaning"], "nowhere.json");
    assert_eq!((code, out.as_str()), (Some(1), ""));
    assert!(error.starts_with("\n  ") && error.ends_with("\n\n"), "{error:?}");
    // It never got as far as being a server.
    assert!(!home.path().join("vault").exists() && !home.path().join(".spacelink").join("server.json").exists());
}

/// Starts the server and waits for the first line that says it is up.
#[cfg(unix)]
fn started(home: &Path, args: &[&str], line: &str) -> (Child, BufReader<std::process::ChildStdout>) {
    let mut child = program(home, args).spawn().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut said = String::new();
    while !said.contains(line) {
        said.clear();
        if out.read_line(&mut said).unwrap() == 0 {
            panic!("it ended before it was up: {:?}", child.wait());
        }
    }
    (child, out)
}

#[cfg(unix)]
fn signal(child: &Child, name: &str) {
    assert!(Command::new("kill").args([name, &child.id().to_string()]).status().unwrap().success());
}

#[cfg(unix)]
fn hang_up(child: &Child) {
    signal(child, "-HUP");
}

#[cfg(unix)]
#[test]
fn a_launched_server_stops_in_order_when_its_terminal_closes() {
    use std::os::unix::process::ExitStatusExt as _;
    let home = tempfile::tempdir().unwrap();
    let args = ["--vault", "Notes", "--port", "0", "--token", "a-token-for-the-tests-0123456789"];
    let runtime = home.path().join(".spacelink").join("runtime.json");

    let launched: Vec<&str> = args.iter().copied().chain(["--print-ready"]).collect();
    let (mut child, _out) = started(home.path(), &launched, "\"spacelink\":\"ready\"");
    let since = std::time::Instant::now();
    while !runtime.exists() {
        assert!(since.elapsed().as_secs() < 10, "runtime.json was never written");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    hang_up(&child);
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(!runtime.exists(), "it still names a server that is gone");

    // Without a launcher the signal keeps its usual meaning, or `nohup` would
    // have nothing to override.
    let (mut child, _out) = started(home.path(), &args, "http://");
    hang_up(&child);
    assert_eq!(child.wait().unwrap().signal(), Some(1));
}

/// Stops a launched server with `stops`, one after the other, while a save is
/// half-way there, then sends the rest. Returns what the device was answered.
#[cfg(unix)]
fn save_while_stopping(stops: &[&str]) -> String {
    use std::io::Read as _;
    use std::time::{Duration, Instant};
    let home = tempfile::tempdir().unwrap();
    let token = "a-token-for-the-tests-0123456789";
    let args = ["--vault", "Notes", "--port", "0", "--host", "127.0.0.1", "--token", token, "--print-ready"];
    let mut child = program(home.path(), &args).spawn().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut ready = String::new();
    out.read_line(&mut ready).unwrap();
    let ready: serde_json::Value = serde_json::from_str(&ready).unwrap();
    let port = ready["port"].as_u64().unwrap() as u16;
    let mut save = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    save.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let head = "PUT /api/file?path=Late.md HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nConnection: close";
    write!(save, "{head}\r\nAuthorization: Bearer {token}\r\nContent-Length: 4\r\n\r\n").unwrap();
    // The server waits for the body from here on.
    let mut said = [0u8; 25];
    save.read_exact(&mut said).unwrap();
    assert_eq!(&said, b"HTTP/1.1 100 Continue\r\n\r\n");
    for stop in stops {
        match *stop {
            "end of stdin" => drop(child.stdin.take()),
            name => signal(&child, name),
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let _ = save.write_all(b"late");
    let mut answer = Vec::new();
    let _ = save.read_to_end(&mut answer);
    // However it was stopped, it is gone within the two seconds it allows.
    let since = Instant::now();
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(since.elapsed() < Duration::from_secs(4), "it stayed for {:?}", since.elapsed());
    assert!(!home.path().join("Notes").join("Late.md").exists());
    text(&answer)
}

#[cfg(unix)]
#[test]
fn a_terminal_that_closes_does_not_cut_off_what_is_under_way() {
    // SIGHUP and the end of stdin come together, in either order; a launcher
    // that sends SIGTERM ends stdin as well when it goes itself.
    for stops in [&["-HUP", "end of stdin"], &["end of stdin", "-HUP"], &["-TERM", "end of stdin"], &["-HUP", "-HUP"]] {
        let answer = save_while_stopping(stops);
        assert!(answer.starts_with("HTTP/1.1 503 "), "{stops:?}: {answer:?}");
        assert!(answer.contains("The server is stopping."), "{stops:?}: {answer:?}");
    }
}

#[cfg(unix)]
#[test]
fn a_person_who_asks_twice_does_not_wait() {
    for stops in [&["-INT", "-INT"], &["-TERM", "-INT"]] {
        assert_eq!(save_while_stopping(stops), "", "{stops:?}");
    }
}

/// The files of the history below `vault` whose names start with `start`.
#[cfg(unix)]
fn history_files(vault: &Path, start: &str) -> Vec<String> {
    let files = fs::read_dir(vault.join(".spacelink").join("history"));
    let names = files.into_iter().flatten().map(|file| file.unwrap().file_name().into_string().unwrap());
    names.filter(|name| name.starts_with(start)).collect()
}

#[cfg(unix)]
#[test]
fn a_pc_has_one_name_in_the_history_and_a_server_that_stops_lets_go_of_it() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    let args = ["--vault", "Notes", "--port", "0", "--token", "a-token-for-the-tests-0123456789", "--print-ready"];
    let device = home.path().join(".spacelink").join("device");
    let mut names = Vec::new();
    for _ in 0..2 {
        let (mut child, _out) = started(home.path(), &args, "\"spacelink\":\"ready\"");
        let since = std::time::Instant::now();
        while history_files(&vault, "known.").is_empty() || history_files(&vault, "watch.").is_empty() {
            assert!(since.elapsed().as_secs() < 10, "the folder was never looked through");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        signal(&child, "-TERM");
        assert_eq!(child.wait().unwrap().code(), Some(0));
        let name = fs::read_to_string(&device).unwrap();
        assert_eq!(history_files(&vault, "known."), [format!("known.{}.json", name.trim_end())]);
        assert_eq!(history_files(&vault, "watch."), Vec::<String>::new(), "it still holds the lock");
        names.push(name);
    }
    assert_eq!(names[0], names[1]);

    // Without a file of accounts nothing is written in the home folder.
    let bare = tempfile::tempdir().unwrap();
    let args: Vec<&str> = args.into_iter().chain(["--accounts", ""]).collect();
    let (mut child, _out) = started(bare.path(), &args, "\"spacelink\":\"ready\"");
    signal(&child, "-TERM");
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(!bare.path().join(".spacelink").join("device").exists());
}

#[cfg(unix)]
#[test]
fn a_note_is_found_by_its_meaning_as_soon_as_it_is_saved() {
    use std::io::Read as _;
    let home = tempfile::tempdir().unwrap();
    put_model(home.path());
    let token = "a-token-for-the-tests-0123456789";
    let args = ["--vault", "Notes", "--port", "0", "--host", "127.0.0.1", "--token", token, "--print-ready"];
    let mut child = program(home.path(), &args)
        .env("SPACELINK_MEANING_MANIFEST", format!("{FIXTURE}/manifest.json"))
        .spawn()
        .unwrap();
    let mut ready = String::new();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    out.read_line(&mut ready).unwrap();
    let ready: serde_json::Value = serde_json::from_str(&ready).unwrap();
    let port = ready["port"].as_u64().unwrap() as u16;
    let ask = |line: &str, body: &str| -> serde_json::Value {
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(std::time::Duration::from_secs(30))).unwrap();
        let head = format!("{line} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAuthorization: Bearer {token}");
        write!(stream, "{head}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.starts_with("HTTP/1.1 200 "), "{line}: {answer}");
        serde_json::from_str(answer.split_once("\r\n\r\n").unwrap().1).unwrap()
    };
    let found = || {
        let answer = ask("GET /api/meaning/search?q=mobil", "");
        assert_eq!(answer["complete"], true, "{answer}");
        let hits = answer["hits"].as_array().unwrap().iter();
        hits.map(|hit| hit["path"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    assert_eq!(found(), Vec::<String>::new());
    // Each well within the time after which the folder is looked at anyway.
    let since = std::time::Instant::now();
    ask("PUT /api/file?path=a.md", "Mobil");
    assert_eq!(found(), ["a.md"]);
    ask("POST /api/rename", r#"{"from":"a.md","to":"b.md"}"#);
    assert_eq!(found(), ["b.md"]);
    ask("DELETE /api/file?path=b.md", "");
    assert_eq!(found(), Vec::<String>::new());
    let took = since.elapsed();
    signal(&child, "-TERM");
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(took.as_millis() < 2_000, "too slow to tell: {took:?}");
}
