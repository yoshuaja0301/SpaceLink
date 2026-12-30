//! The windows' address, what they may navigate to and open, the `spacelink://`
//! links that lead into them, which file may be shown in the file manager, which
//! AI app may be opened with a question, and where downloads go.

use std::path::{Component, Path, PathBuf};

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use spacelink_server::common::js::is_js_whitespace;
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

const SCHEME: &str = "spacelink://";

/// What a link may ask for. `shared` is not among them: that is what the web
/// app's own worker writes (src/core/appAddress.ts, which reads all of it).
const ACTIONS: [&str; 7] = ["open", "new", "add", "daily", "search", "clip", "safe"];

/// In bytes. More than any honest link holds.
const MOST_OF_A_LINK: usize = 200_000;

/// Whether this argument is a link, readable or not. Schemes have no case.
fn is_link(argument: &str) -> bool {
    argument.get(..SCHEME.len()).is_some_and(|start| start.eq_ignore_ascii_case(SCHEME))
}

/// The link the system started the app with. Beside one, no other argument is
/// heard: whoever wrote the link may have found a way to add some.
pub fn link_in(arguments: &[String]) -> Option<&str> {
    arguments.iter().map(String::as_str).find(|argument| is_link(argument))
}

/// `spacelink://new?name=a` becomes `#/new?name=a`, for the web app to read.
/// `None` for an unknown action, a host, user, port or path in it, a control
/// character, a fragment, or more than 200,000 bytes. Nothing of it is ever
/// used as an address to load.
pub fn app_fragment(link: &str) -> Option<String> {
    if !is_link(link) || link.len() > MOST_OF_A_LINK || link.contains(|c: char| c == '#' || c.is_ascii_control()) {
        return None;
    }
    let asked = &link[SCHEME.len()..];
    // Whatever else stands before the `?` makes it another word than these.
    let action = asked.split('?').next()?;
    ACTIONS.contains(&action).then(|| format!("#/{asked}"))
}

/// In bytes, before `%41` and the like are read. Longer than any path a system takes.
const LONGEST_PATH: usize = 4_096;

/// What a new window of the app is for: `#/open?path=…` of this app's own page and
/// nothing else, so not its bare address, no other action, and no other port. The
/// window is made with an address of its own ([`main_url`]) and is told this one.
pub fn window_fragment(url: &Url, port: u16) -> Option<String> {
    let own = format!("{}/#", origin(port));
    let asked = url.as_str().strip_prefix(&own)?;
    let query = asked.strip_prefix("/open?")?;
    let (name, path) = url::form_urlencoded::parse(query.as_bytes()).next()?;
    let is_path = name == "path" && !path.trim().is_empty() && path.len() <= LONGEST_PATH;
    is_path.then(|| app_fragment(&format!("{SCHEME}{}", &asked[1..])))?
}

/// The web app's way to ask for a file in the file manager. It is no scheme of any
/// program, and a note cannot hold it: the web app leaves such a link out
/// (src/core/markdown/render.ts).
const REVEAL: &str = "spacelink-reveal:";

/// Whether this asks for a file in the file manager, whichever one it names.
pub fn asks_to_reveal(url: &Url) -> bool {
    url.as_str().starts_with(REVEAL)
}

/// The file or folder of the notes in `vault` that `url` names, as it is on the
/// disk. `None` for one that is not there, that is the whole folder, that is
/// hidden, or that is outside: by its name, or by a link that leads out.
pub fn revealed(vault: &Path, url: &Url) -> Option<PathBuf> {
    let asked = url.as_str().strip_prefix(REVEAL)?;
    let path = percent_decode_str(asked).decode_utf8().ok()?;
    if path.len() > LONGEST_PATH
        || path.contains(|c: char| c == '\\' || c.is_control())
        || !path.split('/').all(is_plain_name)
    {
        return None;
    }
    let vault = vault.canonicalize().ok()?;
    let found = vault.join(&*path).canonicalize().ok()?;
    let inside = found.strip_prefix(&vault).ok()?;
    // Once more, now that links are followed.
    let is_shown = inside.components().next().is_some()
        && inside.components().all(|part| part.as_os_str().to_str().is_none_or(is_plain_name));
    is_shown.then_some(found)
}

/// One name of a path, and not a hidden one: no `..`, no root, no `C:`.
fn is_plain_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(Component::Normal(part)), None) if part == name)
        && !name.starts_with('.')
}

/// The web app's way to ask an AI app of this PC (src/core/aiApps.ts, `askLink`):
/// `spacelink-ask:<app>?question=<question>`. A note cannot hold it either.
const ASK: &str = "spacelink-ask:";

/// The apps, and where each takes a text that is then ready in it and not sent.
const AI_APPS: [(&str, &str); 3] = [
    ("claude-code", "claude-cli://open?q="),
    ("claude", "claude://claude.ai/new?q="),
    ("codex", "codex://new?prompt="),
];

/// In characters, once it is on one line.
const LONGEST_QUESTION: usize = 1_000;

/// What stands behind every question (src/core/aiApps.ts, `askText`).
const FROM_THE_NOTES: &str = " - Answer from my SpaceLink notes: use the tool recall with cite, \
     put the source beside each sentence, and say so when the notes do not say.";

/// What `encodeURIComponent` leaves as it is.
const COMPONENT: &AsciiSet = &FRAGMENT_VALUE.remove(b'!').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

/// Whether this asks an AI app something, whichever one it names.
pub fn asks_an_ai(url: &Url) -> bool {
    url.as_str().starts_with(ASK)
}

/// The address that opens the AI app `url` names, with its question. `None` for any
/// other app and for whatever else such a link holds: only the question is taken from
/// it, and all the rest of the address is written here.
pub fn ai_address(url: &Url) -> Option<String> {
    let (app, question) = url.as_str().strip_prefix(ASK)?.split_once("?question=")?;
    let (_, opens) = AI_APPS.iter().find(|(name, _)| *name == app)?;
    if question.contains(['&', '#']) || !is_encoded(question) {
        return None;
    }
    let question = one_line(&percent_decode_str(question).decode_utf8().ok()?);
    let is_question = (1..=LONGEST_QUESTION).contains(&question.chars().count());
    is_question.then(|| {
        let text = question + FROM_THE_NOTES;
        format!("{opens}{}", utf8_percent_encode(&text, COMPONENT))
    })
}

/// Whether every `%` has its two figures.
fn is_encoded(text: &str) -> bool {
    text.split('%').skip(1).all(|after| after.len() >= 2 && after.bytes().take(2).all(|b| b.is_ascii_hexdigit()))
}

/// With one blank for whatever else would make another line, or cannot be seen.
fn one_line(text: &str) -> String {
    let words = text.split(|c: char| is_js_whitespace(c) || c.is_control());
    words.filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The script that hands `fragment` to the web app (src/core/startAddress.ts
/// hears it). Not through `location.hash`: the page may not have read the token
/// that stands there yet. Whatever the link holds stays inside the string.
///
/// It waits for the page's own `load`: WebKit calls a page finished when its
/// text is there, before the script that listens has run, and the link the app
/// was started with would be told to nobody.
pub fn hand_over_script(fragment: &str) -> String {
    let detail = serde_json::Value::from(fragment)
        .to_string()
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!(
        "((tell) => document.readyState === 'complete' ? tell() : addEventListener('load', tell, {{ once: true }}))\
         (() => dispatchEvent(new CustomEvent('spacelink:address', {{ detail: {detail} }})))"
    )
}

/// Whether a page may record sound: the app's own, on this port, and no other.
pub fn may_record(page: &Url, port: u16) -> bool {
    page.scheme() == "http" && stays_in_window(page, port)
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
        // The web app opens its own; the system is not asked to start the app again.
        assert!(!may_open_outside(&url("spacelink://open?path=a")));
    }

    #[test]
    fn a_link_is_read_as_the_web_app_reads_it() {
        #[derive(serde::Deserialize)]
        struct Case {
            raw: String,
            #[serde(default)]
            fragment: Option<String>,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../src/core/appAddress.cases.json")).unwrap();
        let links: Vec<&Case> = cases.iter().filter(|case| !case.raw.starts_with('#')).collect();
        assert!(links.len() > 20 && links.iter().any(|case| case.fragment.is_some()));
        for case in links {
            assert_eq!(app_fragment(&case.raw), case.fragment, "{:?}", case.raw);
        }
    }

    #[test]
    fn a_link_has_a_longest_length_and_strange_ones_do_no_harm() {
        let start = "spacelink://new?text=";
        let longest = format!("{start}{}", "a".repeat(200_000 - start.len()));
        assert!(app_fragment(&longest).is_some());
        assert_eq!(app_fragment(&format!("{longest}a")), None);
        for link in ["", "spacelink:", "spacelin\u{212A}://open", "é", "spacelink://opené", "spacelink://daily\u{7f}"]
        {
            assert_eq!(app_fragment(link), None, "{link:?}");
        }
        assert_eq!(app_fragment("spacelink://search?q=値 ?").as_deref(), Some("#/search?q=値 ?"));
    }

    #[test]
    fn a_link_can_name_neither_a_server_nor_a_token() {
        let fragment = app_fragment("spacelink://open?token=x&server=y").unwrap();
        // The app takes a token from `#token=` and nowhere else, and reads this
        // as an `open` without a path (src/core/appAddress.cases.json).
        assert_eq!(fragment, "#/open?token=x&server=y");
        assert_eq!(main_url(Role::Host, 1, "tok"), "http://127.0.0.1:1/#token=tok");
        assert_eq!(app_fragment("spacelink://token=x"), None);
        assert_eq!(app_fragment("spacelink://client"), None);
    }

    #[test]
    fn a_new_window_is_for_one_file_of_the_own_page() {
        let port = 48100;
        let of = |address: &str| window_fragment(&url(address), port);
        assert_eq!(
            of("http://127.0.0.1:48100/#/open?path=Work%2FPlan.md").as_deref(),
            Some("#/open?path=Work%2FPlan.md")
        );
        assert_eq!(
            of("http://127.0.0.1:48100/#/open?path=A&vault=Home&heading=B").as_deref(),
            Some("#/open?path=A&vault=Home&heading=B")
        );
        for other in [
            "http://127.0.0.1:48100/",
            "http://127.0.0.1:48100/#",
            "http://127.0.0.1:48100/#token=a",
            "http://127.0.0.1:48100/#/open",
            "http://127.0.0.1:48100/#/open?path=",
            "http://127.0.0.1:48100/#/open?path=%20",
            "http://127.0.0.1:48100/#/open?token=a&path=b",
            "http://127.0.0.1:48100/#/opened?path=a",
            "http://127.0.0.1:48100/#/new?path=a",
            "http://127.0.0.1:48100/#/open?path=a#b",
            "http://127.0.0.1:48100/x#/open?path=a",
            "http://127.0.0.1:48100/?x=1#/open?path=a",
            "http://127.0.0.1:48101/#/open?path=a",
            "http://127.0.0.1/#/open?path=a",
            "http://localhost:48100/#/open?path=a",
            "http://me@127.0.0.1:48100/#/open?path=a",
            "https://127.0.0.1:48100/#/open?path=a",
            "http://127.0.0.1.example.com:48100/#/open?path=a",
            "http://192.168.1.20:48100/#/open?path=a",
            "https://example.com/#/open?path=a",
            "spacelink://open?path=a",
            "about:blank",
            "javascript:alert(1)",
        ] {
            assert_eq!(of(other), None, "{other}");
        }
        assert_eq!(of(&format!("http://127.0.0.1:48100/#/open?path={}", "a".repeat(10_000))), None);
    }

    /// As the web app writes it: `encodeURIComponent`.
    fn reveal(path: &str) -> Url {
        url(&format!("{REVEAL}{}", utf8_percent_encode(path, FRAGMENT_VALUE)))
    }

    #[test]
    fn a_file_of_the_notes_is_shown_in_its_folder() {
        let folder = tempfile::tempdir().unwrap();
        let vault = folder.path().join("My notes");
        std::fs::create_dir_all(vault.join("Work/2026")).unwrap();
        for name in ["Plan.md", "Work/50% off? #1 + ü值.md", "Work/2026/a..b.md"] {
            std::fs::write(vault.join(name), "x").unwrap();
            assert_eq!(revealed(&vault, &reveal(name)), Some(vault.canonicalize().unwrap().join(name)), "{name}");
        }
        assert_eq!(revealed(&vault, &reveal("Work")), Some(vault.canonicalize().unwrap().join("Work")));
        assert!(asks_to_reveal(&reveal("Plan.md")) && !asks_to_reveal(&url("https://example.com/")));
    }

    #[test]
    fn nothing_outside_the_notes_is_shown() {
        let folder = tempfile::tempdir().unwrap();
        let vault = folder.path().join("Notes");
        std::fs::create_dir_all(vault.join(".git")).unwrap();
        std::fs::create_dir_all(vault.join("Work")).unwrap();
        for name in ["secret.md", "Notes/.git/config", "Notes/.hidden.md", "Notes/Plan.md"] {
            std::fs::write(folder.path().join(name), "x").unwrap();
        }
        let outside = folder.path().join("secret.md").display().to_string();
        let long = "a".repeat(10_000);
        for path in [
            "",
            ".",
            "/",
            "..",
            "../secret.md",
            "Work/../../secret.md",
            "Work/../Plan.md",
            "./Plan.md",
            "Work//",
            "Work/",
            &outside,
            "/etc/passwd",
            ".git",
            ".git/config",
            ".hidden.md",
            "Gone.md",
            "Plan.md/x",
            "Work\\..\\Plan.md",
            "Plan.md\0",
            "Plan\n.md",
            "C:/Windows",
            "C:secret.md",
            "//server/share",
            &long,
        ] {
            assert_eq!(revealed(&vault, &reveal(path)), None, "{path:?}");
        }
        // Not text, and written another way than the app writes it.
        for raw in
            ["spacelink-reveal:%FF.md", "spacelink-reveal://Plan.md", "spacelink-reveal:Plan.md?x#y", "file:Plan.md"]
        {
            assert_eq!(revealed(&vault, &url(raw)), None, "{raw}");
        }
        assert_eq!(revealed(&folder.path().join("Gone"), &reveal("Plan.md")), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_out_of_the_notes_is_not_followed() {
        use std::os::unix::fs::symlink;
        let folder = tempfile::tempdir().unwrap();
        let vault = folder.path().join("Notes");
        std::fs::create_dir_all(vault.join(".trash")).unwrap();
        std::fs::create_dir_all(folder.path().join("Other")).unwrap();
        for name in ["Other/a.md", "Notes/b.md", "Notes/.trash/c.md"] {
            std::fs::write(folder.path().join(name), "x").unwrap();
        }
        for (to, name) in [("Other", "Out"), ("Other/a.md", "a.md"), ("Notes/.trash/c.md", "c.md"), ("Notes", "Self")] {
            symlink(folder.path().join(to), vault.join(name)).unwrap();
        }
        for path in ["Out", "Out/a.md", "a.md", "c.md", "Self"] {
            assert_eq!(revealed(&vault, &reveal(path)), None, "{path}");
        }
        // The folder of the notes may itself be a link, and so may one that stays inside.
        symlink(&vault, folder.path().join("Linked")).unwrap();
        symlink(vault.join("b.md"), vault.join("d.md")).unwrap();
        let real = vault.canonicalize().unwrap().join("b.md");
        assert_eq!(revealed(&folder.path().join("Linked"), &reveal("d.md")), Some(real));
    }

    /// As the web app writes it.
    fn ask(app: &str, question: &str) -> Url {
        url(&format!("{ASK}{app}?question={}", utf8_percent_encode(question, COMPONENT)))
    }

    #[test]
    fn an_ai_app_is_opened_with_the_question() {
        let text = "why%20Rust%3F%20-%20Answer%20from%20my%20SpaceLink%20notes%3A%20use%20the%20tool%20recall%20with%20cite%2C%20put%20the%20source%20beside%20each%20sentence%2C%20and%20say%20so%20when%20the%20notes%20do%20not%20say.";
        for (app, opens) in [
            ("claude", "claude://claude.ai/new?q="),
            ("codex", "codex://new?prompt="),
            ("claude-code", "claude-cli://open?q="),
        ] {
            assert_eq!(ai_address(&ask(app, "why Rust?")), Some(format!("{opens}{text}")), "{app}");
            // On one line, whoever wrote the link.
            assert_eq!(ai_address(&ask(app, " why\n\tRust?\u{85}\u{feff}\0")), Some(format!("{opens}{text}")), "{app}");
        }
        // Nothing of it becomes a part of the address.
        let address = ai_address(&ask("claude", "a&q=b#c?d=e%20\"'<é😀")).unwrap();
        let start = "claude://claude.ai/new?q=a%26q%3Db%23c%3Fd%3De%2520%22'%3C%C3%A9%F0%9F%98%80%20-%20Answer";
        assert!(address.starts_with(start), "{address}");
        // An address of the web app's own test.
        let written = "spacelink-ask:claude?question=a%20%26%20b%20%23%20c%3F%20%F0%9F%98%80";
        assert!(ai_address(&url(written)).unwrap().starts_with("claude://claude.ai/new?q=a%20%26%20b%20%23%20c%3F"));
        assert!(asks_an_ai(&url(written)) && !asks_an_ai(&reveal("Plan.md")));
    }

    #[test]
    fn a_question_is_as_long_as_the_web_app_makes_it() {
        for letter in ["a", "é", "😀"] {
            assert!(ai_address(&ask("claude", &letter.repeat(LONGEST_QUESTION))).is_some(), "{letter}");
            assert_eq!(ai_address(&ask("claude", &letter.repeat(LONGEST_QUESTION + 1))), None, "{letter}");
        }
        let app = include_str!("../../src/core/aiApps.ts");
        assert!(app.contains(&format!("LONGEST_QUESTION = {LONGEST_QUESTION}\n")));
        // The two halves of the sentence stand on a line each there.
        for half in FROM_THE_NOTES.split_inclusive("cite, ") {
            assert!(app.contains(half), "{half}");
        }
        for (name, opens) in AI_APPS {
            assert!(app.contains(&format!("'{opens}'")), "{name}");
        }
    }

    #[test]
    fn nothing_else_opens_an_ai_app() {
        for link in [
            "spacelink-ask:",
            "spacelink-ask:claude",
            "spacelink-ask:claude?",
            "spacelink-ask:claude?question",
            "spacelink-ask:claude?question=",
            "spacelink-ask:claude?question=%20%0A",
            "spacelink-ask:claude?q=a",
            "spacelink-ask:claude?a=b&question=c",
            "spacelink-ask:claude?question=a&question=b",
            "spacelink-ask:claude?question=a&folder=b",
            "spacelink-ask:claude?question=a#b",
            "spacelink-ask:claude?question=%FF",
            "spacelink-ask:claude?question=%",
            "spacelink-ask:claude?question=a%2",
            "spacelink-ask:claude?question=%zz",
            "spacelink-ask://claude?question=a",
            "spacelink-ask:/claude?question=a",
            "spacelink-ask:claude/?question=a",
            "spacelink-ask:Claude?question=a",
            "spacelink-ask:cursor?question=a",
            "spacelink-ask:claude://claude.ai/new?question=a",
            "spacelink-ask:?question=a",
            "spacelink-reveal:claude?question=a",
            "claude://claude.ai/new?q=a",
            "https://claude.ai/new?question=a",
        ] {
            assert_eq!(ai_address(&url(link)), None, "{link}");
        }
        // The window itself never goes there, and neither does the browser.
        for link in [ask("claude", "a"), url("claude://claude.ai/new?q=a")] {
            assert!(!stays_in_window(&link, 1) && !may_open_outside(&link), "{link}");
        }
    }

    #[test]
    fn beside_a_link_no_other_argument_is_heard() {
        let words = |text: &str| text.split(' ').map(String::from).collect::<Vec<_>>();
        assert_eq!(link_in(&words("spacelink-desktop --hidden --settings")), None);
        assert_eq!(link_in(&words("app --settings SPACELINK://daily spacelink://safe")), Some("SPACELINK://daily"));
        // One that cannot be read is one as well: it still opens the window only.
        assert_eq!(link_in(&words("app spacelink://what --settings")), Some("spacelink://what"));
        assert_eq!(link_in(&words("app /home/you/spacelink://daily")), None);
    }

    #[test]
    fn a_link_stays_inside_its_string() {
        let fragment = "#/add?text=\"'`</script>\\\u{2028}\u{2029}${a}";
        let script = hand_over_script(fragment);
        let (before, rest) = script.split_once("new CustomEvent('spacelink:address', { detail: ").unwrap();
        let detail = rest.strip_suffix(" })))").unwrap();
        assert!(before.contains("addEventListener('load'"), "not before the app listens: {before}");
        assert_eq!(serde_json::from_str::<String>(detail).unwrap(), fragment);
        assert!(!script.contains(['<', '\u{2028}', '\u{2029}']), "{script}");
    }

    #[test]
    fn only_the_apps_own_page_may_record() {
        assert!(may_record(&url("http://127.0.0.1:48100/#token=a"), 48100));
        for other in [
            "http://127.0.0.1:48101/",
            "http://localhost:48100/",
            "https://127.0.0.1:48100/",
            "https://example.com/",
            "about:blank",
            "data:text/html,a",
            "blob:http://127.0.0.1:48100/6c9f",
        ] {
            assert!(!may_record(&url(other), 48100), "{other}");
        }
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
