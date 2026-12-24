//! What each AI app on this PC, and each person and AI on another one, may do
//! with the notes, as the settings window shows and changes it. The rules
//! themselves are the sync server's (`spacelink_server::{access, keys}`), which
//! reads them from the file that is written here.
//!
//! A word of the file that does not count as it is written (one from a newer
//! version, or a person who is to ask first) is shown as what it counts for.

use std::path::Path;

use serde::{Deserialize, Serialize};
use spacelink_memory::access::{fold, hides_something, tidy};
use spacelink_server::access::{Access, Rule, Rules, access_for};
use spacelink_server::common::ActorKind;
use spacelink_server::common::rules::{is_hidden, is_skipped};
use spacelink_server::keys::{Key, KeyKind, Keys};

use crate::assistant::in_vault;

/// The rules for every AI app that has none of its own.
pub const ANY_APP: &str = "*";
/// The longest name a key may have: it stands in lists, and beside each change.
const NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    None,
    Read,
    /// What it wants to change waits until a person accepts it. For AIs.
    Propose,
    Write,
}

impl From<Access> for Level {
    fn from(access: Access) -> Level {
        match access {
            Access::None => Level::None,
            Access::Read => Level::Read,
            Access::Propose => Level::Propose,
            Access::Write => Level::Write,
        }
    }
}

impl From<Level> for Access {
    fn from(level: Level) -> Access {
        match level {
            Level::None => Access::None,
            Level::Read => Access::Read,
            Level::Propose => Access::Propose,
            Level::Write => Access::Write,
        }
    }
}

/// What somebody may do: in each folder that is named, and everywhere else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct May {
    pub everywhere: Level,
    pub folders: Vec<Folder>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    pub folder: String,
    pub access: Level,
    /// Whether there is nothing of that name in the notes now, so that the rule
    /// is about nothing. Not asked for when the window sends a rule.
    #[serde(default, skip_deserializing)]
    pub missing: bool,
}

/// Everything the window shows of the keys file.
#[derive(Debug, Default, Serialize)]
pub struct RulesView {
    /// Why the file cannot be read. Nobody with a key gets in until then.
    pub problem: Option<String>,
    pub apps: Vec<AppView>,
    pub keys: Vec<KeyView>,
    /// Those at the top of the notes, to choose from while one is typed.
    pub folders: Vec<String>,
}

/// An AI app on this PC that has rules of its own.
#[derive(Debug, Serialize)]
pub struct AppView {
    pub id: String,
    pub name: String,
    pub may: May,
}

/// Somebody on another PC.
#[derive(Debug, Serialize)]
pub struct KeyView {
    pub id: String,
    pub ai: bool,
    pub name: String,
    pub may: May,
    /// The folder it opens, when that is not the notes folder of now.
    pub elsewhere: Option<String>,
}

/// The key that was just made, for the only time it is shown.
#[derive(Debug, Serialize)]
pub struct MadeKey {
    pub name: String,
    pub ai: bool,
    pub token: String,
}

pub async fn view(file: &Path, vault: &Path) -> RulesView {
    let entries = match keys(file).list().await {
        Ok(entries) => entries,
        Err(error) => return RulesView { problem: Some(error.message), ..RulesView::default() },
    };
    let mut view = RulesView { folders: folders(vault), ..RulesView::default() };
    for Key { id, kind, name, vault: opens, access, .. } in entries {
        let opens = opens.unwrap_or_default();
        let elsewhere = kind != KeyKind::App && !same_folder(&opens, vault);
        let looked_in = if elsewhere { opens.as_path() } else { vault };
        let actor = if kind == KeyKind::Person { ActorKind::Person } else { ActorKind::Ai };
        let may = may(access.as_ref(), actor, looked_in);
        if kind == KeyKind::App {
            view.apps.push(AppView { id, name, may });
        } else {
            let elsewhere = elsewhere.then(|| opens.display().to_string());
            view.keys.push(KeyView { id, ai: kind == KeyKind::Ai, name, may, elsewhere });
        }
    }
    view
}

/// Gives an AI app rules, or with `None` takes away those of its own.
pub async fn set_app(file: &Path, vault: &Path, id: &str, name: &str, may: Option<May>) -> Result<(), String> {
    let slug = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if id != ANY_APP && (id.is_empty() || id.len() > 40 || !id.chars().all(slug)) {
        return Err(format!("\"{id}\" is not the name of an AI app."));
    }
    let done = match may {
        Some(may) => keys(file).set_app(id, name, &rules(may, vault)?).await,
        None => keys(file).remove_app(id).await,
    };
    done.map(drop).map_err(|error| error.message)
}

/// Makes a key that opens `vault`.
pub async fn add_key(file: &Path, vault: &Path, ai: bool, name: &str, may: May) -> Result<MadeKey, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Give the key a name, so you can tell whose it is.".into());
    }
    if name.chars().count() > NAME_CHARS {
        return Err(format!("Choose a name of at most {NAME_CHARS} characters."));
    }
    let kind = if ai { KeyKind::Ai } else { KeyKind::Person };
    let made = keys(file).add(kind, name, vault, &rules(may, vault)?).await.map_err(|error| error.message)?;
    Ok(MadeKey { name: made.key.name, ai, token: made.token })
}

pub async fn set_key(file: &Path, vault: &Path, id: &str, may: May) -> Result<(), String> {
    keys(file).set_access(id, &rules(may, vault)?).await.map(drop).map_err(|error| error.message)
}

pub async fn remove_key(file: &Path, id: &str) -> Result<(), String> {
    keys(file).remove(id).await.map(drop).map_err(|error| error.message)
}

/// The folders at the top of the notes that SpaceLink shows, by name.
fn folders(vault: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(vault).into_iter().flatten().flatten();
    let is_folder = |entry: &std::fs::DirEntry| entry.file_type().is_ok_and(|kind| kind.is_dir());
    let names = entries.filter(is_folder).filter_map(|entry| entry.file_name().into_string().ok());
    let mut names: Vec<String> = names.filter(|name| !is_hidden(name) && !is_skipped(name, true)).collect();
    names.sort_by_key(|name| fold(name));
    names
}

fn keys(file: &Path) -> Keys {
    Keys::new(Some(file.to_path_buf()))
}

/// Two ways to write one folder, or the same one through a link.
fn same_folder(one: &Path, other: &Path) -> bool {
    one == other || matches!((one.canonicalize(), other.canonicalize()), (Ok(one), Ok(other)) if one == other)
}

/// A list of the file as the window shows it. Each folder is asked about in the
/// way the server asks, so what is shown is what counts.
fn may(rules: Option<&Rules>, kind: ActorKind, vault: &Path) -> May {
    // No file is called so, and no rule can be about it alone.
    let everywhere = access_for(rules, kind, "\u{1}").into();
    let mut folders: Vec<Folder> = Vec::new();
    for Rule { folder, .. } in rules.map_or(&[][..], Rules::list) {
        let Some(folder) = tidy(folder) else { continue };
        if folders.iter().any(|one| fold(&one.folder) == fold(&folder)) {
            continue;
        }
        let access = access_for(rules, kind, &folder).into();
        let missing = !hides_something(vault, &folder);
        folders.push(Folder { folder, access, missing });
    }
    May { everywhere, folders }
}

/// What was chosen in the window as the file holds it, always with a rule for
/// everything else. Refused rather than left out: a folder that is not in the
/// list would be taken for one that is kept back.
fn rules(may: May, vault: &Path) -> Result<Vec<Rule>, String> {
    let mut list = vec![Rule { folder: String::new(), access: may.everywhere.into() }];
    for Folder { folder: typed, access, .. } in may.folders {
        if typed.trim().is_empty() {
            return Err("Write the name of each folder, or remove its row.".into());
        }
        let folder = in_vault(&typed, Some(vault))?;
        if folder.is_empty() {
            return Err(format!(
                "\"{typed}\" is the notes folder itself. Choose what counts for it under \"Everything else\"."
            ));
        }
        if list.iter().any(|rule| fold(&rule.folder) == fold(&folder)) {
            return Err(format!("\"{folder}\" is in the list twice."));
        }
        list.push(Rule { folder, access: access.into() });
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    /// Notes with a few folders, and where the keys go.
    fn home() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let vault = home.path().join("Notes");
        for folder in ["Private", "Memory", "Work/Salaries"] {
            fs::create_dir_all(vault.join(folder)).unwrap();
        }
        let file = home.path().join("keys.json");
        (home, vault, file)
    }

    fn may_do(everywhere: Level, folders: &[(&str, Level)]) -> May {
        let folder =
            |(folder, access): &(&str, Level)| Folder { folder: folder.to_string(), access: *access, missing: false };
        May { everywhere, folders: folders.iter().map(folder).collect() }
    }

    fn written(file: &Path) -> serde_json::Value {
        serde_json::from_slice(&fs::read(file).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn a_key_is_shown_once_and_listed_with_what_it_may_do() {
        let (_home, vault, file) = home();
        fs::create_dir(vault.join(".spacelink")).unwrap();
        let before = view(&file, &vault).await;
        assert!(before.keys.is_empty(), "nobody has a key before one is made");
        assert_eq!(before.folders, ["Memory", "Private", "Work"]);
        assert!(!file.exists(), "looking makes no file");
        let wanted = may_do(Level::Read, &[("Memory", Level::Write), ("Private", Level::None)]);
        let made = add_key(&file, &vault, true, " Claude on the server ", wanted.clone()).await.unwrap();
        assert_eq!((made.name.as_str(), made.ai), ("Claude on the server", true));
        assert!(made.token.starts_with("slk_"), "{}", made.token);
        assert!(!fs::read_to_string(&file).unwrap().contains(&made.token), "the key itself is kept nowhere");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let seen = view(&file, &vault).await;
        assert_eq!(seen.keys.len(), 1);
        assert_eq!((seen.keys[0].ai, seen.keys[0].may.clone(), seen.keys[0].elsewhere.clone()), (true, wanted, None));
        let shown = serde_json::to_string(&seen).unwrap();
        assert!(!shown.contains("slk_") && !shown.contains("hash"), "{shown}");
        let again = add_key(&file, &vault, false, "Claude on the server", may_do(Level::Read, &[])).await.unwrap_err();
        assert_eq!(again, "\"Claude on the server\" already has a key. Remove it first, or choose another name.");
    }

    #[tokio::test]
    async fn a_key_is_changed_and_taken_away() {
        let (_home, vault, file) = home();
        for name in ["Rina", "Bob"] {
            add_key(&file, &vault, false, name, may_do(Level::Write, &[])).await.unwrap();
        }
        let ids: Vec<String> = view(&file, &vault).await.keys.into_iter().map(|key| key.id).collect();
        let less = may_do(Level::Read, &[("Work", Level::Write), ("Work/Salaries", Level::None)]);
        set_key(&file, &vault, &ids[0], less.clone()).await.unwrap();
        let seen = view(&file, &vault).await;
        assert_eq!((&seen.keys[0].may, &seen.keys[1].may), (&less, &may_do(Level::Write, &[])));
        remove_key(&file, &ids[0]).await.unwrap();
        let seen = view(&file, &vault).await;
        assert_eq!(seen.keys.iter().map(|key| key.name.as_str()).collect::<Vec<_>>(), ["Bob"]);
        remove_key(&file, &ids[0]).await.unwrap_err();
    }

    #[tokio::test]
    async fn an_app_and_a_key_of_the_same_name_are_two() {
        let (_home, vault, file) = home();
        add_key(&file, &vault, true, "Claude Code", may_do(Level::Read, &[])).await.unwrap();
        set_app(&file, &vault, "claude-code", "Claude Code", Some(may_do(Level::None, &[]))).await.unwrap();
        set_app(&file, &vault, ANY_APP, "Any other AI app", Some(may_do(Level::Read, &[]))).await.unwrap();
        let seen = view(&file, &vault).await;
        assert_eq!(seen.keys[0].may.everywhere, Level::Read);
        let apps: Vec<_> = seen.apps.iter().map(|app| (app.id.as_str(), app.may.everywhere)).collect();
        assert_eq!(apps, [("claude-code", Level::None), (ANY_APP, Level::Read)]);
        // Given up again, the app goes by the rules for any app, and the key stays.
        set_app(&file, &vault, "claude-code", "Claude Code", None).await.unwrap();
        let seen = view(&file, &vault).await;
        assert_eq!((seen.apps.len(), seen.keys.len()), (1, 1));
        for id in ["", "Claude Code", "../x", &"x".repeat(41)] {
            set_app(&file, &vault, id, "x", Some(may_do(Level::Read, &[]))).await.unwrap_err();
        }
    }

    #[tokio::test]
    async fn a_rule_that_would_keep_nothing_back_is_refused_or_pointed_at() {
        let (_home, vault, file) = home();
        let whole = vault.join("Private").display().to_string();
        let same = vault.display().to_string();
        let refused = |folders: &[(&str, Level)]| {
            let may = may_do(Level::Write, folders);
            rules(may, &vault).unwrap_err()
        };
        assert_eq!(refused(&[("  ", Level::None)]), "Write the name of each folder, or remove its row.");
        assert_eq!(refused(&[("../Other", Level::None)]), "\"../Other\" is not a folder in your notes.");
        assert_eq!(
            refused(&[("Private", Level::None), ("private/", Level::Write)]),
            "\"private\" is in the list twice."
        );
        assert!(refused(&[(&same, Level::None)]).contains("Everything else"));
        // By its full path, as the window shows the notes folder.
        let list = rules(may_do(Level::Write, &[(&whole, Level::None)]), &vault).unwrap();
        assert_eq!((list[0].folder.as_str(), list[1].folder.as_str()), ("", "Private"));
        add_key(
            &file,
            &vault,
            false,
            "Rina",
            may_do(Level::Write, &[("private", Level::None), ("Privat", Level::None)]),
        )
        .await
        .unwrap();
        let missing: Vec<bool> = view(&file, &vault).await.keys[0].may.folders.iter().map(|one| one.missing).collect();
        assert_eq!(missing, [false, true], "a misspelled folder is told");
    }

    #[tokio::test]
    async fn what_is_shown_is_what_counts() {
        let (home, vault, file) = home();
        let other = home.path().join("Old notes");
        fs::create_dir(&other).unwrap();
        let list = serde_json::json!({ "version": 1, "later": true, "keys": [
            // Written by a newer version, or by hand.
            { "id": "a", "kind": "ai", "name": "A", "hash": "0", "vault": vault,
              "access": [{ "folder": "", "access": "propose" }, { "folder": "Work", "access": "mood" }] },
            { "id": "b", "kind": "ai", "name": "B", "hash": "1", "vault": vault,
              "access": [{ "folder": "Work", "access": "write" }, { "folder": "WORK/", "access": "read" }] },
            { "id": "c", "kind": "person", "name": "C", "hash": "2", "vault": other },
            { "id": "d", "kind": "person", "name": "D", "hash": "3", "vault": vault,
              "access": [{ "folder": "", "access": "write" }, { "folder": "Work", "access": "propose" }] },
        ] });
        fs::write(&file, list.to_string()).unwrap();
        let seen = view(&file, &vault).await;
        assert_eq!(seen.keys[0].may, may_do(Level::Propose, &[("Work", Level::None)]));
        assert_eq!(seen.keys[1].may, may_do(Level::None, &[("Work", Level::Read)]));
        assert_eq!(seen.keys[2].may, may_do(Level::Write, &[]));
        assert_eq!(seen.keys[3].may, may_do(Level::Write, &[("Work", Level::Read)]), "a person never asks first");
        assert_eq!(seen.keys[2].elsewhere, Some(other.display().to_string()));
        assert_eq!((&seen.keys[0].elsewhere, written(&file)["later"].clone()), (&None, serde_json::json!(true)));
    }

    #[tokio::test]
    async fn an_ai_may_be_made_to_ask_first_and_a_person_not() {
        let (_home, vault, file) = home();
        // What the window starts from for an AI.
        let wanted = may_do(Level::Propose, &[("Memory", Level::Write)]);
        add_key(&file, &vault, true, "Claude on the server", wanted.clone()).await.unwrap();
        set_app(&file, &vault, "claude-code", "Claude Code", Some(wanted.clone())).await.unwrap();
        let list =
            serde_json::json!([{ "folder": "", "access": "propose" }, { "folder": "Memory", "access": "write" }]);
        assert_eq!((&written(&file)["keys"][0]["access"], &written(&file)["keys"][1]["access"]), (&list, &list));
        let seen = view(&file, &vault).await;
        assert_eq!((&seen.keys[0].may, &seen.apps[0].may), (&wanted, &wanted));
        assert_eq!(serde_json::to_value(Level::Propose).unwrap(), "propose", "the word the page has for it");

        add_key(&file, &vault, false, "Rina", may_do(Level::Read, &[])).await.unwrap();
        let no = "Only an AI can suggest changes. Give Rina read or write.";
        let rina = view(&file, &vault).await.keys[1].id.clone();
        assert_eq!(set_key(&file, &vault, &rina, wanted.clone()).await.unwrap_err(), no);
        remove_key(&file, &rina).await.unwrap();
        assert_eq!(add_key(&file, &vault, false, "Rina", wanted).await.unwrap_err(), no);
        assert_eq!(view(&file, &vault).await.keys.len(), 1);
    }

    #[tokio::test]
    async fn a_broken_file_is_told_and_left_alone() {
        let (_home, vault, file) = home();
        fs::write(&file, "{ not json").unwrap();
        assert!(view(&file, &vault).await.problem.is_some());
        add_key(&file, &vault, false, "Rina", may_do(Level::Write, &[])).await.unwrap_err();
        set_app(&file, &vault, ANY_APP, "Any other AI app", Some(may_do(Level::Read, &[]))).await.unwrap_err();
        assert_eq!(fs::read_to_string(&file).unwrap(), "{ not json");
    }
}
