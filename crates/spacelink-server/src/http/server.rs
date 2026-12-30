//! The listener and the connections (http.md §1, §2.4; cli.md §6 steps 10-11,
//! §10.1).
//!
//! Why hand-rolled on hyper's `http1` connection rather than `axum::serve`:
//! - HTTP/1.1 only, always (the change stream's `connection: keep-alive` header
//!   is illegal on HTTP/2), and no ALPN `h2` on TLS;
//! - after a 413 the connection must half-close and drain the unread body
//!   before closing, or Linux answers the client's next bytes with RST and the
//!   413 is lost (http.md §2.4) — that needs the socket back from hyper
//!   (`Connection::poll_without_shutdown`);
//! - shutdown closes idle keep-alive connections at once and waits for busy
//!   ones (`Connection::graceful_shutdown`), with a 2 s cap.

use std::convert::Infallible;
use std::future::{Future, poll_fn};
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::BodyExt;
use hyper::body::Incoming;
use hyper::header::{CONNECTION, EXPECT, HOST, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response, Version};
use hyper_util::rt::{TokioIo, TokioTimer};
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpListener;
use tokio::time::Instant;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::body::Timed;
use super::guard::{BAD_REQUEST, Guarded, Report, Verdict};
use super::response::{SOMETHING_WENT_WRONG, send_error};
use super::{
    DRAIN_BYTES, DRAIN_MS, DRAIN_TOTAL_MS, HEADER_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS, MAX_HEADER_BYTES,
    REQUEST_TIMEOUT_MS, ResponseBody,
};
use crate::common::{ServerState, StartError, TlsFiles};

/// Node's listen backlog.
const BACKLOG: i32 = 511;

/// What the connection tells the router about itself, through each request's
/// extensions (so [`super::handle`] keeps its signature and tests can leave
/// them out).
#[derive(Clone)]
pub(super) struct ConnectionHints {
    /// Set when a request body was not read to its end. hyper then
    /// closes the connection instead of parsing the rest as a request, and
    /// this side drains what the client is still sending before closing.
    abandoned: Arc<AtomicBool>,
    /// This listener's own stop: change streams on it end when it fires.
    pub stop: CancellationToken,
    /// Of one request: cancelled when its client is gone before the answer has begun.
    pub gone: CancellationToken,
}

impl ConnectionHints {
    pub(super) fn body_abandoned(&self) {
        self.abandoned.store(true, Ordering::Relaxed);
    }
}

/// Binds `host:port` as Node's `listen(port, host)` does (cli.md §6 step 11):
/// `host` resolved with the system resolver and the first address bound
/// (`localhost` may be `::1`); `::` dual-stack on every system
/// (`set_only_v6(false)` through socket2); backlog 511. Port 0 lets the system
/// choose; read the real port from `local_addr()`.
pub async fn bind(host: &str, port: u16) -> io::Result<TcpListener> {
    let address = tokio::net::lookup_host((host, port))
        .await?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::AddrNotAvailable, format!("{host} has no address")))?;
    let domain = socket2::Domain::for_address(address);
    let socket = socket2::Socket::new(domain, socket2::Type::STREAM, Some(socket2::Protocol::TCP))?;
    if address.is_ipv6() {
        // Windows makes IPv6 sockets IPv6-only by default; Node's `::` takes
        // IPv4 too, everywhere.
        socket.set_only_v6(false)?;
    }
    // libuv sets SO_REUSEADDR on Unix so a restart can bind while old
    // connections linger in TIME_WAIT. On Windows the same flag would let
    // another program take the port, so it is left off there, as libuv does.
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.set_nonblocking(true)?;
    socket.bind(&address.into())?;
    socket.listen(BACKLOG)?;
    TcpListener::from_std(socket.into())
}

/// Reads `--tls-cert` and `--tls-key` (each whole, as PEM) into an acceptor that
/// offers only `http/1.1` (cli.md §6 step 10): a certificate chain, and a
/// PKCS#8, PKCS#1 or SEC1 key; the `ring` provider.
pub fn load_tls(files: &TlsFiles) -> Result<TlsAcceptor, StartError> {
    let read = |path: &std::path::Path, what: &str| {
        std::fs::read(path)
            .map_err(|error| StartError::new(format!("could not read the TLS {what} {} ({error})", path.display())))
    };
    let cert_pem = read(&files.cert, "certificate")?;
    let key_pem = read(&files.key, "key")?;
    let certs = CertificateDer::pem_slice_iter(&cert_pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| StartError::new(format!("{} is not a PEM certificate ({error})", files.cert.display())))?;
    if certs.is_empty() {
        return Err(StartError::new(format!("{} holds no PEM certificate", files.cert.display())));
    }
    let key = PrivateKeyDer::from_pem_slice(&key_pem)
        .map_err(|error| StartError::new(format!("{} is not a PEM private key ({error})", files.key.display())))?;
    // ring is deprecated in rustls for lacking post-quantum key exchange; it is
    // still the provider that builds on Windows without cmake or nasm
    // (ARCHITECTURE.md §7.6), and it offers what Node's TLS offers today.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| StartError::new(format!("TLS could not be set up ({error})")))?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|error| StartError::new(format!("the TLS certificate and key do not work together ({error})")))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(TlsAcceptor::from(Arc::new(config)))
}

/// A listener being served. Every connection task is tracked, so shutdown can
/// wait for them.
pub struct Serving {
    tracker: TaskTracker,
}

impl Serving {
    /// Resolves once the accept loop has stopped and every connection is gone.
    pub async fn closed(&self) {
        self.tracker.wait().await
    }
}

/// Serves `listener` with `state` until `cancel` fires: accepts connections
/// (TLS-wrapped when `tls` is set), runs each on hyper's HTTP/1.1 driver with
/// keep-alive, a 60 s header timeout and a 16 KiB header limit, and hands every
/// request to [`super::handle`] with the peer address. When `cancel` fires it
/// stops accepting and asks every connection to finish gracefully (idle ones
/// close at once). Spawns on the current runtime and returns at once.
///
/// `cancel` is normally `state.shutdown`; a second listener (the Tauri app's
/// LAN switch) can pass its own token to stop alone.
pub fn serve(
    listener: TcpListener,
    tls: Option<TlsAcceptor>,
    state: Arc<ServerState>,
    cancel: CancellationToken,
) -> Serving {
    let tracker = TaskTracker::new();
    let connections = tracker.clone();
    tracker.spawn(async move {
        loop {
            let accepted = tokio::select! {
                biased;
                _ = cancel.cancelled() => break,
                accepted = listener.accept() => accepted,
            };
            let (stream, peer) = match accepted {
                Ok(accepted) => accepted,
                Err(error) => {
                    // Out of file descriptors, or a connection reset before it
                    // was accepted: neither is a reason to stop listening. A
                    // short pause keeps a persistent error from spinning.
                    if !is_per_connection(&error) {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    continue;
                }
            };
            let _ = stream.set_nodelay(true);
            let state = Arc::clone(&state);
            let cancel = cancel.clone();
            let tls = tls.clone();
            let work = connections.clone();
            connections.spawn(async move {
                match tls {
                    None => serve_connection(stream, peer, state, cancel, work).await,
                    Some(acceptor) => {
                        let handshake = tokio::select! {
                            _ = cancel.cancelled() => return,
                            handshake = tokio::time::timeout(
                                Duration::from_millis(HEADER_TIMEOUT_MS),
                                acceptor.accept(stream),
                            ) => handshake,
                        };
                        if let Ok(Ok(stream)) = handshake {
                            serve_connection(stream, peer, state, cancel, work).await;
                        }
                    }
                }
            });
        }
        // Dropping the listener here closes it: nothing new is accepted.
        drop(listener);
        connections.close();
    });
    Serving { tracker }
}

/// Errors that belong to one connection that never was, rather than to the listener.
fn is_per_connection(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset | io::ErrorKind::Interrupted
    )
}

type ServiceFuture = Pin<Box<dyn Future<Output = Result<Response<ResponseBody>, Infallible>> + Send>>;

/// One connection, from its first request to its close.
///
/// Each request is answered on a task of its own on `work`, which shutdown
/// waits for as it does for the connections. hyper drops the future it was
/// given as soon as the client is gone, and a save is often followed by just
/// that, a tab being closed or a phone locked: the note was written and no
/// other device was told, or a session made or ended and the cached accounts
/// not re-read. On its own task the work runs to its end, as in Node, and the
/// answer nobody waits for is dropped, which ends a change stream or a bundle.
async fn serve_connection<S>(
    stream: S,
    peer: SocketAddr,
    state: Arc<ServerState>,
    cancel: CancellationToken,
    work: TaskTracker,
) where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let hints = ConnectionHints {
        abandoned: Arc::new(AtomicBool::new(false)),
        stop: cancel.clone(),
        gone: CancellationToken::new(),
    };
    let idle = Arc::new(IdleWatch::new());
    let report = Arc::new(Report::default());
    let service = {
        let hints = hints.clone();
        let idle = Arc::clone(&idle);
        let cancel = cancel.clone();
        let report = Arc::clone(&report);
        service_fn(move |mut request: Request<Incoming>| -> ServiceFuture {
            let gone = CancellationToken::new();
            request.extensions_mut().insert(ConnectionHints { gone: gone.clone(), ..hints.clone() });
            let state = Arc::clone(&state);
            let busy = IdleWatch::busy(&idle);
            let legacy = report.next_is_legacy();
            let keep_alive = wants_keep_alive(&request, legacy);
            let early = refused_early(&request, legacy);
            // Node's `requestTimeout`: the whole request must have arrived
            // within 300 s of its start, or the answer is 408.
            let expired = Arc::new(AtomicBool::new(false));
            let deadline = Instant::now() + Duration::from_millis(REQUEST_TIMEOUT_MS);
            let request = request.map(|body| Timed::new(body, deadline, Arc::clone(&expired)));
            let cancel = cancel.clone();
            let hints = hints.clone();
            // Started here, not in the future below: a request that arrives
            // whole with the end of its connection behind it is dropped by
            // hyper before that future is asked for anything.
            let answer = match early {
                Some(response) => Err(response),
                None => Ok(work.spawn(async move { super::handle(&state, request, Some(peer)).await })),
            };
            // Dropped with the future, unless there was an answer.
            let gone = gone.drop_guard();
            Box::pin(async move {
                let mut response = match answer {
                    Err(response) => response,
                    // One that panicked has said so on stderr.
                    Ok(task) => task.await.unwrap_or_else(|_| send_error(500, SOMETHING_WENT_WRONG)),
                };
                gone.disarm();
                if expired.load(Ordering::Relaxed) {
                    hints.body_abandoned();
                    response = bare(408, true);
                }
                if hints.abandoned.load(Ordering::Relaxed) {
                    // The unread rest of the body means this connection ends
                    // after the response, so the response says so.
                    let headers = response.headers_mut();
                    headers.insert(CONNECTION, HeaderValue::from_static("close"));
                    headers.remove("keep-alive");
                } else if response.headers().contains_key(CONNECTION) {
                    // The response chose its connection header itself (the
                    // change stream, a 413).
                } else if keep_alive && !cancel.is_cancelled() {
                    // Node's own headers on a response that leaves the
                    // connection open. When the server is stopping hyper says
                    // close instead.
                    let headers = response.headers_mut();
                    headers.insert(CONNECTION, HeaderValue::from_static("keep-alive"));
                    headers.insert("keep-alive", HeaderValue::from_static(KEEP_ALIVE_HEADER));
                } else if legacy {
                    // hyper was told 1.1 (see guard.rs), so it would keep the
                    // connection open; Node closes it, and says so.
                    response.headers_mut().insert(CONNECTION, HeaderValue::from_static("close"));
                }
                // The connection counts as busy until hyper has written the
                // whole body and dropped it, which for a change stream is when
                // the stream ends.
                Ok(response.map(|body| {
                    body.map_frame(move |frame| {
                        let _held = &busy;
                        frame
                    })
                    .boxed()
                }))
            })
        })
    };
    let mut builder = http1::Builder::new();
    builder
        .timer(TokioTimer::new())
        .keep_alive(true)
        .header_read_timeout(Duration::from_millis(HEADER_TIMEOUT_MS))
        .max_header_size(MAX_HEADER_BYTES)
        // Node has no count limit of its own within the 16 KiB; hyper's
        // default of 100 would answer 431 to a head Node takes.
        .max_headers(MAX_HEADER_BYTES / 4);
    let stream = Watched { inner: Guarded::new(stream, Arc::clone(&report)), idle: Arc::clone(&idle) };
    let mut connection = builder.serve_connection(TokioIo::new(stream), service);

    let mut stopping = false;
    let finished = loop {
        let wake = idle.next_check();
        tokio::select! {
            finished = poll_fn(|cx| connection.poll_without_shutdown(cx)) => break finished,
            _ = report.refused.notified(), if !stopping => {
                // A refused head: hyper finishes what came before it, then
                // the connection answers for it below.
                stopping = true;
                Pin::new(&mut connection).graceful_shutdown();
            }
            _ = cancel.cancelled(), if !stopping => {
                // An idle keep-alive connection closes at once; one in the
                // middle of a response finishes it first.
                stopping = true;
                Pin::new(&mut connection).graceful_shutdown();
            }
            _ = tokio::time::sleep_until(wake), if !stopping => {
                if idle.expired() {
                    stopping = true;
                    Pin::new(&mut connection).graceful_shutdown();
                }
            }
        }
    };
    let verdict = report.verdict();
    let mut stream = connection.into_parts().io.into_inner().inner.inner;
    let grace = Duration::from_millis(DRAIN_MS);
    if finished.is_err() {
        // The client reset, timed out or sent something unparseable; hyper
        // has already answered what could be answered. Nothing to drain. A
        // chunked body that broke its framing stopped hyper in the middle of
        // the request, before any answer, and Node's 400 is still owed.
        if verdict == Some(Verdict::BadRequest) {
            let _ = tokio::time::timeout(grace, stream.write_all(BAD_REQUEST)).await;
            let _ = tokio::time::timeout(grace, stream.shutdown()).await;
        }
        return;
    }
    match verdict {
        Some(Verdict::HangUp) => {}
        Some(Verdict::BadRequest) => {
            if tokio::time::timeout(grace, stream.write_all(BAD_REQUEST)).await.is_ok() {
                close_politely(&mut stream, true, &cancel).await;
            }
        }
        None => close_politely(&mut stream, hints.abandoned.load(Ordering::Relaxed), &cancel).await,
    }
}

/// Node's checks on a request before any of the server's own code sees it,
/// for HTTP/1.1 only: a `Host` header is required (400), and an `Expect`
/// other than `100-continue` is refused (417). Neither answer carries CORS or
/// a body; Node frames the empty body as chunked.
fn refused_early<B>(request: &Request<B>, legacy: bool) -> Option<Response<ResponseBody>> {
    if legacy {
        return None;
    }
    if !request.headers().contains_key(HOST) {
        return Some(bare(400, true));
    }
    let expect: Vec<String> = request
        .headers()
        .get_all(EXPECT)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned())
        .collect();
    if !expect.is_empty() && !asks_to_continue(&expect.join(", ")) {
        return Some(bare(417, false));
    }
    None
}

/// Node's `/(?:^|\W)100-continue(?:$|\W)/i`.
fn asks_to_continue(expect: &str) -> bool {
    let lower = expect.to_ascii_lowercase();
    let word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    lower.match_indices("100-continue").any(|(at, found)| {
        let before = lower.as_bytes()[..at].last().is_none_or(|&byte| !word(byte));
        let after = lower.as_bytes().get(at + found.len()).is_none_or(|&byte| !word(byte));
        before && after
    })
}

/// A response with nothing but a status (and `connection: close` when asked),
/// its empty body of no stated length.
fn bare(status: u16, close: bool) -> Response<ResponseBody> {
    let mut response = Response::new(super::body::unsized_empty());
    *response.status_mut() = hyper::StatusCode::from_u16(status).unwrap_or(hyper::StatusCode::BAD_REQUEST);
    if close {
        response.headers_mut().insert(CONNECTION, HeaderValue::from_static("close"));
    }
    response
}

/// `keep-alive: timeout=<seconds>`, as Node writes it.
const KEEP_ALIVE_HEADER: &str = "timeout=5";
const _: () = assert!(KEEP_ALIVE_TIMEOUT_MS == 5_000, "KEEP_ALIVE_HEADER names the idle limit");

/// Whether the connection stays open after answering `request`: HTTP/1.1
/// unless the client said close, an older version (which hyper was told is
/// 1.1, see guard.rs) only if it asked to keep it.
fn wants_keep_alive<B>(request: &Request<B>, legacy: bool) -> bool {
    let tokens = || {
        request
            .headers()
            .get_all(CONNECTION)
            .iter()
            .flat_map(|value| value.to_str().unwrap_or("").split(','))
            .map(|token| token.trim().to_ascii_lowercase())
    };
    let asked = || tokens().any(|token| token == "keep-alive") && !tokens().any(|token| token == "close");
    match request.version() {
        Version::HTTP_11 if legacy => asked(),
        Version::HTTP_11 => !tokens().any(|token| token == "close"),
        Version::HTTP_10 => asked(),
        _ => false,
    }
}

/// Node closes a keep-alive connection that sits idle for 5 s after a response
/// (`keepAliveTimeout`). hyper's only timer is the 60 s one for reading a head,
/// so the connection keeps this instead: how many responses are still being
/// written, when the last one finished, and when the client last sent a byte.
/// A connection is idle once nothing is being written and nothing has arrived
/// since the last response; a fresh connection is left to the head timeout, as
/// in Node.
struct IdleWatch {
    busy: AtomicUsize,
    times: Mutex<IdleTimes>,
}

struct IdleTimes {
    last_done: Option<Instant>,
    last_read: Instant,
}

/// Held by a response body: while any exists, the connection is busy.
struct Busy(Arc<IdleWatch>);

impl Drop for Busy {
    fn drop(&mut self) {
        let mut times = self.0.times.lock().unwrap_or_else(|poison| poison.into_inner());
        times.last_done = Some(Instant::now());
        self.0.busy.fetch_sub(1, Ordering::SeqCst);
    }
}

impl IdleWatch {
    fn new() -> Self {
        IdleWatch {
            busy: AtomicUsize::new(0),
            times: Mutex::new(IdleTimes { last_done: None, last_read: Instant::now() }),
        }
    }

    fn busy(this: &Arc<Self>) -> Busy {
        this.busy.fetch_add(1, Ordering::SeqCst);
        Busy(Arc::clone(this))
    }

    fn read(&self) {
        self.times.lock().unwrap_or_else(|poison| poison.into_inner()).last_read = Instant::now();
    }

    /// When the connection has been idle since, or `None` while it is not idle.
    fn idle_since(&self) -> Option<Instant> {
        if self.busy.load(Ordering::SeqCst) > 0 {
            return None;
        }
        let times = self.times.lock().unwrap_or_else(|poison| poison.into_inner());
        times.last_done.filter(|&done| times.last_read <= done)
    }

    /// When to look again: the moment the idle limit runs out if the connection
    /// is idle now, and otherwise one limit from now, since a response finishing
    /// does not wake the connection's task.
    fn next_check(&self) -> Instant {
        let limit = Duration::from_millis(KEEP_ALIVE_TIMEOUT_MS);
        match self.idle_since() {
            Some(since) => since + limit,
            None => Instant::now() + limit,
        }
    }

    fn expired(&self) -> bool {
        self.idle_since().is_some_and(|since| since.elapsed() >= Duration::from_millis(KEEP_ALIVE_TIMEOUT_MS))
    }
}

/// The connection's stream, noting each read that brings bytes.
struct Watched<S> {
    inner: S,
    idle: Arc<IdleWatch>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Watched<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let polled = Pin::new(&mut self.inner).poll_read(cx, buf);
        if matches!(polled, Poll::Ready(Ok(()))) && buf.filled().len() > before {
            self.idle.read();
        }
        polled
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Watched<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }
}

/// Ends a connection hyper is done with. The write half is shut first, so the
/// client reads everything sent, including the last answer, before it sees the
/// end. When a request body was refused unread or part-way, what the client is
/// still sending is read and thrown away: closing with unread bytes in the
/// kernel's buffer makes Linux send RST, which breaks the client's sending and
/// can destroy the answer before the client has read it. A browser looks for the
/// answer only once it has sent everything, so this goes on for as long as
/// something arrives, up to [`DRAIN_TOTAL_MS`] and [`DRAIN_BYTES`]: nobody can
/// make the server read without end. A server that stops waits no longer than
/// [`DRAIN_MS`].
async fn close_politely<S>(stream: &mut S, drain: bool, stopping: &CancellationToken)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let grace = Duration::from_millis(DRAIN_MS);
    if tokio::time::timeout(grace, stream.shutdown()).await.is_err() || !drain {
        return;
    }
    let read = async {
        let mut sink = vec![0u8; 64 * 1024];
        let mut left = DRAIN_BYTES;
        while let Ok(Ok(length @ 1..)) = tokio::time::timeout(grace, stream.read(&mut sink)).await {
            left = left.saturating_sub(length as u64);
            if left == 0 {
                break;
            }
        }
    };
    tokio::select! {
        () = read => {}
        () = tokio::time::sleep(Duration::from_millis(DRAIN_TOTAL_MS)) => {}
        () = async { stopping.cancelled().await; tokio::time::sleep(grace).await } => {}
    }
}

/// The sign-in limiter's address key for a peer (http.md §6.2 step 6):
/// `socket.remoteAddress` as Node writes it (`127.0.0.1`, `::1`,
/// `::ffff:1.2.3.4` on a dual-stack listener), or `unknown`.
pub(super) fn address_key(peer: Option<SocketAddr>) -> String {
    match peer {
        Some(peer) => peer.ip().to_string(),
        None => "unknown".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{HistoryOptions, ServerConfig, WatchMode};
    use std::net::{Ipv4Addr, Ipv6Addr};
    use std::path::PathBuf;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::net::TcpStream;

    const TOKEN: &str = "a-static-token-that-is-long-enough-to-pass";

    fn state(dist: PathBuf) -> Arc<ServerState> {
        ServerState::new(&ServerConfig {
            vault: PathBuf::from("/nowhere/vault"),
            token: TOKEN.into(),
            accounts_file: None,
            dist_dir: dist,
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

    #[test]
    fn address_keys_are_written_as_node_writes_them() {
        let v4 = SocketAddr::from((Ipv4Addr::new(127, 0, 0, 1), 1));
        assert_eq!(address_key(Some(v4)), "127.0.0.1");
        let mapped = SocketAddr::from((Ipv4Addr::new(192, 168, 1, 20).to_ipv6_mapped(), 1));
        assert_eq!(address_key(Some(mapped)), "::ffff:192.168.1.20");
        let v6 = SocketAddr::from((Ipv6Addr::LOCALHOST, 1));
        assert_eq!(address_key(Some(v6)), "::1");
        let long = SocketAddr::from(("2001:db8:0:0:0:0:0:1".parse::<Ipv6Addr>().unwrap(), 1));
        assert_eq!(address_key(Some(long)), "2001:db8::1");
        assert_eq!(address_key(None), "unknown");
    }

    /// A server on an OS-chosen port, and its address.
    async fn running(dist: PathBuf) -> (Arc<ServerState>, SocketAddr, Serving) {
        let listener = bind("127.0.0.1", 0).await.unwrap();
        let address = listener.local_addr().unwrap();
        let state = state(dist);
        let serving = serve(listener, None, Arc::clone(&state), state.shutdown.clone());
        (state, address, serving)
    }

    /// Reads one response head and its fixed-length body.
    async fn read_response<R: AsyncRead + Unpin>(reader: &mut BufReader<R>) -> (String, String) {
        let mut head = String::new();
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).await.unwrap() > 0, "connection closed mid-head: {head}");
            if line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        let length = head
            .lines()
            .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length: ").map(|v| v.trim().to_string()))
            .map(|v| v.parse::<usize>().unwrap())
            .unwrap_or(0);
        let mut body = vec![0u8; length];
        reader.read_exact(&mut body).await.unwrap();
        (head, String::from_utf8(body).unwrap())
    }

    #[tokio::test]
    async fn binds_port_zero_and_answers_http_1_1_with_a_date() {
        let (state, address, serving) = running(PathBuf::from("/nowhere/dist")).await;
        assert_ne!(address.port(), 0);
        let stream = TcpStream::connect(address).await.unwrap();
        let mut reader = BufReader::new(stream);
        reader.get_mut().write_all(b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let (head, body) = read_response(&mut reader).await;
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        assert!(head.to_ascii_lowercase().contains("\r\ndate: "), "{head}");
        assert_eq!(body, r#"{"ok":true,"service":"spacelink"}"#);

        // The same connection serves a second request (keep-alive), and HEAD
        // keeps the length but sends no body.
        reader.get_mut().write_all(b"HEAD /api/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let mut head = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        assert!(head.contains("content-length: 33"), "{head}");
        reader.get_mut().write_all(b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let (head, _) = read_response(&mut reader).await;
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");

        state.shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(2), serving.closed()).await.expect("idle connections close at once");
        // Nothing is accepted any more.
        assert!(TcpStream::connect(address).await.is_err());
    }

    #[tokio::test]
    async fn a_keep_alive_connection_says_so_and_closes_after_five_idle_seconds() {
        let (_state, address, _serving) = running(PathBuf::from("/nowhere/dist")).await;
        let stream = TcpStream::connect(address).await.unwrap();
        let mut reader = BufReader::new(stream);
        reader.get_mut().write_all(b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let (head, _) = read_response(&mut reader).await;
        assert!(head.contains("\r\nconnection: keep-alive\r\n"), "{head}");
        assert!(head.contains("\r\nkeep-alive: timeout=5\r\n"), "{head}");

        // Still open well inside the limit, and a second request restarts it.
        tokio::time::sleep(Duration::from_millis(3_000)).await;
        reader.get_mut().write_all(b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
        let (head, _) = read_response(&mut reader).await;
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        let answered = Instant::now();
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(8), reader.read_to_end(&mut rest)).await.expect("closed").unwrap();
        let idle = answered.elapsed();
        assert!(rest.is_empty());
        assert!(idle >= Duration::from_millis(4_900) && idle < Duration::from_millis(6_500), "{idle:?}");

        // A client that asks to close gets no keep-alive headers.
        let stream = TcpStream::connect(address).await.unwrap();
        let mut reader = BufReader::new(stream);
        reader.get_mut().write_all(b"GET /api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").await.unwrap();
        let (head, _) = read_response(&mut reader).await;
        assert!(head.contains("\r\nconnection: close\r\n"), "{head}");
        assert!(!head.contains("keep-alive"), "{head}");
    }

    #[tokio::test]
    async fn an_oversized_note_gets_its_413_and_the_rest_is_never_a_request() {
        let (state, address, serving) = running(PathBuf::from("/nowhere/dist")).await;
        let stream = TcpStream::connect(address).await.unwrap();
        let (read_half, mut write_half) = stream.into_split();
        let size = super::super::MAX_BODY_BYTES + 1024 * 1024;
        // Chunked, so the server cannot refuse it from a declared length and has
        // to count; and the body itself looks like a request, which must never run.
        let head = format!(
            "PUT /api/file?path=Big.md HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {TOKEN}\r\nTransfer-Encoding: chunked\r\n\r\n"
        );
        let writer = tokio::spawn(async move {
            write_half.write_all(head.as_bytes()).await?;
            let piece = b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n".repeat(1700);
            let mut sent = 0;
            while sent < size {
                write_half.write_all(format!("{:x}\r\n", piece.len()).as_bytes()).await?;
                write_half.write_all(&piece).await?;
                write_half.write_all(b"\r\n").await?;
                sent += piece.len();
            }
            write_half.write_all(b"0\r\n\r\n").await?;
            write_half.shutdown().await?;
            io::Result::Ok(())
        });
        let mut reader = BufReader::new(read_half);
        let (head, body) = read_response(&mut reader).await;
        assert!(head.starts_with("HTTP/1.1 413"), "{head}");
        assert!(head.contains("connection: close"), "{head}");
        assert_eq!(body, r#"{"error":"That file is too large to sync."}"#);
        // After the 413 the server only reads and discards, then the stream ends:
        // no second response is parsed out of the body.
        let mut rest = Vec::new();
        reader.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty(), "the body was parsed as requests: {}", String::from_utf8_lossy(&rest));
        let _ = writer.await;
        state.shutdown.cancel();
        serving.closed().await;
    }

    /// A client that has been refused and goes on sending, `piece` at a time.
    /// Gives when the server had enough, or panics after `most`.
    async fn sends_on_and_on(piece: usize, pause: Duration, most: Duration, stop: Option<Duration>) -> Duration {
        let (state, address, serving) = running(PathBuf::from("/nowhere/dist")).await;
        let mut stream = TcpStream::connect(address).await.unwrap();
        let head = "PUT /api/file?path=Big.md HTTP/1.1\r\nHost: x\r\nContent-Length: 99999999999\r\n\r\n";
        stream.write_all(head.as_bytes()).await.unwrap();
        let mut reader = BufReader::new(stream);
        let (head, body) = read_response(&mut reader).await;
        assert!(head.starts_with("HTTP/1.1 401"), "{head}");
        assert!(head.contains("\r\nconnection: close\r\n"), "{head}");
        assert_eq!(body, r#"{"error":"A valid access token is required."}"#);
        let began = Instant::now();
        if let Some(after) = stop {
            let state = Arc::clone(&state);
            tokio::spawn(async move {
                tokio::time::sleep(after).await;
                state.shutdown.cancel();
            });
        }
        let piece = vec![b'x'; piece];
        let ended = tokio::time::timeout(most, async {
            while reader.get_mut().write_all(&piece).await.is_ok() {
                tokio::time::sleep(pause).await;
            }
        });
        ended.await.expect("the server reads without end");
        let took = began.elapsed();
        state.shutdown.cancel();
        tokio::time::timeout(Duration::from_secs(3), serving.closed()).await.expect("the connection is gone");
        took
    }

    #[tokio::test]
    async fn a_stranger_cannot_make_the_server_read_without_end() {
        let took = sends_on_and_on(1024 * 1024, Duration::ZERO, Duration::from_secs(60), None).await;
        assert!(took > Duration::ZERO);
        // Nor keep it from stopping, by sending a little now and then.
        let began = Instant::now();
        let soon = Some(Duration::from_millis(3_000));
        sends_on_and_on(16, Duration::from_millis(50), Duration::from_secs(10), soon).await;
        // Until then what still arrives is read, longer than one pause may last.
        assert!(began.elapsed() > Duration::from_millis(3_000));
    }

    #[tokio::test]
    async fn oversized_headers_get_431() {
        let (state, address, serving) = running(PathBuf::from("/nowhere/dist")).await;
        let mut stream = TcpStream::connect(address).await.unwrap();
        let big = "x".repeat(MAX_HEADER_BYTES + 10);
        stream.write_all(format!("GET / HTTP/1.1\r\nHost: x\r\nX-Big: {big}\r\n\r\n").as_bytes()).await.unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).await.unwrap();
        assert!(line.starts_with("HTTP/1.1 431"), "{line}");
        state.shutdown.cancel();
        serving.closed().await;
    }

    #[tokio::test]
    async fn shutdown_ends_an_open_change_stream_cleanly() {
        let (state, address, serving) = running(PathBuf::from("/nowhere/dist")).await;
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream
            .write_all(
                format!("GET /api/events?token={TOKEN} HTTP/1.1\r\nHost: x\r\nOrigin: http://a.example\r\n\r\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        let mut reader = BufReader::new(stream);
        let mut head = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(head.contains("content-type: text/event-stream; charset=utf-8"), "{head}");
        assert!(head.contains("connection: keep-alive"), "{head}");
        assert!(head.contains("transfer-encoding: chunked"), "{head}");
        assert!(head.contains("access-control-allow-origin: http://a.example"), "{head}");
        let mut size = String::new();
        reader.read_line(&mut size).await.unwrap();
        let mut chunk = vec![0u8; usize::from_str_radix(size.trim(), 16).unwrap() + 2];
        reader.read_exact(&mut chunk).await.unwrap();
        assert_eq!(&chunk, b": connected\n\n\r\n");

        // What `RunningServer::shutdown` does: cancel, then end the streams.
        state.shutdown.cancel();
        state.vaults.end_streams();
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(2), reader.read_to_end(&mut rest)).await.unwrap().unwrap();
        // The chunked body ends with its terminating chunk, not a reset.
        assert!(rest.ends_with(b"0\r\n\r\n"), "{:?}", String::from_utf8_lossy(&rest));
        tokio::time::timeout(Duration::from_secs(2), serving.closed()).await.unwrap();
    }

    #[tokio::test]
    async fn dual_stack_binds_take_ipv4_clients() {
        let Ok(listener) = bind("::", 0).await else { return };
        let port = listener.local_addr().unwrap().port();
        let accept = tokio::spawn(async move { listener.accept().await.map(|(_, peer)| peer) });
        let client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await;
        if client.is_err() {
            // A machine with IPv4-mapped addresses turned off system-wide.
            return;
        }
        let peer = accept.await.unwrap().unwrap();
        assert_eq!(address_key(Some(peer)), "::ffff:127.0.0.1");
    }

    #[test]
    fn missing_tls_files_are_a_start_error() {
        let files = TlsFiles { cert: PathBuf::from("/nowhere/cert.pem"), key: PathBuf::from("/nowhere/key.pem") };
        let error = load_tls(&files).err().unwrap();
        assert!(error.message.contains("/nowhere/cert.pem"), "{}", error.message);
        let dir = tempfile::tempdir().unwrap();
        let cert = dir.path().join("cert.pem");
        std::fs::write(&cert, "not a certificate").unwrap();
        let key = dir.path().join("key.pem");
        std::fs::write(&key, "not a key").unwrap();
        let error = load_tls(&TlsFiles { cert, key }).err().unwrap();
        assert!(error.message.contains("cert.pem"), "{}", error.message);
    }
}
