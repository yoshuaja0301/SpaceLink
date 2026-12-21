//! The authenticated vault API (http.md §6.5-§6.11, §6.13): `GET /api/vault`,
//! `GET /api/files`, `GET /api/bundle`, `GET|PUT|DELETE /api/file`,
//! `POST /api/rename`, and the 404 fallback. Each route calls the store of the
//! caller's context, broadcasts on that context before answering, and lets the
//! `handleApi` catch layer (§2.3 item 1) turn a `VaultError` into its answer.

/// `ifMatchOf(request)` (http.md §6.9 step 2): `None` when the header is absent;
/// otherwise the value (repeated headers joined with `", "`) with one leading
/// and one trailing `"` removed.
pub(super) fn if_match_of(headers: &hyper::header::HeaderMap) -> Option<String> {
    let _ = headers;
    todo!("http: http.md §6.9 step 2")
}
