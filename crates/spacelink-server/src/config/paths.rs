//! The config directory and the files in it (accounts.md §1.1).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Where the server keeps its files, worked out once at start-up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigPaths {
    /// `~/.spacelink`, or `~/.spacefore` if only that one exists.
    pub directory: PathBuf,
    /// `<directory>/server.json`: the static token.
    pub config_file: PathBuf,
    /// `<directory>/accounts.json`: the default for `--accounts`.
    pub accounts_file: PathBuf,
    /// `<directory>/runtime.json`: written with `--print-ready`. It stays beside
    /// the default accounts file even when `--accounts` points elsewhere.
    pub runtime_file: PathBuf,
    /// `<directory>/meaning`: the language model for search by meaning, one for
    /// all of SpaceLink on this PC, wherever its accounts are.
    pub meaning_dir: PathBuf,
}

impl ConfigPaths {
    /// The paths under `home`: `.spacelink` if it exists (any type, links
    /// followed), else `.spacefore` if that exists, else `.spacelink`.
    pub fn under(home: &Path) -> Self {
        let current = home.join(".spacelink");
        let previous = home.join(".spacefore");
        // The folder before the app was renamed is used only while it is the
        // only one there: a server that quietly started against a fresh folder
        // would mint a new token and find no accounts, and every paired device
        // would be turned away with nothing said. Once `.spacelink` exists it
        // wins, so nothing is ever read from two places at once.
        let directory = if exists(&current) || !exists(&previous) { current } else { previous };
        ConfigPaths {
            config_file: directory.join("server.json"),
            accounts_file: directory.join("accounts.json"),
            runtime_file: directory.join("runtime.json"),
            meaning_dir: directory.join("meaning"),
            directory,
        }
    }

    /// The paths under [`home_dir`]. Call once; the answer must not change while
    /// the process runs.
    pub fn detect() -> Self {
        // Node's `os.homedir()` throws when there is no home at all; an empty
        // home here puts the folder in the working directory, which is what
        // Node does with an empty `$HOME`.
        ConfigPaths::under(&home_dir().unwrap_or_default())
    }
}

/// `existsSync`: whether `stat` succeeds, links followed, so a broken link does
/// not exist.
fn exists(path: &Path) -> bool {
    std::fs::metadata(path).is_ok()
}

/// The home directory as Node's `os.homedir()` finds it: `$HOME` first on Unix,
/// `%USERPROFILE%` first on Windows, then the system's answer. The black-box
/// harness relies on those variables to give every server a scratch home.
pub fn home_dir() -> Option<PathBuf> {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    home_from(std::env::var_os(variable), system_home)
}

/// libuv's rule: the variable wins whenever it is set, even to the empty
/// string; only an unset one falls back to the system.
fn home_from(variable: Option<OsString>, system: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    match variable {
        Some(value) => Some(PathBuf::from(value)),
        None => system(),
    }
}

/// The system's own answer: the password database on Unix, the user profile
/// folder on Windows. `std::env::home_dir` asks exactly those once the
/// variable above is out of the way.
#[allow(deprecated)]
fn system_home() -> Option<PathBuf> {
    std::env::home_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_the_current_folder() {
        let home = tempfile::tempdir().unwrap();
        // Neither exists: the current name, so a fresh install starts there.
        let paths = ConfigPaths::under(home.path());
        assert_eq!(paths.directory, home.path().join(".spacelink"));
        assert_eq!(paths.config_file, home.path().join(".spacelink").join("server.json"));
        assert_eq!(paths.accounts_file, home.path().join(".spacelink").join("accounts.json"));
        assert_eq!(paths.runtime_file, home.path().join(".spacelink").join("runtime.json"));
        assert_eq!(paths.meaning_dir, home.path().join(".spacelink").join("meaning"));

        // Only the old one exists: it is used, so nothing is stranded by the rename.
        std::fs::create_dir(home.path().join(".spacefore")).unwrap();
        assert_eq!(ConfigPaths::under(home.path()).directory, home.path().join(".spacefore"));

        // Both exist: the current one wins.
        std::fs::create_dir(home.path().join(".spacelink")).unwrap();
        assert_eq!(ConfigPaths::under(home.path()).directory, home.path().join(".spacelink"));
    }

    #[test]
    fn any_type_counts_as_there() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir(home.path().join(".spacefore")).unwrap();
        std::fs::write(home.path().join(".spacelink"), "not a folder").unwrap();
        assert_eq!(ConfigPaths::under(home.path()).directory, home.path().join(".spacelink"));
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_link_is_not_there() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir(home.path().join(".spacefore")).unwrap();
        std::os::unix::fs::symlink(home.path().join("nowhere"), home.path().join(".spacelink")).unwrap();
        assert_eq!(ConfigPaths::under(home.path()).directory, home.path().join(".spacefore"));
    }

    #[test]
    fn the_variable_wins_when_set() {
        let system = || Some(PathBuf::from("/from/the/system"));
        assert_eq!(home_from(Some("/scratch/home".into()), system), Some(PathBuf::from("/scratch/home")));
        assert_eq!(home_from(Some("".into()), system), Some(PathBuf::new()));
        assert_eq!(home_from(None, system), Some(PathBuf::from("/from/the/system")));
        assert_eq!(home_from(None, || None), None);
    }
}
