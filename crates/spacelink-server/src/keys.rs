//! The keys an AI or a person comes in with, and the rules of the AI apps on
//! this PC.
//!
//! Only the names and shapes so far, and what they say of a server without a
//! keys file: nobody has a key, and no app has rules. Nothing calls this yet.
//! `server/keys.mjs` is the same in Node.

use std::path::{Path, PathBuf};

use crate::access::{Rule, Rules};
use crate::common::AccountsError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyKind {
    Person,
    Ai,
    /// The rules for the AI app that names itself so. It cannot sign in.
    App,
}

/// One entry of the keys file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Key {
    pub id: String,
    pub kind: KeyKind,
    pub name: String,
    /// The folder of notes it opens. An app has none.
    pub vault: Option<PathBuf>,
    pub access: Option<Rules>,
    pub created_at: Option<i64>,
}

/// A key just made. `token` is what is shown this once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewKey {
    pub key: Key,
    pub token: String,
}

#[derive(Debug)]
pub struct Keys {}

impl Keys {
    /// `file` is where they live; `None` turns them off.
    pub fn new(_file: Option<PathBuf>) -> Keys {
        Keys {}
    }

    /// Whose key this is.
    pub async fn find(&self, _token: &str) -> Result<Option<Key>, AccountsError> {
        Ok(None)
    }

    /// The rules of an AI app; `None` when none were made for it.
    pub async fn app_rules(&self, _id: &str) -> Result<Option<Rules>, AccountsError> {
        Ok(None)
    }

    pub async fn add(
        &self,
        _kind: KeyKind,
        _name: &str,
        _vault: &Path,
        _access: &[Rule],
    ) -> Result<NewKey, AccountsError> {
        Err(AccountsError::new("--keys \"\" turns keys off, so there is nowhere to keep one."))
    }

    /// Replaces the rules of a key or an app.
    pub async fn set_access(&self, who: &str, _access: &[Rule]) -> Result<Key, AccountsError> {
        Err(nobody(who))
    }

    pub async fn remove(&self, who: &str) -> Result<Key, AccountsError> {
        Err(nobody(who))
    }
}

fn nobody(who: &str) -> AccountsError {
    AccountsError::new(format!("There is no key, account or app called \"{who}\"."))
}
