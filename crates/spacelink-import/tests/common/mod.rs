//! A notes folder in memory, and folders to bring in.

#![allow(dead_code)]

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use spacelink_import::{Ended, Import, NotPut, Put, Refusal, Target};

pub const DATE: &str = "2026-12-24";
pub const INTO: &str = "Imported/Obsidian 2026-12-24";

/// Does what the server does: writes only where nothing is.
#[derive(Default)]
pub struct Memory {
    pub files: RefCell<BTreeMap<String, Vec<u8>>>,
    /// Told of each write before it is done, and may answer in the server's place.
    pub before: RefCell<Option<Before>>,
    pub writes: Cell<usize>,
}

pub type Before = Box<dyn FnMut(&Memory, usize, &str) -> Option<NotPut>>;

impl Memory {
    pub fn with(files: &[(&str, &str)]) -> Memory {
        let memory = Memory::default();
        files.iter().for_each(|(path, text)| memory.set(path, text));
        memory
    }

    pub fn set(&self, path: &str, text: &str) {
        self.files.borrow_mut().insert(path.into(), text.into());
    }

    pub fn text(&self, path: &str) -> String {
        let files = self.files.borrow();
        let bytes = files.get(path).unwrap_or_else(|| panic!("{path} is not in {:?}", files.keys()));
        String::from_utf8_lossy(bytes).into_owned()
    }

    pub fn all(&self) -> BTreeMap<String, Vec<u8>> {
        self.files.borrow().clone()
    }
}

fn version(bytes: &[u8]) -> String {
    format!(
        "{}-{}",
        bytes.len(),
        bytes.iter().fold(7_u64, |sum, byte| sum.wrapping_mul(31).wrapping_add((*byte).into()))
    )
}

impl Target for Memory {
    fn files(&self) -> Result<Vec<String>, String> {
        Ok(self.files.borrow().keys().cloned().collect())
    }

    fn notes(&self, each: &mut dyn FnMut(&str, &str)) -> Result<(), String> {
        let files = self.files.borrow();
        for (path, bytes) in files.iter().filter(|(path, _)| path.to_lowercase().ends_with(".md")) {
            each(path, &String::from_utf8_lossy(bytes));
        }
        Ok(())
    }

    fn read(&self, path: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(self.files.borrow().get(path).cloned())
    }

    fn put(&self, path: &str, bytes: &[u8]) -> Result<Put, NotPut> {
        self.writes.set(self.writes.get() + 1);
        let before = self.before.borrow_mut().take();
        if let Some(mut before) = before {
            let answer = before(self, self.writes.get(), path);
            *self.before.borrow_mut() = Some(before);
            if let Some(refusal) = answer {
                return Err(refusal);
            }
        }
        let mut files = self.files.borrow_mut();
        // As on a disk that does not know capitals.
        if let Some((_, there)) = files.iter().find(|(known, _)| known.to_lowercase() == path.to_lowercase()) {
            return if there == bytes { Ok(Put { version: version(bytes), new: false }) } else { Err(NotPut::Taken) };
        }
        files.insert(path.into(), bytes.into());
        Ok(Put { version: version(bytes), new: true })
    }

    fn renew(&self, path: &str, known: &str, bytes: &[u8]) -> Result<Put, NotPut> {
        let mut files = self.files.borrow_mut();
        match files.get_mut(path) {
            Some(there) if version(there) == known => {
                *there = bytes.into();
                Ok(Put { version: version(bytes), new: true })
            }
            _ => Err(NotPut::Taken),
        }
    }
}

pub fn fill(folder: &Path, files: &[(&str, &[u8])]) {
    for (path, bytes) in files {
        let path = folder.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
}

/// A folder made of `files`, with the settings of Obsidian in it.
pub fn vault(files: &[(&str, &[u8])]) -> tempfile::TempDir {
    let folder = tempfile::Builder::new().prefix("Vault").tempdir().unwrap();
    fill(folder.path(), files);
    fill(folder.path(), &[(".obsidian/app.json", b"{}")]);
    folder
}

pub fn look(folder: &Path, target: &Memory) -> Result<Import, Refusal> {
    Import::look(folder, Path::new("/no/notes/here"), target, None, DATE, &|| false)
}

pub fn bring_in(folder: &Path, target: &Memory) -> Ended {
    look(folder, target).unwrap().bring_in(target, &|_, _| {}, &|| false).unwrap()
}
