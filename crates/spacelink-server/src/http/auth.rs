//! Who is asking (http.md §5) and the routes that need no credential or answer
//! about it: sign-in, sign-out and `GET /api/auth/me` (§6.2-§6.4).

use std::sync::Arc;

use hyper::header::HeaderMap;

use crate::accounts::Record;
use crate::common::{AccountsError, ServerState};
use crate::feed::VaultContext;

/// A caller that passed authentication, and the vault folder it reaches.
#[derive(Clone)]
pub enum Identity {
    /// The static token: the command line's folder.
    Token { context: Arc<VaultContext> },
    /// A signed-in account: its own folder (shared with anyone naming the same one).
    Account { account: Record, context: Arc<VaultContext> },
}

impl Identity {
    pub fn context(&self) -> &Arc<VaultContext> {
        match self {
            Identity::Token { context } | Identity::Account { context, .. } => context,
        }
    }
}

/// `bearerToken(request)` (http.md §5.1): the first `Authorization` header, read
/// as latin1, matched against `/^bearer\s+(.*)$/i` with the JS `\s` set, the rest
/// JS-trimmed; `""` when there is none.
pub(super) fn bearer_token(headers: &HeaderMap) -> String {
    let _ = headers;
    todo!("http: http.md §5.1")
}

/// `identify(credential)` (http.md §5.2): `None` for an empty or unknown
/// credential; the static token before the accounts file is touched; then the
/// session lookup, which may open and watch a new folder (`Vaults::vault_for`).
/// `Err` when the accounts file cannot be read (a 500 through the outer catch).
pub(super) async fn identify(state: &ServerState, credential: &str) -> Result<Option<Identity>, AccountsError> {
    let _ = (state, credential);
    todo!("http: http.md §5.2")
}
