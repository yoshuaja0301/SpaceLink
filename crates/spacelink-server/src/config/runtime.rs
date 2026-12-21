//! What the program tells others once it listens: the `--print-ready` line,
//! `runtime.json`, and the banner (cli.md §7-§9).

use std::io;
use std::net::Ipv4Addr;
use std::path::Path;

/// What the ready line and `runtime.json` say. `url` is always
/// `<scheme>://127.0.0.1:<port>/`, whatever `--host` is (cli.md quirk 3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadyInfo {
    pub url: String,
    pub port: u16,
    pub token: String,
    /// The resolved vault root, as text.
    pub vault: String,
}

/// The `--print-ready` line (cli.md §7): compact JSON with the keys `spacelink`,
/// `url`, `port`, `token`, `vault` in that order, and a final `\n`. Written to
/// stdout in one write, first, and flushed at once.
pub fn ready_line(info: &ReadyInfo) -> String {
    let _ = info;
    todo!("cli: cli.md §7")
}

/// Writes `runtime.json` (cli.md §8, with §12 fix 2): `{url, port, token, vault,
/// pid}` pretty-printed plus `\n`, mode 0600, its folder made 0700, through a temp
/// file and a rename. Errors are the caller's to ignore.
pub fn write_runtime_file(file: &Path, info: &ReadyInfo, pid: u32) -> io::Result<()> {
    let _ = (file, info, pid);
    todo!("cli: cli.md §8")
}

/// Removes `runtime.json` on shutdown, synchronously, but only if its `pid` is
/// `pid` (§12 fix 2). Errors are ignored.
pub fn remove_runtime_file(file: &Path, pid: u32) {
    let _ = (file, pid);
    todo!("cli: cli.md §8, §12 fix 2")
}

/// What the banner shows (cli.md §9).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BannerInfo {
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub vault: String,
    pub token: String,
    /// `server.json`, or `(passed on the command line)`.
    pub token_file: String,
    /// Whether the token was minted this run.
    pub token_created: bool,
    /// The machine's non-internal IPv4 addresses, in interface order; listed only
    /// when bound to `0.0.0.0` or `::`.
    pub addresses: Vec<Ipv4Addr>,
}

/// The banner, exactly as cli.md §9 lays it out: starts with `\n`, ends with
/// `docs/SERVER.md\n\n`.
pub fn banner(info: &BannerInfo) -> String {
    let _ = info;
    todo!("cli: cli.md §9")
}

/// The non-internal IPv4 addresses of this machine, in interface order (IX:268-277).
pub fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    todo!("cli: cli.md §9 (if-addrs)")
}
