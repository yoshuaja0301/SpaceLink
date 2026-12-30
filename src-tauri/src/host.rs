//! The sync server inside the app, without any window: the loopback server the
//! main window talks to, and the second listener that shares this PC's notes
//! with other PCs. Plain tokio, so it is tested without Tauri (tests/host.rs).
//!
//! - The loopback server listens on `127.0.0.1:<port>`, the saved port. Only
//!   when that port is taken or refused does it fall back, to the first free
//!   one of [`FALLBACK_PORTS`], else to one the system picks; the caller then
//!   saves the new one (the web app's origin includes the port).
//! - Sharing adds a listener on `0.0.0.0:<share port>` over the same server
//!   state (the same vault, change streams and sign-in limits), with its own
//!   stop token, so it can be turned off while the loopback server keeps
//!   running (docs/rust-port/tauri.md §3.3).
//! - A new token, a new folder, or other limits of the history, restarts the server on the same port and
//!   brings sharing back if it was on. If another program took the port while
//!   the server was down, it falls back as at launch; the caller reads
//!   [`Host::port`] again and moves the window.

use std::fmt;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use spacelink_server::common::rules::{is_hidden, is_skipped};
use spacelink_server::common::{ActorKind, Via};
use spacelink_server::config::{ConfigPaths, load_or_create_device};
use spacelink_server::history::Query;
use spacelink_server::{
    HistoryOptions, RunningServer, ServerConfig, ServerState, StartError, WatchMode, http, proposals,
};
use tokio_util::sync::CancellationToken;

/// The longest the share listener is given to close its connections.
const SHARE_STOP_GRACE: Duration = Duration::from_millis(http::SHUTDOWN_GRACE_MS);

/// What the host serves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostOptions {
    /// The notes folder. Made if it is missing.
    pub vault: PathBuf,
    /// The access token, for this PC's window and for other PCs.
    pub token: String,
    /// The built web app.
    pub dist_dir: PathBuf,
    /// The loopback port to ask for; 0 lets the system choose.
    pub port: u16,
    /// Where the keys of people and AIs live, with the rules of the AI apps on
    /// this PC. Read again when it changes. `None`: there are none.
    pub keys_file: Option<PathBuf>,
    /// Where the AI models live that somebody connected, with their keys. `None`:
    /// there are none, and nobody can connect one.
    pub models_file: Option<PathBuf>,
    /// The folders the reader hid from AI apps. No model gets to see them either.
    pub hidden_from_ais: Vec<String>,
    /// How long old versions of the notes are kept, and how much room they take.
    pub history: HistoryOptions,
}

/// Why sharing could not be turned on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareError {
    /// Another program (or another SpaceLink) already listens on that port.
    InUse { port: u16 },
    /// The port is the one this PC's own window uses.
    OwnPort { port: u16 },
    /// Anything else, as the system put it.
    Other { port: u16, message: String },
}

impl fmt::Display for ShareError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ShareError::InUse { port } => write!(
                f,
                "Port {port} is already in use by another program on this PC, so other PCs cannot connect. \
                 Choose another port, or close the program that uses it."
            ),
            ShareError::OwnPort { port } => {
                write!(f, "Port {port} is the one SpaceLink uses inside this PC. Choose another port for sharing.")
            }
            ShareError::Other { port, message } => {
                write!(f, "SpaceLink could not open port {port} for other PCs ({message}).")
            }
        }
    }
}

impl std::error::Error for ShareError {}

struct ShareListener {
    addr: SocketAddr,
    stop: CancellationToken,
    serving: http::Serving,
}

/// The running server, and the share listener when sharing is on.
pub struct Host {
    options: HostOptions,
    server: RunningServer,
    share: Option<ShareListener>,
}

impl Host {
    /// Starts the loopback server. Falls back to another port only when
    /// `options.port` is taken or refused; read the port actually used from
    /// [`Host::port`].
    pub async fn start(options: HostOptions) -> Result<Host, StartError> {
        let server = start_server(&options).await?;
        let options = HostOptions { port: server.local_addr().port(), ..options };
        Ok(Host { options, server, share: None })
    }

    /// The loopback port.
    pub fn port(&self) -> u16 {
        self.options.port
    }

    /// The token the server accepts.
    pub fn token(&self) -> &str {
        &self.options.token
    }

    /// The notes folder.
    pub fn vault(&self) -> &Path {
        &self.options.vault
    }

    /// How long old versions are kept, and how much room they take.
    pub fn history(&self) -> HistoryOptions {
        self.options.history
    }

    /// Hides these folders from every AI from now on, instead of those before.
    /// Nothing is restarted for it.
    pub fn hide_from_ais(&mut self, folders: Vec<String>) {
        self.options.hidden_from_ais.clone_from(&folders);
        self.server.state().hide_from_ais(folders);
    }

    /// What the server's requests share, for asking it something (see [`ai_apps`]).
    pub fn server(&self) -> Arc<ServerState> {
        Arc::clone(self.server.state())
    }

    /// Where the share listener listens, while sharing is on.
    pub fn share_addr(&self) -> Option<SocketAddr> {
        self.share.as_ref().map(|share| share.addr)
    }

    /// Shares this PC's notes on `0.0.0.0:<port>` (0 lets the system choose).
    /// Already sharing on that port does nothing; sharing on another port
    /// moves the listener. The old listener is stopped only once the new port
    /// is open, so a port that cannot be used leaves sharing as it was.
    pub async fn share(&mut self, port: u16) -> Result<SocketAddr, ShareError> {
        if let Some(share) = &self.share
            && port != 0
            && share.addr.port() == port
        {
            return Ok(share.addr);
        }
        if port != 0 && port == self.options.port {
            return Err(ShareError::OwnPort { port });
        }
        let listener = http::bind("0.0.0.0", port).await.map_err(|error| match error.kind() {
            std::io::ErrorKind::AddrInUse => ShareError::InUse { port },
            _ => ShareError::Other { port, message: error.to_string() },
        })?;
        let addr = listener.local_addr().map_err(|error| ShareError::Other { port, message: error.to_string() })?;
        self.stop_sharing().await;
        let state = Arc::clone(self.server.state());
        let stop = state.shutdown.child_token();
        let serving = http::serve(listener, None, state, stop.clone());
        self.share = Some(ShareListener { addr, stop, serving });
        Ok(addr)
    }

    /// Stops sharing: the share listener stops accepting, its change streams
    /// end, and its connections are given up to 2 s to finish. The loopback
    /// server keeps running.
    pub async fn stop_sharing(&mut self) {
        if let Some(share) = self.share.take() {
            share.stop.cancel();
            let _ = tokio::time::timeout(SHARE_STOP_GRACE, share.serving.closed()).await;
        }
    }

    /// Restarts the server with `token` and `vault` on the same port (or, if
    /// that was taken meanwhile, another one: read [`Host::port`] again), and
    /// shares again on the same port if sharing was on. Every client of the
    /// old token is signed out. If the new server cannot start, the old one is
    /// started again and the error is returned.
    ///
    /// The share result is returned separately: the server itself is up even
    /// when the share port could not be opened again.
    pub async fn restart(
        &mut self,
        token: String,
        vault: PathBuf,
    ) -> Result<Option<Result<SocketAddr, ShareError>>, StartError> {
        self.start_over(HostOptions { token, vault, ..self.options.clone() }).await
    }

    /// Restarts the server, as [`Host::restart`] does, so that it keeps old
    /// versions by `history`. The token stays, so nobody is signed out.
    pub async fn keep_history(
        &mut self,
        history: HistoryOptions,
    ) -> Result<Option<Result<SocketAddr, ShareError>>, StartError> {
        self.start_over(HostOptions { history, ..self.options.clone() }).await
    }

    async fn start_over(&mut self, wanted: HostOptions) -> Result<Option<Result<SocketAddr, ShareError>>, StartError> {
        let share_port = self.share_addr().map(|addr| addr.port());
        self.stop_all().await;
        match start_server(&wanted).await {
            Ok(server) => {
                self.options = HostOptions { port: server.local_addr().port(), ..wanted };
                self.server = server;
            }
            Err(error) => {
                // Put the old server back, so the window keeps working.
                if let Ok(server) = start_server(&self.options).await {
                    self.options.port = server.local_addr().port();
                    self.server = server;
                    if let Some(port) = share_port {
                        let _ = self.share(port).await;
                    }
                }
                return Err(error);
            }
        }
        Ok(match share_port {
            Some(port) => Some(self.share(port).await),
            None => None,
        })
    }

    /// Stops everything: sharing, then the server (each bounded by 2 s).
    pub async fn shutdown(&mut self) {
        self.stop_all().await;
    }

    /// Sharing's connections are given time to finish first, and a save ending
    /// in that time would land in a folder that is being left, with a 200: the
    /// device then drops the note when it next looks at the new folder. So
    /// changes are refused before anything is waited for.
    async fn stop_all(&mut self) {
        self.server.begin_stopping();
        self.stop_sharing().await;
        self.server.shutdown().await;
    }
}

/// An AI app on this PC, or on another one that has the access token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AiApp {
    /// What it calls itself, and its rules go by.
    pub id: String,
    pub name: String,
}

/// How many of the AIs' last changes are looked at for [`ai_apps`], and how many
/// of their last suggestions.
const LOOKED_AT: usize = 1000;

/// The AI apps that changed a note lately, or suggested a change, the last one
/// first. One that has to ask first may never have changed anything. None when
/// the history does not answer: they are only a help for choosing one.
pub async fn ai_apps(server: &ServerState) -> Vec<AiApp> {
    let asked = server.vaults.primary().store().ask_history(|history| {
        let query = Query { kind: Some(ActorKind::Ai), limit: LOOKED_AT, ..Query::default() };
        let changes = history.list(&query, &|_| true)?.entries.into_iter().map(|one| (one.entry.time, one.entry.actor));
        let query = proposals::Query { limit: LOOKED_AT, ..proposals::Query::default() };
        let suggested = history.suggestions(&query, &|_| true, None).unwrap_or_default().proposals.into_iter();
        let suggested = suggested.map(|one| (one.proposal.time, one.proposal.actor));
        Ok(changes.chain(suggested).collect::<Vec<_>>())
    });
    let mut by_ai = asked.await.ok().flatten().unwrap_or_default();
    by_ai.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    let mut apps: Vec<AiApp> = Vec::new();
    for (_, actor) in by_ai {
        // One with a key of its own goes by the rules of the key.
        if actor.via == Some(Via::App) && !apps.iter().any(|app| app.id == actor.id) {
            apps.push(AiApp { id: actor.id, name: actor.name });
        }
    }
    apps
}

/// Where Tauri's `app_config_dir` puts the app's settings (tauri.conf.json).
const IDENTIFIER: &str = "md.spacelink.desktop";

/// Which PC this is, in the names of the history files it writes, kept beside
/// the app's settings. That folder is there once there are settings; it is not
/// made here, and without it a name is made for this run alone.
fn device() -> Option<String> {
    load_or_create_device(&dirs::config_dir()?.join(IDENTIFIER))
}

/// Whether whoever comes into the notes in `vault` could fetch `file`: what is hidden
/// or never served lies there too, and nobody can. Blocking.
fn is_among_notes(vault: &Path, file: &Path) -> bool {
    let (Ok(vault), Some(Ok(folder))) = (vault.canonicalize(), file.parent().map(Path::canonicalize)) else {
        return false;
    };
    let Ok(way) = folder.strip_prefix(vault) else { return false };
    !way.components().enumerate().any(|(depth, part)| {
        let name = part.as_os_str().to_string_lossy();
        is_hidden(&name) || is_skipped(&name, depth == 0)
    })
}

/// The file with the AI models, unless it lies among the notes: other PCs, and every
/// backup of the notes, would get the keys with them.
async fn models_file(options: &HostOptions) -> Option<PathBuf> {
    let (file, vault) = (options.models_file.clone()?, options.vault.clone());
    let looked = tokio::task::spawn_blocking(move || {
        if is_among_notes(&vault, &file) {
            eprintln!(
                "SpaceLink: no AI model can be connected, because the app's own folder lies in the notes folder."
            );
            return None;
        }
        Some(file)
    });
    looked.await.ok().flatten()
}

async fn start_server(options: &HostOptions) -> Result<RunningServer, StartError> {
    let device = tokio::task::spawn_blocking(device).await.ok().flatten();
    let models_file = models_file(options).await;
    let meaning_dir = ConfigPaths::detect().meaning_dir;
    let config = |port| ServerConfig {
        vault: options.vault.clone(),
        token: options.token.clone(),
        accounts_file: None,
        dist_dir: options.dist_dir.clone(),
        host: "127.0.0.1".into(),
        port,
        tls: None,
        watch_mode: WatchMode::platform_default(),
        keys_file: options.keys_file.clone(),
        device: device.clone(),
        history: options.history,
        record_outside: true,
        // The one of the whole PC: a server started by hand and the AI apps
        // use the same model.
        meaning_dir: Some(meaning_dir.clone()),
        models_file: models_file.clone(),
        hidden_from_ais: options.hidden_from_ais.clone(),
        readings_dir: None,
        network_file: None,
        memory_folder: None,
    };
    let error = match spacelink_server::start(config(options.port)).await {
        Err(error) if options.port != 0 && may_fall_back(&error) => error,
        result => return result,
    };
    // A port of our own choosing first, outside the ephemeral ranges: a port
    // the system picks is an ephemeral one, which Windows may reserve (for
    // Hyper-V or WinNAT) at a later boot, and then the saved port fails again.
    for port in FALLBACK_PORTS {
        if port == options.port || std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
            continue;
        }
        match spacelink_server::start(config(port)).await {
            Err(error) if may_fall_back(&error) => continue,
            result => return result,
        }
    }
    match spacelink_server::start(config(0)).await {
        Err(_) => Err(error),
        result => result,
    }
}

/// The loopback ports tried, in order, when the saved one cannot be used:
/// below every system's ephemeral range, and clear of the usual share port
/// (4899).
pub const FALLBACK_PORTS: std::ops::RangeInclusive<u16> = 4900..=4999;

/// Whether a start that failed this way may be tried on another port: the
/// port is taken (`AddrInUse`), refused (`PermissionDenied`, which is what
/// Windows says for a port inside a reserved range, and unix for a port below
/// 1024), or not available. A folder that cannot be made fails the same on
/// every port.
pub fn may_fall_back(error: &StartError) -> bool {
    use std::io::ErrorKind::{AddrInUse, AddrNotAvailable, PermissionDenied};
    matches!(error.kind, Some(AddrInUse | PermissionDenied | AddrNotAvailable))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(vault: &Path, port: u16) -> HostOptions {
        HostOptions {
            vault: vault.to_path_buf(),
            token: spacelink_server::config::generate_token(),
            dist_dir: vault.join("no-dist"),
            port,
            keys_file: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            history: HistoryOptions::default(),
        }
    }

    #[test]
    fn a_file_with_keys_is_among_the_notes_where_others_can_fetch_it() {
        let home = tempfile::tempdir().unwrap();
        let among = |vault: &str, folder: &str| {
            let (vault, folder) = (home.path().join(vault), home.path().join(folder));
            std::fs::create_dir_all(&vault).unwrap();
            std::fs::create_dir_all(&folder).unwrap();
            is_among_notes(&vault, &folder.join("models.json"))
        };
        for folder in ["Notes", "Notes/App", "Notes/App/Library"] {
            assert!(among("Notes", folder), "{folder}");
        }
        // The last three are of people whose notes are their whole home folder.
        for folder in ["App", "Notes 2", ".config/app", "Library/App", "App/.app"] {
            let vault = if folder.contains('/') { "" } else { "Notes" };
            assert!(!among(vault, folder), "{folder}");
        }
        assert!(!is_among_notes(&home.path().join("Gone"), &home.path().join("App/models.json")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(home.path().join("Notes/App"), home.path().join("Link")).unwrap();
            assert!(is_among_notes(&home.path().join("Notes"), &home.path().join("Link/models.json")));
        }
    }

    #[test]
    fn the_device_is_kept_where_tauri_keeps_the_settings() {
        let tauri = include_str!("../tauri.conf.json");
        assert_eq!(serde_json::from_str::<serde_json::Value>(tauri).unwrap()["identifier"], IDENTIFIER);
    }

    #[tokio::test]
    async fn a_taken_port_falls_back_to_a_fixed_one_outside_the_ephemeral_ranges() {
        let folder = tempfile::tempdir().unwrap();
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = taken.local_addr().unwrap().port();
        let mut host = Host::start(options(folder.path(), port)).await.unwrap();
        assert_ne!(host.port(), port);
        assert!(FALLBACK_PORTS.contains(&host.port()), "{}", host.port());
        host.shutdown().await;
    }

    #[test]
    fn a_refused_or_unavailable_port_falls_back_like_a_taken_one() {
        use std::io::ErrorKind;
        let failed = |kind| StartError { message: "could not listen on 127.0.0.1:4898".into(), kind: Some(kind) };
        // WSAEACCES, a port in a range Windows reserved, reads as PermissionDenied.
        for kind in [ErrorKind::AddrInUse, ErrorKind::PermissionDenied, ErrorKind::AddrNotAvailable] {
            assert!(may_fall_back(&failed(kind)), "{kind:?}");
        }
        assert!(!may_fall_back(&failed(ErrorKind::Other)));
        assert!(!may_fall_back(&StartError::new("could not make the vault folder /x")));
    }

    #[tokio::test]
    async fn a_free_saved_port_is_used_as_it_is() {
        let folder = tempfile::tempdir().unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let mut host = Host::start(options(folder.path(), port)).await.unwrap();
        assert_eq!(host.port(), port);
        host.shutdown().await;
    }

    #[tokio::test]
    async fn the_owner_may_turn_search_by_meaning_on() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let folder = tempfile::tempdir().unwrap();
        let mut host = Host::start(options(folder.path(), 0)).await.unwrap();
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", host.port())).await.unwrap();
        let head = format!("Host: x\r\nConnection: close\r\nAuthorization: Bearer {}", host.token());
        stream.write_all(format!("GET /api/meaning HTTP/1.1\r\n{head}\r\n\r\n").as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        // Whether it is on hangs on this PC, where the model may be.
        assert!(answer.starts_with("HTTP/1.1 200 ") && answer.contains("\"mayChange\":true"), "{answer}");
        host.shutdown().await;
    }

    #[tokio::test]
    async fn other_start_failures_do_not_move_the_port() {
        let folder = tempfile::tempdir().unwrap();
        // A file where the vault folder should be: the folder cannot be made.
        let file = folder.path().join("not-a-folder");
        std::fs::write(&file, "").unwrap();
        let error = Host::start(options(&file.join("notes"), 0)).await.err().unwrap();
        assert!(!error.is_addr_in_use(), "{error:?}");
    }

    #[tokio::test]
    async fn sharing_on_a_taken_port_says_so_plainly() {
        let folder = tempfile::tempdir().unwrap();
        let mut host = Host::start(options(folder.path(), 0)).await.unwrap();
        let taken = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
        let port = taken.local_addr().unwrap().port();
        let error = host.share(port).await.unwrap_err();
        assert_eq!(error, ShareError::InUse { port });
        assert!(error.to_string().starts_with(&format!("Port {port} is already in use")), "{error}");
        assert_eq!(host.share_addr(), None);
        let own = host.port();
        assert_eq!(host.share(own).await.unwrap_err(), ShareError::OwnPort { port: own });
        host.shutdown().await;
    }

    #[tokio::test]
    async fn sharing_twice_on_one_port_keeps_one_listener() {
        let folder = tempfile::tempdir().unwrap();
        let mut host = Host::start(options(folder.path(), 0)).await.unwrap();
        let addr = host.share(0).await.unwrap();
        assert_eq!(host.share(addr.port()).await.unwrap(), addr);
        assert_eq!(host.share_addr(), Some(addr));
        host.stop_sharing().await;
        assert_eq!(host.share_addr(), None);
        host.shutdown().await;
    }
}
