//! `--list-accounts`, `--add-account`, `--set-password`, `--set-vault` and
//! `--remove-account` (cli.md §5), and `--list-keys`, `--add-ai`,
//! `--add-person`, `--set-access` and `--remove-key`, and `--get-meaning` and
//! `--remove-meaning`, which run instead of the server. They use the accounts, the
//! keys and the meaning module for every file operation and never touch
//! `accounts.json` or `keys.json` themselves.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::Options;
use super::blocking;
use super::prompt::PasswordPrompt;
// plain_text strips control characters from what the listing prints, so a file
// edited by hand cannot move the cursor or clear the screen of whoever lists it.
use crate::access::{self, Access, Rule, Rules};
use crate::accounts::{self, AccountsFile, Record, plain_text};
use crate::common::ActorKind;
use crate::common::js::{self, js_string_or_empty};
use crate::common::util::{now_ms, path_text};
use crate::keys::{KEYS_OFF, KeyKind, Keys, nobody};
use crate::meaning;

/// The largest time a JavaScript `Date` holds: ±8.64e15 ms, 100 million days
/// either side of 1970. Outside it, `new Date(x).toISOString()` throws.
const MAX_DATE_MS: f64 = 8.64e15;

/// What an account command says when `--accounts ""` leaves nowhere to keep
/// the account (cli.md §5), before asking for a password.
pub const ACCOUNTS_OFF: &str = "--accounts \"\" turns accounts off, so there is nowhere to keep an account.";

/// `runAccountCommand(options, accountsFile)` (IX:1691-1765). `accounts_file` is
/// the path as typed, `""` when accounts are off (`ACCOUNTS_OFF` applies then).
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
    // One command runs, in this order, and only when its field is truthy:
    // `--add-account ""` is not a command, and the server starts instead.
    if options.list_accounts {
        let file = accounts_file.to_string();
        return blocking(move || list_accounts(&file)).await.map(Some);
    }

    if let Some(email) = options.add_account.as_deref().filter(|email| !email.is_empty()) {
        if accounts_file.is_empty() {
            return Err(ACCOUNTS_OFF.to_string());
        }
        // Writing `./vault` into an account record would remember, for good, a
        // folder nobody chose, which depends on where the command was typed.
        if !options.vault_chosen {
            return Err("--add-account needs --vault, so the account has a folder of notes.".to_string());
        }
        // A folder that is not there yet is made below, once everything else is
        // in order. A path that is there and is not a folder would give every
        // device on the account a 503, so it is refused while the person is
        // still here.
        if look_at(&options.vault).await == Some(false) {
            return Err(not_a_folder(&options.vault));
        }
        let password = answer(options, prompt, &format!("  Password for {email}: "))?;
        let again = answer(options, prompt, "  Again: ")?;
        if password != again {
            return Err("Those did not match.".to_string());
        }
        let (account, new_folder) =
            accounts::add_account_and_folder(Path::new(accounts_file), email, &password, &options.vault)
                .await
                .map_err(|error| error.message)?;
        // Said out loud: a mistyped path or a drive that is not mounted now has
        // an empty folder there, which `--list-accounts` cannot tell from one
        // that was meant.
        return Ok(Some(format!(
            "\n  Made an account for {}\n    notes  {}{}\n\n  Sign in from any device with that email and password.\n\n",
            js_string_or_empty(account.get("email")),
            js_string_or_empty(account.get("vault")),
            if new_folder { " (new folder)" } else { "" },
        )));
    }

    if let Some(email) = options.set_password.as_deref().filter(|email| !email.is_empty()) {
        if accounts_file.is_empty() {
            return Err(ACCOUNTS_OFF.to_string());
        }
        let password = answer(options, prompt, &format!("  New password for {email}: "))?;
        let again = answer(options, prompt, "  Again: ")?;
        if password != again {
            return Err("Those did not match.".to_string());
        }
        accounts::set_password(Path::new(accounts_file), email, &password).await.map_err(|error| error.message)?;
        return Ok(Some(format!(
            "\n  Changed the password for {email}.\n  Every device that was signed in has been signed out.\n\n"
        )));
    }

    if let Some(email) = options.set_vault.as_deref().filter(|email| !email.is_empty()) {
        if accounts_file.is_empty() {
            return Err(ACCOUNTS_OFF.to_string());
        }
        if !options.vault_chosen {
            return Err("--set-vault needs --vault, so the account has a folder to move to.".to_string());
        }
        // Not made here, unlike in `--add-account`: this is for notes that were
        // moved, and an empty folder would look to every device as if they were
        // all gone.
        match look_at(&options.vault).await {
            Some(true) => {}
            Some(false) => return Err(not_a_folder(&options.vault)),
            None => {
                return Err(format!(
                    "{} is not there. Move the notes there first, or make the folder, then run this again.",
                    path_text(&options.vault)
                ));
            }
        }
        let account = accounts::set_vault(Path::new(accounts_file), email, &options.vault)
            .await
            .map_err(|error| error.message)?;
        return Ok(Some(format!(
            "\n  {} now uses\n    notes  {}\n\n  The password is unchanged. Devices that are signed in stay signed in and open the new folder.\n\n",
            js_string_or_empty(account.get("email")),
            js_string_or_empty(account.get("vault")),
        )));
    }

    if let Some(email) = options.remove_account.as_deref().filter(|email| !email.is_empty()) {
        if accounts_file.is_empty() {
            return Err(ACCOUNTS_OFF.to_string());
        }
        let account = accounts::remove_account(Path::new(accounts_file), email).await.map_err(|error| error.message)?;
        return Ok(Some(format!(
            "\n  Removed the account for {}.\n  Every device that was signed in has been signed out. The notes in {} were not touched.\n\n",
            js_string_or_empty(account.get("email")),
            js_string_or_empty(account.get("vault")),
        )));
    }

    Ok(None)
}

/// The two commands for the language model of the search by meaning, which answer
/// as [`run_account_command`] does. `dir` is where it lives.
pub async fn run_meaning_command(options: &Options, dir: &Path) -> Result<Option<String>, String> {
    let command = match (options.get_meaning, options.remove_meaning) {
        (true, _) => meaning::get_meaning,
        (false, true) => meaning::remove_meaning,
        (false, false) => return Ok(None),
    };
    let dir = dir.to_path_buf();
    let said = blocking(move || command(dir)).await?;
    Ok(Some(format!("\n  {said}\n\n")))
}

/// The commands for keys and rules, which answer as [`run_account_command`] does.
/// `keys_file` is `""` when keys are off.
pub async fn run_keys_command(
    options: &Options,
    accounts_file: &str,
    keys_file: &str,
) -> Result<Option<String>, String> {
    let keys = Keys::new((!keys_file.is_empty()).then(|| PathBuf::from(keys_file)));

    if options.list_keys {
        return list_keys(keys_file, &keys).await.map(Some);
    }

    let adding = options.add_ai.as_ref().map(|name| (KeyKind::Ai, name));
    if let Some((kind, name)) = adding.or(options.add_person.as_ref().map(|name| (KeyKind::Person, name))) {
        if !options.vault_chosen {
            let flag = if kind == KeyKind::Ai { "--add-ai" } else { "--add-person" };
            return Err(format!("{flag} needs --vault, so the key has a folder of notes."));
        }
        if look_at(&options.vault).await == Some(false) {
            return Err(not_a_folder(&options.vault));
        }
        // An AI that is told nothing else may suggest anything, and has a place
        // of its own: a claim on a task there has to count at once.
        let rule = |folder: &str, access| Rule { folder: folder.into(), access };
        let usual = [rule("", Access::Propose), rule("Memory", Access::Write)];
        let access = if options.access.is_empty() && kind == KeyKind::Ai { &usual[..] } else { &options.access };
        let made = keys.add_and(kind, name, &options.vault, access, accounts::make_folder).await;
        let (made, new_folder) = made.map_err(|error| error.message)?;
        let (key, token) = (made.key, made.token);
        let may = may_lines(kind.actor(), key.access.as_ref(), 11);
        let vault = key.vault.unwrap_or_default();
        let to = match kind {
            KeyKind::Person => format!("{}, who uses it as the access token", key.name),
            _ => "the AI as its access token".to_string(),
        };
        return Ok(Some(format!(
            "\n  Made a key for {} ({})\n    notes  {}{}\n    may    {may}\n    key    {token}\n\n  The key is shown only now. Give it to {to}.\n{}\n",
            key.name,
            called(kind),
            path_text(&vault),
            if new_folder { " (new folder)" } else { "" },
            mistyped(&options.access, Some(vault)).await,
        )));
    }

    if let Some(who) = &options.set_access {
        if options.access.is_empty() {
            return Err("--set-access needs at least one --access.".to_string());
        }
        // Not one of these, it may be an account.
        let key = if keys_file.is_empty() { Ok(None) } else { keys.set_rules_of(who, &options.access).await };
        if let Some(key) = key.map_err(|error| error.message)? {
            return Ok(Some(format!(
                "\n  Changed the rules for {} ({})\n    may    {}\n{}\n",
                plain_text(&key.name),
                called(key.kind),
                may_lines(key.kind.actor(), key.access.as_ref(), 11),
                mistyped(&options.access, key.vault).await,
            )));
        }
        let account = if accounts_file.is_empty() {
            None
        } else {
            let changed = accounts::set_access(Path::new(accounts_file), who, &options.access).await;
            changed.map_err(|error| error.message)?
        };
        let Some(account) = account else {
            return Err(if keys_file.is_empty() { KEYS_OFF.to_string() } else { nobody(who).message });
        };
        let access = account.get("access").and_then(Rules::read);
        let vault = account.get("vault").and_then(Value::as_str).map(PathBuf::from);
        return Ok(Some(format!(
            "\n  Changed the rules for {} (account)\n    may    {}\n\n  An older SpaceLink server does not know these rules. Do not run one on these accounts.\n{}\n",
            plain_text(&js_string_or_empty(account.get("email"))),
            may_lines(ActorKind::Person, access.as_ref(), 11),
            mistyped(&options.access, vault).await,
        )));
    }

    if let Some(who) = &options.remove_key {
        let key = keys.remove_entry(who).await.map_err(|error| error.message)?;
        let name = plain_text(&key.name);
        return Ok(Some(if key.kind == KeyKind::App {
            format!("\n  Removed the rules for {name}.\n  From now on it may do what any other AI app may.\n\n")
        } else {
            format!("\n  Removed the key of {name}.\n  Whoever used it is cut off within seconds.\n\n")
        }));
    }

    Ok(None)
}

async fn list_keys(keys_file: &str, keys: &Keys) -> Result<String, String> {
    let all = keys.list().await.map_err(|error| error.message)?;
    if all.is_empty() {
        return Ok(
            "\n  No keys yet. Make one:\n\n    npm run server -- --vault <folder> --add-ai \"Claude\"\n\n".to_string()
        );
    }
    let mut out = format!("\n  Keys in {keys_file}\n\n");
    for key in all {
        out += &format!("    {} ({})\n      id     {}\n", plain_text(&key.name), called(key.kind), plain_text(&key.id));
        if let Some(vault) = &key.vault {
            out += &format!("      notes  {}\n", plain_text(&path_text(vault)));
            if look_at(vault).await != Some(true) {
                out += "             not there — moved, renamed, unmounted, or mistyped in --add-ai or --add-person\n";
            }
        }
        out += &format!("      may    {}\n\n", may_lines(key.kind.actor(), key.access.as_ref(), 13));
    }
    Ok(out)
}

/// What is written in brackets behind a name.
fn called(kind: KeyKind) -> &'static str {
    match kind {
        KeyKind::Ai => "AI",
        KeyKind::Person => "person",
        KeyKind::App => "AI app",
    }
}

/// What somebody may do, a line for each folder, everything not named first. The
/// lines after the first begin at `indent`.
fn may_lines(kind: ActorKind, access: Option<&Rules>, indent: usize) -> String {
    let whole = Rules::lower_of(&[(access, kind)]);
    let list = whole.as_ref().map_or(&[][..], Rules::list);
    let word = |access| match access {
        Access::None => "not see",
        Access::Read => "read",
        Access::Propose => "suggest changes",
        Access::Write => "change",
    };
    let rest = list.first().map_or(Access::Write, |rule| rule.access);
    let mut out = format!("{} everywhere{}", word(rest), if list.len() > 1 { " else" } else { "" });
    for rule in list.iter().skip(1) {
        // A folder can come from a file edited by hand, and this is a terminal.
        let within = if rule.access == Access::Propose { "in " } else { "" };
        out += &format!("\n{}{} {within}{}", " ".repeat(indent), word(rule.access), plain_text(&rule.folder));
    }
    out
}

/// What is said of the rules just given for folders there are none of. One
/// mistyped keeps nothing back, and nothing else would say so.
async fn mistyped(access: &[Rule], notes: Option<PathBuf>) -> String {
    let Some(notes) = notes else { return String::new() };
    let folders: Vec<String> =
        access.iter().map(|rule| rule.folder.clone()).filter(|folder| !folder.is_empty()).collect();
    blocking(move || {
        let missing = folders.iter().filter(|folder| !is_in_notes(&notes, folder));
        missing
            .map(|folder| {
                let folder = plain_text(folder);
                format!("  There is no \"{folder}\" in these notes yet. Check how it is written.\n")
            })
            .collect()
    })
    .await
}

/// Whether there is something in these notes a rule for `folder` counts for.
/// Blocking.
fn is_in_notes(notes: &Path, folder: &str) -> bool {
    let mut at = notes.to_path_buf();
    for name in folder.split('/') {
        // Notes that cannot be looked at are not known to be without it.
        let Ok(items) = std::fs::read_dir(&at) else { return at == notes };
        let rules = Rules::new(vec![
            Rule { folder: String::new(), access: Access::Read },
            Rule { folder: name.into(), access: Access::None },
        ]);
        let names = items.flatten().map(|item| item.file_name().to_string_lossy().into_owned());
        let named = |one: &String| !access::can(Some(&rules), ActorKind::Person, one, Access::Read);
        let found: Vec<String> = names.filter(named).collect();
        // A note of that name is no way to the next folder.
        let is_folder = |one: &&String| !one.to_lowercase().ends_with(".md");
        let Some(next) = found.iter().find(is_folder).or(found.first()) else { return false };
        at.push(next);
    }
    true
}

/// Whether a folder is at `path`: `None` when nothing can be found there.
async fn look_at(path: &Path) -> Option<bool> {
    let path = path.to_path_buf();
    blocking(move || std::fs::metadata(path).ok().map(|info| info.is_dir())).await
}

/// The refusal of a path that is there and cannot hold notes.
fn not_a_folder(path: &Path) -> String {
    format!("{} is not a folder, so it cannot hold an account's notes.", path_text(path))
}

/// `options.password ?? await askPassword(question)`: `--password` answers
/// every prompt, even when it is empty; otherwise the person is asked.
fn answer(options: &Options, prompt: &mut PasswordPrompt, question: &str) -> Result<String, String> {
    match &options.password {
        Some(password) => Ok(password.clone()),
        None => ask_blocking(prompt, question),
    }
}

/// The prompt blocks on stdin, so on the multi-thread runtime the program runs
/// on, the worker hands its other tasks away while it waits.
fn ask_blocking(prompt: &mut PasswordPrompt, question: &str) -> Result<String, String> {
    let multi_thread = tokio::runtime::Handle::try_current()
        .map(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
        .unwrap_or(false);
    if multi_thread { tokio::task::block_in_place(|| prompt.ask(question)) } else { prompt.ask(question) }
}

/// `--list-accounts`: load the file and lay it out. Blocking. `""` (accounts
/// off) is the empty store, as Node finds it (ENOENT).
fn list_accounts(accounts_file: &str) -> Result<String, String> {
    let store = if accounts_file.is_empty() {
        AccountsFile::empty()
    } else {
        accounts::load_accounts(Path::new(accounts_file)).map_err(|error| error.message)?
    };
    Ok(format_listing(accounts_file, &store, now_ms(), &|folder| {
        std::fs::metadata(folder).map(|info| info.is_dir()).unwrap_or(false)
    }))
}

/// The `--list-accounts` text for a loaded store (cli.md §5.1, with §12 fixes 1
/// and 2). `folder_exists` answers whether an account's `notes` folder is there
/// (stat, links followed, a folder). Pure, so it can be tested without a disk.
pub fn format_listing(
    accounts_file: &str,
    store: &AccountsFile,
    now: i64,
    folder_exists: &dyn Fn(&str) -> bool,
) -> String {
    let problems =
        if store.accounts.is_empty() { BTreeMap::new() } else { accounts::account_problems(&store.accounts) };
    listing_with_problems(accounts_file, store, now, folder_exists, &problems)
}

/// The warning for entries that are not records: said before the list,
/// because it changes what the list means, and the next write drops them.
fn left_out_warning(unreadable: usize) -> String {
    format!(
        "  ** {unreadable} {} not an account or a session at all and had to be left out. They will be gone from the file the next time it is written.\n\n",
        if unreadable == 1 { "entry is" } else { "entries are" }
    )
}

/// [`format_listing`] with the account problems already worked out, so the
/// layout can be tested on its own.
fn listing_with_problems(
    accounts_file: &str,
    store: &AccountsFile,
    now: i64,
    folder_exists: &dyn Fn(&str) -> bool,
    problems: &BTreeMap<usize, String>,
) -> String {
    const NO_ACCOUNTS: &str =
        "  No accounts yet. Make one:\n\n    npm run server -- --vault <folder> --add-account you@example.com\n\n";
    if store.accounts.is_empty() {
        // A file whose every account is `null` still says what was left out
        // (§12 fix 2); Node returned before the warning.
        return if store.unreadable > 0 {
            format!("\n{}{NO_ACCOUNTS}", left_out_warning(store.unreadable))
        } else {
            format!("\n{NO_ACCOUNTS}")
        };
    }

    let mut out = format!("\n  Accounts in {accounts_file}\n\n");
    if store.unreadable > 0 {
        out.push_str(&left_out_warning(store.unreadable));
    }
    for (index, account) in store.accounts.iter().enumerate() {
        // Through `plainText` even though what is written now is clean: the
        // file can be older than that rule, or edited by hand.
        out.push_str(&format!(
            "    {}\n      notes  {}\n",
            plain_text(&js_string_or_empty(account.get("email"))),
            plain_text(&js_string_or_empty(account.get("vault"))),
        ));
        // Looked at, not just printed: this is where a mistyped folder or an
        // unmounted drive is caught. A vault that is not a string cannot be
        // stat'ed, which Node reports as not there.
        let there = matches!(account.get("vault"), Some(Value::String(folder)) if folder_exists(folder));
        if !there {
            out.push_str("             not there — moved, renamed, unmounted, or mistyped in --add-account\n");
        }
        if let Some(access) = account.get("access").and_then(Rules::read) {
            out.push_str(&format!("      may    {}\n", may_lines(ActorKind::Person, Some(&access), 13)));
        }
        if let Some(problem) = problems.get(&index).filter(|problem| !problem.is_empty()) {
            out.push_str(&format!("      ** {problem}\n"));
        }
        let mut devices: Vec<&Record> = store
            .sessions
            .iter()
            .filter(|session| {
                strictly_equal(session.get("accountId"), account.get("id"))
                    && session.get("expiresAt").map(to_number).unwrap_or(f64::NAN) > now as f64
            })
            .collect();
        if devices.is_empty() {
            out.push_str("      no device signed in\n");
        }
        // Stable, as JavaScript's sort is; every key is finite, so the order is total.
        devices.sort_by(|a, b| signed_in_at(a).total_cmp(&signed_in_at(b)));
        for device in devices {
            out.push_str(&format!(
                "      signed in  {} — {}\n",
                plain_text(&js_string_or_empty(device.get("device"))),
                signed_in_on(device)
            ));
        }
        out.push('\n');
    }
    out
}

/// JavaScript's `===` between two fields of parsed records. Two missing fields
/// are equal (`undefined === undefined`), as are two nulls; objects and arrays
/// never are, being different objects.
fn strictly_equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        (Some(Value::Number(x)), Some(Value::Number(y))) => js::number(x) == js::number(y),
        _ => false,
    }
}

/// JavaScript's `ToNumber` of a parsed value, as `expiresAt > now` applies it to
/// a hand-edited field: a numeric string counts, `true` is 1, `null` is 0, an
/// array goes through its text, and an object is NaN.
fn to_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => js::number(n),
        Value::String(s) => super::js_number(s),
        Value::Array(_) => super::js_number(&js::js_string(value)),
        Value::Object(_) => f64::NAN,
    }
}

/// `createdAt` when it is a number a JavaScript `Date` can hold, else `None`.
fn created_at(session: &Record) -> Option<f64> {
    match session.get("createdAt") {
        Some(Value::Number(n)) => Some(js::number(n)).filter(|ms| ms.abs() <= MAX_DATE_MS),
        _ => None,
    }
}

/// `signedInAt(session)` (IX:1673-1675): `createdAt` if it is a finite number
/// (and, per §12 fix 1, within `±8.64e15`), else 0.
pub fn signed_in_at(session: &Record) -> f64 {
    created_at(session).unwrap_or(0.0)
}

/// `signedInOn(session)` (IX:1678-1680): the UTC date `YYYY-MM-DD` of `createdAt`,
/// or `a date this file does not say`.
pub fn signed_in_on(session: &Record) -> String {
    match created_at(session) {
        Some(ms) => iso_date_prefix(ms),
        None => "a date this file does not say".to_string(),
    }
}

/// `new Date(ms).toISOString().slice(0, 10)` for `|ms| <= 8.64e15`. The time is
/// truncated toward zero first, as `Date` does. A year outside 0-9999 is
/// written with a sign and six digits (`+010000-01-01T…`), so its first ten
/// characters end at the month, exactly as in Node.
fn iso_date_prefix(ms: f64) -> String {
    let time = ms.trunc() as i64;
    let days = time.div_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let full = if (0..=9999).contains(&year) {
        format!("{year:04}-{month:02}-{day:02}")
    } else {
        let sign = if year < 0 { '-' } else { '+' };
        format!("{sign}{:06}-{month:02}-{day:02}", year.unsigned_abs())
    };
    full.chars().take(10).collect()
}

/// Days since 1970-01-01 to a proleptic Gregorian (year, month, day), by
/// Howard Hinnant's `civil_from_days`.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 } as u32;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn record(value: Value) -> Record {
        match value {
            Value::Object(map) => map,
            _ => panic!("not an object"),
        }
    }

    const NOW: i64 = 1_766_300_000_000;
    const DAY: i64 = 86_400_000;

    fn account(id: &str, email: &str, vault: &str) -> Record {
        record(json!({"id": id, "email": email, "vault": vault, "salt": "s", "hash": "h", "createdAt": NOW}))
    }

    fn session(id: &str, account_id: &str, device: &str, created: Value, expires: Value) -> Record {
        record(json!({"id": id, "accountId": account_id, "device": device, "createdAt": created, "expiresAt": expires}))
    }

    fn listing(store: &AccountsFile, problems: &BTreeMap<usize, String>) -> String {
        listing_with_problems("/home/me/.spacelink/accounts.json", store, NOW, &|folder| folder != "/gone", problems)
    }

    #[test]
    fn says_what_to_do_when_there_are_no_accounts() {
        let empty = listing(&AccountsFile::empty(), &BTreeMap::new());
        assert_eq!(
            empty,
            "\n  No accounts yet. Make one:\n\n    npm run server -- --vault <folder> --add-account you@example.com\n\n"
        );
    }

    #[test]
    fn says_what_was_left_out_even_when_nothing_else_is_there() {
        let store = AccountsFile { unreadable: 1, ..AccountsFile::empty() };
        let shown = listing(&store, &BTreeMap::new());
        assert!(shown.starts_with("\n  ** 1 entry is not an account or a session at all and had to be left out."));
        assert!(shown.ends_with(
            "next time it is written.\n\n  No accounts yet. Make one:\n\n    npm run server -- --vault <folder> --add-account you@example.com\n\n"
        ));
    }

    #[test]
    fn lists_accounts_and_their_devices_in_the_documented_layout() {
        let store = AccountsFile {
            accounts: vec![account("A", "me@example.com", "/home/me/Notes"), account("B", "typo@example.com", "/gone")],
            sessions: vec![
                session("1", "A", "a Mac", json!(NOW - 2 * DAY), json!(NOW + DAY)),
                session("2", "A", "an iPhone or iPad", json!(NOW - 3 * DAY), json!(NOW + DAY)),
                session("3", "A", "expired", json!(NOW - 40 * DAY), json!(NOW - 1)),
                session("4", "C", "someone else's", json!(NOW), json!(NOW + DAY)),
            ],
            unreadable: 3,
        };
        let mut problems = BTreeMap::new();
        problems.insert(1, "This account can never be signed in to.".to_string());
        let shown = listing(&store, &problems);
        let expected = [
            "",
            "  Accounts in /home/me/.spacelink/accounts.json",
            "",
            "  ** 3 entries are not an account or a session at all and had to be left out. They will be gone from the file the next time it is written.",
            "",
            "    me@example.com",
            "      notes  /home/me/Notes",
            "      signed in  an iPhone or iPad — 2025-12-18",
            "      signed in  a Mac — 2025-12-19",
            "",
            "    typo@example.com",
            "      notes  /gone",
            "             not there — moved, renamed, unmounted, or mistyped in --add-account",
            "      ** This account can never be signed in to.",
            "      no device signed in",
            "",
            "",
        ]
        .join("\n");
        assert_eq!(shown, expected);
        // The split the Node tests use: the email line starts with exactly four
        // spaces, everything else with more.
        let parts: Vec<&str> = shown.split("\n    ").filter(|p| !p.starts_with(' ')).collect();
        assert_eq!(parts.len(), 3);
        assert!(!shown.contains("expired"));
        assert!(!shown.contains("someone else"));
    }

    #[test]
    fn strips_control_characters_from_what_it_prints() {
        let store = AccountsFile {
            accounts: vec![account("A", "me\u{1b}[2J@example.com\u{85}", "/home/me/No\ntes")],
            sessions: vec![session("1", "A", "a\u{7}Mac\u{9f}", json!(NOW), json!(NOW + 1))],
            ..AccountsFile::empty()
        };
        let shown = listing(&store, &BTreeMap::new());
        assert!(shown.contains("    me[2J@example.com\n      notes  /home/me/Notes\n"));
        assert!(shown.contains("      signed in  aMac — "));
    }

    #[test]
    fn still_lists_a_hand_edited_file() {
        let mut odd = session("1", "A", "a Mac", json!("yesterday"), json!(NOW + DAY));
        odd.remove("device");
        let store = AccountsFile {
            accounts: vec![
                record(json!({"id": "A", "email": 42, "vault": ["x"]})),
                record(json!({"email": "no-id@example.com", "vault": "/home/me/Notes"})),
            ],
            sessions: vec![
                odd,
                // A session with no accountId matches an account with no id, as
                // `undefined === undefined` does in Node.
                record(json!({"device": "orphan", "createdAt": 9e15, "expiresAt": "99999999999999"})),
                record(json!({"accountId": "A", "device": "never", "createdAt": NOW, "expiresAt": {}})),
            ],
            ..AccountsFile::empty()
        };
        let shown = listing(&store, &BTreeMap::new());
        assert!(shown.contains("    42\n      notes  x\n             not there"));
        assert!(shown.contains("      signed in   — a date this file does not say\n"));
        assert!(shown.contains("    no-id@example.com\n      notes  /home/me/Notes\n      signed in  orphan — a date this file does not say\n"));
        assert!(!shown.contains("never"));
    }

    #[test]
    fn sorts_devices_by_when_they_signed_in_keeping_ties_in_file_order() {
        let store = AccountsFile {
            accounts: vec![account("A", "me@example.com", "/home/me/Notes")],
            sessions: vec![
                session("1", "A", "third", json!(NOW), json!(NOW + 1)),
                session("2", "A", "first-undated", json!(null), json!(NOW + 1)),
                session("3", "A", "second-undated", json!("text"), json!(NOW + 1)),
                session("4", "A", "epoch", json!(0), json!(NOW + 1)),
            ],
            ..AccountsFile::empty()
        };
        let shown = listing(&store, &BTreeMap::new());
        let order: Vec<&str> = shown
            .lines()
            .filter_map(|l| l.strip_prefix("      signed in  "))
            .map(|l| l.split(" — ").next().unwrap())
            .collect();
        assert_eq!(order, ["first-undated", "second-undated", "epoch", "third"]);
        assert!(shown.contains("epoch — 1970-01-01"));
    }

    #[test]
    fn expiry_is_compared_as_javascript_compares_it() {
        assert!(to_number(&json!("99999999999999")) > NOW as f64);
        assert!(to_number(&json!(" 0x10 ")) == 16.0);
        assert!(to_number(&json!([5])) == 5.0);
        assert!(to_number(&json!([])) == 0.0);
        assert!(to_number(&json!(true)) == 1.0);
        assert!(to_number(&json!(null)) == 0.0);
        assert!(to_number(&json!({})).is_nan());
        assert!(to_number(&json!("soon")).is_nan());
    }

    #[test]
    fn strict_equality_follows_javascript() {
        assert!(strictly_equal(None, None));
        assert!(strictly_equal(Some(&json!(null)), Some(&json!(null))));
        assert!(!strictly_equal(None, Some(&json!(null))));
        assert!(strictly_equal(Some(&json!("a")), Some(&json!("a"))));
        assert!(strictly_equal(Some(&json!(1)), Some(&json!(1.0))));
        assert!(!strictly_equal(Some(&json!(1)), Some(&json!("1"))));
        assert!(!strictly_equal(Some(&json!([])), Some(&json!([]))));
        assert!(!strictly_equal(Some(&json!({})), Some(&json!({}))));
    }

    #[test]
    fn dates_are_utc_and_cope_with_any_number_a_date_can_hold() {
        let at = |created: Value| signed_in_on(&record(json!({ "createdAt": created })));
        assert_eq!(at(json!(1_766_300_000_000_i64)), "2025-12-21");
        assert_eq!(at(json!(0)), "1970-01-01");
        assert_eq!(at(json!(-1)), "1969-12-31");
        assert_eq!(at(json!(-0.5)), "1970-01-01");
        assert_eq!(at(json!(951_782_400_000_i64)), "2000-02-29");
        assert_eq!(at(json!(253_402_300_799_999_i64)), "9999-12-31");
        assert_eq!(at(json!(253_402_300_800_000_i64)), "+010000-01");
        assert_eq!(at(json!(-62_167_219_200_001_i64)), "-000001-12");
        assert_eq!(at(json!(8.64e15)), "+275760-09");
        assert_eq!(at(json!(-8.64e15)), "-271821-04");
        // Past what a Date holds, Node threw and lost the whole listing (§12 fix 1).
        assert_eq!(at(json!(8.64e15 + 1.0)), "a date this file does not say");
        assert_eq!(at(json!(1e300)), "a date this file does not say");
        assert_eq!(at(json!("2025-12-21")), "a date this file does not say");
        assert_eq!(signed_in_on(&Record::new()), "a date this file does not say");
        assert_eq!(signed_in_at(&record(json!({ "createdAt": 1e300 }))), 0.0);
        assert_eq!(signed_in_at(&record(json!({ "createdAt": 12.5 }))), 12.5);
        assert_eq!(signed_in_at(&record(json!({ "createdAt": true }))), 0.0);
    }

    fn options(args: &[&str]) -> Options {
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        super::super::parse_args_in(&args, Path::new("/work")).unwrap()
    }

    #[tokio::test]
    async fn no_command_starts_the_server() {
        let mut prompt = PasswordPrompt::new();
        for args in [
            &[][..],
            &["--add-account", ""],
            &["--set-password", ""],
            &["--set-vault", ""],
            &["--remove-account", ""],
            &["--password", "x"],
        ] {
            assert_eq!(run_account_command(&options(args), "/x/accounts.json", &mut prompt).await, Ok(None));
        }
    }

    #[tokio::test]
    async fn account_commands_refuse_when_accounts_are_off() {
        let mut prompt = PasswordPrompt::new();
        let add = options(&["--vault", "/n", "--add-account", "me@example.com", "--password", "a long password"]);
        assert_eq!(run_account_command(&add, "", &mut prompt).await, Err(ACCOUNTS_OFF.to_string()));
        let set = options(&["--set-password", "me@example.com"]);
        assert_eq!(run_account_command(&set, "", &mut prompt).await, Err(ACCOUNTS_OFF.to_string()));
        for command in ["--set-vault", "--remove-account"] {
            let refused = run_account_command(&options(&[command, "me@example.com"]), "", &mut prompt).await;
            assert_eq!(refused, Err(ACCOUNTS_OFF.to_string()), "{command}");
        }
        // Listing an accounts file that is off is the empty listing, as in Node.
        let listed = run_account_command(&options(&["--list-accounts"]), "", &mut prompt).await.unwrap().unwrap();
        assert!(listed.contains("No accounts yet"));
    }

    #[tokio::test]
    async fn add_account_needs_a_folder_that_is_a_folder() {
        let mut prompt = PasswordPrompt::new();
        let homeless = options(&["--add-account", "me@example.com", "--password", "a long password"]);
        assert_eq!(
            run_account_command(&homeless, "/x/accounts.json", &mut prompt).await,
            Err("--add-account needs --vault, so the account has a folder of notes.".to_string())
        );
        let scratch = tempfile::tempdir().unwrap();
        let file = scratch.path().join("not-a-folder.txt");
        std::fs::write(&file, "a file").unwrap();
        let file_text = path_text(&file);
        let shaped = options(&["--vault", &file_text, "--add-account", "me@example.com", "--password", "pw"]);
        let accounts = scratch.path().join("accounts.json");
        assert_eq!(
            run_account_command(&shaped, &path_text(&accounts), &mut prompt).await,
            Err(format!("{file_text} is not a folder, so it cannot hold an account's notes."))
        );
        assert!(!accounts.exists());
    }

    /// Runs one command line against `accounts`, as `main` does.
    async fn run(accounts: &Path, args: &[&str]) -> Result<Option<String>, String> {
        run_account_command(&options(args), &path_text(accounts), &mut PasswordPrompt::new()).await
    }

    #[tokio::test]
    async fn adding_an_account_makes_its_folder_and_says_so() {
        let scratch = tempfile::tempdir().unwrap();
        let accounts = scratch.path().join("accounts.json");
        let vault = scratch.path().join("deep").join("Notes");
        let folder = path_text(&vault);
        let add = |email: &'static str| {
            let (accounts, folder) = (accounts.clone(), folder.clone());
            async move {
                run(&accounts, &["--vault", &folder, "--add-account", email, "--password", "a long password"]).await
            }
        };
        assert_eq!(
            add("me@example.com").await,
            Ok(Some(format!(
                "\n  Made an account for me@example.com\n    notes  {folder} (new folder)\n\n  Sign in from any device with that email and password.\n\n"
            )))
        );
        assert!(vault.is_dir());
        // There by now, so not new to the next one.
        assert!(add("you@example.com").await.unwrap().unwrap().contains(&format!("notes  {folder}\n")));
    }

    #[tokio::test]
    async fn set_vault_points_an_account_at_a_folder_that_is_there() {
        let scratch = tempfile::tempdir().unwrap();
        let accounts = scratch.path().join("accounts.json");
        let stored = serde_json::json!({"accounts": [account("A", "me@example.com", "/old")], "sessions": []});
        std::fs::write(&accounts, stored.to_string()).unwrap();
        let moved = scratch.path().join("Moved");
        let folder = path_text(&moved);

        assert_eq!(
            run(&accounts, &["--set-vault", "me@example.com"]).await,
            Err("--set-vault needs --vault, so the account has a folder to move to.".to_string())
        );
        assert_eq!(
            run(&accounts, &["--vault", &folder, "--set-vault", "me@example.com"]).await,
            Err(format!("{folder} is not there. Move the notes there first, or make the folder, then run this again."))
        );
        assert!(!moved.exists());
        let file = path_text(&accounts);
        assert_eq!(
            run(&accounts, &["--vault", &file, "--set-vault", "me@example.com"]).await,
            Err(format!("{file} is not a folder, so it cannot hold an account's notes."))
        );
        std::fs::create_dir(&moved).unwrap();
        assert_eq!(
            run(&accounts, &["--vault", &folder, "--set-vault", "nobody@example.com"]).await,
            Err("There is no account for nobody@example.com.".to_string())
        );
        assert_eq!(
            run(&accounts, &["--vault", &folder, "--set-vault", "ME@example.com"]).await,
            Ok(Some(format!(
                "\n  me@example.com now uses\n    notes  {folder}\n\n  The password is unchanged. Devices that are signed in stay signed in and open the new folder.\n\n"
            )))
        );
        let store = accounts::load_accounts(&accounts).unwrap();
        assert_eq!(store.accounts, vec![account("A", "me@example.com", &folder)]);
    }

    #[tokio::test]
    async fn remove_account_says_what_went_and_what_stayed() {
        let scratch = tempfile::tempdir().unwrap();
        let accounts = scratch.path().join("accounts.json");
        let stored = serde_json::json!({
            "accounts": [account("A", "me@example.com", "/home/me/Notes")],
            "sessions": [session("1", "A", "a Mac", json!(NOW), json!(NOW + DAY))],
        });
        std::fs::write(&accounts, stored.to_string()).unwrap();
        assert_eq!(
            run(&accounts, &["--remove-account", "nobody@example.com"]).await,
            Err("There is no account for nobody@example.com.".to_string())
        );
        assert_eq!(
            run(&accounts, &["--remove-account", "ME@example.com"]).await,
            Ok(Some(
                "\n  Removed the account for me@example.com.\n  Every device that was signed in has been signed out. The notes in /home/me/Notes were not touched.\n\n"
                    .to_string()
            ))
        );
        assert_eq!(accounts::load_accounts(&accounts).unwrap(), AccountsFile::empty());
    }

    #[tokio::test]
    async fn the_listing_does_not_call_a_damaged_file_empty() {
        let scratch = tempfile::tempdir().unwrap();
        let accounts = scratch.path().join("accounts.json");
        std::fs::write(&accounts, r#"{"accounts":{"id":"A","email":"me@example.com"}}"#).unwrap();
        let said = run(&accounts, &["--list-accounts"]).await.unwrap_err();
        assert!(said.contains("is not valid JSON. Move it aside to start over"), "{said}");
    }

    #[tokio::test]
    async fn list_comes_before_add_and_set() {
        let mut prompt = PasswordPrompt::new();
        let both = options(&["--add-account", "me@example.com", "--set-password", "x@example.com", "--list-accounts"]);
        let shown = run_account_command(&both, "", &mut prompt).await.unwrap().unwrap();
        assert!(shown.contains("No accounts yet"));
    }

    /// Runs one command line for keys, as `main` does, with both files in `home`.
    async fn keys(home: &Path, args: &[&str]) -> Result<Option<String>, String> {
        let file = |name| path_text(&home.join(name));
        run_keys_command(&options(args), &file("accounts.json"), &file("keys.json")).await
    }

    #[tokio::test]
    async fn a_key_is_made_and_said_as_documented() {
        let scratch = tempfile::tempdir().unwrap();
        let (home, notes) = (scratch.path(), path_text(&scratch.path().join("Notes")));
        let made = keys(home, &["--add-ai", "Claude", "--vault", &notes]).await.unwrap().unwrap();
        let token = made.split_once("key    ").unwrap().1.lines().next().unwrap();
        assert!(token.starts_with("slk_"));
        assert_eq!(
            made,
            format!(
                "\n  Made a key for Claude (AI)\n    notes  {notes} (new folder)\n    may    suggest changes everywhere else\n           change Memory\n    key    {token}\n\n  The key is shown only now. Give it to the AI as its access token.\n\n"
            )
        );
        std::fs::create_dir_all(scratch.path().join("Notes/Work")).unwrap();
        let args = ["--add-person", "Rina", "--vault", &notes, "--access", "Privat=none", "--access", "WORK=read"];
        let made = keys(home, &args).await.unwrap().unwrap();
        let end = "  The key is shown only now. Give it to Rina, who uses it as the access token.\n  There is no \"Privat\" in these notes yet. Check how it is written.\n\n";
        assert!(made.ends_with(end), "{made}");
        assert!(made.contains(&format!("(person)\n    notes  {notes}\n    may    change everywhere else\n           not see Privat\n           read WORK\n")), "{made}");

        let changed = keys(home, &["--set-access", "codex", "--access", "read"]).await.unwrap().unwrap();
        assert_eq!(changed, "\n  Changed the rules for ChatGPT Codex (AI app)\n    may    read everywhere\n\n");
        let asked = ["--set-access", "cursor", "--access", "read", "--access", "Work=propose", "--access", "propose"];
        let changed = keys(home, &asked).await.unwrap().unwrap();
        assert!(changed.ends_with("may    read everywhere else\n           suggest changes in Work\n\n"), "{changed}");
        keys(home, &["--remove-key", "cursor"]).await.unwrap();
        std::fs::rename(scratch.path().join("Notes"), scratch.path().join("Moved")).unwrap();
        let shown = keys(home, &["--list-keys"]).await.unwrap().unwrap();
        let gone =
            "             not there \u{2014} moved, renamed, unmounted, or mistyped in --add-ai or --add-person\n";
        assert_eq!(
            shown,
            format!(
                "\n  Keys in {}\n\n    Claude (AI)\n      id     claude\n      notes  {notes}\n{gone}      may    suggest changes everywhere else\n             change Memory\n\n    Rina (person)\n      id     rina\n      notes  {notes}\n{gone}      may    change everywhere else\n             not see Privat\n             read WORK\n\n    ChatGPT Codex (AI app)\n      id     codex\n      may    read everywhere\n\n",
                path_text(&home.join("keys.json"))
            )
        );
        assert_eq!(
            keys(home, &["--remove-key", "Rina"]).await.unwrap().unwrap(),
            "\n  Removed the key of Rina.\n  Whoever used it is cut off within seconds.\n\n"
        );
        assert_eq!(
            keys(home, &["--remove-key", "codex"]).await.unwrap().unwrap(),
            "\n  Removed the rules for ChatGPT Codex.\n  From now on it may do what any other AI app may.\n\n"
        );
    }

    #[tokio::test]
    async fn an_account_has_rules_too_and_the_listing_shows_them() {
        let scratch = tempfile::tempdir().unwrap();
        let home = scratch.path();
        let (accounts, notes) = (home.join("accounts.json"), path_text(&home.join("Notes")));
        let args = ["--vault", &notes, "--add-account", "me@example.com", "--password", "a long password"];
        run(&accounts, &args).await.unwrap();
        assert!(!run(&accounts, &["--list-accounts"]).await.unwrap().unwrap().contains("may"));
        std::fs::create_dir(home.join("Notes/Private")).unwrap();
        let changed = keys(home, &["--set-access", "ME@example.com", "--access", "Private=none"]).await;
        assert_eq!(
            changed.unwrap().unwrap(),
            "\n  Changed the rules for me@example.com (account)\n    may    change everywhere else\n           not see Private\n\n  An older SpaceLink server does not know these rules. Do not run one on these accounts.\n\n"
        );
        // A command for an account makes no keys file.
        assert!(!home.join("keys.json").exists());
        let shown = run(&accounts, &["--list-accounts"]).await.unwrap().unwrap();
        let lines =
            format!("      notes  {notes}\n      may    change everywhere else\n             not see Private\n");
        assert!(shown.contains(&lines), "{shown}");
    }

    /// Nobody but a person decides on a suggestion, so none is made by one.
    #[tokio::test]
    async fn a_person_is_not_given_leave_to_suggest() {
        let scratch = tempfile::tempdir().unwrap();
        let (home, notes) = (scratch.path(), path_text(&scratch.path().join("Notes")));
        let refused = async |args: &[&str]| keys(home, args).await.unwrap_err();
        let why = |name| format!("Only an AI can suggest changes. Give {name} read or write.");
        let add = ["--add-person", "Rina", "--vault", &notes, "--access", "Work=propose"];
        assert_eq!(refused(&add).await, why("Rina"));
        assert_eq!(std::fs::read_dir(home).unwrap().count(), 0);
        keys(home, &add[..4]).await.unwrap();
        assert_eq!(refused(&["--set-access", "rina", "--access", "propose"]).await, why("Rina"));
        let account = ["--vault", &notes, "--add-account", "me@example.com", "--password", "a long password"];
        run(&home.join("accounts.json"), &account).await.unwrap();
        assert_eq!(refused(&["--set-access", "ME@example.com", "--access", "propose"]).await, why("me@example.com"));
        assert!(!std::fs::read_to_string(home.join("accounts.json")).unwrap().contains("propose"));
    }

    #[tokio::test]
    async fn a_command_for_keys_that_cannot_be_done_says_why_and_writes_nothing() {
        let scratch = tempfile::tempdir().unwrap();
        let home = scratch.path();
        let refused = async |args: &[&str]| keys(home, args).await.unwrap_err();
        assert_eq!(refused(&["--add-ai", "A"]).await, "--add-ai needs --vault, so the key has a folder of notes.");
        assert_eq!(
            refused(&["--add-person", "A"]).await,
            "--add-person needs --vault, so the key has a folder of notes."
        );
        assert_eq!(refused(&["--set-access", "A"]).await, "--set-access needs at least one --access.");
        let nobody = "There is no key, account or app called \"Bob\".";
        assert_eq!(refused(&["--set-access", "Bob", "--access", "read"]).await, nobody);
        assert_eq!(refused(&["--set-access", "Bob", "--access", "propose"]).await, nobody);
        assert_eq!(refused(&["--remove-key", "Bob"]).await, nobody);
        let notes = path_text(&home.join("Notes"));
        assert_eq!(refused(&["--add-ai", " ", "--vault", &notes]).await, "A key needs a name.");
        assert_eq!(std::fs::read_dir(home).unwrap().count(), 0);

        for args in [
            &["--add-ai", "A", "--vault", &notes][..],
            &["--set-access", "A", "--access", "read"],
            &["--remove-key", "A"],
        ] {
            assert_eq!(run_keys_command(&options(args), "", "").await, Err(KEYS_OFF.to_string()));
        }
        assert_eq!(run_keys_command(&options(&[]), "", "").await, Ok(None));
        let none = run_keys_command(&options(&["--list-keys"]), "", "").await.unwrap().unwrap();
        assert_eq!(
            none,
            "\n  No keys yet. Make one:\n\n    npm run server -- --vault <folder> --add-ai \"Claude\"\n\n"
        );
    }
}
