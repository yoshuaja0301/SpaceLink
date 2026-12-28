//! Several PCs on one synced folder, each with days and programs of its own.

use std::fs;
use std::time::SystemTime;

use serde_json::{Value, json};

use super::*;

const OTHER: &str = "0a0b0c0d";
const THIRD: &str = "9f8e7d6c";

fn for_days(days: u32) -> HistoryOptions {
    HistoryOptions { days, megabytes: 1000 }
}

/// For how many days nobody takes anything away.
fn longest_kept(server: &Server) -> i64 {
    let recorder = &server.history.recorder;
    recorder.longest_kept_for(&recorder.other_pcs().unwrap()) / DAY
}

/// Everybody's clock. Each file keeps the time it was really written at.
fn all_wait(servers: &[&Server], ms: i64) {
    servers.iter().for_each(|server| server.wait(ms));
}

impl Vault {
    fn said(&self, name: &str) -> Value {
        serde_json::from_slice(&fs::read(self.history().join(name)).unwrap()).unwrap()
    }

    fn since(&self) -> i64 {
        self.said(&format!("since.{DEVICE}.json"))["time"].as_i64().unwrap()
    }

    /// What a program from before leaves behind.
    fn leaves(&self, device: &str, time: i64) {
        fs::create_dir_all(self.history()).unwrap();
        let known = json!({ "v": 1, "time": time, "files": {} }).to_string();
        fs::write(self.history().join(format!("known.{device}.json")), known).unwrap();
    }

    /// Gives a text the date it would have, had it really been that time.
    fn made_at(&self, text: &str, time: i64) {
        let hash = sha256_hex(text.as_bytes());
        let file = self.history().join("texts").join(&hash[..2]).join(format!("{hash}.gz"));
        let at = SystemTime::UNIX_EPOCH + Duration::from_millis(time as u64);
        fs::File::options().write(true).open(file).unwrap().set_modified(at).unwrap();
    }

    fn has(&self, name: &str) -> bool {
        self.history().join(name).exists()
    }
}

#[test]
fn a_pc_says_how_long_it_keeps_the_history() {
    let vault = Vault::new();
    vault.write("A.md", "one");
    vault.open_as(DEVICE, for_days(30)).compare();
    let name = format!("known.{DEVICE}.json");
    let known = fs::read_to_string(vault.history().join(&name)).unwrap();
    let end = format!(r#","days":30,"keeps":1,"files":{{"A.md":"{}"}}}}"#, sha256_hex(b"one"));
    assert!(known.starts_with(r#"{"v":1,"time":"#) && known.ends_with(&end), "{known}");
    // Told otherwise, it says so at the next start, though no note changed.
    vault.open_as(DEVICE, for_days(400)).compare();
    assert_eq!(vault.said(&name)["days"], 400);
}

#[test]
fn a_text_stays_as_long_as_any_pc_keeps_it() {
    for (mine, theirs) in [(90, 1095), (1095, 90)] {
        let vault = Vault::new();
        let (server, other) = (vault.open_as(DEVICE, for_days(mine)), vault.open_as(OTHER, for_days(theirs)));
        server.compare();
        other.compare();
        for one in [&server, &other] {
            let path = if std::ptr::eq(one, &server) { "Mine.md" } else { "Theirs.md" };
            one.save(path, &format!("{path} 1"), &ai());
            one.save(path, &format!("{path} 2"), &ai());
            one.remove(path, &ai());
        }
        let whole = other.story();
        assert_eq!(whole.len(), 6);
        all_wait(&[&server, &other], 200 * DAY);
        for one in [&server, &other] {
            one.history.recorder.sweep().unwrap();
        }
        let (short, long) = if mine < theirs { (&server, &other) } else { (&other, &server) };
        assert!(short.story().is_empty(), "it lists by its own days: {:?}", short.story());
        // Also what was changed on the one that keeps it for less: nobody else has it.
        assert_eq!(long.story(), whole);
        for listed in long.all(Query::default()) {
            assert!(listed.text_kept, "{}", told(&listed.entry));
        }

        // Until nobody does.
        all_wait(&[&server, &other], 1000 * DAY);
        for one in [&server, &other] {
            one.history.recorder.sweep().unwrap();
        }
        assert!(vault.lines().is_empty(), "{:?}", vault.lines());
        for text in ["Mine.md 1", "Mine.md 2", "Theirs.md 1", "Theirs.md 2"] {
            assert!(!vault.keeps(text), "{text}");
        }
    }
}

#[test]
fn a_pc_that_does_not_come_back_is_waited_for_by_its_own_days() {
    let vault = Vault::new();
    let server = vault.open_as(DEVICE, for_days(30));
    server.compare();
    for (device, days) in [(OTHER, 200), (THIRD, 40)] {
        let other = vault.open_as(device, for_days(days));
        other.compare();
        other.save(&format!("{device}.md"), "theirs", &ai());
        other.remove(&format!("{device}.md"), &ai());
    }
    let month = files::month_of(now_ms());
    let of = |device: &str| [format!("known.{device}.json"), format!("since.{device}.json")];
    let log = |device: &str| format!("{month}.{device}.ndjson");
    server.wait(75 * DAY);
    server.history.recorder.sweep().unwrap();
    // 40 days and 30 more are over, but its lines may still be wanted by the other.
    // It says who it was for as long as there are any.
    for device in [OTHER, THIRD] {
        assert!(of(device).iter().all(|name| vault.has(name)) && vault.has(&log(device)), "{device}");
    }
    assert!(vault.keeps("theirs"));
    server.wait(200 * DAY);
    server.history.recorder.sweep().unwrap();
    for device in [OTHER, THIRD] {
        assert!(!of(device).iter().any(|name| vault.has(name)) && !vault.has(&log(device)), "{device}");
    }
    assert!(!vault.keeps("theirs"));
}

/// What this one takes for gone may be on its way, and what goes is gone.
#[test]
fn a_pc_whose_list_cannot_be_read_may_keep_the_most() {
    for list in [Some(r#"{"v":1,"time":17"#), Some(""), None] {
        let vault = Vault::new();
        let (server, other) = (vault.open(), vault.open_as(OTHER, for_days(1095)));
        server.compare();
        other.compare();
        all_wait(&[&server, &other], -200 * DAY);
        for (one, path) in [(&server, "Mine.md"), (&other, "Theirs.md")] {
            one.save(path, &format!("{path} 1"), &ai());
            let last = one.save(path, &format!("{path} 2"), &ai()).entry.unwrap();
            vault.made_at(&format!("{path} 1"), last.time);
        }
        let known = vault.history().join(format!("known.{OTHER}.json"));
        let whole = fs::read(&known).unwrap();
        match list {
            Some(text) => fs::write(&known, text).unwrap(),
            None => fs::remove_file(&known).unwrap(),
        }
        // Started since, so that nobody has heard what it said before.
        drop(server);
        let server = vault.open();
        server.compare();
        other.wait(200 * DAY);
        server.history.recorder.sweep().unwrap();
        assert_eq!(vault.lines().len(), 4, "{list:?}");
        for text in ["Mine.md 1", "Mine.md 2", "Theirs.md 1", "Theirs.md 2"] {
            assert!(vault.keeps(text), "{list:?}: {text}");
        }
        assert_eq!(other.story().len(), 4);
        // Once it can be read again, what it says counts.
        fs::write(&known, String::from_utf8(whole).unwrap().replace("1095", "90")).unwrap();
        server.history.recorder.sweep().unwrap();
        assert!(vault.lines().is_empty(), "{:?}", vault.lines());
        for text in ["Mine.md 1", "Theirs.md 1"] {
            assert!(!vault.keeps(text), "{list:?}: {text}");
        }
    }
}

#[test]
fn what_a_pc_said_last_counts_while_its_list_cannot_be_read() {
    let vault = Vault::new();
    let (server, other) = (vault.open(), vault.open_as(OTHER, for_days(200)));
    server.compare();
    other.compare();
    server.save("A.md", "one", &ai());
    server.history.recorder.sweep().unwrap();
    fs::write(vault.history().join(format!("known.{OTHER}.json")), "").unwrap();
    server.wait(115 * DAY);
    assert_eq!(longest_kept(&server), 200);
    server.wait(100 * DAY);
    server.history.recorder.sweep().unwrap();
    assert!(vault.lines().is_empty(), "by then 200 days are over, and it was not here for 120");
}

/// A month whose own PC has more days or a clock that is behind, and is not here.
#[test]
fn the_month_of_another_pc_goes_30_days_after_it_should_have() {
    let vault = Vault::new();
    let (server, other) = (vault.open(), vault.open_as(OTHER, for_days(90)));
    server.compare();
    other.compare();
    other.save("A.md", "theirs", &ai());
    let month = files::month_of(now_ms());
    let log = format!("{month}.{OTHER}.ndjson");
    let (_, over) = files::span_of(&month).unwrap();
    server.wait(over + 120 * DAY - MINUTE - server.history.recorder.now());
    server.history.recorder.sweep().unwrap();
    assert!(vault.has(&log));
    server.wait(2 * MINUTE);
    server.history.recorder.sweep().unwrap();
    assert!(!vault.has(&log));
}

#[test]
fn a_program_from_before_beside_this_one_is_told_of_for_a_month() {
    let vault = Vault::new();
    let server = vault.open();
    server.compare();
    assert!(!server.history.working().older);
    // One of today, and one that cannot be read, say nothing of the kind.
    vault.open_as(OTHER, for_days(90)).compare();
    fs::write(vault.history().join(format!("known.{THIRD}.json")), "{\"v\":1,").unwrap();
    fs::write(vault.history().join("known.0a0b0c0d (copy of Rina).json"), "{\"v\":1,\"time\":1,\"files\":{}}").unwrap();
    assert!(!server.history.working().older);
    vault.leaves(THIRD, now_ms());
    assert!(server.history.working().older, "read again, for it is another one");
    assert_eq!(serde_json::to_string(&server.history.working()).unwrap(), r#"{"working":true,"days":90,"older":true}"#);
    server.wait(31 * DAY);
    assert!(!server.history.working().older);
    // It keeps as long as this one, or as they all did.
    let kept = longest_kept;
    assert_eq!(kept(&server), 90);
    assert_eq!(kept(&vault.open_as(DEVICE, for_days(10))), 90);
    assert_eq!(kept(&vault.open_as(DEVICE, for_days(1095))), 1095);
}

#[test]
fn days_that_make_no_sense_are_none() {
    for (days, wanted) in [(json!(400), 400), (json!(3650), 3650), (json!(120.0), 120)]
        .into_iter()
        .chain([json!(0), json!(-5), json!(3651), json!(1.5), json!("400"), json!(null)].map(|days| (days, 90)))
    {
        let vault = Vault::new();
        let server = vault.open_as(DEVICE, for_days(30));
        server.compare();
        let known = json!({ "v": 1, "time": now_ms(), "days": days, "keeps": 1, "files": {} }).to_string();
        fs::write(vault.history().join(format!("known.{OTHER}.json")), known).unwrap();
        assert_eq!(longest_kept(&server), wanted, "{days}");
        assert!(!server.history.working().older);
    }
}

#[test]
fn the_first_look_writes_down_when_it_was() {
    let vault = Vault::new();
    vault.write("A.md", "one");
    let server = vault.open();
    let before = now_ms();
    server.compare();
    let since = vault.since();
    assert!((before..=now_ms()).contains(&since));
    let text = fs::read_to_string(vault.history().join(format!("since.{DEVICE}.json"))).unwrap();
    assert_eq!(text, format!(r#"{{"v":1,"time":{since}}}"#));
    // It stays, whatever happens then.
    server.save("A.md", "two", &ai());
    server.wait(5 * DAY);
    server.compare();
    server.history.recorder.sweep().unwrap();
    server_after(&vault, 5 * DAY).compare();
    assert_eq!(vault.since(), since);
}

/// The log of a day without changes looks like that of a day nobody looked.
#[test]
fn what_a_program_from_before_left_is_whole_from_its_oldest_line_on() {
    let write_down = |ago: i64| {
        let vault = Vault::new();
        let server = vault.open();
        server.compare();
        server.wait(-ago);
        let first = server.save("A.md", "one", &ai()).entry.unwrap();
        server.save("A.md", "two", &ai());
        drop(server);
        fs::remove_file(vault.history().join(format!("since.{DEVICE}.json"))).unwrap();
        vault.leaves(DEVICE, now_ms());
        let server = vault.open();
        server.compare();
        (vault, first.time)
    };
    let (vault, first) = write_down(20 * DAY);
    assert_eq!(vault.since(), first);
    // It kept no more than its days, and what is older was somebody's by hand.
    let (vault, _) = write_down(200 * DAY);
    assert!((vault.since() - (now_ms() - 90 * DAY)).abs() < MINUTE);
    // With no line at all, from when it last looked.
    let vault = Vault::new();
    vault.leaves(DEVICE, now_ms() - 3 * DAY);
    vault.open().compare();
    assert!((vault.since() - (now_ms() - 3 * DAY)).abs() < MINUTE);
    // Also when that look itself finds the first change there is a line for.
    let vault = Vault::new();
    vault.leaves(DEVICE, now_ms() - 3 * DAY);
    vault.write("New.md", "new");
    vault.open().compare();
    assert_eq!(vault.lines().len(), 1);
    assert!((vault.since() - (now_ms() - 3 * DAY)).abs() < MINUTE);
}

#[test]
fn a_program_from_before_takes_away_what_is_older_than_its_days() {
    let vault = Vault::new();
    let server = vault.open_as(DEVICE, for_days(1095));
    server.compare();
    let since = vault.since();
    all_wait(&[&server], 300 * DAY);
    server.compare();
    assert_eq!(vault.since(), since);
    // It was here ten days ago, and then this one looks again.
    vault.leaves(OTHER, now_ms() + 290 * DAY);
    server.history.recorder.sweep().unwrap();
    assert!((vault.since() - (now_ms() + 200 * DAY)).abs() < MINUTE);
    // One whose clock is ahead was here now at the latest.
    vault.leaves(OTHER, now_ms() + 3000 * DAY);
    let server = vault.open_as(DEVICE, for_days(1095));
    server.wait(300 * DAY);
    server.compare();
    assert!((vault.since() - (now_ms() + 210 * DAY)).abs() < MINUTE);
}

/// Written by a clock that was ahead.
#[test]
fn a_history_never_begins_later_than_now() {
    let vault = Vault::new();
    vault.open().compare();
    let file = vault.history().join(format!("since.{DEVICE}.json"));
    fs::write(&file, json!({ "v": 1, "time": now_ms() + 1000 * DAY }).to_string()).unwrap();
    let before = now_ms();
    vault.open().compare();
    assert!((before..=now_ms()).contains(&vault.since()), "{}", vault.since());
}

#[test]
fn when_a_history_began_counts_only_as_a_program_writes_it() {
    let vault = Vault::new();
    vault.open().compare();
    let first = vault.since();
    let server = vault.open();
    server.compare();
    server.wait(-20 * DAY);
    let old = server.save("A.md", "one", &ai()).entry.unwrap().time;
    drop(server);
    let said = [json!({ "time": first }), json!({ "v": 1, "time": -5 }), json!({ "v": 1, "time": 1.5 })];
    for said in said.into_iter().chain([json!({ "v": "1", "time": first }), json!(null)]) {
        fs::write(vault.history().join(format!("since.{DEVICE}.json")), said.to_string()).unwrap();
        vault.open().compare();
        assert_eq!(vault.since(), old, "{said}");
    }
}

/// Without the list of what was there nobody knows what happened meanwhile.
#[test]
fn a_history_begins_anew_where_the_list_is_lost() {
    let vault = Vault::new();
    vault.open().compare();
    fs::write(vault.history().join(format!("since.{DEVICE}.json")), r#"{"v":1,"time":1700000000000}"#).unwrap();
    fs::remove_file(vault.history().join(format!("known.{DEVICE}.json"))).unwrap();
    vault.write("A.md", "changed when nobody looked");
    let before = now_ms();
    vault.open().compare();
    assert!(vault.since() >= before);
}

#[test]
fn another_folder_in_the_place_of_this_one_is_asked_anew() {
    let vault = Vault::new();
    let server = vault.open_as(DEVICE, for_days(1095));
    server.compare();
    // Of the same length and age as the one that is there now, which says less.
    let list = |said: &str| format!(r#"{{"v":1,"time":{},{said},"files":{{}}}}"#, now_ms() - 20 * DAY);
    let file = vault.history().join(format!("known.{OTHER}.json"));
    let written = SystemTime::now() - Duration::from_secs(60);
    let write = |text: String| {
        fs::write(&file, text).unwrap();
        fs::File::options().write(true).open(&file).unwrap().set_modified(written).unwrap();
    };
    write(list(r#""days":90,"keeps":1"#));
    assert!(!server.history.working().older);
    fs::remove_dir_all(vault.history()).unwrap();
    fs::create_dir_all(vault.history()).unwrap();
    write(list(r#""daze":90,"keepz":1"#));
    fs::write(vault.history().join(format!("since.{DEVICE}.json")), r#"{"v":1,"time":5}"#).unwrap();
    let known = list(r#""days":1095,"keeps":1"#);
    fs::write(vault.history().join(format!("known.{DEVICE}.json")), known).unwrap();
    server.history.recorder.catch_up(true);
    assert!(server.history.working().older);
    assert!((vault.since() - (now_ms() - 110 * DAY)).abs() < MINUTE);
}

/// The list, once written, says no more that a program from before was here.
#[test]
fn a_list_that_could_not_be_written_changes_nothing_of_what_was_said() {
    let vault = Vault::new();
    vault.leaves(DEVICE, now_ms() - 20 * DAY);
    fs::write(vault.history().join(format!("since.{DEVICE}.json")), r#"{"v":1,"time":5}"#).unwrap();
    let known = vault.history().join(format!("known.{DEVICE}.json"));
    let server = vault.open();
    server.history.recorder.tick();
    // Nothing is put in the place of a folder.
    fs::remove_file(&known).unwrap();
    fs::create_dir_all(known.join("in the way")).unwrap();
    server.compare();
    assert!((vault.since() - (now_ms() - 110 * DAY)).abs() < MINUTE, "said first: {}", vault.since());
    let since = vault.since();
    fs::write(vault.history().join(format!("since.{DEVICE}.json")), r#"{"v":1,"time":5}"#).unwrap();
    fs::remove_dir_all(&known).unwrap();
    server.compare();
    assert_eq!(vault.said(&format!("known.{DEVICE}.json"))["keeps"], 1);
    assert_eq!(vault.since(), since, "still known");
}

/// Whoever clears up on a full disk has to write first.
#[test]
fn a_full_disk_gets_room_again() {
    for is_there in [true, false] {
        let vault = Vault::new();
        let server = vault.open();
        // Two weeks of one month, of which the first is too old.
        let (began, _) = files::span_of(&files::month_of(now_ms() - 100 * DAY)).unwrap();
        server.wait(began + DAY - server.history.recorder.now());
        server.compare();
        server.save("A.md", "too old", &ai());
        let old = server.remove("A.md", &ai()).entry.unwrap();
        vault.made_at("too old", old.time);
        server.wait(10 * DAY);
        let young = server.save("B.md", "young", &ai()).entry.unwrap();
        server.wait(began + 95 * DAY - server.history.recorder.now());
        let since = vault.history().join(format!("since.{DEVICE}.json"));
        if is_there {
            fs::write(&since, r#"{"v":1,"time":1500000000000}"#).unwrap();
        } else {
            fs::remove_file(&since).unwrap();
        }
        let recorder = &server.history.recorder;
        recorder.folder.full.store(true, Ordering::Relaxed);
        recorder.sweep().unwrap();
        assert!(!recorder.folder.full.load(Ordering::Relaxed));
        assert!(!vault.keeps("too old") && vault.keeps("young"));
        assert!(vault.lines().len() == 1 && vault.lines()[0].contains(&young.id), "{:?}", vault.lines());
        assert_eq!(vault.since(), old.time + 1);
    }
}

/// The disk may be full before the folder was gone through once.
#[test]
fn a_disk_that_is_full_from_the_start_gets_room_again() {
    for is_known in [true, false] {
        let vault = Vault::new();
        vault.write("A.md", "one");
        let first = vault.open();
        first.wait(-95 * DAY);
        first.compare();
        first.save("B.md", "too old", &ai());
        let old = first.remove("B.md", &ai()).entry.unwrap();
        vault.made_at("too old", old.time);
        drop(first);
        let known = vault.history().join(format!("known.{DEVICE}.json"));
        if is_known {
            // It says what it did more than a day ago, so its clock is right.
            server_after(&vault, -DAY - HOUR).compare();
        } else {
            fs::remove_file(&known).unwrap();
            fs::remove_file(vault.history().join(format!("since.{DEVICE}.json"))).unwrap();
        }
        vault.write("New.md", "new");
        let before = fs::read(&known).ok();
        let server = vault.open();
        let folder = &server.history.recorder.folder;
        folder.full.store(true, Ordering::Relaxed);
        server.compare();
        assert_eq!(fs::read(&known).ok(), before);
        // Told as it is where there is none yet, or the list would be written, and
        // nothing would say any more that a program from before was here.
        if !is_known {
            assert!(files::is_full(&server.history.recorder.note_since(None).unwrap_err()));
        }
        for _ in 0..12 {
            server.wait(MINUTE);
            server.tick();
        }
        assert!(!folder.full.load(Ordering::Relaxed) && !vault.keeps("too old"));
        assert_ne!(fs::read(&known).ok(), before);
        // What there was no room to write down is found by the next look.
        server.compare();
        assert!(vault.said(&format!("known.{DEVICE}.json"))["files"]["New.md"].is_string());
        assert_eq!(server.story(), if is_known { vec!["outside create New.md late"] } else { vec![] });
        assert!(server.history.working().working);
    }
}

/// For a minute, or because a battery is empty. Then everything would be too old.
#[test]
fn a_clock_that_is_far_ahead_takes_nothing_away_at_once() {
    let vault = Vault::new();
    let first = vault.open();
    first.compare();
    first.save("A.md", "one", &ai());
    drop(first);
    let server = server_after(&vault, 400 * DAY);
    server.compare();
    let tick_after = |ms: i64| {
        server.wait(ms);
        server.tick();
        vault.lines().len()
    };
    assert_eq!(tick_after(2 * MINUTE), 1);
    assert_eq!(tick_after(12 * HOUR), 1);
    // It is right again: what is due now goes by it.
    server.wait(-400 * DAY);
    assert_eq!((tick_after(MINUTE), tick_after(DAY)), (1, 1));
    // Ahead while it runs, and it still says so a day later.
    assert_eq!((tick_after(400 * DAY), tick_after(DAY / 2)), (1, 1));
    assert_eq!(tick_after(DAY / 2 + MINUTE), 0);
}

/// Or a start on the same day would take that clock for right, and a minute later
/// all was gone.
#[test]
fn a_clock_that_is_far_ahead_is_not_gone_by_after_another_start_either() {
    let vault = Vault::new();
    let first = vault.open();
    first.compare();
    let began = first.history.recorder.now();
    first.save("A.md", "one", &ai());
    drop(first);
    let doubted = || vault.said(&format!("known.{DEVICE}.json")).get("doubted").cloned();
    let started_after = |ms: i64| {
        let server = server_after(&vault, ms);
        server.compare();
        server.tick();
        server.wait(2 * MINUTE);
        server.tick();
        drop(server);
        vault.lines().len()
    };
    assert_eq!(started_after(400 * DAY), 1);
    assert_eq!(started_after(400 * DAY + 12 * HOUR), 1);
    let said = doubted().unwrap();
    assert!((began..began + HOUR).contains(&said["seen"].as_i64().unwrap()), "{said}");
    assert!((began + 400 * DAY..began + 400 * DAY + HOUR).contains(&said["since"].as_i64().unwrap()), "{said}");
    // A clock that is put right by a little says no more than before.
    assert_eq!(started_after(400 * DAY - HOUR), 1);
    assert_eq!(started_after(400 * DAY + 12 * HOUR), 1);
    // A day after that it still says so.
    assert_eq!(started_after(401 * DAY), 0);
    assert_eq!(doubted(), None);
}

/// What was written down while it was ahead says when that was, and no more.
#[test]
fn a_clock_is_gone_by_again_as_soon_as_it_is_right() {
    let vault = Vault::new();
    let first = vault.open();
    first.wait(-100 * DAY);
    first.compare();
    first.save("A.md", "one", &ai());
    first.wait(100 * DAY);
    first.save("A.md", "two", &ai());
    drop(first);
    let ahead = server_after(&vault, 400 * DAY);
    ahead.compare();
    ahead.save("B.md", "three", &ai());
    drop(ahead);
    assert_eq!(vault.lines().len(), 3);
    let server = server_after(&vault, 0);
    server.compare();
    server.tick();
    server.wait(2 * MINUTE);
    server.tick();
    assert_eq!(vault.lines().len(), 2);
}

#[test]
fn what_goes_for_its_age_is_written_down_first() {
    let vault = Vault::new();
    let server = vault.open();
    server.wait(-200 * DAY);
    server.compare();
    server.save("A.md", "one", &ai());
    // Of one month the first part is too old, and the rest is not.
    let (began, over) = files::span_of(&files::month_of(now_ms() - 100 * DAY)).unwrap();
    server.wait(began + DAY - server.history.recorder.now());
    let old = server.save("A.md", "two", &ai()).entry.unwrap();
    server.wait(over - DAY - server.history.recorder.now());
    let young = server.save("A.md", "three", &ai()).entry.unwrap();
    server.wait(began + 95 * DAY - server.history.recorder.now());
    server.history.recorder.sweep().unwrap();
    assert_eq!(vault.lines().len(), 1);
    assert_eq!(vault.since(), old.time + 1);
    // Then that month goes whole.
    server.wait(over + 91 * DAY - server.history.recorder.now());
    server.history.recorder.sweep().unwrap();
    assert!(vault.lines().is_empty() && young.time < over);
    assert_eq!(vault.since(), over);
}

/// Or a note somebody erased on a PC with few days would be there again for one
/// with many.
#[test]
fn what_was_erased_stays_so_for_as_long_as_anybody_keeps_lines() {
    let vault = Vault::new();
    let (server, other) = (vault.open_as(DEVICE, for_days(30)), vault.open_as(OTHER, for_days(400)));
    server.compare();
    other.compare();
    other.save("A.md", "secret", &ai());
    other.save("A.md", "plain", &ai());
    other.save("B.md", "else", &ai());
    assert_eq!(server.history.forget("A.md", &person(), &|_, _| true).unwrap(), 2);
    server.save("B.md", "mine", &ai());
    assert_eq!(other.story(), ["robot create B.md", "robot edit B.md"]);

    all_wait(&[&server, &other], 150 * DAY);
    server.history.recorder.sweep().unwrap();
    let own: Vec<String> = vault.lines().into_iter().filter(|line| line.contains(r#""action":"forget""#)).collect();
    assert_eq!(own.len(), 1);
    assert_eq!(other.story(), ["robot create B.md", "robot edit B.md"], "and nothing of the note that was erased");
    let month = files::month_of(now_ms());
    // A PC that is gone leaves its own as long.
    all_wait(&[&other], 100 * DAY);
    other.history.recorder.sweep().unwrap();
    assert!(vault.has(&format!("{month}.{DEVICE}.ndjson")));
    all_wait(&[&server, &other], 300 * DAY);
    other.history.recorder.sweep().unwrap();
    assert!(vault.lines().is_empty(), "{:?}", vault.lines());
}
