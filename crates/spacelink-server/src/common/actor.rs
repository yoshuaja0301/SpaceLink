//! Who a change is made by. It is kept beside the change and shown to people,
//! and the rules of [`crate::access`] are asked for its kind.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActorKind {
    Person,
    Ai,
    /// Whatever changed a file in the folder without a server.
    Outside,
}

/// What an actor came in with. Nobody from outside came in at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    /// The access token: the owner.
    Token,
    Account,
    Key,
    /// An AI app that says which one it is, on another credential.
    App,
}

/// The keys in the order they are written in, those with nothing left out: the
/// Node server reads and writes the same lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Actor {
    pub kind: ActorKind,
    /// `owner`, an account's or a key's id, an app's, or `outside`.
    pub id: String,
    /// For people to read.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<Via>,
    /// A label, for people only: which of their devices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
}

impl Actor {
    /// Whether both are one, whatever they are called now and on whichever
    /// device. An app that calls itself by a key's id is not that key.
    pub fn is(&self, other: &Actor) -> bool {
        (self.kind, self.via, &self.id) == (other.kind, other.via, &other.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actor(kind: ActorKind, via: Option<Via>, id: &str) -> Actor {
        Actor { kind, id: id.into(), name: "Somebody".into(), via, device: None }
    }

    #[test]
    fn it_is_written_as_the_log_has_it() {
        let app = Actor { name: "Claude Code".into(), ..actor(ActorKind::Ai, Some(Via::App), "claude-code") };
        let owner =
            Actor { device: Some("Firefox on Linux".into()), ..actor(ActorKind::Person, Some(Via::Token), "owner") };
        let outside = actor(ActorKind::Outside, None, "outside");
        for (actor, json) in [
            (app, r#"{"kind":"ai","id":"claude-code","name":"Claude Code","via":"app"}"#),
            (owner, r#"{"kind":"person","id":"owner","name":"Somebody","via":"token","device":"Firefox on Linux"}"#),
            (outside, r#"{"kind":"outside","id":"outside","name":"Somebody"}"#),
        ] {
            assert_eq!(serde_json::to_string(&actor).unwrap(), json);
            assert_eq!(serde_json::from_str::<Actor>(json).unwrap(), actor);
        }
    }

    #[test]
    fn two_are_one_by_kind_credential_and_id() {
        let key = actor(ActorKind::Ai, Some(Via::Key), "claude");
        let elsewhere = Actor { name: "Renamed".into(), device: Some("Phone".into()), ..key.clone() };
        assert!(key.is(&elsewhere));
        assert!(!key.is(&actor(ActorKind::Ai, Some(Via::App), "claude")));
        assert!(!key.is(&actor(ActorKind::Person, Some(Via::Key), "claude")));
        assert!(!key.is(&actor(ActorKind::Ai, Some(Via::Key), "codex")));
    }
}
