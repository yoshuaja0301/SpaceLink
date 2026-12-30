//! The host core end to end, with no window: start it on a temporary vault,
//! share it, talk HTTP to the share listener the way another PC would, turn
//! sharing off, and make a new token.

use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use spacelink_desktop::host::{self, Host, HostOptions, ShareError};
use spacelink_desktop::rules::{self, Folder, Level, May};
use spacelink_server::HistoryOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

struct Reply {
    status: u16,
    body: String,
}

/// One HTTP/1.1 request on a fresh connection, read to the end.
async fn request(addr: SocketAddr, method: &str, target: &str, token: &str, body: &str) -> std::io::Result<Reply> {
    let mut stream = TcpStream::connect(addr).await?;
    let head = format!(
        "{method} {target} HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: text/markdown\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), stream.read_to_end(&mut raw)).await??;
    let text = String::from_utf8_lossy(&raw).into_owned();
    let status = text.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    let body = text.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default();
    Ok(Reply { status, body })
}

/// The share listener listens on every interface; this PC reaches it on loopback.
fn reach(share: SocketAddr) -> SocketAddr {
    SocketAddr::from((Ipv4Addr::LOCALHOST, share.port()))
}

#[tokio::test(flavor = "multi_thread")]
async fn sharing_serves_the_vault_to_other_pcs_and_can_be_turned_off() {
    let folder = tempfile::tempdir().unwrap();
    let vault = folder.path().join("Notes");
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault: vault.clone(),
        token: token.clone(),
        dist_dir: folder.path().join("dist"),
        port: 0,
        keys_file: None,
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    assert!(vault.is_dir(), "the vault folder is made");
    let loopback = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    let health = request(loopback, "GET", "/api/health", "", "").await.unwrap();
    assert_eq!(health.status, 200);
    assert!(health.body.contains("\"service\":\"spacelink\""), "{}", health.body);

    // Sharing on: the vault, through the share listener, with the token.
    let share = host.share(0).await.unwrap();
    assert!(share.ip().is_unspecified(), "{share}");
    assert_eq!(host.share_addr(), Some(share));
    let other_pc = reach(share);
    let listing = request(other_pc, "GET", "/api/files", &token, "").await.unwrap();
    assert_eq!(listing.status, 200, "{}", listing.body);
    assert!(listing.body.contains("\"files\":[]"), "{}", listing.body);

    let put = request(other_pc, "PUT", "/api/file?path=From%20another%20PC.md", &token, "# Hello\n").await.unwrap();
    assert_eq!(put.status, 200, "{}", put.body);
    assert_eq!(std::fs::read_to_string(vault.join("From another PC.md")).unwrap(), "# Hello\n");
    let listing = request(other_pc, "GET", "/api/files", &token, "").await.unwrap();
    assert!(listing.body.contains("From another PC.md"), "{}", listing.body);

    let wrong = request(other_pc, "GET", "/api/files", "not-the-token-not-the-token-not-the-token", "").await.unwrap();
    assert_eq!(wrong.status, 401, "{}", wrong.body);

    // Sharing off: the share port refuses connections, this PC's window still works.
    host.stop_sharing().await;
    assert_eq!(host.share_addr(), None);
    let refused = request(other_pc, "GET", "/api/files", &token, "").await;
    assert_eq!(refused.err().map(|e| e.kind()), Some(std::io::ErrorKind::ConnectionRefused));
    assert_eq!(request(loopback, "GET", "/api/files", &token, "").await.unwrap().status, 200);

    // A new token, with sharing on: the old one is refused everywhere, the new
    // one works, on the same ports.
    let share = host.share(share.port()).await.unwrap();
    let port = host.port();
    let new_token = spacelink_server::config::generate_token();
    let shared_again = host.restart(new_token.clone(), vault.clone()).await.unwrap();
    assert_eq!(shared_again, Some(Ok(share)));
    assert_eq!(host.port(), port, "the window's origin stays the same");
    assert_eq!(host.token(), new_token);
    for addr in [loopback, reach(share)] {
        let old = request(addr, "GET", "/api/files", &token, "").await.unwrap();
        assert_eq!(old.status, 401, "{addr}: {}", old.body);
        let new = request(addr, "GET", "/api/files", &new_token, "").await.unwrap();
        assert_eq!(new.status, 200, "{addr}: {}", new.body);
        assert!(new.body.contains("From another PC.md"), "{}", new.body);
    }

    host.shutdown().await;
    assert!(request(loopback, "GET", "/api/health", "", "").await.is_err(), "the server is stopped");
    assert!(request(reach(share), "GET", "/api/health", "", "").await.is_err(), "sharing is stopped");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_folder_that_cannot_be_made_keeps_the_old_server() {
    let folder = tempfile::tempdir().unwrap();
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault: folder.path().join("Notes"),
        token: token.clone(),
        dist_dir: folder.path().join("dist"),
        port: 0,
        keys_file: None,
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let port = host.port();
    let blocker = folder.path().join("a-file");
    std::fs::write(&blocker, "").unwrap();
    assert!(host.restart(token.clone(), blocker.join("Notes")).await.is_err());
    assert_eq!(host.port(), port);
    assert_eq!(host.vault(), folder.path().join("Notes"));
    let loopback = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    assert_eq!(request(loopback, "GET", "/api/files", &token, "").await.unwrap().status, 200);
    host.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn moving_sharing_to_a_port_that_cannot_be_used_keeps_the_listener_that_works() {
    let folder = tempfile::tempdir().unwrap();
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault: folder.path().join("Notes"),
        token: token.clone(),
        dist_dir: folder.path().join("dist"),
        port: 0,
        keys_file: None,
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let share = host.share(0).await.unwrap();
    let taken = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
    let taken_port = taken.local_addr().unwrap().port();
    assert_eq!(host.share(taken_port).await, Err(ShareError::InUse { port: taken_port }));
    let own = host.port();
    assert_eq!(host.share(own).await, Err(ShareError::OwnPort { port: own }));
    assert_eq!(host.share_addr(), Some(share), "other PCs keep their connection");
    let health = request(reach(share), "GET", "/api/health", "", "").await.unwrap();
    assert_eq!(health.status, 200);
    assert_eq!(request(reach(share), "GET", "/api/files", &token, "").await.unwrap().status, 200);
    host.shutdown().await;
}

#[tokio::test]
async fn a_save_from_another_pc_that_ends_while_the_folder_is_changed_is_refused() {
    let home = tempfile::tempdir().unwrap();
    let (old, new) = (home.path().join("Old"), home.path().join("New"));
    let token = "first-token-".repeat(3);
    let options = HostOptions {
        vault: old.clone(),
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: None,
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    };
    let mut host = Host::start(options).await.unwrap();
    let share = reach(host.share(0).await.unwrap());

    // Half a save is in when the folder is changed; the rest comes while the
    // share listener is still letting its connections finish. Saved into the
    // folder just left, with a 200, the note would be gone from that PC at its
    // next look at the new one.
    let mut stream = TcpStream::connect(share).await.unwrap();
    let body = "text typed on PC 2";
    let head = format!(
        "PUT /api/file?path=Typed.md HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(&body.as_bytes()[..5]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let finish = async {
        tokio::time::sleep(Duration::from_millis(500)).await;
        stream.write_all(&body.as_bytes()[5..]).await.unwrap();
        let mut answer = vec![0u8; 4096];
        let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut answer)).await.unwrap().unwrap();
        String::from_utf8_lossy(&answer[..read]).into_owned()
    };
    let (shared, answer) = tokio::join!(host.restart(token.clone(), new.clone()), finish);
    shared.unwrap().unwrap().unwrap();
    assert!(answer.starts_with("HTTP/1.1 503 "), "{answer}");
    assert!(!old.join("Typed.md").exists(), "saved into the folder just left");
    host.shutdown().await;
}

#[tokio::test]
async fn turning_sharing_off_refuses_nobody_a_save_under_way() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    let token = "first-token-".repeat(3);
    let options = HostOptions {
        vault: vault.clone(),
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: None,
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    };
    let mut host = Host::start(options).await.unwrap();
    let share = reach(host.share(0).await.unwrap());
    let mut stream = TcpStream::connect(share).await.unwrap();
    let head = format!(
        "PUT /api/file?path=Typed.md HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\nContent-Length: 4\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(b"te").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let finish = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        stream.write_all(b"xt").await.unwrap();
        let mut answer = vec![0u8; 4096];
        let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut answer)).await.unwrap().unwrap();
        String::from_utf8_lossy(&answer[..read]).into_owned()
    };
    let ((), answer) = tokio::join!(host.stop_sharing(), finish);
    assert!(answer.starts_with("HTTP/1.1 200 "), "{answer}");
    assert_eq!(std::fs::read_to_string(vault.join("Typed.md")).unwrap(), "text");
    host.shutdown().await;
}

/// Somebody on another PC, with a key made in the settings window: what it says
/// counts at once, without starting the server anew.
#[tokio::test(flavor = "multi_thread")]
async fn a_key_opens_what_its_rules_allow_until_it_is_taken_away() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    for folder in ["Work", "Private"] {
        std::fs::create_dir_all(vault.join(folder)).unwrap();
        std::fs::write(vault.join(folder).join("Plan.md"), folder).unwrap();
    }
    let file = home.path().join("keys.json");
    let mut host = Host::start(HostOptions {
        vault: vault.clone(),
        token: spacelink_server::config::generate_token(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: Some(file.clone()),
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let share = reach(host.share(0).await.unwrap());
    let may = |everywhere| May {
        everywhere,
        folders: vec![Folder { folder: "Private".into(), access: Level::None, missing: false }],
    };
    let key = rules::add_key(&file, &vault, false, "Rina", may(Level::Read)).await.unwrap().token;
    let listing = request(share, "GET", "/api/files", &key, "").await.unwrap();
    assert_eq!(listing.status, 200, "{}", listing.body);
    assert!(listing.body.contains("Work/Plan.md") && !listing.body.contains("Private"), "{}", listing.body);
    let put = "/api/file?path=Work%2FNew.md";
    let refused = request(share, "PUT", put, &key, "x").await.unwrap();
    assert_eq!(refused.status, 403, "{}", refused.body);
    assert!(refused.body.contains("You are not allowed to change"), "{}", refused.body);

    let id = rules::view(&file, &vault).await.keys[0].id.clone();
    rules::set_key(&file, &vault, &id, may(Level::Write)).await.unwrap();
    assert_eq!(request(share, "PUT", put, &key, "x").await.unwrap().status, 200);
    assert_eq!(request(share, "GET", "/api/file?path=Private%2FPlan.md", &key, "").await.unwrap().status, 404);
    rules::remove_key(&file, &id).await.unwrap();
    assert_eq!(request(share, "GET", "/api/files", &key, "").await.unwrap().status, 401);
    host.shutdown().await;
}

/// The apps the settings window offers a rule for: those that changed something,
/// by the name they gave, and no person.
#[tokio::test(flavor = "multi_thread")]
async fn the_ai_apps_that_changed_a_note_are_known() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault,
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: Some(home.path().join("keys.json")),
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    assert_eq!(host::ai_apps(&host.server()).await, []);
    for (note, app) in [("A.md", ""), ("B.md", "open-bot"), ("C.md", "claude-code"), ("D.md", "open-bot")] {
        // The header goes in with the token, at the end of its line.
        let named = if app.is_empty() { token.clone() } else { format!("{token}\r\nX-SpaceLink-Actor: {app}") };
        let put = request(addr, "PUT", &format!("/api/file?path={note}"), &named, "x").await.unwrap();
        assert_eq!(put.status, 200, "{}", put.body);
    }
    let ids: Vec<String> = host::ai_apps(&host.server()).await.into_iter().map(|app| app.id).collect();
    assert_eq!(ids, ["open-bot", "claude-code"], "the last one first");
    host.shutdown().await;
}

/// "Ask me first": what such an AI wants to change waits, whether it is an app on
/// this PC or has a key on another one, until a person on this PC decides.
#[tokio::test(flavor = "multi_thread")]
async fn an_ai_that_asks_first_changes_nothing_until_a_person_accepts_it() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    std::fs::create_dir_all(vault.join("Work")).unwrap();
    let plan = vault.join("Work/Plan.md");
    std::fs::write(&plan, "old").unwrap();
    let file = home.path().join("keys.json");
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault: vault.clone(),
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: Some(file.clone()),
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let share = reach(host.share(0).await.unwrap());
    let here = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    // What the window sets for "Ask me first".
    let asks = || May {
        everywhere: Level::Propose,
        folders: vec![Folder { folder: "Memory".into(), access: Level::Write, missing: false }],
    };
    let key = rules::add_key(&file, &vault, true, "Claude on the server", asks()).await.unwrap().token;
    rules::set_app(&file, &vault, "open-bot", "OpenBot", Some(asks())).await.unwrap();
    let app = format!("{token}\r\nX-SpaceLink-Actor: open-bot\r\nX-SpaceLink-Actor-Name: OpenBot");

    let mut ids = Vec::new();
    for (addr, who, text) in [(share, &key, "from the server"), (here, &app, "from the app")] {
        let kept = request(addr, "PUT", "/api/file?path=Work%2FPlan.md", who, text).await.unwrap();
        assert_eq!(kept.status, 423, "{}", kept.body);
        assert!(kept.body.contains("waiting for the user's approval"), "{}", kept.body);
        let kept: serde_json::Value = serde_json::from_str(&kept.body).unwrap();
        ids.push(kept["proposal"]["id"].as_str().unwrap().to_string());
        let saved = request(addr, "PUT", &format!("/api/file?path=Memory%2F{}.md", ids.len()), who, "x").await.unwrap();
        assert_eq!(saved.status, 200, "its memory is its own: {}", saved.body);
    }
    assert_eq!(std::fs::read_to_string(&plan).unwrap(), "old");

    // They wait on the disk: a new token starts the server anew.
    let new = spacelink_server::config::generate_token();
    host.restart(new.clone(), vault.clone()).await.unwrap();
    let here = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    let waiting = request(here, "GET", "/api/proposals?state=waiting", &new, "").await.unwrap();
    assert_eq!(waiting.status, 200, "{}", waiting.body);
    assert!(ids.iter().all(|id| waiting.body.contains(id)), "{}", waiting.body);
    let accept = format!("{new}\r\nX-SpaceLink-Proposal: {}", ids[1]);
    let accepted = request(here, "PUT", "/api/file?path=Work%2FPlan.md", &accept, "from the app").await.unwrap();
    assert_eq!(accepted.status, 200, "{}", accepted.body);
    assert_eq!(std::fs::read_to_string(&plan).unwrap(), "from the app");
    host.shutdown().await;
}

/// One that asks first may never have changed a note, and is then the one whose
/// choice somebody looks for in the settings.
#[tokio::test(flavor = "multi_thread")]
async fn an_ai_app_that_only_suggested_something_is_known_too() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    let file = home.path().join("keys.json");
    let token = spacelink_server::config::generate_token();
    let mut host = Host::start(HostOptions {
        vault: vault.clone(),
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: Some(file.clone()),
        models_file: None,
        hidden_from_ais: Vec::new(),
        history: HistoryOptions::default(),
    })
    .await
    .unwrap();
    let here = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    let may = |everywhere| Some(May { everywhere, folders: Vec::new() });
    rules::set_app(&file, &vault, rules::ANY_APP, "Any other AI app", may(Level::Propose)).await.unwrap();
    rules::set_app(&file, &vault, "claude-code", "Claude Code", may(Level::Write)).await.unwrap();
    for (nth, (app, status)) in
        [("claude-code", 200), ("open-bot", 423), ("claude-code", 200), ("late-bot", 423)].into_iter().enumerate()
    {
        let named = format!("{token}\r\nX-SpaceLink-Actor: {app}");
        let put = request(here, "PUT", &format!("/api/file?path={nth}.md"), &named, "x").await.unwrap();
        assert_eq!(put.status, status, "{}", put.body);
        // Two in one millisecond have no first.
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let ids: Vec<String> = host::ai_apps(&host.server()).await.into_iter().map(|app| app.id).collect();
    assert_eq!(ids, ["late-bot", "claude-code", "open-bot"], "the last one first");
    host.shutdown().await;
}

/// What the reader hid from AI apps is hidden from the AI models too, from the start,
/// when it changes, and after the server was started anew.
#[tokio::test(flavor = "multi_thread")]
async fn no_ai_model_sees_what_is_hidden_from_ai_apps() {
    let home = tempfile::tempdir().unwrap();
    let vault = home.path().join("Notes");
    std::fs::create_dir_all(home.path().join("app")).unwrap();
    let token = spacelink_server::config::generate_token();
    let options = HostOptions {
        vault: vault.clone(),
        token: token.clone(),
        dist_dir: home.path().join("no-dist"),
        port: 0,
        keys_file: None,
        models_file: Some(home.path().join("app/models.json")),
        hidden_from_ais: vec!["Private".into()],
        history: HistoryOptions::default(),
    };
    let mut host = Host::start(options.clone()).await.unwrap();
    let hidden = async |host: &Host| -> serde_json::Value {
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
        let models = request(addr, "GET", "/api/models", &token, "").await.unwrap();
        assert_eq!(models.status, 200, "{}", models.body);
        serde_json::from_str::<serde_json::Value>(&models.body).unwrap()["hidden"].take()
    };
    assert_eq!(hidden(&host).await, serde_json::json!(["Private"]));
    host.hide_from_ais(vec!["Work/Salaries".into()]);
    assert_eq!(hidden(&host).await, serde_json::json!(["Work/Salaries"]));
    host.restart(token.clone(), vault.clone()).await.unwrap();
    assert_eq!(hidden(&host).await, serde_json::json!(["Work/Salaries"]));
    host.shutdown().await;

    // The keys of the models would be among the notes: none can be connected.
    let mut host = Host::start(HostOptions { models_file: Some(vault.join("models.json")), ..options }).await.unwrap();
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, host.port()));
    let known = request(addr, "GET", "/api/vault", &token, "").await.unwrap().body;
    assert!(known.contains("\"features\":[") && !known.contains("\"models\""), "{known}");
    host.shutdown().await;
}
