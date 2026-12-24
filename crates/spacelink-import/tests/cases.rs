//! One Obsidian folder, brought in beside notes that have the same names. What comes
//! out of it, to the last letter, is in `cases.json`; and the app itself follows the
//! links in there, before and after (`src-tauri/tests/import-links.test.mjs`).

mod common;

use std::collections::BTreeMap;
use std::fs;

use common::{Memory, bring_in};
use serde::Deserialize;
use spacelink_import::resolve::{Files, Wanted};

type Texts = BTreeMap<String, String>;

#[derive(Deserialize)]
struct Follow {
    files: BTreeMap<String, Vec<String>>,
    /// The link, the file it is in, `any` or `picture`, and where it leads.
    links: Vec<(String, String, String, Option<String>)>,
}

#[derive(Deserialize)]
struct Cases {
    here: Texts,
    source: Texts,
    follow: Follow,
    #[serde(default)]
    after: Texts,
}

#[test]
fn links_lead_where_the_app_follows_them() {
    let cases: Cases = serde_json::from_str(include_str!("../cases.json")).unwrap();
    // Those the app and the AI memory run too.
    let shared: Follow = serde_json::from_str(include_str!("../../../src/core/graph/link-cases.json")).unwrap();
    let mut vaults = vec![cases.follow, shared];
    // `LINK_CASES=<file>`: many random vaults that the app's test wrote.
    if let Ok(path) = std::env::var("LINK_CASES") {
        vaults.extend(serde_json::from_str::<Vec<Follow>>(&fs::read_to_string(path).unwrap()).unwrap());
    }
    let mut wrong = Vec::new();
    for Follow { files: paths, links } in &vaults {
        let mut files = Files::default();
        paths.iter().for_each(|(path, aliases)| _ = files.add(path, aliases));
        for (target, from, wanted, to) in links {
            let wanted = if wanted == "picture" { Wanted::Picture } else { Wanted::Any };
            let led = files.lead(target, from, wanted).map(|led| files.path(led.to));
            if led != to.as_deref() {
                wrong.push(format!("{target:?} in {from}, {wanted:?}: {led:?}, not {to:?}, of {paths:?}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(20)].join("\n"));
}

/// Only where a file can have such a name.
#[cfg(unix)]
#[test]
fn a_folder_comes_as_the_cases_say() {
    let cases: Cases = serde_json::from_str(include_str!("../cases.json")).unwrap();
    let folder = tempfile::tempdir().unwrap();
    let folder = folder.path().join("My vault");
    for (path, text) in &cases.source {
        fs::create_dir_all(folder.join(path).parent().unwrap()).unwrap();
        fs::write(folder.join(path), text).unwrap();
    }
    fs::create_dir(folder.join(".obsidian")).unwrap();
    let target = Memory::default();
    cases.here.iter().for_each(|(path, text)| target.set(path, text));

    bring_in(&folder, &target);

    let after: Texts =
        target.all().into_iter().map(|(path, bytes)| (path, String::from_utf8(bytes).unwrap())).collect();
    // `BLESS=<file>` writes what came out, for a look at it after a change.
    if let Ok(path) = std::env::var("BLESS") {
        fs::write(path, serde_json::to_string_pretty(&after).unwrap()).unwrap();
    }
    for (path, text) in &cases.here {
        assert_eq!(after.get(path), Some(text), "{path} was here before");
    }
    for (path, text) in &after {
        if !cases.here.contains_key(path) {
            assert_eq!(Some(text), cases.after.get(path), "{path}");
        }
    }
    assert_eq!(after.len(), cases.here.len() + cases.after.len());
}
