//! `readBody` (http.md §2.4): a request body, buffered whole, with a limit.

use bytes::Bytes;

use super::BoxError;

/// Why a body could not be read.
#[derive(Debug)]
pub(super) enum BodyError {
    /// More than the limit arrived. Reading stopped; the route answers 413 (or,
    /// for rename, 400) and the connection is drained and closed.
    TooLarge,
    /// The client went away mid-body, or the transfer was malformed.
    Failed(String),
}

/// Reads `body` to its end. Refused only when the received byte count goes
/// *over* `limit`; exactly `limit` bytes is fine.
pub(super) async fn read_body<B>(body: B, limit: usize) -> Result<Bytes, BodyError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let _ = (body, limit);
    todo!("http: http.md §2.4")
}
