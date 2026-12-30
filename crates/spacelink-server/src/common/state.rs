//! What a server is started with, and what every request shares while it runs.

use std::path::PathBuf;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::accounts::{AccountsCache, SignInLimiter};
use crate::feed::{Keeping, Vaults};
use crate::keys::Keys;
use crate::meaning::Meaning;
use crate::models::Models;

/// Everything [`crate::start`] needs. The command line builds it from its flags
/// (cli.md §2); the Tauri app builds it from its own settings.
///
/// Paths are already final: the command line resolves `--vault` and `--dist`
/// lexically ([`crate::common::util::resolve_from_cwd`]) before it gets here,
/// and the server never resolves them again.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    /// The vault served to the static token: absolute and lexically resolved.
    /// Created at start-up if it is missing (`ensureRoot`).
    pub vault: PathBuf,
    /// The static access token. Never empty (the command line refuses `--token ""`).
    pub token: String,
    /// Where accounts live, used as typed (not resolved). `None` is
    /// `--accounts ""`: no accounts, sign-in answers 404, and only the static
    /// token authenticates (cli.md §3).
    pub accounts_file: Option<PathBuf>,
    /// The built web app to serve for every path outside `/api/`: absolute, no
    /// trailing separator (http.md §7.1). It need not exist.
    pub dist_dir: PathBuf,
    /// The address to bind, as given (`127.0.0.1`, `0.0.0.0`, `::`, `localhost`…).
    pub host: String,
    /// The port to bind; 0 lets the system choose. Read the real one from
    /// [`crate::RunningServer::local_addr`].
    pub port: u16,
    /// HTTPS when set; plain HTTP otherwise.
    pub tls: Option<TlsFiles>,
    /// How the vault folders are watched.
    pub watch_mode: WatchMode,
    /// Where the keys of AIs and people live, with the rules of the AI apps on
    /// this PC. `None`: there are none.
    pub keys_file: Option<PathBuf>,
    /// Which PC this is, in the names of the history files it writes: a vault
    /// in a synced folder is changed by several. `None`: a new name for each
    /// process.
    pub device: Option<String>,
    pub history: HistoryOptions,
    /// Whether changes made without a server are recorded too. One process of a
    /// PC does that: not one that is there for a moment beside the app.
    pub record_outside: bool,
    /// Where the model for search by meaning lives. `None`: no such search.
    pub meaning_dir: Option<PathBuf>,
    /// The AI models the owner connected, with their keys. `None`: there are none, and
    /// nobody can connect one.
    pub models_file: Option<PathBuf>,
    /// Folders that no AI gets to see, whatever its own rules say.
    /// [`ServerState::hide_from_ais`] changes them later.
    pub hidden_from_ais: Vec<String>,
    /// Where what was read out of pictures and recordings is kept. Nothing looks at
    /// this field yet, nor at those below it.
    pub readings_dir: Option<PathBuf>,
    /// The servers this one is connected to.
    pub network_file: Option<PathBuf>,
    /// The folder of the AI memory, where it has another name than usual.
    pub memory_folder: Option<String>,
}

/// How long old versions are kept, and how much room they may take.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HistoryOptions {
    pub days: u32,
    pub megabytes: u32,
}

impl HistoryOptions {
    pub const MOST_DAYS: u32 = 3650;
}

impl Default for HistoryOptions {
    fn default() -> Self {
        HistoryOptions { days: 90, megabytes: 1000 }
    }
}

/// The two PEM files of `--tls-cert` and `--tls-key`, each read whole at start-up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsFiles {
    pub cert: PathBuf,
    pub key: PathBuf,
}

/// How a vault folder is watched (feed.md §3.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchMode {
    /// One plain watch per folder, with the server keeping each folder's file
    /// set itself. Node's mode on Linux.
    Folders,
    /// The platform's recursive watch, relayed as it is. Node's mode on macOS
    /// and Windows.
    Recursive,
}

impl WatchMode {
    /// What Node picks on this platform (index.mjs:468): `Folders` on Linux,
    /// `Recursive` elsewhere. The feed module may treat `Recursive` with the
    /// folders-mode bookkeeping as well (feed.md §8, fix 2).
    pub fn platform_default() -> Self {
        if cfg!(target_os = "linux") { WatchMode::Folders } else { WatchMode::Recursive }
    }
}

/// What every request of one server shares. Built once by [`crate::start`] and
/// handed to each connection behind an `Arc`.
///
/// It holds no listener, so a second listener (the Tauri app's "be the sync
/// server" switch, on `0.0.0.0`) can serve the same state: the same vaults, the
/// same change streams, the same sign-in limits.
pub struct ServerState {
    /// The static access token.
    pub token: String,
    /// `None` when accounts are off (`--accounts ""`).
    pub accounts_file: Option<PathBuf>,
    /// The accounts file, re-read only when its mtime changes (accounts.md §4).
    pub accounts: AccountsCache,
    /// The keys, and the rules of the AI apps, re-read only when their file changes.
    pub keys: Keys,
    /// The per-email and per-address sign-in limiters (accounts.md §6).
    pub sign_in: SignInLimiter,
    /// One context per vault folder: store, echo filter, watcher, change streams.
    pub vaults: Vaults,
    /// Search by meaning, over the notes of all of them.
    pub meaning: Arc<Meaning>,
    /// The AI models somebody connected.
    pub models: Arc<Models>,
    /// The built web app (http.md §7).
    pub dist_dir: PathBuf,
    /// Cancelled once, when the server shuts down. Watchers, accept loops and
    /// change streams all watch it (or a child of it).
    pub shutdown: CancellationToken,
}

impl ServerState {
    /// The state for `config`, before anything is bound or watched.
    pub fn new(config: &ServerConfig) -> Arc<Self> {
        let meaning = Arc::new(Meaning::new(config.meaning_dir.clone()));
        let shutdown = CancellationToken::new();
        let hidden = config.hidden_from_ais.clone();
        let models = Arc::new(Models::new(config.models_file.clone(), hidden, shutdown.clone()));
        Arc::new(ServerState {
            token: config.token.clone(),
            accounts_file: config.accounts_file.clone(),
            accounts: AccountsCache::new(config.accounts_file.clone()),
            keys: Keys::new(config.keys_file.clone()),
            sign_in: SignInLimiter::new(),
            vaults: Vaults::keeping(config.vault.clone(), Keeping::new(config, Arc::clone(&meaning))),
            meaning,
            models,
            dist_dir: config.dist_dir.clone(),
            shutdown,
        })
    }

    /// Folders no AI gets to see from now on, instead of those before.
    pub fn hide_from_ais(&self, folders: Vec<String>) {
        self.models.hide(folders);
    }
}
