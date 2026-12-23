//! The vault while the app is closed: the sync server, inside this process, on
//! a loopback port nobody is told of. An assistant's memory should not depend
//! on a window being open.

use std::path::{Path, PathBuf};

use spacelink_server::common::util::random_base64url;
use spacelink_server::config::load_or_create_device;
use spacelink_server::{HistoryOptions, RunningServer, ServerConfig, WatchMode};

/// A running server of our own. Stopped when dropped.
pub struct Local {
    root: PathBuf,
    token: String,
    runtime: Option<tokio::runtime::Runtime>,
    server: Option<RunningServer>,
}

impl Local {
    /// `settings` is the folder of the app's settings, where this PC's name in the
    /// files of the history is: with a name of its own, every run of every AI app
    /// would leave a file there.
    ///
    /// Fails for a folder that is not there. The server would make it, and an
    /// empty folder in the place of a disk that is not plugged in reads as
    /// every note being gone.
    pub fn start(root: &Path, settings: Option<&Path>) -> Result<Local, String> {
        if !root.is_dir() {
            return Err(format!("the notes folder {} is not there right now", root.display()));
        }
        // Asked here, for the server cannot tell it from a folder that is gone.
        if let Err(error) = std::fs::read_dir(root)
            && error.kind() == std::io::ErrorKind::PermissionDenied
        {
            return Err(format!(
                "the system does not let this AI app read the notes folder {}. On a Mac, the user can allow it in System Settings, Privacy & Security, Files and Folders; or keep SpaceLink open",
                root.display()
            ));
        }
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|error| format!("could not start ({error})"))?;
        let token = random_base64url(32);
        let config = ServerConfig {
            vault: root.to_path_buf(),
            token: token.clone(),
            accounts_file: None,
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
            keys_file: None,
            device: settings.and_then(load_or_create_device),
            history: HistoryOptions::default(),
            // The app does that; this server is there for a moment.
            record_outside: false,
            meaning_dir: None,
        };
        let server = runtime
            .block_on(spacelink_server::start(config))
            .map_err(|error| error.message.trim_end_matches('.').to_string())?;
        Ok(Local { root: root.to_path_buf(), token, runtime: Some(runtime), server: Some(server) })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn address(&self) -> String {
        let port = self.server.as_ref().map_or(0, |server| server.local_addr().port());
        format!("http://127.0.0.1:{port}")
    }

    pub fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for Local {
    fn drop(&mut self) {
        if let (Some(runtime), Some(server)) = (self.runtime.take(), self.server.take()) {
            runtime.block_on(server.shutdown());
            runtime.shutdown_background();
        }
    }
}
