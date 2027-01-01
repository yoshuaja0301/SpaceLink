//! What is known of a session, whichever app it was in.

use chrono::{DateTime, Utc};

/// The AI app, as the notes name it, and the id it has in them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct App {
    pub id: &'static str,
    pub name: &'static str,
}

pub const CLAUDE_CODE: App = App { id: "claude-code", name: "Claude Code" };
pub const COWORK: App = App { id: "claude-cowork", name: "Claude Cowork" };
pub const CODEX: App = App { id: "codex", name: "ChatGPT Codex" };
pub const GEMINI_CLI: App = App { id: "gemini-cli", name: "Gemini" };
pub const ANTIGRAVITY: App = App { id: "antigravity", name: "Gemini Antigravity" };
/// Chats of the web sites and phone apps, from an export.
pub const CLAUDE: App = App { id: "claude-ai", name: "Claude" };
pub const CHATGPT: App = App { id: "chatgpt", name: "ChatGPT" };
pub const GEMINI: App = App { id: "gemini", name: "Gemini" };

/// One thing that was asked, with the last answer to it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Turn {
    pub at: DateTime<Utc>,
    pub asked: String,
    pub answered: String,
    /// The files that were changed for it.
    pub files: Vec<String>,
    /// Whether the app said that it was finished.
    pub done: bool,
}

impl Turn {
    pub(crate) fn changed(&mut self, file: &str) {
        let file = file.trim();
        if !file.is_empty() && !self.files.iter().any(|known| known == file) {
            self.files.push(file.to_string());
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    pub app: App,
    pub id: String,
    /// As the app calls it, when it does.
    pub title: Option<String>,
    /// The folder it worked in, by its full path.
    pub folder: Option<String>,
    pub turns: Vec<Turn>,
}

impl Session {
    pub(crate) fn new(app: App, id: &str) -> Session {
        Session { app, id: id.to_string(), title: None, folder: None, turns: Vec::new() }
    }

    pub(crate) fn asked(&mut self, at: DateTime<Utc>, what: String) {
        self.turns.push(Turn { at, asked: what, ..Turn::default() });
    }

    /// The turn that goes on. Before anything was asked there is none.
    pub(crate) fn now(&mut self) -> Option<&mut Turn> {
        self.turns.last_mut()
    }

    pub(crate) fn answered(&mut self, text: &str) {
        let text = text.trim();
        if let Some(turn) = self.now()
            && !text.is_empty()
        {
            turn.answered = text.to_string();
        }
    }
}

pub(crate) fn time(text: Option<&str>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(text?).ok().map(|time| time.with_timezone(&Utc))
}
