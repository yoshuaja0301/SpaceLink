//! `readBody` (http.md §2.4): a request body, buffered whole, with a limit.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};

use bytes::{Bytes, BytesMut};
use http_body_util::BodyExt;
use hyper::body::{Body, Frame, SizeHint};
use tokio::time::{Instant, Sleep};

use super::{BoxError, ResponseBody};

/// A request body that fails once its deadline passes, and says so in
/// `expired`, so the connection can answer 408 whatever the route made of
/// the failure. Without it a client could hold a request open for ever by
/// sending a byte a minute.
pub(super) struct Timed<B> {
    inner: B,
    deadline: Pin<Box<Sleep>>,
    expired: Arc<AtomicBool>,
}

impl<B> Timed<B> {
    pub(super) fn new(inner: B, deadline: Instant, expired: Arc<AtomicBool>) -> Self {
        Timed { inner, deadline: Box::pin(tokio::time::sleep_until(deadline)), expired }
    }
}

impl<B> Body for Timed<B>
where
    B: Body<Data = Bytes> + Unpin,
    B::Error: Into<BoxError>,
{
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        if let Poll::Ready(frame) = Pin::new(&mut self.inner).poll_frame(cx) {
            return Poll::Ready(frame.map(|frame| frame.map_err(Into::into)));
        }
        if self.deadline.as_mut().poll(cx).is_ready() {
            self.expired.store(true, Ordering::Relaxed);
            return Poll::Ready(Some(Err("the request took too long to arrive".into())));
        }
        Poll::Pending
    }

    fn is_end_stream(&self) -> bool {
        self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.size_hint()
    }
}

/// An empty response body that does not say it is empty, so hyper frames it
/// as chunked, as Node frames `response.end()` with no length.
pub(super) fn unsized_empty() -> ResponseBody {
    struct Nothing;
    impl Body for Nothing {
        type Data = Bytes;
        type Error = BoxError;
        fn poll_frame(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
            Poll::Ready(None)
        }
    }
    Nothing.boxed()
}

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
    async fn a_body_still_arriving_at_its_deadline_fails_and_says_why() {
        struct Never;
        impl hyper::body::Body for Never {
            type Data = Bytes;
            type Error = BoxError;
            fn poll_frame(
                self: std::pin::Pin<&mut Self>,
                _: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Option<Result<hyper::body::Frame<Bytes>, BoxError>>> {
                std::task::Poll::Pending
            }
        }
        let expired = Arc::new(AtomicBool::new(false));
        let deadline = Instant::now() + std::time::Duration::from_millis(30);
        let body = Timed::new(Never, deadline, Arc::clone(&expired));
        assert!(matches!(read_body(body, 16).await, Err(BodyError::Failed(_))));
        assert!(expired.load(Ordering::Relaxed));
        // A body that is all there is read whole, deadline or not.
        let expired = Arc::new(AtomicBool::new(false));
        let body = Timed::new(Full::new(Bytes::from_static(b"abc")), Instant::now(), Arc::clone(&expired));
        assert_eq!(&read_body(body, 16).await.unwrap()[..], b"abc");
        assert!(!expired.load(Ordering::Relaxed));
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
