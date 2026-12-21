//! Which names belong to a vault (vault.md §2.3). One predicate, used by the
//! listing, path validation and both watchers, so that what a device can list,
//! address and be told about is always the same set of files.

/// The prefix of the server's own temp files during an atomic save. Its leading
/// dot makes it hidden, so a temp file is never listed, announced or addressable.
pub const TEMP_PREFIX: &str = ".spacelink-tmp-";

/// Names never synced at any depth, compared exactly (vaultStore.mjs:23-31).
const SKIPPED_NAMES: [&str; 7] =
    [".git", ".obsidian", ".spacelink", ".spacefore", "node_modules", ".trash", ".DS_Store"];

/// Names skipped only directly under the vault's root (vaultStore.mjs:46). One
/// level down they are ordinary note folders (`Reading/Library`).
const SKIPPED_TOP_LEVEL: [&str; 2] = ["Library", "Applications"];

/// macOS packages that look like folders, skipped by extension, ignoring ASCII
/// case (vaultStore.mjs:55-56).
const SKIPPED_EXTENSIONS: [&str; 11] = [
    "photoslibrary",
    "photolibrary",
    "aplibrary",
    "migratedaplibrary",
    "musiclibrary",
    "tvlibrary",
    "imovielibrary",
    "theater",
    "fcpbundle",
    "logicx",
    "band",
];

/// `isSkippedDirectory(name, topLevel)`: whether a file or folder of this name is
/// left out of the vault. Despite Node's name it applies to files too.
///
/// The extension test is ASCII case-insensitive, as the JavaScript regex `/i`
/// without the `u` flag is for these ASCII patterns.
pub fn is_skipped(name: &str, top_level: bool) -> bool {
    if SKIPPED_NAMES.contains(&name) || (top_level && SKIPPED_TOP_LEVEL.contains(&name)) {
        return true;
    }
    let bytes = name.as_bytes();
    SKIPPED_EXTENSIONS.iter().any(|ext| {
        let ext = ext.as_bytes();
        bytes.len() > ext.len()
            && bytes[bytes.len() - ext.len() - 1] == b'.'
            && bytes[bytes.len() - ext.len()..].eq_ignore_ascii_case(ext)
    })
}

/// Hidden names (a leading dot) are never part of the vault either.
pub fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skip_rules() {
        assert!(is_skipped("node_modules", false));
        assert!(is_skipped(".DS_Store", false));
        assert!(is_skipped("Library", true));
        assert!(!is_skipped("Library", false));
        assert!(!is_skipped("library", true));
        assert!(is_skipped("Photos Library.photoslibrary", false));
        assert!(is_skipped("x.BAND", false));
        assert!(is_skipped(".band", false));
        assert!(!is_skipped("band", false));
        assert!(!is_skipped("Notes.md", true));
        assert!(is_hidden(".spacelink-tmp-1234"));
    }
}
