//! The app's settings file: `settings.json` in the app config folder.
//!
//! ```json
//! { "version": 1, "vault": "/home/you/Documents/SpaceLink", "port": 4898,
//!   "token": "…", "role": "host", "share": { "enabled": false, "port": 4899 },
//!   "startAtLogin": false, "history": { "days": 90, "megabytes": 1000 },
//!   "assistant": { "enabled": false, "access": "read", "folder": "Memory",
//!     "hidden": [], "address": "", "token": "" },
//!   "recorder": { "enabled": false, "from": "now", "turnedOn": 0, "skip": [] } }
//! ```
//!
//! - The token is generated once (32 CSPRNG bytes, 43 characters) and kept:
//!   other PCs store it, so a new one each launch would sign them all out.
//!   Because it is a password, the file is written with mode 0600 on unix.
//! - The port is the one the loopback server got last time. The web app's
//!   origin (`http://127.0.0.1:<port>`), and with it everything the web app
//!   remembers, depends on it, so it is reused every launch.
//! - The file is read leniently, so a file written by a newer version, or
//!   edited by hand, keeps working: keys this version does not know are kept
//!   as they are, a newer version number is kept, and a value that is not
//!   valid resets only that setting (the file is copied aside first, and the
//!   reader is told). Only a file that is not a JSON object at all is
//!   replaced by fresh settings.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use spacelink_server::HistoryOptions;

use crate::assistant::Assistant;
use crate::recorder::Recording;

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
    /// "This PC uses another PC's notes": the window opens without a token,
    /// marked `#client`, and the web app reconnects to the other PC it
    /// remembers or asks for one.
    Client,
}

/// The "share with other PCs" switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Share {
    pub enabled: bool,
    pub port: u16,
}

/// How long the old versions of the notes are kept, and how much room they may
/// take. The AI memory's own server goes by it too, while the app is closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct History {
    pub days: u32,
    pub megabytes: u32,
}

impl Default for History {
    fn default() -> Self {
        let HistoryOptions { days, megabytes } = HistoryOptions::default();
        History { days, megabytes }
    }
}

impl History {
    /// Within what the server takes (`--history-days`, `--history-size`), or
    /// refused in a sentence.
    pub fn checked(self) -> Result<History, String> {
        if !(1..=3650).contains(&self.days) {
            return Err("Choose from 1 to 3650 days.".into());
        }
        if !(10..=100_000).contains(&self.megabytes) {
            return Err("Choose from 10 to 100000 MB.".into());
        }
        Ok(self)
    }

    pub fn options(self) -> HistoryOptions {
        HistoryOptions { days: self.days, megabytes: self.megabytes }
    }
}

/// Where the keys of people and AIs live, with the rules of the AI apps on this
/// PC: beside the settings file at `settings`.
pub fn keys_file(settings: &Path) -> PathBuf {
    settings.with_file_name("keys.json")
}

/// Everything the app remembers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// The format the file was written in: [`CONFIG_VERSION`], or a newer one
    /// read from a file a newer version wrote, which is kept.
    pub version: u32,
    /// The notes folder. `None` until the reader has chosen one (first run).
    pub vault: Option<PathBuf>,
    /// The loopback port to ask for.
    pub port: u16,
    pub token: String,
    pub role: Role,
    pub share: Share,
    pub start_at_login: bool,
    /// How much of the past is kept. Files from before it have none.
    pub history: History,
    /// What an AI assistant may do with the notes. Files from before it have none.
    pub assistant: Assistant,
    /// Whether the work of AI apps is written down. Files from before it have none.
    pub recorder: Recording,
    /// Keys this version does not know, kept so that saving does not drop
    /// what a newer version (or the reader) put there.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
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
            history: History::default(),
            assistant: Assistant::default(),
            recorder: Recording::default(),
            extra: Map::new(),
        }
    }

    /// Reads settings from the file's top-level object, one setting at a
    /// time: a value that is missing or not valid is replaced by the fresh
    /// one and described in the returned list; everything else is kept.
    fn from_fields(mut fields: Map<String, Value>) -> (Config, Vec<Reset>) {
        let mut config = Config::fresh();
        let mut resets = Vec::new();
        let mut take = |key: &str| fields.remove(key);
        match take("version").map(serde_json::from_value::<u32>) {
            Some(Ok(version)) if version >= 1 => config.version = version,
            _ => resets.push(Reset::Other("the version is missing or not valid".into())),
        }
        match take("vault") {
            Some(Value::Null) => {}
            Some(Value::String(vault)) if Path::new(&vault).is_absolute() => config.vault = Some(vault.into()),
            Some(Value::String(vault)) => {
                resets.push(Reset::Vault(format!("the notes folder {vault} is not a full path")))
            }
            _ => resets.push(Reset::Vault("the notes folder is missing or not valid".into())),
        }
        match take("port").map(serde_json::from_value::<u16>) {
            Some(Ok(port)) => config.port = port,
            _ => resets.push(Reset::Other("the port is missing or not valid".into())),
        }
        match take("token") {
            Some(Value::String(token)) => match token_problem(&token) {
                None => config.token = token,
                Some(problem) => resets.push(Reset::Token(problem)),
            },
            _ => resets.push(Reset::Token("the token is missing or not valid".into())),
        }
        match take("role").map(serde_json::from_value::<Role>) {
            Some(Ok(role)) => config.role = role,
            _ => resets.push(Reset::Other("the role is missing or not valid".into())),
        }
        match take("share") {
            Some(Value::Object(mut share)) => {
                match share.remove("enabled") {
                    Some(Value::Bool(enabled)) => config.share.enabled = enabled,
                    _ => resets.push(Reset::Other("the share switch is missing or not valid".into())),
                }
                match share.remove("port").map(serde_json::from_value::<u16>) {
                    Some(Ok(port)) if port != 0 => config.share.port = port,
                    _ => resets.push(Reset::Other("the share port is missing or not valid".into())),
                }
            }
            _ => resets.push(Reset::Other("the share settings are missing or not valid".into())),
        }
        match take("startAtLogin") {
            Some(Value::Bool(start)) => config.start_at_login = start,
            _ => resets.push(Reset::Other("the start-at-login switch is missing or not valid".into())),
        }
        match take("history").map(serde_json::from_value::<History>) {
            None => {}
            Some(Ok(history)) if history.checked().is_ok() => config.history = history,
            _ => resets.push(Reset::Other("how long old versions are kept is not valid".into())),
        }
        match take("assistant").map(serde_json::from_value::<Assistant>) {
            None => {}
            Some(Ok(assistant)) => config.assistant = assistant,
            Some(Err(error)) => {
                resets.push(Reset::Other(format!("the AI memory settings are not valid ({error}), so it is off")))
            }
        }
        match take("recorder").map(serde_json::from_value::<Recording>) {
            None => {}
            Some(Ok(recorder)) => config.recorder = recorder,
            Some(Err(error)) => {
                resets.push(Reset::Other(format!("what to record is not valid ({error}), so it is off")))
            }
        }
        config.extra = fields;
        (config, resets)
    }
}

/// A setting [`Config::from_fields`] had to reset, and why.
#[derive(Debug)]
enum Reset {
    /// The token: other PCs need the new one.
    Token(String),
    /// The notes folder: the reader chooses it again.
    Vault(String),
    Other(String),
}

impl Reset {
    fn why(&self) -> &str {
        match self {
            Reset::Token(why) | Reset::Vault(why) | Reset::Other(why) => why,
        }
    }
}

/// Why `token` cannot be the access token, if it cannot.
fn token_problem(token: &str) -> Option<String> {
    if token.chars().count() < MIN_TOKEN_LENGTH {
        return Some(format!("the token is shorter than {MIN_TOKEN_LENGTH} characters"));
    }
    if !token.chars().all(|c| c.is_ascii_graphic()) {
        return Some("the token has characters other than letters, digits and punctuation".into());
    }
    None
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
/// that is not a JSON object is renamed to `settings.json.broken-<n>` (the
/// first free n), and fresh settings are returned with a notice saying so. In
/// a JSON object, each setting that is missing or not valid is reset on its
/// own (see [`Config::from_fields`]): the file is then copied aside the same
/// way, the repaired settings are written in its place, and the notice names
/// what was reset. Unknown keys and a newer version are not problems.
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
    let fields = match serde_json::from_slice::<Value>(&text) {
        Ok(Value::Object(fields)) => fields,
        Ok(_) => return broken(path, "it is not a JSON object".into()),
        Err(error) => return broken(path, format!("it is not valid ({error})")),
    };
    let (config, resets) = Config::from_fields(fields);
    if resets.is_empty() {
        return Loaded { config, notice: None, fresh: false };
    }
    let kept = match copy_aside(path) {
        Ok(backup) => format!("The old file was kept as {}.", backup.display()),
        Err(error) => format!("The old file could not be copied aside ({error})."),
    };
    let saved = save(path, &config);
    let why: Vec<&str> = resets.iter().map(Reset::why).collect();
    let mut notice =
        format!("SpaceLink reset part of its settings because {}; everything else was kept. {kept}", why.join(", "));
    if resets.iter().any(|reset| matches!(reset, Reset::Vault(_))) {
        notice.push_str(" Choose your notes folder again.");
    }
    if resets.iter().any(|reset| matches!(reset, Reset::Token(_))) {
        notice.push_str(" There is a new token: if other PCs used this one, they need the new token.");
    }
    if let Err(error) = &saved {
        notice.push_str(&format!(" The repaired settings could not be saved ({error})."));
    }
    Loaded { config, notice: Some(notice), fresh: saved.is_err() }
}

/// Reads the settings at `path` and leaves the file as it is, whatever is wrong
/// with it: mending it is for the app, which tells the reader. For the `mcp`
/// command, which runs beside the app.
pub fn peek(path: &Path) -> Result<Config, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(
                "SpaceLink has not been set up on this PC yet. The user can open the SpaceLink app to do so.".into()
            );
        }
        Err(error) => return Err(format!("SpaceLink's settings could not be read ({error}).")),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(fields)) => Ok(Config::from_fields(fields).0),
        _ => Err("SpaceLink's settings file is broken. Opening the SpaceLink app mends it.".into()),
    }
}

/// A settings file that cannot be read at all: kept aside, fresh settings.
fn broken(path: &Path, problem: String) -> Loaded {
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

/// Copies `path` to the first free `<name>.broken-<n>` beside it.
fn copy_aside(path: &Path) -> io::Result<PathBuf> {
    let backup = free_backup(path)?;
    fs::copy(path, &backup)?;
    Ok(backup)
}

/// Renames `path` to the first free `<name>.broken-<n>` beside it.
fn move_aside(path: &Path) -> io::Result<PathBuf> {
    let backup = free_backup(path)?;
    fs::rename(path, &backup)?;
    Ok(backup)
}

/// The first `<name>.broken-<n>` beside `path` that does not exist.
fn free_backup(path: &Path) -> io::Result<PathBuf> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| FILE_NAME.into());
    (1..1000)
        .map(|n| path.with_file_name(format!("{name}.broken-{n}")))
        .find(|backup| !backup.exists())
        .ok_or_else(|| io::Error::other("too many old settings files"))
}

/// Makes `folder` (and any missing parent) if it is missing, and on unix
/// makes it readable by its owner only (0700), also when it already existed
/// with a wider mode. For the folders the web view keeps its data in: its
/// cache holds the main window's address, `#token=…` included, and its files
/// are written with the default umask (0644), so only the folder keeps the
/// token from other users of the PC, as the 0600 of settings.json does.
pub fn make_private_folder(folder: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)?;
    #[cfg(unix)]
    fs::set_permissions(folder, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    Ok(())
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
        assert_eq!(token_problem(&a.token), None);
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
                "share": { "enabled": false, "port": 4899 }, "startAtLogin": false,
                "history": { "days": 90, "megabytes": 1000 },
                "assistant": {
                    "enabled": false, "access": "read", "folder": "Memory", "hidden": [], "address": "", "token": ""
                },
                "recorder": { "enabled": false, "from": "now", "turnedOn": 0, "skip": [] }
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
        config.history = History { days: 365, megabytes: 5000 };
        config.assistant.enabled = true;
        config.assistant.hidden = vec!["Private".into()];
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

    #[cfg(unix)]
    #[test]
    fn the_web_view_folders_are_readable_by_their_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        // A folder that does not exist yet, under one that does not either.
        let new = home.path().join(".local/share/md.spacelink.desktop");
        make_private_folder(&new).unwrap();
        assert_eq!(mode(&new), 0o700);
        // A folder an older version left readable by everyone.
        let old = home.path().join(".cache/md.spacelink.desktop");
        fs::create_dir_all(&old).unwrap();
        fs::set_permissions(&old, fs::Permissions::from_mode(0o755)).unwrap();
        make_private_folder(&old).unwrap();
        assert_eq!(mode(&old), 0o700);
        // Running again changes nothing.
        make_private_folder(&old).unwrap();
        assert_eq!(mode(&old), 0o700);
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
    fn a_value_that_is_not_valid_resets_that_setting_only() {
        let mut good = Config::fresh();
        good.vault = Some(PathBuf::from("/home/you/Notes"));
        good.port = 48721;
        good.share = Share { enabled: true, port: 48722 };
        let good_json = serde_json::to_value(&good).unwrap();
        let cases: Vec<(&str, serde_json::Value)> = vec![
            ("version", serde_json::json!(0)),
            ("vault", serde_json::json!("relative/notes")),
            ("token", serde_json::json!("short")),
            ("token", serde_json::json!(format!("{} with a space", "x".repeat(40)))),
            ("port", serde_json::json!(70000)),
            ("port", serde_json::json!(-1)),
            ("role", serde_json::json!("server")),
            ("share", serde_json::json!({ "enabled": true, "port": 0 })),
            ("share", serde_json::json!({ "enabled": "yes", "port": 48722 })),
            ("startAtLogin", serde_json::json!(null)),
            ("history", serde_json::json!({ "days": 0, "megabytes": 1000 })),
            ("history", serde_json::json!({ "days": "long" })),
        ];
        for (key, value) in cases {
            let mut text = good_json.clone();
            text[key] = value.clone();
            let (folder, loaded) = broken(&text.to_string());
            let notice = loaded.notice.unwrap_or_else(|| panic!("{key} = {value} was accepted"));
            assert!(notice.contains("settings.json.broken-1"), "{notice}");
            // The file is kept aside as it was, and the repaired settings replace it.
            let backup = fs::read_to_string(folder.path().join("settings.json.broken-1")).unwrap();
            assert_eq!(backup, text.to_string());
            let reloaded = load(&folder.path().join(FILE_NAME));
            assert!(reloaded.notice.is_none(), "{key}: {:?}", reloaded.notice);
            assert_eq!(reloaded.config, loaded.config);
            // Every other setting is kept.
            let config = loaded.config;
            if key != "token" {
                assert_eq!(config.token, good.token, "{key} = {value}");
                assert!(!notice.contains("new token"), "{notice}");
            } else {
                assert_ne!(config.token, good.token);
                assert!(notice.contains("new token"), "{notice}");
            }
            if key != "vault" {
                assert_eq!(config.vault, good.vault, "{key} = {value}");
            }
            if key != "port" {
                assert_eq!(config.port, good.port, "{key} = {value}");
            }
            if key != "share" {
                assert_eq!(config.share, good.share, "{key} = {value}");
            }
        }
        let mut missing = good_json.clone();
        missing.as_object_mut().unwrap().remove("token");
        let (_folder, loaded) = broken(&missing.to_string());
        assert!(loaded.notice.unwrap().contains("new token"));
        assert_eq!(loaded.config.vault, good.vault);
    }

    #[test]
    fn a_file_from_before_the_limits_of_the_history_keeps_the_usual_ones() {
        let mut text = serde_json::to_value(Config::fresh()).unwrap();
        text.as_object_mut().unwrap().remove("history");
        let (_folder, loaded) = broken(&text.to_string());
        assert!(loaded.notice.is_none(), "{:?}", loaded.notice);
        assert_eq!(loaded.config.history.options(), HistoryOptions::default());
    }

    #[test]
    fn a_file_from_a_newer_version_or_with_an_extra_key_is_used_as_it_is() {
        let mut good = Config::fresh();
        good.vault = Some(PathBuf::from("/home/you/Notes"));
        good.port = 48721;
        good.share = Share { enabled: true, port: 48722 };
        for (key, value) in [("windowSize", serde_json::json!([1200, 800])), ("version", serde_json::json!(2))] {
            let mut text = serde_json::to_value(&good).unwrap();
            text[key] = value.clone();
            let (folder, loaded) = broken(&text.to_string());
            assert!(loaded.notice.is_none(), "{key}: {:?}", loaded.notice);
            assert!(!loaded.fresh);
            assert_eq!(loaded.config.token, good.token, "{key}: other PCs keep their token");
            assert_eq!(loaded.config.port, good.port, "{key}: the web app keeps its origin");
            assert_eq!(loaded.config.vault, good.vault);
            assert_eq!(loaded.config.share, good.share);
            assert!(!folder.path().join("settings.json.broken-1").exists());
            assert_eq!(fs::read_to_string(folder.path().join(FILE_NAME)).unwrap(), text.to_string());
            // Saving keeps what this version does not know.
            save(&folder.path().join(FILE_NAME), &loaded.config).unwrap();
            let saved: serde_json::Value =
                serde_json::from_str(&fs::read_to_string(folder.path().join(FILE_NAME)).unwrap()).unwrap();
            assert_eq!(saved[key], value, "{key}");
        }
    }
}
