//! The config directory and the files in it (accounts.md §1.1).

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
}

impl ConfigPaths {
    /// The paths under `home`: `.spacelink` if it exists (any type, links
    /// followed), else `.spacefore` if that exists, else `.spacelink`.
    pub fn under(home: &Path) -> Self {
        let _ = home;
        todo!("cli: accounts.md §1.1")
    }

    /// The paths under [`home_dir`]. Call once; the answer must not change while
    /// the process runs.
    pub fn detect() -> Self {
        todo!("cli: accounts.md §1.1")
    }
}

/// The home directory as Node's `os.homedir()` finds it: `$HOME` first on Unix,
/// `%USERPROFILE%` first on Windows, then the system's answer. The black-box
/// harness relies on those variables to give every server a scratch home.
pub fn home_dir() -> Option<PathBuf> {
    todo!("cli: accounts.md §1.1")
}
