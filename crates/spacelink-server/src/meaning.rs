//! Search by meaning: notes that say what is asked for, also in other words or in
//! another language. `server/meaning.mjs` is the same in Node, down to the last
//! digit of a score.
//!
//! - [`words`]: the language model, a table of numbers for pieces of words.
//! - [`pieces`]: a note cut into its paragraphs, list items and table rows.
//! - [`index`]: the numbers of all notes, and which are close to which.
//! - [`vaults`]: keeping that as the notes are now.
//! - [`files`], [`fetch`]: having the model, and getting it.
//!
//! It is off until the owner turns it on. That fetches the model, the only time
//! anything goes out, and no note, question or name goes with it. The indexes are
//! in memory only, and no note is ever written.

mod fetch;
mod files;
mod index;
mod pieces;
#[cfg(test)]
mod tests;
mod vaults;
mod words;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use hyper::Method;
use serde_json::Value;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use self::fetch::Problem;
use self::files::{Manifest, Seen};
use self::index::Hit;
use self::vaults::{UpTo, Vault};
use crate::access::{self, Access, Caller};
use crate::accounts::errno_name;
use crate::common::js::{js_trim, number_to_string, parse_json};
use crate::common::util::path_text;
use crate::common::{ActorKind, VaultError, Via};
use crate::feed::VaultContext;
use crate::vault::is_markdown_name;

pub use self::pieces::{Piece, pieces};
pub use self::words::{Damaged, Model};

/// How long a request waits for an index that is not up to date.
const PATIENCE: Duration = Duration::from_secs(2);
/// How much of a question counts, in characters.
const LONGEST_QUESTION: usize = 1_000;
/// What turns it on or off is some twenty bytes.
const LONGEST_BODY: usize = 1_000;
/// How long turning it off waits for a download to let go of its files.
const LETTING_GO: Duration = Duration::from_secs(5);

const DAMAGED: &str = "The model's files are damaged. Turn search by meaning off and on again.";
const IN_USE: &str = "The model is in use by another program. Close it and try again.";
const STOPPING: &str = "the server is stopping.";

/// What is asked. `pathname` is as the routes compare it, `query` is decoded,
/// and `body` is all of it.
#[derive(Debug, Clone, Copy)]
pub struct Question<'a> {
    pub method: &'a Method,
    pub pathname: &'a str,
    pub query: &'a [(String, String)],
    pub body: &'a [u8],
}

impl Question<'_> {
    fn get(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(of, _)| of == name).map(|(_, value)| value.as_str())
    }
}

/// A status and the JSON that goes with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub status: u16,
    pub json: String,
}

impl Answer {
    fn error(status: u16, sentence: &str) -> Answer {
        Answer { status, json: format!("{{\"error\":{}}}", quote(sentence)) }
    }

    fn not_working(problem: &str) -> Answer {
        Answer::error(503, &format!("Search by meaning is not working: {problem}"))
    }
}

impl From<VaultError> for Answer {
    fn from(error: VaultError) -> Answer {
        if let VaultError::Internal(message) = &error {
            eprintln!("{message}");
        }
        Answer { status: error.status(), json: error.body_json() }
    }
}

/// The model, and the index of each vault it was asked about.
pub struct Meaning {
    engine: Arc<Engine>,
}

struct Engine {
    /// `None`: this server has no such search.
    home: Option<Home>,
    now: Mutex<Now>,
    /// Held by whoever looks at the model's files, or changes them: one at a time.
    gate: tokio::sync::Mutex<()>,
    /// The server stops, and with it all that is under way.
    closing: CancellationToken,
    /// Cancelled once the last download has let go of its files.
    last_fetch: Mutex<Option<CancellationToken>>,
}

/// Which model there is, or is to be, and in which folder.
struct Home {
    folder: PathBuf,
    manifest: Manifest,
}

enum Now {
    Off,
    Fetching(Arc<Fetching>),
    /// `seen` is what the files were like then. Once they are others they are
    /// looked at again: somebody may have put the right ones there.
    Failed {
        problem: Problem,
        seen: Option<Seen>,
    },
    Open(Arc<Open>),
}

struct Fetching {
    received: AtomicU64,
    stop: CancellationToken,
    /// Its files are closed.
    ended: CancellationToken,
}

/// A model in use.
struct Open {
    model: Model,
    seen: Seen,
    /// Nobody is to use it any more.
    stop: CancellationToken,
    /// A row could not be read.
    broken: AtomicBool,
    vaults: Mutex<Vec<(Weak<VaultContext>, Arc<Vault>)>>,
}

impl Open {
    /// Its file cannot be read any more. After it was closed that is as it
    /// should be.
    fn broke(&self) {
        if !self.stop.is_cancelled() {
            self.broken.store(true, Ordering::Release);
            self.let_go();
        }
    }

    fn let_go(&self) {
        self.stop.cancel();
        self.model.close();
    }

    fn vaults(&self) -> MutexGuard<'_, Vec<(Weak<VaultContext>, Arc<Vault>)>> {
        self.vaults.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The index of a vault. Those of folders no longer served go here.
    fn vault(&self, context: &Arc<VaultContext>) -> Arc<Vault> {
        let mut vaults = self.vaults();
        vaults.retain(|(of, _)| of.strong_count() > 0);
        if let Some((_, vault)) = vaults.iter().find(|(of, _)| of.as_ptr() == Arc::as_ptr(context)) {
            return Arc::clone(vault);
        }
        let vault = Vault::new();
        vaults.push((Arc::downgrade(context), Arc::clone(&vault)));
        vault
    }
}

/// What a request finds.
enum Found {
    Off,
    Fetching(Arc<Fetching>),
    /// The files are being checked, which takes longer than anybody waits.
    Opening,
    Failed(Problem),
    Open(Arc<Open>),
    Closed,
}

impl Meaning {
    /// `dir` is where the model lives, in a folder of its own; `None` turns the
    /// search off.
    pub fn new(dir: Option<PathBuf>) -> Meaning {
        let home = dir.and_then(|dir| match Manifest::current() {
            Ok(manifest) => Some(Home::of(&dir, manifest)),
            Err(why) => {
                eprintln!("Search by meaning is off: the list of its files cannot be read ({why}).");
                None
            }
        });
        Meaning::with(home)
    }

    fn with(home: Option<Home>) -> Meaning {
        let (now, gate, closing) = (Mutex::new(Now::Off), tokio::sync::Mutex::default(), CancellationToken::new());
        Meaning { engine: Arc::new(Engine { home, now, gate, closing, last_fetch: Mutex::default() }) }
    }

    /// `None` for a request that is not about this: the server then says what it
    /// says of any endpoint it does not have.
    pub async fn handle(&self, question: Question<'_>, context: &Arc<VaultContext>, caller: &Caller) -> Option<Answer> {
        let deadline = Instant::now() + PATIENCE;
        let asked = Asked { engine: &self.engine, context, caller, deadline };
        let answered = match (question.method, question.pathname) {
            (&Method::GET, "/api/meaning") => asked.state().await,
            (&Method::POST, "/api/meaning") => asked.turn(question.body).await,
            (&Method::GET, "/api/meaning/search") => asked.search(&question).await,
            (&Method::GET, "/api/meaning/related") => asked.related(&question).await,
            _ => return None,
        };
        Some(answered.unwrap_or_else(|refusal| refusal))
    }

    /// A note of this vault was changed, and the change is on disk.
    pub fn changed(&self, context: &VaultContext) {
        if let Now::Open(open) = &*self.engine.now()
            && let Some((_, vault)) = open.vaults().iter().find(|(of, _)| std::ptr::eq(of.as_ptr(), context))
        {
            vault.changed();
        }
    }

    /// Stops what is still under way.
    pub fn close(&self) {
        self.engine.closing.cancel();
        match std::mem::replace(&mut *self.engine.now(), Now::Off) {
            Now::Open(open) => open.let_go(),
            Now::Fetching(fetching) => fetching.stop.cancel(),
            Now::Off | Now::Failed { .. } => {}
        }
    }

    /// Once nothing is being fetched any more. After [`Self::close`] that takes
    /// a moment, and a process that ends before it leaves the lock behind: the
    /// next server, in a new container for instance, then waits for a minute.
    pub async fn let_go(&self) {
        let ended = self.engine.last_fetch().clone();
        if let Some(ended) = ended {
            ended.cancelled().await;
        }
    }
}

impl Drop for Meaning {
    fn drop(&mut self) {
        self.close();
    }
}

impl Home {
    fn of(dir: &Path, manifest: Manifest) -> Home {
        Home { folder: dir.join(&manifest.id), manifest }
    }

    fn see(&self) -> Option<Seen> {
        files::see(&self.folder, &self.manifest)
    }
}

impl Engine {
    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn last_fetch(&self) -> MutexGuard<'_, Option<CancellationToken>> {
        self.last_fetch.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Runs `work` with the gate held, to its end even when the request that
    /// wanted it is gone.
    async fn at_the_gate<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl FnOnce(&Arc<Engine>, &Home) -> T + Send + 'static,
    ) -> Option<T> {
        let engine = Arc::clone(self);
        let work = async move {
            let _gate = engine.gate.lock().await;
            let engine = Arc::clone(&engine);
            tokio::task::spawn_blocking(move || Some(work(&engine, engine.home.as_ref()?))).await.ok().flatten()
        };
        tokio::spawn(work).await.ok().flatten()
    }

    /// How things are, by the files as they are now. Blocks; only at the gate.
    fn look(&self, home: &Home) -> Found {
        if self.closing.is_cancelled() {
            return Found::Closed;
        }
        let fetching = match &*self.now() {
            Now::Fetching(fetching) => Some(Arc::clone(fetching)),
            _ => None,
        };
        if let Some(fetching) = fetching {
            return Found::Fetching(fetching);
        }
        let seen = home.see();
        {
            let mut now = self.now();
            match &*now {
                Now::Open(open) if Some(&open.seen) == seen.as_ref() => {
                    if !open.broken.load(Ordering::Acquire) {
                        return Found::Open(Arc::clone(open));
                    }
                    let problem = Problem::new(DAMAGED);
                    *now = Now::Failed { problem: problem.clone(), seen };
                    return Found::Failed(problem);
                }
                Now::Failed { problem, seen: then } if *then == seen => return Found::Failed(problem.clone()),
                Now::Open(open) => open.let_go(),
                _ => {}
            }
            *now = Now::Off;
        }
        let Some(seen) = seen else { return Found::Off };
        let (found, now) = match files::open(&home.folder, &home.manifest) {
            Ok(model) => {
                let stop = self.closing.child_token();
                let (broken, vaults) = (AtomicBool::new(false), Mutex::default());
                let open = Arc::new(Open { model, seen, stop, broken, vaults });
                (Found::Open(Arc::clone(&open)), Now::Open(open))
            }
            Err(_) => {
                let problem = Problem::new(DAMAGED);
                (Found::Failed(problem.clone()), Now::Failed { problem, seen: Some(seen) })
            }
        };
        *self.now() = now;
        found
    }

    /// Whether that began something.
    fn turn_on(self: &Arc<Self>, home: &Home) -> (bool, Found) {
        let found = self.look(home);
        if !matches!(found, Found::Off | Found::Failed(_)) {
            return (false, found);
        }
        let fetching = Arc::new(Fetching {
            received: AtomicU64::new(0),
            stop: self.closing.child_token(),
            ended: CancellationToken::new(),
        });
        *self.now() = Now::Fetching(Arc::clone(&fetching));
        *self.last_fetch() = Some(fetching.ended.clone());
        let (engine, its) = (Arc::clone(self), Arc::clone(&fetching));
        let begun = std::thread::Builder::new().name("get the model".into()).spawn(move || {
            let _ended = its.ended.clone().drop_guard();
            if let Some(home) = &engine.home {
                let outcome = fetch::fetch(&home.folder, &home.manifest, &its.received, &its.stop);
                engine.fetched(home, &its, outcome);
            }
        });
        if let Err(error) = begun {
            fetching.ended.cancel();
            let problem = Problem::new(error.to_string());
            *self.now() = Now::Failed { problem: problem.clone(), seen: home.see() };
            return (false, Found::Failed(problem));
        }
        (true, Found::Fetching(fetching))
    }

    fn fetched(&self, home: &Home, fetching: &Arc<Fetching>, outcome: Result<(), Problem>) {
        // The next request finds the files, and opens them.
        let after = match outcome {
            Ok(()) => Now::Off,
            Err(problem) => Now::Failed { problem, seen: home.see() },
        };
        let mut now = self.now();
        if matches!(&*now, Now::Fetching(current) if Arc::ptr_eq(current, fetching)) {
            *now = after;
        }
    }

    /// Lets go of the model and deletes it.
    fn turn_off(&self, home: &Home) -> Result<Found, Answer> {
        if self.closing.is_cancelled() {
            return Ok(Found::Closed);
        }
        let before = std::mem::replace(&mut *self.now(), Now::Off);
        match before {
            Now::Open(open) => open.let_go(),
            Now::Fetching(fetching) => {
                fetching.stop.cancel();
                let until = std::time::Instant::now() + LETTING_GO;
                while !fetching.ended.is_cancelled() && std::time::Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            Now::Off | Now::Failed { .. } => {}
        }
        let deleted = files::delete(&home.folder).map(|()| Found::Off);
        deleted.map_err(|error| Answer::error(503, &not_deleted(&home.folder, &error)))
    }
}

/// One request.
struct Asked<'a> {
    engine: &'a Arc<Engine>,
    context: &'a Arc<VaultContext>,
    caller: &'a Caller,
    deadline: Instant,
}

impl Asked<'_> {
    /// The owner, by the access token: it is their disk and their connection.
    fn may_change(&self) -> bool {
        let actor = &self.caller.actor;
        let is_owner = actor.kind == ActorKind::Person && actor.id == "owner" && actor.via == Some(Via::Token);
        self.engine.home.is_some() && is_owner
    }

    /// A question about what somebody may see, to be taken elsewhere.
    fn may_read(&self) -> impl Fn(&str) -> bool + Send + 'static {
        let Caller { actor, rules } = self.caller.clone();
        move |path| access::can(rules.as_ref(), actor.kind, path, Access::Read)
    }

    async fn look(&self) -> Found {
        if self.engine.home.is_none() {
            return Found::Off;
        }
        let looking = self.engine.at_the_gate(|engine, home| engine.look(home));
        match tokio::time::timeout_at(self.deadline, looking).await {
            Ok(Some(found)) => found,
            Ok(None) | Err(_) => Found::Opening,
        }
    }

    async fn state(&self) -> Result<Answer, Answer> {
        let found = self.look().await;
        self.state_of(200, found).await
    }

    async fn state_of(&self, status: u16, found: Found) -> Result<Answer, Answer> {
        // A count of all notes would tell of those somebody may not see.
        let counts_too = !access::is_restricted(self.caller.rules.as_ref(), self.caller.actor.kind);
        let counts = |indexed: usize, total: usize| match counts_too {
            true => format!(",\"indexed\":{indexed},\"total\":{total}"),
            false => String::new(),
        };
        let (state, more) = match found {
            Found::Closed => return Err(Answer::not_working(STOPPING)),
            Found::Off => ("off", String::new()),
            Found::Opening => ("building", counts(0, 0)),
            Found::Fetching(fetching) => {
                ("downloading", format!(",\"received\":{}", fetching.received.load(Ordering::Relaxed)))
            }
            Found::Failed(problem) => {
                let sentence = if self.may_change() { problem.owner } else { problem.others };
                ("failed", format!(",\"error\":{}", quote(&sentence)))
            }
            Found::Open(open) => {
                let vault = open.vault(self.context);
                // An update under way will tell whether the folder is there. On a
                // drive that does not answer each further look would keep a thread
                // for good, and nobody waits longer than for anything else.
                if !vault.is_running() {
                    let look = self.context.store().check_root();
                    if let Ok(there) = tokio::time::timeout_at(self.deadline, look).await {
                        there?;
                    }
                }
                let counted = vault.count(self.context, &open);
                (if counted.was_whole { "ready" } else { "building" }, counts(counted.indexed, counted.total))
            }
        };
        let built_in;
        let manifest = match &self.engine.home {
            Some(home) => &home.manifest,
            None => {
                built_in = Manifest::built_in();
                &built_in
            }
        };
        let json = format!(
            "{{\"state\":\"{state}\",\"model\":{},\"licence\":{},\"from\":{},\"bytes\":{},\"mayChange\":{}{more}}}",
            quote(&manifest.id),
            quote(&manifest.licence),
            quote(&manifest.from),
            manifest.bytes(),
            self.may_change(),
        );
        Ok(Answer { status, json })
    }

    async fn turn(&self, body: &[u8]) -> Result<Answer, Answer> {
        if !self.may_change() {
            let sentence = "Only the owner of this server can turn search by meaning on or off.";
            return Err(Answer::error(403, sentence));
        }
        // As `JSON.parse` reads it: with half a character in it, or no text at all.
        let body = if body.len() > LONGEST_BODY { None } else { parse_json(&String::from_utf8_lossy(body)).ok() };
        let Some(on) = body.as_ref().and_then(|body| body.get("on")).and_then(Value::as_bool) else {
            return Err(Answer::error(400, "Send {\"on\":true} or {\"on\":false}."));
        };
        let changed = self.engine.at_the_gate(move |engine, home| match on {
            true => Ok(engine.turn_on(home)),
            false => engine.turn_off(home).map(|found| (false, found)),
        });
        let (begun, found) = changed.await.unwrap_or(Ok((false, Found::Opening)))?;
        self.state_of(if begun { 202 } else { 200 }, found).await
    }

    /// The model, for a request that needs it.
    async fn open(&self) -> Result<Option<Arc<Open>>, Answer> {
        match self.look().await {
            Found::Open(open) => Ok(Some(open)),
            Found::Opening => Ok(None),
            Found::Off | Found::Fetching(_) => Err(is_off()),
            Found::Closed => Err(Answer::not_working(STOPPING)),
            Found::Failed(problem) => {
                Err(Answer::not_working(if self.may_change() { &problem.owner } else { &problem.others }))
            }
        }
    }

    /// What a request comes to when the model was let go of meanwhile.
    fn let_go(&self, open: &Open) -> Answer {
        if self.engine.closing.is_cancelled() {
            Answer::not_working(STOPPING)
        } else if open.broken.load(Ordering::Acquire) {
            Answer::not_working(DAMAGED)
        } else {
            is_off()
        }
    }

    async fn search(&self, question: &Question<'_>) -> Result<Answer, Answer> {
        let q = question.get("q").filter(|q| !js_trim(q).is_empty());
        let q = q.ok_or_else(|| Answer::error(400, "Say what to look for, as ?q=..."))?;
        let q: String = q.chars().take(LONGEST_QUESTION).collect();
        let limit = limit_of(question)?;
        let Some(open) = self.open().await? else { return Ok(hits(false, &[], place)) };

        let may = self.may_read();
        let look = move |open: &Open, vault: &Vault| {
            let sum = open.model.sum(&q)?;
            let index = vault.index();
            let found = index::vector(sum.as_deref(), None, None).map(|q| index.search(&q, limit, &may));
            Ok((found.unwrap_or_default(), !index.leaves_out(&may)))
        };
        let (up_to_date, (found, all)) = self.ask(open, look).await?;
        Ok(hits(up_to_date && all, &found, place))
    }

    async fn related(&self, question: &Question<'_>) -> Result<Answer, Answer> {
        let path = self.context.store().resolve_path(question.get("path").unwrap_or_default())?.relative;
        if !is_markdown_name(&path) {
            return Err(Answer::error(400, &format!("\"{path}\" is not a note.")));
        }
        let limit = limit_of(question)?;
        let Some(open) = self.open().await? else { return Ok(hits(false, &[], note)) };

        // One that is hidden is one that is not there, also while the vault is
        // still being read and nobody can tell what is.
        let may = self.may_read();
        let asked = path.clone();
        let look = move |_: &Open, vault: &Vault| {
            let index = vault.index();
            let listed = may(&asked) && index.notes.contains_key(asked.as_str());
            let found = if listed { index.related(&asked, limit, &may) } else { Vec::new() };
            Ok((found, !index.leaves_out(&may), listed))
        };
        let (up_to_date, (found, all, listed)) = self.ask(open, look).await?;
        if up_to_date && !listed {
            return Err(VaultError::NotFound(format!("\"{path}\" is not in the vault.")).into());
        }
        Ok(hits(up_to_date && all, &found, note))
    }

    /// Puts a question to the index of the vault, once that is up to date or
    /// there was no more time for it. Says which of the two it was.
    async fn ask<T: Send + 'static>(
        &self,
        open: Arc<Open>,
        look: impl FnOnce(&Open, &Vault) -> Result<T, Damaged> + Send + 'static,
    ) -> Result<(bool, T), Answer> {
        let vault = open.vault(self.context);
        let up_to = tokio::select! {
            up_to = vault.catch_up(self.context, &open, self.deadline) => up_to,
            () = open.stop.cancelled() => return Err(self.let_go(&open)),
        };
        if let UpTo::Failed(error) = up_to {
            return Err(error.into());
        }
        let with = Arc::clone(&open);
        let looked = tokio::task::spawn_blocking(move || look(&with, &vault)).await;
        if open.stop.is_cancelled() {
            return Err(self.let_go(&open));
        }
        match looked {
            Ok(Ok(found)) => Ok((up_to == UpTo::Now, found)),
            Ok(Err(_)) => {
                open.broke();
                Err(self.let_go(&open))
            }
            Err(error) => Err(VaultError::Internal(format!("the search by meaning stopped: {error}")).into()),
        }
    }
}

fn is_off() -> Answer {
    Answer::error(409, "Search by meaning is off on this server.")
}

fn limit_of(question: &Question<'_>) -> Result<usize, Answer> {
    let Some(typed) = question.get("limit") else { return Ok(20) };
    let whole = (1..=3).contains(&typed.len()) && typed.bytes().all(|b| b.is_ascii_digit()) && !typed.starts_with('0');
    typed
        .parse()
        .ok()
        .filter(|limit| whole && (1..=200).contains(limit))
        .ok_or_else(|| Answer::error(400, "limit must be a whole number from 1 to 200."))
}

fn hits(complete: bool, hits: &[Hit], one: fn(&Hit) -> String) -> Answer {
    let hits: Vec<String> = hits.iter().map(one).collect();
    Answer { status: 200, json: format!("{{\"complete\":{complete},\"hits\":[{}]}}", hits.join(",")) }
}

/// A hit that says where in the note, and in which version of it.
fn place(hit: &Hit) -> String {
    let (path, score) = (quote(&hit.path), rounded(hit.score));
    format!("{{\"path\":{path},\"line\":{},\"score\":{score},\"hash\":{}}}", hit.line, quote(&hit.hash))
}

/// A hit that is the whole note.
fn note(hit: &Hit) -> String {
    format!("{{\"path\":{},\"score\":{}}}", quote(&hit.path), rounded(hit.score))
}

fn rounded(score: f64) -> String {
    number_to_string((score * 10_000.0 + 0.5).floor() / 10_000.0)
}

fn quote(text: &str) -> String {
    serde_json::to_string(text).expect("a string always serialises")
}

/// Only the owner is told this, so it may name the folder.
fn not_deleted(folder: &Path, error: &std::io::Error) -> String {
    if cfg!(windows) {
        return IN_USE.to_string();
    }
    format!("The model could not be deleted from {} ({}).", path_text(folder), errno_name(error))
}

/// `--get-meaning`: fetches the model if it is not there. Blocks. What it gives
/// is the sentence to print, either way.
pub fn get_meaning(dir: PathBuf) -> Result<String, String> {
    let Home { folder, manifest } = Home::of(&dir, Manifest::current()?);
    fetch::fetch(&folder, &manifest, &AtomicU64::new(0), &CancellationToken::new()).map_err(|problem| problem.owner)?;
    Ok(format!("Search by meaning is ready. The model is in {}.", path_text(&folder)))
}

/// `--remove-meaning`: deletes the model. As [`get_meaning`].
pub fn remove_meaning(dir: PathBuf) -> Result<String, String> {
    let Home { folder, .. } = Home::of(&dir, Manifest::current()?);
    files::delete(&folder).map_err(|error| not_deleted(&folder, &error))?;
    Ok("Search by meaning is off. The model was deleted.".to_string())
}
