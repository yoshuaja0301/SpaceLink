//! The error types that cross module boundaries.
//!
//! Node tells a deliberate refusal from an accident by whether the error carries
//! a numeric `status` (index.mjs:239-243). Here the vault's refusals are the
//! variants of [`VaultError`], and anything else is `Internal`, which the HTTP
//! layer answers with 500 ‹Something went wrong.› and logs in full on stderr.

use std::fmt;
use std::io;

/// Everything the vault store (and the routes built on it) can refuse with.
///
/// The messages are the exact sentences of vault.md §1. They reach people
/// verbatim, so each variant carries its whole sentence, already filled in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// 400, `VaultPathError`: a path that is not valid, or a disk refusal of a name.
    Path(String),
    /// 404, `VaultNotFoundError`.
    NotFound(String),
    /// 503, `VaultUnreachableError`: the vault's own folder is missing or not a folder.
    Unreachable(String),
    /// 409, `VaultConflictError`. `current_hash` is the 64-hex hash of what is on
    /// disk, or `""` when nothing readable is there.
    Conflict { message: String, current_hash: String },
    /// Another refusal, by the status it is answered with: a change whose
    /// history cannot be kept, or a suggestion.
    Refused { status: u16, message: String },
    /// Anything else: a 500 whose message goes to stderr only. It may hold the
    /// vault's absolute path, so it must never be sent to a client.
    Internal(String),
}

impl VaultError {
    /// The HTTP status the API answers with (http.md §2.3).
    pub fn status(&self) -> u16 {
        match self {
            VaultError::Path(_) => 400,
            VaultError::NotFound(_) => 404,
            VaultError::Unreachable(_) => 503,
            VaultError::Conflict { .. } => 409,
            VaultError::Refused { status, .. } => *status,
            VaultError::Internal(_) => 500,
        }
    }

    /// Whether this is a refusal the client is meant to read, rather than an accident.
    pub fn is_deliberate(&self) -> bool {
        !matches!(self, VaultError::Internal(_))
    }

    /// The message: the client's sentence for a deliberate error, the stderr text otherwise.
    pub fn message(&self) -> &str {
        match self {
            VaultError::Path(m) | VaultError::NotFound(m) | VaultError::Unreachable(m) | VaultError::Internal(m) => m,
            VaultError::Conflict { message, .. } | VaultError::Refused { message, .. } => message,
        }
    }

    /// The JSON body a client gets: `{"error":…}`, plus `"currentHash"` for a 409,
    /// in that key order (index.mjs:816-819). An internal error gets the generic sentence.
    pub fn body_json(&self) -> String {
        let quote = |s: &str| serde_json::to_string(s).expect("a string always serialises");
        match self {
            VaultError::Conflict { message, current_hash } => {
                format!("{{\"error\":{},\"currentHash\":{}}}", quote(message), quote(current_hash))
            }
            VaultError::Internal(_) => "{\"error\":\"Something went wrong.\"}".to_string(),
            other => format!("{{\"error\":{}}}", quote(other.message())),
        }
    }
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for VaultError {}

/// An I/O error nobody turned into a refusal is an accident: a 500.
impl From<io::Error> for VaultError {
    fn from(error: io::Error) -> Self {
        VaultError::Internal(error.to_string())
    }
}

/// An error from the accounts module. Node throws plain `Error`s there, and only
/// the message matters: the command line prints it as `\n  ${message}\n\n`, and
/// the server answers 500 and logs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountsError {
    pub message: String,
}

impl AccountsError {
    pub fn new(message: impl Into<String>) -> Self {
        AccountsError { message: message.into() }
    }
}

impl fmt::Display for AccountsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AccountsError {}

/// Why [`crate::start`] could not bring a server up: the vault folder could not
/// be made, a TLS file could not be read or parsed, or the address could not be
/// bound. The command line prints the message and exits 1 (cli.md §10.3).
///
/// `kind` keeps the system error's kind when there was one, so a caller can
/// tell "that port is taken or refused" (`AddrInUse`, `PermissionDenied`) from
/// every other failure: the desktop app moves to another port only then,
/// because the web app's origin, and with it the reader's saved settings,
/// includes the port. The command line ignores it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartError {
    pub message: String,
    pub kind: Option<io::ErrorKind>,
}

impl StartError {
    pub fn new(message: impl Into<String>) -> Self {
        StartError { message: message.into(), kind: None }
    }

    /// A failure caused by `error`, explained by `message`.
    pub fn io(message: impl Into<String>, error: &io::Error) -> Self {
        StartError { message: message.into(), kind: Some(error.kind()) }
    }

    /// Whether the address could not be bound because something already listens there.
    pub fn is_addr_in_use(&self) -> bool {
        self.kind == Some(io::ErrorKind::AddrInUse)
    }
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StartError {}

impl From<io::Error> for StartError {
    fn from(error: io::Error) -> Self {
        StartError::io(error.to_string(), &error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bodies_keep_the_node_key_order() {
        let conflict = VaultError::Conflict { message: "That file already exists.".into(), current_hash: "ab".into() };
        assert_eq!(conflict.body_json(), r#"{"error":"That file already exists.","currentHash":"ab"}"#);
        assert_eq!(conflict.status(), 409);
        let missing = VaultError::NotFound("\"a.md\" is not in the vault.".into());
        assert_eq!(missing.body_json(), r#"{"error":"\"a.md\" is not in the vault."}"#);
    }

    #[test]
    fn an_internal_error_never_reaches_the_client() {
        let error = VaultError::Internal("EACCES: permission denied, open '/home/me/Notes/a.md'".into());
        assert_eq!(error.status(), 500);
        assert!(!error.is_deliberate());
        assert_eq!(error.body_json(), r#"{"error":"Something went wrong."}"#);
    }
}
