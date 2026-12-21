//! The listener and the connections (http.md §1, §2.4; cli.md §6 steps 10-11,
//! §10.1).
//!
//! Why hand-rolled on hyper's `http1` connection rather than `axum::serve`:
//! - HTTP/1.1 only, always (the change stream's `connection: keep-alive` header
//!   is illegal on HTTP/2), and no ALPN `h2` on TLS;
//! - after a 413 the connection must half-close and drain the unread body
//!   before closing, or Linux answers the client's next bytes with RST and the
//!   413 is lost (http.md §2.4) — that needs the socket back from hyper
//!   (`Connection::without_shutdown`);
//! - shutdown closes idle keep-alive connections at once and waits for busy
//!   ones (`Connection::graceful_shutdown`), with a 2 s cap.

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;

use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::common::{ServerState, StartError, TlsFiles};

/// Binds `host:port` as Node's `listen(port, host)` does (cli.md §6 step 11):
/// `host` resolved with the system resolver and the first address bound
/// (`localhost` may be `::1`); `::` dual-stack on every system
/// (`set_only_v6(false)` through socket2); backlog 511. Port 0 lets the system
/// choose; read the real port from `local_addr()`.
pub async fn bind(host: &str, port: u16) -> io::Result<TcpListener> {
    let _ = (host, port);
    todo!("http: cli.md §6 step 11")
}

/// Reads `--tls-cert` and `--tls-key` (each whole, as PEM) into an acceptor that
/// offers only `http/1.1` (cli.md §6 step 10): a certificate chain, and a
/// PKCS#8, PKCS#1 or SEC1 key; the `ring` provider.
pub fn load_tls(files: &TlsFiles) -> Result<TlsAcceptor, StartError> {
    let _ = files;
    todo!("http: cli.md §6 step 10")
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
    let _ = (listener, tls, state, cancel);
    todo!("http: http.md §1, §2.4")
}

/// The sign-in limiter's address key for a peer (http.md §6.2 step 6):
/// `socket.remoteAddress` as Node writes it (`127.0.0.1`, `::1`,
/// `::ffff:1.2.3.4` on a dual-stack listener), or `unknown`.
pub(super) fn address_key(peer: Option<SocketAddr>) -> String {
    let _ = peer;
    todo!("http: http.md §6.2 step 6")
}
