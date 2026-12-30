//! What every module shares: the error types, the change event, the server's
//! configuration and state, the JavaScript-compatible helpers, the vault's
//! naming rules and a few small utilities.
//!
//! This folder is finished in the skeleton and has no implementer. Five people
//! build the other modules in parallel, and a shared file that any of them
//! edited would be the first merge conflict. If something here is wrong or
//! missing, do not change it in your branch: keep a private helper in your own
//! module and report it, and the change is made once, on main.

pub mod actor;
pub mod address;
pub mod error;
pub mod event;
pub mod js;
pub mod rules;
pub mod state;
pub mod util;

pub use actor::{Actor, ActorKind, Via};
pub use error::{AccountsError, StartError, VaultError};
pub use event::ChangeEvent;
pub use state::{HistoryOptions, ServerConfig, ServerState, TlsFiles, WatchMode};
