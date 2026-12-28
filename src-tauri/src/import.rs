//! Bringing in the notes of another app (the `spacelink-import` crate): from the
//! settings window, and as `spacelink-desktop import <folder>`.
//!
//! What comes in goes through the sync server like anything else the person writes
//! on this PC, so other devices, the history and the rules see it as that. The app
//! asks the server it runs; the command asks that one too while the app is open, and
//! else runs one of its own. Either takes its turn for each file (`assistant.lock`),
//! so that there are never two servers that write, and reads the settings anew: when
//! the notes folder is another one by then, it stops.

use std::cell::{Cell, RefCell};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use spacelink_import::{Counts, Ended, Import, NotPut, Put, Target, plain, today};
use spacelink_memory::turn;
use spacelink_server::common::util::random_base64url;
use spacelink_server::config::load_or_create_device;
use spacelink_server::vault::MAX_FILE_BYTES;
use spacelink_server::{RunningServer, ServerConfig, WatchMode};
use ureq::http::Response;
use ureq::{Agent, Body, RequestBuilder};

use crate::assistant::{self, config_path};
use crate::config::{self, Config, Role};

/// The program's first argument for the command.
const IMPORT: &str = "import";
/// The longest one file waits for its turn. Others change a note in a moment.
const TURN: Duration = Duration::from_secs(20);
/// After so long the others get a chance: they look every 5 milliseconds whether
/// the turn is free, and would wait for ever while one file follows the other.
const AT_ONCE: Duration = Duration::from_millis(50);
const PAUSE: Duration = Duration::from_millis(12);

const ELSEWHERE: &str = "Notes can be brought in on the PC that keeps them.";
const NOT_THERE: &str = "SpaceLink does not answer on this PC. Open it again, then try once more.";
const MOVED: &str = "The notes folder was changed meanwhile.";

/// The notes folder of this PC, through its sync server.
pub struct Notes {
    settings: PathBuf,
    /// The folder it all goes to. Another one ends it.
    root: PathBuf,
    agent: Agent,
    /// Whether a server of our own may take the place of the app's while that is
    /// closed. In the app there is no such thing.
    alone: bool,
    own: RefCell<Option<Own>>,
    /// When the others had their last chance to a turn.
    since: Cell<Instant>,
    /// Whether the last file could not be saved: two in a row are no accident.
    failed: Cell<bool>,
}

/// Where the server is, and what opens it.
struct Way {
    address: String,
    token: String,
}

impl Notes {
    /// `settings` is the settings file. `alone`: without the app.
    pub fn open(settings: &Path, alone: bool) -> Result<Notes, String> {
        let root = root_of(&config::peek(settings)?)?;
        let agent = Agent::config_builder()
            .http_status_as_error(false)
            // It is on this PC, and the token is for nobody else.
            .proxy(None)
            .max_redirects(0)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(120)))
            .user_agent("SpaceLink")
            .build()
            .new_agent();
        Ok(Notes {
            settings: settings.to_path_buf(),
            root,
            agent,
            alone,
            own: RefCell::new(None),
            since: Cell::new(Instant::now()),
            failed: Cell::new(false),
        })
    }

    /// The notes folder.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Waits until nobody else writes.
    fn turn(&self) -> Result<std::fs::File, String> {
        if self.since.get().elapsed() > AT_ONCE {
            std::thread::sleep(PAUSE);
            self.since.set(Instant::now());
        }
        turn::take(&assistant::lock(&self.settings), TURN)
            .map_err(|error| format!("SpaceLink could not take its turn to write ({error})."))?
            .ok_or_else(|| "Another program is changing the notes for a long time.".to_string())
    }

    /// The server as it is now. To be asked in a turn: whoever starts, stops or
    /// moves the app's server takes one for that.
    fn way(&self) -> Result<Way, String> {
        let config = config::peek(&self.settings)?;
        if root_of(&config)? != self.root {
            return Err(MOVED.into());
        }
        // A server would make it, and an empty folder in the place of a disk that is
        // not plugged in reads as every note being gone.
        if !self.root.is_dir() {
            return Err(format!("The notes folder {} is not there right now.", self.root.display()));
        }
        let address = format!("http://127.0.0.1:{}", config.port);
        if config.port != 0 && self.is_there(&address) {
            *self.own.borrow_mut() = None;
            return Ok(Way { address, token: config.token });
        }
        if !self.alone {
            return Err(NOT_THERE.into());
        }
        let mut own = self.own.borrow_mut();
        if own.is_none() {
            *own = Some(Own::start(&self.settings, &self.root, &config)?);
        }
        let own = own.as_ref().expect("started above");
        Ok(Way { address: own.address.clone(), token: own.token.clone() })
    }

    /// Asked without the token, which is not for whatever else may be listening.
    fn is_there(&self, address: &str) -> bool {
        #[derive(Deserialize)]
        struct Health {
            service: String,
        }
        let asked = self.agent.get(format!("{address}/api/health")).config();
        let asked = asked.timeout_global(Some(Duration::from_secs(5))).build().call();
        let Ok(mut answer) = asked else { return false };
        let text = answer.body_mut().with_config().limit(4096).read_to_string().unwrap_or_default();
        answer.status() == 200
            && serde_json::from_str::<Health>(&text).is_ok_and(|health| health.service == "spacelink")
    }

    fn signed<B>(way: &Way, request: RequestBuilder<B>) -> RequestBuilder<B> {
        request.header("authorization", format!("Bearer {}", way.token))
    }

    fn get(&self, path: &str) -> Result<Response<Body>, String> {
        let way = {
            let _turn = self.turn()?;
            self.way()?
        };
        // As long as it takes while something still comes.
        let asked = Self::signed(&way, self.agent.get(format!("{}{path}", way.address))).config();
        let asked = asked.timeout_global(None).timeout_recv_body(None).timeout_recv_response(None).build();
        asked.call().map_err(|error| format!("The notes could not be read ({error})."))
    }

    /// `over`: the version that is written over; without one there must be nothing.
    fn send(&self, path: &str, bytes: &[u8], over: Option<&str>) -> Result<Put, NotPut> {
        let mut why = String::new();
        let mut unsure = false;
        // A server that is just being started anew is there in a moment.
        for wait in [0, 300, 1500, 4000] {
            std::thread::sleep(Duration::from_millis(wait));
            let _turn = self.turn().map_err(NotPut::Over)?;
            let way = match self.way() {
                Ok(way) => way,
                Err(error) if error == NOT_THERE => {
                    why = error;
                    continue;
                }
                Err(error) => return Err(NotPut::Over(error)),
            };
            let asked = Self::signed(&way, self.agent.put(format!("{}{}", way.address, file(path))))
                .header("content-type", "application/octet-stream")
                .header("if-match", over.map_or_else(|| "*".into(), |version| format!("\"{version}\"")))
                .send(bytes);
            let mut answer = match asked {
                Ok(answer) => answer,
                Err(error) => {
                    // It may have been written all the same. Word for word the same
                    // is no conflict, so it can be sent again.
                    unsure = true;
                    why = format!("SpaceLink did not answer ({error}).");
                    continue;
                }
            };
            #[derive(Default, Deserialize)]
            #[serde(default)]
            struct Answer {
                hash: String,
                changed: bool,
                error: String,
            }
            let status = answer.status().as_u16();
            let text = answer.body_mut().read_to_string().unwrap_or_default();
            let said: Answer = serde_json::from_str(&text).unwrap_or_default();
            return match status {
                200 | 201 => {
                    self.failed.set(false);
                    Ok(Put { version: said.hash, new: said.changed || unsure })
                }
                409 => Err(NotPut::Taken),
                401 | 403 => Err(NotPut::Over("SpaceLink on this PC did not accept its own token.".into())),
                500.. if self.failed.replace(true) => Err(NotPut::Over(
                    "SpaceLink cannot save any more. Look whether the disk is full, and whether the notes folder can be \
                     written."
                        .into(),
                )),
                500.. => Err(NotPut::Refused("it could not be saved".into())),
                _ if said.error.is_empty() => Err(NotPut::Refused(format!("SpaceLink answered {status}"))),
                _ => Err(NotPut::Refused(said.error)),
            };
        }
        Err(NotPut::Over(why))
    }
}

impl Target for Notes {
    fn files(&self) -> Result<Vec<String>, String> {
        #[derive(Deserialize)]
        struct Entry {
            path: String,
        }
        #[derive(Deserialize)]
        struct Listing {
            files: Vec<Entry>,
        }
        let mut answer = accepted(self.get("/api/files")?)?;
        let text = answer.body_mut().with_config().limit(1 << 30).read_to_string().map_err(unread)?;
        let listing: Listing = serde_json::from_str(&text).map_err(unread)?;
        Ok(listing.files.into_iter().map(|entry| entry.path).collect())
    }

    fn notes(&self, each: &mut dyn FnMut(&str, &str)) -> Result<(), String> {
        #[derive(Deserialize)]
        struct Line {
            #[serde(rename = "type", default)]
            kind: String,
            #[serde(default)]
            path: String,
            #[serde(default)]
            text: String,
        }
        let answer = accepted(self.get("/api/bundle")?)?;
        let mut ended = false;
        for line in BufReader::new(answer.into_body().into_reader()).lines() {
            let line: Line = serde_json::from_str(&line.map_err(unread)?).map_err(unread)?;
            match line.kind.as_str() {
                "note" => each(&line.path, &line.text),
                "end" => ended = true,
                _ => {}
            }
        }
        if ended { Ok(()) } else { Err(unread("the answer stopped half-way")) }
    }

    fn read(&self, path: &str) -> Result<Option<Vec<u8>>, String> {
        let answer = self.get(&file(path))?;
        if answer.status() == 404 {
            return Ok(None);
        }
        let mut answer = accepted(answer)?;
        answer.body_mut().with_config().limit(MAX_FILE_BYTES as u64 + 1).read_to_vec().map(Some).map_err(unread)
    }

    fn put(&self, path: &str, bytes: &[u8]) -> Result<Put, NotPut> {
        self.send(path, bytes, None)
    }

    fn renew(&self, path: &str, version: &str, bytes: &[u8]) -> Result<Put, NotPut> {
        self.send(path, bytes, Some(version))
    }
}

fn unread(error: impl std::fmt::Display) -> String {
    format!("The notes could not be read ({error}).")
}

fn accepted(answer: Response<Body>) -> Result<Response<Body>, String> {
    if answer.status() == 200 {
        Ok(answer)
    } else {
        Err(unread(format!("SpaceLink answered {}", answer.status().as_u16())))
    }
}

fn file(path: &str) -> String {
    format!("/api/file?path={}", utf8_percent_encode(path, NON_ALPHANUMERIC))
}

fn root_of(config: &Config) -> Result<PathBuf, String> {
    match config {
        Config { role: Role::Client, .. } => Err(ELSEWHERE.into()),
        Config { vault: None, .. } => Err("Open SpaceLink first and choose where your notes live.".into()),
        Config { vault: Some(vault), .. } => Ok(vault.clone()),
    }
}

/// The sync server inside the command, while the app is closed, on a port nobody is
/// told of. Stopped when dropped.
struct Own {
    address: String,
    token: String,
    runtime: Option<tokio::runtime::Runtime>,
    server: Option<RunningServer>,
}

impl Own {
    fn start(settings: &Path, root: &Path, config: &Config) -> Result<Own, String> {
        let failed = |error: String| format!("The notes could not be opened: {}.", error.trim_end_matches('.'));
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
        let runtime = runtime.map_err(|error| failed(error.to_string()))?;
        let token = random_base64url(32);
        let options = ServerConfig {
            vault: root.to_path_buf(),
            token: token.clone(),
            accounts_file: None,
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
            keys_file: Some(config::keys_file(settings)),
            device: settings.parent().and_then(load_or_create_device),
            history: config.history.options(),
            // The app does that; this server is there for a moment.
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        };
        let server = runtime.block_on(spacelink_server::start(options)).map_err(|error| failed(error.message))?;
        let address = format!("http://127.0.0.1:{}", server.local_addr().port());
        Ok(Own { address, token, runtime: Some(runtime), server: Some(server) })
    }
}

impl Drop for Own {
    fn drop(&mut self) {
        if let (Some(runtime), Some(server)) = (self.runtime.take(), self.server.take()) {
            runtime.block_on(server.shutdown());
            runtime.shutdown_background();
        }
    }
}

// --- In words ----------------------------------------------------------------

/// What was found, as it is told before anything is copied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    title: String,
    /// The new folder.
    folder: String,
    lines: Vec<String>,
    /// The one sentence nobody should miss, and what can be done about it.
    warning: String,
    remedy: String,
}

fn found(import: &Import) -> Found {
    let folder = import.folder().to_string();
    let counts = import.counts();
    let Counts { notes, canvases, bases, others, .. } = *counts;
    let kinds = [(notes, "note"), (canvases, "canvas"), (bases, "base")];
    let mut found: Vec<String> = kinds.iter().filter(|(n, _)| *n > 0).map(|(n, what)| count(*n, what)).collect();
    if others > 0 {
        found.push(if others == 1 {
            "1 picture or file".into()
        } else {
            format!("{} pictures and files", grouped(others))
        });
    }
    let mut lines = vec![format!("They will be copied to \"{folder}\".")];
    if let Some(whole) = &counts.part_of {
        lines.push(format!(
            "This is only a part of the Obsidian folder \"{whole}\". Choose that one to keep the links between its notes."
        ));
    } else if !counts.has_settings {
        lines.push("Obsidian has no settings in this folder. Its links are read as Obsidian reads them.".into());
    }
    let left = [
        (counts.too_large, "file over 32 MB", "files over 32 MB"),
        (counts.links, "link in the file system", "links in the file system"),
        (counts.by_name, "hidden file or folder", "hidden files and folders"),
        (counts.unreadable, "file that cannot be read", "files that cannot be read"),
    ];
    let left: Vec<String> = left
        .iter()
        .filter(|(n, ..)| *n > 0)
        .map(|(n, one, more)| if *n == 1 { format!("1 {one}") } else { format!("{} {more}", grouped(*n)) })
        .collect();
    if !left.is_empty() {
        lines.push(format!("Not brought in: {}. The report in the folder names all of them.", left.join(", ")));
    }
    if let Some(name) = &counts.same_name {
        let have = if counts.same_names == 1 { "note has" } else { "notes have" };
        lines.push(format!(
            "{} {have} the name of a note you have already, such as \"{name}\". The links that are there lead where they \
             led. A new link [[{name}]] may find the new one or yours.",
            grouped(counts.same_names)
        ));
    }
    if counts.drawn > 0 {
        let (have, them) = if counts.drawn == 1 { ("note has", "it") } else { ("notes have", "them") };
        lines.push(format!(
            "{} {have} something in {them} that only Obsidian or its plugins draw. It stays as text.",
            grouped(counts.drawn)
        ));
    }
    if counts.renamed > 0 {
        let get = if counts.renamed == 1 { "file gets" } else { "files get" };
        lines.push(format!("{} {get} another name. The report says which and why.", grouped(counts.renamed)));
    }
    Found {
        // Names are in them, and somebody reads them.
        lines: lines.iter().map(|line| plain(line)).collect(),
        title: format!("Obsidian folder: {}", found.join(", ")),
        warning: "AI apps and people who may read all your notes can read these too.".into(),
        remedy: format!("To keep them from AI apps, add \"{folder}\" under \"Folders AI apps never see\" first."),
        folder,
    }
}

/// How it went, in a sentence.
fn told(ended: &Ended) -> String {
    let Ended { copied, of, into, .. } = ended;
    let mut said = match &ended.stopped {
        Some(why) => format!(
            "Stopped. {} of {} files were copied to \"{into}\". {why} Delete that folder if you do not want them.",
            grouped(*copied),
            grouped(*of)
        ),
        None if copied == of && *of == 1 => format!("Done. 1 file is in \"{into}\"."),
        None if copied == of => format!("Done. {} files are in \"{into}\".", grouped(*of)),
        None => format!(
            "Done. {} of {} files are in \"{into}\". The report names the others.",
            grouped(*copied),
            grouped(*of)
        ),
    };
    if ended.doubts > 0 {
        let look = if ended.doubts == 1 { "link needs" } else { "links need" };
        said.push_str(&format!(" {} {look} a look; the report names them.", grouped(ended.doubts)));
    }
    if !ended.report_written {
        said.push_str(" The report could not be finished.");
    }
    said
}

fn count(number: usize, what: &str) -> String {
    let more = if what.ends_with('s') { "es" } else { "s" };
    format!("{} {what}{}", grouped(number), if number == 1 { "" } else { more })
}

/// `12,345`.
fn grouped(number: usize) -> String {
    let digits = number.to_string();
    let mut out = String::new();
    for (nth, digit) in digits.chars().enumerate() {
        if nth > 0 && (digits.len() - nth).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

// --- The settings window -----------------------------------------------------

/// How far it is, for the settings window. It is kept in the app, so that a window
/// that is closed and opened again finds it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum Step {
    #[default]
    None,
    Looking,
    Found(Found),
    #[serde(rename_all = "camelCase")]
    Copying {
        copied: usize,
        of: usize,
        folder: String,
    },
    Done {
        said: String,
        /// The report's path, if there is one to open.
        report: Option<String>,
    },
    Failed {
        why: String,
    },
}

/// The one import the app may be at.
#[derive(Default)]
pub struct Importing {
    now: Mutex<Now>,
}

#[derive(Default)]
struct Now {
    step: Step,
    /// The folder that was looked at.
    from: Option<PathBuf>,
    /// Ends the one that is at work.
    stop: Arc<AtomicBool>,
}

impl Importing {
    pub fn step(&self) -> Step {
        self.now.lock().unwrap().step.clone()
    }

    /// The path of the report, once there is one.
    pub fn report(&self) -> Option<String> {
        match self.step() {
            Step::Done { report, .. } => report,
            _ => None,
        }
    }

    /// Stops what is at work, or puts away what was found or told.
    pub fn stop(&self) {
        let mut now = self.now.lock().unwrap();
        match now.step {
            // It tells itself how far it came.
            Step::Looking | Step::Copying { .. } => now.stop.store(true, Ordering::SeqCst),
            _ => now.step = Step::None,
        }
    }

    /// Looks through `from`, and tells what it found. Returns at once.
    pub fn look(self: &Arc<Self>, settings: PathBuf, from: PathBuf) {
        let Some(stop) = self.begin(Step::Looking, |_| Some(from.clone())) else { return };
        self.at_work(move |this| {
            let looked = Notes::open(&settings, false)
                .and_then(|notes| look(&from, &notes, None, &|| stop.load(Ordering::SeqCst)));
            this.now.lock().unwrap().step = match looked {
                Ok(import) => Step::Found(found(&import)),
                Err(_) if stop.load(Ordering::SeqCst) => Step::None,
                Err(why) => Step::Failed { why },
            };
        });
    }

    /// Copies what was found, into the folder that was shown. Returns at once.
    pub fn start(self: &Arc<Self>, settings: PathBuf) {
        let shown = match self.step() {
            Step::Found(found) => found.folder,
            _ => return,
        };
        let copying = Step::Copying { copied: 0, of: 0, folder: shown.clone() };
        let mut from = None;
        let begun = self.begin(copying, |known| {
            from = known.clone();
            known
        });
        let (Some(stop), Some(from)) = (begun, from) else { return };
        self.at_work(move |this| {
            let stopped = || stop.load(Ordering::SeqCst);
            // Looked at anew: some time may have gone by. But never into another
            // folder than was shown, for that name may be hidden from AI apps by now.
            let ended = Notes::open(&settings, false).and_then(|notes| {
                let import = look(&from, &notes, Some(&shown), &stopped)?;
                let progress = |copied, of| {
                    this.now.lock().unwrap().step = Step::Copying { copied, of, folder: shown.clone() };
                };
                import.bring_in(&notes, &progress, &stopped).map_err(|refusal| refusal.0)
            });
            this.now.lock().unwrap().step = match ended {
                Ok(ended) => Step::Done { said: told(&ended), report: Some(ended.report) },
                Err(_) if stopped() => Step::Done { said: "Stopped. Nothing was copied.".into(), report: None },
                Err(why) => Step::Failed { why },
            };
        });
    }

    /// Takes the place, unless one is at work.
    fn begin(&self, step: Step, from: impl FnOnce(Option<PathBuf>) -> Option<PathBuf>) -> Option<Arc<AtomicBool>> {
        let mut now = self.now.lock().unwrap();
        if matches!(now.step, Step::Looking | Step::Copying { .. }) {
            return None;
        }
        now.step = step;
        now.from = from(now.from.take());
        now.stop = Arc::default();
        Some(Arc::clone(&now.stop))
    }

    /// On a thread of its own: it waits for disks and for the server.
    fn at_work(self: &Arc<Self>, work: impl FnOnce(&Importing) + Send + 'static) {
        let this = Arc::clone(self);
        let spawned = std::thread::Builder::new().name("import".into()).spawn(move || {
            // One that fell over is not at work any more.
            struct Over<'a>(&'a Importing);
            impl Drop for Over<'_> {
                fn drop(&mut self) {
                    if std::thread::panicking()
                        && let Ok(mut now) = self.0.now.lock()
                    {
                        now.step = Step::Failed { why: "SpaceLink made a mistake and stopped. The report in the new folder says \"Not finished\".".into() };
                    }
                }
            }
            let over = Over(&this);
            work(over.0);
        });
        if let Err(error) = spawned {
            self.now.lock().unwrap().step = Step::Failed { why: format!("SpaceLink could not begin ({error}).") };
        }
    }
}

fn look(from: &Path, notes: &Notes, into: Option<&str>, stop: &dyn Fn() -> bool) -> Result<Import, String> {
    Import::look(from, notes.root(), notes, into, &today(), stop).map_err(|refusal| refusal.0)
}

// --- The command -------------------------------------------------------------

const USAGE: &str = "\
spacelink-desktop import <folder> [--into <folder>] [--dry-run]

Copies the notes of an Obsidian folder into a new folder in your notes. The Obsidian folder is only read.

  --into <folder>   The new folder, such as \"From Obsidian\". Without it: Imported/Obsidian and today's date.
  --dry-run         Only looks, and says what would come.";

/// Runs the `import` command, if `arguments` are one. Returns the exit code.
pub fn run(mut arguments: impl Iterator<Item = OsString>) -> Option<i32> {
    if arguments.next()? != IMPORT {
        return None;
    }
    let done = asked(arguments).and_then(|asked| match asked {
        Some(asked) => config_path().and_then(|settings| command(&settings, &asked)),
        None => {
            say(USAGE);
            Ok(true)
        }
    });
    Some(match done {
        Ok(all) => i32::from(!all),
        Err(error) => {
            let _ = writeln!(std::io::stderr(), "SpaceLink: {}", printed(&error));
            1
        }
    })
}

struct Asked {
    from: PathBuf,
    into: Option<String>,
    dry: bool,
}

/// `None` when only help was asked for.
fn asked(mut arguments: impl Iterator<Item = OsString>) -> Result<Option<Asked>, String> {
    let (mut from, mut into, mut dry) = (None, None, false);
    while let Some(word) = arguments.next() {
        match word.to_str() {
            Some("--help" | "-h") => return Ok(None),
            Some("--dry-run") => dry = true,
            Some("--into") => {
                let folder = arguments.next().ok_or("Write the new folder after --into.")?;
                into = Some(folder.into_string().map_err(|_| "The name after --into cannot be read.")?);
            }
            Some(word) if word.starts_with("--into=") => into = Some(word["--into=".len()..].to_string()),
            Some(word) if word.starts_with("--") => return Err(format!("There is no {word} here.\n\n{USAGE}")),
            _ if from.is_some() => {
                return Err("Write one folder. A name with spaces in it needs quotes around it.".into());
            }
            _ => from = Some(PathBuf::from(word)),
        }
    }
    let from = from.ok_or_else(|| format!("Write the folder to bring in.\n\n{USAGE}"))?;
    Ok(Some(Asked { from, into, dry }))
}

/// Whoever asked may be gone already.
fn say(text: &str) {
    let _ = writeln!(std::io::stdout(), "{}", printed(text));
}

/// Without what a terminal takes for an order: a name can hold anything.
fn printed(text: &str) -> String {
    text.split('\n').map(plain).collect::<Vec<_>>().join("\n")
}

/// Whether all of it came.
fn command(settings: &Path, asked: &Asked) -> Result<bool, String> {
    let stop = stop_on_ctrl_c();
    let stop = || stop.load(Ordering::SeqCst);
    let notes = Notes::open(settings, true)?;
    let from = std::path::absolute(&asked.from).unwrap_or_else(|_| asked.from.clone());
    let import = look(&from, &notes, asked.into.as_deref(), &stop)?;
    let Found { title, lines, warning, remedy, .. } = found(&import);
    say(&format!("{title}\n{}\n\n{warning} {remedy}\n", lines.join("\n")));
    if asked.dry {
        say("Nothing was copied.");
        return Ok(true);
    }
    // At a keyboard there is somebody to heed the warning.
    if std::io::stdin().is_terminal() {
        let _ = write!(std::io::stdout(), "Bring them in? [y/N] ");
        let _ = std::io::stdout().flush();
        let mut answer = String::new();
        let _ = std::io::stdin().read_line(&mut answer);
        if !matches!(answer.trim().to_lowercase().as_str(), "y" | "yes") {
            say("Nothing was copied.");
            return Ok(true);
        }
    }
    let told_at = Cell::new(Instant::now());
    let progress = |copied: usize, of: usize| {
        if told_at.get().elapsed() >= Duration::from_secs(5) {
            told_at.set(Instant::now());
            let _ = writeln!(std::io::stderr(), "Copying: {} of {}.", grouped(copied), grouped(of));
        }
    };
    let ended = import.bring_in(&notes, &progress, &stop).map_err(|refusal| refusal.0)?;
    say(&format!("{} The report: {}", told(&ended), ended.report));
    Ok(ended.stopped.is_none())
}

/// Ctrl+C stops after the file it is at, with the report finished. A second one ends
/// the program.
fn stop_on_ctrl_c() -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let told = Arc::clone(&stop);
    std::thread::spawn(move || {
        let Ok(runtime) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return };
        runtime.block_on(async {
            while tokio::signal::ctrl_c().await.is_ok() {
                if told.swap(true, Ordering::SeqCst) {
                    std::process::exit(130);
                }
            }
        });
    });
    stop
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_grouped() {
        for (number, said) in [(0, "0"), (999, "999"), (1000, "1,000"), (12_345, "12,345"), (1_234_567, "1,234,567")] {
            assert_eq!(grouped(number), said);
        }
        assert_eq!(
            (count(1, "canvas"), count(2, "canvas"), count(1200, "note")),
            ("1 canvas".into(), "2 canvases".into(), "1,200 notes".into())
        );
    }

    #[test]
    fn the_command_is_read() {
        let read = |words: &[&str]| asked(words.iter().map(OsString::from));
        let one = read(&["My vault", "--into", "From Obsidian", "--dry-run"]).unwrap().unwrap();
        assert_eq!((one.from, one.into.as_deref(), one.dry), (PathBuf::from("My vault"), Some("From Obsidian"), true));
        assert_eq!(read(&["--into=A", "b"]).unwrap().unwrap().into.as_deref(), Some("A"));
        assert!(read(&["a", "--help"]).unwrap().is_none());
        for wrong in [&[][..], &["a", "b"], &["a", "--into"], &["a", "--delete"]] {
            assert!(read(wrong).is_err(), "{wrong:?}");
        }
        assert_eq!(run([OsString::from("spacelink://import?a")].into_iter()), None);
    }
}
