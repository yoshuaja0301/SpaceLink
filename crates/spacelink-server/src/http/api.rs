//! The authenticated vault API (http.md §6.5-§6.11, §6.13): `GET /api/vault`,
//! `GET /api/files`, `GET /api/bundle`, `GET|PUT|DELETE /api/file`,
//! `POST /api/rename`, `GET /api/history`, `GET /api/history/text`,
//! `POST /api/history/forget`, `GET /api/proposals`, `GET /api/proposals/text`,
//! `POST /api/proposals/settle`, `/api/meaning*`, and the 404 fallback. Each route
//! calls the store of the caller's context, broadcasts on that context before
//! answering, and lets the `handleApi` catch layer (§2.3 item 1) turn a
//! `VaultError` into its answer.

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
use super::caller::{Opened, is_entry_id, task_of, why_of};
use super::models::{models, told};
use super::response::{ApiError, ChannelBody, content_type_for, error_body, extname, quote, respond, send_json};
use super::router::Target;
use super::{BoxError, MAX_BODY_BYTES, REVOCATION_CHECK_MS, ResponseBody, headers};
use crate::access::{self, Access, Rule, Rules};
use crate::accounts::is_blank;
use crate::common::js::{js_string_or_empty, js_trim};
use crate::common::util::{path_text, sha256_hex};
use crate::common::{Actor, ActorKind, ChangeEvent, ServerState, VaultError};
use crate::feed::VaultContext;
use crate::history::{Accepted, Action, By, Page, Query, Side};
use crate::meaning::Question;
use crate::models::is_owner;
use crate::proposals::{self, KeptText, LONGEST_REASON, Listed, Outcome, Proposal};
use crate::vault::{How, Suggestion, VaultEntry, VaultStore, not_in_vault};

/// How many bundle lines may wait for a slow client. The task reading notes
/// waits once this many are queued, which is the bundle's back-pressure.
const BUNDLE_QUEUE: usize = 16;

/// The features `GET /api/vault` names: only what this version really does. With a
/// place for their keys, `models` too.
fn features(state: &ServerState) -> &'static str {
    if state.models.is_on() {
        r#"["history","proposals","access","meaning","models"]"#
    } else {
        r#"["history","proposals","access","meaning"]"#
    }
}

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
    /// Cancelled when whoever asked is gone before the answer has begun.
    pub gone: &'a CancellationToken,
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
///
/// With a suggestion it accepts, `change` has to be that one, and it is that AI's
/// change, for its reason and its task. `X-SpaceLink-Undo` and `-Restore` beside it
/// say nothing: the AI took nothing back.
async fn marked(
    now: &access::Caller,
    headers: &HeaderMap,
    store: &VaultStore,
    change: Asked<'_>,
) -> Result<By, VaultError> {
    let mut by = now.by(headers)?;
    if let Some(id) = now.accepts(headers)? {
        return accepting(now, id, store, change).await;
    }
    by.why = why_of(headers);
    // Only as a listing has it does a rule find the folder it is in.
    by.task = task_of(headers).and_then(|task| store.resolve_path(&task).ok()).map(|task| task.relative);
    if by.undoes.is_empty() || now.rules.is_none() {
        return Ok(by);
    }
    let (ids, who) = (std::mem::take(&mut by.undoes), now.clone());
    let theirs =
        store.ask_history(move |history| history.may_take_back(&ids, &|path, level| who.may(path, level))).await;
    by.undoes = theirs.ok().flatten().unwrap_or_default();
    Ok(by)
}

/// A change somebody asks for, as far as a suggestion can say the same.
enum Asked<'a> {
    Write(&'a str, &'a Bytes),
    Remove(&'a str),
    Rename(&'a str, &'a str),
}

impl Asked<'_> {
    /// Whether it is about the same note. Its text may be another: whoever
    /// accepts a suggestion may take a part of it, and change it first.
    fn fits(&self, proposal: &Proposal) -> bool {
        match (self, proposal.action) {
            // The note may have come or gone since.
            (Asked::Write(path, _), Action::Create | Action::Edit) => proposal.path == *path,
            (Asked::Remove(path), Action::Remove) => proposal.path == *path,
            (Asked::Rename(from, to), Action::Rename) => proposal.path == *to && proposal.from.as_deref() == Some(from),
            _ => false,
        }
    }

    fn is_edited(&self, proposal: &Proposal) -> bool {
        matches!(self, Asked::Write(_, body) if Some(sha256_hex(body)) != proposal.after)
    }
}

/// Who makes a change that a person accepts: the AI that suggested it.
async fn accepting(now: &access::Caller, id: String, store: &VaultStore, change: Asked<'_>) -> Result<By, VaultError> {
    let proposal = suggestion(now, store, id).await?.proposal;
    if !change.fits(&proposal) {
        return Err(VaultError::Path("That suggestion is about another note.".into()));
    }
    let edited = change.is_edited(&proposal);
    let accepts = Some(Accepted { proposal: proposal.id, by: now.actor.clone(), edited });
    let Proposal { actor, session, why, task, .. } = proposal;
    Ok(By { actor, client: None, session, why, task, undoes: Vec::new(), restores: None, accepts })
}

/// One they may see. Another is one that is not there, in the same words.
async fn suggestion(now: &access::Caller, store: &VaultStore, id: String) -> Result<Listed, VaultError> {
    let who = now.clone();
    let found = store.ask_history(move |history| match history.suggestion(&id)? {
        Some(one) if who.may_know(&one.proposal, history)? => Ok(Some(one)),
        _ => Ok(None),
    });
    found.await?.flatten().ok_or_else(proposals::no_such)
}

/// The answer to an AI whose change waits for the user now, if that is so.
fn waits(
    suggestion: &Suggestion,
    named: &str,
    context: &VaultContext,
) -> Result<Option<Response<ResponseBody>>, ApiError> {
    #[derive(Serialize)]
    struct Said<'a> {
        id: &'a str,
        action: Action,
        path: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<&'a str>,
    }
    let Suggestion::Kept { proposal, is_new } = suggestion else { return Ok(None) };
    if *is_new {
        context.tell_suggestion(proposal, false);
    }
    let Proposal { id, action, path, from, .. } = &**proposal;
    let said = json(&Said { id, action: *action, path, from: from.as_deref() })?;
    let error = quote(&format!("\"{named}\" was not changed. The change is waiting for the user's approval."));
    Ok(Some(send_json(423, format!("{{\"error\":{error},\"proposal\":{said}}}"), &[])))
}

/// Tells those who listen of the suggestion that was settled with a change, after
/// they heard of the change itself.
fn tell_accepted(suggestion: &Suggestion, context: &VaultContext) {
    if let Suggestion::Accepted(proposal) = suggestion {
        context.tell_suggestion(proposal, true);
    }
}

/// What `GET /api/proposals` is asked for, read as strictly as [`history_query`].
fn proposals_query(target: &Target, store: &VaultStore) -> Result<proposals::Query, VaultError> {
    let bad = |sentence: &str| VaultError::Path(sentence.to_string());
    let limit = limit_of(target)?;
    let waiting = match target.get("state") {
        None => None,
        Some("waiting") => Some(true),
        Some("settled") => Some(false),
        Some(_) => return Err(bad("state must be waiting or settled.")),
    };
    let before = target.get("before").map(str::to_string);
    if before.as_deref().is_some_and(|before| !is_entry_id(before)) {
        return Err(bad("before does not name a suggestion."));
    }
    let path = target.get("path").map(|path| store.resolve_path(path)).transpose()?.map(|path| path.relative);
    Ok(proposals::Query { waiting, path, before, limit })
}

/// Why a suggestion was turned down, as its AI will read it. `None` when nobody
/// said.
fn reason_of(sent: Option<&Value>) -> Result<Option<String>, VaultError> {
    let bad = || VaultError::Path(format!("reason must be a text of at most {LONGEST_REASON} characters."));
    let text = match sent {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(text)) => js_trim(text),
        Some(_) => return Err(bad()),
    };
    if text.chars().count() > LONGEST_REASON {
        return Err(bad());
    }
    let kept: String = text.chars().filter(|c| matches!(c, '\n' | '\r' | '\t') || !c.is_control()).collect();
    Ok(Some(kept).filter(|text| !is_blank(text)))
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

/// `asOfNow()`: who asks, as of now, for an answer that took its time. Refused is
/// whoever was signed out meanwhile, or has another folder than `context` by now.
async fn as_of_now(request: &ApiRequest<'_>, context: &Arc<VaultContext>) -> Result<access::Caller, ApiError> {
    access::Caller::by_now(request.state, context, request.credential, request.headers).await
}

/// Before anything is done with the vault's files: the 503 of a folder that is
/// not there when its drive does not answer ([`crate::feed::Vaults::answers`]).
pub(super) async fn wait_for_the_drive(request: &ApiRequest<'_>, context: &VaultContext) -> Result<(), ApiError> {
    refuse_a_silent_drive(request.state.vaults.answers(context.root()).await)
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
async fn read_object<B>(body: B, holding: &str) -> Result<serde_json::Map<String, Value>, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let not_json = || ApiError::Vault(VaultError::Path("The request body is not valid JSON.".into()));
    let raw = match read_body(body, MAX_BODY_BYTES).await {
        Ok(raw) => raw,
        Err(BodyError::TooLarge | BodyError::Failed(_)) => return Err(not_json()),
    };
    parse_object(&raw)
        .ok_or_else(not_json)?
        .ok_or_else(|| VaultError::Path(format!("The request body must be a JSON object with {holding}.")).into())
}

/// `Some(None)` for a parameter that is no number.
fn number(target: &Target, name: &str) -> Option<Option<i64>> {
    let typed = target.get(name)?;
    let digits = (1..=15).contains(&typed.len()) && typed.bytes().all(|b| b.is_ascii_digit());
    Some(typed.parse::<i64>().ok().filter(|_| digits))
}

fn limit_of(target: &Target) -> Result<usize, VaultError> {
    match number(target, "limit") {
        None => Ok(100),
        Some(Some(limit @ 1..=500)) => Ok(limit as usize),
        Some(_) => Err(VaultError::Path("limit must be a number from 1 to 500.".into())),
    }
}

/// What `GET /api/history` is asked for. A parameter that cannot be read is
/// refused: left out, the answer would be about something else.
fn history_query(target: &Target, store: &VaultStore) -> Result<Query, VaultError> {
    let bad = |sentence: &str| VaultError::Path(sentence.to_string());
    let limit = limit_of(target)?;
    let time = |name: &str| match number(target, name) {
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
pub(super) async fn handle_api<B>(
    request: ApiRequest<'_>,
    body: B,
    context: &Arc<VaultContext>,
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
            let mut history = store.history_working().await?;
            // For whoever has the notes, and nobody who is held to something.
            let is_owner = caller.actor.kind == ActorKind::Person && caller.rules.is_none();
            if let Some(history) = history.as_mut().filter(|_| !is_owner) {
                history.older = false;
            }
            let everything = Rules::new(vec![Rule { folder: String::new(), access: Access::Write }]);
            let rules = caller.rules.unwrap_or(everything);
            let writable = rules.list().iter().any(|rule| rule.access == Access::Write);
            let access: Vec<&Rule> = rules.told().collect();
            let more = format!(
                ",\"features\":{},\"you\":{},\"access\":{},\"history\":{}",
                features(request.state),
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
                Ok(resolved) => caller.how_to_change(&resolved.relative).map(|_| resolved.relative),
                Err(error) => Err(error),
            };
            let relative = match relative {
                Ok(relative) => relative,
                Err(refusal) => {
                    return Err(refusal.into());
                }
            };
            let body = match read_body(body, MAX_BODY_BYTES).await {
                Ok(body) => body,
                Err(BodyError::TooLarge) => {
                    return Err(ApiError::TooLarge("That file is too large to sync."));
                }
                Err(BodyError::Failed(message)) => return Err(ApiError::Internal(message)),
            };
            let now = refuse_if_too_late(&request, context).await?;
            let how = now.how_to_change(&relative)?;
            let by = marked(&now, request.headers, store, Asked::Write(&relative, &body)).await?;
            let written = store.write_as(&path, body, if_match_of(request.headers).as_deref(), &by, how).await?;
            if let Some(answer) = waits(&written.suggestion, &relative, context)? {
                return Ok(ApiOutcome::Response(answer));
            }
            // A save that changed nothing is not news to the other devices.
            if written.changed {
                context.broadcast(ChangeEvent::Upsert {
                    path: written.path.clone(),
                    hash: written.hash.clone(),
                    origin: Some(client),
                });
            }
            context.tell_entry(written.entry.as_ref());
            tell_accepted(&written.suggestion, context);
            send_json(
                200,
                format!(
                    "{{\"path\":{},\"hash\":{},\"mtime\":{},\"changed\":{}}}",
                    quote(&written.path),
                    quote(&written.hash),
                    written.mtime,
                    written.changed
                ),
                &[("etag", format!("\"{}\"", written.hash))],
            )
        }

        ("/api/file", &Method::DELETE) => {
            let relative = store.resolve_path(&path)?.relative;
            caller.how_to_change(&relative)?;
            let now = refuse_if_too_late(&request, context).await?;
            let how = now.how_to_change(&relative)?;
            let by = marked(&now, request.headers, store, Asked::Remove(&relative)).await?;
            let removed = store.remove_as(&path, if_match_of(request.headers).as_deref(), &by, how).await?;
            if let Some(answer) = waits(&removed.suggestion, &relative, context)? {
                return Ok(ApiOutcome::Response(answer));
            }
            if removed.changed {
                context.broadcast(ChangeEvent::Remove { path: removed.path.clone(), origin: Some(client) });
            }
            context.tell_entry(removed.entry.as_ref());
            tell_accepted(&removed.suggestion, context);
            send_json(200, format!("{{\"path\":{},\"removed\":true}}", quote(&removed.path)), &[])
        }

        ("/api/rename", &Method::POST) => {
            let body = read_object(body, "a from and a to").await?;
            let from = js_string_or_empty(body.get("from"));
            let to = js_string_or_empty(body.get("to"));
            let mut now = refuse_if_too_late(&request, context).await?;
            let both = [store.resolve_path(&from)?.relative, store.resolve_path(&to)?.relative];
            // The first of them that they do not change themselves.
            let suggests = |now: &access::Caller| {
                let hows = [now.how_to_change(&both[0])?, now.how_to_change(&both[1])?];
                Ok::<_, VaultError>(hows.iter().position(|how| *how == How::Suggest))
            };
            let mut suggested = suggests(&now)?;
            let asked = || Asked::Rename(&both[0], &both[1]);
            let mut by = marked(&now, request.headers, store, asked()).await?;
            if suggested.is_none() {
                // What an AI suggested is its idea, whoever agrees to it.
                let by_owner = is_owner(&now) && by.accepts.is_none();
                let state = request.state;
                match state.models.follow(state, store, [&both[0], &both[1]], by_owner).await {
                    Ok(false) => {}
                    Ok(true) => {
                        // It took a while.
                        now = refuse_if_too_late(&request, context).await?;
                        suggested = suggests(&now)?;
                        by = marked(&now, request.headers, store, asked()).await?;
                    }
                    Err(failed) => return told(failed).map(ApiOutcome::Response),
                }
            }
            let how = if suggested.is_some() { How::Suggest } else { How::Make };
            let renamed = store.rename_as(&from, &to, if_match_of(request.headers).as_deref(), &by, how).await?;
            if let Some(answer) = waits(&renamed.suggestion, &both[suggested.unwrap_or(0)], context)? {
                return Ok(ApiOutcome::Response(answer));
            }
            if renamed.changed {
                context.broadcast(ChangeEvent::Rename {
                    from: renamed.from.clone(),
                    to: renamed.to.clone(),
                    hash: renamed.hash.clone(),
                    origin: client,
                });
            }
            context.tell_entry(renamed.entry.as_ref());
            tell_accepted(&renamed.suggestion, context);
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
            let hash = match side {
                Side::Before => found.entry.before,
                Side::After => found.entry.after,
            };
            kept_text(&found.entry.path, hash, found.body)?
        }

        ("/api/proposals", &Method::GET) => {
            let query = proposals_query(request.target, store)?;
            wait_for_the_drive(&request, context).await?;
            let list = store.ask_history(move |history| {
                let may_read = |path: &str| caller.may(path, Access::Read);
                let may: Option<&dyn Fn(&str) -> bool> = if caller.is_restricted() { Some(&may_read) } else { None };
                history.suggestions(&query, &|one| caller.may_see(one), may)
            });
            send_json(200, json(&list.await?.unwrap_or_default())?, &[])
        }

        ("/api/proposals/text", &Method::GET) => {
            let side = match request.target.get("side") {
                Some("base") => proposals::Side::Base,
                Some("after") => proposals::Side::After,
                _ => return Err(VaultError::Path("side must be base or after.".into()).into()),
            };
            let id = request.target.get("id").unwrap_or("").to_string();
            wait_for_the_drive(&request, context).await?;
            let found = store.ask_history(move |history| match history.suggested_text(&id, side)? {
                Some(found) if caller.may_know(&found.proposal, history)? => Ok(Some(found)),
                _ => Ok(None),
            });
            let KeptText { proposal, body } = found.await?.flatten().ok_or_else(proposals::no_such)?;
            let hash = match side {
                proposals::Side::Base => proposal.base,
                proposals::Side::After => proposal.after,
            };
            kept_text(&proposal.path, hash, body)?
        }

        ("/api/proposals/settle", &Method::POST) => {
            let body = read_object(body, "an id and a result").await?;
            let caller = refuse_if_too_late(&request, context).await?;
            let Some(id) = body.get("id").and_then(Value::as_str) else {
                let message = "The request body must be a JSON object with an id and a result.".to_string();
                return Err(VaultError::Path(message).into());
            };
            let result = match body.get("result").and_then(Value::as_str) {
                Some("rejected") => Outcome::Rejected,
                Some("withdrawn") => Outcome::Withdrawn,
                _ => return Err(VaultError::Path("result must be rejected or withdrawn.".into()).into()),
            };
            let reason = reason_of(body.get("reason"))?;
            let is_person = caller.actor.kind == ActorKind::Person;
            if !is_person && result == Outcome::Rejected {
                return Err(proposals::refused(403, "Only a person can decide on a suggestion.").into());
            }
            let Listed { proposal, .. } = suggestion(&caller, store, id.to_string()).await?;
            if is_person {
                if result == Outcome::Withdrawn {
                    let message = "Only the AI that made a suggestion can take it back.";
                    return Err(proposals::refused(403, message).into());
                }
                let names = proposal.from.iter().chain([&proposal.path]);
                names.into_iter().try_for_each(|path| caller.must_be_allowed_to_change(path))?;
            }
            let settled = store.settle(&proposal.id, result, caller.actor, reason).await?;
            context.tell_suggestion(&settled, true);
            let said = format!("{{\"id\":{},\"state\":\"settled\",\"result\":{}}}", quote(&settled.id), json(&result)?);
            send_json(200, said, &[])
        }

        ("/api/history/forget", &Method::POST) => {
            let body = read_object(body, "a path").await?;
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

        _ => {
            let answer = if pathname.starts_with("/api/models") {
                models(&request, body, context, &caller).await?
            } else {
                meaning(&request, body, context, &caller).await?
            };
            let no_such = || error_body(&format!("No such endpoint: {} {}", method.as_str(), pathname));
            answer.unwrap_or_else(|| send_json(404, no_such(), &[]))
        }
    };
    Ok(ApiOutcome::Response(response))
}

/// The most of a body that `POST /api/meaning` takes.
const LONGEST_SWITCH: usize = 1_000;

/// `/api/meaning*`, or `None` for what is not one of its endpoints.
async fn meaning<B>(
    request: &ApiRequest<'_>,
    body: B,
    context: &Arc<VaultContext>,
    caller: &access::Caller,
) -> Result<Option<Response<ResponseBody>>, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let (method, pathname) = (request.method, request.target.pathname.as_str());
    if pathname != "/api/meaning" && !pathname.starts_with("/api/meaning/") {
        return Ok(None);
    }
    wait_for_the_drive(request, context).await?;
    let ask_for = async |caller: &access::Caller, body: &[u8]| {
        let question = Question { method, pathname, query: &request.target.query, body };
        request.state.meaning.handle(question, context, caller).await
    };
    let ask = async |body: &[u8]| ask_for(caller, body).await;
    let answer = if pathname == "/api/meaning" && method == Method::POST {
        // An empty body changes nothing, and says who may not change anything
        // before theirs has come.
        match ask(b"").await {
            Some(refusal) if refusal.status == 403 => Some(refusal),
            _ => {
                let body = match read_body(body, LONGEST_SWITCH).await {
                    Ok(body) => body,
                    // Refused in the words for an empty one.
                    Err(BodyError::TooLarge) => Bytes::new(),
                    Err(BodyError::Failed(message)) => return Err(ApiError::Internal(message)),
                };
                let answer = ask(&body).await;
                if answer.as_ref().is_some_and(|answer| answer.status == 503) {
                    refuse_while_stopping(&request.state.shutdown)?;
                }
                answer
            }
        }
    } else {
        // With what the caller may see when the answer goes out. It can take two
        // seconds and longer, and a note in a folder that was hidden from them
        // meanwhile was still named, to a key that had been taken away as well.
        let mut who = caller.clone();
        loop {
            let answer = ask_for(&who, b"").await;
            if !answer.as_ref().is_some_and(|answer| answer.status == 200) {
                break answer;
            }
            let now = as_of_now(request, context).await?;
            if now.rules == who.rules {
                break answer;
            }
            who = now;
        }
    };
    Ok(answer.map(|answer| send_json(answer.status, answer.json, &[])))
}

/// A text that is kept, as a note is served, or the refusal of one that is not.
fn kept_text(path: &str, hash: Option<String>, body: Option<Bytes>) -> Result<Response<ResponseBody>, VaultError> {
    let body = body.ok_or_else(|| proposals::refused(410, "That version is no longer kept."))?;
    Ok(respond(
        200,
        &[
            ("content-type", content_type_for(&extname(path).to_lowercase()).to_string()),
            ("content-length", body.len().to_string()),
            ("etag", format!("\"{}\"", hash.unwrap_or_default())),
            ("cache-control", "no-store".to_string()),
        ],
        super::response::full(body),
    ))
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
    use super::super::events::tests::{opened, state};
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
    fn what_is_asked_of_the_suggestions_is_read_whole_or_refused() {
        let ask = |query: &str| {
            let target = parse_target(&format!("/api/proposals?{query}"));
            proposals_query(&target, &VaultStore::new("/v".into(), None)).map_err(|error| error.message().to_string())
        };
        assert_eq!(ask(""), Ok(proposals::Query::default()));
        assert_eq!(
            ask("path=./A//b.md&state=settled&before=0mk3xa001-00000002&limit=500"),
            Ok(proposals::Query {
                waiting: Some(false),
                path: Some("A/b.md".into()),
                before: Some("0mk3xa001-00000002".into()),
                limit: 500,
            })
        );
        assert_eq!(ask("state=waiting").unwrap().waiting, Some(true));
        // The one that comes first is the one that is told.
        let number = "limit must be a number from 1 to 500.";
        assert_eq!(ask("path=../x&before=x&state=&limit=0").unwrap_err(), number);
        assert_eq!(ask("path=../x&before=x&state=").unwrap_err(), "state must be waiting or settled.");
        assert_eq!(ask("path=../x&before=x").unwrap_err(), "before does not name a suggestion.");
        assert!(ask("path=../x").is_err());
    }

    #[test]
    fn a_reason_is_a_short_text_or_none() {
        let reason = |sent: Value| reason_of(Some(&sent)).map_err(|error| error.message().to_string());
        assert_eq!(reason_of(None), Ok(None));
        for none in [Value::Null, "".into(), " \u{feff}\n".into(), "\u{0}".into(), "\u{200b}\u{2060}".into()] {
            assert_eq!(reason(none), Ok(None));
        }
        assert_eq!(reason(" No,\r\n\tnot\u{1b}[2J this\u{85}. ".into()), Ok(Some("No,\r\n\tnot[2J this.".into())));
        let long = "\u{1f4dd}".repeat(500);
        assert_eq!(reason(format!(" {long} ").into()), Ok(Some(long.clone())));
        for bad in [format!("{long}x").into(), 5.into(), Value::Bool(false), serde_json::json!(["No."])] {
            assert_eq!(reason(bad).unwrap_err(), "reason must be a text of at most 500 characters.");
        }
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

    #[tokio::test]
    async fn a_bundle_asks_whether_to_go_on_after_every_wait_and_now_and_then_without_one() {
        const NEVER: Duration = Duration::from_secs(3600);
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        for (credential, goes_on) in [(state.token.as_str(), true), ("one that was signed out", false)] {
            let begun = |every: Duration| {
                let (sender, receiver) = mpsc::channel(1);
                let who = opened(&state, &context, credential);
                (BundleLines { sender, reader: Reader { who, asked: Instant::now(), every } }, receiver)
            };
            let (mut lines, mut sent) = begun(NEVER);
            assert!(lines.send("first".into()).await, "it was asked too soon");
            // The queue is full, so that the next one waits until this is read.
            let (went_on, first) = tokio::join!(lines.send("second".into()), sent.recv());
            assert_eq!(first.unwrap().unwrap(), "first");
            assert_eq!(went_on, goes_on, "after a wait");
            assert_eq!(sent.recv().await.unwrap().is_ok(), goes_on);

            let (mut lines, mut sent) = begun(Duration::ZERO);
            assert_eq!(lines.send("first".into()).await, goes_on, "without a wait");
            assert_eq!(sent.recv().await.unwrap().is_ok(), goes_on);
        }
    }
}
