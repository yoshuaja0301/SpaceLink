//! What must hold whatever is in the folder and whatever happens on the way.

mod common;

use std::cell::Cell;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::{DATE, INTO, Memory, bring_in, fill, look, vault};
use spacelink_import::{Import, NotPut};

fn at(path: &str) -> String {
    format!("{INTO}/{path}")
}

/// Every file of a folder with what it holds and its times, to the last one.
fn all_of(folder: &Path) -> BTreeMap<String, (Vec<u8>, Vec<std::time::SystemTime>)> {
    let mut all = BTreeMap::new();
    let mut open = vec![folder.to_path_buf()];
    while let Some(folder) = open.pop() {
        // The times first: the test reads the files too.
        for entry in fs::read_dir(&folder).unwrap().map(Result::unwrap) {
            let info = fs::symlink_metadata(entry.path()).unwrap();
            let mut times = vec![info.modified().unwrap()];
            if info.is_dir() {
                open.push(entry.path());
            } else if cfg!(target_os = "linux") {
                times.push(info.accessed().unwrap());
            }
            all.insert(entry.path().to_string_lossy().into_owned(), (Vec::new(), times));
        }
    }
    for (path, (bytes, _)) in &mut all {
        *bytes = fs::read(path).unwrap_or_default();
    }
    all
}

#[test]
fn only_reads_the_folder() {
    let folder = vault(&[("A.md", b"[[B]]"), ("x/B.md", b"[[../A]]"), (".trash/Old.md", b"old"), ("p.png", b"p")]);
    // As if they were read long ago, so that a new reading would show.
    for path in ["A.md", "x/B.md", "p.png", ".trash/Old.md", ".obsidian/app.json"] {
        let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(90 * 86_400);
        let times = fs::FileTimes::new().set_accessed(long_ago).set_modified(long_ago);
        fs::File::options().write(true).open(folder.path().join(path)).unwrap().set_times(times).unwrap();
    }
    let before = all_of(folder.path());
    for path in ["A.md", "x/B.md", "p.png", ".trash/Old.md", ".obsidian/app.json"] {
        let long_ago = before[&folder.path().join(path).to_string_lossy().into_owned()].1.clone();
        let times = fs::FileTimes::new().set_accessed(*long_ago.last().unwrap()).set_modified(long_ago[0]);
        fs::File::options().write(true).open(folder.path().join(path)).unwrap().set_times(times).unwrap();
    }

    let target = Memory::default();
    let ended = bring_in(folder.path(), &target);

    assert_eq!((ended.copied, ended.of, ended.stopped), (3, 3, None));
    assert_eq!(all_of(folder.path()), before);
    let report = target.text(&at("Import report.md"));
    assert!(report.contains("- `.obsidian/`") && report.contains("- `.trash/`"), "{report}");
    assert!(!target.all().keys().any(|path| path.contains("Old") || path.contains("app.json")));
}

#[test]
fn keeps_every_byte_that_need_not_change() {
    let files: [(&str, &[u8]); 9] = [
        ("Windows.md", b"\xef\xbb\xbf---\r\ntags: [a]\r\n---\r\n[[Mac]]  \r\n\tx\r\n\r\n"),
        ("Mac.md", b"one\rtwo\r[[Windows]]"),
        ("Latin.md", b"caf\xe9 [[../nowhere/Windows]]"),
        ("Wide.md", b"\xff\xfeA\x00\n\x00"),
        ("Empty.md", b""),
        ("Zero.md", b"a\x00b [[Mac]]"),
        ("Broken.canvas", b"{\"nodes\": ["),
        ("Empty.canvas", b""),
        ("odd.bin", b"\x00\xff\x00"),
    ];
    let folder = vault(&files);
    let target = Memory::default();
    bring_in(folder.path(), &target);
    for (path, bytes) in files {
        assert_eq!(target.all()[&at(path)], bytes, "{path}");
    }
    let report = target.text(&at("Import report.md"));
    assert!(report.contains("UTF-8 (2)") && report.contains("Latin.md") && report.contains("Wide.md"), "{report}");
}

#[test]
fn changes_only_the_target_of_a_link() {
    let text =
        "\u{feff}---\r\nup: \"[[Top/Plan|p]]\"\r\n---\r\nOne  \r\n[[Top/Plan]]\ttwo\n[[ Top/Plan#A b | words ]]\r\n";
    // One that starts at the folder of its note is right wherever the whole folder is.
    let near = text.replace("Top/", "../Top/");
    let folder = vault(&[
        ("Top/Plan.md", b"top"),
        ("Work/Plan.md", b"work"),
        ("Work/Note.md", text.as_bytes()),
        ("Work/Near.md", near.as_bytes()),
    ]);
    let target = Memory::default();
    bring_in(folder.path(), &target);
    let plan = at("Top/Plan");
    assert_eq!(
        target.text(&at("Work/Note.md")),
        format!(
            "\u{feff}---\r\nup: \"[[{plan}|p]]\"\r\n---\r\nOne  \r\n[[{plan}|Top/Plan]]\ttwo\n[[ {plan}#A b | words ]]\r\n"
        )
    );
    assert_eq!(target.text(&at("Work/Near.md")), near);
}

#[test]
fn takes_a_new_folder_each_time() {
    let folder = vault(&[("A.md", b"a")]);
    let target = Memory::with(&[(&at("x.md"), "here before")]);
    assert_eq!(bring_in(folder.path(), &target).into, format!("{INTO} 2"));
    assert_eq!(bring_in(folder.path(), &target).into, format!("{INTO} 3"));
    assert_eq!(target.text(&at("x.md")), "here before");
    let texts: Vec<_> = target.all().into_keys().filter(|path| path.ends_with("A.md")).collect();
    assert_eq!(texts, [format!("{INTO} 2/A.md"), format!("{INTO} 3/A.md")]);

    let into = |into: &str| Import::look(folder.path(), Path::new("/no"), &target, Some(into), DATE, &|| false);
    assert_eq!(into("From Obsidian/2026/").unwrap().folder(), "From Obsidian/2026");
    for wrong in ["", "/", "../out", ".hidden", "a/.b", "a:b", "a/con", "node_modules/a", INTO, "imported"] {
        assert!(into(wrong).is_err(), "{wrong:?}");
    }
}

#[test]
fn never_writes_over_what_came_between_the_look_and_the_copy() {
    let folder = vault(&[("A.md", b"mine [[B]]"), ("B.md", b"b"), ("z.png", b"z")]);
    let target = Memory::default();
    let import = look(folder.path(), &target).unwrap();
    // Not the folder of the import, which would be refused, but a name in it.
    *target.before.borrow_mut() = Some(Box::new(|target: &Memory, nth, _: &str| {
        if nth == 1 {
            target.set(&at("a.MD"), "theirs");
        }
        None
    }));
    let ended = import.bring_in(&target, &|_, _| {}, &|| false).unwrap();
    assert_eq!((ended.copied, ended.of), (3, 3));
    assert_eq!(target.text(&at("a.MD")), "theirs");
    assert_eq!(target.text(&at("A 2.md")), "mine [[B]]");
    let report = target.text(&at("Import report.md"));
    assert!(report.contains(&format!("`A.md` is `{}` now", at("A 2.md"))), "{report}");
}

#[test]
fn two_at_once_never_share_a_folder() {
    let folder = vault(&[("A.md", b"a")]);
    let target = Memory::default();
    let first = look(folder.path(), &target).unwrap();
    let second = look(folder.path(), &target).unwrap();
    assert_eq!(first.folder(), second.folder());
    first.bring_in(&target, &|_, _| {}, &|| false).unwrap();
    let before = target.all();
    let refused = second.bring_in(&target, &|_, _| {}, &|| false).unwrap_err();
    assert!(refused.0.contains("Nothing was copied"), "{refused}");
    assert_eq!(target.all(), before);
}

#[test]
fn tells_how_far_it_came() {
    let folder = vault(&[("A.md", b"a"), ("B.md", b"b"), ("C.md", b"c"), ("D.md", b"d")]);
    let target = Memory::default();
    let done = AtomicUsize::new(0);
    let ended = look(folder.path(), &target)
        .unwrap()
        .bring_in(&target, &|copied, _| done.store(copied, Ordering::Relaxed), &|| done.load(Ordering::Relaxed) == 2)
        .unwrap();
    assert_eq!((ended.copied, ended.of, ended.stopped.is_some()), (2, 4, true));
    assert_eq!(target.all().len(), 3);
    assert!(target.text(&ended.report).contains("Stopped: 2 of 4 files"));

    // The server is gone: the report says since the start that it is not finished.
    let target = Memory::default();
    *target.before.borrow_mut() = Some(Box::new(|target: &Memory, nth, _: &str| {
        (nth >= 3).then(|| {
            target.files.borrow_mut().entry(at("Import report.md")).and_modify(|report| report.push(b' '));
            NotPut::Over("The disk is full.".into())
        })
    }));
    let ended = look(folder.path(), &target).unwrap().bring_in(&target, &|_, _| {}, &|| false).unwrap();
    assert_eq!((ended.copied, ended.stopped.as_deref(), ended.report_written), (1, Some("The disk is full."), false));
    assert!(target.text(&at("Import report.md")).contains("Not finished."));
}

#[test]
fn a_report_somebody_wrote_in_stays() {
    let folder = vault(&[("A.md", b"a")]);
    let target = Memory::default();
    *target.before.borrow_mut() = Some(Box::new(|target: &Memory, nth, _: &str| {
        if nth == 2 {
            target.set(&at("Import report.md"), "my own words");
        }
        None
    }));
    let ended = bring_in(folder.path(), &target);
    assert_eq!(ended.report, at("Import report 2.md"));
    assert_eq!(target.text(&at("Import report.md")), "my own words");
}

#[test]
fn names_what_does_not_come() {
    let large = vec![b'x'; 33 * 1024 * 1024];
    let folder = vault(&[
        ("A.md", b"[[film.mkv]] [[Refused]] [[Gone]]"),
        ("film.mkv", &large),
        ("Refused.md", b"no"),
        ("Gone.md", b"g"),
    ]);
    let target = Memory::default();
    let import = look(folder.path(), &target).unwrap();
    assert_eq!((import.counts().too_large, import.counts().by_name, import.counts().files()), (1, 1, 3));
    fs::remove_file(folder.path().join("Gone.md")).unwrap();
    *target.before.borrow_mut() = Some(Box::new(|_: &Memory, _, path: &str| {
        path.ends_with("Refused.md").then(|| NotPut::Refused("The name is not allowed.".into()))
    }));
    let ended = import.bring_in(&target, &|_, _| {}, &|| false).unwrap();
    assert_eq!((ended.copied, ended.of, ended.stopped), (1, 3, None));
    let report = target.text(&at("Import report.md"));
    for line in [
        "### Files over 32 MB (1)\n\n- `film.mkv`",
        "- `Refused.md`: The name is not allowed.",
        "### What could not be read (1)\n\n- `Gone.md`: ",
        "`[[film.mkv]]` in `Imported/Obsidian 2026-12-24/A.md` led to `film.mkv`",
        &format!("- `{}`\n", at("Refused.md")),
    ] {
        assert!(report.contains(line), "{line}\n{report}");
    }
}

#[cfg(unix)]
#[test]
fn follows_no_link_in_the_file_system() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let outside = tempfile::tempdir().unwrap();
    fill(outside.path(), &[("Secret.md", b"secret")]);
    let folder = vault(&[("A.md", b"a"), ("locked/B.md", b"b"), ("Shut.md", b"s")]);
    symlink(outside.path(), folder.path().join("Outside")).unwrap();
    symlink(outside.path().join("Secret.md"), folder.path().join("Secret.md")).unwrap();
    symlink(folder.path(), folder.path().join("Round")).unwrap();
    symlink("/nowhere", folder.path().join("Dangling.md")).unwrap();
    let pipe = std::ffi::CString::new(folder.path().join("pipe.md").to_str().unwrap()).unwrap();
    // SAFETY: the path ends in a zero, and nothing keeps it.
    assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
    fs::set_permissions(folder.path().join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
    fs::set_permissions(folder.path().join("Shut.md"), fs::Permissions::from_mode(0o000)).unwrap();
    // Who is root reads those too.
    let is_root = fs::read(folder.path().join("Shut.md")).is_ok();

    let target = Memory::default();
    let ended = bring_in(folder.path(), &target);
    assert_eq!(ended.copied, if is_root { 3 } else { 1 });
    assert!(!target.all().values().any(|bytes| bytes == b"secret"));
    let report = target.text(&at("Import report.md"));
    assert!(report.contains("### Links in the file system (4)"), "{report}");
    assert!(report.contains("- `pipe.md`: it is no ordinary file"), "{report}");
    assert!(is_root || (report.contains("- `locked/`: ") && report.contains("- `Shut.md`: ")), "{report}");
    fs::set_permissions(folder.path().join("locked"), fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[test]
fn gives_names_that_every_system_allows() {
    let names = [
        "a:b.md",
        "a?b.md",
        "A-b.md",
        "con.md",
        "ends. /x.md",
        "x\\y.png",
        "q*/n.md",
        "q-",
        "Me\u{301}.md",
        "[b] #1.md",
    ];
    let texts: Vec<String> = names.iter().map(|name| format!("this is {name}")).collect();
    let mut files: Vec<(&str, &[u8])> = names.iter().zip(&texts).map(|(name, text)| (*name, text.as_bytes())).collect();
    let links = b"[[a:b]] [[a?b]] [[A-b]] [[con]] [n](q*/n.md) [[M\xc3\xa9]] [one](%5Bb%5D%20%231.md)";
    files.push(("Links.md", links));
    let folder = vault(&files);
    let target = Memory::default();
    bring_in(folder.path(), &target);
    let all = target.all();
    for (name, text) in names.iter().zip(&texts) {
        let came: Vec<_> = all.iter().filter(|(_, bytes)| *bytes == text.as_bytes()).collect();
        assert_eq!(came.len(), 1, "{name}: {:?}", all.keys());
    }
    for path in all.keys() {
        assert!(!path.contains([':', '?', '*', '\\']) && !path.contains(" /"), "{path}");
        assert!(!spacelink_server::vault::windows_refuses(path.rsplit('/').next().unwrap()), "{path}");
    }
    assert!(all.contains_key(&at("M\u{e9}.md")), "{:?}", all.keys());
    let links = target.text(&at("Links.md"));
    // `n.md` is found by its name, wherever it is.
    assert_eq!(
        links,
        "[[a-b 2|a:b]] [[a-b 3|a?b]] [[A-b]] [[con_|con]] [n](q*/n.md) [[M\u{e9}]] [one](%5Bb%5D%20%231.md)"
    );
}

#[test]
fn refuses_a_folder_with_the_notes() {
    let notes = tempfile::tempdir().unwrap();
    fill(notes.path(), &[("Sub/A.md", b"a")]);
    let target = Memory::default();
    let look = |folder: &Path, notes: &Path| {
        Import::look(folder, notes, &target, None, DATE, &|| false).err().map(|refusal| refusal.0)
    };
    let refusal = Some("This folder holds your SpaceLink notes or is in them. Choose another.".to_string());
    let sub = notes.path().join("Sub");
    assert_eq!(look(notes.path(), notes.path()), refusal);
    assert_eq!(look(&sub, notes.path()), refusal);
    assert_eq!(look(notes.path(), &sub), refusal);
    #[cfg(unix)]
    {
        let elsewhere = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(&sub, elsewhere.path().join("Link")).unwrap();
        assert_eq!(look(&elsewhere.path().join("Link"), notes.path()), refusal);
    }
    assert!(look(&notes.path().join("gone"), &sub).unwrap().contains("not there"));
    let empty = vault(&[("a.png", b"a")]);
    assert!(look(empty.path(), notes.path()).unwrap().contains("no notes"));
}

#[test]
fn says_when_it_is_only_a_part() {
    let folder = vault(&[("Work/A.md", b"a")]);
    let target = Memory::default();
    let import = look(&folder.path().join("Work"), &target).unwrap();
    let name = folder.path().file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!((import.counts().has_settings, import.counts().part_of.clone()), (false, Some(name)));
    let import = look(folder.path(), &target).unwrap();
    assert_eq!((import.counts().has_settings, import.counts().part_of.clone()), (true, None));
}

#[test]
fn links_that_were_here_lead_where_they_led() {
    let folder =
        vault(&[("Plan.md", b"[[Plan]]"), ("Ideas.md", b"---\naliases: [Dream]\n---\n[[Plan]]"), ("New.md", b"n")]);
    // The path of `Plan` here is long, so the one that comes would be nearer to `Top`.
    let target = Memory::with(&[
        ("Top.md", "[[Plan]] [[New]] [p](Plan.md)"),
        ("Projects/Of last year/In the garden/Plan.md", "deep"),
        ("Projects/Of last year/In the garden/Sleep.md", "---\naliases: Dream\n---\n[[Dream]]"),
        ("Look.base", "filters: file.hasLink(\"Plan\")"),
    ]);
    let before = target.all();
    let ended = bring_in(folder.path(), &target);
    let after = target.all();
    before.iter().for_each(|(path, bytes)| assert_eq!(&after[path], bytes));
    assert!(after.contains_key(&at("Plan 2.md")), "{:?}", after.keys());
    assert_eq!(target.text(&at("Plan 2.md")), "[[Plan 2|Plan]]");
    let report = target.text(&ended.report);
    assert!(report.contains(&format!("- `New` in `Top.md` leads to `{}`", at("New.md"))), "{report}");
}

/// A name with a `'` in it must not end the quotes it is written in.
#[test]
fn a_base_can_be_read_after_the_names_in_it_were_changed() {
    let base = "filters:\n  and:\n    - '!file.hasLink(\"Plan\")'\n    - 'file.inFolder(\"Ben''s\")'\n    \
                - file.inFolder(\"Ben's\")\n    - author == '[[Plan]]'\n    - \"author == \\\"[[Plan]]\\\"\"\n    \
                - 'author == \"[[Ben''s/Plan|P]]\"'\n    - [file.hasLink(\"Plan\")]\n";
    let folder = vault(&[
        ("Ben's/Plan.md", b"a"),
        ("Ben's/Mine.base", base.as_bytes()),
        ("Plan.md", b"b"),
        ("C, x/Deep.md", b"c"),
        ("C, x/Its.base", b"a: [file.hasLink(\"Deep\")]\nb: ['file.hasLink(\"Deep\")']\n"),
        ("Deep.md", b"d"),
    ]);
    let target = Memory::default();
    let ended = bring_in(folder.path(), &target);
    assert_eq!(
        target.text(&format!("{INTO}/Ben's/Mine.base")),
        format!(
            "filters:\n  and:\n    - '!file.hasLink(\"{INTO}/Ben''s/Plan\")'\n    - 'file.inFolder(\"{INTO}/Ben''s\")'\n    \
             - file.inFolder(\"{INTO}/Ben's\")\n    - author == '[[Plan]]'\n    \
             - \"author == \\\"[[{INTO}/Ben's/Plan]]\\\"\"\n    - 'author == \"[[{INTO}/Ben''s/Plan|P]]\"'\n    \
             - [file.hasLink(\"{INTO}/Ben's/Plan\")]\n"
        )
    );
    // What cannot be written there without quotes of its own is told.
    assert_eq!(
        target.text(&format!("{INTO}/C, x/Its.base")),
        format!("a: [file.hasLink(\"Deep\")]\nb: ['file.hasLink(\"{INTO}/C, x/Deep\")']\n")
    );
    let report = target.text(&ended.report);
    for name in ["Ben's/Mine", "C, x/Its"] {
        assert!(report.contains(&format!("- `{INTO}/{name}.base`. It works with the names of folders")), "{report}");
    }
}

#[test]
fn a_base_in_a_sample_of_code_stays_and_one_in_a_quote_does_not() {
    let sample =
        "````md\n```base\nfilters: file.inFolder(\"A\")\n```\n````\n\n~~~\n```base\nfile.inFolder(\"A\")\n~~~\n";
    let note = format!("{sample}\n> ```base\n> filters:\n>   and:\n>     - 'file.inFolder(\"A\")'\n> ```\n");
    let folder = vault(&[("A/Plan.md", b"a"), ("Note.md", note.as_bytes())]);
    let target = Memory::default();
    bring_in(folder.path(), &target);
    assert_eq!(
        target.text(&format!("{INTO}/Note.md")),
        format!("{sample}\n> ```base\n> filters:\n>   and:\n>     - 'file.inFolder(\"{INTO}/A\")'\n> ```\n")
    );
}

/// A stick that is pulled out: not each of the files that are left one by one.
#[test]
fn it_ends_when_the_folder_goes_halfway() {
    let names: Vec<String> = (0..300).map(|i| format!("Note {i:03}.md")).collect();
    let files: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), b"a".as_slice())).collect();
    let folder = vault(&files);
    let away = folder.path().with_extension("away");
    let target = Memory::default();
    let import = look(folder.path(), &target).unwrap();
    let copied = Cell::new(0);
    let gone = |done, _| {
        copied.set(done);
        if done == 100 {
            fs::rename(folder.path(), &away).unwrap();
        }
    };
    let ended = import.bring_in(&target, &gone, &|| false).unwrap();
    fs::rename(&away, folder.path()).unwrap();
    assert_eq!((ended.copied, copied.get()), (100, 100));
    assert_eq!(ended.stopped.as_deref(), Some("The Obsidian folder is not there any more."));
    assert!(target.text(&ended.report).contains("Stopped: 100 of 300 files"));
}

/// Files that go one by one cost no more than others.
#[test]
fn many_files_that_cannot_be_read_do_not_hold_it_up() {
    let names: Vec<String> = (0..6000).map(|i| format!("P/{i}.png")).collect();
    let mut files: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), b"a".as_slice())).collect();
    files.push(("Note.md", b"![[7.png]]"));
    let folder = vault(&files);
    let target = Memory::default();
    let import = look(folder.path(), &target).unwrap();
    names.iter().for_each(|name| fs::remove_file(folder.path().join(name)).unwrap());
    let begun = std::time::Instant::now();
    let ended = import.bring_in(&target, &|_, _| {}, &|| false).unwrap();
    assert!(begun.elapsed().as_secs() < 20, "{:?}", begun.elapsed());
    assert_eq!((ended.copied, ended.of, ended.doubts), (1, 6001, 1));
    let report = target.text(&ended.report);
    assert!(report.contains("led to `P/7.png`"), "{report}");
}

#[test]
fn a_file_that_is_only_in_the_cloud_is_named() {
    let folder = vault(&[("Note.md", b"[[Away]]"), ("A/.Away.md.icloud", b"bplist"), (".icloud", b"")]);
    let target = Memory::default();
    let import = look(folder.path(), &target).unwrap();
    assert_eq!(import.counts().unreadable, 1);
    let ended = import.bring_in(&target, &|_, _| {}, &|| false).unwrap();
    let report = target.text(&ended.report);
    assert!(report.contains("- `A/Away.md`: it is in iCloud and not on this PC"), "{report}");
    assert!(report.contains("led to `A/Away.md`"), "{report}");
}

#[test]
fn a_long_name_still_fits_with_a_number() {
    let (small, large) = ("é".repeat(126) + ".md", "É".repeat(126) + ".md");
    let folder = vault(&[(&small, b"1"), (&large, b"2")]);
    let target = Memory::default();
    bring_in(folder.path(), &target);
    let names: Vec<String> = target.all().into_keys().collect();
    assert_eq!(names.len(), 3);
    assert!(
        names.iter().all(|path| path.rsplit('/').next().unwrap().len() <= 255 && path.ends_with(".md")),
        "{names:?}"
    );
}

/// A Mac types `é` as two characters.
#[test]
fn the_new_folder_may_be_typed_on_a_mac() {
    let folder = vault(&[("Note.md", b"a")]);
    let target = Memory::default();
    let import = Import::look(folder.path(), Path::new("/no"), &target, Some("Ide\u{301}es"), DATE, &|| false).unwrap();
    assert_eq!(import.folder(), "Id\u{e9}es");
}

#[test]
fn a_very_long_line_of_links_takes_no_time() {
    let line = "[[A]] ".repeat(20_000);
    let folder = vault(&[("x/A.md", b"a"), ("A.md", b"b"), ("x/Note.md", line.as_bytes())]);
    let target = Memory::default();
    let begun = std::time::Instant::now();
    bring_in(folder.path(), &target);
    assert!(begun.elapsed().as_secs() < 15, "{:?}", begun.elapsed());
}

#[test]
fn words_that_only_look_like_a_link_stay() {
    let words = "[Anna]: Plan is late\n\ntext\n[Bob]: Plan\n\n    [Eve]: Plan\n";
    let hub = format!("{words}\n[plan]: Plan \"t\"\n");
    let folder = vault(&[("A/Hub.md", hub.as_bytes()), ("B/Plan.md", b"theirs")]);
    let target = Memory::with(&[("Plan.md", "ours")]);
    bring_in(folder.path(), &target);
    assert_eq!(target.text(&at("A/Hub.md")), format!("{words}\n[plan]: {}/B/Plan \"t\"\n", INTO.replace(' ', "%20")));
}

#[test]
fn writes_no_link_that_does_not_read_back() {
    let hub = "[[Plan]] [[Later]] [a](Later.md) [[One]] ![[x.png]]\n";
    let files: [(&str, &[u8]); 6] = [
        ("Hub.md", hub.as_bytes()),
        // Its name can be said, its folder cannot.
        ("C#/Plan.md", b"---\naliases: [Two]\n---\n"),
        ("D/a [b].md", b"---\naliases: [Later]\n---\n"),
        ("E/C# n.md", b"---\naliases: [One, C]\n---\n"),
        ("#F/x.png", b"theirs"),
        ("Z.md", b"[[Two]]"),
    ];
    let folder = vault(&files);
    let target = Memory::with(&[("Plan.md", "ours"), ("Later.md", "ours"), ("One.md", "ours"), ("x.png", "ours")]);
    bring_in(folder.path(), &target);
    let wanted = "[[Plan]] [[Later]] [a](a%20%5Bb%5D.md) [[One]] ![[IN/#F/x.png]]\n".replace("IN", INTO);
    assert_eq!(target.text(&at("Hub.md")), wanted);
    let report = target.text(&at("Import report.md"));
    for link in ["[[Plan]]", "[[Later]]", "[[One]]"] {
        assert!(report.contains(&format!("`{link}` in ")), "{link}: {report}");
    }
}

#[test]
fn begins_no_code_and_no_comment_with_a_path() {
    let hub = "[[Plan]] [a](<Plan.md>) [[Log]] and `x` %%y%%\n";
    let folder = vault(&[("Hub.md", hub.as_bytes()), ("a`b/Plan.md", b"theirs"), ("c%%d/Log.md", b"theirs")]);
    let target = Memory::with(&[("Plan.md", "ours"), ("Log.md", "ours")]);
    bring_in(folder.path(), &target);
    let wanted = "[[Plan]] [a](<IN/a%60b/Plan.md>) [[Log]] and `x` %%y%%\n".replace("IN", INTO);
    assert_eq!(target.text(&at("Hub.md")), wanted);
}

#[test]
fn changes_only_the_path_in_a_property() {
    let lines = [
        (r#"a: "[[Plan^b1|R\xE9sum\xE9 \"c\"]]""#, r#"a: "[[IN/B/Plan^b1|R\xE9sum\xE9 \"c\"]]""#),
        (r#"b: "[[C# n.pdf|\"c\" \/ \\]]""#, r#"b: "[[IN/B/C# n.pdf|\"c\" \/ \\]]""#),
        ("c: '[[ Plan |It''s]]'", "c: '[[ IN/B/Plan |It''s]]'"),
        ("d: '[[It''s#Part|x]]'", "d: '[[IN/B/It''s#Part|x]]'"),
        // Without quotes the ` #` would begin a comment.
        ("e: see \\ [[n.pdf]], [[Plan]]  # why", "e: \"see \\\\ [[IN/B #1/n.pdf]], [[IN/B/Plan]]\"  # why"),
        ("f: |\n  see [[n.pdf]]", "f: |\n  see [[n.pdf]]"),
    ];
    let hub = |new: bool| -> String {
        let lines: Vec<&str> = lines.iter().map(|(from, to)| if new { *to } else { *from }).collect();
        format!("---\n{}\n---\n", lines.join("\n"))
    };
    let folder = vault(&[
        ("Hub.md", hub(false).as_bytes()),
        ("B/Plan.md", b"theirs"),
        ("B/C# n.pdf", b"theirs"),
        ("B #1/n.pdf", b"theirs"),
        ("B/It's.md", b"theirs"),
    ]);
    let ours = ["Plan.md", "C# n.pdf", "n.pdf", "It's.md"].map(|name| (name, "ours"));
    let target = Memory::with(&ours);
    bring_in(folder.path(), &target);
    assert_eq!(target.text(&at("Hub.md")), hub(true).replace("IN", INTO));
}
