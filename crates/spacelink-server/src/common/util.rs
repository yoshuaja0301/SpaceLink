//! Small helpers several modules need: time, randomness, hashes, and Node's
//! lexical `path.resolve`.

use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use sha2::{Digest, Sha256};

/// The SHA-256 of zero bytes, which an existing empty file hashes to.
pub const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/// `Date.now()`: milliseconds since the epoch.
pub fn now_ms() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    }
}

/// Fills `buf` from the operating system's CSPRNG (`crypto.randomBytes`).
///
/// A failing system RNG leaves nothing safe to do, so this panics, as Node
/// would throw out of every caller.
pub fn fill_random(buf: &mut [u8]) {
    getrandom::fill(buf).expect("the system's random number generator failed");
}

/// `n` random bytes as base64url without padding: the static token and session
/// tokens (32 bytes, 43 characters) and account ids (9 bytes, 12 characters).
pub fn random_base64url(n: usize) -> String {
    let mut bytes = vec![0u8; n];
    fill_random(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// `n` random bytes as lowercase hex: the `.<12 hex>.tmp` suffix (6 bytes) of
/// `server.json` and `accounts.json` temp files.
pub fn random_hex(n: usize) -> String {
    let mut bytes = vec![0u8; n];
    fill_random(&mut bytes);
    hex::encode(bytes)
}

/// `crypto.randomUUID()`: a version 4 UUID, lowercase and hyphenated. The vault's
/// temp files are named `.spacelink-tmp-<uuid>`.
pub fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    fill_random(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex::encode(b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// SHA-256 as 64 lowercase hex characters (`hashOf`): note hashes, ETags, session ids.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Node's `path.resolve(base, input)`: lexical, never touching the disk.
///
/// An absolute `input` stands alone; a relative one is joined onto `base`. Then
/// `.` is dropped, `..` removes the segment before it (never climbing above the
/// root), and duplicate and trailing separators go. Links are not followed, so
/// on macOS `/var/x` stays `/var/x` and does not become `/private/var/x`. Never
/// use `std::fs::canonicalize` where the spec says "resolve".
///
/// On Windows a drive-relative or rootless result is first made absolute with
/// `std::path::absolute`, as Node's win32 `resolve` would against the process's
/// drive.
pub fn resolve_lexical(base: &Path, input: &Path) -> PathBuf {
    let joined = if input.is_absolute() { input.to_path_buf() } else { base.join(input) };
    #[cfg(windows)]
    let joined = if joined.is_absolute() { joined } else { std::path::absolute(&joined).unwrap_or(joined) };
    let mut out = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => out.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                // `pop` never removes the root or the prefix, which is what Node
                // does with a `..` at the top.
                if out.file_name().is_some() {
                    out.pop();
                }
            }
            Component::Normal(name) => out.push(name),
        }
    }
    out
}

/// `path.resolve(input)`: [`resolve_lexical`] against the working directory.
/// `""` gives the working directory itself.
pub fn resolve_from_cwd(input: &str) -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    resolve_lexical(&cwd, Path::new(input))
}

/// A path as the text Node would print or put in JSON. Paths that are not valid
/// Unicode are written lossily; Node does the same.
pub fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes() {
        assert_eq!(sha256_hex(b""), EMPTY_SHA256);
        assert_eq!(
            sha256_hex("A".repeat(43).as_bytes()),
            "0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a"
        );
    }

    #[test]
    fn random_shapes() {
        let token = random_base64url(32);
        assert_eq!(token.len(), 43);
        assert!(token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_eq!(random_base64url(9).len(), 12);
        assert_eq!(random_hex(6).len(), 12);
        let id = uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_is_lexical() {
        let base = Path::new("/home/me");
        assert_eq!(resolve_lexical(base, Path::new("Notes/")), PathBuf::from("/home/me/Notes"));
        assert_eq!(resolve_lexical(base, Path::new("../x/./y//z")), PathBuf::from("/home/x/y/z"));
        assert_eq!(resolve_lexical(base, Path::new("/a/../../b")), PathBuf::from("/b"));
        assert_eq!(resolve_lexical(base, Path::new("")), PathBuf::from("/home/me"));
        assert_eq!(resolve_lexical(Path::new("/"), Path::new("..")), PathBuf::from("/"));
    }
}
