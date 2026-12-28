//! What was changed, by whom, and the text from before.
//!
//! It lives in `<vault>/.spacelink/history`: a log for each month and PC, and
//! the texts by their hash. The files are a contract with the Node server
//! (`server/history.mjs`), since a vault may be opened by either in turn, or by
//! several PCs through a synced folder: `server/testing/fixtures/history-log/`.
//!
//! Everything here may read and write files, and blocks while it does.
//!
//! Layout:
//! - this file: the shapes, and [`History`], which everybody else uses;
//! - `record`: what a change is written down as, and the saves joined into one;
//! - `outside`: what changed without a server, while one ran and before;
//! - `logs`: reading the logs, and what is listed of them;
//! - `suggested`: what AIs suggested and a person has to decide on;
//! - `files`: the folder, the texts and the ids;
//! - `pcs`: what the other PCs on the folder keep, and since when all is there;
//! - `sweep`: keeping it small, and erasing.
//!
//! Two locks, `state` before `logs` where both are taken, and never one of them
//! while [`History::on_entry`]'s listener is called. `suggesting` comes before both.

use std::path::PathBuf;
use std::sync::Arc;

use bytes::Bytes;
use serde::{Deserialize, Serialize};

use crate::access::Access;
use crate::common::{Actor, ActorKind, HistoryOptions, VaultError};
use crate::proposals::{self, Decided, Outcome, Proposal, Settled};

mod files;
mod logs;
mod outside;
mod pcs;
mod record;
mod suggested;
mod sweep;

use record::{Recorder, TakeBack};

/// The most bytes a text may have to be kept.
pub const MAX_KEPT_BYTES: u64 = 8 * 1024 * 1024;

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

/// The bytes a file held or is to hold, by their hash, which is empty when
/// nobody read them. `body` is `None` when they are more than
/// [`MAX_KEPT_BYTES`], too many to keep a copy of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    pub hash: String,
    pub body: Option<Bytes>,
    pub size: u64,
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
/// lock held. A rename has only `after`, whose text is not kept again, and one that
/// is only suggested only `before`: which text it was.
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
    /// Why, in a few words, and the note of the task it is part of.
    pub why: Option<String>,
    pub task: Option<String>,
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
    /// What there is about those that it leaves alone, by ids in pairs: all after
    /// the first and up to the second. The empty one is before all.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spares: Vec<String>,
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
    /// Why it was made, in the words of whoever made it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// The note of the task it was part of. It may be gone, or never have been.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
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
    take_back: Option<TakeBack>,
    /// The suggestion that was settled with it.
    pub accepted: Option<Box<Proposal>>,
}

/// What `GET /api/vault` says of the history. `problem` is a sentence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Working {
    pub working: bool,
    pub days: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    /// Whether another PC on this folder has a program from before, which drops
    /// old versions for all. For whoever has the notes to know, and nobody else.
    #[serde(skip_serializing_if = "is_false")]
    pub older: bool,
}

/// The history of one vault.
pub struct History {
    recorder: Arc<Recorder>,
}

impl std::fmt::Debug for History {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("History").field("root", &self.recorder.root).finish_non_exhaustive()
    }
}

impl Drop for History {
    fn drop(&mut self) {
        self.close();
    }
}

impl History {
    /// For the folder of notes at `root`. `device` and `record_outside` are as
    /// in [`crate::ServerConfig`]. Touches nothing on disk yet.
    pub fn new(root: PathBuf, options: HistoryOptions, device: Option<String>, record_outside: bool) -> History {
        History { recorder: Arc::new(Recorder::new(root, options, device, record_outside)) }
    }

    /// `tell` is given each entry that did not come from the change of a
    /// [`History::prepare`]: one from outside, also when it is written later
    /// than that was seen, and one found late, just before a change. Not those of
    /// [`History::catch_up`]. Set once, before the first use.
    pub fn on_entry(&self, tell: Box<dyn Fn(&Entry) + Send + Sync>) {
        let _ = self.recorder.tell.set(tell);
    }

    /// The folder is watched from now on: compare it with what was known of it.
    /// Returns at once; the work is done on a thread of its own.
    pub fn catch_up(&self) {
        self.recorder.ask_to_catch_up(false);
        Recorder::start(&self.recorder);
    }

    /// [`Self::catch_up`] when it is not the folder that was there before, so that
    /// what is remembered of that one says nothing about this one: an empty mount
    /// point is not a folder whose notes were all deleted.
    pub fn catch_up_replaced(&self) {
        self.recorder.ask_to_catch_up(true);
        Recorder::start(&self.recorder);
    }

    /// Keeps the texts and the entry, before the change is made, with the file's
    /// lock held. An error is the refusal of the change, never one of a person's.
    ///
    /// With it the suggestion that `by` accepts is settled. It names the entry,
    /// so that is written first.
    pub fn prepare(&self, change: Change, by: &By) -> Result<Token, VaultError> {
        Recorder::start(&self.recorder);
        let mut token = self.recorder.prepare(change, by)?;
        if let Some(accepted) = &by.accepts {
            match self.accept(accepted, token.entry.as_ref()) {
                Ok(Some(Decided { proposal, already: false, .. })) => token.accepted = Some(Box::new(proposal)),
                late => {
                    self.recorder.failed(token);
                    let decided = late?.ok_or_else(proposals::no_such)?;
                    return Err(decided.settled.result.already());
                }
            }
        }
        Ok(token)
    }

    /// The change that was prepared did not happen.
    pub fn failed(&self, token: Token) {
        // First, or a crash now would leave it accepted with nothing changed.
        if let Some(accepted) = &token.accepted {
            self.recorder.reopen(&accepted.id, token.entry.as_ref());
        }
        self.recorder.failed(token);
    }

    /// Settles a suggestion as accepted, as this entry or with no change at all.
    /// `None` when there is no such suggestion.
    pub fn accept(&self, accepted: &Accepted, entry: Option<&Entry>) -> Result<Option<Decided>, VaultError> {
        let settled = self.ended(Outcome::Accepted, accepted.by.clone(), None);
        self.settle(&accepted.proposal, Settled { entry: entry.map(|entry| entry.id.clone()), ..settled })
    }

    /// What settles a suggestion now.
    pub fn ended(&self, result: Outcome, by: Actor, reason: Option<String>) -> Settled {
        Settled { result, time: self.recorder.now(), by, reason, entry: None }
    }

    /// Keeps a change for a person to decide on, instead of [`Self::prepare`].
    /// Gives the suggestion, and whether it is new: the same one made again is
    /// the one that waits. An error is the refusal of it.
    pub fn suggest(&self, change: &Change, by: &By) -> Result<(Proposal, bool), VaultError> {
        Recorder::start(&self.recorder);
        self.recorder.suggest(change, by)
    }

    /// The suggestions `can` lets the caller see. `may` says which files they may
    /// read, for somebody from whom something is hidden.
    pub fn suggestions(
        &self,
        query: &proposals::Query,
        can: &dyn Fn(&Proposal) -> bool,
        may: Option<&dyn Fn(&str) -> bool>,
    ) -> Result<proposals::Page, VaultError> {
        self.recorder.suggestions(query, can, may)
    }

    /// `None` when there is no such suggestion.
    pub fn suggestion(&self, id: &str) -> Result<Option<proposals::Listed>, VaultError> {
        self.recorder.suggestion(id)
    }

    /// Whether somebody from whom something is hidden may know of one: not when
    /// its note is hidden from them now, whatever it was called then.
    pub fn is_open(&self, proposal: &Proposal, may: &dyn Fn(&str) -> bool) -> Result<bool, VaultError> {
        self.recorder.is_open(proposal, may)
    }

    /// `None` when there is no such suggestion. Whoever asks has made sure that it
    /// is theirs to see.
    pub fn suggested_text(&self, id: &str, side: proposals::Side) -> Result<Option<proposals::KeptText>, VaultError> {
        self.recorder.suggested_text(id, side)
    }

    /// `None` when there is no such suggestion. Whoever asks has made sure that
    /// it is theirs to settle.
    pub fn settle(&self, id: &str, settled: Settled) -> Result<Option<Decided>, VaultError> {
        self.recorder.settle_suggestion(id, settled)
    }

    /// `tell` is given each suggestion that nobody's request settled, because the
    /// history of its note was erased. Set once,
    /// before the first use.
    pub fn on_settled(&self, tell: Box<dyn Fn(&Proposal) + Send + Sync>) {
        let _ = self.recorder.tell_settled.set(tell);
    }

    /// A change seen in the folder that no request made: what is at `path` now,
    /// or `None` when nothing is. Called with the file's lock held.
    pub fn outside(&self, path: &str, after: Option<Version>) {
        self.recorder.outside(path, after);
    }

    /// Writes down what is still only in memory.
    pub fn flush(&self) {
        self.recorder.flush();
    }

    /// [`History::flush`], and lets another process record what changes outside.
    /// A change made after this is still recorded.
    pub fn close(&self) {
        self.recorder.close();
    }

    /// Only what `can` lets the caller read.
    pub fn list(&self, query: &Query, can: &dyn Fn(&str) -> bool) -> Result<Page, VaultError> {
        self.recorder.list(query, can)
    }

    /// [`Self::list`] for somebody from whom something is hidden: an entry names
    /// no other they cannot see.
    pub fn list_for(&self, query: &Query, can: &dyn Fn(&str) -> bool) -> Result<Page, VaultError> {
        self.recorder.list_for(query, can)
    }

    /// Those of these entries that somebody held to rules may call undone.
    pub fn may_take_back(&self, ids: &[String], can: &dyn Fn(&str, Access) -> bool) -> Result<Vec<String>, VaultError> {
        self.recorder.may_take_back(ids, can)
    }

    /// `None` when there is no such change, or none `can` lets the caller see.
    pub fn text(&self, id: &str, side: Side, can: &dyn Fn(&str) -> bool) -> Result<Option<KeptText>, VaultError> {
        self.recorder.text(id, side, can)
    }

    /// Erases what is known of a file, under every name of it the caller may
    /// change, but nothing they may not see. Returns how many entries that were.
    /// Called with the file's lock held.
    pub fn forget(&self, path: &str, by: &By, can: &dyn Fn(&str, Access) -> bool) -> Result<usize, VaultError> {
        self.recorder.forget(path, by, can)
    }

    pub fn working(&self) -> Working {
        self.recorder.working()
    }
}

#[cfg(test)]
mod shapes {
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
            spares: Vec::new(),
            before: None,
            after: Some("ab".into()),
            no_before: None,
            no_after: None,
            size: Some(2),
            actor,
            session: None,
            why: None,
            task: None,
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

#[cfg(test)]
mod tests;
