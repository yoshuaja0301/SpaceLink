//! A question that is answered from one's own notes: read now, held against the
//! lines the answer names, and stopped as soon as nobody waits for it.

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::Bytes;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep_until};

use super::ask::{
    Ask, INSTRUCTIONS, Message, Passage, Place, SCHEMA, earlier_of, is_answer, message_for, pairs_of, question_of,
    read_passage, tokens,
};
use super::check::{Claims, Judge, Judged, LeftOut, Scanner, ending};
use super::keep::{hidden_from, kept_rules, leaves};
use super::owner::{Asking, most_for};
use super::settings::{Connection, Settings};
use super::{Failed, Heard, Job, Later, Models, Part, Refusal, Trouble, UseName, Why, day_of, held, none_on, ruled};
use crate::access::{Access, Caller, Rules, can};
use crate::common::js::number;
use crate::common::util::random_hex;
use crate::common::{ActorKind, ServerState, VaultError};
use crate::feed::VaultContext;
use crate::http::BoxError;
use crate::vault::VaultStore;

const HAVE_CHANGED: &str = "These notes have changed or are not there. Ask again.";
const MOST_PASSAGES: usize = 24;
/// Of a path and of a hash.
const LONGEST_TEXT: usize = 1000;
/// Without a word for this long, some proxies take a connection for a dead one.
const SIGN_OF_LIFE: Duration = Duration::from_secs(15);
/// Far more than an answer has. Whoever has left so many unread reads no more.
const MOST_UNREAD: usize = 4096;
/// A larger whole number is not always the one that was written.
const LARGEST_WHOLE: f64 = 9_007_199_254_740_991.0;

/// What an answer is told in, for whoever writes it to the asker.
pub type Told = mpsc::Receiver<Result<Bytes, BoxError>>;

/// Which lines of which note are asked about.
struct Asked<'a> {
    path: &'a str,
    hash: &'a str,
    from: usize,
    to: usize,
}

fn places_of(listed: Option<&Value>) -> Result<Vec<Asked<'_>>, Refusal> {
    let one = |one: &'static str, of: &Value| -> Option<usize> {
        let place = number(of.get(one)?.as_number()?);
        (place.fract() == 0.0 && (1.0..=LARGEST_WHOLE).contains(&place)).then_some(place as usize)
    };
    let place = |of| {
        let text = |name| {
            let text: &str = Value::get(of, name)?.as_str()?;
            Some(text).filter(|text| !text.is_empty() && text.chars().count() <= LONGEST_TEXT)
        };
        let (from, to) = (one("from", of)?, one("to", of)?);
        let asked = Asked { path: text("path")?, hash: text("hash")?, from, to };
        (from <= to).then_some(asked)
    };
    let listed = listed.and_then(Value::as_array).filter(|listed| (1..=MOST_PASSAGES).contains(&listed.len()));
    listed.and_then(|listed| listed.iter().map(place).collect()).ok_or_else(|| {
        Refusal::new(400, format!("Give 1 to {MOST_PASSAGES} passages, each with path, hash, from and to."))
    })
}

/// How much of the notes goes along.
fn room_for(connection: &Connection, question: &str, earlier: &[String]) -> usize {
    if !connection.is_own() {
        return 6000;
    }
    let others = tokens(question) + earlier.iter().map(|one| tokens(one)).sum::<usize>();
    connection.window.saturating_sub(most_for(connection) + 700 + others).min(6000)
}

/// The passages by their numbers: those that go along, those that are kept back, and
/// those that are not there.
#[derive(Default)]
struct Passages {
    read: Vec<Passage>,
    kept: Vec<usize>,
    gone: Vec<usize>,
}

/// The passages as they are read now. What somebody may not see, what is not there
/// and what has changed look the same: anything else would tell of what is hidden.
async fn read_passages(
    store: &VaultStore,
    caller: &Caller,
    places: &[Asked<'_>],
    kept: &Rules,
) -> Result<Passages, Failed> {
    let mut all = Passages::default();
    // One note after the other, so that no more than one is held at a time.
    let mut notes: BTreeMap<String, Vec<(usize, &Asked)>> = BTreeMap::new();
    for (at, place) in places.iter().enumerate() {
        let path = match store.resolve_path(place.path) {
            Ok(path) => Some(path.relative),
            Err(VaultError::Path(_)) => None,
            Err(error) => return Err(gone_wrong(error)),
        };
        let is_note = |path: &String| path.to_lowercase().ends_with(".md");
        let sees = |path: &String| can(caller.rules.as_ref(), ruled(caller), path, Access::Read);
        match path.filter(|path| is_note(path) && sees(path)) {
            Some(path) => notes.entry(path).or_default().push((at + 1, place)),
            None => all.gone.push(at + 1),
        }
    }
    for (path, places) in notes {
        let note = match store.read(&path).await {
            Ok(note) => Some(note),
            Err(VaultError::Path(_) | VaultError::NotFound(_)) => None,
            Err(error) => return Err(gone_wrong(error)),
        };
        let note = note.map(|note| (String::from_utf8_lossy(&note.body).into_owned(), note.hash, day_of(note.mtime)));
        let note = note.filter(|(text, ..)| !is_answer(text));
        for (number, Asked { hash, from, to, .. }) in places {
            let passage = note.as_ref().filter(|(_, is, _)| is == hash).and_then(|(text, _, changed)| {
                read_passage(number, Place { path: &path, note: text, changed, from: *from, to: *to })
            });
            match passage {
                None => all.gone.push(number),
                Some(_) if !leaves(kept, &path) => all.kept.push(number),
                Some((passage, _)) => all.read.push(passage),
            }
        }
    }
    all.read.sort_by_key(|passage| passage.number);
    all.kept.sort_unstable();
    all.gone.sort_unstable();
    Ok(all)
}

/// What the disk says that has nothing to do with the note.
fn gone_wrong(error: VaultError) -> Failed {
    if error.is_deliberate() {
        Refusal::new(error.status(), error.message()).into()
    } else {
        Failed::Internal(error.message().to_string())
    }
}

/// An answer on its way to whoever asked.
struct Stream {
    sender: mpsc::Sender<Result<Bytes, BoxError>>,
    last: Mutex<Instant>,
}

impl Stream {
    fn write(&self, text: String) {
        *held(&self.last) = Instant::now();
        // One that is full is taken for gone, and one that is gone needs nothing.
        let _ = self.sender.try_send(Ok(Bytes::from(text)));
    }

    fn send(&self, event: &str, data: &Value) {
        self.write(format!("event: {event}\ndata: {data}\n\n"));
    }

    /// Shows for as long as it is waited for that the connection is not dead.
    async fn stay_alive(&self) {
        loop {
            let until = *held(&self.last) + SIGN_OF_LIFE;
            if until <= Instant::now() {
                self.write(": wait\n\n".into());
            } else {
                sleep_until(until).await;
            }
        }
    }

    /// Until nobody reads it any more.
    async fn left(&self) {
        while !self.sender.is_closed() && self.sender.capacity() > 0 {
            let looks_again = Instant::now() + Duration::from_secs(1);
            tokio::select! {
                () = self.sender.closed() => {}
                () = sleep_until(looks_again) => {}
            }
        }
    }
}

/// Nothing goes to a company that whoever asks was not told of: the owner may have
/// chosen another one since their screen said where it goes. `seen`: the company on
/// their screen, empty for none.
fn refuse_unseen(seen: Option<&Value>, company: &str) -> Result<(), Refusal> {
    match seen.and_then(Value::as_str) {
        Some(seen) if !company.is_empty() && seen != company => Err(Refusal::new(
            409,
            format!("Nothing was sent: questions go to {company} now. Ask again to send it there."),
        )),
        _ => Ok(()),
    }
}

/// All that a question needs, once nothing speaks against it any more.
struct Prepared {
    job: Job,
    asking: Asking,
    ip: Option<IpAddr>,
    here: bool,
    trouble: Option<Trouble>,
    passages: Vec<Passage>,
    message: Message,
    /// What the asker is told first.
    start: Value,
}

impl Models {
    /// `POST /api/models/ask`, after [`Self::refuse_question`]. What comes of it is
    /// told piece by piece; whoever drops that ends it.
    pub(crate) async fn answer(
        self: &Arc<Self>,
        asking: Asking,
        context: &VaultContext,
        body: &Map<String, Value>,
    ) -> Result<Told, Failed> {
        let gone = asking.gone.clone();
        let question = question_of(body.get("question"))
            .ok_or_else(|| Refusal::new(400, "Ask a question of 1 to 1,000 characters."))?;
        let places = places_of(body.get("passages"))?;

        self.may_not(&asking.caller, UseName::Answer).await?;
        let job = {
            // As they are by now: a change ends what is running, and this is not
            // running yet.
            let known = self.known.lock().await;
            Models::who_may(&asking.caller, &known, UseName::Answer)?;
            let (is, connection) = known.settings.used(UseName::Answer).ok_or_else(|| none_on(UseName::Answer))?;
            let (_, company) = Models::names_of(connection, is.outside, false);
            refuse_unseen(body.get("company"), &company)?;
            self.begin(Some(UseName::Answer), connection, is, &asking.caller)?
        };
        let stopping = job.stopping.clone();
        let prepared = self.prepare(job, asking, context, body, question, &places);
        let prepared = super::until_stopped(&gone, &stopping, prepared).await?;

        let (sender, receiver) = mpsc::channel(MOST_UNREAD);
        let models = Arc::clone(self);
        tokio::spawn(async move {
            let stream = Stream { sender, last: Mutex::new(Instant::now()) };
            let talk = models.tell(&prepared, &stream);
            tokio::pin!(talk);
            tokio::select! {
                () = &mut talk => {}
                () = stream.stay_alive() => {}
                () = stream.left() => {
                    prepared.job.stopping.cancel();
                    // What it took is still to be written down.
                    talk.await;
                }
            }
        });
        Ok(receiver)
    }

    async fn prepare(
        &self,
        job: Job,
        asking: Asking,
        context: &VaultContext,
        body: &Map<String, Value>,
        question: String,
        places: &[Asked<'_>],
    ) -> Result<Prepared, Failed> {
        let connection = &job.connection;
        let outside = job.is_outside();
        let (service, company) = Models::names_of(connection, outside, job.owner);
        let found = match connection.is_own() {
            true => Some(self.look_at(connection, &job.model, &job.stopping).await),
            false => None,
        };
        if found.as_ref().is_some_and(|found| found.outside) && !outside {
            return Err(self.turn_off(UseName::Answer, &job).await.into());
        }
        let here = found.as_ref().is_some_and(|found| found.here);
        let asker = asking.asker.as_of_now().await?;
        // While the program was looked at, the owner may have kept another folder
        // back, or taken back what was allowed.
        let (settings, all) = {
            let after = self.look().await;
            Models::who_may(&asker, &after, UseName::Answer)?;
            let is_allowed = here || after.settings.connection(&connection.id).is_some_and(|is| is.kept_to.is_some());
            let all = !outside && is_allowed && found.as_ref().is_some_and(|found| found.trusted);
            job.trusted.store(all, Ordering::Relaxed);
            (Arc::clone(&after.settings), all)
        };
        let kept = self.kept_now(&asking.state, &settings, all).await?;
        let Passages { read, kept, gone } = read_passages(context.store(), &asker, places, &kept).await?;
        if read.is_empty() {
            let sentence = format!("None of this may be sent to {service}: it is in folders the owner keeps here.");
            let sentence = if kept.is_empty() { HAVE_CHANGED } else { &sentence };
            return Err(Refusal::new(409, sentence).into());
        }

        let earlier = earlier_of(body.get("earlier"));
        let room = room_for(connection, &question, &earlier);
        let numbers: Vec<usize> = read.iter().map(|passage| passage.number).collect();
        let pairs = |name, ordered| pairs_of(body.get(name), &numbers, ordered);
        let (replaced, disagree) = (pairs("replaced", true), pairs("disagree", false));
        let mut ask = Ask { question, earlier, passages: read, replaced, disagree };
        let message = message_for(&ask, &random_hex(8), room);
        ask.passages.retain(|passage| message.sent.contains(&passage.number));
        let closed = self.closed_of(&asking.state, context, &settings, &ask.passages).await?;
        let start = json!({
            "service": service, "company": company, "model": job.model, "outside": outside,
            "sent": message.sent, "kept": kept, "gone": gone, "cut": message.cut, "closed": closed,
        });
        let (ip, trouble) = found.map_or((None, None), |found| (found.ip, found.trouble));
        Ok(Prepared { asking, ip, here, trouble, passages: ask.passages, message, start, job })
    }

    /// Those of the notes that not everybody who comes into this vault may read. It
    /// says that there is somebody, and not who.
    async fn closed_of(
        &self,
        state: &ServerState,
        context: &VaultContext,
        settings: &Settings,
        passages: &[Passage],
    ) -> Result<Vec<usize>, Failed> {
        let (everybody, said) = tokio::join!(readers(state, context), state.keys.said());
        let everybody = everybody?;
        let said = said.map_err(|error| Failed::Keys(error.message))?;
        let kept = kept_rules(&settings.keep, true, &hidden_from(&said, &held(&self.hidden)), false);
        let is_closed = |path: &str| {
            !leaves(&kept, path) || everybody.iter().any(|(rules, kind)| !can(Some(rules), *kind, path, Access::Read))
        };
        Ok(passages.iter().filter(|passage| is_closed(&passage.path)).map(|passage| passage.number).collect())
    }

    /// Whether the asker may still read what is said next.
    async fn may_still(&self, prepared: &Prepared, behind: &[&str]) -> bool {
        let (known, asker) = tokio::join!(self.current(), prepared.asking.asker.as_of_now());
        let Ok(asker) = asker else { return false };
        let sees = |path: &&str| can(asker.rules.as_ref(), ruled(&asker), path, Access::Read);
        Models::who_may(&asker, &known, UseName::Answer).is_ok()
            && behind.iter().all(sees)
            && !prepared.job.stopping.is_cancelled()
    }

    /// Whether the question may be sent now: the owner may have kept a note back since
    /// it was read.
    async fn may_go(&self, prepared: &Prepared, behind: &[&str]) -> bool {
        if !self.may_still(prepared, behind).await {
            return false;
        }
        let settings = self.current().await.settings;
        let all = prepared.job.trusted.load(Ordering::Relaxed);
        let kept = self.kept_now(&prepared.asking.state, &settings, all).await;
        kept.is_ok_and(|kept| behind.iter().all(|path| leaves(&kept, path)))
    }

    async fn tell(&self, prepared: &Prepared, stream: &Stream) {
        let Prepared { job, ip, here, trouble, passages, message, start, .. } = prepared;
        stream.send("start", start);
        let fail = |why: Why| {
            let error = self.failure(job, why, *here).message;
            stream.send("failed", &json!({ "why": why.word(), "error": error }));
        };
        if message.sent.is_empty() {
            return fail(Why::Long);
        }
        if let Some(trouble) = trouble {
            self.tell_log(job, trouble.why, trouble.status);
            return fail(trouble.why);
        }

        let judge = Judge::new(passages.clone());
        let every: Vec<&str> = passages.iter().map(|passage| passage.path.as_str()).collect();
        let mut scanner = Scanner::default();
        // Since the beginning, or since another model began anew.
        let (mut passed, mut shown) = (0, 0);
        let parts = vec![Part::Text(message.text.clone())];
        let asked = (INSTRUCTIONS.to_string(), parts, Some(SCHEMA.to_string()), most_for(&job.connection));
        let may_go = || -> Later<'_, bool> { Box::pin(self.may_go(prepared, &every)) };
        let mut talk = self.speak(job, *ip, UseName::Answer, asked, Some(&may_go));
        'talk: while let Some(heard) = talk.next().await {
            for one in heard {
                let sentences = match one {
                    Heard::Text(text) => scanner.push(&text),
                    Heard::Again(model) => {
                        scanner = Scanner::default();
                        if shown > 0 {
                            stream.send("again", &json!({ "model": model }));
                        }
                        (passed, shown) = (0, 0);
                        continue;
                    }
                };
                for judged in sentences.iter().flat_map(|sentence| judge.judge(sentence)) {
                    let is_behind = |passage: &&Passage| match &judged {
                        Judged::Passed { sources, .. } => sources.iter().any(|one| one.passage == passage.number),
                        Judged::Left { .. } => true,
                    };
                    let behind: Vec<_> = passages.iter().filter(is_behind).map(|one| one.path.as_str()).collect();
                    if !self.may_still(prepared, &behind).await {
                        talk.stop();
                        break 'talk;
                    }
                    shown += 1;
                    match judged {
                        Judged::Passed { text, sources, numbers } => {
                            passed += 1;
                            let sentence = json!({ "text": text, "sources": sources, "numbers": numbers });
                            stream.send("sentence", &sentence);
                        }
                        Judged::Left { text, why } => stream.send("left", &left(&text, why)),
                    }
                }
            }
        }
        let said = talk.end();
        let claims = scanner.end();
        let is_short = said.why == Some(Why::Room) && shown > 0;
        let is_broken = said.why.is_none() && claims.is_none();
        if is_broken {
            self.tell_log(job, Why::Broken, Some(200));
        }
        let mut why = if is_broken { Some(Why::Broken) } else { said.why };
        if why.is_none() || is_short {
            why = if self.may_still(prepared, &every).await { None } else { Some(Why::Stopped) };
        }
        if let Some(why) = why {
            return fail(why);
        }
        let cut_short = || Claims { found: Some("partly".to_string()), missing: None };
        let claims = claims.filter(|_| !is_short).unwrap_or_else(cut_short);
        let mut end = json!(ending(&claims, passed, shown - passed));
        end["read"] = said.read.into();
        end["written"] = said.written.into();
        end["counted"] = said.counted.into();
        if let Some(other) = said.other {
            end["model"] = other.into();
        }
        if is_short {
            end["short"] = true.into();
        }
        stream.send("end", &end);
    }
}

fn left(text: &str, why: LeftOut) -> Value {
    json!({ "text": text, "why": why })
}

/// Everybody with rules who comes into this vault: the people and AIs whose folder it
/// is, and the AI apps, which come into each. One whose folder has not answered
/// in time is taken along, since nobody can tell that it is another one.
async fn readers(state: &ServerState, context: &VaultContext) -> Result<Vec<(Rules, ActorKind)>, Failed> {
    let mut all: Vec<(Rules, ActorKind, Option<String>)> = Vec::new();
    if state.accounts_file.is_some() {
        let store = state.accounts.store().await.map_err(|error| Failed::Internal(error.message))?;
        for account in &store.accounts {
            let folder = account.get("vault").and_then(Value::as_str).map(str::to_string);
            if let Some(rules) = account.get("access").and_then(Rules::read) {
                all.push((rules, ActorKind::Person, folder));
            }
        }
    }
    for key in state.keys.list().await.map_err(|error| Failed::Keys(error.message))? {
        let kind = if key.kind.actor() == ActorKind::Person { ActorKind::Person } else { ActorKind::Ai };
        if let Some(rules) = key.access {
            all.push((rules, kind, key.vault.map(|vault| vault.to_string_lossy().into_owned())));
        }
    }
    let folders: Vec<String> = all.iter().filter_map(|(_, _, folder)| folder.clone()).collect();
    let elsewhere = state.vaults.elsewhere(&folders, context).await;
    let is_here = |folder: Option<&String>| folder.is_none_or(|folder| !elsewhere.contains(folder));
    let here = all.into_iter().filter(|(_, _, folder)| is_here(folder.as_ref()));
    Ok(here.map(|(rules, kind, _)| (rules, kind)).collect())
}
