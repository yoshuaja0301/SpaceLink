//! The main window's address, what it may navigate to, and where downloads go.

use std::path::{Path, PathBuf};

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use url::Url;

use crate::config::Role;

/// Everything but `A-Z a-z 0-9 - . _ ~` is encoded, so `+`, `&` and `=` in a
/// token survive `URLSearchParams`, which the web app reads the fragment with.
const FRAGMENT_VALUE: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

/// The web app's origin on this PC: `http://127.0.0.1:<port>`.
pub fn origin(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// The address that hands the web app this PC's server and token:
/// `http://127.0.0.1:<port>/#token=<token>`. The web app takes the token from
/// the fragment only on a loopback origin, then removes it from the address
/// (src/core/vault/remoteConnection.ts, `takeHandoffConnection`). A fragment
/// is never sent to the server, so the token cannot reach its log. It does
/// reach the disk: the web view's cache stores the page address, fragment
/// included, which is why the app keeps the web view's folders private to
/// the user (`config::make_private_folder`).
pub fn handoff_url(port: u16, token: &str) -> String {
    format!("{}/#token={}", origin(port), utf8_percent_encode(token, FRAGMENT_VALUE))
}

/// The address the main window opens for `role`: with the token when this PC
/// keeps the notes; with `#client` and no token when it uses another PC's, so
/// the web app reconnects to the other PC it remembers, or asks for one, and
/// never shows this PC's own vault (src/core/vault/remoteConnection.ts,
/// `takeClientMarker`). Nothing else can be handed over here: a link that
/// could point the app at another server would let anyone who sends the
/// reader a link pair their app with a stranger's server.
pub fn main_url(role: Role, port: u16, token: &str) -> String {
    match role {
        Role::Host => handoff_url(port, token),
        Role::Client => format!("{}/#client", origin(port)),
    }
}

/// Whether the main window may navigate to `url` itself: its own origin
/// (`http://127.0.0.1:<port>`, exactly), and `about:`, `blob:` and `data:`.
/// Everything else opens in the default browser instead. The same rule as the
/// macOS wrapper (macos/Sources/SpaceLinkApp.swift), narrowed to this port.
pub fn stays_in_window(url: &Url, port: u16) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" => true,
        "http" => url.host_str() == Some("127.0.0.1") && url.port_or_known_default() == Some(port),
        _ => false,
    }
}

/// Whether loading `target` while the window shows `current` needs a reload:
/// when the two differ only after the `#`, the browser just scrolls, and the
/// web app would never see the new token (it reads it once, at start).
pub fn same_document(current: &Url, target: &Url) -> bool {
    current[..url::Position::AfterQuery] == target[..url::Position::AfterQuery]
}

/// Whether a link the window will not open itself may go to the default
/// browser: web pages and mail only, never `file:` or a custom scheme a page
/// could use to start some other program.
pub fn may_open_outside(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

/// Where a download goes: the file name the web view proposed (sanitized) in
/// `downloads`, with ` (1)`, ` (2)`… before the extension when that name is
/// taken, so nothing is overwritten.
pub fn download_destination(downloads: &Path, proposed: &Path) -> PathBuf {
    let name = proposed.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let name = sanitize_file_name(&name);
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => (name[..dot].to_string(), name[dot..].to_string()),
        _ => (name.clone(), String::new()),
    };
    let mut candidate = downloads.join(&name);
    let mut n = 1;
    while candidate.exists() {
        candidate = downloads.join(format!("{stem} ({n}){extension}"));
        n += 1;
    }
    candidate
}

/// A file name that is safe on every system: no path separators or characters
/// Windows refuses, no leading dots, not empty, and not a Windows device name
/// (`NUL.md` would write to the device, not to a file).
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String =
        name.chars()
            .map(|c| {
                if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                    '_'
                } else {
                    c
                }
            })
            .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "download".to_string()
    } else if is_windows_device(trimmed) {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    }
}

/// Whether Windows opens `name` as a device: CON, PRN, AUX, NUL, CONIN$,
/// CONOUT$, COM1-9 and LPT1-9 (and ¹²³), in any case, with any extension and
/// with spaces before the dot. The server's own rule (`windows_refuses` in
/// the spacelink-server crate), for names already cleaned of the rest.
fn is_windows_device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let chars: Vec<char> = stem.chars().collect();
    chars.len() == 4
        && (stem.starts_with("COM") || stem.starts_with("LPT"))
        && matches!(chars[3], '1'..='9' | '\u{00B9}' | '\u{00B2}' | '\u{00B3}')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_handoff_carries_the_token_in_the_fragment() {
        assert_eq!(handoff_url(4898, "abc_DEF-123"), "http://127.0.0.1:4898/#token=abc_DEF-123");
        // What URLSearchParams would misread is encoded.
        assert_eq!(handoff_url(1, "a+b&c=d e%"), "http://127.0.0.1:1/#token=a%2Bb%26c%3Dd%20e%25");
    }

    #[test]
    fn the_handoff_round_trips_through_a_url_parser() {
        let token = spacelink_server::config::generate_token();
        let parsed = url(&handoff_url(48100, &token));
        let fragment = parsed.fragment().unwrap();
        let read: Vec<(String, String)> = url::form_urlencoded::parse(fragment.as_bytes()).into_owned().collect();
        assert_eq!(read, vec![("token".to_string(), token)]);
    }

    #[test]
    fn the_role_decides_whether_the_token_is_handed_over() {
        assert_eq!(main_url(Role::Host, 4898, "tok"), "http://127.0.0.1:4898/#token=tok");
        assert_eq!(main_url(Role::Client, 4898, "tok"), "http://127.0.0.1:4898/#client");
    }

    #[test]
    fn only_the_own_origin_and_inert_schemes_stay_in_the_window() {
        let port = 48100;
        for inside in [
            "http://127.0.0.1:48100/",
            "http://127.0.0.1:48100/notes/a?b#c",
            "about:blank",
            "blob:http://127.0.0.1:48100/6c9f",
            "data:text/plain,hi",
        ] {
            assert!(stays_in_window(&url(inside), port), "{inside}");
        }
        for outside in [
            "http://127.0.0.1:48101/",
            "http://127.0.0.1/",
            "http://localhost:48100/",
            "https://127.0.0.1:48100/",
            "http://192.168.1.20:4899/",
            "https://example.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost/",
        ] {
            assert!(!stays_in_window(&url(outside), port), "{outside}");
        }
    }

    #[test]
    fn a_new_token_on_the_same_page_is_a_reload() {
        let shown = url("http://127.0.0.1:48100/");
        assert!(same_document(&shown, &url("http://127.0.0.1:48100/#token=new")));
        assert!(same_document(&url("http://127.0.0.1:48100/#a-heading"), &url("http://127.0.0.1:48100/")));
        assert!(!same_document(&shown, &url("http://127.0.0.1:48101/#token=new")));
        assert!(!same_document(&url("about:blank"), &url("http://127.0.0.1:48100/")));
        assert!(!same_document(&url("http://127.0.0.1:48100/?x=1"), &url("http://127.0.0.1:48100/")));
    }

    #[test]
    fn only_web_and_mail_links_go_to_the_browser() {
        assert!(may_open_outside(&url("https://example.com/x")));
        assert!(may_open_outside(&url("http://192.168.1.20:4899/")));
        assert!(may_open_outside(&url("mailto:you@example.com")));
        assert!(!may_open_outside(&url("file:///etc/passwd")));
        assert!(!may_open_outside(&url("smb://server/share")));
        assert!(!may_open_outside(&url("javascript:alert(1)")));
    }

    #[test]
    fn downloads_land_in_the_folder_without_overwriting() {
        let folder = tempfile::tempdir().unwrap();
        let downloads = folder.path();
        let first = download_destination(downloads, Path::new("/somewhere/else/My Vault.json"));
        assert_eq!(first, downloads.join("My Vault.json"));
        std::fs::write(&first, "").unwrap();
        let second = download_destination(downloads, Path::new("My Vault.json"));
        assert_eq!(second, downloads.join("My Vault (1).json"));
        std::fs::write(&second, "").unwrap();
        assert_eq!(download_destination(downloads, Path::new("My Vault.json")), downloads.join("My Vault (2).json"));
    }

    #[test]
    fn download_names_are_made_safe() {
        let downloads = Path::new("/d");
        assert_eq!(download_destination(downloads, Path::new("")), downloads.join("download"));
        assert_eq!(download_destination(downloads, Path::new("/x/..")), downloads.join("download"));
        assert_eq!(download_destination(downloads, Path::new("/x/.hidden")), downloads.join("hidden"));
        assert_eq!(download_destination(downloads, Path::new("a:b*c?.md")), downloads.join("a_b_c_.md"));
        assert_eq!(download_destination(downloads, Path::new("notes.zip. ")), downloads.join("notes.zip"));
        // Windows device names, which would write to a device.
        for (device, safe) in [
            ("aux", "_aux"),
            ("NUL.md", "_NUL.md"),
            ("com1.png", "_com1.png"),
            ("Lpt9.tar.gz", "_Lpt9.tar.gz"),
            ("con .txt", "_con .txt"),
            ("CONOUT$", "_CONOUT$"),
            ("COM\u{00B9}.md", "_COM\u{00B9}.md"),
        ] {
            assert_eq!(download_destination(downloads, Path::new(device)), downloads.join(safe), "{device}");
        }
        for name in ["CONSOLE.md", "COM10.md", "COM0", "nullable.md", "Con tact.md", "auxiliary"] {
            assert_eq!(download_destination(downloads, Path::new(name)), downloads.join(name), "{name}");
        }
    }
}
