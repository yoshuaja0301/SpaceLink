//! `--list-accounts`, `--add-account` and `--set-password` (cli.md §5), which run
//! instead of the server. They use the accounts module for every file
//! operation and never touch `accounts.json` themselves.

use super::Options;
use super::prompt::PasswordPrompt;
use crate::accounts::{AccountsFile, Record};

/// `runAccountCommand(options, accountsFile)` (IX:1691-1765). `accounts_file` is
/// the path as typed, `""` when accounts are off (§12 fix 1 applies then).
///
/// - `Ok(None)`: no command was asked for; start the server.
/// - `Ok(Some(text))`: the command ran; print `text` to stdout and exit 0.
/// - `Err(message)`: print `\n  ${message}\n\n` to stderr and exit 1.
///
/// Prompts are written to stdout as they are asked.
pub async fn run_account_command(
    options: &Options,
    accounts_file: &str,
    prompt: &mut PasswordPrompt,
) -> Result<Option<String>, String> {
    let _ = (options, accounts_file, prompt);
    todo!("cli: cli.md §5")
}

/// The `--list-accounts` text for a loaded store (cli.md §5.1, with §12 fixes 3
/// and 4). `folder_exists` answers whether an account's `notes` folder is there
/// (stat, links followed, a folder). Pure, so it can be tested without a disk.
pub fn format_listing(
    accounts_file: &str,
    store: &AccountsFile,
    now: i64,
    folder_exists: &dyn Fn(&str) -> bool,
) -> String {
    let _ = (accounts_file, store, now, folder_exists);
    todo!("cli: cli.md §5.1")
}

/// `signedInAt(session)` (IX:1673-1675): `createdAt` if it is a finite number
/// (and, per §12 fix 3, within `±8.64e15`), else 0.
pub fn signed_in_at(session: &Record) -> f64 {
    let _ = session;
    todo!("cli: cli.md §5.1")
}

/// `signedInOn(session)` (IX:1678-1680): the UTC date `YYYY-MM-DD` of `createdAt`,
/// or `a date this file does not say`.
pub fn signed_in_on(session: &Record) -> String {
    let _ = session;
    todo!("cli: cli.md §5.1")
}
