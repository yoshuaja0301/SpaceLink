//! Brings the notes of another app into SpaceLink.
//!
//! The folder they come from is only read. They are copied into a new folder, each
//! file only where there is none, so nothing that is here is written over, changed
//! or deleted, whatever happens on the way. Their links are followed before and
//! after, and spelled anew where they would lead to something else; what cannot come
//! or cannot be told is named in `Import report.md`.
//!
//! This crate opens no connection and knows no server: it asks a [`Target`], which
//! the desktop app gives it. What is known of Obsidian is in `obsidian.rs`; the place
//! for another app is beside it.

mod base;
mod blocks;
mod canvas;
mod copy;
mod front;
mod links;
mod names;
mod obsidian;
mod plan;
mod report;
pub mod resolve;
mod scan;
mod text;

use std::path::Path;

pub use obsidian::Vault;
pub use report::{Ended, plain};

/// Why nothing was done, in a sentence for the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal(pub String);

impl Refusal {
    pub(crate) fn stopped() -> Refusal {
        Refusal("Stopped. Nothing was copied.".into())
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Why a file was not written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotPut {
    /// Something else is there.
    Taken,
    /// This one is not taken, for a reason that says nothing of the others.
    Refused(String),
    /// None can be written any more: the server is gone, the disk is full, or the
    /// notes folder is another one.
    Over(String),
}

/// Today on this PC, as the name of the new folder has it.
pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// The notes folder, as the person at this PC reaches it.
pub trait Target {
    /// The path of every file, whatever it is.
    fn files(&self) -> Result<Vec<String>, String>;
    /// Every note with its text, one after the other.
    fn notes(&self, each: &mut dyn FnMut(&str, &str)) -> Result<(), String>;
    /// What a file holds; `None` when it is not there.
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>, String>;
    /// Writes a file where there is none, and never over one.
    fn put(&self, path: &str, bytes: &[u8]) -> Result<Put, NotPut>;
    /// Writes a file anew that this very import wrote, if it is still as `version`.
    fn renew(&self, path: &str, version: &str, bytes: &[u8]) -> Result<Put, NotPut>;
}

/// A file that is there now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Put {
    /// The server's word for what it holds.
    pub version: String,
    /// `false` when just this was there already.
    pub new: bool,
}

/// What was found, for the person to decide on.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Counts {
    pub notes: usize,
    pub canvases: usize,
    pub bases: usize,
    /// Pictures and other files.
    pub others: usize,
    pub bytes: u64,
    /// Whether Obsidian has its settings there.
    pub has_settings: bool,
    /// The Obsidian folder this one is only a part of, by its name.
    pub part_of: Option<String>,
    /// What does not come: files over 32 MB, links in the file system, names with a
    /// dot in front and the like, and what cannot be read.
    pub too_large: usize,
    pub links: usize,
    pub by_name: usize,
    pub unreadable: usize,
    /// Notes with the name of one that is here, and the first such name.
    pub same_names: usize,
    pub same_name: Option<String>,
    /// Files that get another name.
    pub renamed: usize,
    /// Notes with something in them that only Obsidian or a plugin draws.
    pub drawn: usize,
}

impl Counts {
    /// All that come.
    pub fn files(&self) -> usize {
        self.notes + self.canvases + self.bases + self.others
    }
}

/// A folder that was looked through, and what would come of it.
pub struct Import {
    plan: plan::Plan,
    /// The name of the folder, for the report.
    called: String,
    date: String,
}

impl Import {
    /// Looks through `folder` and changes nothing. `notes` is where the notes are that
    /// `target` writes to, `into` the folder to make (else `Imported/Obsidian <date>`),
    /// `date` today's as `2026-12-24`.
    pub fn look(
        folder: &Path,
        notes: &Path,
        target: &dyn Target,
        into: Option<&str>,
        date: &str,
        stop: &dyn Fn() -> bool,
    ) -> Result<Import, Refusal> {
        let plan = plan::plan(folder, notes, target, into, date, stop)?;
        let called = folder.file_name().map_or_else(|| "/".into(), |name| name.to_string_lossy().into_owned());
        Ok(Import { plan, called, date: date.to_string() })
    }

    pub fn counts(&self) -> &Counts {
        &self.plan.counts
    }

    /// The folder they are copied to.
    pub fn folder(&self) -> &str {
        &self.plan.links.into
    }

    /// Copies them. `progress` is told how many are done, of how many.
    pub fn bring_in(
        self,
        target: &dyn Target,
        progress: &dyn Fn(usize, usize),
        stop: &dyn Fn() -> bool,
    ) -> Result<Ended, Refusal> {
        copy::copy(self.plan, &self.called, &self.date, target, progress, stop)
    }
}
