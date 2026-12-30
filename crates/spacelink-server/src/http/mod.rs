//! Everything a client sees over the wire: the listener (HTTP/1.1 only, plain or
//! TLS), connection handling, the routing order, CORS, authentication, every
//! endpoint, the change stream's framing, static files, request limits and the
//! error sentences. The Rust form of `createSyncServer`'s `handle`/`route`/
//! `handleApi`, the auth routes and `serveStatic` in `server/index.mjs`.
//!
//! Owner: **http** (this folder and `src/lib.rs`). Spec: docs/rust-port/http.md
//! (all of it), feed.md §5.1-§5.3 and §5.5 (the stream as a client sees it),
//! vault.md §4.3 (bundle streaming), cli.md §6 steps 10-11 (binding, TLS) and
//! §10.1 (shutdown), tauri.md §3.2-§3.3.
//!
//! The public items here are what `lib.rs` (and later the Tauri app) use.
//! The submodules are this owner's to reshape; their signatures are a
//! suggested starting point, not a contract.
//!
//! Threading: one tokio task per connection; hyper's HTTP/1.1 connection
//! driver; request handlers are async and never block (the vault and accounts
//! modules do their own blocking work off the runtime).

mod api;
mod auth;
mod body;
mod caller;
mod events;
mod guard;
mod headers;
mod models;
mod response;
mod router;
mod server;
mod statics;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;

pub use auth::Identity;
pub use router::handle;
pub use server::{Serving, bind, load_tls, serve};

/// The limit for `PUT /api/file` and `POST /api/rename` bodies: refused only
/// when the body is *larger* (http.md §2.4).
pub const MAX_BODY_BYTES: usize = crate::vault::MAX_FILE_BYTES;
/// The limit for a sign-in body (http.md §2.4).
pub const LOGIN_BODY_BYTES: usize = 4 * 1024;
/// An `event: ping` heartbeat on every open change stream this often, and once
/// as it opens (feed.md §5.2).
pub const SSE_PING_MS: u64 = 25_000;
/// How often an open change stream's credential is checked again (feed.md §5.4).
pub const REVOCATION_CHECK_MS: u64 = 5_000;
/// The longest shutdown waits for open connections before giving up (cli.md §10.1).
pub const SHUTDOWN_GRACE_MS: u64 = 2_000;
/// How long a client may take to send a request's head (http.md §1: Node's
/// `headersTimeout`). hyper's timer for it also runs while a connection waits
/// for its next request, so the shorter idle limit is kept separately.
pub const HEADER_TIMEOUT_MS: u64 = 60_000;
/// How long a keep-alive connection may sit idle after a response before it is
/// closed (http.md §1: Node's `keepAliveTimeout`). Each keep-alive response says
/// so in `keep-alive: timeout=5`, so clients stop reusing it in time.
pub const KEEP_ALIVE_TIMEOUT_MS: u64 = 5_000;
/// How long a client may take to send a whole request, head and body, before
/// the answer is 408 (http.md §1: Node's `requestTimeout`).
pub const REQUEST_TIMEOUT_MS: u64 = 300_000;
/// The largest request head accepted; over it hyper answers 431, as Node does (http.md §1).
pub const MAX_HEADER_BYTES: usize = 16 * 1024;
/// After a request body was refused unread or part-way, its rest is read and
/// thrown away before the connection is closed (http.md §2.4): until nothing has
/// arrived for this long.
pub const DRAIN_MS: u64 = 2_000;
/// The longest that goes on, for a phone that sends a picture over a slow line.
pub const DRAIN_TOTAL_MS: u64 = 120_000;
/// The most that is read so.
pub const DRAIN_BYTES: u64 = 4 * MAX_BODY_BYTES as u64;

/// Errors a response body can fail with. A body that fails part-way makes hyper
/// abort the connection without a terminating chunk: the bundle relies on that
/// (http.md §14 fix 3).
pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Every response's body type.
pub type ResponseBody = BoxBody<Bytes, BoxError>;
