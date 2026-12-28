//! The vault store's own tests: the path tables, the If-Match matrix for PUT and
//! DELETE, the hash cache, the link check, the same-content save, the bundle's
//! fresh hashes and the lock table. Most of them are the in-process tests of
//! `server/server.test.mjs` that the black-box suite cannot run against a
//! program, ported to call the store directly.

use super::*;
use crate::common::util::EMPTY_SHA256;
use crate::common::{Actor, HistoryOptions, Via};
use crate::history::{Accepted, Listed, Query, Side};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tempfile::TempDir;

/// A scratch vault with `Home.md` and `Ideas/Seed.md`, as the Node tests start.
fn vault() -> (TempDir, VaultStore) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Notes");
    fs::create_dir_all(root.join("Ideas")).unwrap();
    fs::write(root.join("Home.md"), "# Home\n\nSee [[Ideas/Seed]].\n").unwrap();
    fs::write(root.join("Ideas/Seed.md"), "# Seed\n").unwrap();
    let store = VaultStore::new(root, None);
    (dir, store)
}

/// Every `(path, hash)` a before-change hook was called with, in order.
type Calls = Arc<Mutex<Vec<(String, String)>>>;

/// A store whose before-change hook records every call.
fn recorded(root: PathBuf) -> (VaultStore, Calls) {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let hook: BeforeChange = {
        let calls = Arc::clone(&calls);
        Arc::new(move |path: &str, hash: &str| calls.lock().unwrap().push((path.to_string(), hash.to_string())))
    };
    (VaultStore::new(root, Some(hook)), calls)
}

/// Whoever asks, where it makes no difference who.
fn someone() -> &'static By {
    static PERSON: LazyLock<By> = LazyLock::new(|| by(ActorKind::Person));
    &PERSON
}

fn by(kind: ActorKind) -> By {
    let actor = Actor { kind, id: "somebody".into(), name: "Somebody".into(), via: Some(Via::Token), device: None };
    let undoes = Vec::new();
    By { actor, client: None, session: None, why: None, task: None, undoes, restores: None, accepts: None }
}

fn on_disk(store: &VaultStore, rel: &str) -> String {
    fs::read_to_string(store.root().join(rel)).unwrap()
}

fn hash(text: &str) -> String {
    sha256_hex(text.as_bytes())
}

fn message(result: Result<impl std::fmt::Debug, VaultError>) -> (u16, String) {
    let error = result.expect_err("expected a refusal");
    (error.status(), error.message().to_string())
}

fn current_hash(result: Result<impl std::fmt::Debug, VaultError>) -> String {
    match result {
        Err(VaultError::Conflict { current_hash, .. }) => current_hash,
        other => panic!("expected a conflict, got {other:?}"),
    }
}

fn reads(store: &VaultStore) -> usize {
    store.disk.hash_reads.load(Ordering::Relaxed)
}

fn remembered(store: &VaultStore, absolute: &Path) -> Option<Remembered> {
    store.disk.hashes.lock().unwrap().get(absolute).cloned()
}

fn temp_files(folder: &Path) -> Vec<String> {
    fs::read_dir(folder)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(TEMP_PREFIX))
        .collect()
}

// ---------------------------------------------------------------------------
// Names and primitives

#[test]
fn a_vault_is_named_after_its_folder() {
    assert_eq!(vault_name(Path::new("/home/me/Notes")), "Notes");
    assert_eq!(vault_name(Path::new("/")), "vault");
}

#[tokio::test]
async fn the_listing_is_in_the_order_node_s_locale_compare_gives() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Notes");
    fs::create_dir_all(root.join("Notes/Deep")).unwrap();
    let names =
        ["b.md", "B.md", "ä.md", "a+b.md", "Notes/Deep/b c.md", "Notes/a.md", "_x.md", "10.md", "9.md", "é.md", "e.md"];
    for name in names {
        fs::write(root.join(name), "x").unwrap();
    }
    let store = VaultStore::new(root, None);
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    // What `[...].sort((a, b) => a.localeCompare(b))` gives in Node 22 under en-US.
    let node =
        ["_x.md", "10.md", "9.md", "ä.md", "a+b.md", "b.md", "B.md", "e.md", "é.md", "Notes/a.md", "Notes/Deep/b c.md"];
    assert_eq!(paths, node);
}

#[test]
fn entries_serialise_in_node_key_order() {
    let entry = VaultEntry { path: "a.md".into(), size: 7, mtime: 1, hash: "h".into(), is_markdown: true };
    assert_eq!(
        serde_json::to_string(&entry).unwrap(),
        r#"{"path":"a.md","size":7,"mtime":1,"hash":"h","isMarkdown":true}"#
    );
}

#[test]
fn mtimes_round_as_javascript_does() {
    assert_eq!(Mtime { sec: 1, nsec: 499_999 }.millis(), 1000);
    assert_eq!(Mtime { sec: 1, nsec: 500_000 }.millis(), 1001);
    assert_eq!(Mtime { sec: 1_734_567_890, nsec: 123_456_789 }.millis(), 1_734_567_890_123);
    // Before 1970: a negative second and a positive fraction. Math.round(-500.5) is -500.
    assert_eq!(Mtime { sec: -1, nsec: 499_500_000 }.millis(), -500);
    assert_eq!(Mtime { sec: -1, nsec: 0 }.millis(), -1000);
}

#[test]
fn markdown_is_told_by_its_extension_alone() {
    assert!(is_markdown_name("a.md"));
    assert!(is_markdown_name("a.MD"));
    assert!(is_markdown_name("Notes.Md"));
    assert!(!is_markdown_name("a.markdown"));
    assert!(!is_markdown_name("a.mdx"));
    assert!(!is_markdown_name("a.md\n"));
    assert!(!is_markdown_name("md"));
    assert!(!is_markdown_name("語.txt"));
}

#[test]
fn disk_refusals_become_sentences() {
    let too_long = io::Error::from(io::ErrorKind::InvalidFilename);
    assert_eq!(path_refusal(&too_long, "a.md"), Some(VaultError::Path(TOO_LONG.into())));
    let folder = io::Error::from(io::ErrorKind::IsADirectory);
    assert_eq!(path_refusal(&folder, "a.md"), Some(VaultError::Path("\"a.md\" is a folder, not a file.".into())));
    let through_file = io::Error::from(io::ErrorKind::NotADirectory);
    assert_eq!(
        path_refusal(&through_file, "a/b.md"),
        Some(VaultError::Path("\"a/b.md\" cannot be created: a file sits where one of its folders would be.".into()))
    );
    assert_eq!(path_refusal(&io::Error::from(io::ErrorKind::PermissionDenied), "a.md"), None);
    #[cfg(unix)]
    {
        // ENAMETOOLONG as the system reports it, not only as a kind made up here.
        let raw = io::Error::from_raw_os_error(if cfg!(target_os = "linux") { 36 } else { 63 });
        assert!(is_too_long(&raw));
    }
}

#[test]
fn windows_names_that_mean_something_else() {
    for refused in [
        "Home.md:x",
        "CON",
        "con",
        "nul.md",
        "NUL.tar.gz",
        "COM1",
        "com9.md",
        "LPT3",
        "COM\u{00B9}",
        "aux .md",
        "Home.md.",
        "Home.md ",
        "a<b",
        "a>b",
        "a\"b",
        "a|b",
        "a?b",
        "a*b",
        "a\u{1}b",
        "CONIN$",
    ] {
        assert!(windows_refuses(refused), "{refused:?} should be refused");
    }
    for allowed in
        ["Home.md", "CONSOLE.md", "COM10", "COM0", "LPT", "nullable.md", "a.b.c", " leading.md", "Con tact.md"]
    {
        assert!(!windows_refuses(allowed), "{allowed:?} should be allowed");
    }
}

// ---------------------------------------------------------------------------
// resolvePath (vault.md §2.1)

#[test]
fn paths_resolve_to_their_canonical_spelling() {
    let store = VaultStore::new(PathBuf::from("/srv/Notes"), None);
    let cases = [
        ("Home.md", "Home.md"),
        ("./Home.md", "Home.md"),
        ("Ideas/../Home.md", "Home.md"),
        ("notes/", "notes"),
        ("a//b.md", "a/b.md"),
        ("a\\b.md", "a/b.md"),
        ("a\\\\/b.md", "a/b.md"),
        (" a.md", " a.md"),
        ("a.md ", "a.md "),
        // U+0085 is not JavaScript whitespace, so it is a name.
        ("\u{0085}", "\u{0085}"),
        // Up and back into the vault by its own name is inside, as in Node.
        ("../Notes/a.md", "a.md"),
        ("Reading/Library/Dune.md", "Reading/Library/Dune.md"),
        ("Work/Applications/Job offer.md", "Work/Applications/Job offer.md"),
        ("Library.md", "Library.md"),
        ("a..b.md", "a..b.md"),
        ("café/Ünïcode 語.md", "café/Ünïcode 語.md"),
    ];
    for (input, relative) in cases {
        let resolved = store.resolve_path(input).unwrap_or_else(|e| panic!("{input:?}: {e}"));
        assert_eq!(resolved.relative, relative, "{input:?}");
        let mut absolute = PathBuf::from("/srv/Notes");
        for segment in relative.split('/') {
            absolute.push(segment);
        }
        assert_eq!(resolved.absolute, absolute, "{input:?}");
    }
}

#[test]
fn paths_are_refused_with_the_sentence_for_the_first_failing_step() {
    let store = VaultStore::new(PathBuf::from("/srv/Notes"), None);
    let required = "A path is required.".to_string();
    let cases: Vec<(&str, String)> = vec![
        ("", required.clone()),
        ("   ", required.clone()),
        ("\t\n", required.clone()),
        // U+FEFF and U+3000 are JavaScript whitespace.
        ("\u{FEFF}", required.clone()),
        ("\u{3000}", required.clone()),
        (".", required.clone()),
        ("a\0b.md", "That path is not valid.".into()),
        // NUL is checked before the slash.
        ("/a\0", "That path is not valid.".into()),
        ("/etc/passwd", "\"/etc/passwd\" must be relative to the vault.".into()),
        ("//etc/passwd", "\"//etc/passwd\" must be relative to the vault.".into()),
        ("\\x", "\"\\x\" must be relative to the vault.".into()),
        ("../outside.md", "\"../outside.md\" is outside the vault.".into()),
        ("Ideas/../../outside.md", "\"Ideas/../../outside.md\" is outside the vault.".into()),
        ("Ideas/./../../outside.md", "\"Ideas/./../../outside.md\" is outside the vault.".into()),
        ("..", "\"..\" is outside the vault.".into()),
        ("a/..", "\"a/..\" is outside the vault.".into()),
        ("./", "\"./\" is outside the vault.".into()),
        ("../Notes", "\"../Notes\" is outside the vault.".into()),
        ("../Other/a.md", "\"../Other/a.md\" is outside the vault.".into()),
        // A string test: a top-level name starting with `..` is outside, not hidden.
        ("..foo.md", "\"..foo.md\" is outside the vault.".into()),
        // Skipped names, at any depth, the leaf included.
        (".obsidian/workspace.md", "\".obsidian/workspace.md\" is in a directory the vault does not sync.".into()),
        ("node_modules/evil.md", "\"node_modules/evil.md\" is in a directory the vault does not sync.".into()),
        ("x/node_modules", "\"x/node_modules\" is in a directory the vault does not sync.".into()),
        ("a/.git/b.md", "\"a/.git/b.md\" is in a directory the vault does not sync.".into()),
        ("x/.DS_Store", "\"x/.DS_Store\" is in a directory the vault does not sync.".into()),
        (
            "Music/Jazz.band/Setlist.md",
            "\"Music/Jazz.band/Setlist.md\" is in a directory the vault does not sync.".into(),
        ),
        ("x.BAND", "\"x.BAND\" is in a directory the vault does not sync.".into()),
        // Library and Applications only directly under the root.
        ("Library/New.md", "\"Library/New.md\" is in a directory the vault does not sync.".into()),
        ("Applications", "\"Applications\" is in a directory the vault does not sync.".into()),
        ("./Library/x.md", "\"./Library/x.md\" is in a directory the vault does not sync.".into()),
        // Hidden names, temp files included.
        ("a/.hidden.md", "\"a/.hidden.md\" is hidden, and hidden files are not part of the vault.".into()),
        (
            ".spacelink-tmp-1234",
            "\".spacelink-tmp-1234\" is hidden, and hidden files are not part of the vault.".into(),
        ),
        (".hidden/x.md", "\".hidden/x.md\" is hidden, and hidden files are not part of the vault.".into()),
        // Below the top a leading `..` is only hidden.
        ("Ideas/..foo.md", "\"Ideas/..foo.md\" is hidden, and hidden files are not part of the vault.".into()),
        // The first failing segment decides.
        (
            ".hidden/node_modules/x.md",
            "\".hidden/node_modules/x.md\" is hidden, and hidden files are not part of the vault.".into(),
        ),
        ("node_modules/.hidden", "\"node_modules/.hidden\" is in a directory the vault does not sync.".into()),
    ];
    for (input, expected) in cases {
        let (status, text) = message(store.resolve_path(input));
        assert_eq!(status, 400, "{input:?}");
        assert_eq!(text, expected, "{input:?}");
    }
}

#[test]
fn a_vault_at_the_filesystem_root_still_has_an_inside() {
    let store = VaultStore::new(PathBuf::from("/"), None);
    assert_eq!(store.resolve_path("a/b.md").unwrap().absolute, PathBuf::from("/a/b.md"));
    assert_eq!(message(store.resolve_path("..")).1, "\"..\" is outside the vault.");
    assert_eq!(message(store.resolve_path("../..")).1, "\"../..\" is outside the vault.");
}

#[cfg(windows)]
#[test]
fn windows_drive_paths_are_outside() {
    let store = VaultStore::new(PathBuf::from("C:\\Users\\me\\Notes"), None);
    assert_eq!(message(store.resolve_path("C:/x.md")).1, "\"C:/x.md\" is outside the vault.");
    assert_eq!(message(store.resolve_path("C:x.md")).1, "\"C:x.md\" is outside the vault.");
    assert_eq!(message(store.resolve_path("a/Home.md:x")).1, "That path is not valid.");
    assert_eq!(message(store.resolve_path("nul.md")).1, "That path is not valid.");
}

// ---------------------------------------------------------------------------
// resolveOnDisk and realRootPath (vault.md §2.2, §2.4)

#[tokio::test]
async fn resolving_on_disk_accepts_paths_that_do_not_exist_yet() {
    let (_dir, store) = vault();
    assert_eq!(store.resolve_on_disk("Home.md").await.unwrap().relative, "Home.md");
    assert_eq!(store.resolve_on_disk("New/Deep/Note.md").await.unwrap().relative, "New/Deep/Note.md");
    // Through a file: judged by the file, which is canonical.
    assert_eq!(store.resolve_on_disk("Home.md/inside.md").await.unwrap().relative, "Home.md/inside.md");
    // Validation comes before the disk.
    assert_eq!(message(store.resolve_on_disk("../x.md").await).0, 400);
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_inside_the_vault_is_never_followed() {
    use std::os::unix::fs::symlink;
    let (dir, store) = vault();
    let outside = dir.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("secret.md"), "top secret\n").unwrap();
    symlink(&outside, store.root().join("link")).unwrap();
    symlink(store.root().join("Ideas"), store.root().join("Alias")).unwrap();
    symlink(store.root().join("Home.md"), store.root().join("Leaf.md")).unwrap();
    symlink(store.root().join("Loop"), store.root().join("Loop")).unwrap();

    for input in ["link/secret.md", "link/planted.md", "link", "Alias/Seed.md", "Leaf.md", "Loop/x.md"] {
        let (status, text) = message(store.resolve_on_disk(input).await);
        assert_eq!(status, 400, "{input}");
        assert_eq!(text, format!("\"{input}\" goes through a link, and the vault does not follow links."));
        assert!(!text.contains(&path_text(&outside)));
    }
    // `link/../x.md` is judged as `x.md`, lexically.
    assert_eq!(store.resolve_on_disk("link/../Home.md").await.unwrap().relative, "Home.md");

    // Nothing was read, written or deleted through the link.
    assert_eq!(message(store.read("link/secret.md").await).0, 400);
    assert_eq!(message(store.write("link/planted.md", Bytes::from("planted"), None, someone()).await).0, 400);
    assert!(!outside.join("planted.md").exists());
    assert_eq!(message(store.remove("link/secret.md", None, someone()).await).0, 400);
    assert!(outside.join("secret.md").exists());
    assert_eq!(message(store.rename("Home.md", "link/Home.md", someone()).await).0, 400);
    assert_eq!(message(store.rename("link/secret.md", "Stolen.md", someone()).await).0, 400);
    assert!(outside.join("secret.md").exists());

    // And none of them is in the listing.
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    assert!(paths.contains(&"Ideas/Seed.md".to_string()));
    assert!(!paths.iter().any(|p| p.starts_with("Alias/") || p.starts_with("link/") || p == "Leaf.md"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_to_nothing_is_a_missing_name() {
    use std::os::unix::fs::symlink;
    let (dir, store) = vault();
    let nowhere = dir.path().join("nowhere");
    symlink(nowhere.join("missing.md"), store.root().join("dangling.md")).unwrap();
    symlink(&nowhere, store.root().join("DanglingDir")).unwrap();

    // As Node: nothing to read or delete, and a save replaces the link itself.
    assert_eq!(message(store.read("dangling.md").await), (404, "\"dangling.md\" is not in the vault.".into()));
    assert_eq!(message(store.remove("dangling.md", None, someone()).await).0, 404);
    store.write("dangling.md", Bytes::from("x"), None, someone()).await.unwrap();
    assert!(fs::symlink_metadata(store.root().join("dangling.md")).unwrap().is_file());
    assert_eq!(on_disk(&store, "dangling.md"), "x");
    assert!(!nowhere.exists());

    // A folder that is a link to nothing cannot hold a new note. Node fails
    // there with a 500 (mkdir finds the link); this says why instead.
    let (status, text) = message(store.write("DanglingDir/x.md", Bytes::from("x"), None, someone()).await);
    assert_eq!(status, 400);
    assert!(text.contains("cannot be created"), "{text}");
    assert_eq!(message(store.read("DanglingDir/x.md").await).0, 404);
    assert!(!nowhere.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_symlinked_root_is_allowed() {
    let (dir, store) = vault();
    let alias = dir.path().join("Alias");
    std::os::unix::fs::symlink(store.root(), &alias).unwrap();
    let through = VaultStore::new(alias, None);
    assert_eq!(through.read("Ideas/Seed.md").await.unwrap().body, Bytes::from("# Seed\n"));
    assert_eq!(through.list().await.unwrap().len(), 2);
    through.write("New.md", Bytes::from("x"), None, someone()).await.unwrap();
    assert_eq!(on_disk(&store, "New.md"), "x");
}

#[tokio::test]
async fn a_name_too_long_for_the_disk_is_said_so() {
    let (_dir, store) = vault();
    let long_names =
        [format!("{}.md", "n".repeat(256)), format!("{}.md", "語".repeat(89)), format!("{}x.md", "deep/".repeat(1000))];
    for name in &long_names {
        let label: String = name.chars().take(20).collect();
        assert_eq!(
            message(store.write(name, Bytes::from("x"), None, someone()).await),
            (400, TOO_LONG.into()),
            "{label}"
        );
        assert_eq!(message(store.read(name).await), (400, TOO_LONG.into()), "{label}");
        // With a precondition too: the length is the problem, not the hash.
        assert_eq!(
            message(store.write(name, Bytes::from("x"), Some("abc"), someone()).await),
            (400, TOO_LONG.into()),
            "{label}"
        );
        assert_eq!(message(store.remove(name, None, someone()).await), (400, TOO_LONG.into()), "{label}");
    }
    let renamed = store.rename("Home.md", &format!("{}.md", "n".repeat(300)), someone()).await;
    assert_eq!(message(renamed), (400, TOO_LONG.into()));
    assert!(on_disk(&store, "Home.md").contains("# Home"));
    let into_deep = store.rename("Home.md", &format!("{}x.md", "deep/".repeat(1000)), someone()).await;
    assert_eq!(message(into_deep), (400, TOO_LONG.into()));
    assert!(on_disk(&store, "Home.md").contains("# Home"));
    assert!(!store.root().join("deep").exists(), "nothing was made on the way to a refusal");
}

#[tokio::test]
async fn a_root_that_is_missing_or_not_a_folder_is_unreachable() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("notes.txt");
    fs::write(&file, "a file, not a folder\n").unwrap();

    // A file has a realpath, so only the listing finds out, as in Node; a note
    // read "inside" it is simply not there.
    let on_file = VaultStore::new(file.clone(), None);
    assert_eq!(message(on_file.list().await), (503, ROOT_NOT_A_FOLDER.into()));
    assert_eq!(on_file.real_root().await.unwrap(), fs::canonicalize(&file).unwrap());
    assert_eq!(message(on_file.read("Home.md").await), (404, "\"Home.md\" is not in the vault.".into()));

    let through_file = VaultStore::new(file.join("inside"), None);
    assert_eq!(message(through_file.read("Home.md").await), (503, ROOT_NOT_A_FOLDER.into()));
    assert_eq!(message(through_file.real_root().await), (503, ROOT_NOT_A_FOLDER.into()));

    let missing = VaultStore::new(dir.path().join("Gone"), None);
    assert_eq!(message(missing.list().await), (503, ROOT_MISSING.into()));
    assert_eq!(message(missing.real_root().await), (503, ROOT_MISSING.into()));
    assert_eq!(message(missing.write("a.md", Bytes::from("x"), None, someone()).await), (503, ROOT_MISSING.into()));
    assert!(!dir.path().join("Gone").exists(), "a write must not bring a missing vault back");

    // A failure is never remembered: the drive mounted again works at once.
    missing.ensure_root().await.unwrap();
    assert_eq!(missing.real_root().await.unwrap(), fs::canonicalize(dir.path().join("Gone")).unwrap());
    assert_eq!(missing.list().await.unwrap(), Vec::new());
}

#[cfg(unix)]
#[tokio::test]
async fn the_root_is_looked_at_again_every_time() {
    let (dir, store) = vault();
    store.check_root().await.unwrap();
    let first = store.real_root().await.unwrap();
    // Moved, with a link left in its place: the notes are where they were.
    let moved = dir.path().join("Moved");
    fs::rename(store.root(), &moved).unwrap();
    assert_eq!(message(store.check_root().await), (503, ROOT_MISSING.into()));
    assert_eq!(message(store.read("Home.md").await), (503, ROOT_MISSING.into()));
    std::os::unix::fs::symlink(&moved, store.root()).unwrap();
    store.check_root().await.unwrap();
    assert_ne!(store.real_root().await.unwrap(), first);
    assert!(store.read("Home.md").await.is_ok());
    // A file in its place, which has a real path and cannot be listed.
    fs::remove_file(store.root()).unwrap();
    fs::write(store.root(), "x").unwrap();
    assert_eq!(message(store.check_root().await), (503, ROOT_NOT_A_FOLDER.into()));
}

#[tokio::test]
async fn a_save_under_way_does_not_make_a_vault_folder_that_has_gone() {
    let (dir, store) = vault();
    for name in ["New.md", "Ideas/New.md", "Deep/er/New.md"] {
        // Found in its place, and then the folder is moved away.
        let (entry, _) = store.resolve_to_change(name).await.unwrap();
        let away = dir.path().join("Away");
        fs::rename(store.root(), &away).unwrap();
        assert_eq!(
            message(store.disk.write_now(&entry, Bytes::from("x"), None, someone(), How::Make)),
            (503, ROOT_MISSING.into()),
            "{name}"
        );
        assert!(!store.root().exists(), "an empty vault was made for {name}");
        fs::rename(&away, store.root()).unwrap();
        store.disk.write_now(&entry, Bytes::from("x"), None, someone(), How::Make).unwrap();
        assert_eq!(on_disk(&store, name), "x");
    }
}

#[tokio::test]
async fn a_change_that_loses_the_vault_folder_half_way_says_so() {
    for name in ["Home.md", "Ideas/New.md"] {
        let (dir, plain) = vault();
        // The folder goes once everything has been checked and made, just before
        // the file is moved into place.
        let (root, away) = (plain.root().to_path_buf(), dir.path().join("Away"));
        let hook: BeforeChange = {
            let (root, away) = (root.clone(), away.clone());
            Arc::new(move |_: &str, _: &str| drop(fs::rename(&root, &away)))
        };
        let store = VaultStore::new(root.clone(), Some(hook));
        assert_eq!(
            message(store.write(name, Bytes::from("x"), None, someone()).await),
            (503, ROOT_MISSING.into()),
            "{name}"
        );
        assert!(!root.exists());
        fs::rename(&away, &root).unwrap();
        assert_eq!(message(store.rename("Home.md", "Other.md", someone()).await), (503, ROOT_MISSING.into()));
        assert!(!root.exists());
    }
}

#[tokio::test]
async fn ensure_root_makes_every_missing_folder() {
    let dir = tempfile::tempdir().unwrap();
    let store = VaultStore::new(dir.path().join("a/b/Notes"), None);
    store.ensure_root().await.unwrap();
    assert!(store.root().is_dir());
    store.ensure_root().await.unwrap();
}

// ---------------------------------------------------------------------------
// Listing and the hash cache (vault.md §3)

#[cfg(unix)]
#[tokio::test]
async fn a_hidden_folder_is_not_even_looked_into() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    fs::create_dir_all(root.join("Private/Shared/Deep")).unwrap();
    fs::write(root.join("Private/A.md"), "secret").unwrap();
    fs::write(root.join("Private/Shared/Deep/B.md"), "ours").unwrap();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&asked);
    let sees = move |path: &str, is_folder: bool| {
        kept.lock().unwrap().push(path.to_string());
        path != "Ideas" && (is_folder || !path.starts_with("Private/") || path.starts_with("Private/Shared/"))
    };
    let paths: Vec<String> = store.list_for(sees).await.unwrap().into_iter().map(|entry| entry.path).collect();
    assert_eq!(paths, ["Home.md", "Private/Shared/Deep/B.md"]);
    let asked = asked.lock().unwrap();
    assert!(asked.contains(&"Ideas".to_string()) && !asked.contains(&"Ideas/Seed.md".to_string()), "{asked:?}");
}

#[tokio::test]
async fn the_listing_holds_every_synced_file_hashed() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    fs::write(root.join("picture.png"), [1u8, 2, 3, 4]).unwrap();
    fs::write(root.join("Shout.MD"), "loud").unwrap();
    fs::write(root.join("Empty.md"), "").unwrap();
    fs::create_dir_all(root.join("Empty folder/Nested")).unwrap();
    let files = store.list().await.unwrap();
    let paths: Vec<&str> = files.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, ["Empty.md", "Home.md", "Ideas/Seed.md", "picture.png", "Shout.MD"]);

    let home = &files[1];
    let info = fs::metadata(root.join("Home.md")).unwrap();
    assert_eq!(home.hash, hash("# Home\n\nSee [[Ideas/Seed]].\n"));
    assert_eq!(home.size, info.len());
    assert_eq!(home.mtime, Mtime::of(&info).millis());
    assert!(home.is_markdown);
    assert_eq!(files[0].hash, EMPTY_SHA256);
    assert!(files[4].is_markdown);

    // An attachment is never read: its hash is of "<size>:<mtime>".
    let picture = &files[3];
    assert!(!picture.is_markdown);
    assert_eq!(picture.size, 4);
    assert_eq!(picture.hash, hash(&format!("4:{}", picture.mtime)));
    assert_ne!(picture.hash, sha256_hex(&[1, 2, 3, 4]));
    assert!(remembered(&store, &root.join("picture.png")).is_none(), "the listing caches only Markdown");
}

#[tokio::test]
async fn the_listing_skips_what_the_vault_does_not_sync() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    for note in [
        "Library/Caches.md",
        "Applications/App.md",
        "Reading/Library/Dune.md",
        "Work/Applications/Job offer.md",
        "Library.md",
        "Music/Jazz.band/Setlist.md",
        "Deep/Photos.photoslibrary/x.md",
        "node_modules/pkg/readme.md",
        "Deep/node_modules/x.md",
        ".obsidian/workspace.md",
        ".hidden.md",
        "Ideas/.secret.md",
        ".trash/old.md",
        "Ideas/.spacelink-tmp-1234",
    ] {
        let path = root.join(note);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("# {note}\n")).unwrap();
    }
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    assert_eq!(
        paths,
        ["Home.md", "Ideas/Seed.md", "Library.md", "Reading/Library/Dune.md", "Work/Applications/Job offer.md"]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_listing_leaves_out_what_is_not_a_regular_file() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    std::os::unix::fs::symlink(root.join("Home.md"), root.join("Link.md")).unwrap();
    std::os::unix::fs::symlink(root.join("Ideas"), root.join("LinkedFolder")).unwrap();
    std::os::unix::net::UnixListener::bind(root.join("socket.md")).unwrap();
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    assert_eq!(paths, ["Home.md", "Ideas/Seed.md"]);
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_name_that_is_not_utf8_is_left_out() {
    use std::os::unix::ffi::OsStrExt;
    let (_dir, store) = vault();
    let name = std::ffi::OsStr::from_bytes(b"bad\xffname.md");
    fs::write(store.root().join(name), "x").unwrap();
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    assert_eq!(paths, ["Home.md", "Ideas/Seed.md"]);
    store.list().await.unwrap();
    assert_eq!(store.disk.logged_names.lock().unwrap().len(), 1, "logged once, not once per listing");
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_the_server_cannot_read_is_left_out_but_an_unreadable_root_is_unreachable() {
    use std::os::unix::fs::PermissionsExt;
    let (_dir, store) = vault();
    let private = store.root().join("Private");
    fs::create_dir(&private).unwrap();
    fs::write(private.join("x.md"), "x").unwrap();
    fs::set_permissions(&private, fs::Permissions::from_mode(0o000)).unwrap();
    // Root ignores permissions; there is nothing to test then.
    let enforced = fs::read_dir(&private).is_err();
    if enforced {
        let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
        assert_eq!(paths, ["Home.md", "Ideas/Seed.md"]);
    }
    fs::set_permissions(&private, fs::Permissions::from_mode(0o755)).unwrap();

    if enforced {
        let root = store.root().to_path_buf();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o000)).unwrap();
        let listed = store.list().await;
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        // EACCES on the root is the not-there sentence too (vault.md §12 quirk 5).
        assert_eq!(message(listed), (503, ROOT_MISSING.into()));
    }
}

#[tokio::test]
async fn a_second_listing_reads_nothing_when_nothing_changed() {
    let (_dir, store) = vault();
    let first = store.list().await.unwrap();
    assert!(!first.is_empty());
    let after_first = reads(&store);
    assert_eq!(after_first, 2);
    let second = store.list().await.unwrap();
    assert_eq!(second, first);
    assert_eq!(reads(&store), after_first, "a listing of unchanged files must not read a byte");
}

#[tokio::test]
async fn the_listing_notices_a_file_that_actually_changed() {
    let (_dir, store) = vault();
    let before = store.list().await.unwrap();
    std::thread::sleep(Duration::from_millis(12));
    fs::write(store.root().join("Home.md"), "# Home\n\nrewritten by something else\n").unwrap();
    let after = store.list().await.unwrap();
    assert_ne!(after[0].hash, before[0].hash);
    assert_eq!(after[0].hash, hash("# Home\n\nrewritten by something else\n"));
}

#[tokio::test]
async fn a_hash_is_filed_under_the_stats_of_the_bytes_it_hashes() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Note.md");
    fs::write(&file, "short\n").unwrap();
    let before = fs::metadata(&file).unwrap();
    std::thread::sleep(Duration::from_millis(12));
    fs::write(&file, "a good deal longer than it was\n").unwrap();
    let store = VaultStore::new(dir.path().to_path_buf(), None);
    // A listing hands over what it stat-ed a moment ago; the file has moved on.
    let hashed = store.disk.hash_for(&file, &before).unwrap();
    assert_eq!(hashed, hash("a good deal longer than it was\n"));
    let now = fs::metadata(&file).unwrap();
    assert_eq!(
        remembered(&store, &file),
        Some(Remembered { size: now.len(), mtime: Mtime::of(&now), hash: hashed.clone() })
    );
    // And a file that cannot be read is forgotten.
    fs::remove_file(&file).unwrap();
    assert_eq!(store.disk.hash_for(&file, &now), Some(hashed), "size and mtime still match the stale stat");
    let changed = Remembered { size: 1, mtime: Mtime { sec: 0, nsec: 0 }, hash: "x".into() };
    store.disk.hashes.lock().unwrap().insert(file.clone(), changed);
    assert_eq!(store.disk.hash_for(&file, &now), None);
    assert!(remembered(&store, &file).is_none());
}

#[tokio::test]
async fn the_cache_forgets_a_removed_file_and_moves_with_a_rename() {
    let (_dir, store) = vault();
    store.list().await.unwrap();
    let home = store.root().join("Home.md");
    let moved = store.root().join("Moved.md");
    let remembered_hash = remembered(&store, &home).unwrap().hash;

    store.rename("Home.md", "Moved.md", someone()).await.unwrap();
    assert!(remembered(&store, &home).is_none());
    assert_eq!(remembered(&store, &moved).unwrap().hash, remembered_hash);

    store.remove("Moved.md", None, someone()).await.unwrap();
    assert!(remembered(&store, &moved).is_none());
}

#[tokio::test]
async fn reads_and_writes_fill_the_cache_for_the_next_listing() {
    let (_dir, store) = vault();
    store.read("Home.md").await.unwrap();
    store.write("Written.md", Bytes::from("w"), None, someone()).await.unwrap();
    store.list().await.unwrap();
    assert_eq!(reads(&store), 1, "only Ideas/Seed.md is new to the cache");
}

// ---------------------------------------------------------------------------
// Reads (vault.md §5)

#[tokio::test]
async fn a_read_returns_the_bytes_with_their_hash_and_mtime() {
    let (_dir, store) = vault();
    let read = store.read("./Ideas//Seed.md").await.unwrap();
    assert_eq!(read.relative, "Ideas/Seed.md");
    assert_eq!(read.body, Bytes::from("# Seed\n"));
    assert_eq!(read.hash, hash("# Seed\n"));
    let info = fs::metadata(store.root().join("Ideas/Seed.md")).unwrap();
    assert_eq!(read.mtime, Mtime::of(&info).millis());
    assert_eq!(remembered(&store, &store.root().join("Ideas/Seed.md")).unwrap().hash, read.hash);

    fs::write(store.root().join("Empty.md"), "").unwrap();
    assert_eq!(store.read("Empty.md").await.unwrap().hash, EMPTY_SHA256);
    // Bytes come back as they are: no BOM handling, no line-ending change.
    fs::write(store.root().join("Raw.md"), b"\xef\xbb\xbfa\r\nb\xff").unwrap();
    assert_eq!(store.read("Raw.md").await.unwrap().body, Bytes::from_static(b"\xef\xbb\xbfa\r\nb\xff"));
}

#[tokio::test]
async fn a_read_of_anything_but_a_file_is_not_found() {
    let (_dir, store) = vault();
    assert_eq!(message(store.read("Nope.md").await), (404, "\"Nope.md\" is not in the vault.".into()));
    assert_eq!(message(store.read("Ideas").await), (404, "\"Ideas\" is not in the vault.".into()));
    assert_eq!(message(store.read("Ideas/").await), (404, "\"Ideas\" is not in the vault.".into()));
    assert_eq!(
        message(store.read("Home.md/inside.md").await),
        (404, "\"Home.md/inside.md\" is not in the vault.".into())
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_fifo_is_never_opened() {
    let (_dir, store) = vault();
    let made = std::process::Command::new("mkfifo").arg(store.root().join("Pipe.md")).status();
    if !made.is_ok_and(|status| status.success()) {
        return;
    }
    let read = tokio::time::timeout(Duration::from_secs(5), store.read("Pipe.md")).await.expect("the read hung");
    assert_eq!(message(read), (404, "\"Pipe.md\" is not in the vault.".into()));
    let write =
        tokio::time::timeout(Duration::from_secs(5), store.write("Pipe.md", Bytes::from("x"), None, someone())).await;
    assert_eq!(message(write.expect("the write hung")), (400, "\"Pipe.md\" is a folder, not a file.".into()));
    let listed = tokio::time::timeout(Duration::from_secs(5), store.list()).await.expect("the listing hung");
    assert_eq!(listed.unwrap().len(), 2);
}

// ---------------------------------------------------------------------------
// Writes (vault.md §6)

#[tokio::test]
async fn a_write_replaces_the_file_and_says_what_it_holds() {
    let (_dir, store) = vault();
    let written = store.write("./Home.md", Bytes::from("# Home\n\nEdited.\n"), None, someone()).await.unwrap();
    assert_eq!(on_disk(&store, "Home.md"), "# Home\n\nEdited.\n");
    let info = fs::metadata(store.root().join("Home.md")).unwrap();
    assert_eq!(
        written,
        WriteOutcome {
            path: "Home.md".into(),
            hash: hash("# Home\n\nEdited.\n"),
            mtime: Mtime::of(&info).millis(),
            changed: true,
            entry: None,
            suggestion: Suggestion::None,
        }
    );
    assert!(temp_files(store.root()).is_empty(), "no temporary file is left behind");
    let cached = remembered(&store, &store.root().join("Home.md")).unwrap();
    assert_eq!(cached, Remembered { size: info.len(), mtime: Mtime::of(&info), hash: written.hash });

    // An empty body is a valid zero-byte file.
    let empty = store.write("Empty.md", Bytes::new(), None, someone()).await.unwrap();
    assert_eq!(empty.hash, EMPTY_SHA256);
    assert_eq!(on_disk(&store, "Empty.md"), "");
}

#[tokio::test]
async fn a_write_makes_the_folders_it_needs() {
    let (_dir, store) = vault();
    let written = store.write("Deep\\Down//Here.md", Bytes::from("# Here\n"), Some("*"), someone()).await.unwrap();
    assert_eq!(written.path, "Deep/Down/Here.md");
    assert_eq!(on_disk(&store, "Deep/Down/Here.md"), "# Here\n");
}

#[tokio::test]
async fn a_same_content_save_touches_nothing_whatever_the_precondition() {
    let (_dir, store) = vault();
    let body = "# Home\n\nSee [[Ideas/Seed]].\n";
    let path = store.root().join("Home.md");
    let before = fs::metadata(&path).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    for expected in [None, Some("*"), Some("\"*\""), Some(""), Some("stale"), Some("W/\"x\"")] {
        let outcome = store.write("Home.md", Bytes::from(body), expected, someone()).await.unwrap();
        assert!(!outcome.changed, "{expected:?}");
        assert_eq!(outcome.hash, hash(body));
        assert_eq!(outcome.mtime, Mtime::of(&before).millis());
    }
    assert_eq!(Mtime::of(&fs::metadata(&path).unwrap()), Mtime::of(&before), "the mtime stays");
}

#[tokio::test]
async fn the_if_match_matrix_for_an_existing_file() {
    let held = "held";
    let other = "other";
    let h = hash(held);
    let b = hash(other);
    // (If-Match, Some(conflict message) or None for a write)
    let cases: Vec<(Option<String>, Option<&str>)> = vec![
        (None, None),
        (Some("*".into()), Some(ALREADY_EXISTS)),
        (Some(h.clone()), None),
        (Some("deadbeef".into()), Some(CHANGED)),
        (Some(String::new()), Some(CHANGED)),
        (Some(format!("W/\"{h}")), Some(CHANGED)),
        (Some(format!("{h}, {b}")), Some(CHANGED)),
    ];
    for (expected, refusal) in cases {
        let (_dir, store) = vault();
        fs::write(store.root().join("Note.md"), held).unwrap();
        let result = store.write("Note.md", Bytes::from(other), expected.as_deref(), someone()).await;
        match refusal {
            None => {
                let outcome = result.unwrap_or_else(|e| panic!("{expected:?}: {e}"));
                assert!(outcome.changed);
                assert_eq!(outcome.hash, b);
                assert_eq!(on_disk(&store, "Note.md"), other);
            }
            Some(sentence) => {
                assert_eq!(result, Err(conflict(sentence, &h)), "{expected:?}");
                assert_eq!(on_disk(&store, "Note.md"), held, "nothing was overwritten");
            }
        }
        assert!(temp_files(store.root()).is_empty());
    }
}

#[tokio::test]
async fn a_note_that_cannot_be_read_is_still_there_for_a_precondition() {
    let held = "precious notes";
    for expected in [Some("*"), Some(""), Some("deadbeef")] {
        let (_dir, store) = vault();
        let path = store.root().join("Locked.md");
        fs::write(&path, held).unwrap();
        store.disk.unreadable.lock().unwrap().insert(path.clone());
        let result = store.write("Locked.md", Bytes::from("new device text"), expected, someone()).await;
        let sentence = if expected == Some("*") { ALREADY_EXISTS } else { CHANGED };
        assert_eq!(result, Err(conflict(sentence, "")), "{expected:?}");
        assert_eq!(fs::read_to_string(&path).unwrap(), held, "{expected:?}: nothing was overwritten");
        assert!(temp_files(store.root()).is_empty());

        // A conditional delete keeps it too, and says it changed rather than
        // that it is not there.
        if let Some(expected) = expected.filter(|e| *e != "*") {
            assert_eq!(store.remove("Locked.md", Some(expected), someone()).await, Err(conflict(CHANGED, "")));
            assert!(path.exists());
        }
    }
    // Without a precondition the save goes ahead, as it always has.
    let (_dir, store) = vault();
    let path = store.root().join("Locked.md");
    fs::write(&path, held).unwrap();
    store.disk.unreadable.lock().unwrap().insert(path.clone());
    assert!(store.write("Locked.md", Bytes::from("new"), None, someone()).await.unwrap().changed);
    assert_eq!(fs::read_to_string(&path).unwrap(), "new");
}

#[tokio::test]
async fn a_file_too_large_to_read_whole_is_not_in_the_vault() {
    let (_dir, store) = vault();
    let path = store.root().join("huge.bin");
    let file = File::create(&path).unwrap();
    // Sparse: no disk space is used.
    file.set_len(MAX_READ_BYTES + 1).unwrap();
    drop(file);
    assert_eq!(message(store.read("huge.bin").await), (404, "\"huge.bin\" is not in the vault.".into()));
    // A note that large is left out of the listing, as Node leaves it out.
    let notes = store.root().join("huge.md");
    File::create(&notes).unwrap().set_len(MAX_READ_BYTES + 1).unwrap();
    let paths: Vec<String> = store.list().await.unwrap().into_iter().map(|e| e.path).collect();
    assert!(paths.contains(&"huge.bin".to_string()));
    assert!(!paths.contains(&"huge.md".to_string()));
    // And one just under the limit is hashed without being held whole.
    let (found, info) = version_with_stats(&store.root().join("Home.md"), false).unwrap();
    assert_eq!((found.hash, found.body), (sha256_hex(b"# Home\n\nSee [[Ideas/Seed]].\n"), None));
    assert_eq!(info.len(), 28);
}

#[tokio::test]
async fn the_if_match_matrix_for_a_missing_file() {
    for expected in [None, Some("*"), Some("")] {
        let (_dir, store) = vault();
        let outcome = store.write("Fresh.md", Bytes::from("new"), expected, someone()).await.unwrap();
        assert!(outcome.changed, "{expected:?}");
        assert_eq!(on_disk(&store, "Fresh.md"), "new");
    }
    for expected in ["deadbeef", EMPTY_SHA256] {
        let (_dir, store) = vault();
        let result = store.write("Fresh.md", Bytes::from("new"), Some(expected), someone()).await;
        assert_eq!(result, Err(conflict(CHANGED, "")), "{expected}");
        assert!(!store.root().join("Fresh.md").exists());
    }
}

#[tokio::test]
async fn an_existing_empty_file_hashes_as_empty_content() {
    let (_dir, store) = vault();
    fs::write(store.root().join("Empty.md"), "").unwrap();
    assert_eq!(current_hash(store.write("Empty.md", Bytes::from("x"), Some("*"), someone()).await), EMPTY_SHA256);
    assert_eq!(current_hash(store.write("Empty.md", Bytes::from("x"), Some(""), someone()).await), EMPTY_SHA256);
    assert!(store.write("Empty.md", Bytes::from("x"), Some(EMPTY_SHA256), someone()).await.unwrap().changed);
}

#[tokio::test]
async fn create_only_saves_and_their_retries() {
    let (_dir, store) = vault();
    assert!(store.write("Fresh.md", Bytes::from("new note"), Some("*"), someone()).await.unwrap().changed);
    // The retry of a save whose answer was lost: same body, accepted.
    assert!(!store.write("Fresh.md", Bytes::from("new note"), Some("*"), someone()).await.unwrap().changed);
    let different = store.write("Fresh.md", Bytes::from("another note"), Some("*"), someone()).await;
    assert_eq!(different, Err(conflict(ALREADY_EXISTS, &hash("new note"))));
    assert_eq!(on_disk(&store, "Fresh.md"), "new note");
}

#[tokio::test]
async fn a_retried_conditional_save_is_accepted() {
    let (_dir, store) = vault();
    let first = store.write("Retry.md", Bytes::from("r0"), None, someone()).await.unwrap();
    assert!(store.write("Retry.md", Bytes::from("r1"), Some(&first.hash), someone()).await.unwrap().changed);
    let retried = store.write("Retry.md", Bytes::from("r1"), Some(&first.hash), someone()).await.unwrap();
    assert_eq!((retried.changed, retried.hash), (false, hash("r1")));
    let other = store.write("Retry.md", Bytes::from("r2"), Some(&first.hash), someone()).await;
    assert_eq!(other, Err(conflict(CHANGED, &hash("r1"))));
    assert_eq!(on_disk(&store, "Retry.md"), "r1");
}

#[tokio::test]
async fn a_write_onto_a_folder_or_through_a_file_is_refused_as_a_mistake() {
    let (_dir, store) = vault();
    let folder = "\"Ideas\" is a folder, not a file.".to_string();
    assert_eq!(message(store.write("Ideas", Bytes::from("x"), None, someone()).await), (400, folder.clone()));
    // Before the precondition: `*` onto a folder is a 400, not a 409.
    assert_eq!(message(store.write("Ideas/", Bytes::from("x"), Some("*"), someone()).await), (400, folder));
    let through = store.write("Home.md/inside.md", Bytes::from("x"), None, someone()).await;
    let (status, text) = message(through);
    assert_eq!(status, 400);
    assert_eq!(text, "\"Home.md/inside.md\" cannot be created: a file sits where one of its folders would be.");
    assert!(!text.contains(&path_text(store.root())));
    let deeper = store.write("Home.md/a/b.md", Bytes::from("x"), None, someone()).await;
    assert_eq!(message(deeper).0, 400);
    assert!(on_disk(&store, "Home.md").contains("# Home"));
}

#[tokio::test]
async fn the_echo_filter_is_told_after_the_temp_file_and_before_the_rename() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let hook: BeforeChange = {
        let seen = Arc::clone(&seen);
        let root = root.clone();
        Arc::new(move |path: &str, hash: &str| {
            let on_disk = fs::read_to_string(root.join(path)).unwrap_or_default();
            let temps = temp_files(&root);
            let temp_body = temps.first().map(|t| fs::read_to_string(root.join(t)).unwrap()).unwrap_or_default();
            seen.lock().unwrap().push((path.to_string(), hash.to_string(), on_disk, temps.len(), temp_body));
        })
    };
    let store = VaultStore::new(root, Some(hook));
    store.write("./Home.md", Bytes::from("new text"), None, someone()).await.unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen,
        [(
            "Home.md".to_string(),
            hash("new text"),
            "# Home\n\nSee [[Ideas/Seed]].\n".to_string(),
            1,
            "new text".to_string()
        )]
    );
}

#[tokio::test]
async fn the_echo_filter_is_told_when_a_change_has_landed() {
    let (_dir, store) = vault();
    let root = store.root().to_path_buf();
    let told = Arc::new(Mutex::new(Vec::new()));
    let hook = |when: &'static str| -> BeforeChange {
        let (told, root) = (Arc::clone(&told), root.clone());
        Arc::new(move |path: &str, hash: &str| {
            let what = if hash.is_empty() { "gone" } else { "text" };
            told.lock().unwrap().push(format!("{when} {path} {what} {}", root.join(path).exists()));
        })
    };
    let store = VaultStore::with_hooks(root.clone(), Some(hook("before")), Some(hook("after")));
    store.write("a.md", Bytes::from("one"), None, someone()).await.unwrap();
    store.rename("a.md", "b.md", someone()).await.unwrap();
    store.remove("b.md", None, someone()).await.unwrap();
    assert_eq!(
        *told.lock().unwrap(),
        [
            "before a.md text false",
            "after a.md text true",
            "before a.md gone true",
            "before b.md text false",
            "after a.md gone false",
            "after b.md text true",
            "before b.md gone true",
            "after b.md gone false",
        ]
    );
}

#[tokio::test]
async fn a_same_content_or_refused_save_tells_the_echo_filter_nothing() {
    let (_dir, plain) = vault();
    let (store, calls) = recorded(plain.root().to_path_buf());
    store.write("Home.md", Bytes::from("# Home\n\nSee [[Ideas/Seed]].\n"), None, someone()).await.unwrap();
    let _ = store.write("Home.md", Bytes::from("x"), Some("stale"), someone()).await;
    let _ = store.write("Ideas", Bytes::from("x"), None, someone()).await;
    assert!(calls.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_conditional_writes_at_once_let_exactly_one_through() {
    for _ in 0..20 {
        let (_dir, store) = vault();
        let store = Arc::new(store);
        let base = store.read("Home.md").await.unwrap().hash;
        let a = {
            let (store, base) = (Arc::clone(&store), base.clone());
            tokio::spawn(
                async move { store.write("Home.md", Bytes::from("device A edit\n"), Some(&base), someone()).await },
            )
        };
        let b = {
            let (store, base) = (Arc::clone(&store), base.clone());
            tokio::spawn(
                async move { store.write("Home.md", Bytes::from("device B edit\n"), Some(&base), someone()).await },
            )
        };
        let results = [a.await.unwrap(), b.await.unwrap()];
        let winners: Vec<&WriteOutcome> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
        assert_eq!(winners.len(), 1, "{results:?}");
        let loser = results.iter().find_map(|r| r.as_ref().err()).unwrap();
        assert_eq!(*loser, conflict(CHANGED, &winners[0].hash));
        assert_eq!(hash(&on_disk(&store, "Home.md")), winners[0].hash);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_saves_of_the_same_body_both_succeed() {
    let (_dir, store) = vault();
    let store = Arc::new(store);
    let base = store.read("Home.md").await.unwrap().hash;
    let save = |store: Arc<VaultStore>, base: String| async move {
        store.write("Home.md", Bytes::from("same edit\n"), Some(&base), someone()).await
    };
    let (a, b) = tokio::join!(save(Arc::clone(&store), base.clone()), save(Arc::clone(&store), base));
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.hash, b.hash);
    assert!(a.changed != b.changed, "one wrote, the other found it already there");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_listing_stays_true_when_a_note_is_read_while_it_is_being_saved() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(VaultStore::new(dir.path().to_path_buf(), None));
    let mut wrong = 0;
    for round in 0..300 {
        let body = format!("v{round} {}", "z".repeat(100 + (round % 5)));
        let mut tasks = Vec::new();
        {
            let store = Arc::clone(&store);
            tasks.push(tokio::spawn(async move {
                let _ = store.write("Hot.md", Bytes::from(body), None, someone()).await;
            }));
        }
        for reader in 0..6u64 {
            let store = Arc::clone(&store);
            tasks.push(tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(reader % 3)).await;
                let _ = store.read("Hot.md").await;
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }
        let listed = store.list().await.unwrap().into_iter().find(|e| e.path == "Hot.md");
        let actual = sha256_hex(&fs::read(dir.path().join("Hot.md")).unwrap());
        if listed.map(|e| e.hash) != Some(actual) {
            wrong += 1;
        }
    }
    assert_eq!(wrong, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_and_a_folder_of_one_name_created_at_once_are_answered_with_a_sentence() {
    for attempt in 0..20 {
        let (_dir, store) = vault();
        let store = Arc::new(store);
        let name = format!("Clash{attempt}");
        let file = {
            let (store, name) = (Arc::clone(&store), name.clone());
            tokio::spawn(async move { store.write(&name, Bytes::from("file"), None, someone()).await.map(|_| ()) })
        };
        let inside = {
            let (store, name) = (Arc::clone(&store), name.clone());
            tokio::spawn(async move {
                store.write(&format!("{name}/inside.md"), Bytes::from("note"), None, someone()).await.map(|_| ())
            })
        };
        for result in [file.await.unwrap(), inside.await.unwrap()] {
            if let Err(error) = result {
                assert!(matches!(error.status(), 400 | 409), "{name}: {error:?}");
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Removes (vault.md §8)

#[tokio::test]
async fn a_remove_deletes_the_file_and_tells_the_echo_filter_first() {
    let (_dir, plain) = vault();
    let (store, calls) = recorded(plain.root().to_path_buf());
    let removed = store.remove("Ideas/../Ideas/Seed.md", None, someone()).await.unwrap();
    assert_eq!(
        removed,
        RemoveOutcome { path: "Ideas/Seed.md".into(), changed: true, entry: None, suggestion: Suggestion::None }
    );
    assert!(!store.root().join("Ideas/Seed.md").exists());
    assert!(store.root().join("Ideas").is_dir(), "no empty-folder cleanup");
    assert_eq!(*calls.lock().unwrap(), [("Ideas/Seed.md".to_string(), String::new())]);
}

#[tokio::test]
async fn a_remove_of_what_is_not_a_file() {
    let (_dir, store) = vault();
    assert_eq!(
        message(store.remove("Nope.md", None, someone()).await),
        (404, "\"Nope.md\" is not in the vault.".into())
    );
    assert_eq!(
        message(store.remove("Nope.md", Some("*"), someone()).await),
        (404, "\"Nope.md\" is not in the vault.".into())
    );
    assert_eq!(
        message(store.remove("Ideas", None, someone()).await),
        (400, "\"Ideas\" is a folder, not a file.".into())
    );
    assert_eq!(message(store.remove("Home.md/x.md", None, someone()).await).0, 404);
    assert!(store.root().join("Ideas/Seed.md").exists());
}

#[tokio::test]
async fn the_if_match_matrix_for_a_remove() {
    let held = "v1, written on another device";
    let h = hash(held);
    let cases: Vec<(Option<String>, bool)> = vec![
        (None, true),
        (Some("*".into()), true),
        (Some(h.clone()), true),
        (Some(hash("v0")), false),
        // An empty If-Match refuses every existing file.
        (Some(String::new()), false),
        (Some(format!("W/\"{h}")), false),
    ];
    for (expected, deletes) in cases {
        let (_dir, store) = vault();
        fs::write(store.root().join("Plan.md"), held).unwrap();
        let result = store.remove("Plan.md", expected.as_deref(), someone()).await;
        if deletes {
            assert_eq!(result.unwrap().path, "Plan.md", "{expected:?}");
            assert!(!store.root().join("Plan.md").exists());
        } else {
            assert_eq!(result, Err(conflict(CHANGED, &h)), "{expected:?}");
            assert_eq!(on_disk(&store, "Plan.md"), held);
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_conditional_remove_of_an_unreadable_file_is_refused_and_keeps_it() {
    // vault.md §13 item 7: the file is still there, so a precondition about
    // bytes the server cannot read is refused, and nothing is deleted.
    use std::os::unix::fs::PermissionsExt;
    let (_dir, store) = vault();
    let path = store.root().join("Locked.md");
    fs::write(&path, "x").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::read(&path).is_err() {
        let result = store.remove("Locked.md", Some(&hash("x")), someone()).await;
        assert_eq!(message(result), (409, "The file changed since you last read it.".into()));
        assert!(path.exists());
    }
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
}

// ---------------------------------------------------------------------------
// Renames (vault.md §9)

#[tokio::test]
async fn a_rename_moves_the_file_and_names_both_paths_canonically() {
    let (_dir, plain) = vault();
    let (store, calls) = recorded(plain.root().to_path_buf());
    let renamed = store.rename("./Ideas//Seed.md", "Ideas\\Sprout.md", someone()).await.unwrap();
    assert_eq!(
        renamed,
        RenameOutcome {
            hash: hash("# Seed\n"),
            from: "Ideas/Seed.md".into(),
            to: "Ideas/Sprout.md".into(),
            changed: true,
            entry: None,
            suggestion: Suggestion::None
        }
    );
    assert_eq!(on_disk(&store, "Ideas/Sprout.md"), "# Seed\n");
    assert!(!store.root().join("Ideas/Seed.md").exists());
    assert_eq!(
        *calls.lock().unwrap(),
        [("Ideas/Seed.md".to_string(), String::new()), ("Ideas/Sprout.md".to_string(), hash("# Seed\n"))]
    );
}

#[tokio::test]
async fn a_rename_makes_the_target_folder() {
    let (_dir, store) = vault();
    let renamed = store.rename("Home.md", "Archive/2024/Home.md", someone()).await.unwrap();
    assert_eq!(renamed.to, "Archive/2024/Home.md");
    assert!(on_disk(&store, "Archive/2024/Home.md").contains("# Home"));
}

#[tokio::test]
async fn a_rename_never_overwrites() {
    let (_dir, store) = vault();
    let onto_file = store.rename("Ideas/Seed.md", "Home.md", someone()).await;
    assert_eq!(onto_file, Err(conflict("\"Home.md\" already exists.", "")));
    let onto_folder = store.rename("Home.md", "Ideas", someone()).await;
    assert_eq!(onto_folder, Err(conflict("\"Ideas\" already exists.", "")));
    // The same path, however spelled: the target finds the source.
    let same = store.rename("Home.md", "./Home.md", someone()).await;
    assert_eq!(same, Err(conflict("\"Home.md\" already exists.", "")));
    assert!(on_disk(&store, "Home.md").contains("# Home"));
    assert_eq!(on_disk(&store, "Ideas/Seed.md"), "# Seed\n");
}

#[tokio::test]
async fn a_rename_refuses_in_the_order_node_does() {
    let (_dir, store) = vault();
    // A bad source is reported before a bad target.
    assert_eq!(message(store.rename("../a.md", "/b.md", someone()).await).1, "\"../a.md\" is outside the vault.");
    assert_eq!(message(store.rename("a.md", "/b.md", someone()).await).1, "\"/b.md\" must be relative to the vault.");
    assert_eq!(message(store.rename("", "b.md", someone()).await).1, "A path is required.");
    assert_eq!(
        message(store.rename("Missing.md", "Home.md", someone()).await),
        (404, "\"Missing.md\" is not in the vault.".into())
    );
    assert_eq!(
        message(store.rename("Ideas", "Other", someone()).await),
        (400, "\"Ideas\" is a folder, not a file.".into())
    );
    let through = store.rename("Ideas/Seed.md", "Home.md/Seed.md", someone()).await;
    assert_eq!(
        message(through),
        (400, "\"Home.md/Seed.md\" cannot be created: a file sits where one of its folders would be.".into())
    );
    assert_eq!(on_disk(&store, "Ideas/Seed.md"), "# Seed\n");
}

#[tokio::test]
async fn a_case_only_rename_works() {
    let (_dir, store) = vault();
    let renamed = store.rename("Home.md", "HOME.md", someone()).await.unwrap();
    assert_eq!((renamed.from.as_str(), renamed.to.as_str()), ("Home.md", "HOME.md"));
    let names: Vec<String> =
        fs::read_dir(store.root()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.contains(&"HOME.md".to_string()), "{names:?}");
    assert!(!names.contains(&"Home.md".to_string()), "{names:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_hard_link_under_another_name_is_still_a_clash() {
    let (_dir, store) = vault();
    fs::hard_link(store.root().join("Home.md"), store.root().join("Twin.md")).unwrap();
    assert_eq!(store.rename("Home.md", "Twin.md", someone()).await, Err(conflict("\"Twin.md\" already exists.", "")));
    // One file under two names that differ only by case, which only a
    // case-sensitive disk can hold: still a clash, not a case-only rename.
    fs::hard_link(store.root().join("Home.md"), store.root().join("home.md")).unwrap();
    assert!(same_file(&store.root().join("Home.md"), &store.root().join("home.md")));
    assert_eq!(store.rename("Home.md", "home.md", someone()).await, Err(conflict("\"home.md\" already exists.", "")));
    assert!(store.root().join("Home.md").exists());
}

#[tokio::test]
async fn a_rename_of_an_unlisted_attachment_hashes_it_before_the_move() {
    let (_dir, store) = vault();
    fs::write(store.root().join("picture.png"), [9u8, 8, 7]).unwrap();
    let renamed = store.rename("picture.png", "img/picture.png", someone()).await.unwrap();
    assert_eq!(renamed.hash, sha256_hex(&[9, 8, 7]));
    assert_eq!(remembered(&store, &store.root().join("img/picture.png")).unwrap().hash, renamed.hash);
}

// ---------------------------------------------------------------------------
// The bundle (vault.md §4.2)

#[tokio::test]
async fn each_bundle_note_carries_the_hash_of_the_text_beside_it() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("A.md"), "# A\n").unwrap();
    fs::write(dir.path().join("Z.md"), "# Z before\n").unwrap();
    let store = VaultStore::new(dir.path().to_path_buf(), None);
    let listing = store.list().await.unwrap();
    let first = store.read_bundle_note(&listing[0]).await.unwrap();
    assert_eq!(first.path, "A.md");
    // Another device saves Z while this one is part-way through.
    store.write("Z.md", Bytes::from("# Z after another device saved it\n"), None, someone()).await.unwrap();
    let z = store.read_bundle_note(&listing[1]).await.unwrap();
    assert_eq!(z.text, "# Z after another device saved it\n");
    assert_eq!(z.hash, hash(&z.text));
    assert_ne!(z.hash, listing[1].hash);
    let info = fs::metadata(dir.path().join("Z.md")).unwrap();
    assert_eq!(z.mtime, Mtime::of(&info).millis());
    assert_eq!(remembered(&store, &dir.path().join("Z.md")).unwrap().hash, z.hash);
}

#[tokio::test]
async fn a_bundle_note_that_went_away_is_left_out() {
    let (_dir, store) = vault();
    let listing = store.list().await.unwrap();
    fs::remove_file(store.root().join("Home.md")).unwrap();
    assert_eq!(store.read_bundle_note(&listing[0]).await, None);
    let unlistable = VaultEntry { path: "../x.md".into(), size: 0, mtime: 0, hash: String::new(), is_markdown: true };
    assert_eq!(store.read_bundle_note(&unlistable).await, None);
}

#[tokio::test]
async fn bundle_text_is_lossy_utf8_with_everything_else_kept() {
    let (_dir, store) = vault();
    let bytes = b"\xef\xbb\xbf# T\r\nline\rend\xff\xfe\xe2\x82 ok\n";
    fs::write(store.root().join("Odd.md"), bytes).unwrap();
    let listing = store.list().await.unwrap();
    let entry = listing.iter().find(|e| e.path == "Odd.md").unwrap();
    let note = store.read_bundle_note(entry).await.unwrap();
    assert_eq!(note.text, "\u{FEFF}# T\r\nline\rend\u{FFFD}\u{FFFD}\u{FFFD} ok\n");
    assert_eq!(note.hash, sha256_hex(bytes), "the hash covers the raw bytes");
}

// ---------------------------------------------------------------------------
// Per-file serialisation (vault.md §10)

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_lock_table_empties_once_everything_is_done() {
    let (_dir, store) = vault();
    let store = Arc::new(store);
    let mut tasks = Vec::new();
    for i in 0..40 {
        let store = Arc::clone(&store);
        tasks.push(tokio::spawn(async move {
            let name = format!("N{}.md", i % 4);
            let _ = store.write(&name, Bytes::from(format!("{i}")), None, someone()).await;
            let _ = store.rename(&name, &format!("M{}.md", i % 4), someone()).await;
            let _ = store.remove(&format!("M{}.md", i % 4), None, someone()).await;
        }));
    }
    for task in tasks {
        task.await.unwrap();
    }
    // The table is the whole process's, so only this vault's keys are looked for.
    let root = path_text(&store.real_root().await.unwrap()).to_lowercase();
    assert!(!LOCKS.lock().unwrap().keys().any(|key| key.starts_with(&root)));
}

#[tokio::test]
async fn an_operation_waits_for_the_one_before_it_on_the_same_file() {
    let (_dir, store) = vault();
    let root = store.real_root().await.unwrap();
    let held = lock_files(&[&root.join("Home.md")]).await;
    let waiting = store.write("home.md", Bytes::from("x"), None, someone());
    tokio::pin!(waiting);
    // Lock keys ignore case, so `home.md` waits for `Home.md`.
    assert!(tokio::time::timeout(Duration::from_millis(100), &mut waiting).await.is_err());
    drop(held);
    tokio::time::timeout(Duration::from_secs(5), &mut waiting).await.unwrap().unwrap();
    // A different file does not wait.
    let _other = lock_files(&[&root.join("Ideas/Seed.md")]).await;
    tokio::time::timeout(Duration::from_secs(5), store.write("Free.md", Bytes::from("y"), None, someone()))
        .await
        .unwrap()
        .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn one_file_has_one_lock_whichever_vault_it_is_reached_through() {
    let (_dir, outer) = vault();
    // A vault inside the vault, one more spelling of it, and through the link
    // a file that is not there yet.
    let inner = VaultStore::new(outer.root().join("Ideas"), None);
    let link = outer.root().with_file_name("link");
    std::os::unix::fs::symlink(inner.root(), &link).unwrap();
    let linked = VaultStore::new(link, None);
    let real = outer.real_root().await.unwrap();
    for (held, store, name) in [
        ("Ideas/Seed.md", &inner, "Seed.md"),
        ("Ideas/Seed.md", &linked, "seed.md"),
        ("Ideas/New.md", &linked, "New.md"),
    ] {
        let held = lock_files(&[&real.join(held)]).await;
        let waiting = store.write(name, Bytes::from("x"), None, someone());
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(100), &mut waiting).await.is_err(), "{name} did not wait");
        drop(held);
        tokio::time::timeout(Duration::from_secs(5), &mut waiting).await.unwrap().unwrap();
    }

    // What it is for: of two saves that both say "if it is still that one",
    // through two vaults and at once, one wins.
    for round in 0..20 {
        fs::write(outer.root().join("Ideas/Seed.md"), "# Seed\n").unwrap();
        let first = outer.read("Ideas/Seed.md").await.unwrap().hash;
        let (a, b) = tokio::join!(
            outer.write("Ideas/Seed.md", Bytes::from(format!("a{round}")), Some(&first), someone()),
            inner.write("Seed.md", Bytes::from(format!("b{round}")), Some(&first), someone()),
        );
        assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1, "round {round}: an edit was lost silently");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_rename_takes_both_locks_in_order() {
    let (_dir, store) = vault();
    let locks = lock_files(&[&store.root().join("b.md"), &store.root().join("A.md"), &store.root().join("a.md")]).await;
    let keys: Vec<&str> = locks.held.iter().map(|(key, _)| key.as_str()).collect();
    let root = path_text(store.root()).to_lowercase();
    assert_eq!(keys, [format!("{root}/a.md"), format!("{root}/b.md")]);
}

#[test]
fn a_name_is_judged_as_the_disk_stores_it() {
    // An 8.3 alias reaches the folder it stands for, so the rules apply to the
    // stored name: these are what Windows answers for GIT~1, OBSIDI~1 and so on.
    let refused = [
        ("GIT~1/hooks/pre-commit", "GIT~1", ".git", true, "is in a directory the vault does not sync."),
        ("OBSIDI~1/plugins/x/main.js", "OBSIDI~1", ".obsidian", true, "is in a directory the vault does not sync."),
        ("NODE_M~1/x.md", "NODE_M~1", "node_modules", false, "is in a directory the vault does not sync."),
        ("LIBRAR~1/x.md", "LIBRAR~1", "Library", true, "is in a directory the vault does not sync."),
        ("SPACEL~1/server.json", "SPACEL~1", ".spacelink", true, "is in a directory the vault does not sync."),
        ("NOTES~1.MD", "NOTES~1.MD", ".notes.md", true, "is hidden, and hidden files are not part of the vault."),
    ];
    for (input, typed, stored, top, sentence) in refused {
        let refusal = stored_name_refusal(input, typed, stored, top).expect(input);
        assert_eq!(refusal.status(), 400);
        assert_eq!(refusal.message(), format!("\"{input}\" {sentence}"));
    }
    // An alias of an ordinary name is refused too: one file, one name.
    let alias = stored_name_refusal("MYNOTE~1.MD", "MYNOTE~1.MD", "My notes from today.md", false).unwrap();
    assert_eq!(alias.message(), PATH_NOT_VALID);
    // The same name in another letter case is that name.
    assert!(stored_name_refusal("home.md", "home.md", "Home.md", true).is_none());
    assert!(stored_name_refusal("Reading/library", "library", "Library", false).is_none());
    assert!(stored_name_refusal("Home.md", "Home.md", "Home.md", true).is_none());
}

// ---------------------------------------------------------------------------
// The history of what is changed

/// [`vault`], with its history kept. `before` is the store's before-change hook.
fn kept(before: Option<BeforeChange>) -> (TempDir, VaultStore) {
    let (dir, store) = vault();
    let root = store.root().to_path_buf();
    let history = History::new(root.clone(), HistoryOptions::default(), Some("1a2b3c4d".into()), true);
    (dir, VaultStore::keeping(root, before, None, Some(Patient::new(history, 90))))
}

/// What is listed of a file, oldest first: what was done, by which kind of
/// actor, and the text from before.
fn listed(store: &VaultStore, path: Option<&str>) -> Vec<(Action, ActorKind, Option<String>)> {
    let history = store.history().unwrap().history();
    let page = history.list(&Query { path: path.map(str::to_string), ..Query::default() }, &|_| true).unwrap();
    let text = |id: &str| history.text(id, Side::Before, &|_| true).unwrap().unwrap().body;
    let mut listed: Vec<_> = page
        .entries
        .into_iter()
        .map(|Listed { entry, .. }| {
            let before = entry.before.is_some().then(|| text(&entry.id)).flatten();
            (entry.action, entry.actor.kind, before.map(|body| String::from_utf8(body.to_vec()).unwrap()))
        })
        .collect();
    listed.reverse();
    listed
}

#[tokio::test]
async fn each_change_is_kept_with_who_made_it_and_the_text_from_before() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    let made = store.write("Plan.md", "one".into(), None, someone()).await.unwrap().entry.unwrap();
    assert_eq!((made.action, made.after), (Action::Create, Some(hash("one"))));
    let changed = store.write("Plan.md", "two".into(), None, &ai).await.unwrap().entry.unwrap();
    assert_eq!((changed.action, changed.before), (Action::Edit, Some(hash("one"))));
    let same = store.write("Plan.md", "two".into(), None, &ai).await.unwrap();
    assert_eq!((same.changed, same.entry), (false, None));
    let moved = store.rename("Plan.md", "Old/Plan.md", &ai).await.unwrap().entry.unwrap();
    assert_eq!((moved.action, moved.from.as_deref()), (Action::Rename, Some("Plan.md")));
    let gone = store.remove("Old/Plan.md", None, someone()).await.unwrap().entry.unwrap();
    assert_eq!((gone.action, gone.before), (Action::Remove, Some(hash("two"))));
    assert_eq!(
        listed(&store, Some("Old/Plan.md")),
        [
            (Action::Create, ActorKind::Person, None),
            (Action::Edit, ActorKind::Ai, Some("one".into())),
            (Action::Rename, ActorKind::Ai, None),
            (Action::Remove, ActorKind::Person, Some("two".into())),
        ]
    );
}

#[tokio::test]
async fn a_refused_change_leaves_nothing_in_the_history() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    assert_eq!(
        current_hash(store.write("Home.md", "x".into(), Some("*"), &ai).await),
        hash(&on_disk(&store, "Home.md"))
    );
    current_hash(store.write("Home.md", "x".into(), Some("other"), &ai).await);
    current_hash(store.remove("Home.md", Some("other"), &ai).await);
    current_hash(store.rename("Home.md", "Ideas/Seed.md", &ai).await);
    assert_eq!(listed(&store, None), []);
}

#[tokio::test]
async fn a_person_saves_where_no_history_can_be_kept_and_an_ai_does_not() {
    let (_dir, store) = kept(None);
    // A file where the folder of the history has to be.
    fs::write(store.root().join(".spacelink"), "mine").unwrap();
    let home = on_disk(&store, "Home.md");

    let ai = by(ActorKind::Ai);
    let refused = "The change was not saved, because its history could not be kept. (";
    for refusal in [
        message(store.write("Home.md", "by an AI".into(), None, &ai).await),
        message(store.write("New/Note.md", "by an AI".into(), None, &ai).await),
        message(store.remove("Home.md", None, &ai).await),
        message(store.rename("Home.md", "House.md", &ai).await),
    ] {
        assert!(refusal.0 == 503 && refusal.1.starts_with(refused), "{refusal:?}");
    }
    assert_eq!(on_disk(&store, "Home.md"), home);
    assert!(!store.root().join("House.md").exists() && !store.root().join("New/Note.md").exists());
    assert_eq!(temp_files(store.root()), Vec::<String>::new());

    let saved = store.write("Home.md", "by a person".into(), Some(&hash(&home)), someone()).await.unwrap();
    assert_eq!((saved.changed, saved.entry), (true, None));
    assert_eq!(on_disk(&store, "Home.md"), "by a person");
    store.write("New/Note.md", "by a person".into(), Some("*"), someone()).await.unwrap();
    store.rename("New/Note.md", "Note.md", someone()).await.unwrap();
    store.remove("Note.md", None, someone()).await.unwrap();
    assert!(!store.root().join("Note.md").exists());
    assert_eq!(on_disk(&store, ".spacelink"), "mine");
}

#[test]
fn a_question_the_history_does_not_answer_is_not_waited_for_twice() {
    let (_dir, store) = kept(None);
    let history = store.history().unwrap();
    let most = Duration::from_millis(50);
    let code = |answer: Result<(), Unanswered<()>>| answer.map_err(|unanswered| unanswered.code());
    assert_eq!(code(history.ask(most, |_| ())), Ok(()));
    assert_eq!(code(history.ask(Duration::from_secs(60), |_| panic!("a fault"))), Err("unknown"));
    assert_eq!(code(history.ask(most, |_| ())), Ok(()));

    let (go_on, waiting) = mpsc::channel::<()>();
    let late = history.ask(most, move |_| waiting.recv().unwrap());
    let Err(Unanswered::Late(answer)) = late else { panic!("it was answered") };
    let since = std::time::Instant::now();
    assert_eq!(code(history.ask(Duration::from_secs(60), |_| ())), Err("ETIMEDOUT"));
    assert!(since.elapsed() < Duration::from_secs(5));
    go_on.send(()).unwrap();
    answer.recv().unwrap();
    // Asked again as soon as that one has come.
    while history.ask(Duration::from_secs(60), |_| ()).is_err() {
        assert!(since.elapsed() < Duration::from_secs(5), "it is never asked again");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// What a drive that was mounted anew can do to a call that was under way: the
/// history then has its lock for good. Here a pipe that nobody writes to.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_history_stuck_on_its_drive_holds_up_no_save() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    store.write("Plan.md", "one".into(), None, someone()).await.unwrap();
    let lock = store.root().join(".spacelink/history/watch.1a2b3c4d.lock");
    let held = fs::read(&lock).unwrap();
    fs::remove_file(&lock).unwrap();
    assert!(std::process::Command::new("mkfifo").arg(&lock).status().unwrap().success());

    fs::write(store.root().join("Plan.md"), "two").unwrap();
    let since = std::time::Instant::now();
    store.changed_outside("Plan.md").await.unwrap();
    for text in ["three", "four", "five"] {
        assert!(store.write("Plan.md", text.into(), None, someone()).await.unwrap().changed);
    }
    let refused = message(store.write("Plan.md", "six".into(), None, &ai).await);
    let sentence = "The change was not saved, because its history could not be kept. (ETIMEDOUT)";
    assert_eq!(refused, (503, sentence.to_string()));
    assert_eq!(on_disk(&store, "Plan.md"), "five");
    assert_eq!(temp_files(store.root()), Vec::<String>::new());
    let working = store.history_working().await.unwrap().unwrap();
    assert!(!working.working && working.problem.unwrap().contains("(ETIMEDOUT)"));
    assert_eq!(message(store.forget("Plan.md", someone(), |_, _| true).await).0, 503);
    assert_eq!(message(store.ask_history(|_| Ok(())).await).0, 503);
    assert!(since.elapsed() < Duration::from_secs(4), "{:?}", since.elapsed());

    // It answers after all, and goes on. Opened both ways a pipe waits for nobody.
    let mut pipe = fs::OpenOptions::new().read(true).write(true).open(&lock).unwrap();
    fs::remove_file(&lock).unwrap();
    fs::write(&lock, &held).unwrap();
    pipe.write_all(&held).unwrap();
    drop(pipe);
    while store.write("Plan.md", "seven".into(), None, &ai).await.is_err() {
        assert!(since.elapsed() < Duration::from_secs(20), "it is never asked again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(listed(&store, Some("Plan.md")).last().unwrap(), &(Action::Edit, ActorKind::Ai, Some("five".into())));
}

/// The hook is called when the history has the change and the disk has not yet.
#[tokio::test]
async fn a_change_the_disk_refuses_is_not_listed() {
    let folder: Arc<Mutex<Option<PathBuf>>> = Arc::default();
    let hook: BeforeChange = {
        let folder = Arc::clone(&folder);
        Arc::new(move |_: &str, _: &str| {
            if let Some(folder) = folder.lock().unwrap().take() {
                fs::remove_dir_all(folder).unwrap();
            }
        })
    };
    let (_dir, store) = kept(Some(hook));
    let ai = by(ActorKind::Ai);
    for by in [someone(), &ai] {
        for change in ["save", "rename"] {
            *folder.lock().unwrap() = Some(store.root().join("Gone"));
            let failed = match change {
                "save" => store.write("Gone/Note.md", "x".into(), None, by).await.map(drop),
                _ => store.rename("Home.md", "Gone/Home.md", by).await.map(drop),
            };
            assert!(failed.is_err(), "{change}");
        }
    }
    assert_eq!(listed(&store, None), []);
    assert!(store.root().join("Home.md").exists());
    // And the next one is.
    store.write("Gone/Note.md", "x".into(), None, someone()).await.unwrap();
    assert_eq!(listed(&store, None), [(Action::Create, ActorKind::Person, None)]);
}

#[tokio::test]
async fn a_change_made_beside_the_server_is_kept_and_its_own_are_not_told_twice() {
    let (_dir, store) = kept(None);
    store.write("Plan.md", "one".into(), None, someone()).await.unwrap();
    store.changed_outside("Plan.md").await.unwrap();
    assert_eq!(listed(&store, Some("Plan.md")).len(), 1);
    fs::write(store.root().join("Plan.md"), "two").unwrap();
    store.changed_outside("Plan.md").await.unwrap();
    assert_eq!(listed(&store, Some("Plan.md"))[1], (Action::Edit, ActorKind::Outside, Some("one".into())));
    // A folder is no change of a file, whatever its name.
    store.changed_outside("Ideas").await.unwrap();
    fs::create_dir(store.root().join("Folder.md")).unwrap();
    store.changed_outside("Folder.md").await.unwrap();
    assert_eq!(listed(&store, None).len(), 2);
}

#[tokio::test]
async fn what_is_forgotten_is_no_longer_listed() {
    let (_dir, store) = kept(None);
    store.write("Plan.md", "one".into(), None, someone()).await.unwrap();
    store.write("Other.md", "one".into(), None, someone()).await.unwrap();
    assert_eq!(store.forget("Plan.md", someone(), |_, _| true).await.unwrap(), ("Plan.md".to_string(), 1));
    assert_eq!(listed(&store, Some("Plan.md")), []);
    assert_eq!(listed(&store, None).len(), 1);
    assert_eq!(on_disk(&store, "Plan.md"), "one");
}

fn accepting(proposal: &Proposal, edited: bool) -> By {
    let accepts = Some(Accepted { proposal: proposal.id.clone(), by: someone().actor.clone(), edited });
    By { accepts, ..by(ActorKind::Ai) }
}

/// The path of each suggestion, and what became of it, oldest first.
fn suggested(store: &VaultStore) -> Vec<(String, Option<Outcome>)> {
    let page = store.history().unwrap().history().suggestions(&proposals::Query::default(), &|_| true, None).unwrap();
    let all = page.proposals.into_iter().rev();
    all.map(|one| (one.proposal.path, one.settled.map(|settled| settled.result))).collect()
}

fn kept_as(suggestion: Suggestion) -> Proposal {
    let Suggestion::Kept { proposal, .. } = suggestion else { panic!("{suggestion:?}") };
    *proposal
}

/// Whatever would refuse the change refuses the suggestion of it, in the same
/// words, and none of it touches the notes.
#[tokio::test]
async fn a_change_that_is_only_suggested_is_refused_as_the_change_would_be() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    let home = on_disk(&store, "Home.md");
    let before = store.list().await.unwrap();
    let write = async |path: &str, text: &str, expected: Option<&str>| {
        store.write_as(path, Bytes::from(text.to_string()), expected, &ai, How::Suggest).await
    };
    let same = write("Home.md", &home, Some("*")).await.unwrap();
    assert_eq!((same.changed, same.suggestion), (false, Suggestion::None));
    assert_eq!(message(write("Home.md", "x", Some("*")).await), (409, ALREADY_EXISTS.to_string()));
    assert_eq!(current_hash(write("Home.md", "x", Some("0")).await), hash(&home));
    assert_eq!(
        message(write("Home.md/x.md", "x", None).await),
        message(Err::<(), _>(cannot_be_created("Home.md/x.md")))
    );
    assert_eq!(message(write("Home.md/a/b/x.md", "x", None).await).0, 400);
    assert_eq!(message(write("Ideas", "x", None).await), message(Err::<(), _>(is_a_folder("Ideas"))));
    let remove = async |path: &str, expected: Option<&str>| store.remove_as(path, expected, &ai, How::Suggest).await;
    assert_eq!(message(remove("None.md", None).await), message(Err::<(), _>(not_in_vault("None.md"))));
    assert_eq!(current_hash(remove("Home.md", Some("0")).await), hash(&home));
    let rename = async |from: &str, to: &str| store.rename_as(from, to, None, &ai, How::Suggest).await;
    assert_eq!(message(rename("None.md", "x.md").await).0, 404);
    assert_eq!(message(rename("Home.md", "Ideas/Seed.md").await).0, 409);
    assert_eq!(message(rename("Home.md", "Ideas/Seed.md/Home.md").await).0, 400);
    let stale = store.rename_as("Home.md", "House.md", Some("0"), &ai, How::Suggest).await;
    assert_eq!(current_hash(stale), hash(&home));
    assert_eq!(suggested(&store), []);

    kept_as(write("New/Deep/Note.md", "x", Some("*")).await.unwrap().suggestion);
    kept_as(remove("Home.md", Some(&hash(&home))).await.unwrap().suggestion);
    let moved = kept_as(rename("Home.md", "New/Home.md").await.unwrap().suggestion);
    assert_eq!((moved.base, moved.after), (Some(hash(&home)), None));
    assert_eq!(suggested(&store).len(), 3);
    assert_eq!(store.list().await.unwrap(), before);
    assert!(!store.root().join("New").exists());
    assert_eq!(listed(&store, None), []);
}

#[tokio::test]
async fn an_accepted_suggestion_is_settled_with_the_change_and_never_twice() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    let suggest = async |path: &str, text: &str| {
        kept_as(store.write_as(path, Bytes::from(text.to_string()), None, &ai, How::Suggest).await.unwrap().suggestion)
    };
    let plan = suggest("Plan.md", "suggested").await;
    // It waits on while the note is not what the person saw.
    store.write("Plan.md", "typed".into(), None, someone()).await.unwrap();
    let accept = accepting(&plan, true);
    let stale = store.write("Plan.md", "merged".into(), Some("*"), &accept).await;
    assert_eq!(current_hash(stale), hash("typed"));
    assert_eq!(suggested(&store), [("Plan.md".to_string(), None)]);
    let done = store.write("Plan.md", "merged".into(), Some(&hash("typed")), &accept).await.unwrap();
    let entry = done.entry.unwrap();
    assert_eq!((entry.proposal, entry.edited, entry.action), (Some(plan.id.clone()), true, Action::Edit));
    assert_eq!(done.suggestion, Suggestion::Accepted(Box::new(plan)));
    // Once more, since the answer was lost, and then with another text.
    let again = store.write("Plan.md", "merged".into(), Some(&hash("typed")), &accept).await.unwrap();
    assert_eq!((again.changed, again.entry, again.suggestion), (false, None, Suggestion::None));
    let other = message(store.write("Plan.md", "other".into(), Some("0"), &accept).await);
    assert_eq!(other, (409, "That suggestion was already accepted.".to_string()));

    // A note that says so already settles it too.
    let home = suggest("Home.md", "better").await;
    store.write("Home.md", "better".into(), None, someone()).await.unwrap();
    let as_it_is = store.write("Home.md", "better".into(), Some("0"), &accepting(&home, false)).await.unwrap();
    assert_eq!((as_it_is.changed, as_it_is.suggestion), (false, Suggestion::Accepted(Box::new(home))));

    let gone = store.remove_as("Plan.md", None, &ai, How::Suggest).await.unwrap();
    let accept = accepting(&kept_as(gone.suggestion), false);
    assert!(store.remove("Plan.md", None, &accept).await.unwrap().changed);
    assert!(!store.remove("Plan.md", None, &accept).await.unwrap().changed);
    store.write("Plan.md", "made anew".into(), None, someone()).await.unwrap();
    assert_eq!(message(store.remove("Plan.md", None, &accept).await).0, 409);
    assert_eq!(on_disk(&store, "Plan.md"), "made anew");
    // Somebody else deleted it first, which is all that was asked for.
    store.write("Old.md", "x".into(), None, someone()).await.unwrap();
    let gone = store.remove_as("Old.md", None, &ai, How::Suggest).await.unwrap();
    store.remove("Old.md", None, someone()).await.unwrap();
    let (old, accept) = (store.root().join("Old.md"), accepting(&kept_as(gone.suggestion), false));
    // A disk that cannot look has not said that it is gone.
    store.disk.unreadable.lock().unwrap().insert(old.clone());
    assert_eq!(message(store.remove("Old.md", None, &accept).await).0, 404);
    assert_eq!(suggested(&store).last().unwrap(), &("Old.md".to_string(), None));
    store.disk.unreadable.lock().unwrap().remove(&old);
    let gone = store.remove("Old.md", None, &accept).await.unwrap();
    assert!(!gone.changed && gone.entry.is_none() && matches!(gone.suggestion, Suggestion::Accepted(_)));

    let moved = store.rename_as("Plan.md", "Later/Plan.md", None, &ai, How::Suggest).await.unwrap();
    let accept = accepting(&kept_as(moved.suggestion), false);
    // Another text than the person saw is not moved to where the AI may not write.
    store.write("Plan.md", "swapped".into(), None, &ai).await.unwrap();
    let rename =
        async |expected: &str| store.rename_as("Plan.md", "Later/Plan.md", Some(expected), &accept, How::Make).await;
    assert_eq!(current_hash(rename(&hash("made anew")).await), hash("swapped"));
    let plan = store.root().join("Plan.md");
    store.disk.unreadable.lock().unwrap().insert(plan.clone());
    assert_eq!(current_hash(rename("").await), "");
    store.disk.unreadable.lock().unwrap().remove(&plan);
    assert_eq!(suggested(&store).last().unwrap(), &("Later/Plan.md".to_string(), None));
    assert!(rename(&hash("swapped")).await.unwrap().changed);
    assert!(!rename(&hash("swapped")).await.unwrap().changed);
    assert!(suggested(&store).iter().all(|(_, end)| *end == Some(Outcome::Accepted)));
    assert_eq!(suggested(&store).len(), 5);
}

#[tokio::test]
async fn an_accepted_suggestion_the_disk_refuses_waits_again() {
    let folder: Arc<Mutex<Option<PathBuf>>> = Arc::default();
    let hook: BeforeChange = {
        let folder = Arc::clone(&folder);
        Arc::new(move |_: &str, _: &str| {
            if let Some(folder) = folder.lock().unwrap().take() {
                fs::remove_dir_all(folder).unwrap();
            }
        })
    };
    let (_dir, store) = kept(Some(hook));
    let ai = by(ActorKind::Ai);
    let note = store.write_as("Gone/Note.md", "x".into(), None, &ai, How::Suggest).await.unwrap();
    let moved = store.rename_as("Home.md", "Gone/Home.md", None, &ai, How::Suggest).await.unwrap();
    let [note, moved] = [note.suggestion, moved.suggestion].map(|one| accepting(&kept_as(one), false));
    for turn in 0..2 {
        if turn == 0 {
            *folder.lock().unwrap() = Some(store.root().join("Gone"));
        }
        assert_eq!(store.write("Gone/Note.md", "x".into(), Some("*"), &note).await.is_ok(), turn == 1);
        if turn == 0 {
            *folder.lock().unwrap() = Some(store.root().join("Gone"));
        }
        assert_eq!(store.rename("Home.md", "Gone/Home.md", &moved).await.is_ok(), turn == 1);
        assert_eq!(suggested(&store).iter().filter(|(_, end)| end.is_none()).count(), if turn == 0 { 2 } else { 0 });
        assert_eq!(listed(&store, None).len(), 2 * turn);
    }
}

/// Whoever suggested it was told that it was not kept.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_suggestion_that_is_kept_too_late_does_not_wait() {
    let (_dir, store) = kept(None);
    let ai = by(ActorKind::Ai);
    store.write("Plan.md", "one".into(), None, someone()).await.unwrap();
    let lock = store.root().join(".spacelink/history/watch.1a2b3c4d.lock");
    let held = fs::read(&lock).unwrap();
    fs::remove_file(&lock).unwrap();
    assert!(std::process::Command::new("mkfifo").arg(&lock).status().unwrap().success());
    // Something waits for that pipe with the lock of the history.
    let slow = store.history().unwrap().clone();
    std::thread::spawn(move || slow.history().catch_up());
    tokio::time::sleep(Duration::from_millis(50)).await;
    fs::write(store.root().join("Plan.md"), "two").unwrap();
    store.changed_outside("Plan.md").await.unwrap();
    let refused = message(store.write_as("New.md", "x".into(), None, &ai, How::Suggest).await);
    assert_eq!(refused, (503, "The suggestion could not be kept, and nothing was changed.".to_string()));

    let mut pipe = fs::OpenOptions::new().read(true).write(true).open(&lock).unwrap();
    fs::remove_file(&lock).unwrap();
    fs::write(&lock, &held).unwrap();
    pipe.write_all(&held).unwrap();
    drop(pipe);
    let since = std::time::Instant::now();
    while store.write_as("New.md", "y".into(), None, &ai, How::Suggest).await.is_err() {
        assert!(since.elapsed() < Duration::from_secs(20), "it is never asked again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let waiting: Vec<_> = suggested(&store).into_iter().filter(|(_, end)| end.is_none()).collect();
    assert_eq!(waiting.len(), 1, "{:?}", suggested(&store));
}
