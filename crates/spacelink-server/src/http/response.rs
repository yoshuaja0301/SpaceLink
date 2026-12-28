//! The response machinery shared by every route: `sendJson`, CORS, the error
//! mapping and the content-type table (http.md §2, §3, §7.4).

use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Full};
use hyper::Response;
use hyper::body::{Body, Frame, SizeHint};
use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use tokio::sync::mpsc;

use super::{BoxError, ResponseBody};
use crate::common::VaultError;

/// The CORS headers' fixed values (http.md §3).
pub(super) const ALLOW_HEADERS: &str = "authorization, content-type, if-match, x-spacelink-client, \
     x-spacelink-device, x-spacelink-actor, x-spacelink-actor-name, x-spacelink-session, x-spacelink-undo, \
     x-spacelink-restore, x-spacelink-proposal, x-spacelink-why, x-spacelink-task";
pub(super) const ALLOW_METHODS: &str = "GET, PUT, POST, DELETE, OPTIONS";
pub(super) const EXPOSE_HEADERS: &str = "etag, x-spacelink-mtime, retry-after";
pub(super) const MAX_AGE: &str = "600";

/// The generic 500 sentence (http.md §2.3).
pub(super) const SOMETHING_WENT_WRONG: &str = "Something went wrong.";

/// A whole body held in memory.
pub(super) fn full(bytes: impl Into<Bytes>) -> ResponseBody {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed()
}

/// No body at all.
pub(super) fn empty() -> ResponseBody {
    Empty::new().map_err(|never| match never {}).boxed()
}

/// A body fed by a task through a bounded channel: the bundle and the change
/// stream. The channel is the back-pressure: the task waits while the client
/// is slow, and learns the client is gone when hyper drops this body (the
/// sender's `send` then fails and `closed()` resolves). The body ends cleanly
/// when every sender is dropped; an `Err` item makes hyper abort the
/// connection with no terminating chunk.
pub(super) struct ChannelBody {
    receiver: mpsc::Receiver<Result<Bytes, BoxError>>,
}

impl ChannelBody {
    pub(super) fn new(receiver: mpsc::Receiver<Result<Bytes, BoxError>>) -> Self {
        ChannelBody { receiver }
    }
}

impl Body for ChannelBody {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        self.receiver.poll_recv(cx).map(|item| item.map(|result| result.map(Frame::data)))
    }

    fn size_hint(&self) -> SizeHint {
        // Unknown, so hyper sends the body chunked, as Node does for both.
        SizeHint::default()
    }
}

/// A response with the given status, headers (in order) and body.
pub(super) fn respond(status: u16, headers: &[(&str, String)], body: ResponseBody) -> Response<ResponseBody> {
    let mut response = Response::new(body);
    *response.status_mut() = hyper::StatusCode::from_u16(status).unwrap_or(hyper::StatusCode::INTERNAL_SERVER_ERROR);
    let map = response.headers_mut();
    for (name, value) in headers {
        set_header(map, name, value);
    }
    response
}

/// Sets one header, replacing any earlier value. A value that is not a legal
/// header value (only possible for text that came from the client or a file
/// name) is left out rather than failing the response.
pub(super) fn set_header(map: &mut HeaderMap, name: &str, value: &str) {
    if let (Ok(name), Ok(value)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
        map.insert(name, value);
    }
}

/// `sendJson(response, status, body, headers)` (http.md §2.1): `body` is the
/// compact JSON text; `content-type`, `content-length` and `cache-control:
/// no-store`, then `extra` (which replaces any of those it names). The CORS
/// headers are added by the router to every response, this one included.
pub(super) fn send_json(status: u16, body: String, extra: &[(&str, String)]) -> Response<ResponseBody> {
    let mut headers: Vec<(&str, String)> = vec![
        ("content-type", "application/json; charset=utf-8".to_string()),
        ("content-length", body.len().to_string()),
        ("cache-control", "no-store".to_string()),
    ];
    headers.extend(extra.iter().cloned());
    respond(status, &headers, full(body))
}

/// `{"error": message}` as compact JSON.
pub(super) fn error_body(message: &str) -> String {
    format!("{{\"error\":{}}}", serde_json::to_string(message).expect("a string always serialises"))
}

/// `sendJson(response, status, {error: message})`.
pub(super) fn send_error(status: u16, message: &str) -> Response<ResponseBody> {
    send_json(status, error_body(message), &[])
}

/// A string as a JSON string literal, escaped as `JSON.stringify` escapes it.
pub(super) fn quote(text: &str) -> String {
    serde_json::to_string(text).expect("a string always serialises")
}

/// What is told to whoever depends on a keys file that cannot be read.
const KEYS_UNREAD: &str =
    "The keys and rules of this server could not be read. Whoever looks after it can see why with --list-keys.";

/// An error raised inside `handleApi` (http.md §2.3, layer 1).
#[derive(Debug)]
pub(super) enum ApiError {
    /// The vault store's refusals, and its accidents (`VaultError::Internal`).
    Vault(VaultError),
    /// A change whose device was signed out while its body was arriving: 401.
    Unauthorized(&'static str),
    /// A body over its limit: 413 with the route's message and `connection: close`.
    TooLarge(&'static str),
    /// The keys file cannot be read: 500 [`KEYS_UNREAD`]. Why names the file, so
    /// it is for stderr only.
    KeysUnread(String),
    /// Anything else: 500 ‹Something went wrong.›, the message to stderr only.
    Internal(String),
}

impl From<VaultError> for ApiError {
    fn from(error: VaultError) -> Self {
        ApiError::Vault(error)
    }
}

impl ApiError {
    /// Whether Node would find a numeric `status` on this error.
    pub(super) fn is_deliberate(&self) -> bool {
        match self {
            ApiError::Vault(error) => error.is_deliberate(),
            ApiError::Unauthorized(_) | ApiError::TooLarge(_) => true,
            ApiError::KeysUnread(_) | ApiError::Internal(_) => false,
        }
    }

    pub(super) fn message(&self) -> &str {
        match self {
            ApiError::Vault(error) => error.message(),
            ApiError::Unauthorized(message) | ApiError::TooLarge(message) => message,
            ApiError::KeysUnread(message) | ApiError::Internal(message) => message,
        }
    }

    /// The answer `handleApi`'s catch gives (IX:816-820): the error's own status
    /// and sentence when deliberate, 500 otherwise; `currentHash` on a 409;
    /// `connection: close` only on a 413 (`tornDown`).
    pub(super) fn to_response(&self) -> Response<ResponseBody> {
        match self {
            ApiError::Vault(error) => send_json(error.status(), error.body_json(), &[]),
            ApiError::Unauthorized(message) => send_error(401, message),
            ApiError::TooLarge(message) => send_json(413, error_body(message), &[("connection", "close".to_string())]),
            ApiError::KeysUnread(_) => send_error(500, KEYS_UNREAD),
            ApiError::Internal(_) => send_error(500, SOMETHING_WENT_WRONG),
        }
    }
}

/// The six CORS headers for a request that sent `Origin` (any value, verbatim).
pub(super) fn cors_headers(origin: &HeaderValue) -> HeaderMap {
    let mut map = HeaderMap::new();
    // Node reads a header's bytes as latin1 and writes a header's characters
    // as UTF-8, so an origin byte above 0x7F comes back as two bytes. Echoed
    // the same way, a client comparing the two sees what it sees from Node.
    let echoed: String = origin.as_bytes().iter().map(|&byte| char::from(byte)).collect();
    let echoed = HeaderValue::from_bytes(echoed.as_bytes()).unwrap_or_else(|_| origin.clone());
    map.insert("access-control-allow-origin", echoed);
    map.insert("vary", HeaderValue::from_static("Origin"));
    map.insert("access-control-allow-headers", HeaderValue::from_static(ALLOW_HEADERS));
    map.insert("access-control-allow-methods", HeaderValue::from_static(ALLOW_METHODS));
    map.insert("access-control-expose-headers", HeaderValue::from_static(EXPOSE_HEADERS));
    map.insert("access-control-max-age", HeaderValue::from_static(MAX_AGE));
    map
}

/// `CONTENT_TYPES[ext]` (http.md §7.4), `ext` already lowercased and with its
/// dot (`.md`); `application/octet-stream` for anything else.
pub(super) fn content_type_for(ext: &str) -> &'static str {
    match ext {
        ".html" => "text/html; charset=utf-8",
        ".js" | ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" | ".map" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".ico" => "image/x-icon",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".webmanifest" => "application/manifest+json",
        ".md" => "text/markdown; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Node's `path.extname(p)` (http.md §6.8): `.md` for `a.md`, `""` for
/// `.bashrc`, `.` for `a.`, `.gz` for `a.tar.gz`. On the raw query value.
///
/// A line-for-line port of Node's posix `extname`, so trailing slashes, `..`
/// and leading dots come out exactly as they do there. It works on bytes; the
/// two characters it looks for are ASCII, so the slice always falls on
/// character boundaries.
pub(super) fn extname(path: &str) -> &str {
    let bytes = path.as_bytes();
    let mut start_dot: Option<usize> = None;
    let mut start_part = 0;
    let mut end: Option<usize> = None;
    let mut matched_slash = true;
    // 0: no character seen before the last dot; 1: a dot; -1: anything else.
    let mut pre_dot_state = 0;
    for i in (0..bytes.len()).rev() {
        let code = bytes[i];
        if code == b'/' {
            if !matched_slash {
                start_part = i + 1;
                break;
            }
            continue;
        }
        if end.is_none() {
            matched_slash = false;
            end = Some(i + 1);
        }
        if code == b'.' {
            if start_dot.is_none() {
                start_dot = Some(i);
            } else if pre_dot_state != 1 {
                pre_dot_state = 1;
            }
        } else if start_dot.is_some() {
            pre_dot_state = -1;
        }
    }
    let (Some(start_dot), Some(end)) = (start_dot, end) else { return "" };
    if pre_dot_state == 0 || (pre_dot_state == 1 && start_dot == end - 1 && start_dot == start_part + 1) {
        return "";
    }
    &path[start_dot..end]
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[test]
    fn extname_matches_node() {
        // Expected values are what Node's path.posix.extname returns.
        let cases = [
            ("a.md", ".md"),
            (".bashrc", ""),
            ("a.", "."),
            ("a.tar.gz", ".gz"),
            ("", ""),
            (".", ""),
            ("..", ""),
            ("...", "."),
            ("a..", "."),
            ("..md", ".md"),
            ("Notes/a.md", ".md"),
            ("Notes.d/readme", ""),
            ("Notes/.hidden", ""),
            ("a.md/", ".md"),
            ("a.md//", ".md"),
            ("/", ""),
            ("dir/..", ""),
            ("dir/.x.y", ".y"),
            ("Ünïcödé.PNG", ".PNG"),
            ("a\\b.js", ".js"),
        ];
        for (input, expected) in cases {
            assert_eq!(extname(input), expected, "extname({input:?})");
        }
    }

    #[test]
    fn content_types_are_looked_up_lowercased() {
        assert_eq!(content_type_for(&extname("photo.PNG").to_lowercase()), "image/png");
        assert_eq!(content_type_for(""), "application/octet-stream");
        assert_eq!(content_type_for("."), "application/octet-stream");
        assert_eq!(content_type_for(".md"), "text/markdown; charset=utf-8");
    }

    #[tokio::test]
    async fn send_json_sets_the_three_headers_and_extra_ones_replace_them() {
        let response = send_json(200, "{\"a\":\"é\"}".to_string(), &[("etag", "\"h\"".to_string())]);
        assert_eq!(response.status(), 200);
        let headers = response.headers();
        assert_eq!(headers["content-type"], "application/json; charset=utf-8");
        // The length is of the UTF-8 bytes (10), not the characters (9).
        assert_eq!(headers["content-length"], "10");
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(headers["etag"], "\"h\"");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], "{\"a\":\"é\"}".as_bytes());

        let replaced = send_json(200, "{}".into(), &[("cache-control", "private".to_string())]);
        assert_eq!(replaced.headers()["cache-control"], "private");
        assert_eq!(replaced.headers().get_all("cache-control").iter().count(), 1);
    }

    #[test]
    fn errors_map_to_node_statuses_and_bodies() {
        let too_large = ApiError::TooLarge("That file is too large to sync.");
        let response = too_large.to_response();
        assert_eq!(response.status(), 413);
        assert_eq!(response.headers()["connection"], "close");

        let conflict = ApiError::Vault(VaultError::Conflict {
            message: "That file already exists.".into(),
            current_hash: "ab".into(),
        });
        let response = conflict.to_response();
        assert_eq!(response.status(), 409);
        assert!(response.headers().get("connection").is_none());

        let accident = ApiError::Vault(VaultError::Internal("EACCES: /home/me/Notes".into()));
        assert!(!accident.is_deliberate());
        assert_eq!(accident.to_response().status(), 500);
        assert_eq!(error_body(SOMETHING_WENT_WRONG), r#"{"error":"Something went wrong."}"#);
        assert_eq!(error_body("\"a\nb\" is not in the vault."), r#"{"error":"\"a\nb\" is not in the vault."}"#);
    }

    #[test]
    fn cors_reflects_the_origin_verbatim() {
        let origin = HeaderValue::from_static("null");
        let map = cors_headers(&origin);
        assert_eq!(map.len(), 6);
        assert_eq!(map["access-control-allow-origin"], "null");
        assert_eq!(map["vary"], "Origin");
        // A byte above 0x7F is read as latin1 and written as UTF-8, as Node does.
        let origin = HeaderValue::from_bytes(b"http://\xc3\xa9.x").unwrap();
        assert_eq!(cors_headers(&origin)["access-control-allow-origin"].as_bytes(), b"http://\xc3\x83\xc2\xa9.x");
        assert_eq!(map["access-control-allow-headers"], ALLOW_HEADERS);
        assert_eq!(map["access-control-allow-methods"], ALLOW_METHODS);
        assert_eq!(map["access-control-expose-headers"], EXPOSE_HEADERS);
        assert_eq!(map["access-control-max-age"], "600");
        assert!(map.get("access-control-allow-credentials").is_none());
    }
}
