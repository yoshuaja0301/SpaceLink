//! The static access token: `server.json`, generation, comparison, and the
//! permission tightening shared with the accounts file (accounts.md §2).

use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use subtle::ConstantTimeEq;

use super::ConfigPaths;
use crate::common::js;

/// The token the server will use, and where it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredToken {
    pub token: String,
    /// Whether it was minted this run (the banner then says so).
    pub created: bool,
    /// `server.json`, which the banner names.
    pub file: PathBuf,
}

/// `MIN_TOKEN_LENGTH` (CF): a stored token shorter than this, in UTF-16 units,
/// is replaced, and a shorter `--token` is warned about.
pub const MIN_TOKEN_LENGTH: usize = 32;

/// `generateToken()`: 32 CSPRNG bytes as base64url without padding (43 characters).
pub fn generate_token() -> String {
    crate::common::util::random_base64url(32)
}

/// `tokensMatch(a, b)` (CF:47-58): the UTF-8 bytes compared in constant time. A
/// length mismatch answers false (the length may leak). The caller refuses an
/// empty credential before asking.
pub fn tokens_match(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        // Node does a dummy compare here to spend similar time; so does this.
        let _ = a.ct_eq(a);
        return false;
    }
    a.ct_eq(b).into()
}

/// `loadOrCreateToken()` (accounts.md §2.3): the stored token if `server.json`
/// holds a string of JS length >= 32 and `tightenMode` succeeds on it; otherwise
/// a new one, written through a `.<12 hex>.tmp` file (0600) and a rename, in a
/// directory made 0700. An error here stops the program with exit 1.
pub fn load_or_create_token(paths: &ConfigPaths) -> io::Result<StoredToken> {
    if let Some(token) = stored_token(&paths.config_file) {
        return Ok(StoredToken { token, created: false, file: paths.config_file.clone() });
    }
    let token = generate_token();
    write_token_file(&paths.directory, &paths.config_file, &token)?;
    Ok(StoredToken { token, created: true, file: paths.config_file.clone() })
}

/// The token in `file`, if it holds one worth keeping. Anything else (no file,
/// a file that cannot be read, bad JSON, a short or non-string token, or a
/// chmod that fails) means "no token", as Node's one `catch` around all of it does.
fn stored_token(file: &Path) -> Option<String> {
    let raw = std::fs::read(file).ok()?;
    let parsed = js::parse_json(&String::from_utf8_lossy(&raw)).ok()?;
    let token = parsed.as_object()?.get("token")?.as_str()?;
    if js::js_len(token) < MIN_TOKEN_LENGTH {
        return None;
    }
    // This file is read on every start and rewritten on none, so one left
    // readable by every account on the machine stayed that way for as long as
    // its token was valid. Tightened on the way past; a failure here is treated
    // as no token, as Node does too.
    tighten_mode(file).ok()?;
    Some(token.to_string())
}

/// Writes `{ token }` to `file` through a temp file and a rename: a power cut in
/// the middle of a plain write would leave half a file, which is a fresh token
/// on the next start and every paired device sent to copy it again. And the
/// mode given at creation applies only to a new file, while the rename always
/// lands one made 0600.
fn write_token_file(directory: &Path, file: &Path, token: &str) -> io::Result<()> {
    make_private_dir(directory)?;
    let mut object = Map::new();
    object.insert("token".to_string(), Value::String(token.to_string()));
    let text = format!("{}\n", js::stringify_pretty(&Value::Object(object)));
    write_private_file_atomically(file, text.as_bytes())
}

/// `loadOrCreateDevice(folder)`: which PC this is, in the names of the history
/// files it writes: eight hex digits, kept in a file `device` in `folder`. A
/// vault in a synced folder is changed by several, and each writes only its own
/// files.
///
/// `None` when it cannot be kept, and a name is then made for this process
/// alone: no reason not to start. The folder is not made here; one somebody
/// named may be on a drive that is away.
pub fn load_or_create_device(folder: &Path) -> Option<String> {
    let file = folder.join("device");
    let kept = || {
        let text = std::fs::read_to_string(&file).ok()?;
        let text = text.trim();
        let whole = text.len() == 8 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        whole.then(|| text.to_string())
    };
    if let Some(device) = kept() {
        return Some(device);
    }
    let made = crate::common::util::random_hex(4);
    let temporary = folder.join(format!("device.{}.tmp", crate::common::util::random_hex(6)));
    write_private_file_atomically(&temporary, format!("{made}\n").as_bytes()).ok()?;
    // A link is never made over what is there: of two servers started at once one
    // gives the PC its name, and the other reads it.
    let device = match std::fs::hard_link(&temporary, &file) {
        Ok(()) => Some(made),
        // Something else is in it, or this disk knows no links.
        Err(_) => kept().or_else(|| {
            std::fs::rename(&temporary, &file).ok()?;
            Some(kept().unwrap_or(made))
        }),
    };
    let _ = std::fs::remove_file(&temporary);
    device
}

/// `mkdir -p` with mode 0700 for every folder it makes (Node's `{recursive,
/// mode: 0o700}`). Folders that already exist keep their mode.
pub(super) fn make_private_dir(directory: &Path) -> io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory)
}

/// Writes `bytes` to `<file>.<12 hex>.tmp` with mode 0600 and renames it over
/// `file`. The temp file is removed if anything fails, so a half-written
/// token is never left lying beside the real one.
pub(super) fn write_private_file_atomically(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut name = file.as_os_str().to_os_string();
    name.push(format!(".{}.tmp", crate::common::util::random_hex(6)));
    let temporary = PathBuf::from(name);
    let written = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut handle = options.open(&temporary)?;
        handle.write_all(bytes)?;
        handle.flush()?;
        drop(handle);
        std::fs::rename(&temporary, file)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

/// `tightenMode(file)` (accounts.md §2.5): if the file's mode grants anything to
/// group or others, chmod it to exactly 0600. Follows links; an error is the
/// caller's to judge. Does nothing on Windows. A chmod, never a rewrite.
pub fn tighten_mode(file: &Path) -> io::Result<()> {
    let metadata = std::fs::metadata(file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    #[cfg(not(unix))]
    let _ = metadata;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_match_exactly() {
        assert!(tokens_match("abc", "abc"));
        assert!(!tokens_match("abc", "abd"));
        assert!(!tokens_match("abc", "abcd"));
        assert!(tokens_match("", ""));
        // Bytes, not characters: "é" composed and decomposed differ.
        assert!(!tokens_match("\u{e9}", "e\u{301}"));
    }

    #[test]
    fn generated_tokens_are_long_and_different() {
        let (a, b) = (generate_token(), generate_token());
        assert_eq!(a.len(), 43);
        assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
        assert_ne!(a, b);
    }

    fn paths_in(home: &Path) -> ConfigPaths {
        ConfigPaths::under(home)
    }

    #[test]
    fn mints_a_token_in_a_fresh_home_and_reuses_it() {
        let home = tempfile::tempdir().unwrap();
        let paths = paths_in(home.path());
        let first = load_or_create_token(&paths).unwrap();
        assert!(first.created);
        assert_eq!(first.file, paths.config_file);
        assert_eq!(first.token.len(), 43);
        let text = std::fs::read_to_string(&paths.config_file).unwrap();
        assert_eq!(text, format!("{{\n  \"token\": \"{}\"\n}}\n", first.token));
        // No temp file is left beside it.
        let names: Vec<_> = std::fs::read_dir(&paths.directory).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("server.json")]);

        let second = load_or_create_token(&paths).unwrap();
        assert_eq!(second, StoredToken { token: first.token, created: false, file: paths.config_file.clone() });
    }

    #[test]
    fn a_pc_keeps_the_name_it_was_given() {
        let home = tempfile::tempdir().unwrap();
        let away = home.path().join("away");
        assert_eq!(load_or_create_device(&away), None, "its folder is not made here");
        assert!(!away.exists());

        let first = load_or_create_device(home.path()).unwrap();
        assert!(first.len() == 8 && first.bytes().all(|b| b.is_ascii_hexdigit()), "{first}");
        assert_eq!(std::fs::read_to_string(home.path().join("device")).unwrap(), format!("{first}\n"));
        assert_eq!(load_or_create_device(home.path()), Some(first.clone()));
        // What is no name is replaced; one with other line ends is read.
        std::fs::write(home.path().join("device"), "not a name").unwrap();
        let second = load_or_create_device(home.path()).unwrap();
        assert_ne!(second, "not a name");
        std::fs::write(home.path().join("device"), "0a1b2c3d\r\n").unwrap();
        assert_eq!(load_or_create_device(home.path()).as_deref(), Some("0a1b2c3d"));
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 1, "nothing is left beside it");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(home.path().join("device")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn servers_started_at_once_agree_on_the_name() {
        let home = tempfile::tempdir().unwrap();
        let start = std::sync::Barrier::new(8);
        let names = std::thread::scope(|scope| {
            let one = || {
                start.wait();
                load_or_create_device(home.path())
            };
            let started: Vec<_> = (0..8).map(|_| scope.spawn(one)).collect();
            started.into_iter().map(|thread| thread.join().unwrap().unwrap()).collect::<std::collections::HashSet<_>>()
        });
        assert_eq!(names.len(), 1, "{names:?}");
    }

    #[cfg(unix)]
    #[test]
    fn makes_the_folder_and_file_private() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let paths = paths_in(home.path());
        load_or_create_token(&paths).unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&paths.directory), 0o700);
        assert_eq!(mode(&paths.config_file), 0o600);
    }

    #[test]
    fn replaces_a_token_too_short_or_not_a_string() {
        let home = tempfile::tempdir().unwrap();
        let paths = paths_in(home.path());
        std::fs::create_dir_all(&paths.directory).unwrap();
        for content in [
            r#"{"token":"short"}"#.to_string(),
            r#"{"token":12345678901234567890123456789012345}"#.to_string(),
            "not json".to_string(),
            "[]".to_string(),
            "\"a string, not an object, that is long enough\"".to_string(),
            String::new(),
        ] {
            std::fs::write(&paths.config_file, &content).unwrap();
            let stored = load_or_create_token(&paths).unwrap();
            assert!(stored.created, "{content:?} was kept");
        }
    }

    #[test]
    fn keeps_a_token_of_exactly_32_units_and_ignores_other_keys() {
        let home = tempfile::tempdir().unwrap();
        let paths = paths_in(home.path());
        std::fs::create_dir_all(&paths.directory).unwrap();
        let token = "x".repeat(32);
        let content = format!("{{\"other\":1,\"token\":\"{token}\"}}");
        std::fs::write(&paths.config_file, &content).unwrap();
        let stored = load_or_create_token(&paths).unwrap();
        assert_eq!((stored.token.as_str(), stored.created), (token.as_str(), false));
        // Kept means untouched.
        assert_eq!(std::fs::read_to_string(&paths.config_file).unwrap(), content);

        // JS length counts UTF-16 units: 16 emoji are 32 units, and enough.
        let emoji = "🔑".repeat(16);
        std::fs::write(&paths.config_file, format!("{{\"token\":\"{emoji}\"}}")).unwrap();
        assert!(!load_or_create_token(&paths).unwrap().created);
        let short = "x".repeat(31);
        std::fs::write(&paths.config_file, format!("{{\"token\":\"{short}\"}}")).unwrap();
        assert!(load_or_create_token(&paths).unwrap().created);
    }

    #[cfg(unix)]
    #[test]
    fn tightens_a_readable_token_file_without_rewriting_it() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let paths = paths_in(home.path());
        std::fs::create_dir_all(&paths.directory).unwrap();
        let content = format!("{{\"token\":\"{}\"}}", "y".repeat(43));
        std::fs::write(&paths.config_file, &content).unwrap();
        std::fs::set_permissions(&paths.config_file, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!load_or_create_token(&paths).unwrap().created);
        assert_eq!(std::fs::metadata(&paths.config_file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_to_string(&paths.config_file).unwrap(), content);
    }

    #[cfg(unix)]
    #[test]
    fn tighten_mode_sets_exactly_0600_and_only_when_needed() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("accounts.json");
        std::fs::write(&file, "{}\n").unwrap();
        let mode = || std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        for (before, after) in
            [(0o644, 0o600), (0o604, 0o600), (0o640, 0o600), (0o777, 0o600), (0o400, 0o400), (0o600, 0o600)]
        {
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(before)).unwrap();
            tighten_mode(&file).unwrap();
            assert_eq!(mode(), after, "from {before:o}");
        }
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{}\n");
        assert!(tighten_mode(&folder.path().join("missing")).is_err());
    }

    #[test]
    fn a_failed_write_leaves_no_temp_file() {
        let folder = tempfile::tempdir().unwrap();
        // The target is a folder holding a file, so the rename cannot replace it.
        let target = folder.path().join("server.json");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("inside"), "x").unwrap();
        assert!(write_private_file_atomically(&target, b"{}").is_err());
        let names: Vec<_> = std::fs::read_dir(folder.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("server.json")]);
    }
}
