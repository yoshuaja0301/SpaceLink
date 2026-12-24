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

use crate::common::{AccountsError, Actor, ActorKind};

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

    pub(crate) fn word(self) -> &'static str {
        match self {
            Access::None => "none",
            Access::Read => "read",
            Access::Propose => "propose",
            Access::Write => "write",
        }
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
    /// which folder it is about is one for a folder that cannot be. `None` for
    /// `null`, which is no list.
    pub fn read(list: &Value) -> Option<Rules> {
        if list.is_null() {
            return None;
        }
        let rule = |rule: &Value| {
            let word = |name| rule.get(name).and_then(Value::as_str);
            Some(Rule {
                folder: word("folder")?.to_string(),
                access: word("access").and_then(Access::from_word).unwrap_or(Access::None),
            })
        };
        let nothing = || Rule { folder: String::new(), access: Access::None };
        Some(Rules::new(match list.as_array() {
            Some(list) => list.iter().map(|one| rule(one).unwrap_or_else(nothing)).collect(),
            None => vec![nothing()],
        }))
    }

    /// The one list of somebody held to several, each asked as the kind of actor
    /// it was made for: at every folder one of them names, the least that all of
    /// them allow. `""` is always in it, and first, so it means the same whoever
    /// reads it. `None` when there is no list at all.
    pub(crate) fn lower_of(lists: &[(Option<&Rules>, ActorKind)]) -> Option<Rules> {
        let rules = || lists.iter().filter_map(|(rules, _)| *rules);
        rules().next()?;
        let least = |key: &Key| lists.iter().map(|(rules, kind)| access_at(*rules, *kind, key)).min();
        let everywhere = (Rule { folder: String::new(), access: Access::None }, Key::default());
        let mut named = vec![everywhere];
        for (rule, key) in rules().flat_map(|rules| rules.list.iter().zip(&rules.keys)) {
            if !named.iter().any(|(_, known)| known == key) {
                named.push((rule.clone(), key.clone()));
            }
        }
        for (rule, key) in &mut named {
            rule.access = least(key).unwrap_or(Access::None);
        }
        let (list, keys) = named.into_iter().unzip();
        Some(Rules { list, keys })
    }

    /// The list as whoever is held to it is told of it: without the folders that
    /// are hidden from them, whose names would tell of them.
    pub(crate) fn told(&self) -> impl Iterator<Item = &Rule> {
        self.list.iter().filter(|rule| rule.access > Access::None || rule.folder.is_empty())
    }

    /// Whether some place is held to less than `level`. Only of a list that says
    /// what counts for `""`, as [`Rules::lower_of`] gives it.
    pub(crate) fn hold_below(&self, level: Access) -> bool {
        self.list.iter().any(|rule| rule.access < level)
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
    /// Of everything they are held to, as [`Rules::lower_of`] gives it.
    pub rules: Option<Rules>,
}

/// What somebody with these rules may do with the file at `path`, which is as
/// `VaultStore::resolve_path` gives it.
///
/// The rule that names the most folders on the way to it counts, and of two that
/// name as many the one that allows less. Anybody but a person is held to what
/// an AI is.
pub fn access_for(rules: Option<&Rules>, kind: ActorKind, path: &str) -> Access {
    if rules.is_none() {
        return Access::Write;
    }
    match key_of(path) {
        Some(path) if path.depth > 0 => access_at(rules, kind, &path),
        _ => Access::None,
    }
}

/// [`access_for`] a path ready to compare. `""` is what no other rule names.
fn access_at(rules: Option<&Rules>, kind: ActorKind, path: &Key) -> Access {
    let Some(rules) = rules else { return Access::Write };
    let (mut depth, mut access) = (0, not_named(kind));
    let mut named = false;
    for (rule, folder) in rules.list.iter().zip(&rules.keys) {
        if (named && folder.depth < depth) || !folder.covers(path) {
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

/// Whether they may see anything in this folder: itself, or what a rule for a
/// folder in it opens.
pub(crate) fn may_look_into(rules: Option<&Rules>, kind: ActorKind, folder: &str) -> bool {
    if can(rules, kind, folder, Access::Read) {
        return true;
    }
    let (Some(rules), Some(folder)) = (rules, key_of(folder)) else { return false };
    let is_in = |key: &Key| key.text.strip_prefix(folder.text.as_str()).is_some_and(|rest| rest.starts_with('/'));
    rules.list.iter().zip(&rules.keys).any(|(rule, key)| rule.access >= Access::Read && is_in(key))
}

/// Whether anything may be hidden from somebody with these rules. A count of all
/// the notes would tell them of it.
pub fn is_restricted(rules: Option<&Rules>, kind: ActorKind) -> bool {
    rules.is_some_and(|rules| {
        rules.list.iter().any(|rule| rule.access < Access::Read)
            || (not_named(kind) < Access::Read && rules.keys.iter().all(|folder| folder.depth > 0))
    })
}

/// A list somebody gives by hand, as it is kept: the word for everything not
/// named stands in it, so that it reads the same whoever has it, and folders are
/// written one way. Refuses what is no rule, which kept would hide everything,
/// and letting a person called `name` suggest changes: nobody else would decide.
pub(crate) fn with_the_rest(given: &[Rule], kind: ActorKind, name: &str) -> Result<Vec<Rule>, AccountsError> {
    let mut list = Vec::with_capacity(given.len() + 1);
    for rule in given {
        if key_of(&rule.folder).is_none() {
            let named = if rule.folder.is_empty() { String::new() } else { format!("{}=", rule.folder) };
            return Err(not_a_rule(&format!("{named}{}", rule.access.word())));
        }
        if rule.access == Access::Propose && kind == ActorKind::Person {
            return Err(AccountsError::new(format!("Only an AI can suggest changes. Give {name} read or write.")));
        }
        let names: Vec<&str> = rule.folder.split(['/', '\\']).filter(|name| !name.is_empty()).collect();
        list.push(Rule { folder: names.join("/"), access: rule.access });
    }
    if !list.iter().any(|rule| rule.folder.is_empty()) {
        list.insert(0, Rule { folder: String::new(), access: not_named(kind) });
    }
    Ok(list)
}

/// The refusal of a rule as it was typed.
pub(crate) fn not_a_rule(typed: &str) -> AccountsError {
    let message = format!("\"{typed}\" is not a rule. Use none, read, propose or write, for example Private=none.");
    AccountsError::new(message)
}

/// What a list that says nothing about the rest means for it.
fn not_named(kind: ActorKind) -> Access {
    if kind == ActorKind::Person { Access::Write } else { Access::None }
}

/// What a rule means for them. A person suggests nothing to themselves, so one
/// written for them by hand lets them read.
fn held_to(access: Access, kind: ActorKind) -> Access {
    if access == Access::Propose && kind == ActorKind::Person { Access::Read } else { access }
}

/// Whether Windows may know something else by this path: `PRIVAT~1` is `Private`
/// there, and `x.md::$DATA` is `x.md`. No rule sees through that.
pub fn may_be_second_name(path: &str) -> bool {
    let short = |name: &str| name.split('~').skip(1).any(|rest| rest.starts_with(|c: char| c.is_ascii_digit()));
    path.split(['/', '\\']).any(|name| name.contains(':') || short(name))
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
    /// too). And what would be in a folder with the name of that note: a save
    /// there goes wrong when the note is there, which would tell.
    fn covers(&self, path: &Key) -> bool {
        self.depth == 0
            || path.text.strip_prefix(self.text.as_str()).is_some_and(|rest| {
                let rest = rest.strip_prefix(".md").unwrap_or(rest);
                rest.is_empty() || rest.starts_with('/')
            })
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
    let mut key = Key { text: String::with_capacity(path.len()), depth: 0 };
    for name in path.split(['/', '\\']).filter(|name| !name.is_empty()) {
        if key.depth > 0 {
            key.text.push('/');
        }
        let at = key.text.len();
        // Most names are plain letters.
        if name.is_ascii() {
            key.text.push_str(name);
            key.text[at..].make_ascii_lowercase();
        } else {
            key.text.push_str(&fold(name));
        }
        key.text.truncate(at + key.text[at..].trim_end_matches(['.', ' ']).len());
        if key.text.len() == at {
            return None;
        }
        key.depth += 1;
    }
    Some(key)
}

/// A name as a disk that ignores letter case compares it, whatever way its
/// accents are composed. Every letter is the small one of its capital, so those
/// that share one are the same (`σ` and `ς`, `s` and `ſ`), and one whose capital
/// is two is two (`ß` is `ss`, as a Mac has it); small first, or `ẞ` stays itself.
/// `fold_name` tells those apart. An accented letter may come apart in capitals
/// (`ΐ`), so composing it once more is what makes both spellings one.
fn fold(name: &str) -> String {
    let seen: String = name.chars().filter(|c| !is_unseen(*c)).collect();
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let folded: String = nfc
        .normalize(&seen)
        .chars()
        .flat_map(char::to_lowercase)
        .flat_map(char::to_uppercase)
        .flat_map(char::to_lowercase)
        .collect();
    nfc.normalize(&folded).into_owned()
}

/// Characters nobody sees, which the disks of older Macs do not see either:
/// `Priv\u{200c}ate` opens `Private` there.
fn is_unseen(c: char) -> bool {
    matches!(c, '\u{200c}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{206a}'..='\u{206f}' | '\u{feff}')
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
            let rules = Rules::read(&rules);
            let access = access_for(rules.as_ref(), kind, &path);
            assert_eq!(Some(access), Access::from_word(&expect), "{said}");
            for level in LEVELS {
                assert_eq!(can(rules.as_ref(), kind, &path, level), access >= level, "{said}, {level:?}");
            }
            assert_eq!(is_restricted(rules.as_ref(), kind), restricted, "{said}");
            // The one list that counts says the same.
            let one = Rules::lower_of(&[(rules.as_ref(), kind), (None, ActorKind::Person)]);
            assert_eq!(access_for(one.as_ref(), kind, &path), access, "{said}, as one list");
            assert_eq!(is_restricted(one.as_ref(), kind), restricted, "{said}, as one list");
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
            let read = Rules::read(&rules).unwrap();
            for kind in [ActorKind::Person, ActorKind::Ai] {
                assert_eq!(access_for(Some(&read), kind, "Private/Diary.md"), Access::None, "{rules}");
                assert!(is_restricted(Some(&read), kind), "{rules}");
            }
        }
    }

    #[test]
    fn a_list_is_written_as_it_was_read() {
        let list = json!([{ "folder": "", "access": "propose" }, { "folder": "Work/Pay", "access": "none" }]);
        assert_eq!(serde_json::to_value(Rules::read(&list).unwrap().list()).unwrap(), list);
    }

    #[test]
    fn only_an_ai_is_given_leave_to_suggest() {
        let given = [Rule { folder: "Work".into(), access: Access::Propose }];
        let rest = with_the_rest(&given, ActorKind::Ai, "Claude").unwrap();
        assert_eq!(rest[0], Rule { folder: String::new(), access: Access::None });
        assert_eq!(rest[1], given[0]);
        let refused = with_the_rest(&given, ActorKind::Person, "Rina").unwrap_err();
        assert_eq!(refused.message, "Only an AI can suggest changes. Give Rina read or write.");
    }

    /// An AI with the key of a person who may only read there suggests nothing.
    #[test]
    fn suggesting_is_less_than_changing_and_more_than_reading() {
        let ai = list(json!([{ "folder": "", "access": "propose" }, { "folder": "Memory", "access": "write" }]));
        let person = list(json!([{ "folder": "Old", "access": "read" }, { "folder": "Odd", "access": "propose" }]));
        let one = Rules::lower_of(&[(person.as_ref(), ActorKind::Person), (ai.as_ref(), ActorKind::Ai)]).unwrap();
        let of = |path| access_for(Some(&one), ActorKind::Ai, path);
        assert_eq!([of("A.md"), of("Memory/A.md")], [Access::Propose, Access::Write]);
        assert_eq!([of("Old/A.md"), of("Odd/A.md")], [Access::Read; 2]);
    }

    #[test]
    fn a_name_windows_may_know_something_else_by() {
        #[derive(Deserialize)]
        struct Case {
            path: String,
            second: bool,
        }
        let cases = include_str!("../../../server/testing/fixtures/windows-names.json");
        for Case { path, second } in serde_json::from_str::<Vec<Case>>(cases).unwrap() {
            assert_eq!(may_be_second_name(&path), second, "{path:?}");
        }
    }

    fn list(rules: Value) -> Option<Rules> {
        Rules::read(&rules)
    }

    #[test]
    fn of_two_lists_the_lower_counts_everywhere() {
        let person = list(json!([{ "folder": "Private", "access": "none" }, { "folder": "Work", "access": "read" }]));
        let app = list(json!([
            { "folder": "", "access": "read" },
            { "folder": "work/", "access": "write" },
            { "folder": "Private/Shared", "access": "write" },
            { "folder": "Memory", "access": "write" },
            { "folder": "Old", "access": "none" },
        ]));
        let both = [(person.as_ref(), ActorKind::Person), (app.as_ref(), ActorKind::Ai)];
        let one = Rules::lower_of(&both).unwrap();
        for path in
            ["Home.md", "Private/x.md", "Private.md", "Private/Shared/x.md", "Work/x.md", "WORK/y.md", "Memory/a.md"]
        {
            let least = both.iter().map(|(rules, kind)| access_for(*rules, *kind, path)).min().unwrap();
            assert_eq!(access_for(Some(&one), ActorKind::Ai, path), least, "{path}");
        }
        assert_eq!(
            serde_json::to_value(one.list()).unwrap(),
            json!([
                { "folder": "", "access": "read" },
                { "folder": "Private", "access": "none" },
                { "folder": "Work", "access": "read" },
                { "folder": "Private/Shared", "access": "none" },
                { "folder": "Memory", "access": "write" },
                { "folder": "Old", "access": "none" },
            ])
        );
        let told: Vec<&str> = one.told().map(|rule| rule.folder.as_str()).collect();
        assert_eq!(told, ["", "Work", "Memory"], "a folder that is hidden is not named to whom it is hidden from");
        assert!(one.hold_below(Access::Read) && Rules::lower_of(&[(None, ActorKind::Person)]).is_none());
    }

    #[test]
    fn a_list_of_nothing_is_told_as_nothing() {
        let one = Rules::lower_of(&[(list(json!([])).as_ref(), ActorKind::Ai)]).unwrap();
        let told = serde_json::to_value(one.told().collect::<Vec<_>>()).unwrap();
        assert_eq!(told, json!([{ "folder": "", "access": "none" }]));
    }
}
