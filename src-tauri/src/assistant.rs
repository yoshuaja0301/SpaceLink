//! The notes as an AI assistant's memory: its settings, the `mcp` command that
//! assistant apps start, and what the reader pastes into them to do so.
//!
//! `spacelink-desktop mcp` is this same program without any window: a Model
//! Context Protocol server (the `spacelink-memory` crate) over standard input
//! and output. It reads settings.json for every call and never writes it, so
//! the switches in the settings window count at once.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use spacelink_memory::access::{Access, DEFAULT_FOLDER, Level, clean, fold, hides_something, tidy};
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
    /// Tidied, or refused in a sentence. `vault` is the notes folder, on the PC
    /// that has it. An address or a token that is missing is no reason: they
    /// are typed one after the other, and each call says so meanwhile.
    pub fn checked(mut self, vault: Option<&Path>) -> Result<Assistant, String> {
        self.folder = folder(&self.folder)?;
        let hidden = std::mem::take(&mut self.hidden);
        for path in hidden.iter().map(|path| path.trim()).filter(|path| !path.is_empty()) {
            // Refused rather than dropped: the reader would take it for hidden.
            let path = in_vault(path, vault)?;
            if !self.hidden.contains(&path) {
                self.hidden.push(path);
            }
        }
        self.token = self.token.trim().to_string();
        self.address = match self.address.trim() {
            "" => String::new(),
            address => origin(address)?,
        };
        Ok(self)
    }

    /// With the token that is saved when none was typed: the window is never
    /// given it. A token is for one PC, so another address needs its own.
    pub fn keeping_token(mut self, saved: &Assistant) -> Assistant {
        // One typed before any address is for the address that follows.
        if self.token.is_empty() && (self.address == saved.address || saved.address.is_empty()) {
            self.token = saved.token.clone();
        }
        self
    }
}

/// A folder to hide, from what the reader typed: as the notes name it, or by
/// its full path, which is how the settings window shows the notes folder.
fn in_vault(typed: &str, vault: Option<&Path>) -> Result<String, String> {
    let path = tidy(typed).ok_or_else(|| format!("\"{typed}\" is not a folder in your notes."))?;
    let parts: Vec<&str> = path.split('/').collect();
    let folder = vault.and_then(|vault| {
        [Some(vault.to_path_buf()), vault.canonicalize().ok()].into_iter().flatten().find_map(|vault| {
            let vault = tidy(vault.to_str()?.trim_start_matches(r"\\?\"))?;
            let depth = vault.split('/').count();
            let inside = parts.len() >= depth && vault.split('/').zip(&parts).all(|(a, b)| fold(a) == fold(b));
            // One part is a folder in the notes, whatever theirs is called.
            (inside && depth > 1).then_some(depth)
        })
    });
    if let Some(depth) = folder {
        let inside = parts[depth..].join("/");
        if inside.is_empty() {
            return Err(format!("\"{typed}\" is the notes folder itself. To hide all of it, turn AI memory off."));
        }
        return Ok(inside);
    }
    let drive =
        parts[0].len() == 2 && parts[0].ends_with(':') && parts[0].starts_with(|c: char| c.is_ascii_alphabetic());
    if drive || (vault.is_none() && typed.starts_with(['/', '\\', '~'])) {
        return Err(format!(
            "\"{typed}\" is not a folder in your notes. Write it as the notes show it, such as Private or Work/Salaries."
        ));
    }
    Ok(path)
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
        (Role::Host, Some(root)) => Place::Here { root, port: config.port, token: config.token, lock: lock(path) },
        (Role::Host, None) => {
            return Err(
                "SpaceLink has no notes folder yet. The user can choose one by opening the SpaceLink app.".into()
            );
        }
    };
    Ok(Settings { access: Access::new(access, &folder, &hidden), place })
}

/// The file that keeps changes in turn, beside the settings file. Every AI app
/// holds it while it changes a note, and the app itself while it starts, stops
/// or moves its server (`crates/spacelink-memory/src/turn.rs`).
pub fn lock(settings: &Path) -> PathBuf {
    settings.with_file_name("assistant.lock")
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
    /// Those of `hidden` there is nothing of in the notes now.
    unmatched: Vec<String>,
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
    let vault = config.vault.as_deref().filter(|_| config.role == Role::Host);
    let unmatched =
        vault.map_or(Vec::new(), |vault| hidden.iter().filter(|path| !hides_something(vault, path)).cloned().collect());
    let home = settings_home(std::env::var_os("XDG_CONFIG_HOME"), dirs::home_dir());
    AssistantView {
        enabled,
        access,
        folder,
        hidden,
        unmatched,
        address,
        has_token: !token.is_empty(),
        command: command_line(&program, home.as_deref()),
        json: json(&program, home.as_deref()),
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

/// Where Linux keeps settings, when it is not where a program without this
/// variable looks: AI apps start others with few of their own.
fn settings_home(set: Option<std::ffi::OsString>, home: Option<PathBuf>) -> Option<String> {
    let folder = set.map(PathBuf::from).filter(|folder| cfg!(target_os = "linux") && folder.is_absolute())?;
    if home.is_some_and(|home| home.join(".config") == folder) {
        return None;
    }
    folder.to_str().map(str::to_string)
}

fn passing(program: &str) -> Option<String> {
    if program.contains("/AppTranslocation/") || program.starts_with("/Volumes/") {
        return Some("Move SpaceLink to the Applications folder and open it from there first: AI apps cannot find it where it runs now.".into());
    }
    None
}

fn command_line(program: &str, settings_home: Option<&str>) -> String {
    let quoted = |text: &str| {
        if cfg!(windows) { format!("\"{text}\"") } else { format!("'{}'", text.replace('\'', r"'\''")) }
    };
    // After the name: before it, `-e` takes the name for another variable.
    let home =
        settings_home.map(|home| format!(" -e {}", quoted(&format!("XDG_CONFIG_HOME={home}")))).unwrap_or_default();
    format!("claude mcp add --scope user --transport stdio spacelink{home} -- {} {COMMAND}", quoted(program))
}

fn json(program: &str, settings_home: Option<&str>) -> String {
    let mut server = serde_json::json!({ "command": program, "args": [COMMAND] });
    if let Some(home) = settings_home {
        server["env"] = serde_json::json!({ "XDG_CONFIG_HOME": home });
    }
    let servers = serde_json::json!({ "mcpServers": { "spacelink": server } });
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
        let read: serde_json::Value = serde_json::from_str(&json(path, None)).unwrap();
        assert_eq!(read["mcpServers"]["spacelink"]["command"], path);
        assert_eq!(read["mcpServers"]["spacelink"]["args"][0], "mcp");
        #[cfg(unix)]
        assert!(command_line("/opt/it's/app", None).ends_with(r"spacelink -- '/opt/it'\''s/app' mcp"));
        assert!(read["mcpServers"]["spacelink"].get("env").is_none());
        assert!(passing("/private/var/folders/x/AppTranslocation/y/SpaceLink.app/Contents/MacOS/s").is_some());
        assert!(passing("/Applications/SpaceLink.app/Contents/MacOS/spacelink-desktop").is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_settings_folder_of_ones_own_is_told_to_the_ai_app() {
        let home = |set: &str| settings_home(Some(set.into()), Some("/home/a".into()));
        assert_eq!((home("/home/a/.config"), home("relative"), home("")), (None, None, None));
        assert_eq!(settings_home(None, Some("/home/a".into())), None);
        let other = home("/home/a/my settings").unwrap();
        assert!(
            command_line("/x", Some(&other)).contains("spacelink -e 'XDG_CONFIG_HOME=/home/a/my settings' -- '/x' mcp")
        );
        let read: serde_json::Value = serde_json::from_str(&json("/x", Some(&other))).unwrap();
        assert_eq!(read["mcpServers"]["spacelink"]["env"]["XDG_CONFIG_HOME"], other);
    }

    #[test]
    fn a_hidden_folder_is_understood_as_a_full_path_too() {
        let folder = tempfile::tempdir().unwrap();
        let vault = folder.path().join("My Notes");
        std::fs::create_dir_all(vault.join("Private")).unwrap();
        let full = |rest: &str| format!("{}{rest}", vault.display());
        let hide = |typed: &str| in_vault(typed, Some(&vault));
        for typed in ["Private", "/Private/", &full("/Private"), &full("/private/").to_uppercase()] {
            assert_eq!(hide(typed).unwrap().to_lowercase(), "private", "{typed}");
        }
        assert!(hide(&full("")).unwrap_err().contains("the notes folder itself"));
        assert!(hide(r"D:\Other\Private").is_err() && hide("../Private").is_err());
        assert_eq!(
            in_vault(r"c:\users\ana\Notes\Work\Pay", Some(Path::new(r"C:\Users\Ana\Notes"))).unwrap(),
            "Work/Pay"
        );
        // Another PC's notes: its folders are not known here.
        assert!(in_vault("/home/ana/Notes/Private", None).is_err());
        assert_eq!(in_vault("Work/Pay", None).unwrap(), "Work/Pay");

        let mut config = Config::fresh();
        config.vault = Some(vault.clone());
        config.assistant.hidden = vec!["private".into(), "Private, Work".into()];
        assert_eq!(view(&config).unmatched, ["Private, Work"]);
        config.role = Role::Client;
        assert!(view(&config).unmatched.is_empty());
    }

    #[test]
    fn a_token_goes_only_to_the_pc_it_is_for() {
        let at = |address: &str, token: &str| Assistant {
            address: address.into(),
            token: token.into(),
            ..Assistant::default()
        };
        let saved = at("http://a:4899", "token of a");
        assert_eq!(at("http://a:4899", "").keeping_token(&saved).token, "token of a");
        assert_eq!(at("http://b:4899", "").keeping_token(&saved).token, "");
        assert_eq!(at("", "").keeping_token(&saved).token, "");
        assert_eq!(at("http://b:4899", "").keeping_token(&at("", "typed first")).token, "typed first");
        assert_eq!(at("http://b:4899", "token of b").keeping_token(&saved).token, "token of b");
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
        let tidy = typed(" /AI/Memory/ ", &["Private/", "", " Private"], "192.168.1.20:4899/").checked(None).unwrap();
        assert_eq!((tidy.folder.as_str(), tidy.token.as_str()), ("AI/Memory", "t"));
        assert_eq!(tidy.hidden, ["Private"]);
        assert_eq!(tidy.address, "http://192.168.1.20:4899");
        let https = typed("Memory", &[], "https://pc.example.ts.net/x").checked(None).unwrap();
        assert_eq!(https.address, "https://pc.example.ts.net");
        for folder in ["", "..", ".hidden", "node_modules", "Library", "a:b", "Memory."] {
            assert!(typed(folder, &[], "").checked(None).is_err(), "{folder}");
        }
        assert!(typed("Memory", &["../x"], "").checked(None).is_err());
        assert!(typed("Memory", &[], "").checked(None).is_ok());
        assert!(typed("Memory", &["Acme Inc."], "").checked(None).is_ok());
        assert!(typed("Memory", &[], "ftp://x").checked(None).is_err());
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
