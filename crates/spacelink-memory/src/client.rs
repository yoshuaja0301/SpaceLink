//! The vault, over the sync server's HTTP API (docs/SERVER.md). The same calls
//! reach the app on this PC, another PC that shares its notes, and the server
//! this process runs itself while the app is closed, so a save is refused over
//! a newer version in each of them alike.

use std::cell::Cell;
use std::fmt;
use std::io::{BufRead, BufReader};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
use serde_json::Value;
use spacelink_server::access::Rules;
use ureq::http::Response;
use ureq::tls::{RootCerts, TlsConfig};
use ureq::{Agent, Body, RequestBuilder};

use crate::app::App;

/// Sent with every change, so that the app takes it for another device's.
const CLIENT: &str = "assistant";

/// One file of the vault.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Entry {
    pub path: String,
    pub mtime: i64,
    pub hash: String,
    #[serde(rename = "isMarkdown")]
    pub is_markdown: bool,
    #[serde(default)]
    pub size: u64,
}

/// What a file is, for the server and what is between.
fn kind_of(path: &str) -> &'static str {
    let ending = path.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase());
    match ending.as_deref() {
        Some("canvas") => "application/json; charset=utf-8",
        Some("base") => "text/yaml; charset=utf-8",
        _ => "text/markdown; charset=utf-8",
    }
}

/// The largest note that is read, in bytes. The server takes none larger.
pub const LARGEST: u64 = 32 << 20;

/// A note as it was read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Text {
    pub text: String,
    pub hash: String,
    pub mtime: i64,
}

/// What a write is conditional on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Over<'a> {
    /// Nothing: the note must not exist.
    Nothing,
    /// The version with this hash.
    Version(&'a str),
}

/// What the history keeps beside a change, for whoever looks at it later. A server
/// from before it kept them passes them over.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Because<'a> {
    /// The reason, in a few words.
    pub why: Option<&'a str>,
    /// The note of the task the change is part of.
    pub task: Option<&'a str>,
}

/// As much as is sent of either, in bytes. All that comes before a request's body
/// has to fit into 16 KB, and a save is worth more than its reason.
const LONGEST: usize = 4000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// The note changed since, or was made or removed meanwhile.
    Conflict,
    NotFound,
    /// The token is not this server's, or was taken back.
    Denied,
    /// The server said no to who asks, in a sentence.
    NotAllowed(String),
    /// The server said no, in a sentence.
    Refused(String),
    /// The server will not do it, in a sentence that leaves nothing to add: it
    /// could not be undone.
    NotDone(String),
    /// The change is kept under this id, and made once a person agrees to it.
    /// Never sent again: it would wait there all the same.
    Waiting {
        why: String,
        id: String,
    },
    /// No answer.
    Unreachable(String),
    /// No answer to a save, which may have been done or not.
    Unsure(String),
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VaultError::Conflict => write!(f, "the note was changed by someone else at the same moment"),
            VaultError::NotFound => write!(f, "there is no such note"),
            VaultError::Denied => write!(f, "SpaceLink did not accept the access token or key"),
            VaultError::NotAllowed(why)
            | VaultError::Refused(why)
            | VaultError::NotDone(why)
            | VaultError::Waiting { why, .. } => write!(f, "{why}"),
            VaultError::Unreachable(why) => write!(f, "SpaceLink could not be reached ({why})"),
            VaultError::Unsure(why) => write!(f, "the connection broke while it was being saved ({why})"),
        }
    }
}

/// Where the vault is and what opens it.
#[derive(Clone)]
pub struct Vault {
    agent: Agent,
    base: String,
    /// What goes with everything but the question whether a server is there: the
    /// token, and which AI app asks. With its reads too, for a server may keep
    /// something from it.
    sent: Vec<(&'static str, String)>,
    /// How many milliseconds the server's clock is ahead of this PC's, as its
    /// last answer had it, to about a second. AIs on several PCs tell by one
    /// clock how long something is theirs. 0 when no answer said the time.
    pub(crate) ahead: Cell<i64>,
}

/// What a server says of its vault. Those from before the history say nothing of
/// what they can do.
#[derive(Deserialize)]
pub struct About {
    pub name: String,
    #[serde(default)]
    features: Vec<String>,
    /// What whoever asks may see and change. It may not name what is hidden.
    #[serde(default)]
    access: Option<Value>,
}

impl About {
    /// Whether every change is kept with the text before it.
    pub fn keeps_history(&self) -> bool {
        self.features.iter().any(|feature| feature == "history")
    }

    /// Whether a change this app may only suggest is kept for a person to decide on.
    pub(crate) fn keeps_suggestions(&self) -> bool {
        self.features.iter().any(|feature| feature == "proposals")
    }

    /// Whether notes can be found by what they say, if the user has turned that on.
    pub(crate) fn knows_meaning(&self) -> bool {
        self.features.iter().any(|feature| feature == "meaning")
    }

    /// The rules the server holds this app to; `None` when it told of none. They
    /// say beforehand what it will refuse; it refuses all the same.
    pub(crate) fn rules(&self) -> Option<Rules> {
        self.access.as_ref().and_then(Rules::read)
    }
}

#[derive(Deserialize)]
struct Listing {
    files: Vec<Entry>,
}

#[derive(Deserialize)]
struct BundleLine {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    hash: String,
    #[serde(default)]
    mtime: i64,
}

#[derive(Deserialize)]
struct Refusal {
    error: String,
    /// The suggestion the change became, when it is kept.
    #[serde(default)]
    proposal: Value,
}

/// A change this app suggested, and what became of it.
#[derive(Debug, Clone, Deserialize)]
pub struct Suggestion {
    #[serde(default)]
    pub id: String,
    /// `create`, `edit`, `delete` or `rename`.
    #[serde(default)]
    pub action: String,
    pub path: String,
    #[serde(default)]
    pub from: Option<String>,
    /// `accepted`, `rejected` or `withdrawn`; empty while it waits.
    #[serde(default)]
    pub result: String,
    #[serde(default, rename = "settledAt")]
    pub settled_at: i64,
    #[serde(default)]
    pub reason: Option<String>,
}

/// A note that is close in meaning to what was asked, and the line of it that is
/// closest, counted from 1, in the version with this hash.
#[derive(Debug, Clone, Deserialize)]
pub struct MeaningHit {
    pub path: String,
    #[serde(default)]
    pub line: usize,
    pub score: f64,
    #[serde(default)]
    pub hash: String,
}

/// The closest notes, each once, the closest first.
#[derive(Debug, Clone, Deserialize)]
pub struct Meanings {
    pub hits: Vec<MeaningHit>,
    /// `false` while some notes are not read yet.
    #[serde(default)]
    pub complete: bool,
}

#[derive(Deserialize)]
struct Suggestions {
    proposals: Vec<Suggestion>,
}

impl Vault {
    /// `base` is the server's address, `http://…` or `https://…`; `session` is
    /// what an app's changes of one run have in common, if they are told apart.
    pub fn new(base: &str, token: &str, app: &App, session: Option<&str>) -> Vault {
        // Deprecated for lacking post-quantum key exchange; still the provider
        // that builds on Windows without cmake or nasm, as in the server crate.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls = TlsConfig::builder()
            .root_certs(RootCerts::PlatformVerifier)
            .unversioned_rustls_crypto_provider(provider)
            .build();
        let agent = Agent::config_builder()
            .http_status_as_error(false)
            // Never through a proxy, and never on to another address: the
            // token is for this one.
            .proxy(None)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .timeout_connect(Some(Duration::from_secs(5)))
            // Less than the minute after which AI apps give up a call.
            .timeout_global(Some(Duration::from_secs(30)))
            .tls_config(tls)
            .user_agent("SpaceLink")
            .build()
            .new_agent();
        let (id, name) = app.told();
        let mut sent = vec![
            ("authorization", format!("Bearer {}", token.trim())),
            ("x-spacelink-actor", id.to_string()),
            ("x-spacelink-actor-name", utf8_percent_encode(name, NON_ALPHANUMERIC).to_string()),
        ];
        sent.extend(session.map(|session| ("x-spacelink-session", session.to_string())));
        Vault { agent, base: base.trim().trim_end_matches('/').to_string(), sent, ahead: Cell::new(0) }
    }

    /// Whether a SpaceLink server answers there. `connecting` is the time for
    /// that, encryption included: a moment on this PC, longer for another one.
    /// Asked without the token, which is not for whatever else may be listening.
    pub fn is_there(&self, connecting: Duration) -> bool {
        let asked = self
            .agent
            .get(format!("{}/api/health", self.base))
            .config()
            .timeout_connect(Some(connecting))
            .timeout_global(Some(connecting + Duration::from_secs(5)))
            .build()
            .call();
        let Ok(mut answer) = asked else { return false };
        #[derive(Deserialize)]
        struct Health {
            service: String,
        }
        let text = answer.body_mut().with_config().limit(4096).read_to_string().unwrap_or_default();
        answer.status() == 200
            && serde_json::from_str::<Health>(&text).is_ok_and(|health| health.service == "spacelink")
    }

    /// What vault it is; also whether the token opens it.
    pub fn about(&self) -> Result<About, VaultError> {
        self.json("/api/vault")
    }

    pub fn list(&self) -> Result<Vec<Entry>, VaultError> {
        Ok(self.json::<Listing>("/api/files")?.files)
    }

    /// Every note's text, in one answer, as `each(path, text)`.
    pub fn every_note(&self, mut each: impl FnMut(String, Text)) -> Result<(), VaultError> {
        // As long as it takes while something still comes: cut off at a time, a
        // slow connection would begin anew at every call and never be done.
        let answer = self
            .signed(self.agent.get(format!("{}/api/bundle", self.base)))
            .config()
            .timeout_global(None)
            .timeout_per_read(Some(Duration::from_secs(30)))
            .build()
            .call()
            .map_err(unreachable)?;
        let answer = self.accept(answer)?;
        let mut ended = false;
        for line in BufReader::new(answer.into_body().into_reader()).lines() {
            let line = line.map_err(unreachable)?;
            let Ok(line) = serde_json::from_str::<BundleLine>(&line) else { continue };
            match line.kind.as_str() {
                "note" => each(line.path, Text { text: line.text, hash: line.hash, mtime: line.mtime }),
                "end" => ended = true,
                _ => {}
            }
        }
        if ended { Ok(()) } else { Err(VaultError::Unreachable("the answer stopped half-way".into())) }
    }

    pub fn read(&self, path: &str) -> Result<Text, VaultError> {
        let mut answer = self.get(&file(path))?;
        let header = |name: &str| {
            answer.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or_default().to_string()
        };
        let hash = header("etag").trim_matches('"').to_string();
        let mtime = header("x-spacelink-mtime").parse().unwrap_or_default();
        let bytes = answer.body_mut().with_config().limit(LARGEST).read_to_vec().map_err(|error| match error {
            ureq::Error::BodyExceedsLimit(_) => VaultError::Refused(too_large(path)),
            error => unreachable(error),
        })?;
        // Never lossy: text put back with its odd bytes replaced would be damage.
        let text = String::from_utf8(bytes)
            .map_err(|_| VaultError::Refused(format!("\"{path}\" is not text in UTF-8, so it cannot be read here")))?;
        Ok(Text { text, hash, mtime })
    }

    /// Returns the hash of what was written.
    pub fn write(&self, path: &str, text: &str, over: Over<'_>, because: Because<'_>) -> Result<String, VaultError> {
        let condition = match over {
            Over::Nothing => "*".to_string(),
            Over::Version(hash) => format!("\"{hash}\""),
        };
        let mut request = self
            .signed(self.agent.put(format!("{}{}", self.base, file(path))))
            .header("content-type", kind_of(path))
            .header("x-spacelink-client", CLIENT)
            .header("if-match", condition);
        for (name, said) in [("x-spacelink-why", because.why), ("x-spacelink-task", because.task)] {
            let said = said.map(|said| utf8_percent_encode(said, NON_ALPHANUMERIC).to_string());
            if let Some(said) = said.filter(|said| !said.is_empty() && said.len() <= LONGEST) {
                request = request.header(name, said);
            }
        }
        let answer = request.send(text.as_bytes()).map_err(unreachable)?;
        let answer = self.accept(answer)?;
        Ok(answer
            .headers()
            .get("etag")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .trim_matches('"')
            .to_string())
    }

    /// The changes this app suggested, the newest first: those that wait for a
    /// person, of one note only when `path` names it, or those that are settled.
    pub fn suggestions(&self, waiting: bool, path: Option<&str>) -> Result<Vec<Suggestion>, VaultError> {
        // No more than 200 can wait.
        let which = if waiting { "waiting&limit=200" } else { "settled&limit=500" };
        let of = path.map(|path| format!("&path={}", utf8_percent_encode(path, NON_ALPHANUMERIC)));
        let target = format!("/api/proposals?state={which}{}", of.unwrap_or_default());
        Ok(self.json::<Suggestions>(&target)?.proposals)
    }

    /// The text a suggestion would make.
    pub fn suggested_text(&self, id: &str) -> Result<String, VaultError> {
        let id = utf8_percent_encode(id, NON_ALPHANUMERIC);
        let mut answer = self.get(&format!("/api/proposals/text?id={id}&side=after"))?;
        let read = answer.body_mut().with_config().limit(LARGEST).read_to_string();
        read.map_err(|error| VaultError::Unreachable(error.to_string()))
    }

    /// The notes closest in meaning to `query`, at most 200, which is all a server
    /// gives. Only an extra to the search by words: 3 seconds, and no more.
    pub fn meaning(&self, query: &str) -> Result<Meanings, VaultError> {
        // The server reads no more of it, and an address has its limits.
        let query = query.char_indices().nth(1000).map_or(query, |(at, _)| &query[..at]);
        let query = utf8_percent_encode(query, NON_ALPHANUMERIC);
        let answer = self
            .signed(self.agent.get(format!("{}/api/meaning/search?q={query}&limit=200", self.base)))
            .config()
            .timeout_global(Some(Duration::from_secs(3)))
            .build()
            .call()
            .map_err(unreachable)?;
        let mut answer = self.accept(answer)?;
        let text = answer.body_mut().with_config().limit(4 << 20).read_to_string().map_err(unreachable)?;
        serde_json::from_str(&text).map_err(unreachable)
    }

    /// The server's address.
    pub fn address(&self) -> &str {
        &self.base
    }

    /// Takes back a change this app suggested.
    pub fn withdraw(&self, id: &str) -> Result<(), VaultError> {
        let answer = self
            .signed(self.agent.post(format!("{}/api/proposals/settle", self.base)))
            .header("content-type", "application/json")
            .header("x-spacelink-client", CLIENT)
            .send(serde_json::json!({ "id": id, "result": "withdrawn" }).to_string())
            .map_err(unreachable)?;
        self.accept(answer).map(|_| ())
    }

    fn signed<B>(&self, request: RequestBuilder<B>) -> RequestBuilder<B> {
        self.sent.iter().fold(request, |request, (name, value)| request.header(*name, value))
    }

    fn get(&self, target: &str) -> Result<Response<Body>, VaultError> {
        let request = self.signed(self.agent.get(format!("{}{target}", self.base)));
        let answer = request.call().map_err(unreachable)?;
        self.accept(answer)
    }

    fn accept(&self, answer: Response<Body>) -> Result<Response<Body>, VaultError> {
        let date = answer.headers().get("date").and_then(|value| value.to_str().ok());
        if let Some(date) = date.and_then(|date| DateTime::parse_from_rfc2822(date).ok()) {
            self.ahead.set(date.timestamp_millis() - Utc::now().timestamp_millis());
        }
        accept(answer)
    }

    fn json<T: serde::de::DeserializeOwned>(&self, target: &str) -> Result<T, VaultError> {
        let mut answer = self.get(target)?;
        let text = answer.body_mut().with_config().limit(256 << 20).read_to_string().map_err(unreachable)?;
        serde_json::from_str(&text)
            .map_err(|error| VaultError::Unreachable(format!("an answer it cannot read: {error}")))
    }
}

pub fn too_large(path: &str) -> String {
    format!("\"{path}\" is too large to be read here")
}

fn file(path: &str) -> String {
    format!("/api/file?path={}", utf8_percent_encode(path, NON_ALPHANUMERIC))
}

fn unreachable(error: impl fmt::Display) -> VaultError {
    VaultError::Unreachable(error.to_string())
}

fn accept(mut answer: Response<Body>) -> Result<Response<Body>, VaultError> {
    match answer.status().as_u16() {
        200..=299 => Ok(answer),
        401 => Err(VaultError::Denied),
        404 => Err(VaultError::NotFound),
        409 => Err(VaultError::Conflict),
        status => {
            let text = answer.body_mut().with_config().limit(64 << 10).read_to_string().unwrap_or_default();
            match serde_json::from_str::<Refusal>(&text) {
                Ok(refusal) if status == 429 => Err(VaultError::Unreachable(refusal.error)),
                Ok(refusal) if status == 423 => Err(match refusal.proposal["id"].as_str() {
                    Some(id) => VaultError::Waiting { why: refusal.error, id: id.to_string() },
                    // So many wait already that this one was not kept.
                    None => VaultError::NotDone(refusal.error),
                }),
                // A server that cannot keep the history says 503 too: whoever asks
                // is told so, and nothing here tries it again.
                Ok(refusal) if status == 403 => Err(VaultError::NotAllowed(refusal.error)),
                Ok(refusal) if matches!(status, 413 | 503) => Err(VaultError::NotDone(refusal.error)),
                Ok(refusal) => Err(VaultError::Refused(refusal.error)),
                // With no word on what is not allowed, it is the token.
                Err(_) if status == 403 => Err(VaultError::Denied),
                // Something on the way, such as a proxy, answers for a server
                // that is away: that a note is not there is not known.
                Err(_) if status == 429 || status >= 500 => {
                    Err(VaultError::Unreachable(format!("the server answered {status}")))
                }
                Err(_) => Err(VaultError::Refused(format!("the server answered {status}"))),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    /// A server that gives this answer to one request.
    fn answering(head: &str, body: &str) -> Vault {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let vault = Vault::new(&format!("http://{}", listener.local_addr().unwrap()), "token", &App::default(), None);
        let answer = format!("HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            while !asked.windows(4).any(|end| end == b"\r\n\r\n") {
                let mut part = [0; 1024];
                match stream.read(&mut part).unwrap() {
                    0 => return,
                    read => asked.extend_from_slice(&part[..read]),
                }
            }
            stream.write_all(answer.as_bytes()).unwrap();
        });
        vault
    }

    #[test]
    fn the_servers_clock_is_known_from_its_answers() {
        let hour = 3_600_000;
        let later = (Utc::now() + chrono::Duration::hours(1)).format("%a, %d %b %Y %H:%M:%S GMT");
        let vault = answering(&format!("200 OK\r\nDate: {later}"), r#"{"files":[]}"#);
        assert_eq!(vault.ahead.get(), 0);
        vault.list().unwrap();
        // Dates are written without the part of a second.
        let ahead = vault.ahead.get();
        assert!((hour - 10_000..=hour).contains(&ahead), "{ahead}");
        for head in ["200 OK", "200 OK\r\nDate: tomorrow"] {
            let vault = answering(head, r#"{"files":[]}"#);
            vault.list().unwrap();
            assert_eq!(vault.ahead.get(), 0, "{head}");
        }
    }

    #[test]
    fn a_change_that_waits_for_a_person_is_no_refusal() {
        let why = "\"A.md\" was not changed. The change is waiting for the user's approval.";
        let body = serde_json::json!({ "error": why, "proposal": { "id": "0mk3" } }).to_string();
        let write = |head: &str, body: &str| {
            answering(head, body).write("A.md", "x", Over::Nothing, Because::default()).unwrap_err()
        };
        assert_eq!(write("423 Locked", &body), VaultError::Waiting { why: why.into(), id: "0mk3".into() });
        assert_eq!(write("423 Locked", &body).to_string(), why);
        // Too many wait already: this one does not.
        let full = "Claude Code has 200 changes waiting for approval already. Nothing was kept. Ask the user to look at them first.";
        let refused = serde_json::json!({ "error": full }).to_string();
        assert_eq!(write("423 Locked", &refused), VaultError::NotDone(full.into()));
        assert_eq!(write("400 Bad Request", &body), VaultError::Refused(why.into()));
        // Not a word of SpaceLink's.
        assert_eq!(write("423 Locked", "locked"), VaultError::Refused("the server answered 423".into()));
    }
}
