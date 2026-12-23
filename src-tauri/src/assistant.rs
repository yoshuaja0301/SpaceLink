//! The notes as an AI assistant's memory: its settings, the `mcp` command that
//! assistant apps start, and what the reader pastes into them to do so.
//!
//! `spacelink-desktop mcp` is this same program without any window: a Model
//! Context Protocol server (the `spacelink-memory` crate) over standard input
//! and output. It reads settings.json for every call and never writes it, so
//! the switches in the settings window count at once.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use spacelink_memory::access::{Access, DEFAULT_FOLDER, Level, clean};
use spacelink_memory::{Place, Settings};
use spacelink_server::common::rules::{is_hidden, is_skipped};
use url::Url;

use crate::config::{self, Config, FILE_NAME, Role};

/// The program's first argument when an assistant app starts it.
pub const COMMAND: &str = "mcp";
/// Tauri's name for the app (tauri.conf.json), and of its config folder.
const IDENTIFIER: &str = "md.spacelink.desktop";

/// The "AI memory" settings. Off until the reader turns it on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Assistant {
    pub enabled: bool,
    pub access: Level,
    /// The folder an assistant writes in.
    pub folder: String,
    /// Folders and notes no assistant sees.
    pub hidden: Vec<String>,
    /// Where the notes are, on a PC that uses another PC's notes: the main
    /// window's own connection is the web app's, out of this program's reach.
    pub address: String,
    pub token: String,
}

impl Default for Assistant {
    fn default() -> Self {
        Assistant {
            enabled: false,
            access: Level::Read,
            folder: DEFAULT_FOLDER.into(),
            hidden: Vec::new(),
            address: String::new(),
            token: String::new(),
        }
    }
}

impl Assistant {
    /// Tidied, or refused in a sentence. `role` says whether an address is needed.
    pub fn checked(mut self, role: Role) -> Result<Assistant, String> {
        self.folder = folder(&self.folder)?;
        let hidden = std::mem::take(&mut self.hidden);
        for path in hidden.iter().map(|path| path.trim()).filter(|path| !path.is_empty()) {
            // Refused rather than dropped: the reader would take it for hidden.
            let path = clean(path).ok_or_else(|| format!("\"{path}\" is not a folder in your notes."))?;
            if !self.hidden.contains(&path) {
                self.hidden.push(path);
            }
        }
        self.token = self.token.trim().to_string();
        self.address = match self.address.trim() {
            "" => String::new(),
            address => origin(address)?,
        };
        if self.enabled && role == Role::Client && (self.address.is_empty() || self.token.is_empty()) {
            return Err("Enter the address and the access token of the PC that keeps the notes.".into());
        }
        Ok(self)
    }
}

fn folder(name: &str) -> Result<String, String> {
    let name = name.trim();
    let folder = clean(name).ok_or("Give the memory folder a name, such as Memory.")?;
    let refused = |part: &str| part.contains([':', '*', '?', '"', '<', '>', '|']) || is_hidden(part);
    if folder.split('/').enumerate().any(|(depth, part)| refused(part) || is_skipped(part, depth == 0)) {
        return Err(format!("\"{name}\" cannot be the memory folder: SpaceLink does not sync a folder of that name."));
    }
    Ok(folder)
}

/// `http://host:port` from what the reader typed or pasted.
fn origin(address: &str) -> Result<String, String> {
    let bad = || format!("\"{address}\" is not an address such as http://192.168.1.20:4899.");
    let whole = if address.contains("://") { address.to_string() } else { format!("http://{address}") };
    let url = Url::parse(&whole).map_err(|_| bad())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(bad());
    }
    Ok(url.origin().ascii_serialization())
}

/// What one call goes by, read from the settings file at `path`.
fn settings(path: &Path) -> Result<Settings, String> {
    let config = config::peek(path)?;
    let Assistant { enabled, access, folder, hidden, address, token } = config.assistant;
    if !enabled {
        return Err(
            "The AI memory is turned off. The user can turn it on in the SpaceLink app: Settings, AI memory.".into()
        );
    }
    let place = match (config.role, config.vault) {
        (Role::Client, _) if address.is_empty() || token.is_empty() => {
            return Err("SpaceLink on this PC uses another PC's notes, and does not know which for the AI memory. The user can enter the address and token in the SpaceLink app: Settings, AI memory.".into());
        }
        (Role::Client, _) => Place::Elsewhere { address, token },
        (Role::Host, Some(root)) => {
            Place::Here { root, port: config.port, token: config.token, lock: path.with_file_name("assistant.lock") }
        }
        (Role::Host, None) => {
            return Err(
                "SpaceLink has no notes folder yet. The user can choose one by opening the SpaceLink app.".into()
            );
        }
    };
    Ok(Settings { access: Access::new(access, &folder, &hidden), place })
}

/// The settings file, without Tauri, where Tauri's `app_config_dir` puts it.
fn config_path() -> Result<PathBuf, String> {
    let folder = dirs::config_dir().ok_or("This PC has no folder for app settings.")?;
    Ok(folder.join(IDENTIFIER).join(FILE_NAME))
}

/// The `mcp` command. Returns the exit code.
pub fn run() -> i32 {
    let source = Box::new(|| settings(&config_path()?));
    match spacelink_memory::serve(source, env!("CARGO_PKG_VERSION")) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("SpaceLink: {error}");
            1
        }
    }
}

/// What the settings window shows of [`Assistant`], and how to connect an app.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantView {
    enabled: bool,
    access: Level,
    folder: String,
    hidden: Vec<String>,
    address: String,
    /// Whether a token is saved. The token itself stays here.
    has_token: bool,
    /// One line for a terminal: Claude Code.
    command: String,
    /// The `mcpServers` JSON: Claude Desktop, Cursor and most others.
    json: String,
    /// Why connecting an app now would not last.
    warning: Option<String>,
}

pub fn view(config: &Config) -> AssistantView {
    let Assistant { enabled, access, folder, hidden, address, token } = config.assistant.clone();
    let program = program();
    AssistantView {
        enabled,
        access,
        folder,
        hidden,
        address,
        has_token: !token.is_empty(),
        command: command_line(&program),
        json: json(&program),
        warning: passing(&program),
    }
}

/// This program, as another one starts it. An AppImage runs from a folder that
/// is gone when it quits; the file itself is in `$APPIMAGE`.
fn program() -> String {
    let appimage = std::env::var_os("APPIMAGE").filter(|_| cfg!(target_os = "linux")).map(PathBuf::from);
    let program = appimage.or_else(|| std::env::current_exe().ok()).unwrap_or_else(|| "spacelink-desktop".into());
    program.display().to_string()
}

fn passing(program: &str) -> Option<String> {
    if program.contains("/AppTranslocation/") || program.starts_with("/Volumes/") {
        return Some("Move SpaceLink to the Applications folder and open it from there first: AI apps cannot find it where it runs now.".into());
    }
    None
}

fn command_line(program: &str) -> String {
    let quoted = if cfg!(windows) { format!("\"{program}\"") } else { format!("'{}'", program.replace('\'', r"'\''")) };
    format!("claude mcp add --scope user --transport stdio spacelink -- {quoted} {COMMAND}")
}

fn json(program: &str) -> String {
    let servers = serde_json::json!({ "mcpServers": { "spacelink": { "command": program, "args": [COMMAND] } } });
    serde_json::to_string_pretty(&servers).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_finds_the_settings_where_tauri_keeps_them() {
        let tauri: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(tauri["identifier"], IDENTIFIER);
    }

    #[test]
    fn a_program_path_survives_the_shell_and_json() {
        let path = r#"C:\Program Files\It's "S"\spacelink-desktop.exe"#;
        let read: serde_json::Value = serde_json::from_str(&json(path)).unwrap();
        assert_eq!(read["mcpServers"]["spacelink"]["command"], path);
        assert_eq!(read["mcpServers"]["spacelink"]["args"][0], "mcp");
        #[cfg(unix)]
        assert!(command_line("/opt/it's/app").ends_with(r"-- '/opt/it'\''s/app' mcp"));
        assert!(passing("/private/var/folders/x/AppTranslocation/y/SpaceLink.app/Contents/MacOS/s").is_some());
        assert!(passing("/Applications/SpaceLink.app/Contents/MacOS/spacelink-desktop").is_none());
    }

    #[test]
    fn what_is_typed_is_tidied_or_refused() {
        let typed = |folder: &str, hidden: &[&str], address: &str| Assistant {
            enabled: true,
            folder: folder.into(),
            hidden: hidden.iter().map(|h| h.to_string()).collect(),
            address: address.into(),
            token: " t ".into(),
            ..Assistant::default()
        };
        let tidy =
            typed(" /AI/Memory/ ", &["Private/", "", " Private"], "192.168.1.20:4899/").checked(Role::Client).unwrap();
        assert_eq!((tidy.folder.as_str(), tidy.token.as_str()), ("AI/Memory", "t"));
        assert_eq!(tidy.hidden, ["Private"]);
        assert_eq!(tidy.address, "http://192.168.1.20:4899");
        let https = typed("Memory", &[], "https://pc.example.ts.net/x").checked(Role::Client).unwrap();
        assert_eq!(https.address, "https://pc.example.ts.net");
        for folder in ["", "..", ".hidden", "node_modules", "Library", "a:b", "Memory."] {
            assert!(typed(folder, &[], "").checked(Role::Host).is_err(), "{folder}");
        }
        assert!(typed("Memory", &["../x"], "").checked(Role::Host).is_err());
        assert!(typed("Memory", &[], "").checked(Role::Host).is_ok());
        assert!(typed("Memory", &[], "").checked(Role::Client).is_err());
        assert!(typed("Memory", &[], "ftp://x").checked(Role::Client).is_err());
    }

    #[test]
    fn a_call_goes_by_the_settings_file_and_leaves_it_as_it_is() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        assert!(settings(&path).unwrap_err().contains("not been set up"));
        let mut config = Config::fresh();
        let mut now = |change: &dyn Fn(&mut Config)| {
            change(&mut config);
            config::save(&path, &config).unwrap();
            settings(&path)
        };
        assert!(now(&|_| {}).unwrap_err().contains("turned off"));
        assert!(now(&|c| c.assistant.enabled = true).unwrap_err().contains("no notes folder"));
        let here = now(&|c| c.vault = Some("/notes".into())).unwrap();
        assert!(matches!(here.place, Place::Here { ref root, port: 4898, .. } if root == Path::new("/notes")));
        assert!(now(&|c| c.role = Role::Client).unwrap_err().contains("does not know which"));
        let elsewhere = now(&|c| {
            c.assistant.address = "http://a:1".into();
            c.assistant.token = "t".into();
        });
        assert_eq!(elsewhere.unwrap().place, Place::Elsewhere { address: "http://a:1".into(), token: "t".into() });

        // A file with something wrong in it is for the app to mend, not for this.
        std::fs::write(&path, r#"{"assistant":{"enabled":true},"port":"x","vault":"/notes"}"#).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(settings(&path).is_ok());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        // Not understood is off.
        std::fs::write(&path, r#"{"assistant":{"enabled":true,"access":"everything"},"vault":"/notes"}"#).unwrap();
        assert!(settings(&path).unwrap_err().contains("turned off"));
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}
