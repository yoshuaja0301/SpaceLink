//! What a base knows of the files, and what it asks of whoever holds them.

use chrono::{DateTime, FixedOffset};

use crate::dates::Zone;
use crate::value::Value;

/// What a base knows of one file.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub path: String,
    pub size: u64,
    /// Milliseconds since 1970.
    pub mtime: i64,
    /// From the property `created`: no vault knows when a file was made.
    pub ctime: Option<i64>,
    pub tags: Vec<String>,
    /// Where they lead, or the target as written when that is nowhere.
    /// A file that whoever asks may not read is nowhere: its path stays unsaid.
    pub links: Vec<String>,
    pub embeds: Vec<String>,
    /// As the app's own reader of properties gives them, which knows less than YAML
    /// does: a date or a link in them is still a text.
    pub properties: Value,
}

/// The files a base is worked out over.
pub trait Vault {
    /// Only those that may be read: nothing else can come into a table.
    fn files(&self) -> &[Facts];
    /// The file a link names, by its place in `files`.
    fn resolve(&self, target: &str, from: &str) -> Option<usize>;
    /// Those that link to a file, by their places in `files`.
    fn backlinks(&self, file: usize) -> Vec<usize>;
}

/// What is different each time a view is worked out.
pub struct Moment<'a> {
    pub now: DateTime<FixedOffset>,
    pub zone: Zone,
    /// From 0 to below 1, for `random()`.
    pub random: &'a dyn Fn() -> f64,
    /// Asked again and again. Yes once the time is over (see `longest`), or when nobody waits for the answer any more.
    pub stop: &'a dyn Fn() -> bool,
}
