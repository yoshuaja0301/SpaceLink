//! What never leaves for a model that is not one's own.

use std::collections::BTreeMap;
use std::net::IpAddr;

use serde_json::Value;

use super::settings::KeptTo;
use crate::access::{self, Access, Rule, Rules, folder_key};
use crate::common::ActorKind;
use crate::common::address::plain;
use crate::keys::Said;

pub fn without_slashes(folder: &str) -> &str {
    folder.trim_matches(['/', '\\'])
}

/// The folders that are hidden from an AI. Who hid one from an AI app has said what
/// no AI is to see, and a new kind of AI does not change that. Each once, as it was
/// written first.
///
/// What a list says about everything it does not name is about that app, and not
/// about a folder. `""` is among them when a rule cannot be read: somebody wanted to
/// keep something back, and nobody knows what.
///
/// `entries` are those of the file with the keys and rules, of every kind; `more` are
/// folders hidden elsewhere.
pub fn hidden_from(entries: &[Said], more: &[String]) -> Vec<String> {
    // By the form they are compared in, which is what they are sorted by.
    let mut found: BTreeMap<String, String> = BTreeMap::new();
    let mut add = |folder: Option<&str>| match folder.and_then(folder_key) {
        None => _ = found.insert(String::new(), String::new()),
        Some(key) if key.is_empty() => {}
        Some(key) => _ = found.entry(key).or_insert_with(|| without_slashes(folder.unwrap_or_default()).to_string()),
    };
    more.iter().for_each(|folder| add(Some(folder)));
    for Said { kind, access } in entries {
        let is_person = kind.as_ref().and_then(Value::as_str) == Some("person");
        let Some(access) = access.as_ref().filter(|access| !is_person && !access.is_null()) else { continue };
        let nothing = [Value::Null];
        for rule in access.as_array().map_or(&nothing[..], Vec::as_slice) {
            let word = |name| rule.get(name).and_then(Value::as_str);
            let folder = word("folder");
            // A word nobody knows here may mean less than any that is known.
            if folder.and_then(folder_key).is_none() || !matches!(word("access"), Some("read" | "propose" | "write")) {
                add(folder);
            }
        }
    }
    found.into_values().collect()
}

/// What never leaves, as the rules somebody would have who may see everything else.
/// `keep` is the owner's own list, and what is no list keeps everything. `all`: it goes
/// to a program on this computer, or to one the owner allowed it for.
pub fn kept_rules(keep: &Value, keep_hidden: bool, hidden: &[String], all: bool) -> Rules {
    let rule = |folder: &str, access| Rule { folder: folder.to_string(), access };
    if all {
        return Rules::new(vec![rule("", Access::Write)]);
    }
    let Some(keep) = keep.as_array() else { return Rules::new(vec![rule("", Access::None)]) };
    let hidden = hidden.iter().filter(|_| keep_hidden).map(String::as_str);
    // What is no text was meant for a folder, and nobody knows for which.
    let kept = keep.iter().map(|folder| folder.as_str().unwrap_or_default()).chain(hidden);
    Rules::new([rule("", Access::Write)].into_iter().chain(kept.map(|folder| rule(folder, Access::None))).collect())
}

/// `rules` are those of [`kept_rules`].
pub fn leaves(rules: &Rules, path: &str) -> bool {
    access::can(Some(rules), ActorKind::Ai, path, Access::Read)
}

/// Whether one folder of the owner's list holds a path back.
fn holds(folder: &str, path: &str) -> bool {
    !leaves(&kept_rules(&Value::from(vec![folder]), false, &[], false), path)
}

/// A file that is to get another name.
pub struct Move<'a> {
    /// The owner's list, and what is hidden while that counts.
    pub held: &'a [Value],
    pub from: &'a str,
    pub to: &'a str,
    /// Those of the vault.
    pub files: &'a [String],
    pub by_owner: bool,
}

/// What has to be on the owner's list as well before a file gets another name: what
/// is held back stays so when its folder is called something else.
///
/// Nobody says that a folder is renamed, as its files come one after the other. So a
/// new folder in which nothing else lies takes the place of the old one. Only the
/// owner takes something out of what is held back, to where other notes are.
pub fn moved_with(Move { held, from, to, files, by_owner }: Move<'_>) -> Vec<String> {
    let rules = kept_rules(&Value::from(held), false, &[], false);
    let is_there = |path: &str| files.iter().any(|file| folder_key(file) == folder_key(path));
    if leaves(&rules, from) || !leaves(&rules, to) || !is_there(from) || is_there(to) {
        return Vec::new();
    }
    // The folders that may have got another name, the outermost first.
    let (old, now): (Vec<&str>, Vec<&str>) = (from.split('/').collect(), to.split('/').collect());
    let mut renamed = Vec::new();
    for end in 1..old.len().min(now.len()) {
        if end > 1 && old[old.len() - end] != now[now.len() - end] {
            break;
        }
        let (was, is) = (&old[..old.len() - end], now[..now.len() - end].join("/"));
        let within = |folder: &str| format!("{}/", folder_key(folder).unwrap_or_default());
        // One that goes up leaves that behind which held it.
        if !within(&was.join("/")).starts_with(&within(&is)) {
            renamed.insert(0, (was.len(), is));
        }
    }
    let strangers: Vec<&String> = files.iter().filter(|file| leaves(&rules, file)).collect();
    let as_note = if from.to_ascii_lowercase().ends_with(".md") { &from[..from.len() - 3] } else { from };
    let mut more: Vec<String> = Vec::new();
    let mut is_itself = false;
    for folder in held.iter().filter_map(Value::as_str).filter(|folder| holds(folder, from)) {
        is_itself |= [from, as_note].into_iter().any(|name| folder_key(name) == folder_key(folder));
        let names: Vec<&str> = folder.split(['/', '\\']).filter(|name| !name.is_empty()).collect();
        let mut places = renamed
            .iter()
            .map(|(depth, is)| [&[is.as_str()], names.get(*depth..).unwrap_or_default()].concat().join("/"));
        let place = places.find(|place| holds(place, to) && !strangers.iter().any(|file| holds(place, file)));
        if let Some(place) = place.filter(|place| more.iter().all(|other| folder_key(other) != folder_key(place))) {
            more.push(place);
        }
    }
    if more.is_empty() && (is_itself || !by_owner) {
        more.push(to.to_string());
    }
    more
}

/// Whether the owner allowed that everything goes to another computer: for this very
/// model, at this very address.
pub fn is_allowed(ip: IpAddr, model: &str, kept_to: Option<&KeptTo>) -> bool {
    kept_to.is_some_and(|kept| kept.is_at(ip) && kept.model == model)
}

impl KeptTo {
    pub fn is_at(&self, ip: IpAddr) -> bool {
        self.ip.parse::<IpAddr>().is_ok_and(|kept| plain(kept) == plain(ip))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::address::on_this_computer;
    use crate::common::js::parse_json;

    fn cases(name: &str) -> Value {
        let file = format!("{}/../../server/testing/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
        parse_json(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    fn texts(list: &Value) -> Vec<String> {
        list.as_array().unwrap().iter().map(|one| one.as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn what_is_kept_stays_and_the_rest_leaves() {
        let cases = cases("keep-cases");
        let cases = cases["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let said = |entry: &Value| Said { kind: entry.get("kind").cloned(), access: entry.get("access").cloned() };
            let entries: Vec<Said> = case["keys"].as_array().unwrap().iter().map(said).collect();
            let hidden = hidden_from(&entries, &texts(&case["desktop"]));
            assert_eq!(hidden, texts(&case["hidden"]), "{}", case["about"]);
            let is = |name: &str| case[name].as_bool().unwrap();
            let rules = kept_rules(&case["keep"], is("keepHidden"), &hidden, is("all"));
            for path in texts(&case["leaves"]) {
                assert!(leaves(&rules, &path), "{}: {path} stayed", case["about"]);
            }
            for path in texts(&case["stays"]) {
                assert!(!leaves(&rules, &path), "{}: {path} left", case["about"]);
            }
        }
    }

    #[test]
    fn what_is_kept_is_so_under_another_name_too() {
        let cases = cases("keep-cases");
        let cases = cases["moves"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let text = |name: &str| case[name].as_str().unwrap();
            let moved = Move {
                held: case["held"].as_array().unwrap(),
                from: text("from"),
                to: text("to"),
                files: &texts(&case["files"]),
                by_owner: case["owner"].as_bool().unwrap(),
            };
            assert_eq!(moved_with(moved), texts(&case["adds"]), "{}", case["about"]);
        }
    }

    #[test]
    fn another_computer_is_trusted_with_one_model_at_one_address() {
        let cases = cases("addresses");
        let cases = cases["kept"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let text = |name: &str| case["keptTo"].get(name)?.as_str().map(str::to_string);
            let kept = text("ip").zip(text("model")).map(|(ip, model)| KeptTo { ip, model });
            let ip = case["tried"].as_str().unwrap().parse().unwrap();
            let is = is_allowed(ip, case["model"].as_str().unwrap(), kept.as_ref());
            assert_eq!(is || on_this_computer(ip), case["sends"].as_bool().unwrap(), "{}", case["about"]);
        }
    }
}
