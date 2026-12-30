//! The routing order (http.md §4), in exactly Node's order, and the three
//! catch layers of §2.3.

use std::net::SocketAddr;
use std::sync::Arc;

use bytes::Bytes;
use hyper::{Method, Request, Response};
use url::Url;

use super::api::{ApiOutcome, ApiRequest, NO_CREDENTIAL, handle_api};
use super::auth::{self, bearer_token, identify};
use super::body::lend;
use super::caller::Opened;
use super::response::{ApiError, SOMETHING_WENT_WRONG, cors_headers, empty, respond, send_error};
use super::server::ConnectionHints;
use super::{BoxError, ResponseBody, events, headers, statics};
use crate::common::ServerState;
use crate::common::js::js_trim;

/// Every request. Never fails: an error anywhere becomes the 500 of http.md
/// §2.3, logged on stderr. Generic over the request body so tests can call it
/// without a socket.
///
/// The order (http.md §4): target to pathname and query; CORS headers when
/// `Origin` was sent; OPTIONS; static files outside `/api/`; `/api/health`;
/// sign-in and sign-out; the credential; identify (401); `GET /api/auth/me`;
/// the vault API; the 404 fallback.
pub async fn handle<B>(
    state: &Arc<ServerState>,
    request: Request<B>,
    peer: Option<SocketAddr>,
) -> Response<ResponseBody>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let raw_target = request.uri().to_string();
    let method = request.method().clone();
    let cors = headers::joined_raw(request.headers(), "origin").map(|origin| cors_headers(&origin));
    let hints = request.extensions().get::<ConnectionHints>().cloned();
    let (parts, body) = request.into_parts();
    let (body, unread) = lend(body);
    let request = Request::from_parts(parts, body);
    let mut response = match route(state, request, peer).await {
        Ok(response) => response,
        // `handle`'s catch (layer 3): the target as it came, without what is asked. The
        // change stream has its token there, and a log is read by others.
        Err(message) => {
            let address = raw_target.split('?').next().unwrap_or_default();
            eprintln!("SpaceLink: {} {address} failed ({message}).", method.as_str());
            send_error(500, SOMETHING_WENT_WRONG)
        }
    };
    // A client that is still sending when the connection closes never sees the
    // answer: a browser sends all of a save first, and would take a refused key
    // for being offline. So the connection has to know of every body that no
    // route has read to its end, whatever the reason.
    if !unread.came_whole().await
        && let Some(hints) = &hints
    {
        hints.body_abandoned();
    }
    // The CORS headers go on every response when `Origin` was sent: static
    // files, 401s, 404s, 500s, the stream and the 204 alike. Node sets them
    // before the response writes its own, so they come first on the wire too,
    // and a header the response sets itself wins over one of these.
    if let Some(mut cors) = cors {
        cors.extend(std::mem::take(response.headers_mut()));
        *response.headers_mut() = cors;
    }
    response
}

/// `route(request, response)`. `Err` is an error that reached `handle`'s catch.
async fn route<B>(
    state: &Arc<ServerState>,
    request: Request<B>,
    peer: Option<SocketAddr>,
) -> Result<Response<ResponseBody>, String>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let (parts, body) = request.into_parts();
    let hints = parts.extensions.get::<ConnectionHints>().cloned();
    let target = parse_target(&parts.uri.to_string());
    let method = &parts.method;

    if method == Method::OPTIONS {
        return Ok(respond(204, &[], empty()));
    }

    if !target.pathname.starts_with("/api/") {
        // What is posted here (a share sheet does, where the app's own worker did
        // not catch it) is not looked at.
        return Ok(statics::serve_static(&state.dist_dir, &target.pathname).await);
    }

    if target.pathname == "/api/health" {
        return Ok(super::response::send_json(200, "{\"ok\":true,\"service\":\"spacelink\"}".into(), &[]));
    }

    // Sign-in and sign-out come before the door: they are how a key is got and
    // given back. Their catch (layer 2) answers 500 to anything that escapes.
    let layer_two = |answer: Result<Response<ResponseBody>, ApiError>| match answer {
        Ok(response) => response,
        Err(error) => {
            eprintln!("SpaceLink: {} {} failed ({}).", method.as_str(), target.pathname, error.message());
            send_error(500, SOMETHING_WENT_WRONG)
        }
    };
    if target.pathname == "/api/auth/login" && method == Method::POST {
        return Ok(layer_two(auth::login(state, &parts.headers, body, peer).await));
    }
    if target.pathname == "/api/auth/logout" && method == Method::POST {
        return Ok(layer_two(auth::logout(state, &parts.headers).await));
    }

    // The change stream, and only it, may carry the credential in its query,
    // because EventSource cannot send a header. When the key is there at all,
    // the header is not looked at.
    let credential = match target.pathname.as_str() {
        "/api/events" if target.has("token") => js_trim(target.get("token").unwrap_or("")).to_string(),
        _ => bearer_token(&parts.headers),
    };

    // Outside handleApi's catch: an unreadable accounts file lands in layer 3.
    let identity = match identify(state, &credential).await {
        Ok(Some(identity)) => identity,
        Ok(None) => return Ok(send_error(401, NO_CREDENTIAL)),
        Err(error) if error.is_deliberate() => return Ok(error.to_response()),
        Err(error @ ApiError::KeysUnread(_)) => {
            eprintln!("SpaceLink: {} {} failed ({}).", method.as_str(), target.pathname, error.message());
            return Ok(error.to_response());
        }
        Err(error) => return Err(error.message().to_string()),
    };

    if target.pathname == "/api/auth/me" && method == Method::GET {
        return Ok(auth::me(&identity));
    }

    let context = identity.context();
    let gone = hints.as_ref().map(|hints| hints.gone.clone()).unwrap_or_default();
    let request = ApiRequest {
        method,
        target: &target,
        headers: &parts.headers,
        state,
        credential: &credential,
        identity: &identity,
        gone: &gone,
    };
    match handle_api(request, body, context).await {
        Ok(ApiOutcome::Response(response)) => Ok(response),
        Ok(ApiOutcome::Events(caller)) => {
            let stop = hints.as_ref().map_or_else(|| state.shutdown.clone(), |hints| hints.stop.clone());
            let (state, context) = (Arc::clone(state), Arc::clone(context));
            Ok(events::open(Opened { state, context, credential, headers: parts.headers, caller }, stop))
        }
        // handleApi's catch (layer 1): a deliberate error answers itself; an
        // accident is a 500, and only stderr hears what it was.
        Err(error) => {
            if !error.is_deliberate() {
                eprintln!("SpaceLink: {} {} failed ({}).", method.as_str(), target.pathname, error.message());
            }
            Ok(error.to_response())
        }
    }
}

/// A request target, parsed the WHATWG way (http.md §4 step 1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Target {
    /// The normalised, still percent-encoded pathname. Routes compare on it.
    pub pathname: String,
    /// The query as `application/x-www-form-urlencoded` pairs, in order.
    pub query: Vec<(String, String)>,
}

impl Target {
    /// `searchParams.get(key)`: the first value for `key`.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    /// `searchParams.has(key)`.
    pub fn has(&self, key: &str) -> bool {
        self.query.iter().any(|(k, _)| k == key)
    }
}

/// `new URL(target starting with '/' ? target : '/', 'http://localhost')`: a
/// leading `//` stays in the path, dot segments are resolved, `\` is `/`, an
/// absolute-form or asterisk target becomes `/`.
pub(super) fn parse_target(raw: &str) -> Target {
    let path = if raw.starts_with('/') { raw } else { "/" };
    // Prefixing the origin, rather than parsing the path against a base, keeps
    // a leading `//` as part of the path instead of reading it as a host.
    match Url::parse(&format!("http://localhost{path}")) {
        Ok(url) => Target {
            pathname: url.path().to_string(),
            query: url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect(),
        },
        // Nothing that starts with `/` fails to parse after that origin; if
        // something ever did, the app shell is the harmless answer.
        Err(_) => Target { pathname: "/".to_string(), query: Vec::new() },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{HistoryOptions, ServerConfig, WatchMode};
    use http_body_util::{BodyExt, Full};
    use std::path::{Path, PathBuf};

    const TOKEN: &str = "a-static-token-that-is-long-enough-to-pass";

    fn state_with(dist: &Path, accounts: Option<PathBuf>) -> Arc<ServerState> {
        ServerState::new(&ServerConfig {
            vault: PathBuf::from("/srv/notes/My Notes"),
            token: TOKEN.into(),
            accounts_file: accounts,
            dist_dir: dist.to_path_buf(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
            keys_file: None,
            device: None,
            history: HistoryOptions::default(),
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        })
    }

    fn state() -> Arc<ServerState> {
        state_with(Path::new("/nowhere/dist"), None)
    }

    fn request(method: &str, target: &str, headers: &[(&str, &str)], body: impl AsRef<[u8]>) -> Request<Full<Bytes>> {
        let mut builder = Request::builder().method(method).uri(target);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        builder.body(Full::new(Bytes::copy_from_slice(body.as_ref()))).unwrap()
    }

    struct Answer {
        status: u16,
        headers: hyper::HeaderMap,
        body: String,
    }

    async fn send(state: &Arc<ServerState>, request: Request<Full<Bytes>>) -> Answer {
        let response = handle(state, request, None).await;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Answer { status, headers, body: String::from_utf8_lossy(&body).into_owned() }
    }

    fn bearer() -> String {
        format!("Bearer {TOKEN}")
    }

    #[test]
    fn targets_parse_the_whatwg_way() {
        let t = parse_target("//api/health");
        assert_eq!(t.pathname, "//api/health");
        assert_eq!(parse_target("/a/../api/files").pathname, "/api/files");
        assert_eq!(parse_target("/a/%2e%2e/api/files").pathname, "/api/files");
        assert_eq!(parse_target("/a/.%2E/api/files").pathname, "/api/files");
        assert_eq!(parse_target("/api\\files").pathname, "/api/files");
        assert_eq!(parse_target("/api/%66iles").pathname, "/api/%66iles");
        assert_eq!(parse_target("/%2F%ZZ").pathname, "/%2F%ZZ");
        assert_eq!(parse_target("/API/files").pathname, "/API/files");
        assert_eq!(parse_target("http://host/api/files").pathname, "/");
        assert_eq!(parse_target("*").pathname, "/");
        assert_eq!(parse_target("").pathname, "/");
        assert_eq!(parse_target("/a\"b").pathname, "/a%22b");
        assert_eq!(parse_target("/x#frag").pathname, "/x");
    }

    #[test]
    fn queries_parse_as_form_data() {
        let t = parse_target("/api/file?path=a+b%2Bc.md&path=second");
        assert_eq!(t.get("path"), Some("a b+c.md"));
        let t = parse_target("/api/file?path=%ZZ%");
        assert_eq!(t.get("path"), Some("%ZZ%"));
        let t = parse_target("/api/file?path=%FF");
        assert_eq!(t.get("path"), Some("\u{fffd}"));
        let t = parse_target("/api/events?token");
        assert!(t.has("token"));
        assert_eq!(t.get("token"), Some(""));
        let t = parse_target("/api/events?a=1&&token=%20x%0A");
        assert_eq!(t.get("token"), Some(" x\n"));
        assert_eq!(t.get("missing"), None);
        let t = parse_target("/api/file?path=Ideas%2FSeed.md");
        assert_eq!(t.get("path"), Some("Ideas/Seed.md"));
    }

    #[tokio::test]
    async fn options_is_204_on_any_path_with_only_the_cors_headers() {
        let state = state();
        let answer = send(&state, request("OPTIONS", "/api/files", &[("origin", "https://app.example")], b"")).await;
        assert_eq!(answer.status, 204);
        assert_eq!(answer.body, "");
        assert!(answer.headers.get("content-type").is_none());
        assert_eq!(answer.headers["access-control-allow-origin"], "https://app.example");
        assert!(answer.headers["access-control-allow-headers"].to_str().unwrap().contains("x-spacelink-device"));
        assert!(answer.headers["access-control-expose-headers"].to_str().unwrap().contains("retry-after"));
        assert_eq!(answer.headers.len(), 6);

        let bare = send(&state, request("OPTIONS", "/anything", &[], b"")).await;
        assert_eq!(bare.status, 204);
        assert!(bare.headers.is_empty());
    }

    #[tokio::test]
    async fn cors_headers_go_on_every_response_when_origin_is_sent() {
        let state = state();
        for (method, target) in [("GET", "/api/health"), ("GET", "/api/files"), ("GET", "/"), ("GET", "/%ZZ")] {
            let answer = send(&state, request(method, target, &[("origin", "null")], b"")).await;
            assert_eq!(answer.headers["access-control-allow-origin"], "null", "{target}");
            assert_eq!(answer.headers["vary"], "Origin");
            // First on the wire, as Node writes them before the response's own.
            assert_eq!(answer.headers.keys().next().unwrap(), "access-control-allow-origin", "{target}");
        }
        let answer = send(&state, request("GET", "/api/health", &[], b"")).await;
        assert!(answer.headers.get("access-control-allow-origin").is_none());
    }

    #[tokio::test]
    async fn health_answers_any_method_without_a_credential() {
        let state = state();
        for method in ["GET", "POST", "HEAD", "DELETE", "PATCH"] {
            let answer = send(&state, request(method, "/api/health", &[], b"")).await;
            assert_eq!(answer.status, 200);
            assert_eq!(answer.body, r#"{"ok":true,"service":"spacelink"}"#);
            assert_eq!(answer.headers["cache-control"], "no-store");
        }
        // A leading `//` is not the API: it is a static path.
        let answer = send(&state, request("GET", "//api/health", &[], b"")).await;
        assert_eq!(answer.status, 404);
        assert!(answer.body.contains("has not been built"));
    }

    #[tokio::test]
    async fn every_credential_failure_is_401() {
        let state = state();
        let refused = r#"{"error":"A valid access token is required."}"#;
        let cases: Vec<(&str, Vec<(&str, String)>)> = vec![
            ("/api/files", vec![]),
            ("/api/files", vec![("authorization", "Bearer wrong".into())]),
            ("/api/files", vec![("authorization", format!("Basic {TOKEN}"))]),
            ("/api/files", vec![("authorization", format!("Bearer{TOKEN}"))]),
            // `?token=` is read on the change stream only.
            ("/api/files?token=TOKEN", vec![]),
            // On the stream, a present `token` key wins over a valid header.
            ("/api/events?token=", vec![("authorization", bearer())]),
            ("/api/events?token", vec![("authorization", bearer())]),
            ("/api/auth/me", vec![]),
            // Other methods on the auth paths fall through to the door.
            ("/api/auth/login", vec![]),
            ("/api/nothing", vec![]),
        ];
        for (target, headers) in cases {
            let target = target.replace("TOKEN", TOKEN);
            let target = target.as_str();
            let headers: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
            let answer = send(&state, request("GET", target, &headers, b"")).await;
            assert_eq!(answer.status, 401, "{target} {headers:?}");
            assert_eq!(answer.body, refused);
        }
    }

    #[tokio::test]
    async fn the_static_token_reaches_me_and_the_fallback() {
        let state = state();
        let auth = bearer();
        let answer = send(&state, request("GET", "/api/auth/me", &[("authorization", &auth)], b"")).await;
        assert_eq!(answer.status, 200);
        assert_eq!(answer.body, r#"{"signedIn":false,"email":null,"vault":"My Notes"}"#);

        // A lower-case scheme and a padded token are the same credential.
        let padded = format!("bearer   {TOKEN} \t");
        let answer = send(&state, request("GET", "/api/auth/me", &[("authorization", &padded)], b"")).await;
        assert_eq!(answer.status, 200);

        for (method, target, expected) in [
            ("HEAD", "/api/files", "No such endpoint: HEAD /api/files"),
            ("GET", "/api/events/", "No such endpoint: GET /api/events/"),
            ("PATCH", "/api/file?path=a.md", "No such endpoint: PATCH /api/file"),
            ("POST", "/api/auth/me", "No such endpoint: POST /api/auth/me"),
            ("GET", "/api/auth/login", "No such endpoint: GET /api/auth/login"),
            ("GET", "/api/%66iles", "No such endpoint: GET /api/%66iles"),
            ("POST", "/api/files", "No such endpoint: POST /api/files"),
        ] {
            let answer = send(&state, request(method, target, &[("authorization", &auth)], b"")).await;
            assert_eq!(answer.status, 404, "{method} {target}");
            assert_eq!(answer.body, format!("{{\"error\":{}}}", serde_json::to_string(expected).unwrap()));
        }
    }

    #[tokio::test]
    async fn sign_in_without_accounts_is_404_and_sign_out_is_always_ok() {
        let state = state();
        let answer = send(&state, request("POST", "/api/auth/login", &[], br#"{"email":"a","password":"b"}"#)).await;
        assert_eq!(answer.status, 404);
        assert_eq!(answer.body, r#"{"error":"This server has no accounts. It is reached with an access token."}"#);
        let answer = send(&state, request("POST", "/api/auth/logout", &[("authorization", "Bearer x")], b"")).await;
        assert_eq!((answer.status, answer.body.as_str()), (200, r#"{"ok":true}"#));
        let auth = bearer();
        let answer = send(&state, request("POST", "/api/auth/logout", &[("authorization", &auth)], b"")).await;
        assert_eq!((answer.status, answer.body.as_str()), (200, r#"{"ok":true}"#));
    }

    #[tokio::test]
    async fn sign_in_refuses_bad_bodies_before_counting_them() {
        let state = state_with(Path::new("/nowhere/dist"), Some(PathBuf::from("/nowhere/accounts.json")));
        let big = vec![b' '; 4097];
        let answer = send(&state, request("POST", "/api/auth/login", &[], big)).await;
        assert_eq!(answer.status, 413);
        assert_eq!(answer.body, r#"{"error":"That sign-in request is too large."}"#);
        assert_eq!(answer.headers["connection"], "close");

        let not_json = r#"{"error":"The request body is not valid JSON."}"#;
        for body in [&b"{"[..], b"  ", b"\xef\xbb\xbf{}", b"{'a':1}"] {
            let answer = send(&state, request("POST", "/api/auth/login", &[], body)).await;
            assert_eq!((answer.status, answer.body.as_str()), (400, not_json), "{body:?}");
        }
        let shape = r#"{"error":"The request body must be a JSON object with an email and a password."}"#;
        for body in [&b"null"[..], b"[]", b"5", b"\"x\""] {
            let answer = send(&state, request("POST", "/api/auth/login", &[], body)).await;
            assert_eq!((answer.status, answer.body.as_str()), (400, shape), "{body:?}");
        }
    }

    #[tokio::test]
    async fn a_note_over_the_limit_is_413_once_its_path_is_one() {
        let state = state();
        let auth = bearer();
        let big = vec![b'x'; super::super::MAX_BODY_BYTES + 1];
        let save = |path: &str| {
            let target = format!("/api/file?path={path}");
            request("PUT", &target, &[("authorization", &auth)], big.clone())
        };
        let answer = send(&state, save("Big.md")).await;
        assert_eq!(answer.status, 413);
        assert_eq!(answer.body, r#"{"error":"That file is too large to sync."}"#);
        assert_eq!(answer.headers["connection"], "close");
        // Whose folder it is comes before what is in the body.
        assert_eq!(send(&state, save("../escape.md")).await.status, 400);
    }

    #[tokio::test]
    async fn rename_bodies_are_checked_before_the_store_is_asked() {
        let state = state();
        let auth = bearer();
        let not_json = r#"{"error":"The request body is not valid JSON."}"#;
        let big = vec![b' '; super::super::MAX_BODY_BYTES + 1];
        for body in [b"{".to_vec(), b"\xef\xbb\xbf{}".to_vec(), big] {
            let answer = send(&state, request("POST", "/api/rename", &[("authorization", &auth)], body)).await;
            assert_eq!((answer.status, answer.body.as_str()), (400, not_json));
            // Node's quirk: even the oversized body gets no `connection: close`.
            assert!(answer.headers.get("connection").is_none());
        }
        let shape = r#"{"error":"The request body must be a JSON object with a from and a to."}"#;
        for body in [&b"null"[..], b"[1]", b"true"] {
            let answer = send(&state, request("POST", "/api/rename", &[("authorization", &auth)], body)).await;
            assert_eq!((answer.status, answer.body.as_str()), (400, shape));
        }
    }

    #[tokio::test]
    async fn the_change_stream_takes_its_token_from_the_query() {
        let state = state();
        let target = format!("/api/events?token=%20{TOKEN}%0A");
        let response = handle(&state, request("GET", &target, &[("authorization", "Bearer wrong")], b""), None).await;
        assert_eq!(response.status(), 200);
        let headers = response.headers().clone();
        assert_eq!(headers["content-type"], "text/event-stream; charset=utf-8");
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(headers["connection"], "keep-alive");
        assert_eq!(headers["x-accel-buffering"], "no");
        let mut body = response.into_body();
        let first = body.frame().await.unwrap().unwrap().into_data().unwrap();
        assert_eq!(&first[..], b": connected\n\n");
        let heartbeat = body.frame().await.unwrap().unwrap().into_data().unwrap();
        assert_eq!(&heartbeat[..], b"event: ping\ndata: {}\n\n");
        assert_eq!(state.vaults.primary().listener_count(), 1);
        state.vaults.end_streams();
        assert!(body.frame().await.is_none());

        // With no `token` key, the header is the credential.
        let auth = bearer();
        let response = handle(&state, request("GET", "/api/events", &[("authorization", &auth)], b""), None).await;
        assert_eq!(response.status(), 200);
    }

    #[tokio::test]
    async fn static_paths_take_any_method_and_no_credential() {
        let dist = tempfile::tempdir().unwrap();
        std::fs::write(dist.path().join("index.html"), "shell").unwrap();
        let state = state_with(dist.path(), None);
        for (method, target) in [("GET", "/"), ("POST", "/"), ("DELETE", "/x"), ("GET", "/api"), ("GET", "/API/files")]
        {
            let answer = send(&state, request(method, target, &[], b"")).await;
            assert_eq!((answer.status, answer.body.as_str()), (200, "shell"), "{method} {target}");
        }
        let answer = send(&state, request("GET", "http://elsewhere/api/files", &[], b"")).await;
        assert_eq!((answer.status, answer.body.as_str()), (200, "shell"));
        let answer = send(&state, request("GET", "/%ZZ", &[], b"")).await;
        assert_eq!(answer.status, 400);
    }

    /// A server on `Primary` with two accounts, and the sessions they are signed
    /// in with.
    #[cfg(unix)]
    async fn with_accounts(home: &Path, folders: [&Path; 2]) -> (Arc<ServerState>, [String; 2]) {
        use crate::accounts;
        let file = home.join("accounts.json");
        let state = ServerState::new(&ServerConfig {
            vault: home.join("Primary"),
            token: TOKEN.into(),
            accounts_file: Some(file.clone()),
            dist_dir: PathBuf::from("/nowhere/dist"),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
            keys_file: None,
            device: None,
            history: HistoryOptions::default(),
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        });
        let mut sessions = Vec::new();
        for (n, folder) in folders.into_iter().enumerate() {
            let email = format!("a{n}@example.com");
            let account = accounts::add_account(&file, &email, "correct horse", folder).await.unwrap();
            let session = accounts::create_session(&file, &account, "a device", crate::common::util::now_ms());
            sessions.push(session.await.unwrap().unwrap().token);
        }
        (state, sessions.try_into().unwrap())
    }

    /// One request for each thing that can be done with a vault, all at once.
    #[cfg(unix)]
    fn ask_everything(state: &Arc<ServerState>, credential: &str) -> Vec<tokio::task::JoinHandle<Answer>> {
        let all = [
            ("GET", "/api/vault", ""),
            ("GET", "/api/files", ""),
            ("GET", "/api/bundle", ""),
            ("GET", "/api/file?path=Home.md", ""),
            ("GET", "/api/file?path=Home.md", ""),
            ("PUT", "/api/file?path=Home.md", "changed"),
            ("DELETE", "/api/file?path=Home.md", ""),
            ("POST", "/api/rename", r#"{"from":"Home.md","to":"Gone.md"}"#),
        ];
        let ask = |(method, target, body): (&str, &str, &str)| {
            let request = request(method, target, &[("authorization", &format!("Bearer {credential}"))], body);
            let state = Arc::clone(state);
            tokio::spawn(async move { send(&state, request).await })
        };
        all.into_iter().map(ask).collect()
    }

    #[cfg(unix)]
    async fn get(state: &Arc<ServerState>, credential: &str, target: &str) -> Answer {
        send(state, request("GET", target, &[("authorization", &format!("Bearer {credential}"))], b"")).await
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn requests_to_a_silent_drive_hold_one_thread_and_are_answered_in_the_end() {
        use crate::feed::tests::DeadDrive;
        use std::time::{Duration, Instant};
        // Whose folder is silent: the access token's, an account's own, and one an
        // account is known by a link to.
        let silent = async |who: &str| {
            let home = tempfile::tempdir().unwrap();
            let (folder, well, link) = (home.path().join("Notes"), home.path().join("Well"), home.path().join("Link"));
            for folder in [&home.path().join("Primary"), &folder, &well] {
                std::fs::create_dir(folder).unwrap();
                std::fs::write(folder.join("Home.md"), "# Home\n").unwrap();
            }
            std::os::unix::fs::symlink(&folder, &link).unwrap();
            let by = if who == "link" { &link } else { &folder };
            let (state, [account, other]) = with_accounts(home.path(), [by, &well]).await;
            let (credential, dead) = match who {
                "token" => (TOKEN, home.path().join("Primary")),
                "link" => {
                    // Known by the folder's own path first.
                    let context = state.vaults.vault_for(&folder.to_string_lossy());
                    assert!(Arc::ptr_eq(&context, &state.vaults.vault_for(&link.to_string_lossy())));
                    (account.as_str(), link)
                }
                _ => (account.as_str(), folder),
            };
            for credential in [credential, &other] {
                assert_eq!(get(&state, credential, "/api/files").await.status, 200);
            }

            let drive = DeadDrive::at(&dead);
            let asked = Instant::now();
            let waiting = ask_everything(&state, credential);
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert_eq!(drive.looks_waiting(), 1, "threads held by eight requests ({who})");
            let beside = Instant::now();
            assert_eq!(get(&state, &other, "/api/files").await.status, 200);
            assert!(beside.elapsed() < Duration::from_millis(500), "another account waited ({who})");
            let missing = format!("{{\"error\":\"{}\"}}", crate::vault::ROOT_MISSING);
            for answer in waiting {
                let answer = tokio::time::timeout(Duration::from_secs(20), answer).await.expect("no answer").unwrap();
                assert_eq!((answer.status, &answer.body), (503, &missing), "{who}");
            }
            assert!(asked.elapsed() > Duration::from_secs(14), "a disk that has to spin up needs longer ({who})");
            // Known to be silent by now, so the next one is told at once.
            let next = Instant::now();
            assert_eq!(get(&state, credential, "/api/file?path=Home.md").await.status, 503);
            assert!(next.elapsed() < Duration::from_secs(1));
            assert_eq!(drive.looks_waiting(), 1);

            drop(drive);
            tokio::time::sleep(Duration::from_millis(100)).await;
            let answer = get(&state, credential, "/api/file?path=Home.md").await;
            assert_eq!((answer.status, answer.body.as_str()), (200, "# Home\n"), "nothing was changed ({who})");
        };
        tokio::join!(silent("token"), silent("account"), silent("link"));
    }

    #[cfg(unix)]
    #[test]
    fn waiting_for_the_folder_a_context_is_known_by_holds_no_thread_either() {
        use crate::feed::tests::DeadDrive;
        use std::time::{Duration, Instant};
        // Fewer threads for files than requests.
        let mut runtime = tokio::runtime::Builder::new_multi_thread();
        let runtime = runtime.worker_threads(2).max_blocking_threads(4).enable_all().build().unwrap();
        runtime.block_on(async {
            let home = tempfile::tempdir().unwrap();
            let [own, well, link] = ["Own", "Well", "Link"].map(|name| home.path().join(name));
            for folder in [&own, &well] {
                std::fs::create_dir(folder).unwrap();
                std::fs::write(folder.join("Home.md"), "# Home\n").unwrap();
            }
            std::os::unix::fs::symlink(&own, &link).unwrap();
            let (state, [mine, other]) = with_accounts(home.path(), [&own, &well]).await;
            // Somebody else's link was there first, and is now on a silent drive.
            state.vaults.vault_for(&link.to_string_lossy());
            for credential in [&mine, &other] {
                assert_eq!(get(&state, credential, "/api/files").await.status, 200);
            }
            let drive = DeadDrive::at(&link);
            let waiting = ask_everything(&state, &mine);
            tokio::time::sleep(Duration::from_millis(500)).await;
            let beside = Instant::now();
            assert_eq!(get(&state, &other, "/api/files").await.status, 200);
            assert!(beside.elapsed() < Duration::from_millis(500), "another account waited {:?}", beside.elapsed());
            drop(drive);
            for answer in waiting {
                answer.await.unwrap();
            }
        });
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_drive_that_takes_a_few_seconds_is_waited_for() {
        use crate::feed::tests::DeadDrive;
        use std::time::Duration;
        let home = tempfile::tempdir().unwrap();
        let folders = ["Primary", "Own", "Other"].map(|name| home.path().join(name));
        for folder in &folders {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("Home.md"), "# Home\n").unwrap();
        }
        let (state, [own, _]) = with_accounts(home.path(), [&folders[1], &folders[2]]).await;
        assert_eq!(get(&state, &own, "/api/files").await.status, 200);
        let drive = DeadDrive::at(&folders[1]);
        let auth = format!("Bearer {own}");
        let save = request("PUT", "/api/file?path=New.md", &[("authorization", &auth)], b"typed");
        let (asking, state) = (Arc::clone(&state), &state);
        let save = tokio::spawn(async move { send(&asking, save).await });
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert!(!save.is_finished());
        drop(drive);
        let answer = save.await.unwrap();
        assert_eq!(answer.status, 200, "{}", answer.body);
        assert_eq!(get(state, &own, "/api/file?path=New.md").await.body, "typed");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn nothing_is_changed_in_a_folder_that_is_an_accounts_as_far_as_is_remembered() {
        use crate::feed::tests::DeadDrive;
        use std::time::Duration;
        let home = tempfile::tempdir().unwrap();
        let [own, other, link] = ["Own", "Other", "Link"].map(|name| home.path().join(name));
        for folder in [&own, &other] {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("Home.md"), "# Home\n").unwrap();
        }
        std::os::unix::fs::symlink(&own, &link).unwrap();
        let (state, [theirs, mine]) = with_accounts(home.path(), [&link, &own]).await;
        for credential in [&theirs, &mine] {
            assert_eq!(get(&state, credential, "/api/files").await.status, 200);
        }
        // The two share a context known by the link, which leads to another
        // folder from now on, on a drive that takes a moment too long to say so.
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        let drive = DeadDrive::at(&link);
        let mut asked = ask_everything(&state, &mine);
        tokio::time::sleep(Duration::from_millis(2_300)).await;
        let me = get(&state, &mine, "/api/auth/me").await;
        assert_eq!(me.status, 200, "nothing but a change is refused: {}", me.body);
        drop(drive);
        for change in asked.drain(5..) {
            let answer = change.await.unwrap();
            let changed = r#"{"error":"This account's folder has just changed. Try again in a moment."}"#;
            assert_eq!((answer.status, answer.body.as_str()), (503, changed));
        }
        for folder in [&own, &other] {
            let names: Vec<_> = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name()).collect();
            assert_eq!(names, ["Home.md"], "{}", folder.display());
            assert_eq!(std::fs::read_to_string(folder.join("Home.md")).unwrap(), "# Home\n");
        }
        // The next try, once the drive has answered, reaches the account's own folder.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let auth = format!("Bearer {mine}");
        let save = request("PUT", "/api/file?path=New.md", &[("authorization", &auth)], b"mine");
        assert_eq!(send(&state, save).await.status, 200);
        assert_eq!(std::fs::read_to_string(own.join("New.md")).unwrap(), "mine");
        assert!(!other.join("New.md").exists());
    }
}
