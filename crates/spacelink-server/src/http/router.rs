//! The routing order (http.md §4), in exactly Node's order, and the three
//! catch layers of §2.3.

use std::net::SocketAddr;
use std::sync::Arc;

use bytes::Bytes;
use hyper::{Request, Response};

use super::{BoxError, ResponseBody};
use crate::common::ServerState;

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
    let _ = (state, request, peer);
    todo!("http: http.md §4")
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
}

/// `new URL(target starting with '/' ? target : '/', 'http://localhost')`: a
/// leading `//` stays in the path, dot segments are resolved, `\` is `/`, an
/// absolute-form or asterisk target becomes `/`.
pub(super) fn parse_target(raw: &str) -> Target {
    let _ = raw;
    todo!("http: http.md §4 step 1")
}
