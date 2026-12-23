//! Changes an AI has suggested, waiting for a person to decide.
//!
//! Only the names and shapes so far, and what they say of a server that keeps no
//! suggestions. Nothing calls this yet. `server/proposals.mjs` is the same in
//! Node. Like the history, all of it blocks while it reads and writes files.

use std::path::PathBuf;

use bytes::Bytes;
use serde::{Deserialize, Serialize};

use crate::common::{Actor, VaultError};
use crate::history::{Action, By, Change};

/// A suggestion, against the text the file had when it was made. It is never
/// written again: what became of it is a file of its own ([`Settled`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    pub id: String,
    pub time: i64,
    pub action: Action,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The hash of the text it was made against.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// The hash of the text suggested.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Accepted,
    Rejected,
    Withdrawn,
}

/// What became of a suggestion, and by whom.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settled {
    pub result: Outcome,
    pub time: i64,
    pub by: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The entry of the history it became.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
}

/// A suggestion, and what became of it: `None` while it waits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub proposal: Proposal,
    pub settled: Option<Settled>,
}

/// Which suggestions are asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Query {
    /// The waiting ones or the settled ones; both when left out.
    pub waiting: Option<bool>,
    pub path: Option<String>,
    /// An id: only what is older.
    pub before: Option<String>,
    pub limit: usize,
}

impl Default for Query {
    fn default() -> Self {
        Query { waiting: None, path: None, before: None, limit: 100 }
    }
}

/// Newest first. `waiting` counts all that wait and that the caller may see.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Page {
    pub proposals: Vec<Listed>,
    pub next: Option<String>,
    pub waiting: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Base,
    After,
}

/// One side of a suggestion. It comes along itself because the caller has to ask
/// whether it may be seen. `body` is `None` for a text no longer kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptText {
    pub proposal: Proposal,
    pub body: Option<Bytes>,
}

/// Of several who settle a suggestion at once, exactly one does. The others get
/// it as that one left it, and `already`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decided {
    pub proposal: Proposal,
    pub settled: Settled,
    pub already: bool,
}

/// The suggestions of one vault.
#[derive(Debug)]
pub struct Proposals {}

impl Proposals {
    /// For the folder of notes at `root`.
    pub fn new(_root: PathBuf) -> Proposals {
        Proposals {}
    }

    /// The same suggestion made again is the same one. One that cannot be kept
    /// is refused, never taken quietly: who made it would wait for an answer.
    pub fn keep(&self, _change: Change, _by: &By) -> Result<Proposal, VaultError> {
        let message = "The suggestion could not be kept, and nothing was changed.".into();
        Err(VaultError::Refused { status: 503, message })
    }

    /// Only what `can` lets the caller see.
    pub fn list(&self, _query: &Query, _can: &dyn Fn(&Proposal) -> bool) -> Result<Page, VaultError> {
        Ok(Page::default())
    }

    /// `None` when there is no such suggestion.
    pub fn text(&self, _id: &str, _side: Side) -> Result<Option<KeptText>, VaultError> {
        Ok(None)
    }

    /// `None` when there is no such suggestion.
    pub fn settle(&self, _id: &str, _how: Settled) -> Result<Option<Decided>, VaultError> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both files are read by the Node server too.
    #[test]
    fn a_suggestion_and_its_end_are_written_as_they_were_read() {
        let kept = r#"{"id":"0mk3","time":1782200000000,"action":"rename","path":"B.md","from":"A.md","base":"9f2c","after":"b71e","actor":{"kind":"ai","id":"k","name":"K","via":"key"},"session":"s"}"#;
        assert_eq!(serde_json::to_string(&serde_json::from_str::<Proposal>(kept).unwrap()).unwrap(), kept);
        for settled in [
            r#"{"result":"accepted","time":5,"by":{"kind":"person","id":"owner","name":"Owner","via":"token"},"entry":"0mk4"}"#,
            r#"{"result":"rejected","time":5,"by":{"kind":"person","id":"rina","name":"Rina","via":"key"},"reason":"Keep the old dates."}"#,
        ] {
            assert_eq!(serde_json::to_string(&serde_json::from_str::<Settled>(settled).unwrap()).unwrap(), settled);
        }
    }

    #[test]
    fn what_cannot_be_kept_is_not_taken_quietly() {
        let actor =
            Actor { kind: crate::common::ActorKind::Ai, id: "k".into(), name: "K".into(), via: None, device: None };
        let by = By { actor, client: None, session: None, undoes: Vec::new(), restores: None, accepts: None };
        let before = crate::history::Before::Nothing;
        let change = Change { action: Action::Create, path: "A.md".into(), from: None, before, after: None };
        let error = Proposals::new(PathBuf::from("/nowhere")).keep(change, &by).unwrap_err();
        assert_eq!((error.status(), error.is_deliberate()), (503, true));
        assert_eq!(error.body_json(), r#"{"error":"The suggestion could not be kept, and nothing was changed."}"#);
    }
}
