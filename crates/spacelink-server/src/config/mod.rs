//! The command line: flags, the help text, the config directory and
//! `server.json`, the account commands and their prompts, the ready line,
//! `runtime.json`, the banner, signals, the stdin leash and the exit codes. The
//! Rust form of `server/config.mjs` and of `main` and its helpers in
//! `server/index.mjs`.
//!
//! Owner: **cli** (this folder and `src/main.rs`). Spec: docs/rust-port/cli.md
//! (all of it) and accounts.md §1-§2 (config directory, `server.json`,
//! `tightenMode`).
//!
//! The server itself is started through [`crate::start`], exactly as the Tauri
//! app will start it; nothing in this folder reaches into the server's insides.

mod cli;
pub mod commands;
pub mod paths;
pub mod prompt;
pub mod runtime;
pub mod token;

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::access::{Access, Rule, not_a_rule};
use crate::common::HistoryOptions;
use crate::common::js;
use crate::common::util::{self, resolve_from_cwd, resolve_lexical};

pub use paths::{ConfigPaths, home_dir};
pub use token::{StoredToken, generate_token, load_or_create_device, load_or_create_token, tighten_mode, tokens_match};

/// The default port (CF:141).
pub const DEFAULT_PORT: u16 = 4899;
/// The default address (CF:142).
pub const DEFAULT_HOST: &str = "127.0.0.1";

/// `HELP` (CF:264-306), verbatim but for the usage line, which names this binary
/// instead of `node server/index.mjs` (cli.md §4 allows that). It ends with one `\n`.
pub const HELP: &str = r#"SpaceLink sync server — one vault, one owner, any number of devices.

  spacelink-server --vault ~/Notes [options]

Options
  --vault <dir>     Folder of Markdown files to serve. Created if missing.
  --port <number>   Port to listen on (default 4899). 0 asks the system for a
                    free one, which it then reports on the ready line below.
  --host <address>  Address to bind (default 127.0.0.1 — loopback only).
                    Use 0.0.0.0 to reach it from other devices on your network.
  --token <value>   Access token. Defaults to one stored in ~/.spacelink/server.json.
                    Surrounding whitespace is trimmed; an empty value is
                    refused rather than quietly falling back to the stored one.
  --dist <dir>      The built web app to serve (default: the dist folder beside
                    server/, which npm run build fills).
  --tls-cert <file> Certificate for HTTPS. Usually unnecessary: a tunnel
  --tls-key <file>  (Tailscale, Cloudflare) terminates TLS for you.
  --print-ready     Print one line of JSON on stdout once the server is
                    listening: {"spacelink":"ready","url":…,"port":…,"token":…,
                    "vault":…}. For a program launching this server — the macOS
                    app does — so it does not have to read the banner meant for
                    people.
  -h, --help        Show this.

Accounts — sign in from any device instead of pasting a token
  --add-account <email>   Make an account and ask for a password. The account
                          gets --vault as its folder of notes. Made here and
                          only here: the server has no sign-up page.
  --set-password <email>  Change a password. Every device signed in on that
                          account is signed out.
  --set-vault <email>     Point an account at another folder: the one named with
                          --vault. The password and the signed-in devices stay.
  --remove-account <email>
                          Remove an account and sign its devices out. The notes
                          stay where they are.
  --list-accounts         Show the accounts, where their notes live, and which
                          devices are signed in.
  --password <value>      Supply the password instead of being asked, for a
                          script. It will be visible in your shell history;
                          piping it in, one line per prompt, is not.
  --accounts <file>       Where accounts live (default ~/.spacelink/accounts.json).
                          An empty value (--accounts "") turns accounts off:
                          the server is reached with the access token alone.

Keys and rules — let an AI or a person in with only what they need
  --add-ai <name>         Make a key for an AI. It opens --vault. The key is shown once.
                          Without --access it may read everything, change Memory, and
                          suggest changes to the rest.
  --add-person <name>     Make a key for a person, who uses it as an access token.
  --access <folder>=<what>
                          What a key, an account or an app may do in a folder: none, read,
                          propose (AIs only) or write. Without <folder>= it counts for
                          everything not named. May be given more than once.
  --set-access <who>      Replace the rules of a key, an account (by email) or an app
                          with the ones given by --access.
  --remove-key <name>     Take a key away. Whoever used it is cut off within seconds.
  --list-keys             Show the keys, the apps and what each may do.
  --keys <file>           Where keys live (default keys.json beside the accounts file).
                          An empty value turns keys off.

History — every change is kept, with who made it and the text before
  --history-days <n>      How long old versions are kept, 1 to 3650 (default 90).
  --history-size <MB>     How much space they may take, 10 to 100000 (default 1000).

Search by meaning — find notes by what they say, also across languages
  --get-meaning           Fetch the language model (76 MB, once, from
                          huggingface.co) and stop. No note is ever sent.
  --remove-meaning        Delete it again.

AI models — answers from the notes, with a model you connect under Settings
  --models                List the connected models. Keys are never shown.
  --remove-models         Disconnect all of them and delete their keys.

See docs/SERVER.md for reaching it from other devices, and for keeping it
running in the background on a Mac.
"#;

/// The parsed command line (`parseArgs`, cli.md §1-§2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Options {
    /// Lexically resolved: the folder named, or `<cwd>/vault` when none was.
    pub vault: PathBuf,
    /// Whether a folder was named (`--vault ""` counts as not named).
    pub vault_chosen: bool,
    pub port: u16,
    pub host: String,
    /// JS-trimmed, never empty.
    pub token: Option<String>,
    /// As typed, not resolved. `Some("")` turns accounts off; `None` is the default file.
    pub accounts: Option<String>,
    pub add_account: Option<String>,
    pub set_password: Option<String>,
    pub set_vault: Option<String>,
    pub remove_account: Option<String>,
    pub list_accounts: bool,
    pub password: Option<String>,
    pub add_ai: Option<String>,
    pub add_person: Option<String>,
    pub set_access: Option<String>,
    pub remove_key: Option<String>,
    pub list_keys: bool,
    /// What every `--access` said.
    pub access: Vec<Rule>,
    /// As typed, not resolved. `Some("")` turns keys off; `None` is the file
    /// beside the accounts.
    pub keys: Option<String>,
    /// Lexically resolved when given.
    pub dist: Option<PathBuf>,
    /// How long old versions are kept, and how much room they may take.
    pub history: HistoryOptions,
    pub get_meaning: bool,
    pub remove_meaning: bool,
    /// Say which AI models are connected, or disconnect them all, and stop.
    pub models: bool,
    pub remove_models: bool,
    pub tls_cert: Option<PathBuf>,
    pub tls_key: Option<PathBuf>,
    pub print_ready: bool,
    pub help: bool,
}

/// Why a command line is refused. The caller prints it and exits 1 (cli.md §2.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub message: String,
    /// Not after a rule that is none, which is a mistake in what was meant and
    /// not in how the program is used.
    pub with_help: bool,
}

impl From<String> for Refused {
    fn from(message: String) -> Self {
        Refused { message, with_help: true }
    }
}

/// `parseArgs(argv)`: `args` are the arguments after the program name.
pub fn parse_args(args: &[String]) -> Result<Options, Refused> {
    // The same fallback `resolve_from_cwd` uses: a working directory that is
    // gone still gives an absolute answer.
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    parse_args_in(args, &cwd)
}

/// [`parse_args`] against an explicit working directory, so the tests do not
/// depend on where they happen to run.
pub(crate) fn parse_args_in(args: &[String], cwd: &Path) -> Result<Options, Refused> {
    let mut vault = String::new();
    let mut port_text: Option<String> = None;
    let mut host = DEFAULT_HOST.to_string();
    let mut token: Option<String> = None;
    let mut accounts: Option<String> = None;
    let mut add_account: Option<String> = None;
    let mut set_password: Option<String> = None;
    let mut set_vault: Option<String> = None;
    let mut remove_account: Option<String> = None;
    let mut list_accounts = false;
    let mut password: Option<String> = None;
    let mut add_ai: Option<String> = None;
    let mut add_person: Option<String> = None;
    let mut set_access: Option<String> = None;
    let mut remove_key: Option<String> = None;
    let mut list_keys = false;
    let mut access: Vec<Rule> = Vec::new();
    let mut keys: Option<String> = None;
    let mut dist: Option<String> = None;
    let mut history = HistoryOptions::default();
    let mut get_meaning = false;
    let mut remove_meaning = false;
    let mut models = false;
    let mut remove_models = false;
    let mut tls_cert: Option<String> = None;
    let mut tls_key: Option<String> = None;
    let mut print_ready = false;
    let mut help = false;

    let mut i = 0;
    while i < args.len() {
        let argument = args[i].as_str();
        // A flag's value is the next argument, unless there is none or it looks
        // like another flag. So a value can never start with `--`, but a single
        // `-` and the empty string are both values.
        let mut value = || -> Result<String, String> {
            match args.get(i + 1) {
                Some(next) if !next.starts_with("--") => {
                    i += 1;
                    Ok(next.clone())
                }
                _ => Err(format!("{argument} needs a value.")),
            }
        };
        match argument {
            "--vault" => vault = value()?,
            "--port" => port_text = Some(value()?),
            "--host" => host = value()?,
            "--token" => token = Some(value()?),
            "--accounts" => accounts = Some(value()?),
            "--add-account" => add_account = Some(value()?),
            "--set-password" => set_password = Some(value()?),
            "--set-vault" => set_vault = Some(value()?),
            "--remove-account" => remove_account = Some(value()?),
            "--list-accounts" => list_accounts = true,
            "--password" => password = Some(value()?),
            "--add-ai" => add_ai = Some(value()?),
            "--add-person" => add_person = Some(value()?),
            "--set-access" => set_access = Some(value()?),
            "--remove-key" => remove_key = Some(value()?),
            "--list-keys" => list_keys = true,
            "--access" => access.push(rule_from(&value()?)?),
            "--keys" => keys = Some(value()?),
            "--dist" => dist = Some(value()?),
            "--history-days" => history.days = whole_number(argument, &value()?, 1..=HistoryOptions::MOST_DAYS)?,
            "--history-size" => history.megabytes = whole_number(argument, &value()?, 10..=100_000)?,
            "--get-meaning" => get_meaning = true,
            "--remove-meaning" => remove_meaning = true,
            "--models" => models = true,
            "--remove-models" => remove_models = true,
            "--tls-cert" => tls_cert = Some(value()?),
            "--tls-key" => tls_key = Some(value()?),
            "--print-ready" => print_ready = true,
            // `--help` does not stop the walk: `--help --bogus` is still an error.
            "--help" | "-h" => help = true,
            _ => {
                if argument.starts_with("--") {
                    return Err(format!("Unknown option {argument}.").into());
                }
                // Node fills the vault only while it is still empty, so a
                // positional after `--vault ""` takes its place, and one after a
                // real folder is ignored.
                if vault.is_empty() {
                    vault = argument.to_string();
                }
            }
        }
        i += 1;
    }

    // The checks run in Node's order, so the first error a person sees is the
    // one Node would show.
    let port_number = match &port_text {
        Some(text) => js_number(text),
        None => f64::from(DEFAULT_PORT),
    };
    if !(port_number.fract() == 0.0 && (0.0..=65535.0).contains(&port_number)) {
        return Err(format!(
            "--port must be a number between 0 and 65535, not \"{}\".",
            js::number_to_string(port_number)
        )
        .into());
    }
    // In range and whole, so the cast is exact; `-0` becomes 0 as Node prints it.
    let port = port_number as u16;
    if tls_cert.is_none() != tls_key.is_none() {
        return Err("--tls-cert and --tls-key must be given together.".to_string().into());
    }
    let token = match token {
        Some(raw) => {
            let trimmed = js::js_trim(&raw);
            if trimmed.is_empty() {
                return Err(
                    "--token was given nothing. Leave it out to use the stored token, or pass the token itself."
                        .to_string()
                        .into(),
                );
            }
            Some(trimmed.to_string())
        }
        None => None,
    };
    if !access.is_empty() && add_ai.is_none() && add_person.is_none() && set_access.is_none() {
        // Passed over, a folder somebody meant to hide would be open to all.
        let message = "--access goes with --add-ai, --add-person or --set-access.".to_string();
        return Err(Refused { message, with_help: false });
    }
    let dist = dist.map(|d| resolve_lexical(cwd, Path::new(&d)));
    let vault_chosen = !vault.is_empty();
    let vault =
        if vault_chosen { resolve_lexical(cwd, Path::new(&vault)) } else { resolve_lexical(cwd, Path::new("vault")) };

    Ok(Options {
        vault,
        vault_chosen,
        port,
        host,
        token,
        accounts,
        add_account,
        set_password,
        set_vault,
        remove_account,
        list_accounts,
        password,
        add_ai,
        add_person,
        set_access,
        remove_key,
        list_keys,
        access,
        keys,
        dist,
        history,
        get_meaning,
        remove_meaning,
        models,
        remove_models,
        tls_cert: tls_cert.map(PathBuf::from),
        tls_key: tls_key.map(PathBuf::from),
        print_ready,
        help,
    })
}

/// One `--access`: `<folder>=<what>`, or `<what>` alone for everything that is not
/// named. Split at the last `=`, since a folder may have one in its name.
fn rule_from(typed: &str) -> Result<Rule, Refused> {
    let (folder, word) = typed.rsplit_once('=').unwrap_or(("", typed));
    let names: Vec<&str> = js::js_trim(folder).split(['/', '\\']).filter(|name| !name.is_empty()).collect();
    let access = match js::js_trim(word) {
        "none" => Some(Access::None),
        "read" => Some(Access::Read),
        "propose" => Some(Access::Propose),
        "write" => Some(Access::Write),
        _ => None,
    };
    // `..`, or a name with nothing in it that Windows sees, is no folder.
    let is_no_name = |name: &&str| name.bytes().all(|b| matches!(b, b'.' | b' '));
    match access {
        Some(access) if !names.iter().any(is_no_name) => Ok(Rule { folder: names.join("/"), access }),
        _ => Err(Refused { message: not_a_rule(typed).message, with_help: false }),
    }
}

/// The value of a flag that takes digits only.
fn whole_number(flag: &str, typed: &str, range: std::ops::RangeInclusive<u32>) -> Result<u32, String> {
    let digits = (1..=9).contains(&typed.len()) && typed.bytes().all(|b| b.is_ascii_digit());
    typed
        .parse()
        .ok()
        .filter(|number| digits && range.contains(number))
        .ok_or_else(|| format!("{flag} must be a number from {} to {}, not \"{typed}\".", range.start(), range.end()))
}

/// JavaScript's `Number(text)` for `--port` (cli.md §2.1): `""` is 0, JS
/// whitespace around it is ignored, `0x`/`0o`/`0b` prefixes, exponents and a
/// sign are read, and anything else is `NaN`.
pub fn js_number(text: &str) -> f64 {
    let s = js::js_trim(text);
    if s.is_empty() {
        return 0.0;
    }
    // `0x`, `0o` and `0b` take no sign and need at least one digit. The value is
    // summed in an f64, which can round differently from JavaScript past 2^53;
    // nothing that large is a port either way.
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[0] == b'0' {
        let radix = match bytes[1] {
            b'x' | b'X' => Some(16),
            b'o' | b'O' => Some(8),
            b'b' | b'B' => Some(2),
            _ => None,
        };
        if let Some(radix) = radix {
            let digits = &s[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            let mut value = 0.0_f64;
            for c in digits.chars() {
                match c.to_digit(radix) {
                    Some(d) => value = value * f64::from(radix) + f64::from(d),
                    None => return f64::NAN,
                }
            }
            return value;
        }
    }
    let (negative, unsigned) = match bytes[0] {
        b'+' => (false, &s[1..]),
        b'-' => (true, &s[1..]),
        _ => (false, s),
    };
    if unsigned == "Infinity" {
        return if negative { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    // Rust's float parser also takes `inf`, `nan` and `infinity` in any case,
    // which JavaScript does not, so the grammar is checked here first: digits,
    // an optional fraction, at least one digit in all, an optional exponent.
    if !is_decimal_literal(unsigned) {
        return f64::NAN;
    }
    match unsigned.parse::<f64>() {
        Ok(value) if negative => -value,
        Ok(value) => value,
        Err(_) => f64::NAN,
    }
}

/// Whether `s` is JavaScript's StrUnsignedDecimalLiteral (without `Infinity`).
fn is_decimal_literal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let digits = |i: &mut usize| {
        let start = *i;
        while *i < b.len() && b[*i].is_ascii_digit() {
            *i += 1;
        }
        *i - start
    };
    let mut seen = digits(&mut i);
    if i < b.len() && b[i] == b'.' {
        i += 1;
        seen += digits(&mut i);
    }
    if seen == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        if digits(&mut i) == 0 {
            return false;
        }
    }
    i == b.len()
}

/// The built web app served when `--dist` is not given.
///
/// Node serves the `dist` folder beside `server/`, which is the repository's
/// `dist`, where `npm run build` puts it. A Rust binary has no `server/` folder
/// beside it, so it looks in two places, in this order:
///
/// 1. the repository it was built in: the nearest folder above the binary that
///    holds `server/index.mjs` (a cargo build lands in `<repo>/target/<profile>/`),
///    and then that folder's `dist`, the very folder Node would serve;
/// 2. otherwise `dist` beside the binary itself, which is where a packaged
///    copy would keep the web app next to the program.
///
/// The second is the answer when neither exists, since the folder need not
/// exist (every request outside `/api/` then answers as Node does without a
/// build). The harness and the Tauri app always pass `--dist`, so this only
/// matters to a person running the binary by hand.
pub fn default_dist_dir() -> PathBuf {
    let executable = std::env::current_exe().ok().map(|exe| resolve_from_cwd(&util::path_text(&exe)));
    match executable.as_deref().and_then(Path::parent) {
        Some(folder) => dist_dir_for(folder, &|candidate| candidate.is_file()),
        None => resolve_from_cwd("dist"),
    }
}

/// [`default_dist_dir`] for a binary in `folder`; `is_file` answers whether a
/// path is a file, so the search can be tested without a disk.
fn dist_dir_for(folder: &Path, is_file: &dyn Fn(&Path) -> bool) -> PathBuf {
    for ancestor in folder.ancestors() {
        if is_file(&ancestor.join("server").join("index.mjs")) {
            return ancestor.join("dist");
        }
    }
    folder.join("dist")
}

/// Runs blocking work (`std::fs` calls, the accounts file) on the
/// runtime's blocking pool and waits for it. A panic there is carried on here,
/// as it would have been had the work run inline.
pub(crate) async fn blocking<T, F>(work: F) -> T
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(value) => value,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

/// The whole program: parse, run an account command or start the server, wait
/// for a signal or the stdin leash, shut down. Returns the exit code
/// (cli.md §10.3). Builds the tokio runtime itself; `main` only calls this.
pub fn run_cli(args: Vec<OsString>) -> i32 {
    // Node reads arguments as strings; one that is not valid Unicode is read lossily.
    let args: Vec<String> = args.into_iter().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("SpaceLink: could not start ({error}).");
            return 1;
        }
    };
    let code = runtime.block_on(cli::run(args));
    // Do not wait for blocking work still running (a prompt, a stdin read): the
    // process is exiting with `code` either way.
    runtime.shutdown_background();
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|a| a.to_string()).collect()
    }

    fn parse(list: &[&str]) -> Result<Options, String> {
        parse_args_in(&args(list), Path::new("/work")).map_err(|refused| refused.message)
    }

    fn parsed(list: &[&str]) -> Options {
        parse(list).unwrap()
    }

    fn error(list: &[&str]) -> String {
        parse(list).unwrap_err()
    }

    #[test]
    fn reads_the_options_a_person_would_type() {
        let options = parsed(&["--vault", "/tmp/notes", "--port", "5000", "--host", "0.0.0.0"]);
        assert_eq!(options.vault, PathBuf::from("/tmp/notes"));
        assert_eq!(options.port, 5000);
        assert_eq!(options.host, "0.0.0.0");
    }

    #[test]
    fn the_defaults() {
        let options = parsed(&[]);
        assert_eq!(
            options,
            Options {
                vault: PathBuf::from("/work/vault"),
                vault_chosen: false,
                port: 4899,
                host: "127.0.0.1".into(),
                token: None,
                accounts: None,
                add_account: None,
                set_password: None,
                set_vault: None,
                remove_account: None,
                list_accounts: false,
                password: None,
                add_ai: None,
                add_person: None,
                set_access: None,
                remove_key: None,
                list_keys: false,
                access: Vec::new(),
                keys: None,
                dist: None,
                history: HistoryOptions { days: 90, megabytes: 1000 },
                get_meaning: false,
                remove_meaning: false,
                models: false,
                remove_models: false,
                tls_cert: None,
                tls_key: None,
                print_ready: false,
                help: false,
            }
        );
    }

    #[test]
    fn reads_every_flag() {
        let options = parsed(&[
            "--vault",
            "Notes",
            "--port",
            "0",
            "--host",
            "::",
            "--token",
            " t ",
            "--accounts",
            "a.json",
            "--add-account",
            "me@example.com",
            "--set-password",
            "you@example.com",
            "--set-vault",
            "they@example.com",
            "--remove-account",
            "gone@example.com",
            "--list-accounts",
            "--password",
            "secret",
            "--dist",
            "../web/",
            "--history-days",
            "30",
            "--history-size",
            "00500",
            "--get-meaning",
            "--remove-meaning",
            "--models",
            "--remove-models",
            "--tls-cert",
            "c.pem",
            "--tls-key",
            "k.pem",
            "--add-ai",
            "Claude",
            "--add-person",
            "Rina",
            "--set-access",
            "codex",
            "--remove-key",
            "claude",
            "--list-keys",
            "--access",
            "Private=none",
            "--keys",
            "k.json",
            "--print-ready",
            "-h",
        ]);
        assert_eq!(
            options,
            Options {
                vault: PathBuf::from("/work/Notes"),
                vault_chosen: true,
                port: 0,
                host: "::".into(),
                token: Some("t".into()),
                accounts: Some("a.json".into()),
                add_account: Some("me@example.com".into()),
                set_password: Some("you@example.com".into()),
                set_vault: Some("they@example.com".into()),
                remove_account: Some("gone@example.com".into()),
                list_accounts: true,
                password: Some("secret".into()),
                add_ai: Some("Claude".into()),
                add_person: Some("Rina".into()),
                set_access: Some("codex".into()),
                remove_key: Some("claude".into()),
                list_keys: true,
                access: vec![Rule { folder: "Private".into(), access: Access::None }],
                keys: Some("k.json".into()),
                dist: Some(PathBuf::from("/web")),
                history: HistoryOptions { days: 30, megabytes: 500 },
                get_meaning: true,
                remove_meaning: true,
                models: true,
                remove_models: true,
                tls_cert: Some(PathBuf::from("c.pem")),
                tls_key: Some(PathBuf::from("k.pem")),
                print_ready: true,
                help: true,
            }
        );
        assert!(parsed(&["--help"]).help);
    }

    #[test]
    fn the_history_is_kept_within_bounds() {
        let ask = |flag: &str, typed: &str| parse(&[flag, typed]);
        for (flag, least, most, below) in
            [("--history-days", "1", "3650", "0"), ("--history-size", "10", "100000", "9")]
        {
            assert!(ask(flag, least).is_ok() && ask(flag, most).is_ok(), "{flag}");
            for typed in [below, &format!("{most}0"), "", "-5", "1e2", "0x20", " 20", "abc", "10000000000"] {
                let said = format!("{flag} must be a number from {least} to {most}, not \"{typed}\".");
                assert_eq!(ask(flag, typed), Err(said));
            }
            assert_eq!(ask(flag, "--help"), Err(format!("{flag} needs a value.")));
        }
    }

    #[test]
    fn takes_the_vault_as_a_bare_argument() {
        assert_eq!(parsed(&["/tmp/notes"]).vault, PathBuf::from("/tmp/notes"));
        assert_eq!(parsed(&["notes/./a/../b/"]).vault, PathBuf::from("/work/notes/b"));
        // Only the first positional counts, and `--vault` replaces one before it.
        assert_eq!(parsed(&["/a", "/b"]).vault, PathBuf::from("/a"));
        assert_eq!(parsed(&["/a", "--vault", "/b"]).vault, PathBuf::from("/b"));
        assert_eq!(parsed(&["--vault", "/b", "/a"]).vault, PathBuf::from("/b"));
        // A positional fills a vault left empty by `--vault ""`.
        assert_eq!(parsed(&["--vault", "", "/a"]).vault, PathBuf::from("/a"));
        // Single-dash arguments other than -h are positionals; so is `-`.
        assert_eq!(parsed(&["-x"]).vault, PathBuf::from("/work/-x"));
        assert_eq!(parsed(&["-"]).vault, PathBuf::from("/work/-"));
    }

    #[test]
    fn says_whether_the_folder_was_chosen() {
        assert!(!parsed(&[]).vault_chosen);
        assert!(parsed(&[]).vault.ends_with("vault"));
        assert!(parsed(&["--vault", "/tmp/notes"]).vault_chosen);
        assert!(parsed(&["/tmp/notes"]).vault_chosen);
        let empty = parsed(&["--vault", ""]);
        assert!(!empty.vault_chosen);
        assert_eq!(empty.vault, PathBuf::from("/work/vault"));
        assert!(!parsed(&[""]).vault_chosen);
    }

    #[test]
    fn refuses_nonsense_rather_than_starting_wrong() {
        assert!(error(&["--port", "abc"]).contains("port"));
        assert!(error(&["--port", "99999"]).contains("port"));
        assert!(error(&["--nope"]).contains("Unknown option"));
        assert!(error(&["--vault"]).contains("needs a value"));
        assert!(error(&["--tls-cert", "c.pem"]).contains("together"));
    }

    #[test]
    fn error_messages_are_nodes_sentences() {
        assert_eq!(error(&["--nope"]), "Unknown option --nope.");
        assert_eq!(error(&["--"]), "Unknown option --.");
        assert_eq!(error(&["--vault"]), "--vault needs a value.");
        assert_eq!(error(&["--password", "--secret"]), "--password needs a value.");
        assert_eq!(error(&["--tls-key", "k.pem"]), "--tls-cert and --tls-key must be given together.");
        assert_eq!(error(&["--port", "abc"]), "--port must be a number between 0 and 65535, not \"NaN\".");
        assert_eq!(error(&["--port", "99999"]), "--port must be a number between 0 and 65535, not \"99999\".");
        assert_eq!(error(&["--port", "1.5"]), "--port must be a number between 0 and 65535, not \"1.5\".");
        assert_eq!(error(&["--port", "-1"]), "--port must be a number between 0 and 65535, not \"-1\".");
        assert_eq!(error(&["--port", "1e21"]), "--port must be a number between 0 and 65535, not \"1e+21\".");
        assert_eq!(error(&["--port", "Infinity"]), "--port must be a number between 0 and 65535, not \"Infinity\".");
        assert_eq!(
            error(&["--token", ""]),
            "--token was given nothing. Leave it out to use the stored token, or pass the token itself."
        );
    }

    #[test]
    fn checks_run_in_nodes_order() {
        // The walk fails first, then the port, then the TLS pair, then the token.
        assert_eq!(error(&["--port", "x", "--bogus"]), "Unknown option --bogus.");
        assert!(error(&["--port", "x", "--tls-cert", "c", "--token", ""]).starts_with("--port"));
        assert!(error(&["--tls-cert", "c", "--token", ""]).starts_with("--tls-cert"));
        // `--help` does not stop the walk.
        assert_eq!(error(&["--help", "--bogus"]), "Unknown option --bogus.");
    }

    #[test]
    fn a_value_may_be_empty_or_a_single_dash_but_never_start_with_two() {
        assert_eq!(parsed(&["--accounts", ""]).accounts, Some(String::new()));
        assert_eq!(parsed(&["--password", "-"]).password, Some("-".into()));
        assert_eq!(parsed(&["--host", "-h"]).host, "-h");
        assert!(!parsed(&["--host", "-h"]).help);
        assert_eq!(error(&["--host", "--print-ready"]), "--host needs a value.");
    }

    #[test]
    fn the_last_of_a_repeated_flag_wins() {
        let options =
            parsed(&["--port", "1", "--port", "2", "--host", "a", "--host", "b", "--vault", "/x", "--vault", "/y"]);
        assert_eq!((options.port, options.host.as_str()), (2, "b"));
        assert_eq!(options.vault, PathBuf::from("/y"));
    }

    #[test]
    fn takes_a_token_as_it_was_pasted() {
        assert_eq!(parsed(&["--token", " abc123 "]).token.as_deref(), Some("abc123"));
        assert_eq!(parsed(&["--token", "\tabc123\n"]).token.as_deref(), Some("abc123"));
        assert_eq!(parsed(&["--token", "abc123"]).token.as_deref(), Some("abc123"));
        // JavaScript's trim set: U+FEFF goes, U+0085 stays.
        assert_eq!(parsed(&["--token", "\u{feff}\u{a0}abc\u{3000}"]).token.as_deref(), Some("abc"));
        assert_eq!(parsed(&["--token", "\u{85}abc"]).token.as_deref(), Some("\u{85}abc"));
        // No minimum length.
        assert_eq!(parsed(&["--token", "x"]).token.as_deref(), Some("x"));
    }

    #[test]
    fn refuses_a_token_with_nothing_in_it() {
        assert!(error(&["--token", ""]).contains("--token was given nothing"));
        assert!(error(&["--token", "   "]).contains("--token was given nothing"));
        assert!(error(&["--token", "\u{feff}\n"]).contains("--token was given nothing"));
    }

    #[test]
    fn reads_the_account_commands() {
        let options = parsed(&["--accounts", "/tmp/a.json", "--add-account", "me@example.com", "--password", "secret"]);
        assert_eq!(options.accounts.as_deref(), Some("/tmp/a.json"));
        assert_eq!(options.add_account.as_deref(), Some("me@example.com"));
        assert_eq!(options.password.as_deref(), Some("secret"));
        assert!(!options.list_accounts);
        assert_eq!(options.set_password, None);
        assert!(parsed(&["--list-accounts"]).list_accounts);
        assert_eq!(parsed(&["--set-password", "me@example.com"]).set_password.as_deref(), Some("me@example.com"));
        // `--accounts` is used as typed, never resolved.
        assert_eq!(parsed(&["--accounts", "rel/../a.json"]).accounts.as_deref(), Some("rel/../a.json"));
    }

    #[test]
    fn reads_rules_as_they_are_typed() {
        let rules = |typed: &[&str]| -> Vec<(String, Access)> {
            let list: Vec<&str> =
                typed.iter().flat_map(|one| ["--access", one]).chain(["--set-access", "me"]).collect();
            parsed(&list).access.into_iter().map(|rule| (rule.folder, rule.access)).collect()
        };
        let one = |folder: &str, access| vec![(folder.to_string(), access)];
        assert_eq!(rules(&["none"]), one("", Access::None));
        assert_eq!(rules(&["=read"]), one("", Access::Read));
        assert_eq!(rules(&["/=read"]), one("", Access::Read));
        assert_eq!(rules(&[" \\Work\\\\Pay/ = write "]), one("Work/Pay", Access::Write));
        assert_eq!(rules(&["Work=propose"]), one("Work", Access::Propose));
        assert_eq!(rules(&["a=b=none"]), one("a=b", Access::None));
        // Both are kept; the lower counts.
        assert_eq!(rules(&["A=none", "A=write"]).len(), 2);
        for typed in ["Private=hide", "Work=Propose", "", "Private", "../x=none", "a/ . /b=none", "=", "Read"] {
            let refused = parse_args_in(&args(&["--add-ai", "x", "--access", typed]), Path::new("/work")).unwrap_err();
            let message =
                format!("\"{typed}\" is not a rule. Use none, read, propose or write, for example Private=none.");
            assert_eq!(refused, Refused { message, with_help: false });
        }
        // One that would be passed over is refused.
        for list in [&["--access", "none"][..], &["--access", "none", "--add-account", "me@example.com"]] {
            assert_eq!(error(list), "--access goes with --add-ai, --add-person or --set-access.");
        }
    }

    #[test]
    fn resolves_dist_but_not_the_tls_files() {
        assert_eq!(parsed(&["--dist", ""]).dist, Some(PathBuf::from("/work")));
        assert_eq!(parsed(&["--dist", "/srv/web//"]).dist, Some(PathBuf::from("/srv/web")));
        let tls = parsed(&["--tls-cert", "certs/c.pem", "--tls-key", "../k.pem"]);
        assert_eq!(tls.tls_cert, Some(PathBuf::from("certs/c.pem")));
        assert_eq!(tls.tls_key, Some(PathBuf::from("../k.pem")));
    }

    #[test]
    fn ports_read_as_javascript_numbers() {
        for (text, port) in [
            ("", 0),
            ("  ", 0),
            (" 12 ", 12),
            ("0x10", 16),
            ("0X1f", 31),
            ("0b11", 3),
            ("0o7", 7),
            ("1e3", 1000),
            ("12.0", 12),
            ("12.", 12),
            ("-0", 0),
            ("+12", 12),
            ("65535", 65535),
            ("0", 0),
            ("\n4899\t", 4899),
            ("00012", 12),
            ("1200e-2", 12),
        ] {
            assert_eq!(parse(&["--port", text]).map(|o| o.port), Ok(port), "{text:?}");
        }
        for text in [
            "12abc",
            "1_000",
            "0x",
            "Infinity",
            "-Infinity",
            "abc",
            "65536",
            "1.5",
            "-1",
            "0x10000",
            "+0x10",
            "inf",
            "nan",
            "1e",
            ".",
            "e3",
            "1 2",
        ] {
            assert!(parse(&["--port", text]).is_err(), "{text:?} was taken");
        }
    }

    #[test]
    fn js_number_follows_string_to_number() {
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number(" \u{feff}\t"), 0.0);
        assert_eq!(js_number(".5"), 0.5);
        assert_eq!(js_number("5."), 5.0);
        assert_eq!(js_number("-.5e1"), -5.0);
        assert_eq!(js_number("1E+2"), 100.0);
        assert_eq!(js_number("Infinity"), f64::INFINITY);
        assert_eq!(js_number("+Infinity"), f64::INFINITY);
        assert_eq!(js_number("-Infinity"), f64::NEG_INFINITY);
        assert_eq!(js_number("1e400"), f64::INFINITY);
        assert!(js_number("-0").is_sign_negative());
        for text in [
            "infinity", "INFINITY", "NaN", "0x", "0xg", "-0x10", "1_0", "1e", "e1", ".", "+", "-", "0b2", "0o8",
            "\u{85}1",
        ] {
            assert!(js_number(text).is_nan(), "{text:?}");
        }
        assert_eq!(js_number("0xFFFFFFFF"), 4_294_967_295.0);
    }

    #[test]
    fn the_help_text_is_nodes() {
        assert!(HELP.starts_with("SpaceLink sync server — one vault, one owner, any number of devices.\n\n"));
        assert!(HELP.ends_with("running in the background on a Mac.\n"));
        assert!(!HELP.ends_with("\n\n"));
        for flag in [
            "--add-account",
            "--set-password",
            "--set-vault",
            "--remove-account",
            "--list-accounts",
            "--accounts",
            "--dist",
            "--history-days",
            "--history-size",
            "--print-ready",
        ] {
            assert!(HELP.contains(flag), "{flag}");
        }
        assert!(HELP.contains("no sign-up page"));
        assert!(HELP.contains("An empty value (--accounts \"\") turns accounts off:"));
    }

    #[test]
    fn the_default_dist_is_the_repositorys_when_built_in_one() {
        let repo = Path::new("/src/SpaceFore");
        let in_repo = |p: &Path| p == repo.join("server").join("index.mjs");
        assert_eq!(dist_dir_for(&repo.join("target").join("release"), &in_repo), repo.join("dist"));
        assert_eq!(dist_dir_for(&repo.join("target").join("debug").join("deps"), &in_repo), repo.join("dist"));
        // A copy installed elsewhere looks beside itself.
        let installed = Path::new("/opt/spacelink/bin");
        assert_eq!(dist_dir_for(installed, &in_repo), installed.join("dist"));
        assert!(default_dist_dir().is_absolute());
        assert!(default_dist_dir().ends_with("dist"));
    }

    #[test]
    fn parse_args_resolves_against_the_working_directory() {
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(parse_args(&args(&["n"])).unwrap().vault, resolve_lexical(&cwd, Path::new("n")));
    }
}
