//! The app's settings file: `settings.json` in the app config folder.
//!
//! ```json
//! { "version": 1, "vault": "/home/you/Documents/SpaceLink", "port": 4898,
//!   "token": "…", "role": "host", "share": { "enabled": false, "port": 4899 },
//!   "startAtLogin": false }
//! ```
//!
//! - The token is generated once (32 CSPRNG bytes, 43 characters) and kept:
//!   other PCs store it, so a new one each launch would sign them all out.
//!   Because it is a password, the file is written with mode 0600 on unix.
//! - The port is the one the loopback server got last time. The web app's
//!   origin (`http://127.0.0.1:<port>`), and with it everything the web app
//!   remembers, depends on it, so it is reused every launch.
//! - A file that cannot be read as valid settings never stops the app: it is
//!   moved aside, fresh settings are used, and the reader is told.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The settings format written by this version.
pub const CONFIG_VERSION: u32 = 1;
/// The share port other PCs use unless the reader picks another: the sync
/// server's usual port (docs/SERVER.md).
pub const DEFAULT_SHARE_PORT: u16 = 4899;
/// The loopback port asked for on first launch. Below every system's ephemeral
/// range (Linux starts at 32768, macOS and Windows at 49152), so an outgoing
/// connection never happens to hold it at the next launch.
pub const DEFAULT_LOOPBACK_PORT: u16 = 4898;
/// The shortest token accepted from the file: the server's own minimum.
pub const MIN_TOKEN_LENGTH: usize = spacelink_server::config::token::MIN_TOKEN_LENGTH;
/// The settings file's name in the app config folder.
pub const FILE_NAME: &str = "settings.json";

/// Which part this PC plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// "This PC keeps the notes": the window opens this PC's own vault, and it
    /// can share it with other PCs.
    Host,
    /// "This PC uses another PC's notes": the window opens without a token, and
    /// the web app reconnects to the server it remembers.
    Client,
}

/// The "share with other PCs" switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Share {
    pub enabled: bool,
    pub port: u16,
}

/// Everything the app remembers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub version: u32,
    /// The notes folder. `None` until the reader has chosen one (first run).
    pub vault: Option<PathBuf>,
    /// The loopback port to ask for.
    pub port: u16,
    pub token: String,
    pub role: Role,
    pub share: Share,
    pub start_at_login: bool,
}

impl Config {
    /// Fresh settings with a new token: no folder yet, this PC keeps the notes,
    /// not shared.
    pub fn fresh() -> Self {
        Config {
            version: CONFIG_VERSION,
            vault: None,
            port: DEFAULT_LOOPBACK_PORT,
            token: new_token(),
            role: Role::Host,
            share: Share { enabled: false, port: DEFAULT_SHARE_PORT },
            start_at_login: false,
        }
    }

    /// Why these settings cannot be used, if they cannot.
    pub fn problem(&self) -> Option<String> {
        if self.version != CONFIG_VERSION {
            return Some(format!("it is version {}, and this app reads version {CONFIG_VERSION}", self.version));
        }
        if let Some(vault) = &self.vault
            && !vault.is_absolute()
        {
            return Some(format!("the notes folder {} is not a full path", vault.display()));
        }
        if self.token.chars().count() < MIN_TOKEN_LENGTH {
            return Some(format!("the token is shorter than {MIN_TOKEN_LENGTH} characters"));
        }
        if !self.token.chars().all(|c| c.is_ascii_graphic()) {
            return Some("the token has characters other than letters, digits and punctuation".into());
        }
        if self.share.port == 0 {
            return Some("the share port is 0".into());
        }
        None
    }
}

/// A new access token: 32 bytes from the system's CSPRNG, base64url (43 characters).
pub fn new_token() -> String {
    spacelink_server::config::generate_token()
}

/// What [`load`] found.
#[derive(Debug)]
pub struct Loaded {
    pub config: Config,
    /// Something the reader should be told: the file was broken and moved aside.
    pub notice: Option<String>,
    /// True when there was no usable file, so these settings exist only in
    /// memory until [`save`] is called.
    pub fresh: bool,
}

/// Reads the settings at `path`. A missing file gives fresh settings. A file
/// that is not valid settings is renamed to `settings.json.broken-<n>` (the
/// first free n), and fresh settings are returned with a notice saying so.
/// Never fails: a folder that cannot be read is treated as a missing file.
pub fn load(path: &Path) -> Loaded {
    let text = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Loaded { config: Config::fresh(), notice: None, fresh: true };
        }
        Err(error) => {
            return Loaded {
                config: Config::fresh(),
                notice: Some(format!(
                    "SpaceLink could not read its settings ({error}), so it started with fresh settings."
                )),
                fresh: true,
            };
        }
    };
    let problem = match serde_json::from_slice::<Config>(&text) {
        Ok(config) => match config.problem() {
            None => return Loaded { config, notice: None, fresh: false },
            Some(problem) => problem,
        },
        Err(error) => format!("it is not valid ({error})"),
    };
    let kept = match move_aside(path) {
        Ok(backup) => format!("The old file was kept as {}.", backup.display()),
        Err(error) => format!("The old file could not be moved aside ({error}) and will be replaced."),
    };
    Loaded {
        config: Config::fresh(),
        notice: Some(format!(
            "SpaceLink could not use its settings file because {problem}, so it started with fresh settings. {kept} \
             Choose your notes folder again; if other PCs used this one, they need the new token."
        )),
        fresh: true,
    }
}

/// Renames `path` to the first free `<name>.broken-<n>` beside it.
fn move_aside(path: &Path) -> io::Result<PathBuf> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| FILE_NAME.into());
    for n in 1..1000 {
        let backup = path.with_file_name(format!("{name}.broken-{n}"));
        if !backup.exists() {
            fs::rename(path, &backup)?;
            return Ok(backup);
        }
    }
    Err(io::Error::other("too many old settings files"))
}

/// Writes `config` to `path` whole: to a temporary file beside it (mode 0600
/// on unix, as it holds the token), flushed, then renamed over the old one, so
/// a crash leaves either the old file or the new one. Makes the folder if
/// it is missing.
pub fn save(path: &Path, config: &Config) -> io::Result<()> {
    let folder = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(folder)?;
    let mut text = serde_json::to_vec_pretty(config).map_err(io::Error::other)?;
    text.push(b'\n');
    let temporary = folder.join(format!(".{FILE_NAME}.{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = (|| {
        let mut file = options.open(&temporary)?;
        // A file left over from a crash keeps its old mode through `open`.
        #[cfg(unix)]
        file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        file.write_all(&text)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_settings_have_a_long_random_token_and_no_folder() {
        let a = Config::fresh();
        let b = Config::fresh();
        assert_eq!(a.vault, None);
        assert_eq!(a.role, Role::Host);
        assert_eq!(a.share, Share { enabled: false, port: 4899 });
        assert!(a.token.len() >= 32, "{}", a.token);
        assert_ne!(a.token, b.token);
        assert_eq!(a.problem(), None);
    }

    #[test]
    fn the_file_uses_the_documented_names() {
        let mut config = Config::fresh();
        config.token = "t".repeat(43);
        config.vault = Some(PathBuf::from("/notes"));
        let json: serde_json::Value = serde_json::to_value(&config).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "version": 1, "vault": "/notes", "port": 4898, "token": "t".repeat(43), "role": "host",
                "share": { "enabled": false, "port": 4899 }, "startAtLogin": false
            })
        );
    }

    #[test]
    fn a_missing_file_gives_fresh_settings_without_a_notice() {
        let folder = tempfile::tempdir().unwrap();
        let loaded = load(&folder.path().join(FILE_NAME));
        assert!(loaded.fresh);
        assert!(loaded.notice.is_none());
    }

    #[test]
    fn saved_settings_load_back_the_same() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("deeper").join(FILE_NAME);
        let mut config = Config::fresh();
        config.vault = Some(folder.path().join("notes"));
        config.role = Role::Client;
        config.share = Share { enabled: true, port: 48123 };
        config.port = 48124;
        config.start_at_login = true;
        save(&path, &config).unwrap();
        let loaded = load(&path);
        assert!(!loaded.fresh);
        assert!(loaded.notice.is_none());
        assert_eq!(loaded.config, config);
        // No temporary file is left behind.
        let names: Vec<_> = fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from(FILE_NAME)]);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        // Even when an older file was readable by everyone.
        fs::write(&path, "{}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        save(&path, &Config::fresh()).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    fn broken(text: &str) -> (tempfile::TempDir, Loaded) {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        fs::write(&path, text).unwrap();
        let loaded = load(&path);
        (folder, loaded)
    }

    #[test]
    fn a_broken_file_is_kept_aside_and_fresh_settings_are_used() {
        let (folder, loaded) = broken("{ not json");
        assert!(loaded.fresh);
        assert_eq!(loaded.config.vault, None);
        let notice = loaded.notice.unwrap();
        assert!(notice.contains("settings.json.broken-1"), "{notice}");
        assert_eq!(fs::read_to_string(folder.path().join("settings.json.broken-1")).unwrap(), "{ not json");
        assert!(!folder.path().join(FILE_NAME).exists());
    }

    #[test]
    fn a_second_broken_file_does_not_overwrite_the_first_backup() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        fs::write(folder.path().join("settings.json.broken-1"), "older").unwrap();
        fs::write(&path, "[]").unwrap();
        let notice = load(&path).notice.unwrap();
        assert!(notice.contains("settings.json.broken-2"), "{notice}");
        assert_eq!(fs::read_to_string(folder.path().join("settings.json.broken-1")).unwrap(), "older");
    }

    #[test]
    fn invalid_values_count_as_broken() {
        let good = serde_json::to_value(Config::fresh()).unwrap();
        let cases: Vec<(&str, serde_json::Value)> = vec![
            ("version", serde_json::json!(2)),
            ("vault", serde_json::json!("relative/notes")),
            ("token", serde_json::json!("short")),
            ("token", serde_json::json!(format!("{} with a space", "x".repeat(40)))),
            ("port", serde_json::json!(70000)),
            ("port", serde_json::json!(-1)),
            ("role", serde_json::json!("server")),
            ("share", serde_json::json!({ "enabled": true, "port": 0 })),
            ("share", serde_json::json!({ "enabled": "yes", "port": 4899 })),
            ("startAtLogin", serde_json::json!(null)),
            ("extra", serde_json::json!(1)),
        ];
        for (key, value) in cases {
            let mut text = good.clone();
            text[key] = value.clone();
            let (_folder, loaded) = broken(&text.to_string());
            assert!(loaded.notice.is_some(), "{key} = {value} was accepted");
            assert!(loaded.fresh);
        }
        let mut missing = good.clone();
        missing.as_object_mut().unwrap().remove("token");
        assert!(broken(&missing.to_string()).1.notice.is_some());
    }
}
