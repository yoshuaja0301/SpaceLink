//! Who is asking (http.md §5) and the routes that need no credential or answer
//! about it: sign-in, sign-out and `GET /api/auth/me` (§6.2-§6.4).

use std::net::SocketAddr;
use std::sync::Arc;

use bytes::Bytes;
use hyper::Response;
use hyper::header::HeaderMap;
use serde_json::Value;

use super::body::{BodyError, read_body};
use super::headers;
use super::response::{ApiError, error_body, quote, send_error, send_json};
use super::server::address_key;
use super::{BoxError, LOGIN_BODY_BYTES, ResponseBody};
use crate::access::Rules;
use crate::accounts::{self, Record};
use crate::common::js::{self, js_string_or_empty, js_trim};
use crate::common::util::{now_ms, path_text};
use crate::common::{AccountsError, Actor, ActorKind, ServerState, VaultError, Via};
use crate::config::tokens_match;
use crate::feed::{Reached, VaultContext, Vaults};
use crate::keys::Key;
use crate::vault::ROOT_MISSING;

/// What somebody is told whose folder of notes would give them the keys of the AI
/// models.
const HOLDS_KEYS: &str = "This folder also holds the keys of the AI models, so its notes are not given out. The owner of this server has to choose another folder.";

/// A caller that passed authentication, and the vault folder it reaches.
#[derive(Clone)]
pub enum Identity {
    /// The static token: the command line's folder.
    Token { context: Arc<VaultContext> },
    /// A signed-in account: its own folder (shared with anyone naming the same one).
    /// `remembered`: [`crate::feed::Reached::remembered`].
    /// `device` is what this session's device was called when it signed in.
    Account { account: Record, device: Option<String>, context: Arc<VaultContext>, remembered: bool },
    /// A key made with `--add-ai` or `--add-person`: the folder it was made for.
    Key { key: Key, context: Arc<VaultContext>, remembered: bool },
}

impl Identity {
    pub fn context(&self) -> &Arc<VaultContext> {
        match self {
            Identity::Token { context } | Identity::Account { context, .. } | Identity::Key { context, .. } => context,
        }
    }

    /// Who the credential belongs to. A request may say that it is made by an AI
    /// app all the same ([`super::caller`]).
    pub fn actor(&self) -> Actor {
        match self {
            Identity::Token { .. } => Actor {
                kind: ActorKind::Person,
                id: "owner".to_string(),
                name: "Owner".to_string(),
                via: Some(Via::Token),
                device: None,
            },
            Identity::Account { account, device, .. } => Actor {
                kind: ActorKind::Person,
                id: js_string_or_empty(account.get("id")),
                name: js_string_or_empty(account.get("email")),
                via: Some(Via::Account),
                device: device.clone(),
            },
            Identity::Key { key, .. } => Actor {
                kind: key.kind.actor(),
                id: key.id.clone(),
                name: key.name.clone(),
                via: Some(Via::Key),
                device: None,
            },
        }
    }

    /// What was said of the credential's owner. `None`: nothing, and they may do
    /// everything.
    pub fn rules(&self) -> Option<Rules> {
        match self {
            Identity::Token { .. } => None,
            Identity::Account { account, .. } => account.get("access").and_then(Rules::read),
            Identity::Key { key, .. } => key.access.clone(),
        }
    }

    /// Whether nothing but memory says that this is still the caller's folder,
    /// so that nothing may be changed in it.
    pub fn is_remembered(&self) -> bool {
        matches!(self, Identity::Account { remembered: true, .. } | Identity::Key { remembered: true, .. })
    }
}

/// Whether `c` ends a line for a JavaScript regex: what `.` will not match.
fn is_js_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `bearerToken(request)` (http.md §5.1): the first `Authorization` header, read
/// as latin1, matched against `/^bearer\s+(.*)$/i` with the JS `\s` set, the rest
/// JS-trimmed; `""` when there is none.
pub(super) fn bearer_token(headers: &HeaderMap) -> String {
    headers::first(headers, "authorization").map(|value| bearer_of(&value)).unwrap_or_default()
}

/// The regex itself, on a header value already decoded. `\s+` is greedy, and
/// `.*` cannot cross a line terminator, so the whole rest after the longest run
/// of whitespace must be free of them or there is no match. The six letters are
/// matched without regard to ASCII case; no latin1 character folds to them.
fn bearer_of(value: &str) -> String {
    let Some(scheme) = value.get(..6) else { return String::new() };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return String::new();
    }
    let rest = &value[6..];
    let captured = rest.trim_start_matches(js::is_js_whitespace);
    if captured.len() == rest.len() || captured.contains(is_js_line_terminator) {
        return String::new();
    }
    js_trim(captured).to_string()
}

/// `identify(credential)` (http.md §5.2): `None` for an empty or unknown
/// credential; the static token before a file is touched; then the keys for what
/// can only be one, and the session lookup for anything else. Both may open and
/// watch a new folder (`Vaults::vault_for`).
/// `Err` when that file cannot be read (a 500 through the outer catch),
/// or the drive under the caller's own folder does not answer when it has to be
/// looked at (the 503 of a folder that is not there).
///
/// Asked again while a request is open (http.md §5.2): by the change stream and
/// the bundle now and then, and by a change just before it is made.
pub(super) async fn identify(state: &Arc<ServerState>, credential: &str) -> Result<Option<Identity>, ApiError> {
    if credential.is_empty() {
        return Ok(None);
    }
    if tokens_match(credential, &state.token) {
        let mut context = Arc::clone(state.vaults.primary());
        if context.is_unresolved() {
            refuse_a_silent_drive(state.vaults.answers(context.root()).await)?;
            context = on_disk(state, move |vaults| vaults.settled(&context)).await?;
        }
        return Ok(Some(Identity::Token { context }));
    }
    if let Some(key) = state.keys.find(credential).await.map_err(keys_unread)? {
        let folder = key.vault.as_deref().map(path_text).unwrap_or_default();
        let Reached { context, remembered } = reach(state, folder).await?;
        return Ok(Some(Identity::Key { key, context, remembered }));
    }
    // With accounts off Node looks the credential up in an empty store, which
    // never matches; answering that here leaves the cache alone.
    if state.accounts_file.is_none() {
        return Ok(None);
    }
    let store = state.accounts.store().await.map_err(internal)?;
    let Some((account, session)) = accounts::signed_in_with(&store, credential, now_ms()) else { return Ok(None) };
    let folder = match account.get("vault") {
        Some(Value::String(folder)) => folder.clone(),
        // `resolve(account.vault)` throws on anything but a string.
        other => return Err(ApiError::Internal(not_a_string("paths[0]", other))),
    };
    let device = accounts::short_text(&js_string_or_empty(session.get("device")), accounts::DEVICE_CHARS);
    let (account, device) = (account.clone(), (!device.is_empty()).then_some(device));
    let Reached { context, remembered } = reach(state, folder).await?;
    Ok(Some(Identity::Account { account, device, context, remembered }))
}

/// The folder of notes an account or a key names.
async fn reach(state: &Arc<ServerState>, folder: String) -> Result<Reached, ApiError> {
    if state.models.lie_in(&folder) {
        return Err(VaultError::Unreachable(HOLDS_KEYS.to_string()).into());
    }
    if let Some(reached) = state.vaults.at_hand(&folder) {
        return Ok(reached);
    }
    refuse_a_silent_drive(state.vaults.answers_to(&folder).await)?;
    on_disk(state, move |vaults| vaults.reach(&folder)).await
}

/// The 503 of a vault folder that is not there, for one whose drive has not
/// answered ([`Vaults::answers`]).
pub(super) fn refuse_a_silent_drive(answered: bool) -> Result<(), ApiError> {
    if answered { Ok(()) } else { Err(VaultError::Unreachable(ROOT_MISSING.to_string()).into()) }
}

fn internal(error: AccountsError) -> ApiError {
    ApiError::Internal(error.message)
}

/// For whoever depends on a keys file that cannot be read.
pub(super) fn keys_unread(error: AccountsError) -> ApiError {
    ApiError::KeysUnread(error.message)
}

/// Asks the registry on a blocking thread: it may have to look at the folders,
/// and a drive that has stopped answering must not hold up everybody else.
async fn on_disk<T: Send + 'static>(
    state: &Arc<ServerState>,
    ask: impl FnOnce(&Vaults) -> T + Send + 'static,
) -> Result<T, ApiError> {
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || ask(&state.vaults))
        .await
        .map_err(|error| ApiError::Internal(format!("the vault's folder could not be looked at: {error}")))
}

/// Node's message for `path.resolve` or `.split` called on something that is
/// not a string. It only ever reaches stderr.
fn not_a_string(what: &str, value: Option<&Value>) -> String {
    let received = match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(other) => format!("type {}", json_type(other)),
    };
    format!("The \"{what}\" argument must be of type string. Received {received}")
}

fn json_type(value: &Value) -> &'static str {
    match value {
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) | Value::Object(_) | Value::Null => "object",
    }
}

/// `text.split(/[\\/]/).pop() || 'vault'`: the last segment of a path written
/// with either separator, or `vault` when that is empty. How the sign-in, `me`
/// and `GET /api/vault` answers name a vault.
pub(super) fn last_segment(text: &str) -> String {
    match text.rsplit(['/', '\\']).next() {
        Some(segment) if !segment.is_empty() => segment.to_string(),
        _ => "vault".to_string(),
    }
}

/// `GET /api/auth/me` (http.md §6.4).
pub(super) fn me(identity: &Identity) -> Response<ResponseBody> {
    let (signed_in, email) = match identity {
        Identity::Token { .. } | Identity::Key { .. } => (false, "null".to_string()),
        Identity::Account { account, .. } => match account.get("email") {
            None | Some(Value::Null) => (true, "null".to_string()),
            Some(email) => (true, js::stringify(email)),
        },
    };
    let vault = last_segment(&path_text(identity.context().store().root()));
    send_json(200, format!("{{\"signedIn\":{signed_in},\"email\":{email},\"vault\":{}}}", quote(&vault)), &[])
}

/// `POST /api/auth/login` (http.md §6.2). Errors that escape go to the
/// `handleAuth` catch (§2.3 layer 2), which answers 500 whatever they are.
pub(super) async fn login<B>(
    state: &ServerState,
    request_headers: &HeaderMap,
    body: B,
    peer: Option<SocketAddr>,
) -> Result<Response<ResponseBody>, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    // 1. No accounts: the body is not read.
    let Some(file) = state.accounts_file.as_deref() else {
        return Ok(send_error(404, "This server has no accounts. It is reached with an access token."));
    };

    // 2. The body, 4 KiB at most.
    let raw = match read_body(body, LOGIN_BODY_BYTES).await {
        Ok(raw) => raw,
        Err(BodyError::TooLarge) => {
            return Ok(ApiError::TooLarge("That sign-in request is too large.").to_response());
        }
        Err(BodyError::Failed(_)) => return Ok(send_error(400, "The request body is not valid JSON.")),
    };

    // 3. and 4. Strict JSON, and an object.
    let Some(body) = parse_object(&raw) else {
        return Ok(send_error(400, "The request body is not valid JSON."));
    };
    let Some(body) = body else {
        return Ok(send_error(400, "The request body must be a JSON object with an email and a password."));
    };

    // 5. The fields, coerced as Node coerces them.
    let email = js_trim(&js_string_or_empty(body.get("email"))).to_string();
    let password = js_string_or_empty(body.get("password"));

    // 6. and 7. The limit check and the count, under one lock.
    let email_key = accounts::limiter_key(&email);
    let address = address_key(peer);
    if let Err(wait) = state.sign_in.admit(&email_key, &address, now_ms()) {
        let seconds = ceil_seconds(wait);
        return Ok(send_json(
            429,
            error_body(&format!("Too many attempts. Try again in {seconds}s.")),
            &[("retry-after", seconds.to_string())],
        ));
    }

    // 8. and 9. The store, then scrypt, even for an unknown address.
    let store = state.accounts.store().await.map_err(|error| ApiError::Internal(error.message))?;
    let refused = || send_error(401, "That email and password do not match an account.");
    let Some(account) = accounts::verify_login(&store.accounts, &email, &password).await else {
        return Ok(refused());
    };

    // 10. A success clears both keys.
    state.sign_in.succeed(&email_key, &address);

    // 11. and 12. The device label (the header wins, even empty), and the session.
    let device = match headers::joined(request_headers, "x-spacelink-device") {
        Some(header) => header,
        None => match body.get("device") {
            None | Some(Value::Null) => accounts::DEFAULT_DEVICE.to_string(),
            Some(device) => js::js_string(device),
        },
    };
    let session = accounts::create_session(file, &account, &device, now_ms())
        .await
        .map_err(|error| ApiError::Internal(error.message))?;
    state.accounts.forget();
    // The password was changed, or the account removed, while it was being
    // checked: it does not match an account any more.
    let Some(session) = session else { return Ok(refused()) };

    // 13. The vault is named from the raw string, after the session was written.
    let vault = match account.get("vault") {
        Some(Value::String(folder)) => last_segment(folder),
        // `account.vault.split(…)` throws on anything but a string.
        None => return Err(ApiError::Internal("Cannot read properties of undefined (reading 'split')".into())),
        Some(Value::Null) => return Err(ApiError::Internal("Cannot read properties of null (reading 'split')".into())),
        Some(_) => return Err(ApiError::Internal("account.vault.split is not a function".into())),
    };
    let email = match account.get("email") {
        // `JSON.stringify` leaves out a key whose value is undefined.
        None => String::new(),
        Some(email) => format!(",\"email\":{}", js::stringify(email)),
    };
    Ok(send_json(200, format!("{{\"token\":{}{email},\"vault\":{}}}", quote(&session.token), quote(&vault)), &[]))
}

/// `POST /api/auth/logout` (http.md §6.3): always `{"ok":true}`. Only a live,
/// unambiguously owned session causes a write.
pub(super) async fn logout(
    state: &ServerState,
    request_headers: &HeaderMap,
) -> Result<Response<ResponseBody>, ApiError> {
    let presented = bearer_token(request_headers);
    if let Some(file) = state.accounts_file.as_deref()
        && !presented.is_empty()
    {
        let store = state.accounts.store().await.map_err(|error| ApiError::Internal(error.message))?;
        if accounts::account_for_session(&store, &presented, now_ms()).is_some() {
            accounts::revoke_session(file, &presented).await.map_err(|error| ApiError::Internal(error.message))?;
            state.accounts.forget();
        }
    }
    Ok(send_json(200, "{\"ok\":true}".to_string(), &[]))
}

/// `JSON.parse(raw.toString('utf8') || '{}')`, then the object check: `None`
/// when the text is not JSON, `Some(None)` when it is JSON but not an object
/// (`null` and arrays included), `Some(Some(object))` otherwise. Invalid UTF-8
/// becomes U+FFFD and lone surrogates parse, as in Node.
pub(super) fn parse_object(raw: &[u8]) -> Option<Option<serde_json::Map<String, Value>>> {
    let text = String::from_utf8_lossy(raw);
    let text = if text.is_empty() { "{}" } else { &text };
    match js::parse_json(text) {
        Err(_) => None,
        Ok(Value::Object(object)) => Some(Some(object)),
        Ok(_) => Some(None),
    }
}

/// `Math.ceil(wait / 1000)` for a positive number of milliseconds.
fn ceil_seconds(wait: i64) -> i64 {
    (wait + 999).div_euclid(1000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::header::HeaderValue;

    fn bearer(raw: &[u8]) -> String {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_bytes(raw).unwrap());
        bearer_token(&headers)
    }

    #[test]
    fn bearer_parsing_follows_the_node_regex() {
        assert_eq!(bearer(b"Bearer abc"), "abc");
        assert_eq!(bearer(b"bearer abc"), "abc");
        assert_eq!(bearer(b"BEARER\tabc"), "abc");
        assert_eq!(bearer(b"BeArEr    abc   "), "abc");
        // A space is required after the scheme.
        assert_eq!(bearer(b"Bearerabc"), "");
        assert_eq!(bearer(b"Bearer"), "");
        assert_eq!(bearer(b"Bearer "), "");
        assert_eq!(bearer(b"Basic abc"), "");
        assert_eq!(bearer(b"Token abc"), "");
        // A raw 0xA0 byte is NBSP in latin1: whitespace, matched and trimmed.
        assert_eq!(bearer(b"Bearer\xa0abc\xa0"), "abc");
        // Inner spaces stay; only the ends are trimmed.
        assert_eq!(bearer(b"Bearer a b"), "a b");
        // UTF-8 in a header is read byte by byte, so it never equals the token's text.
        assert_eq!(bearer("Bearer é".as_bytes()), "\u{c3}\u{a9}");
        assert_eq!(bearer_token(&HeaderMap::new()), "");
    }

    #[test]
    fn bearer_regex_details() {
        assert_eq!(bearer_of("Bearer \u{feff}abc\u{2028}"), "");
        assert_eq!(bearer_of("Bearer\u{2028}abc"), "abc");
        assert_eq!(bearer_of("Bearer \u{85}abc"), "\u{85}abc");
        assert_eq!(bearer_of("Bearer abc\u{85}"), "abc\u{85}");
        assert_eq!(bearer_of("Bearer\u{3000}abc\u{feff}"), "abc");
        assert_eq!(bearer_of("Bearer a\nb"), "");
        assert_eq!(bearer_of("Beare"), "");
        assert_eq!(bearer_of(""), "");
    }

    #[test]
    fn only_the_first_authorization_header_counts() {
        let mut headers = HeaderMap::new();
        headers.append("authorization", HeaderValue::from_static("Basic x"));
        headers.append("authorization", HeaderValue::from_static("Bearer abc"));
        assert_eq!(bearer_token(&headers), "");
    }

    #[test]
    fn vaults_are_named_by_their_last_segment() {
        assert_eq!(last_segment("/home/me/Notes"), "Notes");
        assert_eq!(last_segment("C:\\Users\\me\\Notes"), "Notes");
        assert_eq!(last_segment("/x/Notes/"), "vault");
        assert_eq!(last_segment(""), "vault");
        assert_eq!(last_segment("Notes"), "Notes");
        assert_eq!(last_segment("/"), "vault");
    }

    #[test]
    fn bodies_parse_like_json_parse() {
        assert_eq!(parse_object(b""), Some(Some(serde_json::Map::new())));
        assert_eq!(parse_object(b"  "), None);
        assert_eq!(parse_object(b"\xef\xbb\xbf{}"), None);
        assert_eq!(parse_object(b"null"), Some(None));
        assert_eq!(parse_object(b"[]"), Some(None));
        assert_eq!(parse_object(b"\"x\""), Some(None));
        assert_eq!(parse_object(b"{"), None);
        let lone = parse_object(br#"{"password":"\ud800x"}"#).unwrap().unwrap();
        assert_eq!(lone["password"], "\u{fffd}x");
        let invalid_utf8 = parse_object(b"{\"email\":\"\xff\"}").unwrap().unwrap();
        assert_eq!(invalid_utf8["email"], "\u{fffd}");
    }

    #[test]
    fn waits_round_up_to_whole_seconds() {
        assert_eq!(ceil_seconds(1), 1);
        assert_eq!(ceil_seconds(1000), 1);
        assert_eq!(ceil_seconds(1001), 2);
        assert_eq!(ceil_seconds(899_999), 900);
    }

    #[test]
    fn a_vault_that_is_not_a_string_is_named_in_the_log() {
        assert_eq!(
            not_a_string("paths[0]", Some(&serde_json::json!(5))),
            "The \"paths[0]\" argument must be of type string. Received type number"
        );
        assert!(not_a_string("paths[0]", None).ends_with("Received undefined"));
    }
}
