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
use std::path::PathBuf;

pub use paths::{ConfigPaths, home_dir};
pub use token::{StoredToken, generate_token, load_or_create_token, tighten_mode, tokens_match};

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
  --list-accounts         Show the accounts, where their notes live, and which
                          devices are signed in.
  --password <value>      Supply the password instead of being asked, for a
                          script. It will be visible in your shell history;
                          piping it in, one line per prompt, is not.
  --accounts <file>       Where accounts live (default ~/.spacelink/accounts.json).
                          An empty value (--accounts "") turns accounts off:
                          the server is reached with the access token alone.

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
    pub list_accounts: bool,
    pub password: Option<String>,
    /// Lexically resolved when given.
    pub dist: Option<PathBuf>,
    pub tls_cert: Option<PathBuf>,
    pub tls_key: Option<PathBuf>,
    pub print_ready: bool,
    pub help: bool,
}

/// `parseArgs(argv)`: `args` are the arguments after the program name. An error
/// is the message alone; the caller prints it with the help text and exits 1
/// (cli.md §2.2).
pub fn parse_args(args: &[String]) -> Result<Options, String> {
    let _ = args;
    todo!("cli: cli.md §1-§2")
}

/// JavaScript's `Number(text)` for `--port` (cli.md §2.1): `""` is 0, JS
/// whitespace around it is ignored, `0x`/`0o`/`0b` prefixes, exponents and a
/// sign are read, and anything else is `NaN`.
pub fn js_number(text: &str) -> f64 {
    let _ = text;
    todo!("cli: cli.md §2.1")
}

/// The built web app served when `--dist` is not given. Node serves the `dist`
/// folder beside `server/`; where the Rust binary looks is this owner's choice
/// (documented in docs/rust-port/ARCHITECTURE.md once made). The harness and
/// the Tauri app always say where it is.
pub fn default_dist_dir() -> PathBuf {
    todo!("cli: cli.md §2, --dist default")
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
