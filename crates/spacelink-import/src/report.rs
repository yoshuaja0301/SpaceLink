//! `Import report.md`: what came, what was changed on the way, what did not come and
//! what somebody should look at, with the names.

use std::collections::HashSet;
use std::fmt::Write;

use crate::links::{Doubt, Outcome};
use crate::plan::{Plan, Renamed};
use crate::scan::Left;

/// More of one kind are only counted.
const MOST_NAMES: usize = 200;

/// How it went, for whoever asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ended {
    /// The new folder.
    pub into: String,
    pub copied: usize,
    pub of: usize,
    /// Why it ended before the last file; `None` when it did not.
    pub stopped: Option<String>,
    /// The path of the report.
    pub report: String,
    /// `false` when the report still says that it is not finished.
    pub report_written: bool,
    /// Files with links that were spelled anew.
    pub changed: usize,
    /// Links somebody should look at.
    pub doubts: usize,
}

/// What is taken down on the way.
#[derive(Debug, Default)]
pub(crate) struct Told {
    pub(crate) copied: usize,
    /// Files with links that were spelled anew, and how many.
    pub(crate) changed: Vec<(String, usize)>,
    pub(crate) astray: Vec<Doubt>,
    pub(crate) lost: Vec<Doubt>,
    pub(crate) unclear: Vec<String>,
    /// Files that got another name, or went, after links to them were written.
    pub(crate) moved: Vec<String>,
    pub(crate) used: Option<HashSet<usize>>,
}

impl Told {
    pub(crate) fn take(&mut self, path: &str, out: Outcome, changed: bool) {
        if changed {
            self.changed.push((path.to_string(), out.changed));
        }
        self.astray.extend(out.astray);
        self.lost.extend(out.lost);
        if out.unclear {
            self.unclear.push(path.to_string());
        }
        self.used = Some(out.used);
    }
}

/// What the report says while the notes are being copied.
pub(crate) fn begun(called: &str, date: &str, all: usize) -> String {
    format!(
        "# Import report\n\nNot finished. {} from the Obsidian folder {} are being copied into this folder ({date}).\n\n\
         If SpaceLink was closed meanwhile, some of them are missing here. Delete this folder and bring the notes in \
         again: the Obsidian folder was not changed.\n",
        files(all),
        code(called)
    )
}

pub(crate) fn ended(plan: &Plan, told: &Told, called: &str, date: &str, all: usize, stopped: Option<&str>) -> String {
    let mut out = String::from("# Import report\n\n");
    let called = code(called);
    match stopped {
        None => {
            let verb = if told.copied == 1 { "is" } else { "are" };
            _ = write!(
                out,
                "{} from the Obsidian folder {called} {verb} in this folder, copied on {date}. ",
                files(told.copied)
            );
        }
        Some(why) => {
            _ = write!(
                out,
                "Stopped: {} of {all} files from the Obsidian folder {called} were copied into this folder on {date}. \
                 {why}\n\nIf you do not want them, delete this folder. ",
                told.copied
            );
        }
    }
    out.push_str("The Obsidian folder was not changed.\n\n");
    _ = writeln!(
        out,
        "AI apps and people who may read all your notes can read these too. To keep a folder from AI apps, add {} \
         under \"Folders AI apps never see\" in the SpaceLink settings.",
        code(&plan.links.into)
    );

    let mut doubts = Part::new("To look at");
    let doubt = |one: &Doubt| format!("{} in {} leads to {}", code(&one.link), code(&one.at), code(&one.to));
    doubts.list(
        "Links that lead to something else now",
        "In the new notes. No spelling was found that leads to the right file, or the link led nowhere before.",
        &told.astray,
        doubt,
    );
    doubts.list(
        "Links in the notes you had before",
        "They led nowhere and find a new note now, or a new note gives itself the same other name. They were not changed.",
        &plan.old_astray,
        doubt,
    );
    doubts.list("Links to files that did not come", "", &told.lost, |one: &Doubt| {
        format!("{} in {} led to {}", code(&one.link), code(&one.at), code(&one.to))
    });
    doubts.list(
        "Files that got another name while the notes were copied, or did not come after all",
        "Links to them in the new notes may still say the name they were to have.",
        &told.moved,
        |path: &String| code(path),
    );
    let bases: Vec<String> = coming(plan, ".base").collect();
    doubts.list(
        "Bases",
        "A base looks through all your notes, not only the new ones. To keep one to the new notes, add a filter to it: \
         *file*, *is in folder*, and the name of this folder.",
        &bases,
        |path: &String| {
            let unclear = if told.unclear.contains(path) {
                ". It works with the names of folders in a formula that was not changed: look at it"
            } else {
                ""
            };
            format!("{}{unclear}", code(path))
        },
    );
    let odd: Vec<String> =
        plan.odd.iter().copied().filter(|i| plan.links.becomes[*i].is_some()).map(|i| plan.links.path_now(i)).collect();
    doubts.list(
        "Notes that are not written in UTF-8",
        "They were copied as they are, and their links were not looked at. SpaceLink may show some letters wrong.",
        &sorted(odd),
        |path: &String| code(path),
    );
    out.push_str(&doubts.done());

    let mut left = Part::new("Not brought in");
    let of = |is: fn(&Left) -> bool| -> Vec<(String, String)> {
        let folders = plan.folders.iter().map(|(path, left)| (format!("{path}/"), left));
        let all = plan.files.iter().filter_map(|file| Some((file.path.clone(), file.left.as_ref()?))).chain(folders);
        let why = |left: &Left| match left {
            Left::Unreadable(why) | Left::Refused(why) => why.clone(),
            _ => String::new(),
        };
        all.filter(|(_, left)| is(left)).map(|(path, left)| (path, why(left))).collect()
    };
    let named =
        |(path, why): &(String, String)| if why.is_empty() { code(path) } else { format!("{}: {why}", code(path)) };
    left.list("Files over 32 MB", "", &of(|left| *left == Left::TooLarge), named);
    left.list(
        "Links in the file system",
        "A file or folder that is only a link to another place is not followed.",
        &of(|left| *left == Left::Link),
        named,
    );
    left.list("What could not be read", "", &of(|left| matches!(left, Left::Unreadable(_))), named);
    left.list("What SpaceLink did not take", "", &of(|left| matches!(left, Left::Refused(_))), named);
    left.list(
        "Hidden files and folders",
        "Names with a dot in front, and some that are never part of the notes. `.obsidian` has the settings, plugins, \
         themes and bookmarks of Obsidian, `.trash` what was deleted there. None of them was opened.",
        &of(|left| *left == Left::ByName),
        named,
    );
    out.push_str(&left.done());

    // Often a long list, so it stands behind what needs a look.
    let mut names = Part::new("Good to know");
    names.list(
        "Names that are there twice",
        "Links that are there lead where they led. When you write a new link by the name alone, look where it leads.",
        &plan.twice,
        |(new, old): &(String, String)| format!("{} and {}", code(new), code(old)),
    );
    out.push_str(&names.done());

    let mut changed = Part::new("Changed on the way");
    changed.list(
        "Links that were written anew",
        "So that they lead to the same file as before. Nothing else in these files was changed.",
        &told.changed,
        |(path, count): &(String, usize)| format!("{}: {count}", code(path)),
    );
    changed.list("Files with another name", "Links to them say the new name.", &plan.renamed, |(i, why)| {
        let why = match why {
            Renamed::Forbidden => "not every system allows the old name",
            Renamed::Beside => "there was one of that name beside it",
            Renamed::InTheWay => "links in the notes you had before would have found it",
        };
        format!("{} is {} now: {why}", code(&plan.files[*i].path), code(&plan.links.path_now(*i)))
    });
    out.push_str(&changed.done());

    let mut drawn = Part::new("Only Obsidian shows this");
    for (what, notes) in &plan.drawn {
        let notes: Vec<String> =
            notes.iter().filter(|i| plan.links.becomes[**i].is_some()).map(|i| plan.links.path_now(*i)).collect();
        drawn.list(&format!("{what}, in {}", count(notes.len(), "note")), "", &notes, |path: &String| code(path));
    }
    let opens: Vec<String> = plan.opens_obsidian.iter().map(|i| plan.links.path_now(*i)).collect();
    drawn
        .list("Links that open Obsidian (`obsidian://`)", "They stay as they are.", &opens, |path: &String| code(path));
    out.push_str(&drawn.done());
    out
}

fn coming<'p>(plan: &'p Plan, kind: &'p str) -> impl Iterator<Item = String> + 'p {
    let is_one =
        move |i: &usize| plan.files[*i].path.to_lowercase().ends_with(kind) && plan.links.becomes[*i].is_some();
    (0..plan.files.len()).filter(is_one).map(|i| plan.links.path_now(i))
}

fn sorted(mut all: Vec<String>) -> Vec<String> {
    all.sort();
    all
}

/// A heading with the lists under it that are not empty.
struct Part {
    title: &'static str,
    text: String,
}

impl Part {
    fn new(title: &'static str) -> Part {
        Part { title, text: String::new() }
    }

    fn list<T>(&mut self, title: &str, about: &str, all: &[T], line: impl Fn(&T) -> String) {
        if all.is_empty() {
            return;
        }
        _ = write!(self.text, "\n### {title} ({})\n\n", all.len());
        if !about.is_empty() {
            _ = write!(self.text, "{about}\n\n");
        }
        for one in all.iter().take(MOST_NAMES) {
            _ = writeln!(self.text, "- {}", line(one));
        }
        if all.len() > MOST_NAMES {
            _ = writeln!(self.text, "- and {} more", all.len() - MOST_NAMES);
        }
    }

    fn done(self) -> String {
        if self.text.is_empty() { String::new() } else { format!("\n## {}\n{}", self.title, self.text) }
    }
}

fn count(number: usize, what: &str) -> String {
    format!("{number} {what}{}", if number == 1 { "" } else { "s" })
}

fn files(number: usize) -> String {
    count(number, "file")
}

/// The most letters of a link or name the report shows.
const LONGEST: usize = 1000;

/// `text` on one line, without the signs that turn what stands behind them around or
/// that a terminal takes for orders: a name can have them, and is shown to people.
pub fn plain(text: &str) -> String {
    let turns = |c: char| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    text.chars().map(|c| if c.is_control() || turns(c) { ' ' } else { c }).collect()
}

/// A name as code: it is no link then, and nothing in it means anything.
fn code(text: &str) -> String {
    let mut text = plain(text);
    if let Some((end, _)) = text.char_indices().nth(LONGEST) {
        text.replace_range(end.., "…");
    }
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let mark = "`".repeat(longest + 1);
    let gap = if text.starts_with('`') || text.ends_with('`') { " " } else { "" };
    format!("{mark}{gap}{text}{gap}{mark}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_code_whatever_is_in_it() {
        assert_eq!(code("a b.md"), "`a b.md`");
        assert_eq!(code("a`b"), "``a`b``");
        assert_eq!(code("`a"), "`` `a ``");
        assert_eq!(code("a\nb"), "`a b`");
        assert_eq!(code("a\u{202e}dm.b\u{1b}[2J"), "`a dm.b [2J`");
        assert_eq!(code(&"é".repeat(5000)).chars().count(), 1003);
    }
}
