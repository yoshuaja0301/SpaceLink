//! `main` (IX:1767-1929): the order things happen in, from parsing to exit.

/// Runs the program with `args` (after the program name) and returns the exit
/// code. The sequence is cli.md §6:
///
/// 1. parse (error: message, blank line, HELP on stderr, exit 1); `--help`: HELP
///    on stdout, exit 0;
/// 2. `accounts_file = --accounts ?? ConfigPaths::detect().accounts_file`;
///    `tighten_mode` on it, errors ignored;
/// 3. an account command, if one was asked for;
/// 4. `accounts::load_accounts` as a check (error: `\n  ${message}\n\n`, exit 1);
/// 5. the token: `--token`, or `load_or_create_token`;
/// 6. `crate::start(ServerConfig { .. })` (error: one line on stderr, exit 1);
/// 7. with `--print-ready`: the ready line, then `runtime.json` in the background;
/// 8. the banner;
/// 9. wait for SIGINT, SIGTERM (Ctrl-C and Ctrl-Break on Windows) or, with
///    `--print-ready`, the stdin leash (a std thread reading stdin to EOF or
///    error); then remove `runtime.json`, `RunningServer::shutdown()`, exit 0.
///    A second signal also exits 0 (quirk 7).
pub(super) async fn run(args: Vec<String>) -> i32 {
    let _ = args;
    todo!("cli: cli.md §6, §10")
}
