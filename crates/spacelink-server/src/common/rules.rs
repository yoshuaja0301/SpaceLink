//! Which names belong to a vault (vault.md §2.3). One predicate, used by the
//! listing, path validation and both watchers, so that what a device can list,
//! address and be told about is always the same set of files.

/// The prefix of the server's own temp files during an atomic save. Its leading
/// dot makes it hidden, so a temp file is never listed, announced or addressable.
pub const TEMP_PREFIX: &str = ".spacelink-tmp-";

/// Names never synced at any depth (vaultStore.mjs:23-31), folded as
/// [`fold_name`] folds them, and compared with the folded name.
const SKIPPED_NAMES: [&str; 7] =
    [".git", ".obsidian", ".spacelink", ".spacefore", "node_modules", ".trash", ".ds_store"];

/// Names skipped only directly under the vault's root (vaultStore.mjs:46), folded.
/// One level down they are ordinary note folders (`Reading/Library`).
const SKIPPED_TOP_LEVEL: [&str; 2] = ["library", "applications"];

/// macOS packages that look like folders, skipped by extension, compared with
/// the folded name (vaultStore.mjs:55-56).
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
/// Every rule ignores letter case. APFS and NTFS treat `library` and `Library`
/// as one folder, so an exact comparison let `library/LaunchAgents` through on a
/// Mac whose vault is the home folder, and `Node_Modules/` past the folder rule.
/// On a case-sensitive disk it only refuses spellings nobody syncs.
pub fn is_skipped(name: &str, top_level: bool) -> bool {
    let folded = fold_name(name);
    let folded = folded.as_str();
    if SKIPPED_NAMES.contains(&folded) || (top_level && SKIPPED_TOP_LEVEL.contains(&folded)) {
        return true;
    }
    SKIPPED_EXTENSIONS.iter().any(|ext| {
        folded.len() > ext.len()
            && folded.ends_with(ext)
            && folded.as_bytes()[folded.len() - ext.len() - 1] == b'.'
    })
}

/// `foldName`: a name as a case-insensitive disk compares it, near enough for
/// the skip rules. Every letter in lower case, and a letter whose upper case is
/// plain ASCII taken as that letter (`ſ` is `s` and `ı` is `i`, as NTFS sees
/// them). The Node server folds the same way, so both skip the same names.
pub fn fold_name(name: &str) -> String {
    let mut folded = String::with_capacity(name.len());
    for c in name.chars() {
        let mut upper = c.to_uppercase();
        match (upper.next(), upper.next()) {
            (Some(single), None) if single.is_ascii() => folded.push(single.to_ascii_lowercase()),
            _ => folded.extend(c.to_lowercase()),
        }
    }
    folded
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
        // Letter case never matters, nor do letters that fold onto ASCII.
        assert!(is_skipped("library", true));
        assert!(is_skipped("APPLICATIONS", true));
        assert!(is_skipped("lıbrary", true));
        assert!(!is_skipped("library", false));
        assert!(is_skipped("Node_Modules", false));
        assert!(is_skipped("node_moduleſ", false));
        assert!(is_skipped(".ds_store", false));
        assert!(is_skipped(".Git", false));
        assert!(is_skipped("Jazz.Band", false));
        assert!(!is_skipped("Librarys", true));
        assert_eq!(fold_name("ẞtraße İx"), "ßtraße i\u{307}x");
        assert!(is_skipped("Photos Library.photoslibrary", false));
        assert!(is_skipped("x.BAND", false));
        assert!(is_skipped(".band", false));
        assert!(!is_skipped("band", false));
        assert!(!is_skipped("Notes.md", true));
        assert!(is_hidden(".spacelink-tmp-1234"));
    }
}
