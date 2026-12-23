//! What an assistant can do with a real vault, with the app running and closed.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use spacelink_memory::access::{Access, Level};
use spacelink_memory::{Memory, Place, Settings, turn};
use spacelink_server::{RunningServer, ServerConfig, WatchMode};

const TOKEN: &str = "a-token-that-is-long-enough-0123456789";

struct Bench {
    folder: tempfile::TempDir,
    settings: Arc<Mutex<Settings>>,
}

impl Bench {
    fn new(level: Level) -> Bench {
        Bench::hiding(level, &[])
    }

    fn hiding(level: Level, hidden: &[&str]) -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("notes");
        fs::create_dir(&root).unwrap();
        let hidden: Vec<String> = hidden.iter().map(|h| h.to_string()).collect();
        let place =
            Place::Here { root, port: 0, token: TOKEN.into(), lock: folder.path().join("config/assistant.lock") };
        let settings = Settings { access: Access::new(level, "Memory", &hidden), place };
        Bench { folder, settings: Arc::new(Mutex::new(settings)) }
    }

    fn root(&self) -> PathBuf {
        self.folder.path().join("notes")
    }

    fn memory(&self) -> Memory {
        let settings = self.settings.clone();
        Memory::new(Box::new(move || Ok(settings.lock().unwrap().clone())))
    }

    fn put(&self, path: &str, text: impl AsRef<[u8]>) {
        let path = self.root().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn get(&self, path: &str) -> String {
        fs::read_to_string(self.root().join(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
    }

    fn files(&self) -> Vec<String> {
        fn walk(at: &Path, root: &Path, found: &mut Vec<String>) {
            for entry in fs::read_dir(at).unwrap() {
                let path = entry.unwrap().path();
                let name = path.file_name().unwrap().to_str().unwrap();
                if path.is_dir() {
                    walk(&path, root, found);
                } else if !name.starts_with('.') {
                    found.push(path.strip_prefix(root).unwrap().to_str().unwrap().replace('\\', "/"));
                }
            }
        }
        let mut found = Vec::new();
        walk(&self.root(), &self.root(), &mut found);
        found.sort();
        found
    }

    /// The app: its server on a port the settings name.
    fn app(&self) -> App {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let config = ServerConfig {
            vault: self.root(),
            token: TOKEN.into(),
            accounts_file: None,
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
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
    fn quit(self) {
        self.runtime.block_on(self.server.shutdown());
    }

    /// Adds a line the way the app's window saves: over the version it has.
    fn window_adds(&self, path: &str, line: &str) -> bool {
        let url = format!("http://{}/api/file?path={path}", self.server.local_addr());
        let allowed = format!("Bearer {TOKEN}");
        let Ok(mut there) = ureq::get(&url).header("authorization", &allowed).call() else { return false };
        let version = there.headers()["etag"].to_str().unwrap().to_string();
        let text = format!("{}{line}\n", there.body_mut().read_to_string().unwrap());
        ureq::put(&url).header("authorization", &allowed).header("if-match", &version).send(&text).is_ok()
    }
}

/// The version read_note gave.
fn version(read: &str) -> String {
    read.split("version ").nth(1).unwrap().split([',', ')']).next().unwrap().to_string()
}

#[test]
fn what_is_remembered_is_recalled_with_the_app_closed_and_running() {
    let bench = Bench::new(Level::Read);
    let memory = bench.memory();
    assert!(memory.overview(None).unwrap().contains("Nothing is remembered yet"));

    let said = memory.remember("Likes green tea, not coffee.", Some("About me")).unwrap();
    assert_eq!(said, "Remembered in Memory/About me.md.");
    let note = bench.get("Memory/About me.md");
    assert!(note.starts_with("# About me\n\n- 20"), "{note}");
    assert!(note.ends_with(": Likes green tea, not coffee.\n"), "{note}");

    // The app starts, and stops again: the same memory each time.
    let app = bench.app();
    assert_eq!(memory.remember("Works in Jakarta.", Some("about me")).unwrap(), "Remembered in Memory/About me.md.");
    let found = memory.recall("tea likes", None, None).unwrap();
    assert!(found.contains("## Memory/About me.md") && found.contains("Likes green tea"), "{found}");
    app.quit();
    assert_eq!(memory.remember("Works in Jakarta.", Some("About me")).unwrap(), "Memory/About me.md already says so.");
    assert_eq!(bench.get("Memory/About me.md").lines().count(), 4);
    let told = memory.overview(None).unwrap();
    assert!(told.contains("Works in Jakarta.") && told.contains("change only those in `Memory/`"), "{told}");
    assert_eq!(bench.files(), ["Memory/About me.md"]);
}

#[test]
fn a_conversation_is_saved_and_a_second_summary_is_added() {
    let bench = Bench::new(Level::Memory);
    let memory = bench.memory();
    let said = memory.save_conversation("Trip: Bali?", "Going in May.\n\nSee [[About me]].").unwrap();
    let path = said.strip_prefix("Saved as ").unwrap().trim_end_matches('.').to_string();
    assert!(path.starts_with("Memory/Conversations/20") && path.ends_with(" Trip Bali.md"), "{path}");
    assert!(bench.get(&path).ends_with("# Trip Bali\n\nGoing in May.\n\nSee [[About me]].\n"));
    memory.save_conversation("Trip Bali", "Going in June instead.").unwrap();
    memory.save_conversation("Trip Bali", "Going in June instead.").unwrap();
    let text = bench.get(&path);
    assert!(text.contains("Going in May.") && text.matches("Going in June instead.").count() == 1, "{text}");
    assert!(memory.overview(None).unwrap().contains(&path));
}

#[test]
fn nothing_is_saved_over_a_version_that_was_not_read() {
    for running in [false, true] {
        let bench = Bench::new(Level::Full);
        let app = running.then(|| bench.app());
        let memory = bench.memory();
        bench.put("Plan.md", "first\n");
        let read = memory.read_note("plan", 0, None).unwrap();
        let old = version(&read);
        bench.put("Plan.md", "first\nadded by the reader\n");
        assert!(memory.write_note("Plan.md", "mine", Some(&old)).unwrap_err().contains("changed since you read it"));
        assert!(memory.write_note("Plan", "mine", None).unwrap_err().contains("exists already"));
        assert!(memory.write_note("PLAN.md", "mine", None).unwrap_err().contains("exists already"));
        assert!(memory.write_note("Plan.md", "mine", Some("")).unwrap_err().contains("exists already"));
        assert!(memory.write_note("Plan.md", "mine", Some("a")).is_err());
        assert_eq!(bench.get("Plan.md"), "first\nadded by the reader\n");

        memory.edit_note("Plan.md", "first", "second", false).unwrap();
        assert_eq!(bench.get("Plan.md"), "second\nadded by the reader\n");
        let new = version(&memory.read_note("Plan.md", 0, None).unwrap());
        memory.write_note("Plan.md", "whole\n", Some(&new)).unwrap();
        assert_eq!(bench.get("Plan.md"), "whole\n");
        memory.write_note("New/Place", "x\n", None).unwrap();
        assert_eq!(bench.files(), ["New/Place.md", "Plan.md"]);
        if let Some(app) = app {
            app.quit();
        }
    }
}

#[test]
fn assistants_at_the_same_note_at_once_lose_nothing() {
    for running in [false, true] {
        let bench = Bench::new(Level::Read);
        let app = running.then(|| bench.app());
        std::thread::scope(|scope| {
            for who in 0..4 {
                let memory = bench.memory();
                scope.spawn(move || {
                    for n in 0..12 {
                        // The answer says whether it was saved; a refusal is tried again.
                        while memory.remember(&format!("fact {who}-{n}."), Some("Busy")).is_err() {}
                    }
                });
            }
        });
        let text = bench.get("Memory/Busy.md");
        for who in 0..4 {
            for n in 0..12 {
                assert_eq!(text.matches(&format!("fact {who}-{n}.")).count(), 1, "running: {running}\n{text}");
            }
        }
        if let Some(app) = app {
            app.quit();
        }
    }
}

/// The app starts and stops in a turn of its own (`src-tauri/src/app.rs`): else
/// one assistant is still writing through a server of its own when the next,
/// or the app's window, writes through the app's.
#[test]
fn nothing_is_lost_while_the_app_starts_and_stops() {
    let bench = Bench::new(Level::Read);
    let lock = bench.folder.path().join("config/assistant.lock");
    bench.put("Memory/Busy.md", "# Busy\n");
    let done = AtomicBool::new(false);
    let facts: Vec<String> = std::thread::scope(|scope| {
        let writers: Vec<_> = (0..3)
            .map(|who| {
                let (memory, done) = (bench.memory(), &done);
                scope.spawn(move || {
                    let mut saved = Vec::new();
                    for n in 0.. {
                        if done.load(Ordering::SeqCst) {
                            break;
                        }
                        let fact = format!("fact {who}-{n}.");
                        if memory.remember(&fact, Some("Busy")).is_ok() {
                            saved.push(fact);
                        }
                        // No model is quicker, and the app gets its turn.
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    saved
                })
            })
            .collect();
        let (mut typed, mut by_hand) = (Vec::new(), 0);
        let until = Instant::now() + Duration::from_secs(8);
        while Instant::now() < until {
            let held = turn::take(&lock, Duration::from_secs(30)).unwrap().unwrap();
            let app = bench.app();
            drop(held);
            for _ in 0..12 {
                by_hand += 1;
                let line = format!("by hand {by_hand}.");
                if app.window_adds("Memory/Busy.md", &line) {
                    typed.push(line);
                }
            }
            let held = turn::take(&lock, Duration::from_secs(30)).unwrap().unwrap();
            app.quit();
            drop(held);
            std::thread::sleep(Duration::from_millis(60));
        }
        done.store(true, Ordering::SeqCst);
        assert!(typed.len() > 30, "{}", typed.len());
        writers.into_iter().flat_map(|writer| writer.join().unwrap()).chain(typed).collect()
    });
    assert!(facts.len() > 30, "{}", facts.len());
    let text = bench.get("Memory/Busy.md");
    let lost: Vec<&String> = facts.iter().filter(|fact| !text.contains(fact.as_str())).collect();
    assert!(lost.is_empty(), "{} of {} lost: {lost:?}", lost.len(), facts.len());
}

#[test]
fn a_note_is_replaced_whole_only_when_all_of_it_was_read() {
    let bench = Bench::new(Level::Full);
    let memory = bench.memory();
    // An edit lands in newer text than was read, and says so.
    bench.put("Plan.md", "step one\nstep two\n");
    memory.read_note("Plan.md", 0, None).unwrap();
    bench.put("Plan.md", "step one\nstep two\nby the reader\n");
    let said = memory.edit_note("Plan.md", "step one", "step 1", false).unwrap();
    assert!(!said.contains("version") && said.contains("read it before you replace it"), "{said}");
    // Another assistant tells the version.
    let known = version(&bench.memory().read_note("Plan.md", 0, None).unwrap());
    assert!(memory.write_note("Plan.md", "x", Some(&known)).unwrap_err().contains("not read all"));
    assert_eq!(bench.get("Plan.md"), "step 1\nstep two\nby the reader\n");
    // Read, edited, replaced: nothing in it is unknown.
    memory.read_note("Plan.md", 0, None).unwrap();
    let said = memory.edit_note("Plan.md", "step two", "step 2", false).unwrap();
    let said = memory.write_note("Plan.md", "new\n", Some(&version(&said))).unwrap();
    memory.write_note("Plan.md", "newer\n", Some(&version(&said))).unwrap();
    assert_eq!(bench.get("Plan.md"), "newer\n");

    let whole: String = (0..2000).map(|n| format!("A line of the diary, {n}.\n")).collect();
    bench.put("Long.md", &whole);
    let read = memory.read_note("Long.md", 0, None).unwrap();
    let why = memory.write_note("Long.md", "short", Some(&version(&read))).unwrap_err();
    assert!(why.contains("not read all"), "{why}");
    // The end alone does not make it whole, nor do parts of two versions.
    memory.read_note("Long.md", whole.len() - 20, None).unwrap();
    assert!(memory.write_note("Long.md", "short", Some(&version(&read))).is_err());
    assert_eq!(bench.get("Long.md"), whole);
    let mut at = 0;
    while let Some(next) = memory.read_note("Long.md", at, None).unwrap().split("again with offset ").nth(1) {
        at = next.split(' ').next().unwrap().parse().unwrap();
    }
    memory.write_note("Long.md", "short", Some(&version(&read))).unwrap();
    assert_eq!(bench.get("Long.md"), "short");
}

#[test]
fn a_topic_is_found_as_the_overview_shows_it() {
    let bench = Bench::new(Level::Read);
    bench.put("Memory/About me.md", "# About me\n");
    bench.put("Memory/Work/Plan.md", "# Plan\n");
    bench.put("Plan.md", "not in the memory\n");
    let memory = bench.memory();
    for (nth, topic) in ["About me", "Memory/About me.md", "memory/about me", "/Memory/About me"].iter().enumerate() {
        let said = memory.remember(&format!("fact {nth}"), Some(topic)).unwrap();
        assert_eq!(said, "Remembered in Memory/About me.md.", "{topic}");
    }
    for (nth, topic) in ["Memory/Work/Plan.md", "Work/Plan"].iter().enumerate() {
        let said = memory.remember(&format!("fact {nth}"), Some(topic)).unwrap();
        assert_eq!(said, "Remembered in Memory/Work/Plan.md.", "{topic}");
    }
    assert_eq!(memory.remember("x", Some("Memory/Trip: Bali")).unwrap(), "Remembered in Memory/Trip Bali.md.");
    assert!(bench.get("Memory/Trip Bali.md").starts_with("# Trip Bali\n"));
    assert_eq!(memory.remember("x", Some("Plan")).unwrap(), "Remembered in Memory/Plan.md.");
    assert_eq!(memory.remember("x", Some("../..")).unwrap(), "Remembered in Memory/General.md.");
    assert_eq!(memory.remember("y", None).unwrap(), "Remembered in Memory/General.md.");
    assert_eq!(bench.get("Plan.md"), "not in the memory\n");
}

#[test]
fn what_was_true_can_be_true_again() {
    let bench = Bench::new(Level::Read);
    let memory = bench.memory();
    for fact in ["Lives in Jakarta.", "Lives in Bandung.", "Lives in Jakarta.", "Lives in Jakarta."] {
        memory.remember(fact, None).unwrap();
    }
    let text = bench.get("Memory/General.md");
    assert!(text.ends_with(": Lives in Jakarta.\n") && text.lines().count() == 5, "{text}");

    for summary in ["We take the flat.", "We do not. It was said: We take the flat. No more.", "We take the flat."] {
        memory.save_conversation("Flat", summary).unwrap();
    }
    let said = memory.save_conversation("Flat", "We take the flat.").unwrap();
    let path = said.strip_prefix("It is saved there already: ").unwrap().trim_end_matches('.');
    let text = bench.get(path);
    assert!(text.ends_with("\n\nWe take the flat.\n") && text.matches("\n## ").count() == 2, "{text}");
}

#[cfg(target_os = "linux")]
#[test]
fn of_two_names_that_differ_in_case_the_one_asked_is_changed() {
    let bench = Bench::new(Level::Full);
    for name in ["Todo.md", "todo.md", "Memory/Kir.md", "Memory/K\u{131}r.md"] {
        bench.put(name, format!("- of {name}\n"));
    }
    let memory = bench.memory();
    memory.edit_note("todo", "of", "changed in", false).unwrap();
    memory.remember("Trip", Some("K\u{131}r")).unwrap();
    assert_eq!(
        (bench.get("Todo.md"), bench.get("todo.md")),
        ("- of Todo.md\n".into(), "- changed in todo.md\n".into())
    );
    assert_eq!(bench.get("Memory/Kir.md"), "- of Memory/Kir.md\n");
    assert!(bench.get("Memory/K\u{131}r.md").ends_with(": Trip\n"));
    let read = memory.read_note("todo.md", 0, None).unwrap();
    memory.write_note("todo.md", "x", Some(&version(&read))).unwrap();
    assert_eq!(bench.get("todo.md"), "x");
}

#[cfg(target_os = "linux")]
#[test]
fn a_new_note_goes_to_the_folder_that_is_there() {
    let bench = Bench::new(Level::Full);
    bench.put("memory/Food.md", "- likes rice\n");
    bench.put("Work/sub/Plan.md", "x\n");
    let memory = bench.memory();
    memory.remember("likes tea", Some("Drinks")).unwrap();
    memory.write_note("MEMORY/Trip.md", "To Bali.\n", None).unwrap();
    memory.write_note("work/SUB/New.md", "x\n", None).unwrap();
    memory.write_note("work/other/New.md", "x\n", None).unwrap();
    memory.save_conversation("Talk", "We talked.").unwrap();
    for path in bench.files() {
        assert!(path.starts_with("memory/") || path.starts_with("Work/"), "{path}");
    }
    assert!(bench.files().contains(&"Work/sub/New.md".to_string()));
    // One of two folders that are there is the one that is named.
    bench.put("work/Own.md", "x\n");
    memory.write_note("work/Second.md", "x\n", None).unwrap();
    assert_eq!(bench.get("work/Second.md"), "x\n");
}

#[test]
fn what_was_said_is_shown_before_who_was_there() {
    let bench = Bench::new(Level::Read);
    for nth in 0..60 {
        let said = if nth == 41 { "Maya proposed Meilisearch." } else { "Nothing new." };
        let text = format!("---\ntype: meeting\nattendees: [Maya, Budi]\n---\n{said} {}\n", "And so on. ".repeat(30));
        bench.put(&format!("Meetings/{nth}.md"), text);
    }
    let answer = bench.memory().recall("Maya", None, None).unwrap();
    assert!(answer.contains("Meilisearch") && answer.contains("more left out"), "{answer}");
    assert!(answer.matches("attendees:").count() <= 8, "{answer}");
}

#[test]
fn an_answer_says_where_it_looked_and_shows_what_matched() {
    let bench = Bench::new(Level::Read);
    bench.put("Work/Plan.md", "Launch in May.\n");
    bench.put("Empty zebra.md", "");
    let facts: String = (0..18).map(|n| format!("- 2026-01-02: an ordinary fact, number {n}.\n")).collect();
    bench.put("Memory/About me.md", format!("{facts}- 2026-01-03: Allergic to peanuts.\n"));
    let memory = bench.memory();
    for folder in ["Works", "Plan"] {
        let said = memory.recall("launch", Some(folder), None).unwrap();
        assert!(said.contains(&format!("no notes in \"{folder}\" you can read")), "{said}");
    }
    assert!(memory.recall("zebra", Some("Work"), None).unwrap().contains("in that folder"));
    assert!(memory.recall("zebra", None, None).unwrap().starts_with("## Empty zebra.md ("));
    for budget in [200, 300, 400, 2000] {
        let said = memory.recall("peanuts", None, Some(budget)).unwrap();
        assert!(said.contains("Allergic to peanuts."), "{budget}: {said}");
    }
}

#[cfg(unix)]
#[test]
fn a_folder_the_system_keeps_closed_is_not_called_gone() {
    use std::os::unix::fs::PermissionsExt;
    let bench = Bench::new(Level::Read);
    let mode = |mode| fs::set_permissions(bench.root(), fs::Permissions::from_mode(mode)).unwrap();
    mode(0o311);
    // Root reads it all the same.
    let closed = fs::read_dir(bench.root()).is_err();
    let said = bench.memory().overview(None);
    mode(0o755);
    if closed {
        let why = said.unwrap_err();
        assert!(why.contains("does not let this AI app read") && !why.contains(".."), "{why}");
    }
}

#[test]
fn an_assistant_never_learns_of_what_it_may_not_see() {
    let bench = Bench::hiding(Level::Read, &["Private", "Work/Salaries"]);
    bench.put("Private/Diary.md", "zebra secret [[Plan]]");
    bench.put("Work/Salaries.md", "zebra numbers");
    bench.put("Work/Plan.md", "zebra plan, see [[Diary]] and [[Private/Diary]]");
    let memory = bench.memory();
    let everything = [
        memory.overview(None).unwrap(),
        memory.list_notes(None, 0, 50).unwrap(),
        memory.recall("zebra", None, None).unwrap(),
        memory.recall("zebra", Some("Private"), None).unwrap(),
        memory.list_notes(Some("private"), 0, 50).unwrap(),
    ]
    .join("\n");
    assert!(everything.contains("Work/Plan.md") && everything.contains(": 1 note."), "{everything}");
    for hidden in ["secret", "numbers", "Salaries", "Private/Diary.md"] {
        assert!(!everything.contains(hidden), "{hidden}: {everything}");
    }
    let links = memory.links("Plan").unwrap();
    assert!(links.contains("[[Diary]] (no such note)") && links.contains("Linked from:\n- nothing"), "{links}");
    // The same words as for a note that is not there.
    for (path, other) in [("Private/Diary.md", "Private/None.md"), ("private/diary", "private/none")] {
        let hidden = memory.read_note(path, 0, None).unwrap_err();
        assert_eq!(hidden.replace(path, other), memory.read_note(other, 0, None).unwrap_err());
        let hidden = memory.write_note(path, "x", None).unwrap_err();
        assert_eq!(hidden.replace(path, other), memory.write_note(other, "x", None).unwrap_err());
    }

    // Reading is not writing.
    for path in ["Work/Plan.md", "Memory/../Work/Plan.md", "Memory\\..\\Work\\Plan.md", "/Work/Plan.md", "Memory.md"] {
        assert!(memory.write_note(path, "x", None).is_err(), "{path}");
        assert!(memory.edit_note(path, "zebra", "x", false).is_err(), "{path}");
    }
    assert!(bench.get("Work/Plan.md").starts_with("zebra plan"));

    // A switch turned counts for the next call.
    bench.settings.lock().unwrap().access = Access::new(Level::Memory, "Memory", &[]);
    assert!(memory.recall("zebra", None, None).unwrap().starts_with("Nothing about"));
    assert!(memory.read_note("Work/Plan.md", 0, None).is_err());
}

#[test]
fn a_note_is_read_in_parts_that_make_the_whole() {
    let bench = Bench::new(Level::Read);
    let whole: String = (0..900).map(|n| format!("Line {n} — é\n")).collect();
    bench.put("Long.md", &whole);
    let memory = bench.memory();
    let (mut text, mut offset) = (String::new(), 0);
    loop {
        let read = memory.read_note("Long.md", offset, Some(400)).unwrap();
        let (head, part) = read.split_once("\n---\n").unwrap();
        text.push_str(part);
        let Some(next) = head.split("again with offset ").nth(1) else { break };
        offset = next.split(' ').next().unwrap().parse().unwrap();
    }
    assert_eq!(text, whole);
}

#[test]
fn recall_keeps_to_its_size_and_follows_links() {
    let bench = Bench::new(Level::Read);
    bench.put("Kitchen.md", "# Budget\nThe kitchen may cost 4000. Ask [[Ana]].\n");
    bench.put("People/Ana.md", "Carpenter, number on the fridge.\n");
    for n in 0..60 {
        bench.put(&format!("Log/{n}.md"), format!("# Day {n}\n{}\n", "kitchen work went on. ".repeat(30)));
    }
    let memory = bench.memory();
    let found = memory.recall("kitchen budget", None, Some(500)).unwrap();
    assert!(found.starts_with("## Kitchen.md > Budget"), "{found}");
    assert!(found.contains("Linked notes: People/Ana.md"), "{found}");
    assert!(found.len() < 500 * 4, "{}", found.len());
    assert!(memory.recall("kitchen", Some("Log"), None).unwrap().starts_with("## Log/"));
}

#[test]
fn a_note_that_is_not_utf_8_is_left_alone() {
    let bench = Bench::new(Level::Full);
    let bytes = b"caf\xe9 zebra\n";
    bench.put("Old.md", bytes);
    for n in 0..50 {
        bench.put(&format!("{n}.md"), "x");
    }
    let memory = bench.memory();
    let read = memory.read_note("Old.md", 0, None);
    assert!(memory.edit_note("Old.md", "zebra", "x", false).is_err());
    if let Ok(read) = read {
        assert!(memory.write_note("Old.md", "x", Some(&version(&read))).is_err());
    }
    assert_eq!(fs::read(bench.root().join("Old.md")).unwrap(), bytes);
}

#[test]
fn a_folder_that_is_away_is_not_made_anew() {
    let bench = Bench::new(Level::Full);
    fs::remove_dir(bench.root()).unwrap();
    let memory = bench.memory();
    assert!(memory.remember("x", None).unwrap_err().contains("is not there right now"));
    assert!(!bench.root().exists());
}

#[test]
fn another_pcs_notes_need_its_address_and_token() {
    let bench = Bench::new(Level::Read);
    let app = bench.app();
    let address = format!("http://{}", app.server.local_addr());
    let elsewhere = |address: &str, token: &str| {
        bench.settings.lock().unwrap().place = Place::Elsewhere { address: address.into(), token: token.into() };
    };
    let memory = bench.memory();
    elsewhere(&address, TOKEN);
    memory.remember("From another PC.", None).unwrap();
    assert!(bench.get("Memory/General.md").contains("From another PC."));
    elsewhere(&address, "not the token");
    assert!(memory.overview(None).unwrap_err().contains("did not accept the access token"));
    app.quit();
    elsewhere(&address, TOKEN);
    assert!(memory.overview(None).unwrap_err().contains("does not answer"));
}

#[test]
fn another_vaults_server_on_the_port_is_not_taken_for_the_app() {
    let bench = Bench::new(Level::Read);
    let other = Bench::new(Level::Read);
    let app = other.app();
    bench.set_port(app.server.local_addr().port());
    if let Place::Here { token, .. } = &mut bench.settings.lock().unwrap().place {
        *token = "the token of this vault, not of that".into();
    }
    bench.memory().remember("Mine.", None).unwrap();
    assert_eq!((bench.files().len(), other.files().len()), (1, 0));
    app.quit();
}
