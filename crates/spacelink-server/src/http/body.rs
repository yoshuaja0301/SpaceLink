//! `readBody` (http.md §2.4): a request body, buffered whole, with a limit.

use bytes::{Bytes, BytesMut};
use http_body_util::BodyExt;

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
///
/// A body whose declared length is already over the limit is refused before a
/// byte of it is read. Node reads up to the limit first and then refuses; the
/// answer is the same, and there is no point holding 32 MiB to throw it away.
/// The body is dropped on return either way, which tells hyper not to read the
/// rest as the next request (it closes the connection instead).
pub(super) async fn read_body<B>(mut body: B, limit: usize) -> Result<Bytes, BodyError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    if body.size_hint().lower() > limit as u64 {
        return Err(BodyError::TooLarge);
    }
    let mut buffer = BytesMut::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|error| BodyError::Failed(error.into().to_string()))?;
        let Ok(data) = frame.into_data() else { continue };
        if buffer.len() + data.len() > limit {
            return Err(BodyError::TooLarge);
        }
        buffer.extend_from_slice(&data);
    }
    Ok(buffer.freeze())
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::Full;

    /// A body that arrives in pieces and does not say how long it is.
    pub(crate) struct Pieces(pub std::collections::VecDeque<Bytes>);

    impl hyper::body::Body for Pieces {
        type Data = Bytes;
        type Error = BoxError;
        fn poll_frame(
            mut self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<hyper::body::Frame<Bytes>, BoxError>>> {
            std::task::Poll::Ready(self.0.pop_front().map(|piece| Ok(hyper::body::Frame::data(piece))))
        }
    }

    fn chunked(pieces: Vec<&'static [u8]>) -> Pieces {
        Pieces(pieces.into_iter().map(Bytes::from_static).collect())
    }

    #[tokio::test]
    async fn exactly_the_limit_is_accepted_and_one_byte_more_is_not() {
        let exact = Full::new(Bytes::from(vec![b'x'; 16]));
        assert_eq!(read_body(exact, 16).await.unwrap().len(), 16);
        let over = Full::new(Bytes::from(vec![b'x'; 17]));
        assert!(matches!(read_body(over, 16).await, Err(BodyError::TooLarge)));
    }

    #[tokio::test]
    async fn a_body_of_unknown_length_is_counted_as_it_arrives() {
        let body = chunked(vec![b"0123456789", b"012345"]);
        assert_eq!(&read_body(body, 16).await.unwrap()[..], b"0123456789012345");
        let body = chunked(vec![b"0123456789", b"0123456"]);
        assert!(matches!(read_body(body, 16).await, Err(BodyError::TooLarge)));
        let empty = chunked(vec![]);
        assert!(read_body(empty, 0).await.unwrap().is_empty());
    }
}
