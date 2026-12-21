//! The vault on disk: path rules, listing and hashing, reads, conditional writes
//! and deletes, renames, per-file serialisation. The Rust form of
//! `server/vaultStore.mjs`.
//!
//! Owner: **vault**. Spec: docs/rust-port/vault.md (all of it).
//!
//! Threading: every method that touches the disk is `async` and does its file
//! work on a blocking thread (`tokio::task::spawn_blocking` with `std::fs`, or
//! `tokio::fs`). Writes, removes and renames hold the per-file locks of §10 for
//! the whole check-and-change, across that blocking work. `resolve_on_disk`
//! runs outside the locks, as in Node.
//!
//! The names rules (`is_skipped`, `is_hidden`, `TEMP_PREFIX`) are in
//! [`crate::common::rules`], shared with the feed's watchers.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use bytes::Bytes;
use serde::Serialize;

use crate::common::VaultError;

/// Called with `(relative path, new hash)` just before a change lands on disk:
/// after a write's temp file is written and before its rename, before a
/// remove's `rm` (hash `""`), and before a rename's move (`from` with `""`, then
/// `to` with the source's hash). The feed's echo filter is the only hook
/// (feed.md §4.2). It must be quick and must not block on anything async: it is
/// called on whatever thread does the file work.
pub type BeforeChange = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// A path that passed validation (vault.md §2.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedPath {
    /// The canonical relative path, `/`-separated: what responses and events carry.
    pub relative: String,
    /// The lexical absolute path under the root.
    pub absolute: PathBuf,
}

/// One file of the listing (vault.md §3.1). Serialises as
/// `{"path","size","mtime","hash","isMarkdown"}`, in that order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VaultEntry {
    pub path: String,
    pub size: u64,
    /// `Math.round(mtimeMs)`.
    pub mtime: i64,
    /// The content hash for Markdown; `sha256("<size>:<mtime>")` for anything else (§3.4).
    pub hash: String,
    #[serde(rename = "isMarkdown")]
    pub is_markdown: bool,
}

/// A file read through one handle (`readWithStats`): bytes, hash and mtime all
/// describe the same inode (vault.md §0, §5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileContents {
    pub relative: String,
    pub body: Bytes,
    pub hash: String,
    pub mtime: i64,
}

/// What `write` did (vault.md §6.2). `changed` is false for a same-content save,
/// which is answered 200 and not broadcast.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteOutcome {
    pub path: String,
    pub hash: String,
    pub mtime: i64,
    pub changed: bool,
}

/// What `remove` did (vault.md §8).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveOutcome {
    pub path: String,
}

/// What `rename` did (vault.md §9.2). `hash` is the moved file's hash (or `""`);
/// the route answers and announces only `from` and `to`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenameOutcome {
    pub hash: String,
    pub from: String,
    pub to: String,
}

/// One note of the bundle, read fresh (vault.md §4.2). `mtime` and `hash`
/// describe the bytes just read; `text` is them decoded as lossy UTF-8.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BundleNote {
    pub path: String,
    pub mtime: i64,
    pub hash: String,
    pub text: String,
}

/// One vault folder's files. One store per folder, owned by that folder's
/// [`crate::feed::VaultContext`]. `Send + Sync`; share it by reference.
pub struct VaultStore {
    root: PathBuf,
    before_change: Option<BeforeChange>,
}

impl VaultStore {
    /// A store for `root`, which must already be absolute and lexically resolved.
    /// Nothing is touched on disk.
    pub fn new(root: PathBuf, before_change: Option<BeforeChange>) -> Self {
        // The implementer adds the hash cache, the cached real root and the lock
        // table (vault.md §2.4, §3.5, §10) to this struct.
        VaultStore { root, before_change }
    }

    /// The root as given (lexical, not the realpath).
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `ensureRoot`: `mkdir -p` the root. Called once at start-up; an error stops
    /// the server (cli.md §6 step 8).
    pub async fn ensure_root(&self) -> io::Result<()> {
        todo!("vault: mkdir -p the root (cli.md §6 step 8)")
    }

    /// `resolvePath`: validation only, never the disk (vault.md §2.1). Windows
    /// refusals of §13 item 3 included.
    pub fn resolve_path(&self, input: &str) -> Result<ResolvedPath, VaultError> {
        let _ = (input, &self.before_change);
        todo!("vault: vault.md §2.1")
    }

    /// `resolveOnDisk`: [`Self::resolve_path`], then the link check (vault.md
    /// §2.2, with the component walk of §13 item 2).
    pub async fn resolve_on_disk(&self, input: &str) -> Result<ResolvedPath, VaultError> {
        let _ = input;
        todo!("vault: vault.md §2.2")
    }

    /// `realRootPath`: the root's realpath, cached on success only (vault.md §2.4).
    /// 503 when the root is missing or not a folder. `GET /api/vault` calls it.
    pub async fn real_root(&self) -> Result<PathBuf, VaultError> {
        todo!("vault: vault.md §2.4")
    }

    /// `list`: every synced file, hashed (vault.md §3). 503 when the root cannot
    /// be read.
    pub async fn list(&self) -> Result<Vec<VaultEntry>, VaultError> {
        todo!("vault: vault.md §3")
    }

    /// `read`: `GET /api/file` (vault.md §5). Updates the hash cache.
    pub async fn read(&self, input: &str) -> Result<FileContents, VaultError> {
        let _ = input;
        todo!("vault: vault.md §5")
    }

    /// One note for the bundle (vault.md §4.2): `entry` comes from the listing the
    /// bundle was started with. `None` when the note cannot be read now (it is
    /// then left out silently). Updates the hash cache.
    pub async fn read_bundle_note(&self, entry: &VaultEntry) -> Option<BundleNote> {
        let _ = entry;
        todo!("vault: vault.md §4.2")
    }

    /// `write`: `PUT /api/file` (vault.md §6). `expected` is the `If-Match` value
    /// after `ifMatchOf` (one quote stripped from each end), or `None` when the
    /// header was absent.
    pub async fn write(&self, input: &str, body: Bytes, expected: Option<&str>) -> Result<WriteOutcome, VaultError> {
        let _ = (input, body, expected);
        todo!("vault: vault.md §6")
    }

    /// `remove`: `DELETE /api/file` (vault.md §8), with the same `expected` as
    /// [`Self::write`].
    pub async fn remove(&self, input: &str, expected: Option<&str>) -> Result<RemoveOutcome, VaultError> {
        let _ = (input, expected);
        todo!("vault: vault.md §8")
    }

    /// `rename`: `POST /api/rename` (vault.md §9). `from` and `to` are already
    /// coerced to strings by the route.
    pub async fn rename(&self, from: &str, to: &str) -> Result<RenameOutcome, VaultError> {
        let _ = (from, to);
        todo!("vault: vault.md §9")
    }
}

/// The name a vault goes by: the last segment of its resolved root, or `vault`
/// when there is none (`basename(root) || 'vault'`). `GET /api/vault` and
/// `GET /api/auth/me` answer with it.
pub fn vault_name(root: &Path) -> String {
    match root.file_name() {
        Some(name) if !name.is_empty() => name.to_string_lossy().into_owned(),
        _ => "vault".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_vault_is_named_after_its_folder() {
        assert_eq!(vault_name(Path::new("/home/me/Notes")), "Notes");
        assert_eq!(vault_name(Path::new("/")), "vault");
    }

    #[test]
    fn entries_serialise_in_node_key_order() {
        let entry = VaultEntry { path: "a.md".into(), size: 7, mtime: 1, hash: "h".into(), is_markdown: true };
        assert_eq!(
            serde_json::to_string(&entry).unwrap(),
            r#"{"path":"a.md","size":7,"mtime":1,"hash":"h","isMarkdown":true}"#
        );
    }
}
