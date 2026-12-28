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
    history: HistoryOptions,
    token: String,
    runtime: Option<tokio::runtime::Runtime>,
    server: Option<RunningServer>,
}

impl Local {
    /// `settings` is the folder of the app's settings, where this PC's name in the
    /// files of the history is: with a name of its own, every run of every AI app
    /// would leave a file there. `keys` is the app's file with the rules of the AI
    /// apps, and `history` how long it keeps old versions: an AI may do no more,
    /// and nothing is thrown away sooner, because a window is closed. `meaning` is
    /// where the language model is, if the user has turned search by meaning on.
    ///
    /// Fails for a folder that is not there. The server would make it, and an
    /// empty folder in the place of a disk that is not plugged in reads as
    /// every note being gone.
    pub fn start(
        root: &Path,
        settings: Option<&Path>,
        keys: &Path,
        history: HistoryOptions,
        meaning: Option<&Path>,
    ) -> Result<Local, String> {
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
            keys_file: Some(keys.to_path_buf()),
            device: settings.and_then(load_or_create_device),
            history,
            // The app does that; this server is there for a moment.
            record_outside: false,
            meaning_dir: meaning.map(Path::to_path_buf),
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        };
        let server = runtime
            .block_on(spacelink_server::start(config))
            .map_err(|error| error.message.trim_end_matches('.').to_string())?;
        Ok(Local { root: root.to_path_buf(), history, token, runtime: Some(runtime), server: Some(server) })
    }

    /// Whether it still serves what the settings say. The rules it reads anew by
    /// itself.
    pub fn serves(&self, root: &Path, history: HistoryOptions) -> bool {
        self.root == root && self.history == history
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Old versions the settings keep are not thrown away because the app is closed.
    #[test]
    fn it_keeps_old_versions_as_long_as_the_app_does() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("notes");
        std::fs::create_dir(&root).unwrap();
        let week = HistoryOptions { days: 7, megabytes: 50 };
        let local = Local::start(&root, Some(folder.path()), &folder.path().join("keys.json"), week, None).unwrap();
        assert!(local.serves(&root, week));
        assert!(!local.serves(&root, HistoryOptions::default()) && !local.serves(folder.path(), week));
        let asked = ureq::get(format!("{}/api/vault", local.address()));
        let mut said = asked.header("authorization", format!("Bearer {}", local.token())).call().unwrap();
        let said: serde_json::Value = serde_json::from_str(&said.body_mut().read_to_string().unwrap()).unwrap();
        assert_eq!(said["history"]["days"], 7);
    }
}
