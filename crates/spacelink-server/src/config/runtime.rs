//! What the program tells others once it listens: the `--print-ready` line,
//! `runtime.json`, and the banner (cli.md §7-§9).

use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::path::Path;

use serde_json::{Map, Value};

use super::token::{make_private_dir, write_private_file_atomically};
use crate::common::js;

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

impl ReadyInfo {
    /// The ready information for a server listening on `port` with `scheme`.
    pub fn new(scheme: &str, port: u16, token: &str, vault: &str) -> Self {
        ReadyInfo {
            url: format!("{scheme}://127.0.0.1:{port}/"),
            port,
            token: token.to_string(),
            vault: vault.to_string(),
        }
    }
}

/// The `--print-ready` line (cli.md §7): compact JSON with the keys `spacelink`,
/// `url`, `port`, `token`, `vault` in that order, and a final `\n`. Written to
/// stdout in one write, first, and flushed at once.
pub fn ready_line(info: &ReadyInfo) -> String {
    let mut object = Map::new();
    object.insert("spacelink".to_string(), Value::from("ready"));
    object.insert("url".to_string(), Value::from(info.url.as_str()));
    object.insert("port".to_string(), Value::from(info.port));
    object.insert("token".to_string(), Value::from(info.token.as_str()));
    object.insert("vault".to_string(), Value::from(info.vault.as_str()));
    format!("{}\n", js::stringify(&Value::Object(object)))
}

/// The text of `runtime.json`: `JSON.stringify({url, port, token, vault, pid}, null, 2) + "\n"`.
fn runtime_text(info: &ReadyInfo, pid: u32) -> String {
    let mut object = Map::new();
    object.insert("url".to_string(), Value::from(info.url.as_str()));
    object.insert("port".to_string(), Value::from(info.port));
    object.insert("token".to_string(), Value::from(info.token.as_str()));
    object.insert("vault".to_string(), Value::from(info.vault.as_str()));
    object.insert("pid".to_string(), Value::from(pid));
    format!("{}\n", js::stringify_pretty(&Value::Object(object)))
}

/// Writes `runtime.json` (cli.md §8, with §12 fix 2): `{url, port, token, vault,
/// pid}` pretty-printed plus `\n`, mode 0600, its folder made 0700, through a temp
/// file and a rename. Errors are the caller's to ignore.
///
/// It is a discovery file for local tools (the MCP server), which cannot see
/// the ready line. Node removes the old file and then writes a new one, so a
/// reader in between finds nothing; the rename means a reader always finds a
/// whole file, either the old one or this one.
pub fn write_runtime_file(file: &Path, info: &ReadyInfo, pid: u32) -> io::Result<()> {
    // The folder may not exist yet: with `--token`, as the macOS app passes it,
    // nothing else has made it.
    if let Some(folder) = file.parent().filter(|folder| !folder.as_os_str().is_empty()) {
        make_private_dir(folder)?;
    }
    write_private_file_atomically(file, runtime_text(info, pid).as_bytes())
}

/// Removes `runtime.json` on shutdown, synchronously, but only if its `pid` is
/// `pid` (§12 fix 2). Errors are ignored.
///
/// Two servers started with `--print-ready` share the file: the last to start
/// owns it, and the first to stop must not take away the other's.
pub fn remove_runtime_file(file: &Path, pid: u32) {
    let Ok(raw) = std::fs::read(file) else { return };
    let Ok(parsed) = js::parse_json(&String::from_utf8_lossy(&raw)) else { return };
    let ours = parsed.get("pid").and_then(Value::as_f64) == Some(f64::from(pid));
    if ours {
        let _ = std::fs::remove_file(file);
    }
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
    let BannerInfo { scheme, host, port, vault, token, token_file, token_created, addresses } = info;
    let mut lines = vec![
        String::new(),
        "  SpaceLink sync server".to_string(),
        format!("  vault    {vault}"),
        format!("  token    {token_file}"),
        String::new(),
        // Node says "this Mac" on every system; kept, since the banner is the
        // same program's output wherever it runs (cli.md quirk 5).
        format!("  this Mac       {scheme}://localhost:{port}/"),
    ];
    if host == "0.0.0.0" || host == "::" {
        for address in addresses {
            lines.push(format!("  same network   {scheme}://{address}:{port}/"));
        }
    } else {
        lines.push("  (bound to loopback — pass --host 0.0.0.0 to reach it from other devices)".to_string());
    }
    lines.push(String::new());
    lines.push("  Connect a device: open the address above, choose \"Connect to a server\",".to_string());
    lines.push("  and paste this token:".to_string());
    lines.push(String::new());
    lines.push(format!("    {token}"));
    lines.push(String::new());
    if *token_created {
        lines.push("  (a new token was generated and saved; it will be reused next time)".to_string());
        lines.push(String::new());
    }
    lines.push("  Reaching it from outside your network: see docs/SERVER.md".to_string());
    lines.push(String::new());
    format!("{}\n", lines.join("\n"))
}

/// The non-internal IPv4 addresses of this machine, in interface order (IX:268-277).
pub fn local_ipv4_addresses() -> Vec<Ipv4Addr> {
    match if_addrs::get_if_addrs() {
        Ok(interfaces) => ipv4_in_interface_order(
            interfaces.iter().filter(|i| i.is_oper_up()).map(|i| (i.name.as_str(), i.ip(), i.is_loopback())),
        ),
        Err(_) => Vec::new(),
    }
}

/// Node's `networkInterfaces()` groups addresses by interface, in the order
/// each interface first appears, and the banner walks those groups. The system
/// lists addresses in its own order (Linux gives every IPv4 address before any
/// IPv6 one), so they are grouped the same way here before the IPv4 ones that
/// are not loopback are kept. Interfaces that are not up are left out, as
/// libuv leaves them out.
fn ipv4_in_interface_order<'a>(entries: impl Iterator<Item = (&'a str, IpAddr, bool)>) -> Vec<Ipv4Addr> {
    let mut groups: Vec<(&str, Vec<Ipv4Addr>)> = Vec::new();
    for (name, ip, loopback) in entries {
        let index = match groups.iter().position(|(group, _)| *group == name) {
            Some(index) => index,
            None => {
                groups.push((name, Vec::new()));
                groups.len() - 1
            }
        };
        if let IpAddr::V4(v4) = ip
            && !loopback
        {
            groups[index].1.push(v4);
        }
    }
    groups.into_iter().flat_map(|(_, addresses)| addresses).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> ReadyInfo {
        ReadyInfo::new("http", 53124, "tok", "/abs/vault")
    }

    #[test]
    fn the_ready_line_is_one_line_of_compact_json_in_key_order() {
        assert_eq!(
            ready_line(&info()),
            "{\"spacelink\":\"ready\",\"url\":\"http://127.0.0.1:53124/\",\"port\":53124,\"token\":\"tok\",\"vault\":\"/abs/vault\"}\n"
        );
    }

    #[test]
    fn the_ready_line_escapes_a_windows_path_as_json_does() {
        let line = ready_line(&ReadyInfo::new("https", 1, "t", r#"C:\Users\me\Notes "x""#));
        assert!(line.contains(r#""url":"https://127.0.0.1:1/""#));
        assert!(line.ends_with("\"vault\":\"C:\\\\Users\\\\me\\\\Notes \\\"x\\\"\"}\n"), "{line}");
        let parsed: Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(parsed["vault"], r#"C:\Users\me\Notes "x""#);
        assert_eq!(line.matches('\n').count(), 1);
    }

    #[test]
    fn runtime_json_is_pretty_with_a_final_newline() {
        assert_eq!(
            runtime_text(&info(), 12345),
            "{\n  \"url\": \"http://127.0.0.1:53124/\",\n  \"port\": 53124,\n  \"token\": \"tok\",\n  \"vault\": \"/abs/vault\",\n  \"pid\": 12345\n}\n"
        );
    }

    #[test]
    fn runtime_json_is_written_privately_and_removed_only_by_its_owner() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".spacelink").join("runtime.json");
        write_runtime_file(&file, &info(), 4242).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), runtime_text(&info(), 4242));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&file), 0o600);
            assert_eq!(mode(file.parent().unwrap()), 0o700);
        }
        // Another server's file is left alone.
        remove_runtime_file(&file, 1);
        assert!(file.exists());
        // A second server writing over it takes it over.
        write_runtime_file(&file, &info(), 7).unwrap();
        remove_runtime_file(&file, 4242);
        assert!(file.exists());
        remove_runtime_file(&file, 7);
        assert!(!file.exists());
        // Nothing there, or something unreadable, is quietly fine.
        remove_runtime_file(&file, 7);
        std::fs::write(&file, "not json").unwrap();
        remove_runtime_file(&file, 7);
        assert!(file.exists());
        let leftovers: Vec<_> =
            std::fs::read_dir(file.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(leftovers, vec![std::ffi::OsString::from("runtime.json")]);
    }

    fn banner_info() -> BannerInfo {
        BannerInfo {
            scheme: "http".into(),
            host: "127.0.0.1".into(),
            port: 4899,
            vault: "/home/me/Notes".into(),
            token: "abc".into(),
            token_file: "/home/me/.spacelink/server.json".into(),
            token_created: false,
            addresses: vec![Ipv4Addr::new(192, 168, 1, 5), Ipv4Addr::new(100, 64, 0, 2)],
        }
    }

    #[test]
    fn the_banner_on_loopback() {
        let expected = [
            "",
            "  SpaceLink sync server",
            "  vault    /home/me/Notes",
            "  token    /home/me/.spacelink/server.json",
            "",
            "  this Mac       http://localhost:4899/",
            "  (bound to loopback — pass --host 0.0.0.0 to reach it from other devices)",
            "",
            "  Connect a device: open the address above, choose \"Connect to a server\",",
            "  and paste this token:",
            "",
            "    abc",
            "",
            "  Reaching it from outside your network: see docs/SERVER.md",
            "",
        ]
        .join("\n")
            + "\n";
        assert_eq!(banner(&banner_info()), expected);
        assert!(expected.starts_with('\n') && expected.ends_with("docs/SERVER.md\n\n"));
    }

    #[test]
    fn the_banner_on_every_address_lists_the_network_and_a_new_token() {
        for host in ["0.0.0.0", "::"] {
            let shown = banner(&BannerInfo {
                host: host.into(),
                scheme: "https".into(),
                token_created: true,
                token_file: "(passed on the command line)".into(),
                ..banner_info()
            });
            assert!(shown.contains(
                "  this Mac       https://localhost:4899/\n  same network   https://192.168.1.5:4899/\n  same network   https://100.64.0.2:4899/\n\n"
            ));
            assert!(!shown.contains("bound to loopback"));
            assert!(shown.contains("  token    (passed on the command line)\n"));
            assert!(shown.contains(
                "    abc\n\n  (a new token was generated and saved; it will be reused next time)\n\n  Reaching it from outside your network: see docs/SERVER.md\n\n"
            ));
        }
        // A specific address, even a LAN one, is described as loopback, as Node does.
        let specific = banner(&BannerInfo { host: "192.168.1.5".into(), ..banner_info() });
        assert!(specific.contains("bound to loopback"));
        assert!(!specific.contains("same network"));
    }

    #[test]
    fn addresses_are_grouped_by_interface_and_loopback_is_left_out() {
        let v4 = |a, b, c, d| IpAddr::V4(Ipv4Addr::new(a, b, c, d));
        let entries = vec![
            ("lo", v4(127, 0, 0, 1), true),
            ("eth0", v4(192, 168, 1, 5), false),
            ("wlan0", v4(10, 0, 0, 7), false),
            ("eth0", "fe80::1".parse().unwrap(), false),
            ("eth0", v4(192, 168, 1, 6), false),
            ("tailscale0", v4(100, 64, 0, 2), false),
        ];
        assert_eq!(
            ipv4_in_interface_order(entries.into_iter()),
            vec![
                Ipv4Addr::new(192, 168, 1, 5),
                Ipv4Addr::new(192, 168, 1, 6),
                Ipv4Addr::new(10, 0, 0, 7),
                Ipv4Addr::new(100, 64, 0, 2),
            ]
        );
    }

    #[test]
    fn local_addresses_never_include_loopback() {
        assert!(local_ipv4_addresses().iter().all(|a| !a.is_loopback()));
    }
}
