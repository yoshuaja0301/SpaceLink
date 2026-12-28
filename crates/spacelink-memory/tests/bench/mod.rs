//! A vault with the real server for the tests of what the memory does with tables,
//! canvases and comments. With the app closed, or running as a window would have it.
#![allow(dead_code)]

use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use spacelink_memory::access::{Access, Level};
use spacelink_memory::{Memory, Place, Settings, cli};
use spacelink_server::{HistoryOptions, RunningServer, ServerConfig, WatchMode};

pub const TOKEN: &str = "a-token-that-is-long-enough-0123456789";

/// As "Ask me first" sets it.
pub const ASK: &[&str] = &["=propose", "Memory=write"];

pub fn waits(path: &str) -> String {
    format!(
        "Not saved yet: the user has to approve this change of \"{path}\" first. Do not send it again. Tell the user it is waiting in SpaceLink, under Changes."
    )
}

/// The version an answer names.
pub fn version(told: &str) -> String {
    let rest = told.split("(version ").nth(1).unwrap_or_else(|| panic!("no version: {told}"));
    rest.split([',', ')']).next().unwrap().to_string()
}

pub struct Bench {
    folder: tempfile::TempDir,
    pub settings: Arc<Mutex<Settings>>,
}

impl Bench {
    pub fn new() -> Bench {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("notes");
        fs::create_dir(&root).unwrap();
        fs::create_dir(folder.path().join("config")).unwrap();
        let place = Place::Here {
            root,
            port: 0,
            token: TOKEN.into(),
            lock: folder.path().join("config/assistant.lock"),
            keys: folder.path().join("config/keys.json"),
            history: HistoryOptions::default(),
            meaning: None,
        };
        let settings = Settings { access: Access::new(Level::Full, "Memory", &[]), place };
        Bench { folder, settings: Arc::new(Mutex::new(settings)) }
    }

    /// The settings of the memory, for all apps.
    pub fn set(&self, level: Level, hidden: &[&str]) {
        let hidden: Vec<String> = hidden.iter().map(|path| path.to_string()).collect();
        self.settings.lock().unwrap().access = Access::new(level, "Memory", &hidden);
    }

    /// The rules of every AI app, each written as `Folder=level`.
    pub fn rules(&self, rules: &[&str]) {
        let access = |rule: &&str| {
            let (folder, access) = rule.rsplit_once('=').unwrap();
            json!({ "folder": folder, "access": access })
        };
        let access: Vec<Value> = rules.iter().map(access).collect();
        let text = json!({ "version": 1, "keys": [{ "id": "*", "kind": "app", "access": access }] }).to_string();
        // Of another length each time: two in a row may have one time.
        let file = self.folder.path().join("config/keys.json");
        let old = fs::metadata(&file).map_or(0, |there| there.len() as usize);
        fs::write(file, format!("{text}{}", " ".repeat((old + 1).saturating_sub(text.len())))).unwrap();
    }

    pub fn ai(&self, app: &str) -> Memory {
        let settings = self.settings.clone();
        Memory::new(Box::new(move || Ok(settings.lock().unwrap().clone()))).in_one_session().asked_by(app, || false)
    }

    /// The same by command, with `input` as standard input.
    pub fn runs(&self, arguments: &[&str], input: &str) -> Result<String, String> {
        let settings = self.settings.clone();
        let arguments: Vec<String> = arguments.iter().map(|word| word.to_string()).collect();
        cli::run(Box::new(move || Ok(settings.lock().unwrap().clone())), &arguments, input.as_bytes())
    }

    pub fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join("notes").join(path)
    }

    pub fn put(&self, path: &str, text: &str) {
        fs::create_dir_all(self.at(path).parent().unwrap()).unwrap();
        fs::write(self.at(path), text).unwrap();
    }

    pub fn get(&self, path: &str) -> String {
        fs::read_to_string(self.at(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
    }

    /// The app, with its window on a port the settings name.
    pub fn app(&self) -> App {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let config = ServerConfig {
            vault: self.at(""),
            token: TOKEN.into(),
            accounts_file: None,
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::platform_default(),
            keys_file: Some(self.folder.path().join("config/keys.json")),
            device: None,
            history: HistoryOptions::default(),
            record_outside: true,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        };
        let server = runtime.block_on(spacelink_server::start(config)).map_err(|e| e.message).unwrap();
        self.set_port(server.local_addr().port());
        App { runtime, server }
    }

    pub fn set_port(&self, new: u16) {
        let Place::Here { port, .. } = &mut self.settings.lock().unwrap().place else { panic!("not here") };
        *port = new;
    }
}

pub struct App {
    runtime: tokio::runtime::Runtime,
    server: RunningServer,
}

impl App {
    pub fn at(&self) -> SocketAddr {
        self.server.local_addr()
    }

    pub fn quit(self) {
        self.runtime.block_on(self.server.shutdown());
    }

    /// As the window asks, for the person at it.
    pub fn asks(&self, what: &str) -> Value {
        serde_json::from_str(&self.text(what)).unwrap()
    }

    pub fn text(&self, what: &str) -> String {
        let mut answer = ureq::get(format!("http://{}{what}", self.at()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .call()
            .unwrap();
        answer.body_mut().read_to_string().unwrap()
    }

    pub fn waiting(&self) -> Vec<Value> {
        self.asks("/api/proposals?state=waiting")["proposals"].as_array().unwrap().clone()
    }

    pub fn turns_down(&self, id: &str, reason: &str) {
        ureq::post(format!("http://{}/api/proposals/settle", self.at()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .header("content-type", "application/json")
            .send(json!({ "id": id, "result": "rejected", "reason": reason }).to_string())
            .unwrap();
    }

    /// Accepts it, with the text the person agreed to.
    pub fn accepts(&self, suggestion: &Value, text: &str) {
        let base = suggestion["base"].as_str().map_or("*".to_string(), |base| format!("\"{base}\""));
        ureq::put(format!("http://{}/api/file?path={}", self.at(), suggestion["path"].as_str().unwrap()))
            .header("authorization", format!("Bearer {TOKEN}"))
            .header("if-match", base)
            .header("x-spacelink-proposal", suggestion["id"].as_str().unwrap())
            .send(text)
            .unwrap();
    }
}
