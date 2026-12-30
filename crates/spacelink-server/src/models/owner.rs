//! What only the owner may ask for: to connect models, to choose among them, and to
//! say what stays here.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde_json::{Map, Value, json};
use tokio::runtime::Handle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::ask::{Ask, INSTRUCTIONS, Passage, SCHEMA, message_for, tokens};
use super::check::Scanner;
use super::keep::without_slashes;
use super::kinds::{Kind, Models as List, list_for};
use super::settings::{
    Connection, KeptTo, LONGEST_NAME, Settings, Use, WINDOWS, entry_of, free_name, is_model, whole_or_not, window_of,
};
use super::wire::{Trouble, Within, send};
use super::{Asker, DAYS_KEPT, Failed, Heard, Models, Outcome, Part, Refusal, UseName, Why, day_of, is_owner};
use crate::access::{Caller, folder_key};
use crate::accounts::{is_blank, short_text};
use crate::common::address::{Address, Where, Wrong};
use crate::common::js::{js_trim, math_round, number};
use crate::common::util::{fill_random, random_hex};
use crate::common::{ActorKind, ServerState};

const OWNER_ONLY: &str = "Only the owner of this server can connect AI models.";
const NO_CONNECTION: &str = "There is no such connection.";
const CHANGED_MEANWHILE: &str = "This connection was changed meanwhile. Look at it once more.";
const WHICH_KIND: &str = "Say which kind: claude, openai, gemini or own.";
const NO_KEY: &str = "That does not look like a key. Copy it once more, whole.";
const NO_FIELDS: &str = "Send uses, who, keep, keepAdd, keepRemove, keepHidden, limit or hours.";
const NO_ADDRESS: &str = "Only an own program has an address.";
const WRONG_FORM: &str = "Write the address like http://192.168.1.20:11434.";
const WRONG_PLACE: &str = "Only an address on this computer or in your own network can be used here, such as http://127.0.0.1:11434 or http://192.168.1.20:11434.";

const MOST_CONNECTIONS: usize = 8;
const MOST_FOLDERS: usize = 100;
const LONGEST_FOLDER: usize = 1000;

type Body = Map<String, Value>;

/// Somebody who changes something, or wants to know.
#[derive(Clone)]
pub struct Asking {
    pub state: Arc<ServerState>,
    pub caller: Caller,
    pub asker: Arc<dyn Asker>,
    /// Cancelled when they are gone.
    pub gone: CancellationToken,
}

impl Asking {
    /// Whether they are the owner still. For where blocking is allowed: under the lock
    /// of the file, nobody can come between this and the change.
    fn refuse_others_now(&self) -> Result<(), Failed> {
        refuse_others(&Handle::current().block_on(self.asker.as_of_now())?)?;
        Ok(self.state.models.refuse_change()?)
    }
}

fn refuse_others(caller: &Caller) -> Result<(), Refusal> {
    if is_owner(caller) { Ok(()) } else { Err(Refusal::new(403, OWNER_ONLY)) }
}

fn no_connection() -> Refusal {
    Refusal::new(404, NO_CONNECTION)
}

fn refuse_an_address(kind: Kind, body: &Body) -> Result<(), Refusal> {
    let is_said = body.get("address").is_some_and(|address| !address.is_null());
    if kind != Kind::Own && is_said { Err(Refusal::new(400, NO_ADDRESS)) } else { Ok(()) }
}

/// A key that somebody copied, without what came along at its ends.
fn key_typed(typed: Option<&Value>, is_needed: bool) -> Result<Option<String>, Refusal> {
    let typed = typed.filter(|typed| !typed.is_null());
    let key = typed.and_then(Value::as_str).map(js_trim);
    match key {
        None | Some("") if !is_needed && (typed.is_none() || key.is_some()) => Ok(None),
        Some(key) if (8..=512).contains(&key.len()) && key.bytes().all(|b| (0x21..=0x7e).contains(&b)) => {
            Ok(Some(key.to_string()))
        }
        _ => Err(Refusal::new(400, NO_KEY)),
    }
}

fn window_typed(typed: Option<&Value>) -> Result<usize, Refusal> {
    match typed.filter(|typed| !typed.is_null()) {
        None => Ok(WINDOWS[0]),
        Some(typed) => {
            window_of(typed).ok_or_else(|| Refusal::new(400, "window must be 4096, 8192, 16384, 32768 or 131072."))
        }
    }
}

fn name_typed(typed: Option<&Value>) -> Option<String> {
    let typed = typed.and_then(Value::as_str).filter(|typed| !is_blank(typed))?;
    Some(short_text(typed, LONGEST_NAME)).filter(|name| !name.is_empty())
}

/// How long an answer may be, in tokens, with what is thought before it: not every
/// program can be told not to think. A window has room for the question and the answer
/// together.
pub(super) fn most_for(connection: &Connection) -> usize {
    if connection.is_own() { (connection.window / 4).min(8192) } else { 16_000 }
}

impl List {
    fn say_in(&self, said: &mut Body) {
        let model = |one: &super::Model| {
            let super::Model { id, name, looks, listens, outside, effort } = one;
            json!({ "id": id, "name": name, "looks": looks, "listens": listens, "outside": outside, "effort": effort })
        };
        said.insert("models".into(), self.models.iter().map(model).collect());
        let super::Usual { answer, look, listen } = &self.usual;
        said.insert("usual".into(), json!({ "answer": answer, "look": look, "listen": listen }));
    }

    fn effort_of(&self, model: &str) -> bool {
        self.models.iter().any(|one| one.id == model && one.effort)
    }
}

/// What a request for the settings asks for, once each of its fields made sense.
struct Wish {
    /// With `None` it is turned off.
    uses: Vec<(UseName, Option<(String, String)>)>,
    everyone: Option<bool>,
    keep: Option<Vec<String>>,
    keep_add: Option<Vec<String>>,
    keep_remove: Option<Vec<String>>,
    keep_hidden: Option<bool>,
    limit: Option<Value>,
    hours: Option<Value>,
    /// The hidden folders they were shown.
    knows_hidden: Option<Vec<Value>>,
}

impl Wish {
    fn of(body: &Body) -> Result<Wish, Refusal> {
        let no_fields = || Refusal::new(400, NO_FIELDS);
        let fields = ["uses", "who", "keep", "keepAdd", "keepRemove", "keepHidden", "limit", "hours"];
        if !fields.iter().any(|field| body.contains_key(*field)) {
            return Err(no_fields());
        }
        let mut uses = Vec::new();
        if let Some(said) = body.get("uses") {
            for name in UseName::ALL {
                let Some(is) = said.get(name.word()) else { continue };
                let text = |field| is.get(field).and_then(Value::as_str).map(str::to_string);
                let chosen = text("connection").zip(text("model").filter(|model| is_model(model)));
                if chosen.is_none() && !is.is_null() {
                    return Err(no_fields());
                }
                uses.push((name, chosen));
            }
            if uses.is_empty() {
                return Err(no_fields());
            }
        }
        let keep_hidden = body.get("keepHidden").map(|is| is.as_bool().ok_or_else(no_fields)).transpose()?;
        let everyone = match body.get("who").map(Value::as_str) {
            None => None,
            Some(Some("owner")) => Some(false),
            Some(Some("everyone")) => Some(true),
            Some(_) => return Err(Refusal::new(400, "who must be \"owner\" or \"everyone\".")),
        };
        let folders = |field: &str, how_many: &str, may_be: fn(&str) -> bool| {
            let folder = |folder: &Value| {
                let folder = folder.as_str().filter(|folder| folder.chars().count() <= LONGEST_FOLDER)?;
                may_be(folder).then(|| folder.to_string())
            };
            let least = usize::from(field != "keep");
            let is = |list: &Value| {
                let list = list.as_array().filter(|list| (least..=MOST_FOLDERS).contains(&list.len()))?;
                list.iter().map(folder).collect::<Option<Vec<_>>>()
            };
            let wrong = || Refusal::new(400, format!("{field} must be a list of {how_many} {MOST_FOLDERS} folders."));
            body.get(field).map(|list| is(list).ok_or_else(wrong)).transpose()
        };
        let within = |field: &str, is_good: &dyn Fn(f64) -> bool, sentence: &str| match body.get(field) {
            Some(Value::Number(most)) if is_good(number(most)) => Ok(Some(whole_or_not(number(most)))),
            None => Ok(None),
            Some(Value::Null) => Ok(Some(Value::Null)),
            Some(_) => Err(Refusal::new(400, sentence)),
        };
        Ok(Wish {
            uses,
            everyone,
            keep: folders("keep", "up to", is_folder)?,
            keep_add: folders("keepAdd", "1 to", is_folder)?,
            // Something that is no folder may be on the list, written there by hand, and has
            // to come off it.
            keep_remove: folders("keepRemove", "1 to", |_| true)?,
            keep_hidden,
            limit: within(
                "limit",
                &|limit| limit.fract() == 0.0 && (1000.0..=1_000_000_000.0).contains(&limit),
                "limit must be a whole number from 1000 to 1000000000, or null.",
            )?,
            hours: within(
                "hours",
                &|hours| (0.5..=24.0).contains(&hours),
                "hours must be a number from 0.5 to 24, or null.",
            )?,
            knows_hidden: body.get("knowsHidden").and_then(Value::as_array).cloned(),
        })
    }
}

/// Whether it can be the name of a folder.
fn is_folder(folder: &str) -> bool {
    folder_key(folder).is_some_and(|key| !key.is_empty())
}

/// Each folder once, as it was written first.
fn each_once(folders: &[String]) -> Vec<String> {
    let mut known = BTreeSet::new();
    folders
        .iter()
        .filter(|folder| known.insert(folder_key(folder)))
        .map(|folder| without_slashes(folder).into())
        .collect()
}

impl Models {
    /// What is looked at before anything else of a request: `None` when it may go on.
    /// `is_change`: it would change something or ask a model.
    pub(crate) async fn refuse_others(&self, caller: &Caller, is_change: bool) -> Result<(), Refusal> {
        refuse_others(caller)?;
        if is_change {
            self.refuse_change()?;
        }
        self.current().await.broken.map_or(Ok(()), Err)
    }

    /// Whether somebody could ask a question at all. Before their question has come.
    pub(crate) async fn refuse_question(&self, caller: &Caller) -> Result<(), Refusal> {
        let known = self.current().await;
        if caller.actor.kind != ActorKind::Person || known.broken.is_none() {
            Models::who_may(caller, &known, UseName::Answer)?;
        }
        self.refuse_change()?;
        known.broken.filter(|_| is_owner(caller)).map_or(Ok(()), Err)
    }

    /// The address of a program at home, once it is known to be there.
    async fn address_typed(&self, typed: Option<&Value>) -> Result<Address, Refusal> {
        let typed = typed.and_then(Value::as_str).unwrap_or_default();
        let address = Address::typed(typed)
            .map_err(|wrong| Refusal::new(400, if wrong == Wrong::Form { WRONG_FORM } else { WRONG_PLACE }))?;
        let found = (self.ways.look_up)(&address.host).await;
        if found.iter().any(|(_, place)| *place == Where::Own) {
            Ok(address)
        } else {
            Err(Refusal::new(400, WRONG_PLACE))
        }
    }

    async fn shown(&self, connection: &Connection) -> Value {
        let Connection { id, kind, name, key, added, address, window, kept_to } = connection;
        let mut said = Body::new();
        said.insert("id".into(), Value::from(id.as_str()));
        said.insert("kind".into(), Value::from(kind.word()));
        said.insert("name".into(), Value::from(name.as_str()));
        said.insert("hasKey".into(), Value::from(key.is_some()));
        if let Some(added) = added {
            said.insert("added".into(), Value::from(added.as_str()));
        }
        if connection.is_own() {
            said.insert("address".into(), address.as_ref().map(ToString::to_string).into());
            said.insert("window".into(), Value::from(*window));
            if !self.is_here(connection).await {
                said.insert("keptTo".into(), Value::from(kept_to.is_some()));
            }
        }
        Value::Object(said)
    }

    /// `GET /api/models`.
    pub(crate) async fn state_for(&self, state: &ServerState, caller: &Caller) -> Result<Value, Failed> {
        let known = self.current().await;
        let owner = is_owner(caller);
        if let Some(broken) = known.broken.filter(|_| owner) {
            return Err(broken.into());
        }
        let settings = known.settings;
        let (used, heard) = self.book.today().await;
        let mut uses = Body::new();
        for name in UseName::ALL {
            let is = settings.used(name).map(|(is, connection)| {
                let (service, company) = Models::names_of(connection, is.outside, owner);
                let mut said = json!({ "on": true, "service": service, "company": company, "model": is.model, "outside": is.outside });
                if owner {
                    // Two connections to one service are called the same.
                    said["connection"] = connection.id.clone().into();
                }
                said
            });
            uses.insert(name.word().into(), is.unwrap_or_else(|| json!({ "on": false })));
        }
        let may_use = owner || (caller.actor.kind == ActorKind::Person && settings.everyone);
        let is_reached = settings.limit.is_some_and(|limit| used >= limit);
        let mut said = Body::new();
        said.insert("mayChange".into(), Value::from(owner));
        said.insert("mayUse".into(), Value::from(may_use));
        said.insert("limitReached".into(), Value::from(is_reached));
        said.insert("uses".into(), Value::Object(uses));
        if owner {
            let keep = settings.keep.as_array().into_iter().flatten().filter(|folder| folder.is_string());
            said.insert("who".into(), Value::from(if settings.everyone { "everyone" } else { "owner" }));
            said.insert("keep".into(), keep.cloned().collect());
            said.insert("keepHidden".into(), Value::from(settings.keep_hidden));
            said.insert("hidden".into(), self.hidden_now(state).await?.into());
            said.insert("limit".into(), settings.limit.map_or(Value::Null, whole_or_not));
            said.insert("used".into(), whole_or_not(used));
            said.insert("hours".into(), settings.hours.map_or(Value::Null, whole_or_not));
            said.insert("heard".into(), whole_or_not(math_round(heard / 360.0) as f64 / 10.0));
            said.insert("a".into(), whole_or_not(self.book.average().await));
            let mut connections = Vec::new();
            for connection in &settings.connections {
                connections.push(self.shown(connection).await);
            }
            said.insert("connections".into(), Value::Array(connections));
        }
        Ok(Value::Object(said))
    }

    pub(crate) async fn connection_by(&self, id: &str) -> Result<Connection, Refusal> {
        let known = self.current().await;
        if let Some(broken) = known.broken {
            return Err(broken);
        }
        known.settings.connection(id).cloned().ok_or_else(no_connection)
    }

    /// What the owner is told instead of a list.
    async fn or_problem(&self, connection: &Connection, list: Result<List, Trouble>) -> Result<List, Failed> {
        match list {
            Ok(list) => Ok(list),
            Err(trouble) => {
                let here = connection.is_own() && self.is_here(connection).await;
                Err(Models::problem(trouble.why, connection, "", here).into())
            }
        }
    }

    /// `GET /api/models/connections/<id>/models`.
    pub(crate) async fn models_of(&self, id: &str) -> Result<Value, Failed> {
        let connection = self.connection_by(id).await?;
        let list = self.or_problem(&connection, self.list_of(&connection).await).await?;
        let mut said = Body::new();
        list.say_in(&mut said);
        Ok(Value::Object(said))
    }

    /// `POST /api/models/connections`.
    pub(crate) async fn connect(&self, asking: Asking, body: &Body) -> Result<Value, Failed> {
        let kind = body.get("kind").and_then(Value::as_str).and_then(Kind::of);
        let kind = kind.ok_or_else(|| Refusal::new(400, WHICH_KIND))?;
        let refuse_more = |settings: &Settings| {
            let sentence = format!("There are {MOST_CONNECTIONS} connections already. Remove one first.");
            if settings.connections.len() < MOST_CONNECTIONS { Ok(()) } else { Err(Refusal::new(409, sentence)) }
        };
        let settings = self.current().await.settings;
        refuse_more(&settings)?;
        refuse_an_address(kind, body)?;
        let is_own = kind == Kind::Own;
        let address = if is_own { Some(self.address_typed(body.get("address")).await?) } else { None };
        let key = key_typed(body.get("key"), !is_own)?;
        let window = if is_own { window_typed(body.get("window"))? } else { WINDOWS[0] };
        let typed = name_typed(body.get("name"));
        let id = format!("c-{}", random_hex(6));
        let name = typed.clone().unwrap_or_else(|| free_name(kind, address.as_ref(), &settings.names()));
        let added = Some(day_of(self.book.now()));
        let connection = Connection { id: id.clone(), kind, name, key, added, address, window, kept_to: None };
        let list = self.or_problem(&connection, self.ask_list(&connection).await).await?;

        let new = connection.clone();
        self.change(move |said, is| {
            asking.refuse_others_now()?;
            refuse_more(is)?;
            // Somebody else may have taken the name meanwhile.
            let name = typed.unwrap_or_else(|| free_name(new.kind, new.address.as_ref(), &is.names()));
            let mut entry = Body::new();
            entry.insert("id".into(), new.id.into());
            entry.insert("kind".into(), new.kind.word().into());
            entry.insert("name".into(), name.into());
            if let Some(address) = &new.address {
                entry.insert("address".into(), address.to_string().into());
            }
            entry.insert("key".into(), new.key.into());
            if is_own {
                entry.insert("window".into(), new.window.into());
                entry.insert("keptTo".into(), Value::Null);
            }
            entry.insert("added".into(), new.added.into());
            if let Some(entries) = said.get_mut("connections").and_then(Value::as_array_mut) {
                entries.push(Value::Object(entry));
            }
            Ok(())
        })
        .await?;
        self.keep_list(&connection, &list);
        // As it is called by now.
        let connection = self.current().await.settings.connection(&id).cloned().unwrap_or(connection);
        let mut said = Body::from_iter([("connection".to_string(), self.shown(&connection).await)]);
        list.say_in(&mut said);
        Ok(Value::Object(said))
    }

    /// `POST /api/models/connections/<id>`.
    pub(crate) async fn change_connection(&self, asking: Asking, id: &str, body: &Body) -> Result<(), Failed> {
        let before = self.connection_by(id).await?;
        let is_own = before.is_own();
        refuse_an_address(before.kind, body)?;
        let is_moved = is_own && body.contains_key("address");
        let address =
            if is_moved { Some(self.address_typed(body.get("address")).await?) } else { before.address.clone() };
        let is_elsewhere = address != before.address;
        let asked_at = before.address.clone();
        let has_key = body.contains_key("key");
        // A key is for the program it was given to, and not for whoever is at another
        // address.
        let key = match has_key {
            true => key_typed(body.get("key"), !is_own)?,
            false => before.key.clone().filter(|_| !is_elsewhere),
        };
        let has_window = is_own && body.contains_key("window");
        let window = if has_window { window_typed(body.get("window"))? } else { before.window };
        let name = body.contains_key("name").then(|| name_typed(body.get("name")));
        let mut after = Connection {
            name: name.clone().flatten().unwrap_or_else(|| before.name.clone()),
            address,
            key,
            window,
            kept_to: before.kept_to.clone().filter(|_| !is_elsewhere),
            ..before
        };

        let list = match has_key || is_moved {
            true => Some(self.or_problem(&after, self.ask_list(&after).await).await?),
            false => None,
        };
        let keep_to = body.get("keptTo").and_then(Value::as_bool).filter(|_| is_own);
        match keep_to {
            Some(true) if !self.is_here(&after).await => after.kept_to = Some(self.allowed_now(&after).await?),
            Some(false) if !self.is_here(&after).await => after.kept_to = None,
            _ => {}
        }
        let (is, new) = (id.to_string(), after.clone());
        self.change(move |said, settings| {
            asking.refuse_others_now()?;
            let entry = entry_of(said, &is).ok_or_else(no_connection)?;
            // All of this was found out about the program at the address from before.
            if settings.connection(&is).is_none_or(|now| now.address != asked_at) {
                return Err(Refusal::new(409, CHANGED_MEANWHILE).into());
            }
            if let Some(name) = name {
                let others = settings.connections.iter().filter(|one| one.id != is);
                let others: Vec<&str> = others.map(|one| one.name.as_str()).collect();
                let name = name.unwrap_or_else(|| free_name(new.kind, new.address.as_ref(), &others));
                entry.insert("name".into(), name.into());
            }
            if has_key || is_elsewhere {
                entry.insert("key".into(), new.key.into());
            }
            if is_elsewhere {
                entry.insert("address".into(), new.address.map(|address| address.to_string()).into());
            }
            if has_window {
                entry.insert("window".into(), new.window.into());
            }
            if is_elsewhere || keep_to.is_some() {
                let kept = new.kept_to.map(|KeptTo { ip, model }| json!({ "ip": ip, "model": model }));
                entry.insert("keptTo".into(), kept.unwrap_or_default());
            }
            Ok(())
        })
        .await?;
        if has_key || is_elsewhere {
            self.end_on(id);
        }
        if let Some(list) = list {
            self.keep_list(&after, &list);
        }
        Ok(())
    }

    /// The other PC a program is on now, for the model of it that is used.
    async fn allowed_now(&self, connection: &Connection) -> Result<KeptTo, Failed> {
        let settings = self.current().await.settings;
        let is = UseName::ALL.iter().filter_map(|name| settings.of(*name)).find(|is| is.connection == connection.id);
        let model = &is.ok_or_else(|| Refusal::new(409, "Choose a model of this program first."))?.model;
        let ips = self.leads_to(connection, Instant::now() + self.waits.look.whole).await;
        let mut ip = ips.first().copied();
        if ips.len() > 1 {
            let nobody = Connection { kept_to: None, ..connection.clone() };
            ip = self.look_at(&nobody, model, &self.stopping).await.ip.or(ip);
        }
        let ip = ip.ok_or_else(|| Models::problem(Why::Away, connection, "", false))?;
        Ok(KeptTo { ip: ip.to_string(), model: model.clone() })
    }

    /// `DELETE /api/models/connections/<id>`.
    pub(crate) async fn disconnect(&self, asking: Asking, id: &str) -> Result<(), Failed> {
        self.connection_by(id).await?;
        let is = id.to_string();
        self.change(move |said, _| {
            asking.refuse_others_now()?;
            entry_of(said, &is).ok_or_else(no_connection)?;
            let has = |entry: &Value, field: &str| entry.get(field).and_then(Value::as_str) == Some(&is);
            if let Some(entries) = said.get_mut("connections").and_then(Value::as_array_mut) {
                entries.retain(|entry| !has(entry, "id"));
            }
            for name in UseName::ALL {
                let of = said.get_mut("uses").and_then(|uses| uses.get_mut(name.word()));
                if let Some(of) = of.filter(|of| has(of, "connection")) {
                    *of = Value::Null;
                }
            }
            Ok(())
        })
        .await?;
        self.end_on(id);
        Ok(())
    }

    /// Where a model runs and what it can, asked for now and not believed.
    async fn looked_into(&self, name: UseName, connection: &Connection, model: &str) -> Result<Use, Failed> {
        let is = |outside, effort| Use { connection: connection.id.clone(), model: model.to_string(), outside, effort };
        if !connection.is_own() {
            // Lists are not always whole, so one that is not in it is taken all the same.
            return Ok(is(true, self.list_of(connection).await.is_ok_and(|list| list.effort_of(model))));
        }
        if name == UseName::Listen {
            let within = Within::new(self.waits.look, self.stopping.clone());
            let ips = self.leads_to(connection, within.until).await;
            let mut question = list_for(Kind::Own, connection.key.as_deref());
            // Not to be read, which a program that can listen may say no to.
            question.method = hyper::Method::POST;
            question.path = "/v1/audio/transcriptions".into();
            // The look behind this says better what is wrong with one that does not answer.
            if let Ok(target) = self.target_of(connection, ips)
                && let Ok(answer) = send(&target, &question, &within).await
                && matches!(answer.status, 404 | 405)
            {
                let address = connection.address.as_ref().map(ToString::to_string).unwrap_or_default();
                let sentence = format!("The program at {address} cannot listen to recordings.");
                return Err(Refusal::new(400, sentence).into());
            }
        }
        let found = self.look_at(connection, model, &self.stopping).await;
        match found.trouble {
            Some(trouble) => Err(Models::problem(trouble.why, connection, model, found.here).into()),
            None => Ok(is(found.outside, false)),
        }
    }

    /// `POST /api/models`.
    pub(crate) async fn change_settings(&self, asking: Asking, body: &Body) -> Result<(), Failed> {
        let wish = Wish::of(body)?;
        let settings = self.current().await.settings;
        let mut chosen = Vec::new();
        for (name, is) in &wish.uses {
            if let Some((id, model)) = is {
                chosen.push((*name, settings.connection(id).ok_or_else(no_connection)?, model));
            }
        }
        if chosen.iter().any(|(name, connection, _)| *name == UseName::Listen && connection.kind == Kind::Claude) {
            let sentence = "Claude cannot listen to recordings. Choose OpenAI, Gemini or an own program for that.";
            return Err(Refusal::new(400, sentence).into());
        }
        let mut found = Vec::new();
        // What a program at home cannot do is said before what it does not have.
        for (name, connection, model) in chosen.into_iter().rev() {
            found.push((name, self.looked_into(name, connection, model).await?));
        }
        let work = move |said: &mut Body, before: &Settings| {
            asking.refuse_others_now()?;
            for (name, _) in &wish.uses {
                let is = found.iter().find(|(of, _)| of == name).map(|(_, is)| is);
                if is.is_some_and(|is| before.connection(&is.connection).is_none()) {
                    return Err(no_connection().into());
                }
                if let Some(uses) = said.get_mut("uses").and_then(Value::as_object_mut) {
                    uses.insert(name.word().into(), is.map(Use::to_json).unwrap_or_default());
                }
            }
            let mut put = |field: &str, value: Option<Value>| {
                if let Some(value) = value {
                    said.insert(field.into(), value);
                }
            };
            put("who", wish.everyone.map(|all| Value::from(if all { "everyone" } else { "owner" })));
            if wish.keep.is_some() || wish.keep_add.is_some() || wish.keep_remove.is_some() {
                // Two windows that change the list at once say so one folder at a time,
                // and neither loses what the other did.
                let off: Vec<_> = wish.keep_remove.iter().flatten().map(|folder| folder_key(folder)).collect();
                let mut all = wish.keep.unwrap_or_else(|| {
                    let there = before.keep.as_array().into_iter().flatten().filter_map(Value::as_str);
                    there.filter(|folder| is_folder(folder)).map(str::to_string).collect()
                });
                all.retain(|folder| !off.contains(&folder_key(folder)));
                all.extend(wish.keep_add.into_iter().flatten());
                put("keep", Some(each_once(&all).into()));
            }
            put("keepHidden", wish.keep_hidden.map(Value::from));
            put("limit", wish.limit);
            put("hours", wish.hours);

            let after = Settings::read(said);
            if after.sends_outside() && !before.sends_outside() {
                // The owner has to have seen what is kept back, before anything can
                // leave for the first time.
                let hidden = Handle::current().block_on(asking.state.models.hidden_now(&asking.state))?;
                let there: BTreeSet<_> = hidden.iter().map(|folder| folder_key(folder)).collect();
                let key = |folder: &Value| folder.as_str().and_then(folder_key);
                let seen: Option<BTreeSet<_>> = wish.knows_hidden.map(|seen| seen.iter().map(key).collect());
                if seen != Some(there) {
                    let sentence = "The list of hidden folders has changed. Look at it again.";
                    return Err(Refusal::new(409, sentence).and("hidden", hidden).into());
                }
            }
            for connection in &after.connections {
                // It was allowed for a model that is no longer used.
                let Some(kept) = &connection.kept_to else { continue };
                let is_it = |is: &Use| is.connection == connection.id && is.model == kept.model;
                if !UseName::ALL.iter().any(|name| after.of(*name).is_some_and(is_it))
                    && let Some(entry) = entry_of(said, &connection.id)
                {
                    entry.insert("keptTo".into(), Value::Null);
                }
            }
            Ok(())
        };
        self.change(work).await
    }

    /// `POST /api/models/try`: whether a model answers at all, with a word of our own
    /// and nothing out of a note.
    pub(crate) async fn try_model(self: &Arc<Self>, asking: &Asking, body: &Body) -> Result<Value, Failed> {
        let text = |field| body.get(field).and_then(Value::as_str);
        let name = text("use").and_then(UseName::of);
        let (Some(id), Some(model), Some(name)) =
            (text("connection"), text("model").filter(|model| is_model(model)), name)
        else {
            return Err(Refusal::new(400, "Send connection, model and use.").into());
        };
        let connection = self.connection_by(id).await?;
        if name == UseName::Listen {
            let list = self.or_problem(&connection, self.list_of(&connection).await).await?;
            if !list.models.iter().any(|one| one.id == model) {
                return Err(Models::problem(Why::Model, &connection, model, false).into());
            }
            return Ok(json!({ "ok": true }));
        }
        let is_own = connection.is_own();
        let settings = self.current().await.settings;
        let is = settings.of(name).filter(|is| is.connection == id && is.model == model);
        let effort = match is {
            Some(is) => is.effort,
            None => !is_own && self.list_of(&connection).await.is_ok_and(|list| list.effort_of(model)),
        };
        let tried = Use { connection: id.to_string(), model: model.to_string(), outside: !is_own, effort };
        let job = {
            // As they are by now, so that a change ends this too.
            let known = self.known.lock().await;
            let connection = known.settings.connection(id).ok_or_else(no_connection)?;
            self.begin(None, connection, &tried, &asking.caller)?
        };
        let work = async {
            let (mut ip, mut here) = (None, false);
            if is_own {
                let found = self.look_at(&job.connection, model, &job.stopping).await;
                job.outside.store(found.outside, Ordering::Relaxed);
                if found.outside && is.is_some_and(|is| !is.outside) {
                    return Err(self.turn_off(name, &job).await.into());
                }
                (ip, here) = (found.ip, found.here);
                if let Some(trouble) = found.trouble {
                    self.tell_log(&job, trouble.why, trouble.status);
                    return Err(self.failure(&job, trouble.why, here).into());
                }
            }
            let word: String = {
                let mut letters = [0u8; 8];
                fill_random(&mut letters);
                letters.iter().map(|letter| char::from(b'a' + letter % 26)).collect()
            };
            let (mark, today) = (random_hex(8), day_of(self.book.now()));
            let message_with = |text: String| {
                let passage = Passage {
                    number: 1,
                    path: "Try.md".into(),
                    headings: Vec::new(),
                    date: Some(today.clone()),
                    text,
                    from: 1,
                };
                let ask = Ask { question: "What is the word?".into(), passages: vec![passage], ..Ask::default() };
                message_for(&ask, &mark, usize::MAX).text
            };
            let mut message = message_with(format!("The word is {word}."));
            if is_own {
                // As much as a question may ever take: one that holds less has lost
                // the first line by the end.
                const LINE: &str = "\nThis line only fills the page, and says nothing.";
                let room = (job.connection.window * 3 / 4).min(24_000).saturating_sub(tokens(INSTRUCTIONS));
                let lines = (room * 7 / 2).saturating_sub(message.len()) / LINE.len();
                message = message_with(format!("The word is {word}.{}", LINE.repeat(lines)));
            }
            let size = tokens(INSTRUCTIONS) + tokens(&message);
            let began = Instant::now();
            let parts = vec![Part::Text(message)];
            let question = (INSTRUCTIONS.to_string(), parts, Some(SCHEMA.to_string()), most_for(&job.connection));
            let mut talk = self.speak(&job, ip, name, question, None);
            let mut text = String::new();
            while let Some(heard) = talk.next().await {
                for one in heard {
                    match one {
                        Heard::Text(more) => text.push_str(&more),
                        Heard::Again(_) => text.clear(),
                    }
                }
            }
            let Outcome { why, read, written, .. } = talk.end();
            let took = began.elapsed().as_millis() as u64;
            if let Some(why) = why {
                return Err(self.failure(&job, why, here).into());
            }
            let mut scanner = Scanner::default();
            scanner.push(&text);
            if scanner.end().is_none() {
                self.tell_log(&job, Why::Broken, Some(200));
                return Err(self.failure(&job, Why::Broken, here).into());
            }
            let mut said = json!({ "ok": true, "ms": took, "read": read, "written": written });
            if is_own {
                said["window"] = json!({ "tokens": size, "holds": text.contains(&word) });
            }
            Ok(said)
        };
        super::until_stopped(&asking.gone, &job.stopping, work).await
    }

    /// `GET /api/models/use`.
    pub(crate) async fn use_of(&self, days: Option<&str>) -> Result<Value, Failed> {
        let days = days.unwrap_or("31");
        let is_one = matches!(days.as_bytes(), [b'1'..=b'9'] | [b'1'..=b'9', b'0'..=b'9']);
        let count = days.parse().ok().filter(|count: &i64| is_one && *count <= DAYS_KEPT);
        let count =
            count.ok_or_else(|| Refusal::new(400, format!("days must be a whole number from 1 to {DAYS_KEPT}.")))?;
        let settings = self.current().await.settings;
        let (used, _) = self.book.today().await;
        let running = self.jobs().all.iter().filter(|job| job.what == Some(UseName::Answer)).count();
        Ok(json!({
            "today": day_of(self.book.now()),
            "limit": settings.limit.map_or(Value::Null, whole_or_not),
            "used": whole_or_not(used),
            "running": running,
            "rows": self.book.rows(count).await,
        }))
    }
}
