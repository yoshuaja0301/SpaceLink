//! The static access token: `server.json`, generation, comparison, and the
//! permission tightening shared with the accounts file (accounts.md §2).

use std::io;
use std::path::{Path, PathBuf};

use subtle::ConstantTimeEq;

use super::ConfigPaths;

/// The token the server will use, and where it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredToken {
    pub token: String,
    /// Whether it was minted this run (the banner then says so).
    pub created: bool,
    /// `server.json`, which the banner names.
    pub file: PathBuf,
}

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
    let _ = paths;
    todo!("cli: accounts.md §2.3")
}

/// `tightenMode(file)` (accounts.md §2.5): if the file's mode grants anything to
/// group or others, chmod it to exactly 0600. Follows links; an error is the
/// caller's to judge. Does nothing on Windows. A chmod, never a rewrite.
pub fn tighten_mode(file: &Path) -> io::Result<()> {
    let _ = file;
    todo!("cli: accounts.md §2.5")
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
    }
}
