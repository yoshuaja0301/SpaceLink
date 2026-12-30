//! `main` (IX:1767-1929): the order things happen in, from parsing to exit.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use super::commands::{run_account_command, run_keys_command, run_meaning_command, run_models_command};
use super::prompt::PasswordPrompt;
use super::runtime::{
    BannerInfo, ReadyInfo, banner, local_ipv4_addresses, ready_line, remove_runtime_file, write_runtime_file,
};
use super::token::make_private_dir;
use super::{
    ConfigPaths, HELP, Options, blocking, default_dist_dir, load_or_create_device, load_or_create_token, parse_args,
    tighten_mode,
};
use crate::accounts::Record;
use crate::common::util::{path_text, resolve_from_cwd};
use crate::common::{ServerConfig, TlsFiles, WatchMode};
use crate::keys::Keys;
use crate::models::settings::refuse_among_notes;

/// What the banner names as the token's file when `--token` was given (IX:1814).
const TOKEN_FROM_COMMAND_LINE: &str = "(passed on the command line)";

/// How long shutdown waits for `runtime.json` to finish being written before it
/// removes it, so a server stopped at once does not leave the file behind.
const RUNTIME_WRITE_WAIT: Duration = Duration::from_millis(500);

/// Runs the program with `args` (after the program name) and returns the exit
/// code. The sequence is cli.md §6:
///
/// 1. parse (error: message, blank line, HELP on stderr, exit 1); `--help`: HELP
///    on stdout, exit 0;
/// 2. `accounts_file = --accounts ?? ConfigPaths::detect().accounts_file`, and
///    `keys_file = --keys ??` the `keys.json` beside it; `tighten_mode` on both,
///    errors ignored;
/// 3. an account command, one for keys or one for the language model, if one was
///    asked for;
/// 4. `accounts::load_accounts` as a check (error: `\n  ${message}\n\n`, exit 1),
///    and the keys file (error: said on stderr, and no more);
/// 5. the token: `--token`, or `load_or_create_token`; then the name of this PC,
///    `load_or_create_device`;
/// 6. `crate::start(ServerConfig { .. })` (error: one line on stderr, exit 1);
/// 7. with `--print-ready`: the ready line, then `runtime.json` in the background;
/// 8. the banner;
/// 9. wait for SIGINT, SIGTERM (Ctrl-C and Ctrl-Break on Windows) or, with
///    `--print-ready`, SIGHUP and the stdin leash (a std thread reading stdin
///    to EOF or error); then remove `runtime.json`, `RunningServer::shutdown()`, exit 0.
///    A second SIGINT or SIGTERM exits 0 at once ([`asked_twice`], quirk 7).
pub(super) async fn run(args: Vec<String>) -> i32 {
    let options = match parse_args(&args) {
        Ok(options) => options,
        Err(refused) => {
            let message = refused.message;
            write_err(&if refused.with_help { format!("{message}\n\n{HELP}") } else { format!("\n  {message}\n\n") });
            return 1;
        }
    };
    if options.help {
        write_out(HELP);
        return 0;
    }

    let paths = ConfigPaths::detect();
    let accounts_file = options.accounts.clone().unwrap_or_else(|| path_text(&paths.accounts_file));
    // Before anything reads it, whatever this run turns out to be: a file
    // restored from a backup or unpacked without its modes stayed readable by
    // every account on the machine until somebody signed in, and a server
    // nobody signs in to never writes it at all.
    if !accounts_file.is_empty() {
        let file = PathBuf::from(&accounts_file);
        let _ = blocking(move || tighten_mode(&file)).await;
    }
    // Off when the accounts are, unless it is named.
    let keys_file = match &options.keys {
        Some(file) => file.clone(),
        None if accounts_file.is_empty() => String::new(),
        None => path_text(&resolve_from_cwd(&accounts_file).with_file_name("keys.json")),
    };
    if !keys_file.is_empty() {
        let file = PathBuf::from(&keys_file);
        let _ = blocking(move || tighten_mode(&file)).await;
    }

    // The keys of the AI models, and what they were used for: always beside the
    // accounts.
    let beside_accounts =
        |name| (!accounts_file.is_empty()).then(|| resolve_from_cwd(&accounts_file).with_file_name(name));
    let models_file = beside_accounts("models.json");
    let models_files: Vec<PathBuf> = models_file.iter().cloned().chain(beside_accounts("models-use.json")).collect();
    for file in models_files.clone() {
        let _ = blocking(move || tighten_mode(&file)).await;
    }

    // As when a server starts, which would no longer do so.
    let gives_a_folder = [&options.add_account, &options.set_vault, &options.add_ai, &options.add_person];
    if options.vault_chosen && gives_a_folder.into_iter().flatten().any(|who| !who.is_empty()) {
        let (files, vaults) = (models_files.clone(), [options.vault.clone()]);
        if let Err(message) = blocking(move || refuse_among_notes(&files, &vaults)).await {
            write_err(&format!("\n  {message}\n\n"));
            return 1;
        }
    }

    let mut prompt = PasswordPrompt::new();
    let done = match run_account_command(&options, &accounts_file, &mut prompt).await {
        Ok(None) => run_keys_command(&options, &accounts_file, &keys_file).await,
        done => done,
    };
    let done = match done {
        Ok(None) => run_meaning_command(&options, &paths.meaning_dir).await,
        done => done,
    };
    let done = match done {
        Ok(None) => run_models_command(&options, models_file.as_deref()).await,
        done => done,
    };
    match done {
        Ok(Some(text)) => {
            write_out(&text);
            return 0;
        }
        Ok(None) => {}
        Err(message) => {
            write_err(&format!("\n  {message}\n\n"));
            return 1;
        }
    }

    // Read once before anything listens, so a path that cannot be read is said
    // here, to the person who typed it, rather than to every device as a
    // refused sign-in. A file that is simply not there is a server with no
    // accounts, which is how most of them run.
    let mut vaults = vec![options.vault.clone()];
    if !accounts_file.is_empty() {
        let file = PathBuf::from(&accounts_file);
        match blocking(move || crate::accounts::load_accounts(&file)).await {
            Ok(store) => {
                let folder = |account: &Record| account.get("vault").and_then(Value::as_str).map(PathBuf::from);
                vaults.extend(store.accounts.iter().filter_map(folder));
            }
            Err(error) => {
                write_err(&format!("\n  {}\n\n", error.message));
                return 1;
            }
        }
    }

    // This one does not keep the server from starting: whoever has the access
    // token or an account can still come in.
    match Keys::new(named_file(&keys_file)).list().await {
        Ok(keys) => vaults.extend(keys.into_iter().filter_map(|key| key.vault)),
        Err(error) => write_err(&format!("SpaceLink: {}\n", error.message)),
    }

    if let Err(message) = blocking(move || refuse_among_notes(&models_files, &vaults)).await {
        write_err(&format!("\n  {message}\n\n"));
        return 1;
    }

    let (token, token_file, token_created) = match &options.token {
        Some(token) => (token.clone(), TOKEN_FROM_COMMAND_LINE.to_string(), false),
        None => {
            let for_token = paths.clone();
            match blocking(move || load_or_create_token(&for_token)).await {
                Ok(stored) => (stored.token, path_text(&stored.file), stored.created),
                Err(error) => {
                    return unhandled(&format!(
                        "could not save a new token in {} ({error})",
                        path_text(&paths.config_file)
                    ));
                }
            }
        }
    };

    if options.token.is_some() && crate::common::js::js_len(&token) < super::token::MIN_TOKEN_LENGTH {
        // Nothing slows down a caller guessing at the token, so its length is
        // all that keeps one out. A short one is still taken, as it always
        // was, but the person who typed it is told.
        write_err(&format!(
            "SpaceLink: the token given with --token is shorter than {} characters, and nothing slows down a device guessing at it. Leave --token out to use the stored token, or pass a long random one.\n",
            super::token::MIN_TOKEN_LENGTH
        ));
    }

    // Beside the accounts, or else the keys. Only SpaceLink's own folder is made
    // for it.
    let beside = if accounts_file.is_empty() { &keys_file } else { &accounts_file };
    let device = if beside.is_empty() {
        None
    } else {
        let (folder, own) = (resolve_from_cwd(beside), paths.directory.clone());
        blocking(move || {
            let folder = folder.parent()?;
            if folder == own {
                let _ = make_private_dir(folder);
            }
            load_or_create_device(folder)
        })
        .await
    };

    // The signals and the leash are in place before the server starts, so a
    // stop that arrives while it starts is not lost: it is acted on as soon as
    // the server is up, which is what Node's handlers, installed as `listen`
    // is called, amount to.
    let (stop_tx, mut stop_rx) = mpsc::unbounded_channel::<Stop>();
    watch_signals(&stop_tx, options.print_ready);
    if options.print_ready {
        hold_the_leash(stop_tx.clone());
    }

    let server = match crate::start(server_config(
        &options,
        &accounts_file,
        &keys_file,
        &token,
        device,
        paths.meaning_dir,
        models_file,
    ))
    .await
    {
        Ok(server) => server,
        Err(error) => return unhandled(&error.message),
    };
    let port = server.local_addr().port();
    let scheme = scheme_of(&options);
    let vault = path_text(&options.vault);

    let mut runtime_write = None;
    if options.print_ready {
        let info = ReadyInfo::new(scheme, port, &token, &vault);
        // One write, flushed at once, before anything else on stdout: a launcher
        // reads the first whole line that starts with `{`.
        write_out(&ready_line(&info));
        let file = paths.runtime_file.clone();
        let pid = std::process::id();
        // Discovery is a convenience; a server that cannot write it still runs.
        runtime_write = Some(tokio::task::spawn_blocking(move || {
            let _ = write_runtime_file(&file, &info, pid);
        }));
    }

    let listens_everywhere = options.host == "0.0.0.0" || options.host == "::";
    write_out(&banner(&BannerInfo {
        scheme: scheme.to_string(),
        host: options.host.clone(),
        port,
        vault,
        token,
        token_file,
        token_created,
        addresses: if listens_everywhere { local_ipv4_addresses() } else { Vec::new() },
    }));

    // `stop_tx` is still held here, so the channel never closes on its own:
    // this waits for a real stop, and so does the second wait below.
    let first = stop_rx.recv().await;

    if options.print_ready {
        if let Some(write) = runtime_write {
            let _ = tokio::time::timeout(RUNTIME_WRITE_WAIT, write).await;
        }
        remove_runtime_file(&paths.runtime_file, std::process::id());
    }
    tokio::select! {
        _ = server.shutdown() => {}
        _ = asked_twice(first, &mut stop_rx) => {}
    }
    drop(stop_tx);
    0
}

/// What tells the server to stop.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Stop {
    /// Somebody asked: SIGINT or SIGTERM.
    Asked,
    /// The launcher or its terminal went: SIGHUP, or the end of stdin.
    LeftAlone,
}

/// Resolves when somebody has asked for the second time, `first` counted, and
/// does not want to wait for work still under way (quirk 7).
///
/// Only then. A terminal that closes sends SIGHUP and ends stdin, and both are
/// one event: counted as two, they cut off the saves still arriving.
async fn asked_twice(first: Option<Stop>, stop_rx: &mut mpsc::UnboundedReceiver<Stop>) {
    let mut asked = usize::from(first == Some(Stop::Asked));
    while asked < 2 {
        match stop_rx.recv().await {
            Some(Stop::Asked) => asked += 1,
            Some(Stop::LeftAlone) => {}
            None => std::future::pending().await,
        }
    }
}

/// `""` turns the accounts or the keys off.
fn named_file(typed: &str) -> Option<PathBuf> {
    (!typed.is_empty()).then(|| PathBuf::from(typed))
}

/// The configuration `crate::start` gets from the flags.
fn server_config(
    options: &Options,
    accounts_file: &str,
    keys_file: &str,
    token: &str,
    device: Option<String>,
    meaning_dir: PathBuf,
    models_file: Option<PathBuf>,
) -> ServerConfig {
    ServerConfig {
        vault: options.vault.clone(),
        token: token.to_string(),
        accounts_file: named_file(accounts_file),
        dist_dir: options.dist.clone().unwrap_or_else(default_dist_dir),
        host: options.host.clone(),
        port: options.port,
        tls: tls_files(options),
        watch_mode: WatchMode::platform_default(),
        keys_file: named_file(keys_file),
        device,
        history: options.history,
        record_outside: true,
        meaning_dir: Some(meaning_dir),
        models_file,
        hidden_from_ais: Vec::new(),
        readings_dir: None,
        network_file: None,
        memory_folder: None,
    }
}

/// HTTPS only when both files are named and neither is empty: Node tests
/// `options.tlsCert && options.tlsKey`, so `--tls-cert "" --tls-key ""` passes
/// the pair check and serves plain HTTP.
fn tls_files(options: &Options) -> Option<TlsFiles> {
    match (&options.tls_cert, &options.tls_key) {
        (Some(cert), Some(key)) if !is_empty(cert) && !is_empty(key) => {
            Some(TlsFiles { cert: cert.clone(), key: key.clone() })
        }
        _ => None,
    }
}

/// The scheme the ready line, `runtime.json` and the banner name. Node decides
/// it from `--tls-cert` alone, separately from whether it serves HTTPS, and the
/// port keeps that so a launcher sees the same line from either build.
fn scheme_of(options: &Options) -> &'static str {
    match &options.tls_cert {
        Some(cert) if !is_empty(cert) => "https",
        _ => "http",
    }
}

fn is_empty(path: &Path) -> bool {
    path.as_os_str().is_empty()
}

/// An error Node would leave unhandled (a stack trace and exit 1): one line on
/// stderr instead, and the same exit code (cli.md §10.3).
fn unhandled(message: &str) -> i32 {
    let ending = if message.ends_with('.') { "" } else { "." };
    write_err(&format!("SpaceLink: {message}{ending}\n"));
    1
}

/// SIGINT and SIGTERM on Unix; Ctrl-C, Ctrl-Break, closing the console window
/// and the system shutting down on Windows, which has no SIGTERM. Each one
/// sends a stop. A signal that cannot be watched is left at its default.
///
/// `launched` (`--print-ready`) adds SIGHUP on Unix, which comes when the
/// terminal the launcher runs in is closed: left at its default it ends the
/// server with `runtime.json` still naming it. Without a launcher there is no
/// such file, and `nohup` must keep working.
fn watch_signals(stop: &mpsc::UnboundedSender<Stop>, launched: bool) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut kinds = vec![(SignalKind::interrupt(), Stop::Asked), (SignalKind::terminate(), Stop::Asked)];
        if launched {
            kinds.push((SignalKind::hangup(), Stop::LeftAlone));
        }
        for (kind, why) in kinds {
            if let Ok(mut stream) = signal(kind) {
                let stop = stop.clone();
                tokio::spawn(async move {
                    while stream.recv().await.is_some() {
                        if stop.send(why).is_err() {
                            break;
                        }
                    }
                });
            }
        }
    }
    #[cfg(windows)]
    {
        let _ = launched;
        use tokio::signal::windows;
        macro_rules! forward {
            ($make:path, $why:expr) => {
                if let Ok(mut stream) = $make() {
                    let stop = stop.clone();
                    tokio::spawn(async move {
                        while stream.recv().await.is_some() {
                            if stop.send($why).is_err() {
                                break;
                            }
                        }
                    });
                }
            };
        }
        forward!(windows::ctrl_c, Stop::Asked);
        forward!(windows::ctrl_break, Stop::Asked);
        forward!(windows::ctrl_close, Stop::LeftAlone);
        forward!(windows::ctrl_shutdown, Stop::LeftAlone);
    }
}

/// The stdin leash (cli.md §10.2): a server launched by another program, which
/// `--print-ready` says it was, stops when that program's end of stdin closes,
/// so a crashed launcher does not leave it sitting on a port. A plain thread,
/// not the runtime's blocking pool, so a read that never returns cannot hold
/// the runtime open at exit. What is read is thrown away. A stdin that is
/// already closed stops the server almost at once (quirk 4).
fn hold_the_leash(stop: mpsc::UnboundedSender<Stop>) {
    let spawned = std::thread::Builder::new().name("stdin-leash".to_string()).spawn(move || {
        let mut stdin = io::stdin().lock();
        let mut buffer = [0u8; 8192];
        loop {
            match stdin.read(&mut buffer) {
                Ok(0) => break,
                Ok(_) => continue,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let _ = stop.send(Stop::LeftAlone);
    });
    // Without a thread there is no leash to hold; the signals still stop it.
    drop(spawned);
}

/// Writes to stdout in one go and flushes. A stdout nobody reads any more
/// (a closed pipe) must not stop the server, so errors are ignored.
fn write_out(text: &str) {
    let mut out = io::stdout().lock();
    let _ = out.write_all(text.as_bytes());
    let _ = out.flush();
}

/// The same for stderr.
fn write_err(text: &str) {
    let mut err = io::stderr().lock();
    let _ = err.write_all(text.as_bytes());
    let _ = err.flush();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::parse_args_in;

    fn options(args: &[&str]) -> Options {
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        parse_args_in(&args, Path::new("/work")).unwrap()
    }

    #[test]
    fn https_needs_both_files_and_neither_empty() {
        let both = options(&["--tls-cert", "c.pem", "--tls-key", "k.pem"]);
        assert_eq!(tls_files(&both), Some(TlsFiles { cert: "c.pem".into(), key: "k.pem".into() }));
        assert_eq!(scheme_of(&both), "https");
        assert_eq!(tls_files(&options(&[])), None);
        assert_eq!(scheme_of(&options(&[])), "http");
        let empty = options(&["--tls-cert", "", "--tls-key", ""]);
        assert_eq!((tls_files(&empty), scheme_of(&empty)), (None, "http"));
        // Node's own inconsistency, kept: the scheme follows the certificate alone.
        let half = options(&["--tls-cert", "c.pem", "--tls-key", ""]);
        assert_eq!((tls_files(&half), scheme_of(&half)), (None, "https"));
    }

    #[test]
    fn the_server_config_follows_the_flags() {
        let config = server_config(
            &options(
                &[
                    &["--vault", "Notes", "--port", "0", "--host", "::", "--dist", "web/"][..],
                    &["--history-days", "7", "--history-size", "50"],
                ]
                .concat(),
            ),
            "/home/me/.spacelink/accounts.json",
            "/home/me/.spacelink/keys.json",
            "tok",
            Some("1a2b3c4d".to_string()),
            "/home/me/.spacelink/meaning".into(),
            Some("/home/me/.spacelink/models.json".into()),
        );
        assert_eq!(config.vault, PathBuf::from("/work/Notes"));
        assert_eq!(config.dist_dir, PathBuf::from("/work/web"));
        assert_eq!(config.accounts_file, Some(PathBuf::from("/home/me/.spacelink/accounts.json")));
        assert_eq!(config.keys_file, Some(PathBuf::from("/home/me/.spacelink/keys.json")));
        assert_eq!((config.host.as_str(), config.port, config.token.as_str()), ("::", 0, "tok"));
        assert_eq!(config.watch_mode, WatchMode::platform_default());
        assert_eq!(config.device.as_deref(), Some("1a2b3c4d"));
        assert_eq!((config.history.days, config.history.megabytes, config.record_outside), (7, 50, true));
        assert_eq!(config.meaning_dir, Some(PathBuf::from("/home/me/.spacelink/meaning")));
        assert_eq!(config.models_file, Some(PathBuf::from("/home/me/.spacelink/models.json")));
        // `--accounts ""` turns accounts off.
        assert_eq!(server_config(&options(&[]), "", "", "tok", None, PathBuf::new(), None).accounts_file, None);
        // Without --dist the binary picks a folder of its own, absolute.
        assert!(server_config(&options(&[]), "", "", "tok", None, PathBuf::new(), None).dist_dir.is_absolute());
    }

    #[tokio::test]
    async fn help_and_parse_errors_exit_without_starting_anything() {
        assert_eq!(run(vec!["--help".into()]).await, 0);
        assert_eq!(run(vec!["--help".into(), "--bogus".into()]).await, 1);
        assert_eq!(run(vec!["--port".into(), "abc".into()]).await, 1);
    }
}
