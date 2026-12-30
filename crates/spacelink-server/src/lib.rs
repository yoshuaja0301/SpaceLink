//! The SpaceLink sync server, ported from `server/*.mjs` to Rust so it can run
//! inside the Tauri desktop app as well as on its own. It is a drop-in
//! replacement for the Node server: same HTTP API, same files on disk, same
//! command line. docs/rust-port/ holds the spec; ARCHITECTURE.md there maps the
//! modules below to it.
//!
//! - [`common`]: shared types and JavaScript-compatible helpers (finished).
//! - [`config`]: the command line (owner: cli).
//! - [`vault`]: the vault on disk (owner: vault).
//! - [`accounts`]: accounts, sessions, scrypt, the sign-in limiter (owner: accounts).
//! - [`access`]: the rules on who may see and change what.
//! - [`history`]: every change, with who made it and the text before.
//! - [`keys`]: the keys of AIs and people, and the rules for AI apps.
//! - [`proposals`]: changes that AIs suggest, which wait until a person decides.
//! - [`meaning`]: search by meaning, with a language model kept on this machine.
//! - [`models`]: the AI models somebody connects, and answers from the notes.
//! - [`feed`]: per-folder contexts, echo suppression, watchers, listeners (owner: feed).
//! - [`http`]: the listener, routing, every endpoint (owner: http, who also owns this file).
//!
//! The command line and the Tauri app both start a server with [`start`] and
//! stop it with [`RunningServer::shutdown`].

pub mod access;
pub mod accounts;
pub mod common;
pub mod config;
pub mod feed;
pub mod history;
pub mod http;
pub mod keys;
pub mod meaning;
pub mod models;
pub mod proposals;
pub mod vault;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

pub use common::{HistoryOptions, ServerConfig, ServerState, StartError, TlsFiles, WatchMode};

/// Starts a server: makes the vault folder if it is missing, reads the TLS files
/// if any, binds the address, starts watching the folder and serves. Returns
/// once the server is listening; it then runs on the current tokio runtime until
/// [`RunningServer::shutdown`].
///
/// The folder is watched only once the address is this server's. With the watch
/// its history begins, and one that could not start (the port is taken) would
/// leave files in the folder, beside those of the server that has the port.
pub async fn start(config: ServerConfig) -> Result<RunningServer, StartError> {
    let state = ServerState::new(&config);
    let primary = Arc::clone(state.vaults.primary());
    primary.store().ensure_root().await.map_err(|error| {
        StartError::new(format!("could not make the vault folder {} ({error})", config.vault.display()))
    })?;
    raise_open_file_limit();
    state.models.tidy();
    let tls = config.tls.as_ref().map(http::load_tls).transpose()?;
    let listener = http::bind(&config.host, config.port).await.map_err(|error| {
        StartError::io(format!("could not listen on {}:{} ({error})", config.host, config.port), &error)
    })?;
    let local_addr = listener.local_addr()?;
    state.vaults.start_watching(state.shutdown.child_token(), config.watch_mode);
    let serving = http::serve(listener, tls, Arc::clone(&state), state.shutdown.clone());
    Ok(RunningServer { state, local_addr, serving })
}

/// Raises this process's open-file limit to its hard limit, as Node does at
/// start (`PlatformInit` in node.cc), searching for the highest value the
/// system takes when the hard limit is unlimited (macOS refuses more than
/// `OPEN_MAX` there). Every connection, change stream and file being read
/// holds a descriptor, and the usual soft limit of 256 (macOS) or 1024
/// (Linux) is reached by a few hundred devices and browser tabs.
pub fn raise_open_file_limit() {
    #[cfg(unix)]
    // SAFETY: getrlimit and setrlimit only read and write the struct passed.
    unsafe {
        let mut limit = std::mem::zeroed::<libc::rlimit>();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 || limit.rlim_cur == limit.rlim_max {
            return;
        }
        let (mut low, mut high) = (limit.rlim_cur, 1 << 20);
        if limit.rlim_max != libc::RLIM_INFINITY {
            low = limit.rlim_max;
            high = limit.rlim_max;
        }
        loop {
            limit.rlim_cur = low + (high - low) / 2;
            if libc::setrlimit(libc::RLIMIT_NOFILE, &limit) != 0 {
                high = limit.rlim_cur;
            } else {
                low = limit.rlim_cur;
            }
            if low + 1 >= high {
                break;
            }
        }
    }
}

/// A server that is listening.
pub struct RunningServer {
    state: Arc<ServerState>,
    local_addr: SocketAddr,
    serving: http::Serving,
}

impl RunningServer {
    /// The address actually bound: with port 0, the port the system chose.
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// The shared state, for a second listener over the same vaults (tauri.md §3.3).
    pub fn state(&self) -> &Arc<ServerState> {
        &self.state
    }

    /// The first step of [`Self::shutdown`], without waiting for anything: every
    /// listener over this state, a second one too, stops accepting, and from now
    /// on a change to the vault is answered 503, nothing is searched by meaning, and
    /// no AI model is asked. A download of the model for that search is broken off,
    /// and so is every answer.
    pub fn begin_stopping(&self) {
        self.state.shutdown.cancel();
        self.state.meaning.close();
    }

    /// Stops the server (cli.md §10.1, tauri.md §3.3): the watchers stop and the
    /// listener stops accepting; every open change stream is ended cleanly; idle
    /// keep-alive connections close at once and busy ones are given up to 2 s.
    /// Meanwhile what the history still has only in memory is written down, within
    /// the same 2 s. Safe to call more than once (cli.md quirk 7).
    pub async fn shutdown(&self) {
        self.begin_stopping();
        self.state.vaults.end_streams();
        let state = Arc::clone(&self.state);
        // Beside the requests that still end, so that a drive that no longer
        // answers keeps nobody waiting twice. A closed history writes down what
        // one of them changes before it is changed, and needs no closing after.
        let written = tokio::task::spawn_blocking(move || state.vaults.close_histories());
        let grace = Duration::from_millis(http::SHUTDOWN_GRACE_MS);
        let _ = tokio::time::timeout(grace, async {
            tokio::join!(self.serving.closed(), written, self.state.meaning.let_go(), self.state.models.close())
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(vault: &std::path::Path, port: u16) -> ServerConfig {
        ServerConfig {
            vault: vault.to_path_buf(),
            token: "a-token-that-is-long-enough-for-the-test".into(),
            accounts_file: None,
            dist_dir: vault.join("no-dist"),
            host: "127.0.0.1".into(),
            port,
            tls: None,
            watch_mode: WatchMode::platform_default(),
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
        }
    }

    /// The desktop app falls back to a port the system picks only when the
    /// saved one is taken, so a taken port must be told apart from any other
    /// failure to start.
    #[tokio::test]
    async fn a_taken_port_says_so() {
        let vault = tempfile::tempdir().unwrap();
        let first = start(config(vault.path(), 0)).await.unwrap();
        let port = first.local_addr().port();
        let error = match start(config(vault.path(), port)).await {
            Ok(_) => panic!("two servers bound 127.0.0.1:{port}"),
            Err(error) => error,
        };
        assert!(error.is_addr_in_use(), "{error:?}");
        assert!(error.message.starts_with(&format!("could not listen on 127.0.0.1:{port} (")), "{}", error.message);
        first.shutdown().await;
    }

    /// `Host::restart` onto another folder: shutdown, then a new server on the
    /// same port. A save still arriving on the old server's connection must not
    /// land in the folder just left with a 200, or the device drops the note at
    /// its next catch-up against the new folder.
    #[tokio::test]
    async fn a_save_still_arriving_when_the_server_restarts_onto_another_folder_is_refused() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let base = tempfile::tempdir().unwrap();
        let (old, new) = (base.path().join("old-folder"), base.path().join("new-folder"));
        let token = config(&old, 0).token;
        let first = start(config(&old, 0)).await.unwrap();
        let port = first.local_addr().port();
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let body = "text typed on PC 2";
        let head = format!(
            "PUT /api/file?path=Typed.md HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(&body.as_bytes()[..5]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        first.shutdown().await;
        let second = start(config(&new, port)).await.unwrap();
        stream.write_all(&body.as_bytes()[5..]).await.unwrap();
        let mut answer = vec![0u8; 4096];
        let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut answer)).await.unwrap().unwrap();
        let answer = String::from_utf8_lossy(&answer[..read]).to_string();
        assert!(answer.starts_with("HTTP/1.1 503 "), "{answer}");
        assert!(!old.join("Typed.md").exists(), "the save landed in the folder the vault had just left");
        second.shutdown().await;
    }

    #[test]
    fn other_start_errors_are_not_a_taken_port() {
        assert!(!StartError::new("could not read the TLS key").is_addr_in_use());
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(!StartError::from(denied).is_addr_in_use());
        let taken = std::io::Error::from(std::io::ErrorKind::AddrInUse);
        assert!(StartError::from(taken).is_addr_in_use());
    }
}
