//! Changes an AI has suggested, waiting for a person to decide.
//!
//! The shapes, and what is said of them. Their files lie beside the history,
//! which keeps their texts, so [`crate::history::History`] is asked for them
//! (`history/suggested.rs`). `server/proposals.mjs` is the same in Node.

use bytes::Bytes;
use serde::{Deserialize, Serialize, Serializer};

use crate::common::{Actor, VaultError};
use crate::history::Action;

/// How many one AI may have waiting. A person has to look at each.
pub const MOST_WAITING: usize = 200;
/// How many characters the reason for turning one down may have.
pub const LONGEST_REASON: usize = 500;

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
    /// As in an entry of the history, which gets both when it is accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Accepted,
    Rejected,
    Withdrawn,
}

impl Outcome {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Outcome::Accepted => "accepted",
            Outcome::Rejected => "rejected",
            Outcome::Withdrawn => "withdrawn",
        }
    }

    /// What somebody is told who comes too late.
    pub(crate) fn already(self) -> VaultError {
        refused(409, format!("That suggestion was already {}.", self.word()))
    }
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

/// As `GET /api/proposals` lists it.
impl Serialize for Listed {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Said<'a> {
            #[serde(flatten)]
            proposal: &'a Proposal,
            state: &'static str,
            #[serde(flatten)]
            settled: Option<End<'a>>,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct End<'a> {
            result: Outcome,
            settled_at: i64,
            by: &'a Actor,
            #[serde(skip_serializing_if = "Option::is_none")]
            reason: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            entry: Option<&'a str>,
        }
        let settled = self.settled.as_ref().map(|end| End {
            result: end.result,
            settled_at: end.time,
            by: &end.by,
            reason: end.reason.as_deref(),
            entry: end.entry.as_deref(),
        });
        let state = if settled.is_some() { "settled" } else { "waiting" };
        Said { proposal: &self.proposal, state, settled }.serialize(serializer)
    }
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
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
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

/// One side of a suggestion. `body` is `None` for a text no longer kept, and for
/// a side it does not have.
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

pub(crate) fn refused(status: u16, message: impl Into<String>) -> VaultError {
    VaultError::Refused { status, message: message.into() }
}

pub(crate) fn no_such() -> VaultError {
    VaultError::NotFound("There is no such suggestion.".into())
}

/// Never taken quietly: whoever suggested it would wait for an answer.
pub(crate) fn not_kept() -> VaultError {
    refused(503, "The suggestion could not be kept, and nothing was changed.")
}

pub(crate) fn not_settled(code: &str) -> VaultError {
    refused(503, format!("The suggestion could not be settled, and nothing was changed. ({code})"))
}

pub(crate) fn unread(code: &str) -> VaultError {
    refused(503, format!("The suggestions could not be read. ({code})"))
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
    fn a_list_says_what_became_of_each() {
        let actor = r#"{"kind":"ai","id":"k","name":"K","via":"key"}"#;
        let kept = format!(r#"{{"id":"0mk3","time":5,"action":"create","path":"A.md","after":"b7","actor":{actor}}}"#);
        let proposal: Proposal = serde_json::from_str(&kept).unwrap();
        let settled = format!(r#"{{"result":"rejected","time":9,"by":{actor},"reason":"No."}}"#);
        let settled = Some(serde_json::from_str(&settled).unwrap());
        let proposals = vec![Listed { proposal: proposal.clone(), settled: None }, Listed { proposal, settled }];
        let page = Page { proposals, next: None, waiting: 1 };
        let begin = kept.strip_suffix('}').unwrap();
        assert_eq!(
            serde_json::to_string(&page).unwrap(),
            format!(
                r#"{{"proposals":[{begin},"state":"waiting"}},{begin},"state":"settled","result":"rejected","settledAt":9,"by":{actor},"reason":"No."}}],"next":null,"waiting":1}}"#
            )
        );
    }
}
