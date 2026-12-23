//! Who may see and change what: the rules of a key, an account or an AI app,
//! asked about one path.
//!
//! Every answer the server gives about a file goes through here, so there is one
//! place where a rule is read. What it cannot read, it answers with less and
//! never with more. `server/access.mjs` is the same in Node, and
//! `server/testing/fixtures/access-cases.json` is what both are held to.

use icu_normalizer::ComposingNormalizerBorrowed;
use serde::Serialize;
use serde_json::Value;

use crate::common::{Actor, ActorKind};

/// What may be done with a file, from the least to the most.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    None,
    Read,
    /// Suggest changes, which a person then accepts or not. For AIs.
    Propose,
    Write,
}

impl Access {
    /// The word a rule is written with. `None` for one this version does not know.
    pub fn from_word(word: &str) -> Option<Access> {
        Some(match word {
            "none" => Access::None,
            "read" => Access::Read,
            "propose" => Access::Propose,
            "write" => Access::Write,
            _ => return None,
        })
    }
}

/// What may be done in `folder`, in everything under it, and to the note that
/// carries its name. `""` is everything that no other rule names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Rule {
    pub folder: String,
    pub access: Access,
}

/// A list of rules, ready to be asked. Somebody nobody made rules for has none
/// (`Option::None`) and may do everything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rules {
    list: Vec<Rule>,
    /// The folder of each, as [`key_of`] gives it.
    keys: Vec<Key>,
}

impl Rules {
    pub fn new(list: Vec<Rule>) -> Rules {
        // One for a folder that cannot be was meant to keep something back, so
        // everything not named otherwise is.
        let readable = |rule: Rule| match key_of(&rule.folder) {
            Some(key) => (rule, key),
            None => (Rule { folder: String::new(), access: Access::None }, Key::default()),
        };
        let (list, keys) = list.into_iter().map(readable).unzip();
        Rules { list, keys }
    }

    /// A list as it stands in the keys or the accounts file. A word from a newer
    /// version may mean less than any known here, and a rule that does not say
    /// which folder it is about is one for a folder that cannot be.
    pub fn read(list: &Value) -> Rules {
        let rule = |rule: &Value| {
            let word = |name| rule.get(name).and_then(Value::as_str);
            Some(Rule {
                folder: word("folder")?.to_string(),
                access: word("access").and_then(Access::from_word).unwrap_or(Access::None),
            })
        };
        let nothing = || Rule { folder: String::new(), access: Access::None };
        Rules::new(match list.as_array() {
            Some(list) => list.iter().map(|one| rule(one).unwrap_or_else(nothing)).collect(),
            None => vec![nothing()],
        })
    }

    /// The rules, as they were given.
    pub fn list(&self) -> &[Rule] {
        &self.list
    }
}

/// Whoever asks: who they are, and what they may see and change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Caller {
    pub actor: Actor,
    pub rules: Option<Rules>,
}

/// What somebody with these rules may do with the file at `path`, which is as
/// `VaultStore::resolve_path` gives it.
///
/// The rule that names the most folders on the way to it counts, and of two that
/// name as many the one that allows less. Anybody but a person is held to what
/// an AI is.
pub fn access_for(rules: Option<&Rules>, kind: ActorKind, path: &str) -> Access {
    let Some(rules) = rules else { return Access::Write };
    let Some(path) = key_of(path).filter(|path| path.depth > 0) else { return Access::None };
    let (mut depth, mut access) = (0, not_named(kind));
    let mut named = false;
    for (rule, folder) in rules.list.iter().zip(&rules.keys) {
        if (named && folder.depth < depth) || !folder.covers(&path) {
            continue;
        }
        let allowed = held_to(rule.access, kind);
        access = if named && folder.depth == depth { access.min(allowed) } else { allowed };
        (named, depth) = (true, folder.depth);
    }
    access
}

/// Whether that is at least `level`.
pub fn can(rules: Option<&Rules>, kind: ActorKind, path: &str, level: Access) -> bool {
    access_for(rules, kind, path) >= level
}

/// Whether anything may be hidden from somebody with these rules. A count of all
/// the notes would tell them of it.
pub fn is_restricted(rules: Option<&Rules>, kind: ActorKind) -> bool {
    rules.is_some_and(|rules| {
        rules.list.iter().any(|rule| rule.access < Access::Read)
            || (not_named(kind) < Access::Read && rules.keys.iter().all(|folder| folder.depth > 0))
    })
}

/// What a list that says nothing about the rest means for it.
fn not_named(kind: ActorKind) -> Access {
    if kind == ActorKind::Person { Access::Write } else { Access::None }
}

/// Suggesting is for AIs. A person who may not write may still read.
fn held_to(access: Access, kind: ActorKind) -> Access {
    if access == Access::Propose && kind == ActorKind::Person { Access::Read } else { access }
}

/// A path to compare, its names joined by `/`, and how many they are. One text
/// and not a list of names, since a listing asks this for every file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct Key {
    text: String,
    depth: usize,
}

impl Key {
    /// Whether a rule for this folder counts for `path`: the folder itself, what
    /// is in it, and the note beside it with its name (`Private` is `Private.md`
    /// too).
    fn covers(&self, path: &Key) -> bool {
        self.depth == 0
            || path
                .text
                .strip_prefix(self.text.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/') || rest == ".md")
    }
}

/// A path folded as a disk that ignores letter case compares it, accents
/// composed, and without the dots and spaces at the end of a name that Windows
/// does not see. `None` for one that climbs, or that has a name with nothing
/// left in it.
fn key_of(path: &str) -> Option<Key> {
    if path.contains('\0') {
        return None;
    }
    let mut key = Key::default();
    for name in path.split(['/', '\\']).filter(|name| !name.is_empty()) {
        let name = name.trim_end_matches(['.', ' ']);
        if name.is_empty() {
            return None;
        }
        if key.depth > 0 {
            key.text.push('/');
        }
        key.text.push_str(name);
        key.depth += 1;
    }
    // Most names are plain letters.
    if key.text.is_ascii() {
        key.text.make_ascii_lowercase();
    } else {
        key.text = fold(&key.text);
    }
    Some(key)
}

/// A name as a disk that ignores letter case compares it, whatever way its
/// accents are composed. Small letters that share a capital are one (`σ` and
/// `ς`, `s` and `ſ`), which `fold_name` tells apart outside ASCII. An accented
/// letter whose capital takes two characters (`ΐ`) comes apart in capitals, so
/// composing it once more is what makes both spellings one.
fn fold(name: &str) -> String {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let mut folded = String::with_capacity(name.len());
    for c in nfc.normalize(name).chars() {
        let mut upper = c.to_uppercase();
        match (upper.next(), upper.next()) {
            (Some(single), None) => folded.extend(single.to_lowercase()),
            _ => folded.extend(c.to_lowercase()),
        }
    }
    nfc.normalize(&folded).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::json;

    const LEVELS: [Access; 4] = [Access::None, Access::Read, Access::Propose, Access::Write];

    #[derive(Deserialize)]
    struct Case {
        about: String,
        rules: Value,
        kind: ActorKind,
        path: String,
        expect: String,
        restricted: bool,
    }

    #[test]
    fn every_case_is_answered_as_the_node_server_answers_it() {
        let cases = include_str!("../../../server/testing/fixtures/access-cases.json");
        let cases: Vec<Case> = serde_json::from_str(cases).unwrap();
        assert!(cases.len() > 50, "only {} cases", cases.len());
        for Case { about, rules, kind, path, expect, restricted } in cases {
            let said = format!("{about}: {kind:?} {path:?}, {rules}");
            let rules = (!rules.is_null()).then(|| Rules::read(&rules));
            let access = access_for(rules.as_ref(), kind, &path);
            assert_eq!(Some(access), Access::from_word(&expect), "{said}");
            for level in LEVELS {
                assert_eq!(can(rules.as_ref(), kind, &path, level), access >= level, "{said}, {level:?}");
            }
            assert_eq!(is_restricted(rules.as_ref(), kind), restricted, "{said}");
        }
    }

    /// Files are edited by hand, and what a mistake in one meant to hide stays
    /// hidden.
    #[test]
    fn what_cannot_be_read_lets_nobody_through() {
        for rules in [
            json!("none"),
            json!({ "folder": "Private", "access": "none" }),
            json!([{ "folder": "", "access": "write" }, null]),
            json!([{ "folder": "", "access": "write" }, { "access": "none" }]),
            json!([{ "folder": "", "access": "write" }, { "folder": 7, "access": "write" }]),
            json!([{ "folder": "" }]),
            json!([{ "folder": "", "access": 3 }]),
        ] {
            let read = Rules::read(&rules);
            for kind in [ActorKind::Person, ActorKind::Ai] {
                assert_eq!(access_for(Some(&read), kind, "Private/Diary.md"), Access::None, "{rules}");
                assert!(is_restricted(Some(&read), kind), "{rules}");
            }
        }
    }

    #[test]
    fn a_list_is_written_as_it_was_read() {
        let list = json!([{ "folder": "", "access": "propose" }, { "folder": "Work/Pay", "access": "none" }]);
        assert_eq!(serde_json::to_value(Rules::read(&list).list()).unwrap(), list);
    }
}
