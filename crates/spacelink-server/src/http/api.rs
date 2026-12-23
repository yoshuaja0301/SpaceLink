//! The authenticated vault API (http.md §6.5-§6.11, §6.13): `GET /api/vault`,
//! `GET /api/files`, `GET /api/bundle`, `GET|PUT|DELETE /api/file`,
//! `POST /api/rename`, and the 404 fallback. Each route calls the store of the
//! caller's context, broadcasts on that context before answering, and lets the
//! `handleApi` catch layer (§2.3 item 1) turn a `VaultError` into its answer.

use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use hyper::header::HeaderMap;
use hyper::{Method, Response};
use tokio::sync::mpsc;
use tokio::sync::mpsc::error::TrySendError;
use tokio_util::sync::CancellationToken;

use super::auth::{identify, last_segment, parse_object, refuse_a_silent_drive};
use super::body::{BodyError, read_body};
use super::response::{ApiError, ChannelBody, content_type_for, error_body, extname, quote, respond, send_json};
use super::router::Target;
use super::{BoxError, MAX_BODY_BYTES, REVOCATION_CHECK_MS, ResponseBody, headers};
use crate::common::js::js_string_or_empty;
use crate::common::util::path_text;
use crate::common::{ChangeEvent, ServerState, VaultError};
use crate::feed::VaultContext;
use crate::vault::VaultEntry;

/// How many bundle lines may wait for a slow client. The task reading notes
/// waits once this many are queued, which is the bundle's back-pressure.
const BUNDLE_QUEUE: usize = 16;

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
async fn refuse_if_too_late(request: &ApiRequest<'_>, context: &Arc<VaultContext>) -> Result<(), ApiError> {
    match identify(request.state, request.credential).await {
        Ok(Some(now)) if now.is_remembered() || !Arc::ptr_eq(now.context(), context) => {
            Err(VaultError::Unreachable(FOLDER_CHANGED.into()).into())
        }
        Ok(Some(_)) => {
            wait_for_the_drive(request, context).await?;
            refuse_while_stopping(&request.state.shutdown)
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

/// What `handleApi` decided.
pub(super) enum ApiOutcome {
    Response(Response<ResponseBody>),
    /// `GET /api/events`: the router opens the stream (it holds the credential).
    Events,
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

    let response = match (pathname, method) {
        ("/api/vault", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            store.check_root().await?;
            let name = last_segment(&path_text(store.root()));
            let id = store.id().await.map(|id| format!(",\"id\":\"{id}\"")).unwrap_or_default();
            send_json(200, format!("{{\"name\":{},\"writable\":true{id}}}", quote(&name)), &[])
        }

        ("/api/files", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            let files = store.list().await?;
            let files = serde_json::to_string(&files).map_err(|error| ApiError::Internal(error.to_string()))?;
            send_json(200, format!("{{\"files\":{files}}}"), &[])
        }

        ("/api/bundle", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
            let every = Duration::from_millis(REVOCATION_CHECK_MS);
            let caller = Caller::new(request.state, request.credential, context, every);
            bundle(store.list().await?, caller)
        }

        ("/api/file", &Method::GET) => {
            wait_for_the_drive(&request, context).await?;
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
            // The body first, before the path is looked at: an invalid path
            // with an oversized body is a 413.
            let body = match read_body(body, MAX_BODY_BYTES).await {
                Ok(body) => body,
                Err(BodyError::TooLarge) => {
                    body_abandoned();
                    return Err(ApiError::TooLarge("That file is too large to sync."));
                }
                Err(BodyError::Failed(message)) => return Err(ApiError::Internal(message)),
            };
            refuse_if_too_late(&request, context).await?;
            let written = store.write(&path, body, if_match_of(request.headers).as_deref()).await?;
            // A save that changed nothing is not news to the other devices.
            if written.changed {
                context.broadcast(&ChangeEvent::Upsert {
                    path: written.path.clone(),
                    hash: written.hash.clone(),
                    origin: Some(client),
                });
            }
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
            refuse_if_too_late(&request, context).await?;
            let removed = store.remove(&path, if_match_of(request.headers).as_deref()).await?;
            context.broadcast(&ChangeEvent::Remove { path: removed.path.clone(), origin: Some(client) });
            send_json(200, format!("{{\"path\":{},\"removed\":true}}", quote(&removed.path)), &[])
        }

        ("/api/rename", &Method::POST) => {
            // Reading and parsing share one catch in Node, so an oversized or
            // broken body is "not valid JSON" too, with no `connection: close`.
            let not_json = || ApiError::Vault(VaultError::Path("The request body is not valid JSON.".into()));
            let raw = match read_body(body, MAX_BODY_BYTES).await {
                Ok(raw) => raw,
                Err(BodyError::TooLarge) => {
                    body_abandoned();
                    return Err(not_json());
                }
                Err(BodyError::Failed(_)) => return Err(not_json()),
            };
            let Some(body) = parse_object(&raw) else { return Err(not_json()) };
            let Some(body) = body else {
                return Err(
                    VaultError::Path("The request body must be a JSON object with a from and a to.".into()).into()
                );
            };
            let from = js_string_or_empty(body.get("from"));
            let to = js_string_or_empty(body.get("to"));
            refuse_if_too_late(&request, context).await?;
            let renamed = store.rename(&from, &to).await?;
            context.broadcast(&ChangeEvent::Rename {
                from: renamed.from.clone(),
                to: renamed.to.clone(),
                origin: client,
            });
            send_json(
                200,
                format!("{{\"from\":{},\"to\":{},\"renamed\":true}}", quote(&renamed.from), quote(&renamed.to)),
                &[],
            )
        }

        ("/api/events", &Method::GET) => return Ok(ApiOutcome::Events),

        _ => send_json(404, error_body(&format!("No such endpoint: {} {}", method.as_str(), pathname)), &[]),
    };
    Ok(ApiOutcome::Response(response))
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
struct Caller {
    state: Arc<ServerState>,
    credential: String,
    context: Arc<VaultContext>,
    asked: Instant,
    every: Duration,
}

impl Caller {
    fn new(state: &Arc<ServerState>, credential: &str, context: &Arc<VaultContext>, every: Duration) -> Self {
        Caller {
            state: Arc::clone(state),
            credential: credential.to_string(),
            context: Arc::clone(context),
            asked: Instant::now(),
            every,
        }
    }

    /// Why the bundle must not go on: the credential has stopped being one, or
    /// leads to another folder now. Not being able to look is not a no, as for
    /// the change stream.
    async fn refused(&mut self) -> Option<&'static str> {
        self.asked = Instant::now();
        match identify(&self.state, &self.credential).await {
            Ok(None) => Some(NO_CREDENTIAL),
            Ok(Some(now)) if !Arc::ptr_eq(now.context(), &self.context) => Some(FOLDER_CHANGED),
            _ => None,
        }
    }
}

/// Where the bundle's lines go, each only while its device is signed in and its
/// account has the folder they are from.
///
/// A device that stops reading holds a bundle open for as long as it likes.
/// Asked only at the start, one signed out meanwhile was still handed notes
/// written long after.
struct BundleLines {
    sender: mpsc::Sender<Result<Bytes, BoxError>>,
    caller: Caller,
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
        if (waited || self.caller.asked.elapsed() >= self.caller.every)
            && let Some(why) = self.caller.refused().await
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
/// account given another folder, an `Err` is sent, which makes hyper abort the connection with no terminating chunk,
/// so the client's reader throws instead of loading a partial vault (http.md
/// §14 fix 3).
fn bundle(files: Vec<VaultEntry>, caller: Caller) -> Response<ResponseBody> {
    let (sender, receiver) = mpsc::channel::<Result<Bytes, BoxError>>(BUNDLE_QUEUE);
    let context = Arc::clone(&caller.context);
    let mut lines = BundleLines { sender, caller };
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
