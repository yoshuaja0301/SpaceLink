//! The files of the language model: which they are, whether they are there, and
//! whether they are the right ones. There is no other setting: being on is having
//! the files.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::words::{Damaged, Model, TABLE, TOKENIZER};

/// Another list of files, for tests. The addresses in it may be on this PC.
const FOR_TESTS: &str = "SPACELINK_MEANING_MANIFEST";

const BUILT_IN: &str = r#"{
  "id": "blink-multilingual-64M-int8",
  "licence": "MIT",
  "from": "huggingface.co",
  "files": [
    { "name": "model.safetensors", "bytes": 64000088,
      "sha256": "728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d",
      "url": "https://huggingface.co/minishlab/blink-multilingual-64M-int8/resolve/6221f95907a4522e78e9e7663ec65bf86edcffa7/model.safetensors" },
    { "name": "tokenizer.json", "bytes": 11647800,
      "sha256": "ef35c27d219591f17dede1e0c14f4c5b9ccf5240faad4b1bb24bcbf51470b97d",
      "url": "https://huggingface.co/minishlab/blink-multilingual-64M-int8/resolve/6221f95907a4522e78e9e7663ec65bf86edcffa7/tokenizer.json" }
  ]
}"#;

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    /// Also the name of its folder.
    pub id: String,
    pub licence: String,
    /// Who it is fetched from, for people to read.
    pub from: String,
    pub files: Vec<ModelFile>,
    /// Whether an address may be on this PC, without encryption.
    #[serde(skip)]
    pub loopback: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModelFile {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
    pub url: String,
}

impl Manifest {
    /// What this server is to use. The reason when that cannot be told, which
    /// only happens in tests.
    pub fn current() -> Result<Manifest, String> {
        match std::env::var_os(FOR_TESTS).filter(|path| !path.is_empty()) {
            None => Ok(Manifest::built_in()),
            Some(path) => {
                let text = fs::read_to_string(path).map_err(|error| error.to_string())?;
                Manifest::read(&text).map(|manifest| Manifest { loopback: true, ..manifest })
            }
        }
    }

    pub fn built_in() -> Manifest {
        Manifest::read(BUILT_IN).expect("the list above is one")
    }

    pub(super) fn read(text: &str) -> Result<Manifest, String> {
        let manifest: Manifest = serde_json::from_str(text).map_err(|error| error.to_string())?;
        // Each names a folder or a file here, so none may lead elsewhere.
        let letter = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        let plain = |name: &str| {
            name.bytes().next().is_some_and(letter) && name.bytes().all(|b| letter(b) || matches!(b, b'.' | b'-'))
        };
        let has = |name| manifest.files.iter().any(|file| file.name == name);
        if !plain(&manifest.id) || manifest.files.len() != 2 || !has(TABLE) || !has(TOKENIZER) {
            return Err("it does not name a model and its two files".to_string());
        }
        Ok(manifest)
    }

    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

/// What the files looked like. As long as they look the same they are the same,
/// so they are not read again for every request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen(Vec<(u64, Option<SystemTime>, u64)>);

/// `None` unless all of them are there.
pub fn see(folder: &Path, manifest: &Manifest) -> Option<Seen> {
    let look = |file: &ModelFile| {
        let path = folder.join(&file.name);
        let meta = fs::metadata(&path).ok().filter(|meta| meta.is_file())?;
        let (_, inode) = crate::feed::file_id(&path, &meta, true);
        Some((meta.len(), meta.modified().ok(), inode))
    };
    manifest.files.iter().map(look).collect::<Option<_>>().map(Seen)
}

/// Opens the model, once its files have proved to be the right ones.
pub fn open(folder: &Path, manifest: &Manifest) -> Result<Model, Damaged> {
    // The sizes first, which cost nothing: somebody may just be copying them here.
    for file in &manifest.files {
        if fs::metadata(folder.join(&file.name))?.len() != file.bytes {
            return Err(Damaged::new(format!("{} has another size", file.name)));
        }
    }
    let mut tokenizer = Vec::new();
    let mut table = None;
    for file in &manifest.files {
        let mut open = File::open(folder.join(&file.name))?;
        let right = if file.name == TOKENIZER {
            // One byte more than it has tells of a longer one.
            open.take(file.bytes + 1).read_to_end(&mut tokenizer)?;
            tokenizer.len() as u64 == file.bytes && hex::encode(Sha256::digest(&tokenizer)) == file.sha256
        } else {
            let right = is_right(&mut open, file)?;
            table = Some(open);
            right
        };
        if !right {
            return Err(Damaged::new(format!("{} is not the right one", file.name)));
        }
    }
    let table = table.ok_or_else(|| Damaged::new("its table is missing"))?;
    Model::read(&tokenizer, table)
}

/// Whether what `from` holds is `file`, to the last bit.
pub fn is_right(from: &mut File, file: &ModelFile) -> io::Result<bool> {
    if from.metadata()?.len() != file.bytes {
        return Ok(false);
    }
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; 256 * 1024];
    loop {
        match from.read(&mut chunk)? {
            0 => return Ok(hex::encode(hasher.finalize()) == file.sha256),
            n => hasher.update(&chunk[..n]),
        }
    }
}

/// Deletes the model. Under another name first, so that it is never half there:
/// Windows moves no folder in which some program has a file open.
pub fn delete(folder: &Path) -> io::Result<()> {
    let mut deleted = folder.as_os_str().to_owned();
    deleted.push(".deleted");
    let deleted = PathBuf::from(deleted);
    // From a time it was not finished.
    remove(&deleted);
    match fs::rename(folder, &deleted) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    }
    // It is off by now. What cannot be deleted is tried again the next time.
    remove(&deleted);
    Ok(())
}

/// Deletes a folder, or whatever else has its name.
fn remove(path: &Path) {
    if fs::remove_dir_all(path).is_err() {
        let _ = fs::remove_file(path);
    }
}
