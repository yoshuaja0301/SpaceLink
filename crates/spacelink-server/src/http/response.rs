//! The response machinery shared by every route: `sendJson`, CORS, the error
//! mapping and the content-type table (http.md §2, §3, §7.4).

use hyper::Response;
use hyper::header::HeaderMap;

use super::ResponseBody;

/// The CORS headers' fixed values (http.md §3).
pub(super) const ALLOW_HEADERS: &str = "authorization, content-type, if-match, x-spacelink-client, x-spacelink-device";
pub(super) const ALLOW_METHODS: &str = "GET, PUT, POST, DELETE, OPTIONS";
pub(super) const EXPOSE_HEADERS: &str = "etag, x-spacelink-mtime, retry-after";
pub(super) const MAX_AGE: &str = "600";

/// The generic 500 sentence (http.md §2.3).
pub(super) const SOMETHING_WENT_WRONG: &str = "Something went wrong.";

/// `sendJson(response, status, body, headers)` (http.md §2.1): `body` is the
/// compact JSON text; `content-type`, `content-length` and `cache-control:
/// no-store`, then `extra` (which replaces any of those it names), then the CORS
/// headers when `cors` holds them.
pub(super) fn send_json(
    status: u16,
    body: String,
    extra: &[(&str, String)],
    cors: Option<&HeaderMap>,
) -> Response<ResponseBody> {
    let _ = (status, body, extra, cors);
    todo!("http: http.md §2.1")
}

/// `{"error": message}` as compact JSON.
pub(super) fn error_body(message: &str) -> String {
    format!("{{\"error\":{}}}", serde_json::to_string(message).expect("a string always serialises"))
}

/// The six CORS headers for a request that sent `Origin` (any value, verbatim).
pub(super) fn cors_headers(origin: &hyper::header::HeaderValue) -> HeaderMap {
    let _ = origin;
    todo!("http: http.md §3")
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
pub(super) fn extname(path: &str) -> &str {
    let _ = path;
    todo!("http: http.md §6.8")
}
