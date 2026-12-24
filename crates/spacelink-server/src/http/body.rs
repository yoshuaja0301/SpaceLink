//! `readBody` (http.md §2.4): a request body, buffered whole, with a limit.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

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

/// A request body lent to a route. What the route has not read when it lets go
/// of it, because it refused the request, comes back to the [`Unread`] of
/// [`lend`]: whichever route it was, somebody has to see to the rest.
pub(super) struct Lent<B: Body + Unpin> {
    inner: Option<B>,
    back: Arc<Mutex<Option<B>>>,
}

/// Where the rest of a [`Lent`] body is, once the route is done.
pub(super) struct Unread<B>(Arc<Mutex<Option<B>>>);

pub(super) fn lend<B: Body + Unpin>(body: B) -> (Lent<B>, Unread<B>) {
    let back = Arc::new(Mutex::new(None));
    (Lent { inner: Some(body), back: Arc::clone(&back) }, Unread(back))
}

impl<B: Body + Unpin> Body for Lent<B> {
    type Data = B::Data;
    type Error = B::Error;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<B::Data>, B::Error>>> {
        let Some(inner) = &mut self.inner else { return Poll::Ready(None) };
        let polled = Pin::new(inner).poll_frame(cx);
        if matches!(polled, Poll::Ready(None | Some(Err(_)))) {
            // Read to its end, or to where it broke: there is no rest.
            self.inner = None;
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.inner.as_ref().is_none_or(Body::is_end_stream)
    }

    fn size_hint(&self) -> SizeHint {
        self.inner.as_ref().map_or_else(|| SizeHint::with_exact(0), Body::size_hint)
    }
}

impl<B: Body + Unpin> Drop for Lent<B> {
    fn drop(&mut self) {
        if let Some(rest) = self.inner.take().filter(|rest| !rest.is_end_stream()) {
            *self.back.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(rest);
        }
    }
}

/// How much of a refused body is read before the answer, so that the connection
/// can be kept, and for how long. More than that is let go of after the answer.
const SMALL_REST: u64 = 64 * 1024;
const SMALL_REST_MS: u64 = 100;

impl<B: Body + Unpin> Unread<B> {
    /// Whether nothing of the body is left on the wire. A short rest is read
    /// here, as Node reads it. False when there is more: then the connection has
    /// to end after the answer (`ConnectionHints::body_abandoned`).
    pub(super) async fn came_whole(self) -> bool {
        let rest = self.0.lock().unwrap_or_else(|poison| poison.into_inner()).take();
        let Some(mut rest) = rest else { return true };
        if rest.size_hint().lower() > SMALL_REST {
            return false;
        }
        let read = async {
            let mut left = SMALL_REST as usize;
            while let Some(frame) = rest.frame().await {
                let Ok(frame) = frame else { return false };
                let length = frame.data_ref().map_or(0, bytes::Buf::remaining);
                if length > left {
                    return false;
                }
                left -= length;
            }
            true
        };
        tokio::time::timeout(Duration::from_millis(SMALL_REST_MS), read).await.unwrap_or(false)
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
/// The body is dropped on return either way. Its rest goes back to the router,
/// which sees that it is never read as the next request ([`Lent`]).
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
    async fn what_a_route_leaves_unread_comes_back() {
        // Read to its end, or empty from the start: nothing is left.
        let (body, rest) = lend(chunked(vec![b"0123456789"]));
        read_body(body, 16).await.unwrap();
        assert!(rest.0.lock().unwrap().is_none());
        assert!(rest.came_whole().await);
        let (body, rest) = lend(Full::new(Bytes::new()));
        drop(body);
        assert!(rest.0.lock().unwrap().is_none());

        // Not looked at, or given up on part-way: a short rest is read, a long one is not.
        let (body, rest) = lend(chunked(vec![b"0123456789", b"0123456"]));
        assert!(matches!(read_body(body, 5).await, Err(BodyError::TooLarge)));
        assert_eq!(rest.0.lock().unwrap().as_ref().unwrap().0.len(), 1);
        assert!(rest.came_whole().await);
        let (body, rest) = lend(Full::new(Bytes::from(vec![b'x'; SMALL_REST as usize + 1])));
        drop(body);
        assert!(!rest.came_whole().await);
        const PIECE: &[u8] = &[b'x'; 40 * 1024];
        let (body, rest) = lend(chunked(vec![PIECE, PIECE]));
        drop(body);
        assert!(!rest.came_whole().await);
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
