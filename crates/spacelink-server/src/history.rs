//! What was changed, by whom, and the text from before.
//!
//! Only the names and shapes so far, and what they say of a vault that keeps no
//! history: every change goes ahead, and none is remembered. Nothing calls this
//! yet. The files it will keep are a contract with the Node server
//! (`server/history.mjs`), since a vault may be opened by either in turn.
//!
//! Everything here may read and write files, and blocks while it does.

use std::path::PathBuf;

use bytes::Bytes;
use serde::{Deserialize, Serialize};

use crate::common::{Actor, ActorKind, HistoryOptions, VaultError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Create,
    Edit,
    Remove,
    Rename,
    /// Not a change: from here on nothing older is known of the file. It stands
    /// in the log only, so that another PC's lines about it are left out too.
    Forget,
}

/// The bytes a file held or is to hold, by their hash. `body` is `None` when
/// they are too many to keep a copy of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub hash: String,
    pub body: Option<Bytes>,
}

/// What was there before a change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Before {
    Nothing,
    Version(Version),
    /// Something that cannot be read, with the system's code for why (`EACCES`).
    Unreadable(String),
}

/// One change to one file, as the store is about to make it, with the file's
/// lock held. A rename has only `after`, whose text is not kept again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub action: Action,
    pub path: String,
    /// The old name, for a rename.
    pub from: Option<String>,
    pub before: Before,
    /// `None` when the file goes.
    pub after: Option<Version>,
}

/// Who asked for a change, and what the request said about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct By {
    pub actor: Actor,
    /// The open app it came from: a person's saves are joined only within one.
    pub client: Option<String>,
    /// What an AI groups its changes by.
    pub session: Option<String>,
    /// The entries it takes back.
    pub undoes: Vec<String>,
    /// The entry whose old text it puts back.
    pub restores: Option<String>,
    /// The suggestion it accepts. `actor` is then who made that.
    pub accepts: Option<Accepted>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accepted {
    pub proposal: String,
    pub by: Actor,
    /// Whether the suggestion was changed first.
    pub edited: bool,
}

/// Why a text is not kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NoText {
    Unknown,
    TooBig,
}

/// A line of the log: the keys in the order they are written in, those with
/// nothing to say left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub v: u32,
    /// Sorts by time.
    pub id: String,
    pub time: i64,
    pub action: Action,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// All the names of a file that was forgotten.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub names: Vec<String>,
    /// A hash, and the name of the text it is of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_before: Option<NoText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_after: Option<NoText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub undoes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restores: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_by: Option<Actor>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
    /// When the last of the saves it stands for was made, and how many they are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saves: Option<u32>,
    /// Found afterwards, so `time` is when it was noticed.
    #[serde(default, skip_serializing_if = "is_false")]
    pub late: bool,
    /// The change did not happen after all.
    #[serde(default, skip_serializing_if = "is_false")]
    pub void: bool,
}

fn is_false(value: &bool) -> bool {
    !value
}

/// Which entries are asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Query {
    /// With its earlier names.
    pub path: Option<String>,
    /// An actor's id.
    pub actor: Option<String>,
    pub kind: Option<ActorKind>,
    pub session: Option<String>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// An id: only what is older.
    pub before: Option<String>,
    pub limit: usize,
}

impl Default for Query {
    fn default() -> Self {
        Query { path: None, actor: None, kind: None, session: None, since: None, until: None, before: None, limit: 100 }
    }
}

/// An entry as `GET /api/history` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    #[serde(flatten)]
    pub entry: Entry,
    pub undone: bool,
    pub text_kept: bool,
}

/// Newest first. `next` is the `before` of the page after this one.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
pub struct Page {
    pub entries: Vec<Listed>,
    pub next: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Before,
    After,
}

/// One side of a change. The entry comes along because the caller has to ask
/// whether its paths may be read. `body` is `None` for one no longer kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptText {
    pub entry: Entry,
    pub body: Option<Bytes>,
}

/// A change that was prepared: for [`History::failed`], and for telling who
/// listens.
#[derive(Debug, Default)]
pub struct Token {
    /// The entry that was written. `None` when the change stands in an earlier
    /// one, or could not be remembered.
    pub entry: Option<Entry>,
}

/// What `GET /api/vault` says of the history. `problem` is a sentence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Working {
    pub working: bool,
    pub days: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// The history of one vault.
#[derive(Debug)]
pub struct History {}

impl History {
    /// For the folder of notes at `root`. `device` and `record_outside` are as
    /// in [`crate::ServerConfig`].
    pub fn new(_root: PathBuf, _options: HistoryOptions, _device: Option<String>, _record_outside: bool) -> History {
        History {}
    }

    /// Keeps the texts and the entry, before the change is made. An error is the
    /// refusal of the change, never one of a person's.
    pub fn prepare(&self, _change: Change, _by: &By) -> Result<Token, VaultError> {
        Ok(Token::default())
    }

    /// The change that was prepared did not happen.
    pub fn failed(&self, _token: Token) {}

    /// A change seen in the folder that no request made: what is at `path` now,
    /// or `None` when nothing is.
    pub fn outside(&self, _path: &str, _after: Option<Version>) {}

    /// Writes down what is still only in memory.
    pub fn flush(&self) {}

    /// Only what `can` lets the caller read.
    pub fn list(&self, _query: &Query, _can: &dyn Fn(&str) -> bool) -> Result<Page, VaultError> {
        Ok(Page::default())
    }

    /// `None` when there is no such change.
    pub fn text(&self, _id: &str, _side: Side) -> Result<Option<KeptText>, VaultError> {
        Ok(None)
    }

    /// Erases what is known of a file. Returns how many entries that were.
    pub fn forget(&self, _path: &str, _by: &By) -> Result<usize, VaultError> {
        Ok(0)
    }

    pub fn working(&self) -> Working {
        Working { working: false, days: 0, problem: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::Via;

    /// The log is read by the Node server too, so each line has to stay as it is.
    #[test]
    fn a_line_of_the_log_is_written_as_it_was_read() {
        // What the shared log has no line of.
        let restored = r#"{"v":1,"id":"0mk3xa001-00000002","time":1782200600000,"action":"edit","path":"A.md","after":"ab","noBefore":"unknown","noAfter":"too-big","actor":{"kind":"ai","id":"k","name":"K","via":"key"},"restores":"0mk3x9r00-11ffab09","proposal":"0mk3x9r01-00000000","approvedBy":{"kind":"person","id":"rina","name":"Rina","via":"key"},"edited":true,"until":1782200700000,"saves":20}"#;
        let logs = [
            include_str!("../../../server/testing/fixtures/history-log/history/2026-11.1a2b3c4d.ndjson"),
            include_str!("../../../server/testing/fixtures/history-log/history/2026-12.1a2b3c4d.ndjson"),
            include_str!("../../../server/testing/fixtures/history-log/history/2026-12.9f8e7d6c.ndjson"),
        ];
        // The lines nobody can read are there on purpose.
        let whole = |line: &&str| serde_json::from_str::<serde_json::Value>(line).is_ok_and(|line| line.is_object());
        let lines: Vec<&str> = logs.iter().flat_map(|log| log.lines()).filter(whole).chain([restored]).collect();
        assert!(lines.len() > 20, "only {} lines", lines.len());
        for line in lines {
            let entry: Entry = serde_json::from_str(line).unwrap_or_else(|error| panic!("{error}: {line}"));
            assert_eq!(serde_json::to_string(&entry).unwrap(), line);
        }
        let known =
            r#"{"v":1,"id":"a","time":1,"action":"create","path":"A.md","actor":{"kind":"ai","id":"k","name":"K"}}"#;
        let newer = known.replacen("{\"v\":1", "{\"v\":1,\"mood\":{\"later\":[1]}", 1);
        assert_eq!(serde_json::from_str::<Entry>(&newer).unwrap(), serde_json::from_str::<Entry>(known).unwrap());
    }

    #[test]
    fn an_entry_is_listed_with_what_became_of_it() {
        let actor = Actor { kind: ActorKind::Ai, id: "k".into(), name: "K".into(), via: Some(Via::Key), device: None };
        let entry = Entry {
            v: 1,
            id: "a".into(),
            time: 5,
            action: Action::Create,
            path: "A.md".into(),
            from: None,
            names: Vec::new(),
            before: None,
            after: Some("ab".into()),
            no_before: None,
            no_after: None,
            size: Some(2),
            actor,
            session: None,
            undoes: Vec::new(),
            restores: None,
            proposal: None,
            approved_by: None,
            edited: false,
            until: None,
            saves: None,
            late: false,
            void: false,
        };
        let page = Page { entries: vec![Listed { entry, undone: false, text_kept: true }], next: None };
        assert_eq!(
            serde_json::to_string(&page).unwrap(),
            r#"{"entries":[{"v":1,"id":"a","time":5,"action":"create","path":"A.md","after":"ab","size":2,"actor":{"kind":"ai","id":"k","name":"K","via":"key"},"undone":false,"textKept":true}],"next":null}"#
        );
    }
}
