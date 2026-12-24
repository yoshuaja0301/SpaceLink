//! The names in a path, as the app takes them from it.

const SLASHES: [char; 2] = ['/', '\\'];

/// `a/b/note.md` -> `note.md`
pub(crate) fn base_name(path: &str) -> &str {
    let path = path.trim_end_matches(SLASHES);
    path.rfind(SLASHES).map_or(path, |cut| &path[cut + 1..])
}

/// `a/b/note.md` -> `a/b`, `note.md` -> ``
pub(crate) fn dir_name(path: &str) -> String {
    let path = path.trim_end_matches(SLASHES);
    path.rfind(SLASHES).map_or(String::new(), |cut| path[..cut].replace('\\', "/"))
}

/// Where the point of the extension is. One at the start or the end makes none.
fn point(name: &str) -> Option<usize> {
    name.rfind('.').filter(|at| *at > 0 && *at < name.len() - 1)
}

/// In small letters and without the point; empty when there is none.
pub(crate) fn extension(path: &str) -> String {
    let name = base_name(path);
    point(name).map_or(String::new(), |at| name[at + 1..].to_lowercase())
}

/// `a/b/note.md` -> `note`
pub(crate) fn stem(path: &str) -> &str {
    let name = base_name(path);
    point(name).map_or(name, |at| &name[..at])
}

/// What a file is called everywhere: a note goes without its `.md`.
pub(crate) fn display_name(path: &str) -> &str {
    if extension(path) == "md" { stem(path) } else { base_name(path) }
}

/// Whether a path is inside a folder, at any depth.
pub(crate) fn in_folder(path: &str, folder: &str) -> bool {
    folder.is_empty() || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_a_path_apart() {
        for (path, folder, name, stem_, ext, shown) in [
            ("a/b/note.md", "a/b", "note.md", "note", "md", "note"),
            ("Note.MD", "", "Note.MD", "Note", "md", "Note"),
            ("a/v1.2 plan.pdf", "a", "v1.2 plan.pdf", "v1.2 plan", "pdf", "v1.2 plan.pdf"),
            (".gitignore", "", ".gitignore", ".gitignore", "", ".gitignore"),
            ("a/ends.", "a", "ends.", "ends.", "", "ends."),
            ("", "", "", "", "", ""),
        ] {
            assert_eq!(
                (dir_name(path).as_str(), base_name(path), stem(path), extension(path).as_str(), display_name(path)),
                (folder, name, stem_, ext, shown)
            );
        }
        assert!(in_folder("Work/a.md", "Work") && in_folder("a.md", ""));
        assert!(!in_folder("Workshop/a.md", "Work") && !in_folder("Work", "Work"));
    }
}
