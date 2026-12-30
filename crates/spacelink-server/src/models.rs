//! AI models somebody connected: with which key, for whom, and what leaves for them.
//! As in `server/models.mjs`.
//!
//! For the rest of the server: whoever wants something of a model asks
//! [`Models::may`], for each note [`Models::may_leave`], and then has it done with
//! [`Models::run`] or [`Models::listen`]. The limit and the count are in there.

mod answer;
mod ask;
mod book;
mod check;
mod keep;
mod kinds;
mod owner;
mod read;
pub mod settings;
mod wire;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::fs;
use std::io;
use std::net::IpAddr;
use std::ops::Deref;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::sync::Notify;
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;

use self::ask::tokens;
use self::book::{Book, Count, DAYS_KEPT, day_of};
use self::keep::{Move, hidden_from, is_allowed, kept_rules, leaves, moved_with};
use self::kinds::{
    About, Asked, Entry, Kind, Learnt, MOST_MODELS, Recording, can_of, entries_of, list_for, models_of, own_models,
    recording_for, sentence_for, show_for, tags_for,
};
pub use self::kinds::{Model, Part, Usual, Why};
pub use self::owner::Asking;
use self::read::{Heard, written_down};
pub use self::read::{Spoken, Written};
pub use self::settings::UseName;
use self::settings::{Connection, Settings, Use, entry_of, fresh, is_among, load, real_of, save, tidy, whole};
use self::wire::{Conversation, MayGo, Target, Times, Trouble, Within, ask_once, rest};
use crate::access::{Caller, Rules, folder_key};
use crate::accounts::{FileStamp, in_turn, with_file_lock};
use crate::common::address::{Where, looked_up, on_this_computer};
use crate::common::util::{now_ms, path_text, resolve_from_cwd};
use crate::common::{Actor, ActorKind, ServerState, Via};
use crate::vault::VaultStore;

const NOT_FOR_AIS: &str = "AI apps do not use the models of this server. The tool recall gives the passages.";
const OWNER_ASKS: &str = "Only the owner of this server can ask a model here.";
const LIMIT_REACHED: &str = "The limit for today is reached. The owner of this server can change it.";
const TOO_MANY: &str = "Too many questions are being answered. Try again in a moment.";
const AT_OLLAMA: &str = "This model does not run in your network any more, but at Ollama. The owner of this server can allow that under Settings, AI models.";
const STOPPING: &str = "The server is stopping. The change was not made; try again in a moment.";

/// At once: questions of all and of one person, and beside them pictures and recordings.
const MOST_ANSWERS: usize = 4;
const MOST_OF_ONE: usize = 2;
const MOST_OTHERS: usize = 2;
const MOST_PICTURES: usize = 20;
/// What a program at home says of one model: a few lines matter, and its licence comes
/// along.
const LARGEST_SHOW: usize = 1024 * 1024;
const LARGEST_PICTURE: usize = 7 * 1024 * 1024;
/// Of all pictures of one request, and of one recording.
const LARGEST_SENT: usize = 14 * 1024 * 1024;
/// What a picture is taken for where nobody says it: about what the services count
/// for a large one.
const TOKENS_OF_A_PICTURE: usize = 1500;
const LIST_IS_GOOD: Duration = Duration::from_secs(10 * 60);
const DAY_MS: i64 = 86_400_000;

/* ------------------------------------------------------------ what goes wrong */

/// A request that is refused, with the sentence for whoever made it.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub message: String,
    /// Said beside it.
    pub more: Vec<(&'static str, Value)>,
    pub headers: Vec<(&'static str, String)>,
}

impl Refusal {
    pub fn new(status: u16, message: impl Into<String>) -> Refusal {
        Refusal { status, message: message.into(), more: Vec::new(), headers: Vec::new() }
    }

    fn and(mut self, name: &'static str, value: impl Into<Value>) -> Refusal {
        self.more.push((name, value.into()));
        self
    }

    pub fn to_json(&self) -> Value {
        let mut said = Map::from_iter([("error".to_string(), Value::from(self.message.as_str()))]);
        said.extend(self.more.iter().map(|(name, value)| (name.to_string(), value.clone())));
        Value::Object(said)
    }
}

/// A model that did not answer: one word for a program, and a sentence for people.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelError {
    pub why: Why,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Failed {
    Refused(Refusal),
    Model(ModelError),
    /// The file with the keys and rules cannot be read. Why names the file, so it is
    /// for whoever looks after the server only.
    Keys(String),
    /// An accident. Only whoever looks after the server hears what it was.
    Internal(String),
}

impl From<Refusal> for Failed {
    fn from(refusal: Refusal) -> Failed {
        Failed::Refused(refusal)
    }
}

impl From<ModelError> for Failed {
    fn from(error: ModelError) -> Failed {
        Failed::Model(error)
    }
}

/* ------------------------------------------------------------ who asks */

pub type Later<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Whoever made a request, to be asked again while its answer takes its time.
pub trait Asker: Send + Sync {
    /// Who they are by now, or why they are nobody any more.
    fn as_of_now(&self) -> Later<'_, Result<Caller, Failed>>;
}

/// Whose rules they are: nobody but a person or an AI has any.
fn ruled(caller: &Caller) -> ActorKind {
    if caller.actor.kind == ActorKind::Person { ActorKind::Person } else { ActorKind::Ai }
}

pub fn is_owner(caller: &Caller) -> bool {
    let Actor { kind, id, via, .. } = &caller.actor;
    *kind == ActorKind::Person && id == "owner" && *via == Some(Via::Token)
}

fn none_on(name: UseName) -> Refusal {
    Refusal::new(409, format!("No AI model is turned on for {}.", name.said()))
}

/* ------------------------------------------------------------ the settings, as they are now */

/// Which file the settings were read from.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Of {
    Nothing,
    File(FileStamp),
    /// It cannot be looked at, so nobody knows whether it is still the same.
    Unknown,
}

#[derive(Clone)]
struct Known {
    of: Of,
    settings: Arc<Settings>,
    /// The file is there and says nothing anybody could read.
    broken: Option<Refusal>,
}

/// How long a model is waited for.
#[derive(Debug, Clone, Copy)]
struct Waits {
    outside: Times,
    own: Times,
    list: Times,
    look: Times,
    again: [Duration; 2],
    /// How often the settings are looked at while a model answers.
    watch: Duration,
}

impl Default for Waits {
    fn default() -> Waits {
        let (outside, own, list, look, again) = (wire::OUTSIDE, wire::OWN, wire::LIST, wire::LOOK, wire::AGAIN);
        Waits { outside, own, list, look, again, watch: Duration::from_millis(500) }
    }
}

/// The addresses behind a name, and where each is.
type LookUp = dyn Fn(&str) -> Later<'static, Vec<(IpAddr, Where)>> + Send + Sync;

/// How this computer and its network are asked. A test has others.
struct Ways {
    look_up: Box<LookUp>,
    is_here: fn(IpAddr) -> bool,
    log: Box<dyn Fn(&str) + Send + Sync>,
}

impl Default for Ways {
    fn default() -> Ways {
        let look_up = |host: &str| -> Later<'static, _> {
            let host = host.to_string();
            Box::pin(async move { looked_up(&host).await })
        };
        Ways { look_up: Box::new(look_up), is_here: on_this_computer, log: Box::new(|line| eprintln!("{line}")) }
    }
}

/// Where the services are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum At {
    Home,
    /// A server on this computer stands in for them, for a test.
    StandIn(u16),
    /// Something was said that is no such server. Then none is asked at all, as going
    /// on with the real ones is the opposite of what was asked for.
    Nowhere,
}

impl At {
    fn of(said: Option<&str>) -> At {
        let Some(said) = said else { return At::Home };
        let port = said.strip_prefix("http://127.0.0.1:").map(|rest| rest.strip_suffix('/').unwrap_or(rest));
        let port = port.filter(|port| port.bytes().all(|b| b.is_ascii_digit())).and_then(|port| port.parse().ok());
        port.filter(|port| *port > 0).map_or(At::Nowhere, At::StandIn)
    }
}

/* ------------------------------------------------------------ something a model does */

struct Doing {
    /// What for; `None` when it is only tried.
    what: Option<UseName>,
    /// As it was when it began.
    connection: Connection,
    model: String,
    outside: AtomicBool,
    effort: bool,
    /// What is kept was sent too, as the owner had allowed it.
    trusted: AtomicBool,
    who: Actor,
    owner: bool,
    /// It began on.
    day: String,
    stopping: CancellationToken,
}

impl Doing {
    fn is_outside(&self) -> bool {
        self.outside.load(Ordering::Relaxed)
    }

    /// Whether it could begin like this under these settings.
    fn holds_under(&self, settings: &Settings) -> bool {
        let Some(is) = settings.connection(&self.connection.id) else { return false };
        let is_same = is.key == self.connection.key && is.address == self.connection.address;
        let needs_leave = self.trusted.load(Ordering::Relaxed) && self.connection.kept_to.is_some();
        let is_used = self.what.is_none_or(|name| {
            settings.of(name).is_some_and(|now| {
                now.connection == is.id && now.model == self.model && now.outside == self.is_outside()
            })
        });
        is_same && (!needs_leave || is.kept_to.is_some()) && is_used && (self.owner || settings.everyone)
    }
}

/// Counts among those under way until it is dropped.
struct Job {
    doing: Arc<Doing>,
    models: Arc<Models>,
}

impl Deref for Job {
    type Target = Doing;

    fn deref(&self) -> &Doing {
        &self.doing
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        let mut jobs = self.models.jobs();
        jobs.all.retain(|job| !Arc::ptr_eq(job, &self.doing));
        if jobs.all.is_empty() {
            self.models.none_left.notify_waiters();
        }
    }
}

#[derive(Default)]
struct Jobs {
    all: Vec<Arc<Doing>>,
    is_watched: bool,
}

/// Where a program at home is, and what it says of the model.
struct Found {
    ip: Option<IpAddr>,
    trusted: bool,
    here: bool,
    outside: bool,
    trouble: Option<Trouble>,
}

/// What came of a question to a model.
struct Outcome {
    why: Option<Why>,
    read: u64,
    written: u64,
    /// They said themselves how much it was.
    counted: bool,
    other: Option<String>,
}

/// A question to a model, counted when it is over. That is when it ends, and also when
/// whoever listened gives up or falls over: the model has worked for it all the same.
struct Talk<'a> {
    models: &'a Models,
    job: &'a Doing,
    what: UseName,
    /// By our own count.
    sent: usize,
    /// `None` when there is nobody to ask.
    conversation: Option<Conversation<'a>>,
    is_stopped: bool,
    is_over: bool,
}

impl Talk<'_> {
    /// More of the answer, or `None` when it is over.
    async fn next(&mut self) -> Option<Vec<Heard>> {
        if self.is_stopped {
            return None;
        }
        self.conversation.as_mut()?.next().await
    }

    /// Nobody may hear the rest.
    fn stop(&mut self) {
        self.is_stopped = true;
    }

    /// Writes down what it took.
    fn end(mut self) -> Outcome {
        self.is_over = true;
        self.count()
    }

    fn count(&mut self) -> Outcome {
        let away = wire::Said { why: Some(Why::Away), ..wire::Said::default() };
        let said = self.conversation.take().map_or(away, Conversation::end);
        let why = if self.is_stopped { Some(Why::Stopped) } else { said.why };
        // One that broke off had not said yet what it wrote last.
        let ours = tokens(&said.text) as u64;
        let written = if why.is_none() { said.written.unwrap_or(ours) } else { said.written.unwrap_or(0).max(ours) };
        let (read, written) = if said.asked { (said.read.unwrap_or(self.sent as u64), written) } else { (0, 0) };
        let asked = said.asked && self.job.what.is_some();
        self.models.count(self.job, self.what, Count { asked, read, written, ..Count::default() });
        if let Some(why) = why {
            self.models.tell_log(self.job, why, said.status);
        }
        let counted = said.read.is_some() || said.written.is_some();
        Outcome { why, read, written, counted, other: said.other.filter(|other| *other != self.job.model) }
    }
}

impl Drop for Talk<'_> {
    fn drop(&mut self) {
        if !self.is_over {
            // Nobody waits for the rest, so nothing went wrong with the model.
            self.is_stopped = true;
            self.count();
        }
    }
}

/// What somebody else in the server wants of a model.
pub struct Wanted<'a> {
    /// `Answer` or `Look`.
    pub what: UseName,
    pub caller: &'a Caller,
    pub system: String,
    pub parts: Vec<Part>,
    /// The form of the answer, in the letters it is to be sent in.
    pub schema: Option<String>,
    /// How long the answer may be, in tokens.
    pub most: usize,
    /// Cancelled when nobody waits any more.
    pub signal: CancellationToken,
}

/// A recording to be written down. `seconds`: how long it is, which is what is counted.
pub struct Heardable<'a> {
    pub caller: &'a Caller,
    pub name: String,
    pub mime: String,
    pub bytes: bytes::Bytes,
    pub seconds: f64,
    pub language: Option<String>,
    pub times: bool,
    pub speakers: bool,
    pub signal: CancellationToken,
}

/// What a model answered, and how many tokens it took.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answered {
    pub text: String,
    pub read: u64,
    pub written: u64,
}

/// What is used for something.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Used {
    pub service: String,
    pub company: String,
    pub model: String,
    pub outside: bool,
    /// Of what listens: whether it says when something was said, and by whom.
    pub times: bool,
    pub speakers: bool,
    /// Of what listens: it reads WAV and nothing else for sure.
    pub wav: bool,
}

/* ------------------------------------------------------------ all of them */

/// By the model of a connection.
type LearntOf = HashMap<String, Arc<Mutex<Learnt>>>;

/// The models of one server.
pub struct Models {
    /// `None`: there are none, and nobody can connect one.
    file: Option<PathBuf>,
    /// Both ways to write where that is.
    places: Vec<PathBuf>,
    /// Folders the desktop app hides from AIs.
    hidden: Mutex<Vec<String>>,
    stopping: CancellationToken,
    at: At,
    waits: Waits,
    ways: Ways,
    book: Book,
    /// One look after the other: an older one that ends last would bring back what
    /// has gone.
    known: tokio::sync::Mutex<Known>,
    jobs: Mutex<Jobs>,
    none_left: Notify,
    /// What was learnt of the models of a connection by asking them.
    learnt: Mutex<HashMap<String, LearntOf>>,
    lists: Mutex<HashMap<String, (Instant, kinds::Models)>>,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Models {
    /// `stopping` ends everything a model does, for good. The counts are kept beside
    /// the settings.
    pub fn new(file: Option<PathBuf>, hidden: Vec<String>, stopping: CancellationToken) -> Models {
        let at = std::env::var_os("SPACELINK_MODELS_AT").map(|at| at.to_string_lossy().into_owned());
        let uses = file.as_ref().map(|file| file.with_file_name("models-use.json")).unwrap_or_default();
        let places = file.iter().map(|file| resolve_from_cwd(&path_text(file)));
        let places = places.flat_map(|file| [real_of(&file), file]).collect();
        Models {
            file,
            places,
            hidden: Mutex::new(hidden),
            stopping,
            at: At::of(at.as_deref()),
            waits: Waits::default(),
            ways: Ways::default(),
            book: Book::new(uses, now_ms),
            known: tokio::sync::Mutex::new(Known {
                of: Of::Nothing,
                settings: Arc::new(Settings::read(&fresh())),
                broken: None,
            }),
            jobs: Mutex::default(),
            none_left: Notify::new(),
            learnt: Mutex::default(),
            lists: Mutex::default(),
        }
    }

    /// Whether anybody can connect one here.
    pub fn is_on(&self) -> bool {
        self.file.is_some()
    }

    /// Whether the keys lie among the notes of a folder. The commands and the start
    /// refuse that. This is for one that was written down in another way since, and it
    /// asks no disk, which may not answer.
    pub fn lie_in(&self, folder: &str) -> bool {
        let folder = resolve_from_cwd(folder);
        self.places.iter().any(|place| is_among(&folder, place))
    }

    /// Takes away what a server left that ended while it wrote the file.
    pub(crate) fn tidy(&self) {
        if let Some(file) = self.file.clone() {
            drop(tokio::task::spawn_blocking(move || tidy(&file)));
        }
    }

    /// Folders that no AI gets to see, whatever its own rules say.
    pub fn hide(&self, folders: Vec<String>) {
        *held(&self.hidden) = folders;
    }

    fn jobs(&self) -> MutexGuard<'_, Jobs> {
        held(&self.jobs)
    }

    /* ------------------------------------------------------------ the settings */

    /// Looks at the file, and ends what began under settings that no longer hold.
    /// Until what this gives is let go, they stay as they are.
    async fn look(&self) -> tokio::sync::MutexGuard<'_, Known> {
        let mut known = self.known.lock().await;
        let Some(file) = self.file.clone() else { return known };
        let before = known.of.clone();
        let looked = tokio::task::spawn_blocking(move || {
            let of = match fs::metadata(&file) {
                Ok(info) => Of::File(FileStamp::of(&info)),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Of::Nothing,
                Err(_) => Of::Unknown,
            };
            if of == before && of != Of::Unknown {
                return None;
            }
            let said = load(&file).map(|said| Settings::read(&said.unwrap_or_else(fresh)));
            Some((of, said))
        });
        if let Ok(Some((of, said))) = looked.await {
            let (settings, broken) = match said {
                Ok(settings) => (settings, None),
                Err(refusal) => (Settings::read(&fresh()), Some(refusal)),
            };
            for job in self.jobs().all.iter().filter(|job| !job.holds_under(&settings)) {
                job.stopping.cancel();
            }
            *known = Known { of, settings: Arc::new(settings), broken };
        }
        known
    }

    async fn current(&self) -> Known {
        self.look().await.clone()
    }

    /// Ends what is done through a connection, and forgets what was learnt of it.
    fn end_on(&self, id: &str) {
        for job in self.jobs().all.iter().filter(|job| job.connection.id == id) {
            job.stopping.cancel();
        }
        held(&self.learnt).remove(id);
        held(&self.lists).remove(id);
    }

    /// Changes the file, whole or not at all. What this version does not know in it
    /// stays. `work` may block.
    async fn change<W>(&self, work: W) -> Result<(), Failed>
    where
        W: FnOnce(&mut Map<String, Value>, &Settings) -> Result<(), Failed> + Send + 'static,
    {
        self.change_or("The settings were not kept", work).await
    }

    /// The same. `failed` is what is said when it cannot be written.
    async fn change_or<W>(&self, failed: &str, work: W) -> Result<(), Failed>
    where
        W: FnOnce(&mut Map<String, Value>, &Settings) -> Result<(), Failed> + Send + 'static,
    {
        let Some(file) = &self.file else { return Err(Failed::Internal("there is no file for AI models".into())) };
        let changed = in_turn(file, move |file| {
            with_file_lock(file, || {
                let mut said = match load(file) {
                    Ok(before) => whole(before),
                    Err(refusal) => return Ok(Err(Failed::from(refusal))),
                };
                let before = Settings::read(&said);
                match work(&mut said, &before) {
                    Ok(()) => save(file, said).map(Ok),
                    Err(failed) => Ok(Err(failed)),
                }
            })
        });
        match changed.await {
            Ok(changed) => changed?,
            Err(error) => {
                let code = settings::code_of(&error);
                return Err(Refusal::new(500, format!("{failed}: {code}.")).into());
            }
        }
        drop(self.look().await);
        Ok(())
    }

    /* ------------------------------------------------------------ who, and what leaves */

    pub(crate) fn refuse_change(&self) -> Result<(), Refusal> {
        if self.stopping.is_cancelled() { Err(Refusal::new(503, STOPPING)) } else { Ok(()) }
    }

    fn who_may(caller: &Caller, known: &Known, name: UseName) -> Result<(), Refusal> {
        if caller.actor.kind != ActorKind::Person {
            return Err(Refusal::new(403, NOT_FOR_AIS));
        }
        match &known.broken {
            Some(broken) if is_owner(caller) => Err(broken.clone()),
            // Nobody knows whom the owner let in, and there is nothing to ask either.
            Some(_) => Err(none_on(name)),
            None if is_owner(caller) || known.settings.everyone => Ok(()),
            None => Err(Refusal::new(403, OWNER_ASKS)),
        }
    }

    async fn over_limit(&self, settings: &Settings, name: UseName) -> Result<(), Refusal> {
        if !settings.of(name).is_some_and(|is| is.outside) {
            return Ok(());
        }
        let (used, heard) = self.book.today().await;
        let refused = |message: String| {
            let until = format!("{}T00:00:00Z", day_of(self.book.now() + DAY_MS));
            Err(Refusal::new(429, message).and("why", "limit").and("until", until))
        };
        match (name, settings.hours, settings.limit) {
            (UseName::Listen, Some(hours), _) if heard >= hours * 3600.0 => {
                let word = if hours == 1.0 { "hour" } else { "hours" };
                refused(format!("Today's {hours} {word} of recordings are used up."))
            }
            (UseName::Answer | UseName::Look, _, Some(limit)) if used >= limit => refused(LIMIT_REACHED.into()),
            _ => Ok(()),
        }
    }

    async fn may_not(&self, caller: &Caller, name: UseName) -> Result<(), Refusal> {
        let known = self.current().await;
        Models::who_may(caller, &known, name)?;
        if known.settings.of(name).is_none() {
            return Err(none_on(name));
        }
        self.over_limit(&known.settings, name).await
    }

    async fn hidden_now(&self, state: &ServerState) -> Result<Vec<String>, Failed> {
        let said = state.keys.said().await.map_err(|error| Failed::Keys(error.message))?;
        Ok(hidden_from(&said, &held(&self.hidden)))
    }

    /// Before a file gets another name: what is held back under the old one is so under
    /// the new one too, from the first moment on. The old name stays on the list, as
    /// another vault may have such a folder. Whether the list had to be changed.
    pub(crate) async fn follow(
        &self,
        state: &ServerState,
        store: &VaultStore,
        [from, to]: [&str; 2],
        by_owner: bool,
    ) -> Result<bool, Failed> {
        let Known { of, settings, broken } = self.current().await;
        // Without a file there is no list, and by one that cannot be read nothing is sent.
        if of == Of::Nothing || broken.is_some() || !self.is_on() {
            return Ok(false);
        }
        let hidden = if settings.keep_hidden { self.hidden_now(state).await.unwrap_or_default() } else { Vec::new() };
        let held = move |keep: &Value| match keep.as_array() {
            Some(keep) => {
                keep.iter().cloned().chain(hidden.iter().map(|folder| Value::from(folder.as_str()))).collect()
            }
            None => vec![Value::Null],
        };
        let rules = kept_rules(&held(&settings.keep).into(), false, &[], false);
        if leaves(&rules, from) || !leaves(&rules, to) {
            return Ok(false);
        }
        // Nothing else can lie in the way of either.
        let top_of = |path: &str| {
            let key = folder_key(path).unwrap_or_default();
            let top = key.split('/').next().unwrap_or_default();
            top.strip_suffix(".md").unwrap_or(top).to_string()
        };
        let near = [top_of(from), top_of(to)];
        let files = store.list_for(move |path, _| near.contains(&top_of(path))).await;
        let files = files.map_err(|error| Refusal::new(error.status(), error.message()))?;
        let files: Vec<String> = files.into_iter().map(|file| file.path).collect();
        let (from, to) = (from.to_string(), to.to_string());
        let more =
            move |keep: &Value| moved_with(Move { held: &held(keep), from: &from, to: &to, files: &files, by_owner });
        if more(&settings.keep).is_empty() {
            return Ok(false);
        }
        let failed = "It was not moved, because the settings of the AI models could not be written";
        let work = move |said: &mut Map<String, Value>, before: &Settings| {
            let also = more(&before.keep);
            if let Some(keep) = before.keep.as_array().filter(|_| !also.is_empty()) {
                said.insert("keep".into(), keep.iter().cloned().chain(also.into_iter().map(Value::from)).collect());
            }
            Ok(())
        };
        self.change_or(failed, work).await?;
        Ok(true)
    }

    /// `all`: it goes where the owner lets everything go.
    async fn kept_now(&self, state: &ServerState, settings: &Settings, all: bool) -> Result<Rules, Failed> {
        let hidden = if all { Vec::new() } else { self.hidden_now(state).await? };
        Ok(kept_rules(&settings.keep, settings.keep_hidden, &hidden, all))
    }

    /// Where the address of a program at home leads now: what is not at home is left
    /// out.
    async fn leads_to(&self, connection: &Connection, until: Instant) -> Vec<IpAddr> {
        let Some(address) = &connection.address else { return Vec::new() };
        let found = timeout_at(until, (self.ways.look_up)(&address.host)).await.unwrap_or_default();
        found.into_iter().filter(|(_, place)| *place == Where::Own).map(|(ip, _)| ip).collect()
    }

    /// Whether everything may go to a program at home: it is on this computer, or the
    /// owner allowed it for this very model at this very address.
    fn is_trusted(&self, ip: IpAddr, model: &str, connection: &Connection) -> bool {
        (self.ways.is_here)(ip) || is_allowed(ip, model, connection.kept_to.as_ref())
    }

    async fn is_here(&self, connection: &Connection) -> bool {
        let ips = self.leads_to(connection, Instant::now() + Duration::from_secs(2)).await;
        !ips.is_empty() && ips.into_iter().all(self.ways.is_here)
    }

    /* ------------------------------------------------------------ a service, or a program at home */

    fn target_of(&self, connection: &Connection, ips: Vec<IpAddr>) -> Result<Target, Trouble> {
        let stand_in = match self.at {
            At::Home => None,
            At::StandIn(port) => Some(port),
            At::Nowhere if !connection.is_own() => return Err(Trouble::of(Why::Away)),
            At::Nowhere => None,
        };
        let own = || Some(Target::own(connection.address.clone()?, ips));
        Target::service(connection.kind, stand_in).or_else(own).ok_or(Trouble::of(Why::Away))
    }

    /// What people are told that it is: the service, and whose. `owner`: whether it is
    /// the owner who is told.
    fn names_of(connection: &Connection, outside: bool, owner: bool) -> (String, String) {
        match connection.kind.service() {
            Some(service) => (service.service.to_string(), service.company.to_string()),
            None if outside => ("Ollama Cloud".to_string(), "Ollama".to_string()),
            None if owner => (connection.name.clone(), String::new()),
            None => (connection.name_for_others(), String::new()),
        }
    }

    /// What somebody is told who may know everything about it. `here`: it runs, or
    /// should, on the computer of the server.
    fn problem(why: Why, connection: &Connection, model: &str, here: bool) -> ModelError {
        Models::problem_for(why, connection, model, false, here, true)
    }

    fn problem_for(
        why: Why,
        connection: &Connection,
        model: &str,
        outside: bool,
        here: bool,
        owner: bool,
    ) -> ModelError {
        let (service, _) = Models::names_of(connection, outside, owner);
        let address = connection.address.as_ref().filter(|_| owner).map(ToString::to_string);
        let own = connection.is_own() && !outside;
        let about = About { service: &service, model, own, here, address: address.as_deref() };
        ModelError { why, message: sentence_for(why, about) }
    }

    /// What a program at home has, as it lists it, and who gave the list. Some have a
    /// second list that says more: where a model really runs.
    async fn program_has(
        &self,
        connection: &Connection,
        ips: Vec<IpAddr>,
        within: &Within,
    ) -> Result<(IpAddr, Listed), Trouble> {
        let key = connection.key.as_deref();
        let tags = ask_once(&self.target_of(connection, ips.clone())?, &tags_for(key), within).await;
        // The one that took the connection is asked again, and no other.
        let ips = match tags {
            Ok((said, ip)) if said.get("models").is_some_and(|list| list.is_array() || list.is_null()) => {
                return Ok((ip, Listed { tags: Some(said), list: None }));
            }
            Ok((_, ip)) => vec![ip],
            // Any answer at all: it is there, and only not that program.
            Err(trouble) if trouble.status.is_some() => ips,
            Err(trouble) => return Err(trouble),
        };
        let asked = ask_once(&self.target_of(connection, ips)?, &list_for(Kind::Own, key), within).await;
        let away = |status| Trouble { status, ..Trouble::of(Why::Away) };
        let (said, ip) = asked.map_err(|trouble| match trouble.why {
            Why::Key | Why::Rights | Why::Money | Why::Day | Why::Busy | Why::Stopped => trouble,
            _ => away(trouble.status),
        })?;
        if !is_list(Kind::Own, &said) {
            return Err(away(Some(200)));
        }
        Ok((ip, Listed { tags: None, list: Some(said) }))
    }

    /// The models of a connection, asked for now. Once: somebody stands before it.
    async fn ask_list(&self, connection: &Connection) -> Result<kinds::Models, Trouble> {
        let within = Within::new(self.waits.list, self.stopping.clone());
        let key = connection.key.as_deref();
        if !connection.is_own() {
            let target = self.target_of(connection, Vec::new())?;
            let (said, _) = ask_once(&target, &list_for(connection.kind, key), &within).await?;
            return if is_list(connection.kind, &said) {
                Ok(models_of(connection.kind, &said))
            } else {
                Err(Trouble::of(Why::Broken))
            };
        }
        let ips = self.leads_to(connection, within.until).await;
        let (ip, Listed { tags, list }) = self.program_has(connection, ips, &within).await?;
        let target = self.target_of(connection, vec![ip])?;
        let names = entries_of(None, tags.as_ref()).into_iter().take(MOST_MODELS).map(|entry| entry.id.to_string());
        let (names, shows) = (Mutex::new(names.collect::<Vec<_>>().into_iter()), Mutex::new(Map::new()));
        let within = Within { most: LARGEST_SHOW, ..within };
        let next = async || {
            while Instant::now() < within.until {
                let Some(name) = held(&names).next() else { return };
                // One it says nothing of is in the list all the same.
                if let Ok((said, _)) = ask_once(&target, &show_for(key, &name), &within).await {
                    held(&shows).insert(name, can_of(&said));
                }
            }
        };
        tokio::join!(next(), next(), next(), next());
        Ok(own_models(list.as_ref(), tags.as_ref(), &held(&shows)))
    }

    async fn list_of(&self, connection: &Connection) -> Result<kinds::Models, Trouble> {
        let known = held(&self.lists).get(&connection.id).filter(|(until, _)| *until > Instant::now()).cloned();
        if let Some((_, list)) = known {
            return Ok(list);
        }
        let list = self.ask_list(connection).await?;
        self.keep_list(connection, &list);
        Ok(list)
    }

    /// At home models come and go, and asking costs nothing.
    fn keep_list(&self, connection: &Connection, list: &kinds::Models) {
        if !connection.is_own() {
            held(&self.lists).insert(connection.id.clone(), (Instant::now() + LIST_IS_GOOD, list.clone()));
        }
    }

    /// Looks at a program at home before it is sent anything: where it is now, and
    /// whether the model still runs there.
    async fn look_at(&self, connection: &Connection, model: &str, signal: &CancellationToken) -> Found {
        let within = Within::new(self.waits.look, signal.clone());
        let ips = self.leads_to(connection, within.until).await;
        let is_here = self.ways.is_here;
        let trusts = |ip| self.is_trusted(ip, model, connection);
        match self.program_has(connection, ips.clone(), &within).await {
            Ok((ip, listed)) => {
                let all = entries_of(listed.list.as_ref(), listed.tags.as_ref());
                let latest = format!("{model}:latest");
                let entry = all.iter().find(|one| one.id == model).or_else(|| all.iter().find(|one| one.id == latest));
                let outside = entry.is_some_and(Entry::runs_elsewhere) || Entry::named(model).runs_elsewhere();
                let trouble = if entry.is_none() { Some(Trouble::of(Why::Model)) } else { None };
                if connection.kept_to.as_ref().is_some_and(|kept| !kept.is_at(ip)) {
                    self.forget_trust(connection).await;
                }
                Found { ip: Some(ip), trusted: trusts(ip), here: is_here(ip), outside, trouble }
            }
            // Nobody answers there. Which notes would have been kept from it is still
            // told by where it should be.
            Err(trouble) => {
                let all = |is: &dyn Fn(IpAddr) -> bool| !ips.is_empty() && ips.iter().all(|ip| is(*ip));
                let (trusted, here) = (all(&trusts), all(&is_here));
                Found { ip: None, trusted, here, outside: false, trouble: Some(trouble) }
            }
        }
    }

    /// It is another PC now than the one it was allowed for. It is asked anew every
    /// time, so nothing hangs on whether that is kept.
    async fn forget_trust(&self, connection: &Connection) {
        let (id, ip) = (connection.id.clone(), connection.kept_to.as_ref().map(|kept| kept.ip.clone()));
        let forget = move |said: &mut Map<String, Value>, _: &Settings| {
            if let Some(entry) = entry_of(said, &id) {
                let is = entry.get("keptTo").and_then(|kept| kept.get("ip")).and_then(Value::as_str);
                if is == ip.as_deref() {
                    entry.insert("keptTo".into(), Value::Null);
                }
            }
            Ok(())
        };
        let _ = self.change(forget).await;
    }

    /// It runs at somebody else's now, and nobody agreed to that.
    async fn turn_off(&self, name: UseName, was: &Doing) -> Refusal {
        let (connection, model) = (was.connection.id.clone(), was.model.clone());
        let turn_off = move |said: &mut Map<String, Value>, _: &Settings| {
            let Some(is) = said.get_mut("uses").and_then(|uses| uses.get_mut(name.word())) else { return Ok(()) };
            let has = |field: &str, value: &str| is.get(field).and_then(Value::as_str) == Some(value);
            if has("connection", &connection) && has("model", &model) && is.get("outside") != Some(&json!(true)) {
                *is = Value::Null;
            }
            Ok(())
        };
        let _ = self.change(turn_off).await;
        Refusal::new(409, AT_OLLAMA)
    }

    /* ------------------------------------------------------------ something a model does */

    /// To be called while the settings it begins under stay as they are.
    fn begin(
        self: &Arc<Self>,
        what: Option<UseName>,
        connection: &Connection,
        is: &Use,
        caller: &Caller,
    ) -> Result<Job, Refusal> {
        // What begins behind the end of all others would never be written down.
        self.refuse_change()?;
        let mut jobs = self.jobs();
        let is_answer = what == Some(UseName::Answer);
        let is_alike = |job: &&Arc<Doing>| match job.what {
            Some(other) => is_answer == (other == UseName::Answer),
            None => false,
        };
        let is_theirs = |job: &&Arc<Doing>| job.who.via == caller.actor.via && job.who.id == caller.actor.id;
        let alike = jobs.all.iter().filter(is_alike).count();
        let theirs = jobs.all.iter().filter(is_alike).filter(is_theirs).count();
        let is_full = alike >= if is_answer { MOST_ANSWERS } else { MOST_OTHERS };
        if what.is_some() && (is_full || (is_answer && theirs >= MOST_OF_ONE)) {
            let headers = vec![("retry-after", "5".to_string())];
            return Err(Refusal { headers, ..Refusal::new(429, TOO_MANY) });
        }
        let doing = Arc::new(Doing {
            what,
            connection: connection.clone(),
            model: is.model.clone(),
            outside: AtomicBool::new(is.outside),
            effort: is.effort,
            trusted: AtomicBool::new(false),
            who: caller.actor.clone(),
            owner: is_owner(caller),
            day: day_of(self.book.now()),
            stopping: self.stopping.child_token(),
        });
        jobs.all.push(Arc::clone(&doing));
        if !std::mem::replace(&mut jobs.is_watched, true) {
            tokio::spawn(Arc::clone(self).watch());
        }
        Ok(Job { doing, models: Arc::clone(self) })
    }

    /// A command can take the keys away while a model answers, and nobody else would
    /// tell.
    async fn watch(self: Arc<Self>) {
        loop {
            tokio::time::sleep(self.waits.watch).await;
            {
                let mut jobs = self.jobs();
                if jobs.all.is_empty() {
                    jobs.is_watched = false;
                    return;
                }
            }
            drop(self.look().await);
        }
    }

    /// Without what was asked, by whom, of which model, or where.
    fn tell_log(&self, job: &Doing, why: Why, status: Option<u16>) {
        if why == Why::Stopped || job.stopping.is_cancelled() {
            return;
        }
        let service = job.connection.kind.service().map_or("an own program", |service| service.service);
        let why = why.word();
        (self.ways.log)(&match status {
            Some(status) => format!("models: {service} answered {status} ({why})"),
            None => format!("models: {service} did not answer ({why})"),
        });
    }

    fn count(&self, job: &Doing, what: UseName, count: Count) {
        let outside = job.is_outside();
        let (service, _) = Models::names_of(&job.connection, outside, true);
        let (connection, who) = (job.connection.id.clone(), job.who.name.clone());
        self.book.add(&job.day, &Count { connection, service, outside, what: Some(what), who, ..count });
    }

    /// Begins to ask. `ip`: where the program at home was found. `may_go`: whether what
    /// is asked may still be sent.
    fn speak<'a>(
        &'a self,
        job: &'a Doing,
        ip: Option<IpAddr>,
        what: UseName,
        (system, parts, schema, most): (String, Vec<Part>, Option<String>, usize),
        may_go: Option<MayGo<'a>>,
    ) -> Talk<'a> {
        let connection = &job.connection;
        let size = |part: &Part| match part {
            Part::Text(text) => tokens(text),
            Part::Image { .. } => TOKENS_OF_A_PICTURE,
        };
        let sent = tokens(&system) + parts.iter().map(size).sum::<usize>();
        let learnt = {
            let mut learnt = held(&self.learnt);
            let models = learnt.entry(connection.id.clone()).or_default();
            Arc::clone(models.entry(job.model.clone()).or_default())
        };
        let is_own = connection.is_own();
        let asked = Asked {
            key: connection.key.clone(),
            model: job.model.clone(),
            system,
            parts,
            schema,
            most,
            effort: job.effort,
        };
        let within = Within::new(if is_own { self.waits.own } else { self.waits.outside }, job.stopping.clone());
        let again: &[Duration] = if job.what.is_none() { &[] } else { &self.waits.again };
        let is_long = is_own && sent as f64 > connection.window as f64 * 0.9;
        let target = self.target_of(connection, ip.into_iter().collect()).ok();
        let conversation = target.map(|target| {
            let mut conversation = Conversation::new(target, asked, within, again, learnt, is_long);
            conversation.may_go = may_go;
            conversation
        });
        Talk { models: self, job, what, sent, conversation, is_stopped: false, is_over: false }
    }

    /* ------------------------------------------------------------ for the rest of the server */

    /// Whether somebody may use a model for that now, or why not.
    pub async fn may(&self, caller: &Caller, name: UseName) -> Result<(), Refusal> {
        self.may_not(caller, name).await
    }

    /// Whether a note may be sent to the model that is used for that. Whoever sends
    /// text of notes with [`Self::run`], or a file of the vault, has to ask this for
    /// each of them.
    pub async fn may_leave(&self, state: &ServerState, path: &str, name: UseName) -> Result<bool, Failed> {
        let settings = self.current().await.settings;
        let Some((is, connection)) = settings.used(name) else { return Ok(false) };
        // Notes that came from another server would be asked for here.
        let mut all = false;
        if !is.outside {
            let ips = self.leads_to(connection, Instant::now() + self.waits.look.whole).await;
            let trusts = |ip| self.is_trusted(ip, &is.model, connection);
            all = !ips.is_empty() && ips.into_iter().all(trusts);
        }
        Ok(leaves(&self.kept_now(state, &settings, all).await?, path))
    }

    /// What is used for that.
    pub async fn about(&self, name: UseName) -> Option<Used> {
        let settings = self.current().await.settings;
        let (is, connection) = settings.used(name)?;
        let (service, company) = Models::names_of(connection, is.outside, false);
        let (kind, listens) = (connection.kind, name == UseName::Listen);
        Some(Used {
            service,
            company,
            model: is.model.clone(),
            outside: is.outside,
            times: listens && kind != Kind::Openai,
            speakers: listens && kind == Kind::Gemini,
            wav: listens && kind == Kind::Own,
        })
    }

    /// Begins something for another part of the server.
    async fn begin_for(self: &Arc<Self>, name: UseName, caller: &Caller) -> Result<Job, Failed> {
        self.refuse_change()?;
        self.may_not(caller, name).await?;
        // As they are by now: a change ends what is running, and this is not running yet.
        let known = self.known.lock().await;
        Models::who_may(caller, &known, name)?;
        let (is, connection) = known.settings.used(name).ok_or_else(|| none_on(name))?;
        Ok(self.begin(Some(name), connection, is, caller)?)
    }

    /// Where the program at home is that `job` goes to, once it is known that it can
    /// be asked.
    async fn ready(&self, name: UseName, job: &Job) -> Result<(Option<IpAddr>, bool), Failed> {
        if !job.connection.is_own() {
            return Ok((None, false));
        }
        let found = self.look_at(&job.connection, &job.model, &job.stopping).await;
        if found.outside && !job.is_outside() {
            return Err(self.turn_off(name, job).await.into());
        }
        if let Some(trouble) = found.trouble {
            self.tell_log(job, trouble.why, trouble.status);
            return Err(self.failure(job, trouble.why, found.here).into());
        }
        // Taken back while it was looked at: whoever asks has notes in hand that were
        // let go before.
        let known = self.look().await;
        job.trusted.store(found.trusted, Ordering::Relaxed);
        if !job.holds_under(&known.settings) {
            job.stopping.cancel();
        }
        Ok((found.ip, found.here))
    }

    fn failure(&self, job: &Doing, why: Why, here: bool) -> ModelError {
        Models::problem_for(why, &job.connection, &job.model, job.is_outside(), here, job.owner)
    }

    /// Asks a model something else than a question about the notes. `on_text` is given
    /// each piece as it comes, and `None` when all until then counts no more, because
    /// another model began anew.
    pub async fn run(
        self: &Arc<Self>,
        wanted: Wanted<'_>,
        mut on_text: impl FnMut(Option<&str>) + Send,
    ) -> Result<Answered, Failed> {
        let Wanted { what, caller, system, parts, schema, most, signal } = wanted;
        let job = self.begin_for(what, caller).await?;
        let work = async {
            let (ip, here) = self.ready(what, &job).await?;
            let sizes: Vec<_> = parts
                .iter()
                .filter_map(|part| match part {
                    Part::Image { mime, bytes } => Some((mime.as_str(), bytes.len())),
                    Part::Text(_) => None,
                })
                .collect();
            if sizes.iter().any(|(mime, _)| !matches!(*mime, "image/jpeg" | "image/png" | "image/webp")) {
                return Err(self.failure(&job, Why::Wrong, here).into());
            }
            let all: usize = sizes.iter().map(|(_, size)| size).sum();
            let is_large = sizes.iter().any(|(_, size)| *size > LARGEST_PICTURE);
            if sizes.len() > MOST_PICTURES || is_large || all > LARGEST_SENT {
                return Err(self.failure(&job, Why::Long, here).into());
            }
            let mut text = String::new();
            let mut talk = self.speak(&job, ip, what, (system, parts, schema, most), None);
            while let Some(heard) = talk.next().await {
                for one in heard {
                    match one {
                        Heard::Text(more) => {
                            text.push_str(&more);
                            on_text(Some(&more));
                        }
                        Heard::Again(_) => {
                            text.clear();
                            on_text(None);
                        }
                    }
                }
            }
            let Outcome { why, read, written, .. } = talk.end();
            match why {
                Some(why) => Err(self.failure(&job, why, here).into()),
                None => Ok(Answered { text, read, written }),
            }
        };
        until_stopped(&signal, &job.stopping, work).await
    }

    /// Has a recording written down.
    pub async fn listen(self: &Arc<Self>, recording: Heardable<'_>) -> Result<Written, Failed> {
        let Heardable { caller, name, mime, bytes, seconds, language, times, speakers, signal } = recording;
        let job = self.begin_for(UseName::Listen, caller).await?;
        let work = async {
            let (ip, here) = self.ready(UseName::Listen, &job).await?;
            let connection = &job.connection;
            let sort = mime.strip_prefix("audio/").unwrap_or_default();
            let sort = sort.strip_prefix("x-").or_else(|| sort.strip_prefix("vnd.")).unwrap_or(sort);
            let is_wave = matches!(sort, "wav" | "wave");
            if bytes.len() > LARGEST_SENT && connection.kind != Kind::Claude {
                return Err(self.failure(&job, Why::Long, here).into());
            }
            let (key, model) = (connection.key.clone(), job.model.clone());
            let recording = Recording { key, model, name, mime, bytes, language, times, speakers };
            // Programs at home read this one and often no other.
            let sent = recording_for(connection.kind, &recording).filter(|_| !connection.is_own() || is_wave);
            let sent = sent.ok_or_else(|| self.failure(&job, Why::Wrong, here))?;
            let waits = if connection.is_own() { self.waits.own } else { self.waits.outside };
            let within = Within::new(waits, job.stopping.clone());
            let heard = async {
                let target = self.target_of(connection, ip.into_iter().collect())?;
                let mut tried = 0;
                let said = loop {
                    match ask_once(&target, &sent, &within).await {
                        Ok((said, _)) => break said,
                        Err(trouble) => rest(trouble, tried, &self.waits.again, &within).await?,
                    }
                    tried += 1;
                };
                let heard = written_down(connection.kind, &said, seconds);
                let (read, written) = heard.as_ref().map_or((None, None), |heard| (heard.read, heard.written));
                let (read, written) = (read.unwrap_or(0), written.unwrap_or(0));
                let count = Count { asked: true, read, written, seconds: Some(seconds), ..Count::default() };
                self.count(&job, UseName::Listen, count);
                heard.map_err(|why| Trouble { status: Some(200), ..Trouble::of(why) })
            };
            heard.await.map_err(|trouble| {
                if trouble.sent {
                    // Nobody waited for the end, and it was listened to all the same.
                    let count = Count { asked: true, seconds: Some(seconds), ..Count::default() };
                    self.count(&job, UseName::Listen, count);
                }
                self.tell_log(&job, trouble.why, trouble.status);
                self.failure(&job, trouble.why, here).into()
            })
        };
        until_stopped(&signal, &job.stopping, work).await
    }

    /// Ends everything a model is doing, and writes down what it took. The token this
    /// was made with is to be cancelled before, or something new begins meanwhile.
    pub async fn close(&self) {
        let until = Instant::now() + Duration::from_secs(1);
        loop {
            let none_left = self.none_left.notified();
            tokio::pin!(none_left);
            // From here on it hears of the last one that ends.
            none_left.as_mut().enable();
            if self.jobs().all.is_empty() || timeout_at(until, none_left).await.is_err() {
                break;
            }
        }
        self.book.close().await;
    }
}

/// What a program at home said it has, in one of two ways.
struct Listed {
    tags: Option<Value>,
    list: Option<Value>,
}

/// Whether it is the list of a service or a program.
fn is_list(kind: Kind, said: &Value) -> bool {
    match (kind, said.as_object()) {
        (_, None) => false,
        (Kind::Gemini, Some(said)) => match said.get("models") {
            // This one leaves out what is empty.
            None => !said.contains_key("error"),
            Some(list) => list.is_array() || list.is_null(),
        },
        (_, Some(said)) => said.get("data").is_some_and(|list| list.is_array() || list.is_null()),
    }
}

/// Does `work` to its end, and has it end at once when nobody waits for it any more:
/// what it took is still to be written down.
async fn until_stopped<T>(
    signal: &CancellationToken,
    stopping: &CancellationToken,
    work: impl Future<Output = T>,
) -> T {
    tokio::pin!(work);
    tokio::select! {
        biased;
        () = signal.cancelled() => {
            stopping.cancel();
            work.await
        }
        done = &mut work => done,
    }
}
