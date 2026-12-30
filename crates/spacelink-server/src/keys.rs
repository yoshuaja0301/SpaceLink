//! The keys an AI or a person comes in with, and the rules of the AI apps on
//! this PC: `keys.json`, beside the accounts.
//!
//! `{"version":1,"keys":[{id, kind, name, hash, vault, access, createdAt}, …]}`.
//! Only the hash of a key is kept, so it can be shown once and never again. An
//! app has no hash and no folder: it comes in with somebody else's credential,
//! and these are the rules it is held to besides. Beside them stands since when a
//! folder that was hidden may be read (`opened`). A kind or a field this version
//! does not know stays as it is when the file is written, and lets nobody in.
//!
//! What cannot be read is an error and never an empty list: nobody would be held
//! to anything then. `server/keys.mjs` is the same in Node.

use std::borrow::Borrow;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};
use subtle::ConstantTimeEq as _;

use crate::access::{OPENED, Rule, Rules, opened_since, put_opened, with_the_rest};
use crate::accounts::{
    self, FileStamp, errno_name, in_turn, queue_key, replace_private_file, short_text, with_file_lock,
};
use crate::common::js::{parse_json, stringify_pretty};
use crate::common::util::{now_ms, path_text, random_base64url, sha256_hex};
use crate::common::{AccountsError, ActorKind};

/// What every key begins with, so that one is known for what it is in a list of
/// secrets, and a session is never looked for among the keys.
const PREFIX: &str = "slk_";
/// 32 random bytes as base64url.
const SECRET_CHARS: usize = 43;
/// The longest id an app may call itself.
const ID_CHARS: usize = 40;
/// How much of a name is kept.
const NAME_CHARS: usize = 64;
/// The rules of every AI app that has none of its own.
pub const ANY_OTHER_APP: &str = "*";
/// The AI apps SpaceLink can be connected to, as they name themselves.
const APPS: [(&str, &str); 9] = [
    (ANY_OTHER_APP, "Any other AI app"),
    ("claude-code", "Claude Code"),
    ("claude-desktop", "Claude"),
    ("codex", "ChatGPT Codex"),
    ("antigravity", "Gemini Antigravity"),
    ("gemini-cli", "Gemini"),
    ("openclaw", "OpenClaw"),
    ("copilot", "GitHub Copilot"),
    ("cursor", "Cursor"),
];
/// What is said when `--keys ""` leaves nowhere to keep one.
pub const KEYS_OFF: &str = "--keys \"\" turns keys off, so there is nowhere to keep one.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyKind {
    Person,
    Ai,
    /// The rules for the AI app that names itself so. It cannot sign in.
    App,
}

impl KeyKind {
    fn from_word(word: &str) -> Option<KeyKind> {
        Some(match word {
            "person" => KeyKind::Person,
            "ai" => KeyKind::Ai,
            "app" => KeyKind::App,
            _ => return None,
        })
    }

    fn word(self) -> &'static str {
        match self {
            KeyKind::Person => "person",
            KeyKind::Ai => "ai",
            KeyKind::App => "app",
        }
    }

    /// What its rules are read as.
    pub fn actor(self) -> ActorKind {
        if self == KeyKind::Person { ActorKind::Person } else { ActorKind::Ai }
    }
}

/// One entry of the keys file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Key {
    pub id: String,
    pub kind: KeyKind,
    pub name: String,
    /// The folder of notes it opens. An app has none.
    pub vault: Option<PathBuf>,
    /// `None` is a person nobody made rules for. An AI or an app without any may
    /// do nothing.
    pub access: Option<Rules>,
    pub created_at: Option<i64>,
}

impl Key {
    fn read(entry: &Value) -> Option<Key> {
        let text = |name| entry.get(name).and_then(Value::as_str).filter(|text| !text.is_empty());
        let kind = KeyKind::from_word(text("kind")?)?;
        let id = text("id")?.to_string();
        let access = entry.get("access").and_then(Rules::read);
        Some(Key {
            name: text("name")
                .map(|name| short_text(name, NAME_CHARS))
                .filter(|name| !name.is_empty())
                .unwrap_or(id.clone()),
            vault: text("vault").map(PathBuf::from).filter(|_| kind != KeyKind::App),
            access: access.or_else(|| (kind != KeyKind::Person).then(|| Rules::new(Vec::new()))),
            created_at: entry.get("createdAt").and_then(Value::as_i64),
            id,
            kind,
        })
    }

    fn is_app(&self) -> bool {
        self.kind == KeyKind::App
    }
}

/// A key just made. `token` is what is shown this once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewKey {
    pub key: Key,
    pub token: String,
}

/// The file as it is, with what this version does not know.
struct KeysFile {
    top: Map<String, Value>,
    entries: Vec<Value>,
}

impl KeysFile {
    /// Blocking.
    fn load(file: &Path) -> Result<KeysFile, AccountsError> {
        let bytes = match fs::read(file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(KeysFile::empty()),
            Err(error) => {
                // Windows answers a read of a folder with "access denied".
                let is_folder = error.kind() == io::ErrorKind::IsADirectory || file.is_dir();
                return Err(if is_folder {
                    let file = path_text(file);
                    AccountsError::new(format!(
                        "{file} is a folder, not a file. --keys wants the file the keys live in."
                    ))
                } else {
                    unread(file, &error)
                });
            }
        };
        let raw = String::from_utf8_lossy(&bytes);
        let not_valid = || {
            AccountsError::new(format!(
                "{} is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every key.",
                path_text(file)
            ))
        };
        let Ok(Value::Object(mut top)) = parse_json(&raw) else { return Err(not_valid()) };
        // A file cut short by a full disk is empty, and a list may have been
        // called something else by hand. Read as no keys, either would let every
        // app do everything.
        let Some(Value::Array(entries)) = top.get_mut("keys").map(Value::take) else { return Err(not_valid()) };
        Ok(KeysFile { top, entries })
    }

    fn empty() -> KeysFile {
        KeysFile { top: Map::from_iter([("version".to_string(), Value::from(1))]), entries: Vec::new() }
    }

    /// Blocking.
    fn save(self, file: &Path) -> Result<(), AccountsError> {
        let KeysFile { mut top, entries } = self;
        // In its old place, when it had one.
        top.insert("keys".into(), Value::Array(entries));
        replace_private_file(file, &format!("{}\n", stringify_pretty(&Value::Object(top))))
    }

    /// Those this version knows, with their place in the file.
    fn known(&self) -> impl Iterator<Item = (usize, Key)> {
        self.entries.iter().enumerate().filter_map(|(at, entry)| Some((at, Key::read(entry)?)))
    }

    fn set_rules(&mut self, at: usize, access: &[Rule]) -> Result<Key, AccountsError> {
        let key = Key::read(&self.entries[at]).ok_or_else(|| nobody(""))?;
        let entry = &self.entries[at];
        let before = if key.is_app() { rules_of_app(self.known().map(|(_, key)| key), &key.id) } else { key.access };
        let opened = entry.get(OPENED).cloned();
        let key = self.give_rules(at, access, before.as_ref(), opened.as_ref())?;
        // An app written twice by hand would go on being held to the other one, too.
        if key.is_app() {
            for other in self.apps_called(&key.id).into_iter().rev().filter(|other| *other != at) {
                self.entries.remove(other);
            }
        }
        Ok(key)
    }

    /// Replaces what an entry may see and change, which was `before` until now.
    fn give_rules(
        &mut self,
        at: usize,
        access: &[Rule],
        before: Option<&Rules>,
        opened: Option<&Value>,
    ) -> Result<Key, AccountsError> {
        let entry = &mut self.entries[at];
        let (kind, name) = Key::read(entry).map_or((ActorKind::Ai, String::new()), |key| (key.kind.actor(), key.name));
        let access = with_the_rest(access, kind, &name)?;
        entry["access"] = to_json(&access);
        let opened = opened_since(before, opened, Some(&Rules::new(access)), kind, now_ms());
        if let Some(entry) = entry.as_object_mut() {
            put_opened(entry, opened);
        }
        Key::read(entry).ok_or_else(|| nobody(""))
    }

    /// The entry with this id. A key and an app may have the same one; the key is
    /// what lets somebody in.
    fn by_id(&self, id: &str) -> Option<usize> {
        let with_it = |app: bool| self.known().find(|(_, key)| key.id == id && key.is_app() == app);
        with_it(false).or_else(|| with_it(true)).map(|(at, _)| at)
    }

    /// The entry somebody at this machine means who does not say its id. A key
    /// may be called what an app is: then it is the key.
    fn by_name(&self, who: &str, among: impl Fn(&Key) -> bool) -> Result<Option<usize>, AccountsError> {
        let wanted = as_it_reads(who);
        let mut named: Vec<(usize, Key)> =
            self.known().filter(|(_, key)| among(key) && as_it_reads(&key.name) == wanted).collect();
        if named.iter().any(|(_, key)| !key.is_app()) {
            named.retain(|(_, key)| !key.is_app());
        }
        let ids: Vec<&str> = named.iter().map(|(_, key)| key.id.as_str()).collect();
        if ids.len() > 1 {
            let ids = ids.join(", ");
            return Err(AccountsError::new(format!("More than one entry is called \"{who}\". Use its id: {ids}.")));
        }
        Ok(named.first().map(|(at, _)| *at))
    }

    fn key_meant(&self, who: &str) -> Result<usize, AccountsError> {
        let is_key = |at: &usize| Key::read(&self.entries[*at]).is_some_and(|key| !key.is_app());
        match self.by_id(who).filter(is_key) {
            Some(at) => Ok(at),
            None => self.by_name(who, |key| !key.is_app())?.ok_or_else(|| nobody(who)),
        }
    }

    fn take(&mut self, at: usize) -> Result<Key, AccountsError> {
        Key::read(&self.entries.remove(at)).ok_or_else(|| nobody(""))
    }

    fn apps_called(&self, id: &str) -> Vec<usize> {
        self.known().filter(|(_, key)| key.is_app() && key.id == id).map(|(at, _)| at).collect()
    }

    fn set_app(&mut self, id: &str, name: &str, access: &[Rule]) -> Result<Key, AccountsError> {
        if let Some(at) = self.apps_called(id).first() {
            return self.set_rules(*at, access);
        }
        // Until now it was held to what counts for every app, or to nothing.
        let before = rules_of_app(self.known().map(|(_, key)| key), ANY_OTHER_APP);
        let opened = self.apps_called(ANY_OTHER_APP).first().and_then(|at| self.entries[*at].get(OPENED)).cloned();
        self.entries.push(object([
            ("id", id.into()),
            ("kind", KeyKind::App.word().into()),
            ("name", short_text(name, NAME_CHARS).into()),
            ("access", Value::Array(Vec::new())),
            ("createdAt", now_ms().into()),
        ]));
        self.give_rules(self.entries.len() - 1, access, before.as_ref(), opened.as_ref())
    }

    /// The id of a new key: its name in small letters and digits, or a number
    /// when it has none of them.
    fn free_id(&self, name: &str) -> String {
        let mut slug = String::new();
        for c in name.to_lowercase().chars() {
            if c.is_ascii_alphanumeric() {
                slug.push(c);
            } else if !slug.is_empty() && !slug.ends_with('-') {
                slug.push('-');
            }
        }
        let slug = slug.trim_end_matches('-');
        // Also by a kind this version does not know. An app may have the same: it
        // is told from a key by its kind, in the history too.
        let text = |entry: &Value, name| entry.get(name).and_then(Value::as_str).map(str::to_string);
        let is_free = |id: &String| {
            !self.entries.iter().any(|entry| {
                text(entry, "kind").as_deref() != Some(KeyKind::App.word()) && text(entry, "id").as_ref() == Some(id)
            })
        };
        // No longer than an app may call itself, so that either can be named.
        let cut = |name: &str, end: &str| {
            let name = &name[..name.len().min(ID_CHARS - end.len())];
            format!("{}{end}", name.trim_end_matches('-'))
        };
        let nth = |n: u64| match (slug, n) {
            ("", n) => cut("key", &format!("-{n}")),
            (slug, 1) => cut(slug, ""),
            (slug, n) => cut(slug, &format!("-{n}")),
        };
        (1..).map(nth).find(is_free).unwrap_or_default()
    }
}

/// A key as a request asks for it.
#[derive(Debug, Clone)]
struct Entry {
    key: Key,
    hash: Option<String>,
}

/// The rules of an entry as they were written, which may be anything.
#[derive(Debug, Clone, Default)]
pub(crate) struct Said {
    pub kind: Option<Value>,
    pub access: Option<Value>,
}

/// What the file says.
#[derive(Debug, Default)]
struct Content {
    /// Those this version knows, in the order of the file.
    entries: Vec<Entry>,
    /// All of them, those of kinds a newer version made too.
    said: Vec<Said>,
}

/// The keys file, read again only when it changes on disk.
#[derive(Debug)]
pub struct Keys {
    file: Option<PathBuf>,
    cached: Mutex<Option<(FileStamp, Arc<Content>)>>,
}

impl Keys {
    /// `file` is where they live; `None` turns them off.
    pub fn new(file: Option<PathBuf>) -> Keys {
        Keys { file, cached: Mutex::new(None) }
    }

    /// Every entry, in the order of the file, but those of a kind this version
    /// does not know.
    pub async fn list(&self) -> Result<Vec<Key>, AccountsError> {
        Ok(self.content().await?.entries.iter().map(|entry| entry.key.clone()).collect())
    }

    /// What every entry says of folders, of whatever kind it is.
    pub(crate) async fn said(&self) -> Result<Vec<Said>, AccountsError> {
        Ok(self.content().await?.said.clone())
    }

    /// Whose key this is.
    pub async fn find(&self, token: &str) -> Result<Option<Key>, AccountsError> {
        // Anything else is no key, and the file is not asked about it: a wrong
        // token is answered as one, also when the file cannot be read.
        let is_one = token.strip_prefix(PREFIX).is_some_and(|secret| {
            secret.len() == SECRET_CHARS
                && secret.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        });
        if !is_one || self.file.is_none() {
            return Ok(None);
        }
        let hash = sha256_hex(token.as_bytes());
        let content = self.content().await?;
        let found = content.entries.iter().find(|entry| {
            let same = |kept: &String| bool::from(kept.as_bytes().ct_eq(hash.as_bytes()));
            !entry.key.is_app() && entry.hash.as_ref().is_some_and(same)
        });
        // One that says no folder opens none.
        Ok(found.map(|entry| entry.key.clone()).filter(|key| key.vault.is_some()))
    }

    /// The rules of an AI app: its own, or those of every app that has none.
    /// `None` when there are neither.
    pub async fn app_rules(&self, id: &str) -> Result<Option<Rules>, AccountsError> {
        if self.file.is_none() {
            return Ok(None);
        }
        let content = self.content().await?;
        let of = |id: &str| rules_of_app(content.entries.iter().map(|entry| &entry.key), id);
        Ok(of(id).or_else(|| of(ANY_OTHER_APP)))
    }

    /// Makes a key for a person or an AI. Without a word about everything not
    /// named, a person may change it and an AI does not see it.
    pub async fn add(&self, kind: KeyKind, name: &str, vault: &Path, access: &[Rule]) -> Result<NewKey, AccountsError> {
        self.add_and(kind, name, vault, access, |_| Ok(())).await.map(|(made, ())| made)
    }

    /// [`Keys::add`], and `prepare` with the folder just before it is written,
    /// when nothing else is in the way any more.
    pub(crate) async fn add_and<T: Send + 'static>(
        &self,
        kind: KeyKind,
        name: &str,
        vault: &Path,
        access: &[Rule],
        prepare: impl FnOnce(&Path) -> Result<T, AccountsError> + Send + 'static,
    ) -> Result<(NewKey, T), AccountsError> {
        let name = short_text(name, NAME_CHARS);
        if name.is_empty() {
            return Err(AccountsError::new("A key needs a name."));
        }
        let access = to_json(&with_the_rest(access, kind.actor(), &name)?);
        let vault = queue_key(vault);
        let token = format!("{PREFIX}{}", random_base64url(32));
        let hash = sha256_hex(token.as_bytes());
        let (key, prepared) = self
            .update(move |file| {
                let wanted = as_it_reads(&name);
                if file.known().any(|(_, key)| !key.is_app() && as_it_reads(&key.name) == wanted) {
                    return Err(AccountsError::new(format!(
                        "\"{name}\" already has a key. Remove it first, or choose another name."
                    )));
                }
                let prepared = prepare(&vault)?;
                let entry = object([
                    ("id", Value::from(file.free_id(&name))),
                    ("kind", kind.word().into()),
                    ("name", name.into()),
                    ("hash", hash.into()),
                    ("vault", path_text(&vault).into()),
                    ("access", access),
                    ("createdAt", now_ms().into()),
                ]);
                let key = Key::read(&entry).ok_or_else(|| nobody(""))?;
                file.entries.push(entry);
                Ok((key, prepared))
            })
            .await?;
        Ok((NewKey { key, token }, prepared))
    }

    /// Replaces the rules of a key, by its id or its name.
    pub async fn set_access(&self, who: &str, access: &[Rule]) -> Result<Key, AccountsError> {
        let (who, access) = (who.to_string(), access.to_vec());
        self.update(move |file| {
            let at = file.key_meant(&who)?;
            file.set_rules(at, &access)
        })
        .await
    }

    /// Takes a key away, by its id or its name. Whoever uses it is cut off within
    /// seconds.
    pub async fn remove(&self, who: &str) -> Result<Key, AccountsError> {
        let who = who.to_string();
        self.update(move |file| {
            let at = file.key_meant(&who)?;
            file.take(at)
        })
        .await
    }

    /// Gives an AI app rules of its own, instead of those it had.
    /// [`ANY_OTHER_APP`] is every app without any.
    pub async fn set_app(&self, id: &str, name: &str, access: &[Rule]) -> Result<Key, AccountsError> {
        let (id, name, access) = (id.to_string(), name.to_string(), access.to_vec());
        self.update(move |file| file.set_app(&id, &name, &access)).await
    }

    /// From then on it is held to the rules of [`ANY_OTHER_APP`].
    pub async fn remove_app(&self, id: &str) -> Result<Key, AccountsError> {
        let id = id.to_string();
        self.update(move |file| {
            let mut removed = Err(nobody(&id));
            // One written twice by hand would live on.
            for at in file.apps_called(&id).into_iter().rev() {
                removed = file.take(at);
            }
            removed
        })
        .await
    }

    /// `--set-access` for a key or an app, which is made when it is one there can
    /// be. `None` when it is neither.
    pub(crate) async fn set_rules_of(&self, who: &str, access: &[Rule]) -> Result<Option<Key>, AccountsError> {
        let (who, access) = (who.to_string(), access.to_vec());
        self.update_if(move |file| match (file.by_id(&who), APPS.iter().find(|(id, _)| *id == who)) {
            (Some(at), _) => file.set_rules(at, &access).map(Some),
            (None, Some((id, name))) => file.set_app(id, name, &access).map(Some),
            (None, None) => file.by_name(&who, |_| true)?.map(|at| file.set_rules(at, &access)).transpose(),
        })
        .await
    }

    /// `--remove-key`.
    pub(crate) async fn remove_entry(&self, who: &str) -> Result<Key, AccountsError> {
        let who = who.to_string();
        self.update(move |file| {
            let found = file.by_id(&who).map_or_else(|| file.by_name(&who, |_| true), |at| Ok(Some(at)))?;
            let at = found.ok_or_else(|| nobody(&who))?;
            file.take(at)
        })
        .await
    }

    async fn update<T: Send + 'static>(
        &self,
        change: impl FnOnce(&mut KeysFile) -> Result<T, AccountsError> + Send + 'static,
    ) -> Result<T, AccountsError> {
        let changed = self.update_if(|file| change(file).map(Some)).await?;
        changed.ok_or_else(|| nobody(""))
    }

    /// Writes nothing when `change` has nothing to give.
    async fn update_if<T: Send + 'static>(
        &self,
        change: impl FnOnce(&mut KeysFile) -> Result<Option<T>, AccountsError> + Send + 'static,
    ) -> Result<Option<T>, AccountsError> {
        let Some(file) = &self.file else { return Err(AccountsError::new(KEYS_OFF)) };
        let changed = in_turn(file, |file| {
            with_file_lock(file, || {
                // Read inside the lock, or a change made meanwhile is lost.
                let mut keys = KeysFile::load(file)?;
                let changed = change(&mut keys)?;
                if changed.is_some() {
                    keys.save(file)?;
                }
                Ok(changed)
            })
        })
        .await;
        *self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        changed
    }

    async fn content(&self) -> Result<Arc<Content>, AccountsError> {
        let Some(file) = self.file.clone() else { return Ok(Arc::default()) };
        let cached = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        let looked = tokio::task::spawn_blocking(move || {
            let stamp = match fs::metadata(&file) {
                Ok(info) => FileStamp::of(&info),
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(unread(&file, &error)),
            };
            if let Some((of, content)) = cached
                && of == stamp
            {
                return Ok(Some((stamp, content)));
            }
            let read = |entry: &Value| {
                let hash = entry.get("hash").and_then(Value::as_str).map(str::to_string);
                Some(Entry { key: Key::read(entry)?, hash })
            };
            let said = |entry: &Value| Said { kind: entry.get("kind").cloned(), access: entry.get("access").cloned() };
            let written = KeysFile::load(&file)?.entries;
            let content = Content {
                entries: written.iter().filter_map(read).collect(),
                said: written.iter().map(said).collect(),
            };
            Ok(Some((stamp, Arc::new(content))))
        });
        let looked = match looked.await {
            Ok(looked) => looked?,
            Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            Err(error) => return Err(AccountsError::new(format!("the keys file could not be read ({error})."))),
        };
        let content = looked.as_ref().map(|(_, content)| Arc::clone(content)).unwrap_or_default();
        *self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = looked;
        Ok(content)
    }
}

/// What an app is held to by the entries it has. Written twice by hand, both count.
fn rules_of_app(keys: impl Iterator<Item = impl Borrow<Key>>, id: &str) -> Option<Rules> {
    let apps: Vec<_> = keys.filter(|key| key.borrow().is_app() && key.borrow().id == id).collect();
    let lists: Vec<_> = apps.iter().map(|key| (key.borrow().access.as_ref(), ActorKind::Ai)).collect();
    Rules::lower_of(&lists)
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Object(fields.into_iter().map(|(name, value)| (name.to_string(), value)).collect())
}

fn to_json(rules: &[Rule]) -> Value {
    let one = |rule: &Rule| {
        object([("folder", Value::from(rule.folder.as_str())), ("access", Value::from(rule.access.word()))])
    };
    Value::Array(rules.iter().map(one).collect())
}

/// A name as people tell it from another.
fn as_it_reads(name: &str) -> String {
    accounts::fold_email(name)
}

/// `error` is why the file could not be looked at.
fn unread(file: &Path, error: &io::Error) -> AccountsError {
    AccountsError::new(format!("{} could not be read ({}).", path_text(file), errno_name(error)))
}

pub(crate) fn nobody(who: &str) -> AccountsError {
    AccountsError::new(format!("There is no key, account or app called \"{who}\"."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::Access;
    use serde_json::json;

    fn rule(folder: &str, access: Access) -> Rule {
        Rule { folder: folder.into(), access }
    }

    /// A keys file that is not there yet, and the folder it is in.
    fn scratch() -> (tempfile::TempDir, PathBuf, Keys) {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("keys.json");
        let keys = Keys::new(Some(file.clone()));
        (folder, file, keys)
    }

    fn kept(file: &Path) -> Value {
        parse_json(&fs::read_to_string(file).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn a_key_is_shown_once_and_kept_as_a_hash() {
        let (folder, file, keys) = scratch();
        let made = keys.add(KeyKind::Ai, " Claude on\tthe server ", folder.path(), &[]).await.unwrap();
        assert!(made.token.starts_with(PREFIX) && made.token.len() == PREFIX.len() + SECRET_CHARS);
        let text = fs::read_to_string(&file).unwrap();
        assert!(!text.contains(&made.token));
        let entry = &kept(&file)["keys"][0];
        assert_eq!(entry["hash"], sha256_hex(made.token.as_bytes()));
        assert_eq!(entry["access"], json!([{ "folder": "", "access": "none" }]));
        let fields: Vec<&String> = entry.as_object().unwrap().keys().collect();
        assert_eq!(fields, ["id", "kind", "name", "hash", "vault", "access", "createdAt"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }

        assert_eq!(keys.find(&made.token).await.unwrap(), Some(made.key.clone()));
        let other = format!("{PREFIX}{}", "A".repeat(SECRET_CHARS));
        for wrong in [other.as_str(), "slk_", "", &made.token[..46], &made.token[4..]] {
            assert_eq!(keys.find(wrong).await.unwrap(), None, "{wrong}");
        }
        keys.remove(&made.key.id).await.unwrap();
        assert_eq!(keys.find(&made.token).await.unwrap(), None);
    }

    #[tokio::test]
    async fn each_key_has_an_id_and_a_name_of_its_own() {
        let (folder, _, keys) = scratch();
        let make = async |name: &str| keys.add(KeyKind::Person, name, folder.path(), &[]).await;
        assert_eq!(make("Rina").await.unwrap().key.id, "rina");
        assert_eq!(
            make("RINA").await.unwrap_err().message,
            "\"RINA\" already has a key. Remove it first, or choose another name."
        );
        assert_eq!(make("Rina!").await.unwrap().key.id, "rina-2");
        assert_eq!(make("\u{4f60}\u{597d}").await.unwrap().key.id, "key-1");
        let long = make(&"long ".repeat(12)).await.unwrap().key;
        assert!(long.id.len() <= ID_CHARS && !long.id.ends_with('-'), "{}", long.id);
        assert_eq!(make(" \t").await.unwrap_err().message, "A key needs a name.");
    }

    #[tokio::test]
    async fn what_this_version_does_not_know_is_kept() {
        let (folder, file, keys) = scratch();
        let before = json!({
            "version": 7,
            "keys": [
                { "id": "team", "kind": "group", "members": [1] },
                "no entry",
                { "id": "rina", "kind": "person", "name": "Rina", "hash": "x", "vault": "/n", "colour": "red" }
            ],
            "more": { "a": 1.50 }
        });
        fs::write(&file, before.to_string()).unwrap();
        keys.set_access("rina", &[rule("Private", Access::None)]).await.unwrap();
        keys.add(KeyKind::Ai, "Claude", folder.path(), &[]).await.unwrap();
        let after = kept(&file);
        assert_eq!((&after["version"], &after["more"]), (&before["version"], &before["more"]));
        assert_eq!(after["keys"][0], before["keys"][0]);
        assert_eq!(after["keys"][1], before["keys"][1]);
        assert_eq!(after["keys"][2]["colour"], "red");
        assert_eq!(keys.list().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_read_is_never_one_without_keys() {
        let (_folder, file, keys) = scratch();
        assert_eq!(keys.list().await.unwrap(), Vec::new());
        assert_eq!(keys.app_rules("codex").await.unwrap(), None);
        for broken in
            ["", " ", "[]", "{}", "null", "\"x\"", "{\"keys\":{}}", "{\"key\":[]}", "{\"keys\":[", "\u{0}\u{0}"]
        {
            fs::write(&file, broken).unwrap();
            let told = format!(
                "{} is not valid JSON. Move it aside to start over, or repair it \u{2014} it holds every key.",
                path_text(&file)
            );
            assert_eq!(keys.app_rules("codex").await.unwrap_err().message, told, "{broken:?}");
            let refused = keys.set_app("codex", "Codex", &[rule("", Access::Read)]).await;
            assert_eq!(refused.unwrap_err().message, told, "{broken:?}");
            assert_eq!(fs::read_to_string(&file).unwrap(), broken);
            // What is no key at all does not depend on the file.
            assert_eq!(keys.find("a wrong token").await.unwrap(), None);
        }
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(
            keys.list()
                .await
                .unwrap_err()
                .message
                .ends_with(" is a folder, not a file. --keys wants the file the keys live in.")
        );
    }

    #[tokio::test]
    async fn an_entry_says_since_when_a_folder_is_open() {
        let (folder, file, keys) = scratch();
        let key = keys.add(KeyKind::Person, "Rina", folder.path(), &[rule("Team", Access::None)]).await.unwrap().key;
        let opened = |at: usize| kept(&file)["keys"][at].get("opened").cloned();
        assert_eq!(opened(0), None, "nothing was ever hidden from a new one");
        let began = now_ms();
        keys.set_access(&key.id, &[rule("Team", Access::Read)]).await.unwrap();
        let team = opened(0).unwrap()["Team"].as_i64().unwrap();
        assert!((began..=now_ms()).contains(&team));
        keys.set_access(&key.id, &[rule("Team", Access::Write), rule("Work", Access::Read)]).await.unwrap();
        assert_eq!(opened(0), Some(json!({ "Team": team })));
        let fields: Vec<String> = kept(&file)["keys"][0].as_object().unwrap().keys().cloned().collect();
        assert_eq!(fields, ["id", "kind", "name", "hash", "vault", "access", "createdAt", "opened"]);
        keys.set_access(&key.id, &[rule("Team", Access::None)]).await.unwrap();
        assert_eq!(opened(0), None);

        // An app without rules of its own was held to those of all the others.
        keys.set_app(ANY_OTHER_APP, "Any other AI app", &[rule("", Access::Read), rule("Old", Access::None)])
            .await
            .unwrap();
        assert_eq!(opened(1), None, "and before there were any, to nothing");
        keys.set_rules_of("codex", &[rule("", Access::Read)]).await.unwrap().unwrap();
        let old = opened(2).unwrap()["Old"].as_i64().unwrap();
        assert!(old >= team);
        keys.set_app(ANY_OTHER_APP, "Any other AI app", &[rule("", Access::Read)]).await.unwrap();
        let all = opened(1).unwrap();
        keys.set_app("cursor", "Cursor", &[rule("", Access::Write)]).await.unwrap();
        assert_eq!(opened(3).as_ref(), Some(&all));

        // Of one written twice by hand the lower counted, and one stays.
        let app = |access: &str, at: i64| json!({ "id": "codex", "kind": "app", "access": [{ "folder": "", "access": access }], "opened": { "": at } });
        for of_all in [false, true] {
            fs::write(&file, json!({ "keys": [app("write", 5), app("none", 6)] }).to_string()).unwrap();
            let rules = [rule("", Access::Read)];
            if of_all {
                keys.set_app("codex", "ChatGPT Codex", &rules).await.unwrap();
            } else {
                keys.set_rules_of("codex", &rules).await.unwrap().unwrap();
            }
            assert_eq!(kept(&file)["keys"].as_array().unwrap().len(), 1);
            assert!(opened(0).unwrap()[""].as_i64().unwrap() >= began);
        }
    }

    #[tokio::test]
    async fn an_app_has_its_own_rules_or_those_of_any_other() {
        let (_folder, file, keys) = scratch();
        let level = async |id: &str| {
            let rules = keys.app_rules(id).await.unwrap();
            crate::access::access_for(rules.as_ref(), ActorKind::Ai, "a.md")
        };
        assert_eq!(level("codex").await, Access::Write);
        keys.set_app(ANY_OTHER_APP, "Any other AI app", &[rule("", Access::None)]).await.unwrap();
        keys.set_app("codex", "ChatGPT Codex", &[rule("", Access::Read)]).await.unwrap();
        assert_eq!((level("codex").await, level("cursor").await), (Access::Read, Access::None));
        keys.remove_app("codex").await.unwrap();
        assert_eq!(level("codex").await, Access::None);

        // A copy made by hand does not open what the other closes, and is gone
        // once the rules are set again.
        let app = |access| json!({ "id": "codex", "kind": "app", "access": [{ "folder": "", "access": access }] });
        let of = |list: Value| fs::write(&file, json!({ "keys": list }).to_string()).unwrap();
        of(json!([app("write"), app("none"), { "id": "cursor", "kind": "app" }]));
        assert_eq!((level("codex").await, level("cursor").await), (Access::None, Access::None));
        keys.set_app("codex", "ChatGPT Codex", &[rule("", Access::Write)]).await.unwrap();
        assert_eq!(level("codex").await, Access::Write);
        assert_eq!(keys.list().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn an_entry_that_is_no_key_lets_nobody_in() {
        let (_folder, file, keys) = scratch();
        let token = format!("{PREFIX}{}", "k".repeat(SECRET_CHARS));
        let hash = sha256_hex(token.as_bytes());
        for (entry, comes_in) in [
            (json!({ "id": "a", "kind": "person", "hash": hash, "vault": "/n" }), true),
            (json!({ "id": "a", "kind": "person", "hash": hash }), false),
            (json!({ "id": "a", "kind": "person", "hash": hash, "vault": 7 }), false),
            (json!({ "id": "a", "kind": "app", "hash": hash, "vault": "/n" }), false),
            (json!({ "id": "a", "kind": "robot", "hash": hash, "vault": "/n" }), false),
            (json!({ "kind": "ai", "hash": hash, "vault": "/n" }), false),
        ] {
            fs::write(&file, json!({ "keys": [entry] }).to_string()).unwrap();
            assert_eq!(keys.find(&token).await.unwrap().is_some(), comes_in, "{entry}");
        }
        // An AI without a list may do nothing.
        fs::write(
            &file,
            json!({ "keys": [{ "id": "a", "kind": "ai", "hash": hash, "vault": "/n", "access": null }] }).to_string(),
        )
        .unwrap();
        let key = keys.find(&token).await.unwrap().unwrap();
        assert_eq!(crate::access::access_for(key.access.as_ref(), ActorKind::Ai, "a.md"), Access::None);
    }

    #[tokio::test]
    async fn the_terminal_means_an_id_or_a_name_and_a_key_before_an_app() {
        let (folder, file, keys) = scratch();
        let read = [rule("", Access::Read)];
        // An app there can be needs no entry yet, and anybody else is nobody.
        assert_eq!(keys.set_rules_of("claude-desktop", &read).await.unwrap().unwrap().name, "Claude");
        assert_eq!(keys.set_rules_of("Bob", &read).await.unwrap(), None);
        assert_eq!(
            keys.remove_entry("Bob").await.unwrap_err().message,
            "There is no key, account or app called \"Bob\"."
        );
        assert_eq!(keys.set_rules_of("claude", &read).await.unwrap().unwrap().kind, KeyKind::App);
        keys.add(KeyKind::Ai, "Claude", folder.path(), &[]).await.unwrap();
        assert_eq!(keys.set_rules_of("CLAUDE", &read).await.unwrap().unwrap().kind, KeyKind::Ai);

        let person = |id: &str| json!({ "id": id, "kind": "person", "name": "Rina" });
        fs::write(&file, json!({ "keys": [person("rina"), person("rina-2")] }).to_string()).unwrap();
        assert_eq!(
            keys.set_rules_of("RINA", &read).await.unwrap_err().message,
            "More than one entry is called \"RINA\". Use its id: rina, rina-2."
        );
        assert_eq!(keys.remove_entry("rina-2").await.unwrap().id, "rina-2");
        assert_eq!(keys.remove_entry("RINA").await.unwrap().id, "rina");
    }

    #[tokio::test]
    async fn turned_off_there_are_none_and_none_can_be_made() {
        let keys = Keys::new(None);
        assert_eq!(keys.list().await.unwrap(), Vec::new());
        assert_eq!(keys.find(&format!("{PREFIX}{}", "k".repeat(SECRET_CHARS))).await.unwrap(), None);
        assert_eq!(keys.app_rules("codex").await.unwrap(), None);
        assert_eq!(keys.add(KeyKind::Ai, "Claude", Path::new("/n"), &[]).await.unwrap_err().message, KEYS_OFF);
    }
}
