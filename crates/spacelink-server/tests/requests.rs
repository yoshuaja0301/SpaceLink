//! Requests as a device sends them, over a socket of their own: what happens
//! when something changes while one is open, or when the device goes away.

#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use spacelink_server::access::{Access, Rule};
use spacelink_server::common::util::now_ms;
use spacelink_server::keys::Keys;
use spacelink_server::{HistoryOptions, RunningServer, ServerConfig, WatchMode, accounts, start};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const TOKEN: &str = "a-static-token-that-is-long-enough-to-pass";
const EMAIL: &str = "me@example.com";
const PASSWORD: &str = "correct horse battery";
/// How long nothing may come before it is taken for a failure. Far more than a
/// machine that has a lot else to do needs.
const LONG: Duration = Duration::from_secs(60);

/// A server with one account on a folder of its own, signed in on one device.
struct World {
    home: tempfile::TempDir,
    server: RunningServer,
    session: String,
}

impl World {
    async fn new() -> World {
        World::with(None).await
    }

    /// `meaning_dir`: where in its home the language model lives.
    async fn with(meaning_dir: Option<&str>) -> World {
        let home = tempfile::tempdir().unwrap();
        let vault = home.path().join("Notes");
        fs::create_dir(&vault).unwrap();
        fs::write(vault.join("Home.md"), "# Home\n").unwrap();
        let file = home.path().join("accounts.json");
        let account = accounts::add_account(&file, EMAIL, PASSWORD, &vault).await.unwrap();
        let session = accounts::create_session(&file, &account, "a device", now_ms()).await.unwrap().unwrap().token;
        let server = start(ServerConfig {
            vault: home.path().join("Primary"),
            token: TOKEN.into(),
            accounts_file: Some(file),
            dist_dir: home.path().join("no-dist"),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
            keys_file: Some(home.path().join("keys.json")),
            device: None,
            history: HistoryOptions::default(),
            record_outside: true,
            meaning_dir: meaning_dir.map(|name| home.path().join(name)),
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        })
        .await
        .unwrap();
        World { home, server, session }
    }

    fn accounts(&self) -> PathBuf {
        self.home.path().join("accounts.json")
    }

    fn vault(&self) -> PathBuf {
        self.home.path().join("Notes")
    }

    /// Points the account at a new folder with a note of its own in it.
    async fn move_account(&self) -> PathBuf {
        let folder = self.home.path().join("Moved");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("Home.md"), "# Moved\n").unwrap();
        accounts::set_vault(&self.accounts(), EMAIL, &folder).await.unwrap();
        folder
    }

    /// A connection on which `head` (the request line and any headers of its
    /// own) has been sent for the signed-in device.
    async fn send(&self, head: &str) -> TcpStream {
        self.send_as(&self.session, head).await
    }

    async fn send_as(&self, session: &str, head: &str) -> TcpStream {
        let mut stream = TcpStream::connect(self.server.local_addr()).await.unwrap();
        let (line, own) = head.split_once('\n').unwrap_or((head, ""));
        let mut text = format!("{line} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {session}\r\n");
        for header in own.lines() {
            text.push_str(&format!("{header}\r\n"));
        }
        text.push_str("\r\n");
        stream.write_all(text.as_bytes()).await.unwrap();
        stream
    }

    /// The answer to a request without a body.
    async fn ask(&self, line: &str) -> String {
        rest(self.send(&format!("{line}\nConnection: close")).await).await
    }

    /// Everything may be changed but `Private`, which may be as much as `level`.
    async fn keep_private(&self, level: Access) {
        let rule = Rule { folder: "Private".into(), access: level };
        accounts::set_access(&self.accounts(), EMAIL, &[rule]).await.unwrap().unwrap();
    }

    async fn sign_out_everywhere(&self) {
        accounts::set_password(&self.accounts(), EMAIL, "another password now").await.unwrap();
    }
}

/// Everything the server still sends, up to the end of the connection. However
/// long that takes, as long as something comes.
async fn rest(mut stream: TcpStream) -> String {
    let mut all = Vec::new();
    loop {
        let read = tokio::time::timeout(LONG, stream.read_buf(&mut all)).await.expect("the connection stayed open");
        // A connection broken off may end in a reset, which says the same.
        if !read.is_ok_and(|read| read > 0) {
            return String::from_utf8_lossy(&all).into_owned();
        }
    }
}

/// Reads until `text` has come.
async fn until(stream: &mut TcpStream, text: &str) -> String {
    let mut all = Vec::new();
    let mut chunk = [0u8; 4096];
    while !String::from_utf8_lossy(&all).contains(text) {
        let read = tokio::time::timeout(LONG, stream.read(&mut chunk)).await.expect("nothing more came").unwrap();
        assert_ne!(read, 0, "closed before {text:?}: {}", String::from_utf8_lossy(&all));
        all.extend_from_slice(&chunk[..read]);
    }
    String::from_utf8_lossy(&all).into_owned()
}

/// A change whose body the server is waiting for: past the look at the
/// credential, which is what the 100 says.
async fn waiting_for_body(world: &World, line: &str, length: usize) -> TcpStream {
    waiting_for_body_of(world, &world.session, line, length).await
}

async fn waiting_for_body_of(world: &World, session: &str, line: &str, length: usize) -> TcpStream {
    let head = format!("{line}\nConnection: close\nExpect: 100-continue\nContent-Length: {length}");
    let mut stream = world.send_as(session, &head).await;
    until(&mut stream, "100 Continue\r\n\r\n").await;
    stream
}

/// The answer to a change whose account leads to another folder by now.
fn assert_folder_changed(answer: &str) {
    assert!(answer.starts_with("HTTP/1.1 503 "), "{answer}");
    let sentence = r#"{"error":"This account's folder has just changed. Try again in a moment."}"#;
    assert!(answer.ends_with(sentence), "{answer}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_whose_device_was_signed_out_while_its_body_arrived_is_refused() {
    let world = World::new().await;
    let body = r#"{"from":"Home.md","to":"Gone.md"}"#;
    let mut save = waiting_for_body(&world, "PUT /api/file?path=Home.md", 8).await;
    let mut rename = waiting_for_body(&world, "POST /api/rename", body.len()).await;
    save.write_all(b"# Ho").await.unwrap();
    world.sign_out_everywhere().await;
    save.write_all(b"me 2").await.unwrap();
    rename.write_all(body.as_bytes()).await.unwrap();
    for stream in [save, rename] {
        let answer = rest(stream).await;
        assert!(answer.starts_with("HTTP/1.1 401 "), "{answer}");
        assert!(answer.ends_with(r#"{"error":"A valid access token is required."}"#), "{answer}");
    }
    assert_eq!(fs::read_to_string(world.vault().join("Home.md")).unwrap(), "# Home\n");
    assert!(!world.vault().join("Gone.md").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_whose_account_was_given_another_folder_while_its_body_arrived_is_refused() {
    let world = World::new().await;
    let body = r#"{"from":"Home.md","to":"Gone.md"}"#;
    let mut save = waiting_for_body(&world, "PUT /api/file?path=Home.md", 8).await;
    let mut rename = waiting_for_body(&world, "POST /api/rename", body.len()).await;
    save.write_all(b"# Ho").await.unwrap();
    let moved = world.move_account().await;
    save.write_all(b"me 2").await.unwrap();
    rename.write_all(body.as_bytes()).await.unwrap();
    for stream in [save, rename] {
        assert_folder_changed(&rest(stream).await);
    }
    for (folder, text) in [(world.vault(), "# Home\n"), (moved.clone(), "# Moved\n")] {
        assert_eq!(fs::read_to_string(folder.join("Home.md")).unwrap(), text);
        assert!(!folder.join("Gone.md").exists());
    }
    // The next try, on the same sign-in, reaches the folder it has now.
    let mut again = waiting_for_body(&world, "PUT /api/file?path=Home.md", 8).await;
    again.write_all(b"# Home 2").await.unwrap();
    let answer = rest(again).await;
    assert!(answer.starts_with("HTTP/1.1 200 "), "{answer}");
    assert_eq!(fs::read_to_string(moved.join("Home.md")).unwrap(), "# Home 2");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_save_does_not_follow_somebody_elses_link_into_their_new_folder() {
    let world = World::new().await;
    // Another account whose path is a link to this one's folder. It comes
    // first, so the two share a context known by the link.
    let (link, other) = (world.home.path().join("Link"), world.home.path().join("Other"));
    std::os::unix::fs::symlink(world.vault(), &link).unwrap();
    fs::create_dir(&other).unwrap();
    fs::write(other.join("Home.md"), "# Private\n").unwrap();
    let theirs = accounts::add_account(&world.accounts(), "you@example.com", PASSWORD, &link).await.unwrap();
    let session = accounts::create_session(&world.accounts(), &theirs, "a device", now_ms()).await.unwrap().unwrap();
    let listing = rest(world.send_as(&session.token, "GET /api/files\nConnection: close").await).await;
    assert!(listing.starts_with("HTTP/1.1 200 "), "{listing}");

    let mut save = waiting_for_body(&world, "PUT /api/file?path=Home.md", 8).await;
    let mut new = waiting_for_body(&world, "PUT /api/file?path=New.md", 8).await;
    fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(&other, &link).unwrap();
    for stream in [&mut save, &mut new] {
        stream.write_all(b"# Mine 2").await.unwrap();
    }
    for stream in [save, new] {
        assert_folder_changed(&rest(stream).await);
    }
    assert_eq!(fs::read_to_string(other.join("Home.md")).unwrap(), "# Private\n");
    assert_eq!(fs::read_to_string(world.vault().join("Home.md")).unwrap(), "# Home\n");
    assert!(!other.join("New.md").exists() && !world.vault().join("New.md").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_is_a_500_when_nobody_can_tell_whether_its_device_is_still_signed_in() {
    let world = World::new().await;
    let mut save = waiting_for_body(&world, "PUT /api/file?path=Home.md", 5).await;
    fs::write(world.accounts(), "{").unwrap();
    save.write_all(b"after").await.unwrap();
    let answer = rest(save).await;
    assert!(answer.starts_with("HTTP/1.1 500 "), "{answer}");
    assert!(answer.ends_with(r#"{"error":"Something went wrong."}"#), "{answer}");
    assert_eq!(fs::read_to_string(world.vault().join("Home.md")).unwrap(), "# Home\n");
}

/// More than the server and the system buffer for a client that does not read.
fn fill(vault: &Path) {
    let text = "x".repeat(1024 * 1024);
    for note in 0..48 {
        fs::write(vault.join(format!("Big {note:02}.md")), &text).unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bundle_is_broken_off_once_its_device_is_signed_out() {
    let world = World::new().await;
    let stalled = stalled_bundle(&world).await;
    world.sign_out_everywhere().await;
    assert_broken_off(stalled).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bundle_is_broken_off_once_its_account_has_another_folder() {
    let world = World::new().await;
    let begun = begun_bundle(&world).await;
    world.move_account().await;
    // From here on the caller is asked about at the next line, even if the
    // server never had to wait for the device.
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_broken_off(begun).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bundle_is_broken_off_once_its_rules_are_others() {
    let world = World::new().await;
    let begun = begun_bundle(&world).await;
    world.keep_private(Access::None).await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_broken_off(begun).await;
}

/// A bundle of which a device has read no more than how its first note begins.
async fn begun_bundle(world: &World) -> TcpStream {
    fill(&world.vault());
    let mut begun = world.send("GET /api/bundle\nConnection: close").await;
    until(&mut begun, "\"type\":\"note\"").await;
    begun
}

/// One the server has to wait with, since the device stopped reading. It does by
/// the time another device, which came later, has been handed all of it: that is
/// twice as much as is sent to one that does not read.
async fn stalled_bundle(world: &World) -> TcpStream {
    let stalled = begun_bundle(world).await;
    assert!(world.ask("GET /api/bundle").await.contains(BUNDLE_END));
    stalled
}

/// What a bundle ends with that was not broken off.
const BUNDLE_END: &str = "{\"type\":\"end\"}\n";

async fn assert_broken_off(bundle: TcpStream) {
    let answer = rest(bundle).await;
    assert!(!answer.contains(BUNDLE_END), "the whole vault was handed over");
    // Not ended either, or a device could take it for the whole vault.
    assert!(!answer.ends_with("0\r\n\r\n"), "the answer ended as if complete");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bundle_goes_on_while_its_device_is_signed_in_or_nobody_can_tell() {
    for unreadable in [false, true] {
        let world = World::new().await;
        let stalled = stalled_bundle(&world).await;
        if unreadable {
            fs::write(world.accounts(), "{").unwrap();
        }
        let answer = rest(stalled).await;
        assert!(answer.contains(BUNDLE_END), "broken off, unreadable: {unreadable}");
        assert!(answer.ends_with("0\r\n\r\n"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_save_is_announced_although_its_device_has_gone() {
    let world = World::new().await;
    let mut stream = world.send("GET /api/events").await;
    until(&mut stream, "event: ping").await;
    let names: Vec<String> = (0..40).map(|n| format!("Note{n:02}.md")).collect();
    for name in &names {
        let head = format!("PUT /api/file?path={name}\nX-SpaceLink-Client: phone\nContent-Length: 5");
        let mut save = world.send(&head).await;
        save.write_all(b"saved").await.unwrap();
        // The tab is closed, or the phone locked, before the answer.
        drop(save);
    }
    let mut heard = String::new();
    let mut chunk = [0u8; 4096];
    let said = |name: &String, heard: &str| {
        heard.lines().any(|line| line.contains(&format!("\"{name}\"")) && line.contains("\"origin\":\"phone\""))
    };
    while !names.iter().all(|name| said(name, &heard)) {
        match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk)).await {
            Ok(Ok(read)) if read > 0 => heard.push_str(&String::from_utf8_lossy(&chunk[..read])),
            _ => break,
        }
    }
    let quiet: Vec<_> = names.iter().filter(|name| !said(name, &heard)).collect();
    assert!(quiet.is_empty(), "nobody was told about {quiet:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn half_a_save_writes_nothing_when_its_device_goes() {
    let world = World::new().await;
    let mut save = waiting_for_body(&world, "PUT /api/file?path=Home.md", 4000).await;
    save.write_all(b"half of ").await.unwrap();
    drop(save);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(fs::read_to_string(world.vault().join("Home.md")).unwrap(), "# Home\n");
    assert!(world.ask("GET /api/file?path=Home.md").await.ends_with("# Home\n"));
}

/// The lock on the accounts file, held by "another program" until it is dropped.
struct Held(fs::File, PathBuf);

impl Held {
    fn on(file: &Path) -> Held {
        let lock = file.with_file_name("accounts.json.lock");
        Held(fs::File::create_new(&lock).unwrap(), lock)
    }

    /// Dated now, or the server would take it for one whose program is gone.
    fn renew(&self) {
        self.0.set_modified(SystemTime::now()).unwrap();
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.1);
    }
}

/// A sign-in whose password has been found right, and which waits for the lock.
async fn signing_in(world: &World, held: &Held) -> TcpStream {
    // Wrong passwords from most of an hour ago keep nobody out any more, but they
    // are remembered, and asking as if it were still then shows it. A right
    // password is what makes the server forget them.
    let then = now_ms() - 50 * 60_000;
    let is_remembered = || world.server.state().sign_in.admit(EMAIL, "another address", then).is_err();
    while !is_remembered() {}
    let body = format!(r#"{{"email":"{EMAIL}","password":"{PASSWORD}","device":"a late one"}}"#);
    let head = format!("POST /api/auth/login\nConnection: close\nContent-Length: {}", body.len());
    let mut stream = world.send(&head).await;
    stream.write_all(body.as_bytes()).await.unwrap();
    let since = Instant::now();
    while is_remembered() {
        assert!(since.elapsed() < LONG, "the password was never found right");
        held.renew();
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    stream
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sign_in_that_overlaps_a_password_change_is_refused() {
    let world = World::new().await;
    let held = Held::on(&world.accounts());
    let login = signing_in(&world, &held).await;
    // What `--set-password` writes, by a program that has the lock.
    let text = fs::read_to_string(world.accounts()).unwrap();
    let mut store: serde_json::Value = serde_json::from_str(&text).unwrap();
    store["accounts"][0]["hash"] = "AAAA".into();
    store["sessions"] = serde_json::json!([]);
    fs::write(world.accounts(), store.to_string()).unwrap();
    drop(held);
    let answer = rest(login).await;
    assert!(answer.starts_with("HTTP/1.1 401 "), "{answer}");
    assert!(answer.ends_with(r#"{"error":"That email and password do not match an account."}"#), "{answer}");
    assert!(!fs::read_to_string(world.accounts()).unwrap().contains("a late one"));
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_waits_for_work_whose_device_has_gone() {
    let world = World::new().await;
    // One with nothing to do, which is closed at once when the server stops.
    let mut idle = world.send("GET /api/vault").await;
    until(&mut idle, "\r\n\r\n").await;
    let held = Held::on(&world.accounts());
    drop(signing_in(&world, &held).await);
    let release = tokio::spawn(async move {
        rest(idle).await;
        drop(held);
    });
    world.server.shutdown().await;
    assert!(fs::read_to_string(world.accounts()).unwrap().contains("a late one"), "cut off half-way");
    release.await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_vault_is_said_to_be_there_only_while_it_is() {
    let world = World::new().await;
    assert!(world.ask("GET /api/vault").await.starts_with("HTTP/1.1 200 "));
    fs::rename(world.vault(), world.home.path().join("Away")).unwrap();
    let answer = world.ask("GET /api/vault").await;
    assert!(answer.starts_with("HTTP/1.1 503 "), "{answer}");
    let listing = world.ask("GET /api/files").await;
    assert_eq!(answer.rsplit("\r\n").next(), listing.rsplit("\r\n").next());
    fs::rename(world.home.path().join("Away"), world.vault()).unwrap();
    assert!(world.ask("GET /api/vault").await.starts_with("HTTP/1.1 200 "));
}

/// A request with a body, and its answer.
async fn send_with(world: &World, head: &str, body: &str) -> String {
    let mut stream = world.send(&format!("{head}\nConnection: close\nContent-Length: {}", body.len())).await;
    stream.write_all(body.as_bytes()).await.unwrap();
    rest(stream).await
}

/// The JSON an answer ends with.
fn json(answer: &str) -> serde_json::Value {
    serde_json::from_str(answer.split_once("\r\n\r\n").unwrap().1).unwrap_or_else(|_| panic!("no JSON: {answer}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_is_told_and_listed_with_who_made_it() {
    let world = World::new().await;
    let mut stream = world.send("GET /api/events").await;
    until(&mut stream, "event: ping").await;
    let about = json(&world.ask("GET /api/vault").await);
    assert_eq!(about["features"], serde_json::json!(["history", "proposals", "access", "meaning"]));
    let you = &about["you"];
    assert_eq!((&you["kind"], &you["name"], &you["via"]), (&"person".into(), &EMAIL.into(), &"account".into()));
    assert_eq!(about["history"], serde_json::json!({ "working": true, "days": 90 }));

    let as_ai = "X-SpaceLink-Actor: helper\nX-SpaceLink-Actor-Name: My%20Helper\nX-SpaceLink-Session: s1";
    let saved = send_with(&world, &format!("PUT /api/file?path=Home.md\n{as_ai}"), "changed").await;
    assert!(saved.starts_with("HTTP/1.1 200 "), "{saved}");
    let heard = until(&mut stream, "\"via\":\"app\"}}\n\n").await;
    let entry = heard.split_once("event: history\ndata: ").unwrap().1.lines().next().unwrap();
    let entry: serde_json::Value = serde_json::from_str(entry).unwrap();
    // After the announcement, which is all an older app knows of.
    assert!(heard.find("{\"type\":\"upsert\"").is_some_and(|at| at < heard.find("event: history").unwrap()), "{heard}");
    let maker = serde_json::json!({ "kind": "ai", "id": "helper", "name": "My Helper", "via": "app" });
    assert_eq!((&entry["action"], &entry["path"], &entry["actor"]), (&"edit".into(), &"Home.md".into(), &maker));

    let page = json(&world.ask("GET /api/history?path=Home.md").await);
    assert_eq!(page["entries"].as_array().unwrap().len(), 1, "{page}");
    assert_eq!((&page["entries"][0]["id"], &page["next"]), (&entry["id"], &serde_json::Value::Null));
    assert_eq!(page["entries"][0]["session"], "s1");
    let id = entry["id"].as_str().unwrap();
    let before = world.ask(&format!("GET /api/history/text?id={id}&side=before")).await;
    assert!(before.ends_with("\r\n\r\n# Home\n"), "{before}");
    let after = world.ask(&format!("GET /api/history/text?id={id}&side=after")).await;
    assert!(after.ends_with("\r\n\r\nchanged"), "{after}");
    let none = world.ask("GET /api/history/text?id=0mk3x9r00-11ffab09&side=after").await;
    assert!(none.starts_with("HTTP/1.1 404 "), "{none}");

    let forget = |head: &str| format!("POST /api/history/forget{head}");
    let refused = send_with(&world, &forget(&format!("\n{as_ai}")), r#"{"path":"Home.md"}"#).await;
    assert!(refused.starts_with("HTTP/1.1 403 "), "{refused}");
    assert_eq!(json(&refused)["error"], "Only a person can erase history.");
    let forgotten = send_with(&world, &forget(""), r#"{"path":"Home.md"}"#).await;
    assert_eq!(json(&forgotten), serde_json::json!({ "path": "Home.md", "forgotten": 1 }));
    assert_eq!(json(&world.ask("GET /api/history").await)["entries"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_right_taken_away_while_a_body_arrives_counts() {
    let world = World::new().await;
    fs::create_dir(world.vault().join("Private")).unwrap();
    fs::write(world.vault().join("Private/A.md"), "one").unwrap();
    let body = r#"{"from":"Home.md","to":"Private/Gone.md"}"#;
    let mut save = waiting_for_body(&world, "PUT /api/file?path=Private/A.md", 3).await;
    let mut rename = waiting_for_body(&world, "POST /api/rename", body.len()).await;
    world.keep_private(Access::Read).await;
    save.write_all(b"two").await.unwrap();
    rename.write_all(body.as_bytes()).await.unwrap();
    for (stream, named) in [(save, "Private/A.md"), (rename, "Private/Gone.md")] {
        let answer = rest(stream).await;
        assert!(answer.starts_with("HTTP/1.1 403 "), "{answer}");
        assert_eq!(json(&answer)["error"], format!("You are not allowed to change \"{named}\"."));
    }
    assert_eq!(fs::read_to_string(world.vault().join("Private/A.md")).unwrap(), "one");
    assert!(world.vault().join("Home.md").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_that_is_not_allowed_is_refused_before_its_body_is_sent() {
    let world = World::new().await;
    world.keep_private(Access::None).await;
    // A gigabyte, of which nothing is ever sent.
    let head = "PUT /api/file?path=Private/A.md\nExpect: 100-continue\nContent-Length: 1000000000";
    let answer = rest(world.send(head).await).await;
    assert!(answer.starts_with("HTTP/1.1 403 "), "{answer}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stream_ends_once_its_rules_are_others_and_only_then() {
    let world = World::new().await;
    let mut other = {
        let account =
            accounts::add_account(&world.accounts(), "you@example.com", PASSWORD, &world.vault()).await.unwrap();
        let theirs =
            accounts::create_session(&world.accounts(), &account, "a device", now_ms()).await.unwrap().unwrap();
        world.send_as(&theirs.token, "GET /api/events").await
    };
    until(&mut other, "event: ping").await;
    let mut stream = world.send("GET /api/events").await;
    until(&mut stream, "event: ping").await;
    world.keep_private(Access::None).await;
    // Up to the end. It is pinged until then, so that something always comes.
    tokio::time::timeout(LONG, rest(stream)).await.expect("the stream went on");
    let kept = tokio::time::timeout(Duration::from_secs(6), other.read_to_end(&mut Vec::new())).await;
    assert!(kept.is_err(), "somebody else's stream was ended");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_is_held_to_its_own_rules_and_to_those_of_who_uses_it() {
    let world = World::new().await;
    for folder in ["Private", "Work"] {
        fs::create_dir(world.vault().join(folder)).unwrap();
        fs::write(world.vault().join(folder).join("A.md"), "one").unwrap();
    }
    world.keep_private(Access::None).await;
    let keys = Keys::new(Some(world.home.path().join("keys.json")));
    let rules = [("", Access::Read), ("Work", Access::None), ("Private", Access::Write)];
    let rules = rules.map(|(folder, access)| Rule { folder: folder.into(), access });
    keys.set_app("codex", "ChatGPT Codex", &rules).await.unwrap();

    let as_app = "X-SpaceLink-Actor: codex";
    let paths = async |head: &str| {
        let answer = json(&world.ask(head).await);
        let files = answer["files"].as_array().unwrap().iter();
        files.map(|file| file["path"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    assert_eq!(paths("GET /api/files").await, ["Home.md", "Work/A.md"]);
    assert_eq!(paths(&format!("GET /api/files\n{as_app}")).await, ["Home.md"]);
    let about = json(&world.ask(&format!("GET /api/vault\n{as_app}")).await);
    // Not a word of what is hidden, by either list.
    assert_eq!(about["access"], serde_json::json!([{ "folder": "", "access": "read" }]));
    assert_eq!(about["writable"], false);
    for path in ["Home.md", "Work/A.md", "Private/A.md", "Private/None.md"] {
        let refused = send_with(&world, &format!("PUT /api/file?path={path}\n{as_app}"), "two").await;
        assert!(refused.starts_with("HTTP/1.1 403 "), "{refused}");
        assert_eq!(json(&refused)["error"], format!("You are not allowed to change \"{path}\"."));
    }
    for path in ["Work/A.md", "Private/A.md", "Private/None.md"] {
        let answer = world.ask(&format!("GET /api/file?path={path}\n{as_app}")).await;
        assert!(answer.starts_with("HTTP/1.1 404 "), "{answer}");
        assert_eq!(json(&answer)["error"], format!("\"{path}\" is not in the vault."));
    }

    // Rules nobody can read are never none.
    fs::write(world.home.path().join("keys.json"), "").unwrap();
    let unread = world.ask(&format!("GET /api/files\n{as_app}")).await;
    assert!(unread.starts_with("HTTP/1.1 500 "), "{unread}");
    let told =
        "The keys and rules of this server could not be read. Whoever looks after it can see why with --list-keys.";
    assert_eq!(json(&unread)["error"], told);
    assert_eq!(paths("GET /api/files").await, ["Home.md", "Work/A.md"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ai_suggests_and_a_person_decides() {
    let world = World::new().await;
    let keys = Keys::new(Some(world.home.path().join("keys.json")));
    let rules = [Rule { folder: String::new(), access: Access::Propose }];
    keys.set_app("codex", "ChatGPT Codex", &rules).await.unwrap();
    let as_app = "X-SpaceLink-Actor: codex\nX-SpaceLink-Session: s1";
    let mut stream = world.send("GET /api/events").await;
    until(&mut stream, "event: ping").await;

    let put = format!("PUT /api/file?path=Home.md\n{as_app}");
    let answer = send_with(&world, &put, "better").await;
    assert!(answer.starts_with("HTTP/1.1 423 "), "{answer}");
    let said = json(&answer);
    let id = said["proposal"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        said,
        serde_json::json!({
            "error": "\"Home.md\" was not changed. The change is waiting for the user's approval.",
            "proposal": { "id": id, "action": "edit", "path": "Home.md" }
        })
    );
    assert_eq!(json(&send_with(&world, &put, "better").await)["proposal"]["id"], id.as_str());
    let home = world.vault().join("Home.md");
    assert_eq!(fs::read_to_string(&home).unwrap(), "# Home\n");
    let heard = until(&mut stream, "\"state\":\"waiting\"}\n\n").await;
    assert!(
        heard.contains(&format!("data: {{\"id\":\"{id}\",\"path\":\"Home.md\",\"state\":\"waiting\"}}\n\n")),
        "{heard}"
    );

    let page = json(&world.ask("GET /api/proposals?state=waiting").await);
    assert_eq!((&page["waiting"], &page["next"]), (&1.into(), &serde_json::Value::Null));
    assert_eq!((&page["proposals"][0]["id"], &page["proposals"][0]["session"]), (&id.as_str().into(), &"s1".into()));
    let theirs = json(&world.ask("GET /api/proposals\nX-SpaceLink-Actor: other").await);
    assert_eq!(theirs, serde_json::json!({ "proposals": [], "next": null, "waiting": 0 }));

    // Ten who accept it at once: one change.
    let accept = format!("PUT /api/file?path=Home.md\nX-SpaceLink-Proposal: {id}");
    let texts: Vec<String> = (0..10).map(|number| format!("better {number}")).collect();
    let answers = at_once(&world, &accept, &texts).await;
    assert_eq!(answers.iter().filter(|answer| answer.starts_with("HTTP/1.1 200 ")).count(), 1, "{answers:?}");
    let late = answers.iter().filter(|answer| answer.contains("That suggestion was already accepted.")).count();
    assert_eq!(late, 9, "{answers:?}");
    assert!(until(&mut stream, "\"state\":\"settled\"").await.contains(&id));
    let entries = json(&world.ask("GET /api/history").await)["entries"].clone();
    assert_eq!(entries.as_array().unwrap().len(), 1, "{entries}");
    let entry = &entries[0];
    assert_eq!((&entry["proposal"], &entry["edited"]), (&id.as_str().into(), &true.into()));
    assert_eq!((&entry["actor"]["id"], &entry["approvedBy"]["name"]), (&"codex".into(), &EMAIL.into()));

    // One that is turned down, and what a list says of both.
    let removed = json(&world.ask(&format!("DELETE /api/file?path=Home.md\n{as_app}")).await)["proposal"]["id"].clone();
    let settle = |result: &str| serde_json::json!({ "id": removed, "result": result, "reason": " No. " }).to_string();
    let refused = send_with(&world, &format!("POST /api/proposals/settle\n{as_app}"), &settle("rejected")).await;
    assert_eq!(json(&refused)["error"], "Only a person can decide on a suggestion.");
    let refused = send_with(&world, "POST /api/proposals/settle", &settle("withdrawn")).await;
    assert_eq!(json(&refused)["error"], "Only the AI that made a suggestion can take it back.");
    let done = send_with(&world, "POST /api/proposals/settle", &settle("rejected")).await;
    assert_eq!(json(&done), serde_json::json!({ "id": removed, "state": "settled", "result": "rejected" }));
    let told = json(&world.ask(&format!("GET /api/proposals?state=settled&limit=1\n{as_app}")).await);
    assert_eq!((&told["proposals"][0]["reason"], &told["next"]), (&"No.".into(), &removed));
    assert!(home.exists());
    let text = world.ask(&format!("GET /api/proposals/text?id={id}&side=base\n{as_app}")).await;
    assert!(text.ends_with("\r\n\r\n# Home\n"), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_says_why_and_for_which_task() {
    let world = World::new().await;
    fs::create_dir(world.vault().join("Private")).unwrap();
    let entries = async |head: &str| json(&world.ask(head).await)["entries"].clone();
    let newest = async |head: &str| entries(head).await[0].clone();
    let because = "X-SpaceLink-Why: Caf%C3%A9%0Aclosed\nX-SpaceLink-Task: Private%5CT.md";

    // A person's, as well as an AI's.
    let saved = send_with(&world, &format!("PUT /api/file?path=Home.md\n{because}"), "one").await;
    assert!(saved.starts_with("HTTP/1.1 200 "), "{saved}");
    let entry = newest("GET /api/history").await;
    assert_eq!((&entry["why"], &entry["task"]), (&"Caf\u{e9} closed".into(), &"Private/T.md".into()));
    // A name no note can have is left out, and the change is made.
    let odd = "X-SpaceLink-Actor: codex\nX-SpaceLink-Why: fine\nX-SpaceLink-Task: ..%2FT.md";
    let saved = send_with(&world, &format!("PUT /api/file?path=Home.md\n{odd}"), "two").await;
    assert!(saved.starts_with("HTTP/1.1 200 "), "{saved}");
    let entry = newest("GET /api/history").await;
    assert_eq!((&entry["why"], entry.get("task")), (&"fine".into(), None));
    // Whoever may not read the task hears that there is a reason, and not its name.
    world.keep_private(Access::None).await;
    let entry = entries("GET /api/history").await[1].clone();
    assert_eq!((&entry["why"], entry.get("task")), (&"Caf\u{e9} closed".into(), None));

    // A suggestion keeps both, and gives them to the change it becomes.
    let keys = Keys::new(Some(world.home.path().join("keys.json")));
    let rules = [Rule { folder: String::new(), access: Access::Propose }];
    keys.set_app("codex", "ChatGPT Codex", &rules).await.unwrap();
    let put = format!("PUT /api/file?path=Home.md\nX-SpaceLink-Actor: codex\n{because}");
    let asked = send_with(&world, &put, "three").await;
    assert!(asked.starts_with("HTTP/1.1 423 "), "{asked}");
    let id = json(&asked)["proposal"]["id"].as_str().unwrap().to_string();
    let theirs = json(&world.ask("GET /api/proposals\nX-SpaceLink-Actor: codex").await)["proposals"][0].clone();
    assert_eq!((&theirs["why"], theirs.get("task")), (&"Caf\u{e9} closed".into(), None));
    world.keep_private(Access::Read).await;
    let told = json(&world.ask("GET /api/proposals").await)["proposals"][0].clone();
    assert_eq!((&told["why"], &told["task"]), (&"Caf\u{e9} closed".into(), &"Private/T.md".into()));
    let other = "X-SpaceLink-Why: mine\nX-SpaceLink-Task: Mine.md";
    let accept = format!("PUT /api/file?path=Home.md\nX-SpaceLink-Proposal: {id}\n{other}");
    let accepted = send_with(&world, &accept, "three").await;
    assert!(accepted.starts_with("HTTP/1.1 200 "), "{accepted}");
    let entry = newest("GET /api/history").await;
    assert_eq!(
        (&entry["proposal"], &entry["why"], &entry["task"]),
        (&id.as_str().into(), &"Caf\u{e9} closed".into(), &"Private/T.md".into())
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_whoever_has_the_notes_hears_of_an_older_program() {
    let world = World::new().await;
    let history = async |head: &str| json(&world.ask(head).await)["history"].clone();
    let working = serde_json::json!({ "working": true, "days": 90 });
    assert_eq!(history("GET /api/vault").await, working);
    let known = world.vault().join(".spacelink/history/known.0a0b0c0d.json");
    fs::write(&known, r#"{"v":1,"time":1,"files":{}}"#).unwrap();
    let older = serde_json::json!({ "working": true, "days": 90, "older": true });
    assert_eq!(history("GET /api/vault").await, older);
    assert_eq!(history("GET /api/vault\nX-SpaceLink-Actor: codex").await, working);
    world.keep_private(Access::Read).await;
    assert_eq!(history("GET /api/vault").await, working);
}

/// The same request with each of these bodies, all at once.
async fn at_once(world: &World, head: &str, bodies: &[String]) -> Vec<String> {
    let mut streams = Vec::new();
    for body in bodies {
        streams.push(waiting_for_body(world, head, body.len()).await);
    }
    for (stream, body) in streams.iter_mut().zip(bodies) {
        stream.write_all(body.as_bytes()).await.unwrap();
    }
    let mut answers = Vec::new();
    for stream in streams {
        answers.push(rest(stream).await);
    }
    answers
}

/// The error in a refusal with this status.
fn refusal(answer: &str, status: u16) -> String {
    assert!(answer.starts_with(&format!("HTTP/1.1 {status} ")), "{answer}");
    json(answer)["error"].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn search_by_meaning_is_turned_on_by_the_owner_alone() {
    let world = World::with(Some("models")).await;
    let state = json(&world.ask("GET /api/meaning").await);
    assert_eq!((&state["state"], &state["mayChange"]), (&"off".into(), &false.into()));
    let only = "Only the owner of this server can turn search by meaning on or off.";
    // Said before the body has come, which then never does.
    for own in ["", "\nX-SpaceLink-Actor: helper"] {
        let session = if own.is_empty() { world.session.as_str() } else { TOKEN };
        let answer = rest(world.send_as(session, &format!("POST /api/meaning{own}\nContent-Length: 11")).await).await;
        assert_eq!(refusal(&answer, 403), only);
        assert!(answer.to_lowercase().contains("\r\nconnection: close\r\n"), "{answer}");
    }

    let as_owner = async |head: &str, body: &str| {
        let head = format!("{head}\nConnection: close\nContent-Length: {}", body.len());
        let mut stream = world.send_as(TOKEN, &head).await;
        stream.write_all(body.as_bytes()).await.unwrap();
        rest(stream).await
    };
    assert_eq!(json(&as_owner("GET /api/meaning", "").await)["mayChange"], true);
    let off = as_owner("POST /api/meaning", r#"{"on":false}"#).await;
    assert!(off.starts_with("HTTP/1.1 200 "), "{off}");
    assert_eq!(json(&off)["state"], "off");
    let wrong = refusal(&as_owner("POST /api/meaning", "").await, 400);
    for body in ["[]", r#"{"on":"yes"}"#, &format!(r#"{{"on":true,"more":"{}"}}"#, "x".repeat(1_000))] {
        assert_eq!(refusal(&as_owner("POST /api/meaning", body).await, 400), wrong);
    }
    let search = as_owner("GET /api/meaning/search?q=car", "").await;
    assert_eq!(refusal(&search, 409), "Search by meaning is off on this server.");
    let other = as_owner("GET /api/meaning/others", "").await;
    assert_eq!(refusal(&other, 404), "No such endpoint: GET /api/meaning/others");
    let other = as_owner("GET /api/meanings", "").await;
    assert_eq!(refusal(&other, 404), "No such endpoint: GET /api/meanings");
    assert!(!world.home.path().join("models").exists(), "something was fetched");

    // Without a place for the model nobody can turn it on.
    let without = World::new().await;
    let mut stream = without.send_as(TOKEN, "POST /api/meaning\nConnection: close\nContent-Length: 11").await;
    stream.write_all(br#"{"on":true}"#).await.unwrap();
    assert_eq!(refusal(&rest(stream).await, 403), only);
}

#[tokio::test(flavor = "multi_thread")]
async fn search_by_meaning_is_not_turned_on_while_the_server_stops() {
    let world = World::with(Some("models")).await;
    let body = r#"{"on":true}"#;
    let mut turn = waiting_for_body_of(&world, TOKEN, "POST /api/meaning", body.len()).await;
    world.server.begin_stopping();
    turn.write_all(body.as_bytes()).await.unwrap();
    let said = refusal(&rest(turn).await, 503);
    assert_eq!(said, "The server is stopping. The change was not made; try again in a moment.");
    assert!(!world.home.path().join("models").exists(), "something was fetched");
}
