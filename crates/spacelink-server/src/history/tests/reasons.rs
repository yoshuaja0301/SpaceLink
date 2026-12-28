//! Why a change was made, and for which task.

use super::*;
use crate::proposals;

fn because(why: Option<&str>, task: Option<&str>, by: By) -> By {
    By { why: why.map(str::to_string), task: task.map(str::to_string), ..by }
}

fn reasons(server: &Server) -> Vec<(Option<String>, Option<String>)> {
    let mut all = server.all(Query::default());
    all.reverse();
    all.into_iter().map(|listed| (listed.entry.why, listed.entry.task)).collect()
}

#[test]
fn the_reason_stands_beside_the_change() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("A.md", "one", &because(Some("asked on \"Monday\""), Some("Tasks/T.md"), ai()));
    assert!(vault.lines()[0].ends_with(r#""session":"s1","why":"asked on \"Monday\"","task":"Tasks/T.md"}"#));
    let both = (Some("asked on \"Monday\"".to_string()), Some("Tasks/T.md".to_string()));
    assert_eq!(reasons(&server), [both]);
}

#[test]
fn saves_with_a_reason_stand_by_themselves() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("A.md", "0", &person());
    server.save("A.md", "1", &person());
    server.save("A.md", "2", &because(Some("a slip"), None, person()));
    server.save("A.md", "3", &person());
    server.save("A.md", "4", &because(None, Some("T.md"), person()));
    server.save("A.md", "5", &person());
    assert_eq!(server.story().len(), 6);
    let [_, _, (why, _), _, (_, task), _] = &reasons(&server)[..] else { panic!() };
    assert_eq!((why.as_deref(), task.as_deref()), (Some("a slip"), Some("T.md")));
}

#[test]
fn a_task_that_may_not_be_read_is_not_named() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    server.save("Work/T.md", "a task", &person());
    server.save("A.md", "1", &because(Some("why"), Some("Private/T.md"), ai()));
    server.save("A.md", "2", &because(None, Some("Work/T.md"), ai()));
    server.save("A.md", "3", &because(None, Some("Else.md"), ai()));
    let told = |server: &Server| -> Vec<Option<String>> {
        let page = server.history.list_for(&Query { path: Some("A.md".into()), limit: 9, ..Query::default() }, &open);
        page.unwrap().entries.into_iter().rev().map(|listed| listed.entry.task).collect()
    };
    assert_eq!(told(&server), [None, Some("Work/T.md".into()), Some("Else.md".into())]);
    // Moved away, it is not to be known under its old name either.
    server.rename("Work/T.md", "Private/T2.md", &person());
    assert_eq!(told(&server), [None, None, Some("Else.md".into())]);
    assert_eq!(reasons(&server)[1].0.as_deref(), Some("why"));
    assert_eq!(
        server.all(Query { path: Some("A.md".into()), ..Query::default() })[1].entry.task.as_deref(),
        Some("Work/T.md")
    );
}

#[test]
fn a_task_whose_history_was_erased_is_named_nowhere() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    let other = vault.open_as("0a0b0c0d", HistoryOptions::default());
    other.compare();
    server.save("Tasks/Séc \"ret\".md", "a task", &person());
    let task = Some("Tasks/Séc \"ret\".md");
    server.save("A.md", "1", &because(Some("Tasks/Séc \"ret\".md it is"), task, ai()));
    server.save("B.md", "1", &because(None, Some("Tasks/Else.md"), ai()));
    other.save("C.md", "1", &because(Some("theirs"), task, ai()));
    let change = server.change(Action::Create, "D.md", Some(version("d")));
    let (suggestion, _) = server.history.suggest(&change, &because(Some("suggested"), task, ai())).unwrap();
    assert_eq!(suggestion.task.as_deref(), task);

    let log = |device: &str| {
        let name = format!("{}.{device}.ndjson", files::month_of(now_ms()));
        fs::read(vault.history().join(name)).unwrap()
    };
    let length = log(DEVICE).len();
    server.history.forget("Tasks/Séc \"ret\".md", &person(), &|_, _| true).unwrap();
    let named = r#""task":"Tasks/Séc"#;
    let text = |device: &str| String::from_utf8(log(device)).unwrap();
    assert!(!text(DEVICE).contains(named) && text(DEVICE).contains(r#""task":"Tasks/Else.md""#));
    assert!(text(DEVICE).find(r#""action":"forget""#).unwrap() > length - 200, "nothing moved");
    let kept = vault.root().join(".spacelink/proposals").join(format!("{}.json", suggestion.id));
    let kept = fs::read_to_string(kept).unwrap();
    assert!(!kept.contains(named) && kept.contains(r#""why":"suggested""#), "{kept}");
    // Another PC's line is its own to change, and is not told of until then.
    assert!(text("0a0b0c0d").contains(named));
    for one in [&server, &other] {
        let told: Vec<Entry> = one.all(Query::default()).into_iter().map(|listed| listed.entry).collect();
        assert_eq!(told.len(), 3);
        assert!(told.iter().all(|entry| entry.task.as_deref() != task));
        let why = |path: &str| told.iter().find(|entry| entry.path == path).unwrap().why.clone();
        assert_eq!(why("A.md").as_deref(), Some("Tasks/Séc \"ret\".md it is"), "their own words stay");
        assert_eq!(why("C.md").as_deref(), Some("theirs"));
        let all =
            one.history.suggestions(&proposals::Query { limit: 9, ..Default::default() }, &|_| true, None).unwrap();
        assert_eq!((all.proposals.len(), &all.proposals[0].proposal.task), (1, &None));
    }
    other.history.recorder.sweep().unwrap();
    assert!(!text("0a0b0c0d").contains(named) && text("0a0b0c0d").contains(r#""why":"theirs""#));
    // Nor by a suggestion that comes late from another PC, and names it still.
    let id = files::Ids::default().next(suggestion.time - MINUTE).0;
    let late = Proposal { id, why: Some("late".into()), ..suggestion };
    assert_eq!(late.task.as_deref(), task);
    fs::write(vault.proposals().join(format!("{}.json", late.id)), serde_json::to_vec(&late).unwrap()).unwrap();
    let all =
        server.history.suggestions(&proposals::Query { limit: 9, ..Default::default() }, &|_| true, None).unwrap();
    let last = &all.proposals.last().unwrap().proposal;
    assert_eq!((last.why.as_deref(), &last.task), (Some("late"), &None));
    // From now on it may be one again.
    server.save("A.md", "2", &because(None, task, ai()));
    assert_eq!(reasons(&server).last().unwrap().1.as_deref(), task);
}
