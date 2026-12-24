//! The authenticated vault API (http.md §6.5-§6.11, §6.13): `GET /api/vault`,
//! `GET /api/files`, `GET /api/bundle`, `GET|PUT|DELETE /api/file`,
//! `POST /api/rename`, `GET /api/history`, `GET /api/history/text`,
//! `POST /api/history/forget`, and the 404 fallback. Each route calls the store of the
//! caller's context, broadcasts on that context before answering, and lets the
//! `handleApi` catch layer (§2.3 item 1) turn a `VaultError` into its answer.

use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use hyper::header::HeaderMap;
use hyper::{Method, Response};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::sync::mpsc::error::TrySendError;
use tokio_util::sync::CancellationToken;

use super::auth::{Identity, identify, last_segment, parse_object, refuse_a_silent_drive};
use super::body::{BodyError, read_body};
use super::caller::{Opened, is_entry_id};
use super::response::{ApiError, ChannelBody, content_type_for, error_body, extname, quote, respond, send_json};
use super::router::Target;
use super::{BoxError, MAX_BODY_BYTES, REVOCATION_CHECK_MS, ResponseBody, headers};
use crate::access::{self, Access, Rule, Rules};
use crate::common::js::js_string_or_empty;
use crate::common::util::path_text;
use crate::common::{Actor, ActorKind, ChangeEvent, ServerState, VaultError};
use crate::feed::VaultContext;
use crate::history::{By, Page, Query, Side};
use crate::vault::{VaultEntry, VaultStore, not_in_vault};

/// How many bundle lines may wait for a slow client. The task reading notes
/// waits once this many are queued, which is the bundle's back-pressure.
const BUNDLE_QUEUE: usize = 16;

/// The features `GET /api/vault` names: only what this version really does.
const FEATURES: &str = "[\"history\",\"access\"]";

/// What a vault route needs from the request.
pub(super) struct ApiRequest<'a> {
    pub method: &'a Method,
    pub target: &'a Target,
    pub headers: &'a HeaderMap,
    /// For asking again whose [`Self::credential`] is, and for the whole
    /// server's stop: once it fires, a change to the vault is refused
    /// ([`refuse_while_stopping`]).
    pub state: &'a Arc<ServerState>,
    pub credential: &'a str,
    /// Who the credential belongs to.
    pub identity: &'a Identity,
}

/// What a request without a credential that holds is told.
pub(super) const NO_CREDENTIAL: &str = "A valid access token is required.";

/// What a change to the vault is refused with once the server has begun to stop.
pub(super) const STOPPING_MESSAGE: &str = "The server is stopping. The change was not made; try again in a moment.";

/// What a change to the vault is refused with when its account leads to another
/// folder than the one it began on.
pub(super) const FOLDER_CHANGED: &str = "This account's folder has just changed. Try again in a moment.";

/// `refuseWhileStopping()`: a 503 once the server has begun to stop.
///
/// Stopping waits a while for requests already under way, and a save whose body
/// was still arriving went on to land and be answered 200. When the stop is a
/// restart onto another folder (the desktop app's folder setting, `Host::restart`)
/// that save landed in the folder the vault had just left, after the new server
/// was already up: the device took it as saved, then found it missing from the
/// new folder's listing and dropped it. A 503 leaves it unsaved, and the device
/// saves it again against the server that is there now.
fn refuse_while_stopping(stopping: &CancellationToken) -> Result<(), ApiError> {
    if stopping.is_cancelled() {
        return Err(VaultError::Unreachable(STOPPING_MESSAGE.into()).into());
    }
    Ok(())
}

/// Who asks for a change, and which it takes back.
///
/// Somebody held to rules calls no change undone that they could not have made:
/// the mark would tell the owner that what an AI did in a folder they may only
/// read is gone. It is left out without a word, like one for a change that is
/// not there, and when nobody can tell. The change itself is made.
async fn marked(now: &access::Caller, headers: &HeaderMap, store: &VaultStore) -> Result<By, VaultError> {
    let mut by = now.by(headers)?;
    if by.undoes.is_empty() || now.rules.is_none() {
        return Ok(by);
    }
    let (ids, who) = (std::mem::take(&mut by.undoes), now.clone());
    let theirs =
        store.ask_history(move |history| history.may_take_back(&ids, &|path| who.may(path, Access::Write))).await;
    by.undoes = theirs.ok().flatten().unwrap_or_default();
    Ok(by)
}

/// `refuseIfTooLate()`: refuses a change whose body has arrived after its device
/// was signed out, after its account was given another folder than `context`, on
/// which the request began, or after the server was told to stop. A body can
/// take minutes, and a device whose password was changed meanwhile still
/// replaced the note.
///
/// A change of folder is a 503 like the stop, never a 401: the device is still
/// signed in, keeps the text, and its next try reaches the right folder. Carried
/// on with, the save landed in the folder just left, or, through a link pointed
/// elsewhere, in the one of another account. The same while nothing but memory
/// says that the account still has this one: that link may lead elsewhere by now.
///
/// Gives who asks for the change, as of now.
async fn refuse_if_too_late(request: &ApiRequest<'_>, context: &Arc<VaultContext>) -> Result<access::Caller, ApiError> {
    match identify(request.state, request.credential).await {
        Ok(Some(now)) if now.is_remembered() || !Arc::ptr_eq(now.context(), context) => {
            Err(VaultError::Unreachable(FOLDER_CHANGED.into()).into())
        }
        Ok(Some(now)) => {
            wait_for_the_drive(request, context).await?;
            refuse_while_stopping(&request.state.shutdown)?;
            access::Caller::asking(request.state, &now, request.headers).await
        }
        Ok(None) => Err(ApiError::Unauthorized(NO_CREDENTIAL)),
        Err(error) => Err(error),
    }
}

/// Before anything is done with the vault's files: the 503 of a folder that is
/// not there when its drive does not answer ([`crate::feed::Vaults::answers`]).
async fn wait_for_the_drive(request: &ApiRequest<'_>, context: &VaultContext) -> Result<(), ApiError> {
    refuse_a_silent_drive(request.state.vaults.answers(context.root()).await)
}

/// Lets go of a body that is not read, because the change is refused without it.
fn leave_unread<B: hyper::body::Body>(body: B, body_abandoned: &(dyn Fn() + Sync)) {
    if !body.is_end_stream() {
        body_abandoned();
    }
}

/// What `handleApi` decided.
pub(super) enum ApiOutcome {
    Response(Response<ResponseBody>),
    /// `GET /api/events`: the router opens the stream (it holds the credential)
    /// for whoever asks.
    Events(access::Caller),
}

/// `readObject()`: the JSON object a request was sent with. Reading and parsing
/// share one catch in Node, so an oversized or broken body is "not valid JSON"
/// too, with no `connection: close`. `holding` is what it is to hold, for
/// whoever sent something else.
async fn read_object<B>(
    body: B,
    holding: &str,
    body_abandoned: &(dyn Fn() + Sync),
) -> Result<serde_json::Map<String, Value>, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let not_json = || ApiError::Vault(VaultError::Path("The request body is not valid JSON.".into()));
    let raw = match read_body(body, MAX_BODY_BYTES).await {
        Ok(raw) => raw,
        Err(BodyError::TooLarge) => {
            body_abandoned();
            return Err(not_json());
        }
        Err(BodyError::Failed(_)) => return Err(not_json()),
    };
    parse_object(&raw)
        .ok_or_else(not_json)?
        .ok_or_else(|| VaultError::Path(format!("The request body must be a JSON object with {holding}.")).into())
}

/// What `GET /api/history` is asked for. A parameter that cannot be read is
/// refused: left out, the answer would be about something else.
fn history_query(target: &Target, store: &VaultStore) -> Result<Query, VaultError> {
    let bad = |sentence: &str| VaultError::Path(sentence.to_string());
    let number = |name: &str| {
        let typed = target.get(name)?;
        let digits = (1..=15).contains(&typed.len()) && typed.bytes().all(|b| b.is_ascii_digit());
        Some(typed.parse::<i64>().ok().filter(|_| digits))
    };
    let limit = match number("limit") {
        None => 100,
        Some(Some(limit @ 1..=500)) => limit as usize,
        Some(_) => return Err(bad("limit must be a number from 1 to 500.")),
    };
    let time = |name: &str| match number(name) {
        Some(None) => Err(bad(&format!("{name} must be a time in milliseconds."))),
        given => Ok(given.flatten()),
    };
    let (since, until) = (time("since")?, time("until")?);
    let kind = match target.get("kind") {
        None => None,
        Some("person") => Some(ActorKind::Person),
        Some("ai") => Some(ActorKind::Ai),
        Some("outside") => Some(ActorKind::Outside),
        Some(_) => return Err(bad("kind must be person, ai or outside.")),
    };
    let text = |name: &str| target.get(name).map(str::to_string);
    let before = text("before");
    if before.as_deref().is_some_and(|before| !is_entry_id(before)) {
        return Err(bad("before does not name a change."));
    }
    let path = target.get("path").map(|path| store.resolve_path(path)).transpose()?.map(|path| path.relative);
    Ok(Query { path, actor: text("actor"), kind, session: text("session"), since, until, before, limit })
}

/// `ifMatchOf(request)` (http.md §6.9 step 2): `None` when the header is absent;
/// otherwise the value (repeated headers joined with `", "`) with one leading
/// and one trailing `"` removed.
pub(super) fn if_match_of(headers: &HeaderMap) -> Option<String> {
    headers::joined(headers, "if-match").map(|value| strip_quotes(&value).to_string())
}

/// `value.replace(/^"|"$/g, '')`: a leading quote, then a trailing quote of
/// what is left (so a lone `"` gives `""`).
fn strip_quotes(value: &str) -> &str {
    let rest = value.strip_prefix('"').unwrap_or(value);
    rest.strip_suffix('"').unwrap_or(rest)
}

/// `handleApi(request, response, url, context)` up to its catch (IX:831-1032).
/// `body_abandoned` is called when a body was refused part-way, so the
/// connection drains and closes instead of reading the rest as a request.
pub(super) async fn handle_api<B>(
    request: ApiRequest<'_>,
    body: B,
    context: &Arc<VaultContext>,
    body_abandoned: &(dyn Fn() + Sync),
) -> Result<ApiOutcome, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let pathname = request.target.pathname.as_str();
    let method = request.method;
    let path = request.target.get("path").unwrap_or("").to_string();
    let client = headers::joined(request.headers, "x-spacelink-client").unwrap_or_default();
    let store = context.store();
    let caller = access::Caller::asking(request.state, request.identity, request.headers).await?;

    let response = match (pathname, method) {
        ("/api/vault", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            store.check_root().await?;
            let name = last_segment(&path_text(store.root()));
            let id = store.id().await.map(|id| format!(",\"id\":\"{id}\"")).unwrap_or_default();
            let you = Actor { device: None, ..caller.actor };
            let history = store.history_working().await?;
            let everything = Rules::new(vec![Rule { folder: String::new(), access: Access::Write }]);
            let rules = caller.rules.unwrap_or(everything);
            let writable = rules.list().iter().any(|rule| rule.access == Access::Write);
            let access: Vec<&Rule> = rules.told().collect();
            let more = format!(
                ",\"features\":{FEATURES},\"you\":{},\"access\":{},\"history\":{}",
                json(&you)?,
                json(&access)?,
                json(&history)?
            );
            send_json(200, format!("{{\"name\":{},\"writable\":{writable}{id}{more}}}", quote(&name)), &[])
        }

        ("/api/files", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            let files = list(store, caller).await?;
            send_json(200, format!("{{\"files\":{}}}", json(&files)?), &[])
        }

        ("/api/bundle", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            let who = Opened {
                state: Arc::clone(request.state),
                context: Arc::clone(context),
                credential: request.credential.to_string(),
                headers: request.headers.clone(),
                caller: caller.clone(),
            };
            let reader = Reader { who, asked: Instant::now(), every: Duration::from_millis(REVOCATION_CHECK_MS) };
            bundle(list(store, caller).await?, reader)
        }

        ("/api/file", &Method::GET) => {
            let relative = store.resolve_path(&path)?.relative;
            wait_for_the_drive(&request, context).await?;
            if !caller.may_reach(&relative, Access::Read) {
                // Not there for them, and the disk is not asked whether it is:
                // that takes longer, or fails in other words, when it is.
                store.check_root().await?;
                return Err(not_in_vault(&relative).into());
            }
            let file = store.read(&path).await?;
            respond(
                200,
                &[
                    ("content-type", content_type_for(&extname(&path).to_lowercase()).to_string()),
                    ("content-length", file.body.len().to_string()),
                    ("etag", format!("\"{}\"", file.hash)),
                    ("x-spacelink-mtime", file.mtime.to_string()),
                    ("cache-control", "no-store".to_string()),
                ],
                super::response::full(file.body),
            )
        }

        ("/api/file", &Method::PUT) => {
            // Before the body is taken in, and again once it is: the rules may be
            // others by then.
            let relative = match store.resolve_path(&path) {
                Ok(resolved) => caller.must_be_allowed_to_change(&resolved.relative).map(|()| resolved.relative),
                Err(error) => Err(error),
            };
            let relative = match relative {
                Ok(relative) => relative,
                Err(refusal) => {
                    leave_unread(body, body_abandoned);
                    return Err(refusal.into());
                }
            };
            let body = match read_body(body, MAX_BODY_BYTES).await {
                Ok(body) => body,
                Err(BodyError::TooLarge) => {
                    body_abandoned();
                    return Err(ApiError::TooLarge("That file is too large to sync."));
                }
                Err(BodyError::Failed(message)) => return Err(ApiError::Internal(message)),
            };
            let now = refuse_if_too_late(&request, context).await?;
            now.must_be_allowed_to_change(&relative)?;
            let by = marked(&now, request.headers, store).await?;
            let written = store.write(&path, body, if_match_of(request.headers).as_deref(), &by).await?;
            // A save that changed nothing is not news to the other devices.
            if written.changed {
                context.broadcast(ChangeEvent::Upsert {
                    path: written.path.clone(),
                    hash: written.hash.clone(),
                    origin: Some(client),
                });
            }
            context.tell_entry(written.entry.as_ref());
            send_json(
                200,
                format!(
                    "{{\"path\":{},\"hash\":{},\"mtime\":{}}}",
                    quote(&written.path),
                    quote(&written.hash),
                    written.mtime
                ),
                &[("etag", format!("\"{}\"", written.hash))],
            )
        }

        ("/api/file", &Method::DELETE) => {
            let relative = store.resolve_path(&path)?.relative;
            caller.must_be_allowed_to_change(&relative)?;
            let now = refuse_if_too_late(&request, context).await?;
            now.must_be_allowed_to_change(&relative)?;
            let by = marked(&now, request.headers, store).await?;
            let removed = store.remove(&path, if_match_of(request.headers).as_deref(), &by).await?;
            context.broadcast(ChangeEvent::Remove { path: removed.path.clone(), origin: Some(client) });
            context.tell_entry(removed.entry.as_ref());
            send_json(200, format!("{{\"path\":{},\"removed\":true}}", quote(&removed.path)), &[])
        }

        ("/api/rename", &Method::POST) => {
            let body = read_object(body, "a from and a to", body_abandoned).await?;
            let from = js_string_or_empty(body.get("from"));
            let to = js_string_or_empty(body.get("to"));
            let now = refuse_if_too_late(&request, context).await?;
            let both = [store.resolve_path(&from)?.relative, store.resolve_path(&to)?.relative];
            both.iter().try_for_each(|path| now.must_be_allowed_to_change(path))?;
            let by = marked(&now, request.headers, store).await?;
            let renamed = store.rename(&from, &to, &by).await?;
            context.broadcast(ChangeEvent::Rename {
                from: renamed.from.clone(),
                to: renamed.to.clone(),
                hash: renamed.hash.clone(),
                origin: client,
            });
            context.tell_entry(renamed.entry.as_ref());
            send_json(
                200,
                format!("{{\"from\":{},\"to\":{},\"renamed\":true}}", quote(&renamed.from), quote(&renamed.to)),
                &[],
            )
        }

        ("/api/history", &Method::GET) => {
            let query = history_query(request.target, store)?;
            wait_for_the_drive(&request, context).await?;
            let list = store.ask_history(move |history| {
                let can = |path: &str| caller.may(path, Access::Read);
                // Only for them does an entry not name another they cannot see.
                if caller.is_restricted() { history.list_for(&query, &can) } else { history.list(&query, &can) }
            });
            let page: Page = list.await?.unwrap_or_default();
            send_json(200, json(&page)?, &[])
        }

        ("/api/history/text", &Method::GET) => {
            let side = match request.target.get("side") {
                Some("before") => Side::Before,
                Some("after") => Side::After,
                _ => return Err(VaultError::Path("side must be before or after.".into()).into()),
            };
            let id = request.target.get("id").unwrap_or("").to_string();
            wait_for_the_drive(&request, context).await?;
            let found =
                store.ask_history(move |history| history.text(&id, side, &|path| caller.may(path, Access::Read)));
            // One that may not be seen is one that is not there, in the same words.
            let Some(found) = found.await?.flatten() else {
                return Err(VaultError::NotFound("There is no such change.".into()).into());
            };
            let Some(body) = found.body else {
                let message = "That version is no longer kept.".to_string();
                return Err(VaultError::Refused { status: 410, message }.into());
            };
            let hash = match side {
                Side::Before => found.entry.before,
                Side::After => found.entry.after,
            };
            respond(
                200,
                &[
                    ("content-type", content_type_for(&extname(&found.entry.path).to_lowercase()).to_string()),
                    ("content-length", body.len().to_string()),
                    ("etag", format!("\"{}\"", hash.unwrap_or_default())),
                    ("cache-control", "no-store".to_string()),
                ],
                super::response::full(body),
            )
        }

        ("/api/history/forget", &Method::POST) => {
            let body = read_object(body, "a path", body_abandoned).await?;
            let path = js_string_or_empty(body.get("path"));
            let caller = refuse_if_too_late(&request, context).await?;
            if caller.actor.kind != ActorKind::Person {
                let message = "Only a person can erase history.".to_string();
                return Err(VaultError::Refused { status: 403, message }.into());
            }
            let path = store.resolve_path(&path)?.relative;
            caller.must_be_allowed_to_change(&path)?;
            let by = caller.by(request.headers)?;
            let (path, forgotten) = store.forget(&path, &by, move |path, level| caller.may(path, level)).await?;
            send_json(200, format!("{{\"path\":{},\"forgotten\":{forgotten}}}", quote(&path)), &[])
        }

        ("/api/events", &Method::GET) => return Ok(ApiOutcome::Events(caller)),

        _ => send_json(404, error_body(&format!("No such endpoint: {} {}", method.as_str(), pathname)), &[]),
    };
    Ok(ApiOutcome::Response(response))
}

/// Every file they may see. Nothing is asked for somebody who may see them all.
async fn list(store: &VaultStore, caller: access::Caller) -> Result<Vec<VaultEntry>, VaultError> {
    if caller.is_restricted() {
        store.list_for(move |path, is_folder| caller.sees(path, is_folder)).await
    } else {
        store.list().await
    }
}

fn json(value: &impl Serialize) -> Result<String, ApiError> {
    serde_json::to_string(value).map_err(|error| ApiError::Internal(error.to_string()))
}

/// The bundle's lines (http.md §6.7, vault.md §4), one `JSON.stringify` each.
fn head_line(files: &[VaultEntry]) -> String {
    let notes = files.iter().filter(|file| file.is_markdown).count();
    format!("{{\"type\":\"head\",\"files\":{},\"notes\":{notes}}}\n", files.len())
}

fn note_line(note: &crate::vault::BundleNote) -> String {
    format!(
        "{{\"type\":\"note\",\"path\":{},\"mtime\":{},\"hash\":{},\"text\":{}}}\n",
        quote(&note.path),
        note.mtime,
        quote(&note.hash),
        quote(&note.text)
    )
}

fn attachment_line(file: &VaultEntry) -> String {
    format!(
        "{{\"type\":\"attachment\",\"path\":{},\"size\":{},\"mtime\":{},\"hash\":{},\"isMarkdown\":false}}\n",
        quote(&file.path),
        file.size,
        file.mtime,
        quote(&file.hash)
    )
}

const END_LINE: &str = "{\"type\":\"end\"}\n";

/// Whose bundle it is and of which folder, and when that was last found to hold.
struct Reader {
    who: Opened,
    asked: Instant,
    every: Duration,
}

impl Reader {
    /// Why the bundle must not go on. Not being able to look is not a no, as for
    /// the change stream.
    async fn refused(&mut self) -> Option<&'static str> {
        self.asked = Instant::now();
        self.who.refused().await.unwrap_or(None)
    }
}

/// Where the bundle's lines go, each only while its device is signed in, its
/// account has the folder they are from, and its rules are what they were.
///
/// A device that stops reading holds a bundle open for as long as it likes.
/// Asked only at the start, one signed out meanwhile was still handed notes
/// written long after.
struct BundleLines {
    sender: mpsc::Sender<Result<Bytes, BoxError>>,
    reader: Reader,
}

impl BundleLines {
    /// Whether to go on. Asked after every wait for the client to read, and
    /// now and then without one.
    async fn send(&mut self, line: String) -> bool {
        let (place, waited) = match self.sender.try_reserve() {
            Ok(place) => (place, false),
            Err(TrySendError::Closed(())) => return false,
            Err(TrySendError::Full(())) => match self.sender.reserve().await {
                Ok(place) => (place, true),
                Err(_) => return false,
            },
        };
        if (waited || self.reader.asked.elapsed() >= self.reader.every)
            && let Some(why) = self.reader.refused().await
        {
            place.send(Err(why.into()));
            return false;
        }
        place.send(Ok(Bytes::from(line)));
        true
    }
}

/// `GET /api/bundle` once the listing is in hand: the head goes out now, and a
/// task streams the notes (read fresh) and then the attachments of that same
/// listing, then the `end` record.
///
/// When the client goes away hyper drops the body, every `send` fails, and the
/// task stops reading files. When its device is signed out meanwhile, or its
/// account given another folder or other rules, an `Err` is sent, which makes
/// hyper abort the connection with no terminating chunk, so the client's reader
/// throws instead of loading a partial vault (http.md §14 fix 3).
fn bundle(files: Vec<VaultEntry>, reader: Reader) -> Response<ResponseBody> {
    let (sender, receiver) = mpsc::channel::<Result<Bytes, BoxError>>(BUNDLE_QUEUE);
    let context = Arc::clone(&reader.who.context);
    let mut lines = BundleLines { sender, reader };
    tokio::spawn(async move {
        if !lines.send(head_line(&files)).await {
            return;
        }
        for entry in files.iter().filter(|file| file.is_markdown) {
            if lines.sender.is_closed() {
                return;
            }
            if let Some(note) = context.store().read_bundle_note(entry).await
                && !lines.send(note_line(&note)).await
            {
                return;
            }
        }
        for entry in files.iter().filter(|file| !file.is_markdown) {
            if !lines.send(attachment_line(entry)).await {
                return;
            }
        }
        lines.send(END_LINE.to_string()).await;
    });
    respond(
        200,
        &[
            ("content-type", "application/x-ndjson; charset=utf-8".to_string()),
            ("cache-control", "no-store".to_string()),
            ("transfer-encoding", "chunked".to_string()),
        ],
        http_body_util::BodyExt::boxed(ChannelBody::new(receiver)),
    )
}

#[cfg(test)]
mod tests {
    use super::super::router::parse_target;
    use super::*;
    use hyper::header::HeaderValue;

    fn if_match(values: &[&'static str]) -> Option<String> {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append("if-match", HeaderValue::from_static(value));
        }
        if_match_of(&headers)
    }

    #[test]
    fn if_match_strips_one_quote_from_each_end() {
        assert_eq!(if_match(&[]), None);
        assert_eq!(if_match(&["\"abc\""]).as_deref(), Some("abc"));
        assert_eq!(if_match(&["abc"]).as_deref(), Some("abc"));
        assert_eq!(if_match(&["*"]).as_deref(), Some("*"));
        assert_eq!(if_match(&["\"*\""]).as_deref(), Some("*"));
        assert_eq!(if_match(&["\"\""]).as_deref(), Some(""));
        assert_eq!(if_match(&["\""]).as_deref(), Some(""));
        assert_eq!(if_match(&["\"\"\""]).as_deref(), Some("\""));
        assert_eq!(if_match(&["W/\"abc\""]).as_deref(), Some("W/\"abc"));
        assert_eq!(if_match(&["\"abc"]).as_deref(), Some("abc"));
        assert_eq!(if_match(&["abc\""]).as_deref(), Some("abc"));
        // Repeated headers are joined first, so a list never matches a hash.
        assert_eq!(if_match(&["\"a\"", "\"b\""]).as_deref(), Some("a\", \"b"));
    }

    #[test]
    fn a_history_query_is_read_whole_or_refused() {
        let ask = |query: &str| {
            let target = parse_target(&format!("/api/history?{query}"));
            history_query(&target, &VaultStore::new("/v".into(), None)).map_err(|error| error.message().to_string())
        };
        assert_eq!(ask(""), Ok(Query::default()));
        let all = "path=./A//b.md&actor=owner&kind=ai&session=s&since=0&until=1782200600000&before=0mk3xa001-00000002&limit=500";
        assert_eq!(
            ask(all),
            Ok(Query {
                path: Some("A/b.md".into()),
                actor: Some("owner".into()),
                kind: Some(ActorKind::Ai),
                session: Some("s".into()),
                since: Some(0),
                until: Some(1_782_200_600_000),
                before: Some("0mk3xa001-00000002".into()),
                limit: 500,
            })
        );
        for limit in ["", "0", "501", "-1", "%2B5", "1.5", "abc", "1234567890123456"] {
            assert_eq!(ask(&format!("limit={limit}")).unwrap_err(), "limit must be a number from 1 to 500.");
        }
        assert_eq!(ask("since=x").unwrap_err(), "since must be a time in milliseconds.");
        assert_eq!(ask("until=1e3").unwrap_err(), "until must be a time in milliseconds.");
        assert_eq!(ask("kind=robot").unwrap_err(), "kind must be person, ai or outside.");
        assert_eq!(ask("before=x").unwrap_err(), "before does not name a change.");
        assert!(ask("path=../x").is_err());
        // The one that comes first is the one that is told.
        assert_eq!(ask("path=../x&kind=&since=x").unwrap_err(), "since must be a time in milliseconds.");
    }

    #[test]
    fn bundle_lines_are_json_stringify_output() {
        let files = vec![
            VaultEntry { path: "a.md".into(), size: 3, mtime: 10, hash: "h1".into(), is_markdown: true },
            VaultEntry { path: "p.png".into(), size: 4, mtime: -1, hash: "h2".into(), is_markdown: false },
        ];
        assert_eq!(head_line(&files), "{\"type\":\"head\",\"files\":2,\"notes\":1}\n");
        assert_eq!(
            attachment_line(&files[1]),
            "{\"type\":\"attachment\",\"path\":\"p.png\",\"size\":4,\"mtime\":-1,\"hash\":\"h2\",\"isMarkdown\":false}\n"
        );
        let note = crate::vault::BundleNote {
            path: "a\u{2028}.md".into(),
            mtime: 10,
            hash: "h".into(),
            text: "\u{feff}# A\r\n\u{1}\u{7f}\"\\/".into(),
        };
        assert_eq!(
            note_line(&note),
            "{\"type\":\"note\",\"path\":\"a\u{2028}.md\",\"mtime\":10,\"hash\":\"h\",\"text\":\"\u{feff}# A\\r\\n\\u0001\u{7f}\\\"\\\\/\"}\n"
        );
        assert_eq!(END_LINE, "{\"type\":\"end\"}\n");
    }
}
