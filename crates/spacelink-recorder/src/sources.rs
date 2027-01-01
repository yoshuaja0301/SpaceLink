//! Where the AI apps on this PC keep their sessions.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};

use crate::session::{ANTIGRAVITY, App, CLAUDE_CODE, CODEX, COWORK, GEMINI_CLI, Session};
use crate::transcripts;

/// The folders to look in.
#[derive(Debug, Clone, Default)]
pub struct Places {
    /// The user's own folder.
    pub home: PathBuf,
    /// Where apps keep their data, in which Claude's desktop app has a folder:
    /// `~/Library/Application Support`, or `AppData\Roaming`.
    pub data: Option<PathBuf>,
    /// Set by `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, for those who moved them.
    pub claude: Option<PathBuf>,
    pub codex: Option<PathBuf>,
}

/// A file with a session in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub app: App,
    pub path: PathBuf,
    /// What the session is called where the file does not say it.
    pub id: String,
}

/// What is in `folder`, in order. Nothing, where there is no such folder.
fn within(folder: &Path) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> =
        fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).collect();
    all.sort();
    all
}

/// The same, `depth` folders further in.
fn deeper(folder: &Path, depth: usize) -> Vec<PathBuf> {
    (0..depth).fold(within(folder), |all, _| all.iter().flat_map(|folder| within(folder)).collect())
}

fn ends(path: &Path, extension: &str) -> bool {
    path.extension() == Some(OsStr::new(extension))
}

fn stem(path: &Path) -> String {
    path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

impl Places {
    /// The places of whoever runs this program.
    pub fn of(home: PathBuf, data: Option<PathBuf>) -> Places {
        let set = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
        Places { home, data, claude: set("CLAUDE_CONFIG_DIR"), codex: set("CODEX_HOME") }
    }

    pub fn sessions(&self) -> Vec<Found> {
        let mut all = Vec::new();
        let mut add = |app, path: PathBuf, id| all.push(Found { app, path, id });

        let claude = self.claude.clone().unwrap_or_else(|| self.home.join(".claude"));
        // Deeper ones are those of helpers.
        for path in deeper(&claude.join("projects"), 1).into_iter().filter(|path| ends(path, "jsonl")) {
            let id = stem(&path);
            add(CLAUDE_CODE, path, id);
        }
        if let Some(data) = &self.data {
            for folder in deeper(&data.join("Claude/local-agent-mode-sessions"), 2) {
                let path = folder.join("audit.jsonl");
                if path.is_file() {
                    add(COWORK, path, folder.file_name().unwrap_or_default().to_string_lossy().into_owned());
                }
            }
        }
        // By year, month and day.
        let codex = self.codex.clone().unwrap_or_else(|| self.home.join(".codex"));
        for path in deeper(&codex.join("sessions"), 3).into_iter().filter(|path| ends(path, "jsonl")) {
            let id = stem(&path);
            add(CODEX, path, id);
        }
        let google = self.home.join(".gemini");
        for project in within(&google.join("tmp")) {
            for path in within(&project.join("chats")) {
                if ends(&path, "jsonl") || ends(&path, "json") {
                    let id = stem(&path);
                    add(GEMINI_CLI, path, id);
                }
            }
        }
        for store in ["antigravity", "antigravity-cli", "antigravity-ide"] {
            for folder in within(&google.join(store).join("brain")) {
                let path = folder.join(".system_generated/logs/transcript.jsonl");
                if path.is_file() {
                    add(ANTIGRAVITY, path, folder.file_name().unwrap_or_default().to_string_lossy().into_owned());
                }
            }
        }
        all
    }
}

impl Found {
    /// What is in the file; `None` when that is not a session of the user.
    pub fn read(&self) -> std::io::Result<Option<Session>> {
        let input = BufReader::new(File::open(&self.path)?);
        let mut session = match self.app {
            CLAUDE_CODE | COWORK => Some(transcripts::claude(self.app, &self.id, input)),
            CODEX => transcripts::codex(&self.id, input),
            GEMINI_CLI => transcripts::gemini(self.app, &self.id, input),
            _ => Some(transcripts::antigravity(self.app, &self.id, input)),
        };
        if let Some(session) = &mut session {
            self.look_beside(session);
        }
        Ok(session)
    }

    /// What the app keeps of the session in another file.
    fn look_beside(&self, session: &mut Session) {
        let read = |path: PathBuf| fs::read_to_string(path).ok();
        match self.app {
            GEMINI_CLI => {
                let project = self.path.parent().and_then(Path::parent);
                let folder = project.and_then(|project| read(project.join(".project_root")));
                session.folder = folder.map(|folder| folder.trim().to_string()).filter(|folder| !folder.is_empty());
            }
            COWORK => {
                // `local_….json` beside the folder `local_…`.
                let about = self.path.parent().and_then(|folder| read(folder.with_extension("json")));
                let about: serde_json::Value =
                    about.and_then(|about| serde_json::from_str(&about).ok()).unwrap_or_default();
                session.title = about["title"].as_str().map(String::from).or(session.title.take());
                // The other one is a folder within the machine that Cowork runs in.
                let folder = about["userSelectedFolders"][0].as_str();
                session.folder = folder.map(String::from);
            }
            ANTIGRAVITY => {
                // …/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl
                let asked = self.path.ancestors().nth(5).and_then(|store| read(store.join("history.jsonl")));
                for line in asked.iter().flat_map(|asked| asked.lines()).filter(|line| line.contains(&self.id)) {
                    let line: serde_json::Value = serde_json::from_str(line).unwrap_or_default();
                    if line["conversationId"] == self.id.as_str()
                        && let Some(folder) = line["workspace"].as_str()
                    {
                        session.folder = Some(folder.to_string());
                        break;
                    }
                }
            }
            _ => {}
        }
    }
}
