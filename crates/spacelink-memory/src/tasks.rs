//! The task box: what the user and their AI apps leave each other to do.
//!
//! One note is one task: `type: task` in its properties, and what happened under
//! `## Log`. Whoever starts on one claims it first. The claim is an id in the note,
//! saved only over the version that was read, so of two who want a task one gets it.
//! It ends by the server's clock, for an assistant that stops says nothing.
//!
//! The app has the same rules in src/core/tasks.ts. The cases both are held to are in
//! tests/tasks. Properties change through [`front`], line by line, and the text of
//! the note is only added to.

use std::cmp::Reverse;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::ops::Range;

use chrono::{DateTime, Duration, Local as Zone, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use spacelink_server::common::util::random_hex;

use crate::client::{Over, VaultError};
use crate::comments::{contained, contained_title, mended};
use crate::front::{self, Map, New, Value};
use crate::index::{strip_md, title as file_title};
use crate::memory::{Answer, READ, View, failed, file_name, many, not_allowed, text_start};
use crate::prose;
use crate::text::{self, Fence};

/// The tasks this assistant has taken, by the path of the note.
pub(crate) type Claims = HashMap<String, Held>;

/// A claim of ours.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Held {
    id: String,
    /// How long each report makes it last anew.
    hours: i64,
    until: DateTime<Utc>,
}

/// A task to be made. All but the title may be left out.
#[derive(Debug, Default)]
pub struct NewTask<'a> {
    pub title: &'a str,
    pub description: &'a str,
    pub owner: Option<&'a str>,
    pub project: Option<&'a str>,
    pub due: Option<&'a str>,
    pub priority: Option<&'a str>,
    /// Titles, one per line.
    pub needs: Option<&'a str>,
    pub part_of: Option<&'a str>,
}

/// Where new tasks go, in the memory folder.
const FOLDER: &str = "Tasks";
/// Longest title and longest text, in characters, and most tasks one may need.
const TITLE: usize = 200;
/// The longest name of an app or a person.
const NAME: usize = 64;
const TEXT: usize = 8000;
const NEEDS: usize = 20;
/// How far `needs` and `part_of` are followed; anything longer counts as a cycle.
const DEPTH: usize = 50;
/// How long a claim lasts, unless asked otherwise, and at most.
const HOURS: usize = 4;
const LONGEST: usize = 72;
/// Tries at a change while others change the same note, and at the next free task.
const TRIES: usize = 5;
const LOSSES: usize = 10;
const CHECKBOXES: usize = 100;

const DUE: &str = "`due` must look like 2026-12-30 or 2026-12-30T14:00.";
const HAND_BACK: &str = "Handed back.";
const QUESTION: &str = "Question:";
const ANSWER: &str = "Answer:";

/// What only the tools for tasks, or the user, may change.
const PROPERTIES: [&str; 13] = [
    "type",
    "status",
    "owner",
    "project",
    "priority",
    "due",
    "needs",
    "part_of",
    "created",
    "by",
    "claimed_by",
    "claimed_until",
    "claim",
];

/* ---- a task ---- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Status {
    Todo,
    Doing,
    Waiting,
    Done,
    Cancelled,
}

const STATUSES: [(&str, Status); 5] = [
    ("todo", Status::Todo),
    ("doing", Status::Doing),
    ("waiting", Status::Waiting),
    ("done", Status::Done),
    ("cancelled", Status::Cancelled),
];

impl Status {
    fn of(word: &str) -> Option<Status> {
        STATUSES.iter().find(|(name, _)| name.eq_ignore_ascii_case(word)).map(|(_, status)| *status)
    }

    fn word(self) -> &'static str {
        STATUSES.iter().find(|(_, status)| *status == self).map_or("", |(name, _)| name)
    }

    fn is_open(self) -> bool {
        !matches!(self, Status::Done | Status::Cancelled)
    }
}

/// In the order they come in.
const PRIORITIES: [&str; 3] = ["high", "normal", "low"];
const NORMAL: usize = 1;

/// A due date, with a time or for the whole day, by the clock on the wall.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Due {
    date: NaiveDate,
    time: Option<NaiveTime>,
}

impl Due {
    /// Seconds, and a space for the `T`, are what other apps write.
    fn read(written: &str) -> Option<Due> {
        let written = written.trim();
        let date = written.get(..10).filter(|day| is_like(day, "0000-00-00") && !day.starts_with('0'))?;
        let date = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
        let Some(rest) = written[10..].strip_prefix(['T', ' ']) else {
            return written[10..].is_empty().then_some(Due { date, time: None });
        };
        let time = rest.get(..5).filter(|time| is_like(time, "00:00"))?;
        let seconds = rest[5..].split_once('.').map_or((&rest[5..], "0"), |(whole, part)| (whole, part));
        let is_time = (seconds.0.is_empty() && rest.len() == 5)
            || (is_like(seconds.0, ":00") && !seconds.1.is_empty() && seconds.1.bytes().all(|b| b.is_ascii_digit()));
        let time = NaiveTime::parse_from_str(time, "%H:%M").ok().filter(|_| is_time)?;
        Some(Due { date, time: Some(time) })
    }

    /// When it has passed: for a day, when that day is over.
    fn at(self) -> NaiveDateTime {
        match self.time {
            Some(time) => self.date.and_time(time),
            None => self.date.succ_opt().unwrap_or(self.date).and_time(NaiveTime::MIN),
        }
    }

    fn written(self) -> String {
        match self.time {
            Some(time) => format!("{}T{}", self.date, time.format("%H:%M")),
            None => self.date.to_string(),
        }
    }
}

/// Whether `text` has the digits of `form` where that has a 0, and else its signs.
fn is_like(text: &str, form: &str) -> bool {
    let same = |(a, b): (u8, u8)| if b == b'0' { a.is_ascii_digit() } else { a == b };
    text.len() == form.len() && text.bytes().zip(form.bytes()).all(same)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Question {
    by: String,
    date: String,
    text: String,
}

#[derive(Debug, Clone)]
struct Task {
    path: String,
    title: String,
    status: Status,
    owner: Option<String>,
    project: Option<String>,
    /// Its place in [`PRIORITIES`].
    priority: usize,
    due: Option<Due>,
    /// Where links lead: without brackets, alias and heading.
    needs: Vec<String>,
    part_of: Option<String>,
    created: Option<NaiveDate>,
    by: Option<String>,
    /// Who is at it, or did it.
    claimed_by: Option<String>,
    /// The id and the end of a claim, while it is being done. Without one it is the
    /// user who does it, and that does not end by time.
    claim: Option<(String, DateTime<Utc>)>,
    steps: (usize, usize),
    /// What an AI asked, while it waits for the answer; and what the answer was,
    /// until somebody goes on.
    question: Option<Question>,
    answer: Option<String>,
    /// Whether somebody has taken it since that answer.
    is_taken_since: bool,
    /// The day it was done or cancelled.
    finished: Option<String>,
}

impl Task {
    /// The task a note is, if it is one.
    fn read(path: &str, note: &str) -> Option<Task> {
        if is_aside(path) {
            return None;
        }
        let (front, body) = front::split(note);
        // Most notes are none, and need not be read further.
        if !front.to_ascii_lowercase().contains("task") {
            return None;
        }
        let front = front::read(note);
        if !has_type(&front) {
            return None;
        }
        let text = |key: &str| text_of(&front, key);
        let name = |key: &str| text(key).map(|name| text_start(&name, NAME).trim_end().to_string());
        let status = text("status").and_then(|word| Status::of(&word)).unwrap_or(Status::Todo);
        let claim = text("claim").filter(|_| status == Status::Doing).map(|id| {
            // An end nobody can read is long over, or the task would never be free again.
            let end = text("claimed_until").and_then(|end| read_until(&end));
            (id, end.unwrap_or(DateTime::UNIX_EPOCH))
        });
        let (mut title, mut steps) = (None, (0, 0));
        let mut code = Fence::default();
        for line in note[body..].lines() {
            if code.holds(line) {
                continue;
            }
            if let Some((1, text)) = text::heading(line).filter(|(_, text)| title.is_none() && !text.is_empty()) {
                title = Some(one_line(text));
            }
            if let Some((sign, _)) = checkbox(line) {
                steps = (steps.0 + usize::from(is_closed(sign)), steps.1 + 1);
            }
        }
        let log = log_of(note, body);
        let mut is_taken_since = false;
        let last = log.iter().rev().find_map(|entry| {
            let said = |word: &str| entry.text.strip_prefix(word).map(|said| said.trim().to_string());
            is_taken_since |= entry.text.starts_with("Claimed.");
            let answer = said(ANSWER).map(|said| (None, Some(said)));
            answer.or_else(|| {
                let (by, date) = (entry.by.clone(), entry.date.clone());
                said(QUESTION).map(|text| (Some(Question { by, date, text }), None))
            })
        });
        let (question, answer) = last.unwrap_or_default();
        Some(Task {
            path: path.to_string(),
            title: title.unwrap_or_else(|| file_title(path).to_string()),
            status,
            owner: name("owner").filter(|owner| !is_anyone(owner)),
            project: text("project").map(|project| target(&project)).filter(|project| !project.is_empty()),
            priority: text("priority")
                .and_then(|word| PRIORITIES.iter().position(|name| name.eq_ignore_ascii_case(&word)))
                .unwrap_or(NORMAL),
            due: text("due").and_then(|due| Due::read(&due)),
            needs: targets(front.get("needs")),
            part_of: targets(front.get("part_of")).into_iter().next(),
            created: text("created").and_then(|day| Due::read(&day)).map(|day| day.date),
            by: name("by"),
            // A board of another kind changes the status and leaves the claim behind:
            // that counts for nothing.
            claimed_by: name("claimed_by").filter(|_| matches!(status, Status::Doing | Status::Done)),
            claim,
            steps,
            question: question.filter(|_| status == Status::Waiting),
            answer: answer.filter(|_| status == Status::Todo),
            is_taken_since,
            finished: log.last().filter(|_| !status.is_open()).map(|entry| entry.date.clone()),
        })
    }

    /// Whether an assistant may take it, as far as claims go: nobody is at it, or
    /// whoever took it is over the time.
    fn is_free(&self, now: DateTime<Utc>) -> bool {
        self.status == Status::Todo || (self.status == Status::Doing && self.has_ended(now))
    }

    fn has_ended(&self, now: DateTime<Utc>) -> bool {
        self.claim.as_ref().is_some_and(|(_, until)| *until <= now)
    }

    fn is_overdue(&self, now: DateTime<Utc>) -> bool {
        self.status.is_open() && self.due.is_some_and(|due| due.at() <= now.with_timezone(&Zone).naive_local())
    }

    fn is_claimed_by(&self, ids: &[String]) -> bool {
        self.claim.as_ref().is_some_and(|(id, _)| ids.contains(id))
    }

    /// As it is shown in a list: a heading somebody wrote may be a whole page.
    fn start(&self) -> &str {
        text_start(&self.title, TITLE)
    }

    /// As it is named in a sentence, where it stands between quotes.
    fn name(&self) -> String {
        quotable(&self.title, TITLE)
    }

    fn holder(&self) -> &str {
        self.claimed_by.as_deref().unwrap_or("the user")
    }
}

/// A copy a conflict left behind is no second task, and neither is a template.
pub(crate) fn is_aside(path: &str) -> bool {
    let folder = path.split_once('/').map_or("", |(first, _)| first);
    let of_a_conflict = |at: usize| {
        let when = &path[at + " (conflict ".len()..];
        when.get(..20).is_some_and(|when| is_like(when, "0000-00-00 00-00-00 "))
    };
    let name = path.rfind('/').unwrap_or(0);
    folder.eq_ignore_ascii_case("templates")
        || path.split('/').any(|part| part.starts_with('.'))
        || path.match_indices(" (conflict ").any(|(at, _)| at >= name && of_a_conflict(at))
}

fn has_type(front: &Map) -> bool {
    text_of(front, "type").is_some_and(|word| word.eq_ignore_ascii_case("task"))
}

/// Whether a note is a task.
pub(crate) fn is_task(path: &str, note: &str) -> bool {
    !is_aside(path) && front::split(note).0.to_ascii_lowercase().contains("task") && has_type(&front::read(note))
}

/// Whether a change of a note touches what only the tools for tasks may change, or
/// makes a task of a note or a note of a task. Else a claim could be walked around.
pub(crate) fn touches_a_claim(before: &str, after: &str) -> bool {
    if front::split(before).0 == front::split(after).0 {
        return false;
    }
    let (before, after) = (front::read(before), front::read(after));
    (has_type(&before) || has_type(&after)) && PROPERTIES.iter().any(|key| before.get(key) != after.get(key))
}

/// The text of a property, on one line: the next one would read as SpaceLink's own.
/// None when it is empty, a list or a map.
pub(crate) fn text_of(front: &Map, key: &str) -> Option<String> {
    let text = match front.get(key)? {
        Value::Text(text) => unbroken(text).trim().to_string(),
        Value::Bool(truth) => truth.to_string(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

/// Where the links in a property lead. One without quotes is a list in a list to
/// YAML, and with a comma in its name a list of two: they are put together again.
fn targets(value: Option<&Value>) -> Vec<String> {
    fn plain(value: &Value) -> Option<String> {
        match value {
            Value::Text(text) => Some(unbroken(text)),
            Value::Bool(truth) => Some(truth.to_string()),
            Value::Number(number) => Some(number.to_string()),
            Value::Null => Some(String::new()),
            Value::List(_) | Value::Map(_) => None,
        }
    }
    fn gather(value: &Value, found: &mut Vec<String>) {
        let Value::List(items) = value else {
            found.extend(plain(value).map(|text| target(&text)));
            return;
        };
        if let [Value::List(parts)] = &items[..]
            && let Some(parts) = parts.iter().map(plain).collect::<Option<Vec<_>>>()
        {
            found.push(target(&parts.join(", ")));
            return;
        }
        items.iter().for_each(|item| gather(item, found));
    }
    let mut found = Vec::new();
    value.iter().for_each(|value| gather(value, &mut found));
    let mut seen = HashSet::new();
    found.retain(|target| !target.is_empty() && seen.insert(target.clone()));
    found
}

/// What an assistant means by a title, a path or a link. Only a link and a path have a
/// heading or an alias behind them: a title is whole, `Answer issue #12` too.
fn meant(name: &str) -> String {
    let whole = one_line(name);
    let bare = target(&whole);
    let is_link = whole.strip_prefix('!').unwrap_or(&whole).starts_with("[[");
    if !bare.is_empty() && (is_link || strip_md(&bare) != bare) { bare } else { whole }
}

/// The name in a link: without brackets, alias, heading and block.
pub(crate) fn target(link: &str) -> String {
    let link = link.trim();
    let bare = link.strip_prefix('!').unwrap_or(link);
    let inside = bare.strip_prefix("[[").and_then(|link| link.strip_suffix("]]")).unwrap_or(link);
    inside.split(['|', '#', '^']).next().unwrap_or_default().trim().to_string()
}

fn read_until(written: &str) -> Option<DateTime<Utc>> {
    is_like(written, "0000-00-00T00:00:00Z").then(|| written.parse().ok()).flatten()
}

fn until_text(until: DateTime<Utc>) -> String {
    until.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// What a sign between the brackets says of an open checkbox. `x`, `X` and `-` close one.
/// The same list is in `taskStates.ts` of the app; any other sign is text.
const OPEN_SIGNS: [(char, &str); 7] = [
    (' ', ""),
    ('/', " (half done)"),
    ('>', " (moved)"),
    ('<', " (planned)"),
    ('!', " (important)"),
    ('?', " (question)"),
    ('*', " (starred)"),
];

fn is_closed(sign: char) -> bool {
    matches!(sign, 'x' | 'X' | '-')
}

/// `- [ ] text`: the sign between its brackets, and the text.
fn checkbox(line: &str) -> Option<(char, &str)> {
    let bare = line.trim_start_matches([' ', '\t']);
    let digits = bare.bytes().take_while(u8::is_ascii_digit).count();
    let after = match digits {
        0 => bare.strip_prefix(['-', '+', '*'])?,
        1..=9 => bare[digits..].strip_prefix(['.', ')'])?,
        _ => return None,
    };
    let rest = after.trim_start_matches([' ', '\t']).strip_prefix('[').filter(|_| after.starts_with([' ', '\t']))?;
    let sign =
        rest.chars().next().filter(|sign| is_closed(*sign) || OPEN_SIGNS.iter().any(|(open, _)| open == sign))?;
    let text = rest[1..].strip_prefix(']')?;
    (text.is_empty() || text.starts_with([' ', '\t'])).then(|| (sign, text.trim()))
}

/// The checkboxes of a note's text below its properties, with the number of their line
/// from 1. By the rules of `extractTasks` in the app: none in code or in hidden text.
fn checkboxes_in(body: &str) -> Vec<(usize, char, String)> {
    let lines = prose::lines(body).into_iter().enumerate();
    lines
        .filter_map(|(nth, (mask, shown))| {
            let (sign, _) = checkbox(&String::from_utf8_lossy(&mask))?;
            // Code before it is blank in the mask, where every byte has its place.
            let text = mask.iter().position(|c| *c == b'[')? + "[ ]".len();
            Some((nth + 1, sign, prose::seen(&shown[text..]).trim_matches(front::is_space).to_string()))
        })
        .collect()
}

/* ---- names ---- */

/// What the notes call the person at the desk.
fn is_person(owner: &str) -> bool {
    ["user", "me", "human", "the user"].iter().any(|name| name.eq_ignore_ascii_case(owner.trim()))
}

/// Whether an owner is a word for nobody in particular. A model fills in every field
/// it is shown, and for an app called "anyone" the task would wait for ever.
fn is_anyone(owner: &str) -> bool {
    let words = ["anyone", "anybody", "any", "any ai", "any ai app", "none", "nobody", "null", "unassigned"];
    words.iter().any(|name| name.eq_ignore_ascii_case(owner.trim()))
}

/// The words of a name, each with a space on both sides.
fn words_of(name: &str) -> String {
    let words = name.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty());
    words.fold(" ".to_string(), |all, word| all + &word.to_lowercase() + " ")
}

/// Whether `owner` means the app with this name or id: its words stand together in
/// one of them. `Claude` is also `Claude Code`, and not `Claudette`.
pub(crate) fn is_meant_for(owner: &str, name: &str, id: &str) -> bool {
    let words = words_of(owner);
    !is_person(owner) && words.len() > 1 && (words_of(name).contains(&words) || words_of(id).contains(&words))
}

/// One line, without what no property and no line of the log can hold.
pub(crate) fn one_line(text: &str) -> String {
    let words = text.split(|c: char| c.is_whitespace() || c.is_control());
    words.filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Without line breaks, and else as it is: a name may have two spaces.
fn unbroken(text: &str) -> String {
    text.replace(|c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'), " ")
}

/// The start of what somebody wrote, to stand between quotes. With one of its own it
/// would seem to end there, and the rest to be said by SpaceLink.
pub(crate) fn quotable(text: &str, chars: usize) -> String {
    text_start(&one_line(text), chars).replace('"', "'")
}

/// Whether two titles are one, in other letters or as a sentence named one.
fn is_same_title(a: &str, b: &str) -> bool {
    is_same(&a.replace('"', "'"), &b.replace('"', "'"))
}

pub(crate) fn is_same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/* ---- the log ---- */

struct Said {
    date: String,
    by: String,
    text: String,
}

/// Where the log is: the last `## Log`, for a description may have one as well, up to
/// the next heading as high. What an entry says is indented, so no heading in it is one.
fn log_section(note: &str, body: usize) -> Option<Range<usize>> {
    let mut code = Fence::default();
    let mut found: Option<(usize, Option<usize>)> = None;
    let mut at = body;
    for line in note[body..].split_inclusive('\n') {
        let start = at;
        at += line.len();
        if code.holds(line) {
            continue;
        }
        // One without a word is a heading too.
        let alone = matches!(line.trim_end(), "#" | "##").then_some((1, ""));
        match text::heading(line).or(alone) {
            Some((2, name)) if name.eq_ignore_ascii_case("log") => found = Some((start, None)),
            Some((1 | 2, _)) => {
                if let Some((_, end @ None)) = &mut found {
                    *end = Some(start);
                }
            }
            _ => {}
        }
    }
    found.map(|(start, end)| {
        let section = &note[start..end.unwrap_or(note.len())];
        // Without the blank lines at its end.
        let text = section.trim_end_matches([' ', '\t', '\r', '\n']).len();
        let line = section[text..].find('\n').map_or(section.len(), |line| text + line);
        let line = if section[..line].ends_with('\r') { line - 1 } else { line };
        start..start + line
    })
}

fn log_of(note: &str, body: usize) -> Vec<Said> {
    let mut entries: Vec<Said> = Vec::new();
    let Some(section) = log_section(note, body) else { return entries };
    for line in note[section].lines().skip(1) {
        if let Some(entry) = read_entry(line) {
            entries.push(entry);
        } else if let Some(last) = entries.last_mut()
            && (line.starts_with("  ") || line.trim().is_empty())
        {
            // Not indented: a line somebody wrote by hand, and no part of the entry.
            last.text.push('\n');
            last.text.push_str(line.strip_prefix("  ").unwrap_or(line.trim()));
        }
    }
    entries.iter_mut().for_each(|entry| entry.text = entry.text.trim().to_string());
    entries
}

/// `- 2026-12-23 14:05 (Name): text`.
fn read_entry(line: &str) -> Option<Said> {
    let line = line.strip_prefix("- ")?;
    let when = line.get(..18).filter(|when| is_like(when, "0000-00-00 00:00 ("))?;
    let rest = &line[18..];
    let end = rest.match_indices("):").map(|(at, _)| at).find(|at| {
        let after = &rest[at + 2..];
        *at > 0 && (after.is_empty() || after.starts_with(' '))
    })?;
    Some(Said { date: when[..10].to_string(), by: rest[..end].to_string(), text: rest[end + 2..].trim().to_string() })
}

/// What ends the code block that `text` leaves open. Without it whatever comes after
/// would be code, the log included.
fn closing(text: &str) -> Option<String> {
    let mut code = Fence::default();
    for line in text.lines() {
        code.holds(line);
    }
    code.open().map(|end| end.trim().to_string())
}

/// What somebody wrote, whole: with plain line breaks, and nothing left open.
fn whole(said: &str) -> String {
    let said = said.replace("\r\n", "\n").replace('\r', "\n");
    let mut said = said.trim_end();
    while let Some((_, rest)) = said.split_once('\n').filter(|(first, _)| first.trim().is_empty()) {
        said = rest;
    }
    contained(&match closing(said) {
        Some(end) => format!("{said}\n{end}"),
        None => said.to_string(),
    })
}

fn begins_with_code(text: &str) -> bool {
    text.trim_start().starts_with("```") || text.trim_start().starts_with("~~~")
}

/// A line of the log; `when` is `2026-12-23 14:05`. The further lines of the text are
/// indented, so that they stay in it.
fn entry(when: &str, by: &str, said: &str) -> String {
    let said = whole(said);
    // A list it begins with is that of the log line.
    let said = said.trim_start_matches([' ', '\t']).strip_prefix("- ").unwrap_or(&said);
    // What would end the name for whoever reads the line.
    let by = one_line(&by.replace(['(', ')', '[', ']', '{', '}', ':'], " "));
    let mut lines = said.split('\n');
    let first = lines.next().unwrap_or_default();
    let mut out = format!("- {when} ({by}):");
    // A code block begins on a line of its own: behind the name it would be none.
    out.push_str(if begins_with_code(first) { "\n  " } else { " " });
    out.push_str(if begins_with_code(first) { first.trim_end() } else { first.trim() });
    for line in lines {
        out.push('\n');
        if !line.trim().is_empty() {
            out.push_str("  ");
            out.push_str(line.trim_end());
        }
    }
    out
}

/// `note` with a line at the end of its log, and with a log if it had none.
fn with_entry(note: &str, entry: &str) -> String {
    let ending = front::ending_of(note.split_inclusive('\n').next().unwrap_or_default());
    let entry = entry.replace('\n', ending);
    let body = front::split(note).1;
    if let Some(log) = log_section(note, body) {
        let gap = if note[log.clone()].contains('\n') { ending.to_string() } else { ending.repeat(2) };
        let rest = &note[log.end..];
        return format!("{}{gap}{entry}{}", &note[..log.end], if rest.is_empty() { ending } else { rest });
    }
    let mut out = note.to_string();
    if !out.ends_with('\n') {
        out.push_str(ending);
    }
    if let Some(end) = closing(&note[body..]) {
        out.push_str(&end);
        out.push_str(ending);
    }
    // Blank lines that are there will do.
    let mut last = out.split_inclusive('\n').rev();
    let is_blank = last.next().is_some_and(|line| line.trim().is_empty()) && last.next().is_some();
    let gap = if is_blank { "" } else { ending };
    format!("{out}{gap}## Log{ending}{ending}{entry}{ending}")
}

/* ---- the moves ---- */

/// What an assistant does with a task.
enum Move<'a> {
    /// Takes it. `ended` says when the claim of another was over.
    Claim {
        id: &'a str,
        until: DateTime<Utc>,
        ended: Option<(&'a str, &'a str)>,
    },
    /// Stays at it.
    Renew {
        until: DateTime<Utc>,
    },
    Done,
    Waiting,
    Todo {
        owner: Option<&'a str>,
    },
    Cancelled,
    /// Says something about the task of another.
    Remark,
}

/// A report as the log can hold it. One that begins as a question or an answer would
/// be read as one, and the question of another would be gone from the board.
fn reported(said: &str) -> String {
    let bare = said.trim_start();
    let bare = bare.strip_prefix("- ").unwrap_or(bare).trim_start();
    if [QUESTION, ANSWER].iter().any(|label| bare.starts_with(label)) { format!("Note: {bare}") } else { said.into() }
}

/// The new text of a task, and the line of the log that is new in it. The note may be
/// written in a way that cannot be changed safely.
fn moved(note: &str, doing: &Move<'_>, by: &str, said: Option<&str>, when: &str) -> Result<(String, String), String> {
    let name = one_line(by);
    let mut changes: Vec<(&str, String)> = Vec::new();
    let mut said = said.map(|said| if matches!(doing, Move::Waiting) { said.to_string() } else { reported(said) });
    let mut status = |status: Status| changes.push(("status", status.word().to_string()));
    match doing {
        Move::Claim { id, until, ended } => {
            status(Status::Doing);
            changes.extend([("claimed_by", name), ("claimed_until", until_text(*until)), ("claim", id.to_string())]);
            let over = ended.map(|(who, when)| format!(" The claim of {who} ended at {when}."));
            said = Some(format!("Claimed.{}", over.unwrap_or_default()));
        }
        Move::Renew { until } => changes.push(("claimed_until", until_text(*until))),
        Move::Done => status(Status::Done),
        Move::Waiting => {
            status(Status::Waiting);
            let question = said.as_deref().unwrap_or_default().trim();
            let question = question.strip_prefix(QUESTION).map_or(question, str::trim);
            let gap = if begins_with_code(question) { "\n" } else { " " };
            said = Some(format!("{QUESTION}{gap}{question}"));
        }
        Move::Todo { owner } => {
            status(Status::Todo);
            changes.extend(owner.map(|owner| ("owner", owner_text(owner))));
            said.get_or_insert_with(|| HAND_BACK.into());
        }
        Move::Cancelled => {
            status(Status::Cancelled);
            said.get_or_insert_with(|| "Cancelled.".into());
        }
        Move::Remark => {}
    }
    let mut out = note.to_string();
    for (key, value) in &changes {
        // An owner who is nobody goes, and what a person wrote above it stays.
        out = match value.is_empty() {
            true => front::take_out(&out, key)?,
            false => front::edit(&out, key, Some(New::Text(value)))?,
        };
    }
    out = without_old_claim(out);
    let line = said.map(|said| entry(when, by, &said)).unwrap_or_default();
    if !line.is_empty() {
        out = with_entry(&out, &line);
    }
    Ok((out, line))
}

/// Without what a claim left behind, once the task is no longer being done. Who did it
/// stays named.
fn without_old_claim(note: String) -> String {
    let front = front::read(&note);
    let status = text_of(&front, "status").and_then(|word| Status::of(&word)).unwrap_or(Status::Todo);
    if status == Status::Doing {
        return note;
    }
    let old = ["claimed_until", "claim", "claimed_by"];
    // One that cannot be taken out safely is ignored by every reader: no reason to
    // refuse the rest.
    old[..if status == Status::Done { 2 } else { 3 }]
        .iter()
        .fold(note, |note, key| front::take_out(&note, key).unwrap_or(note))
}

/// The person has one name as an owner, so that every app knows it; anyone has none.
fn owner_text(owner: &str) -> String {
    let owner = one_line(owner);
    match () {
        () if is_person(&owner) => "user".into(),
        () if is_anyone(&owner) => String::new(),
        () => owner,
    }
}

/* ---- a new task ---- */

/// What a new task says, looked up and in order.
#[derive(Default)]
struct Draft {
    /// The whole title: one too long for a heading is kept in the text.
    title: String,
    description: String,
    owner: Option<String>,
    project: Option<String>,
    priority: Option<String>,
    due: Option<Due>,
    needs: Vec<String>,
    part_of: Option<String>,
}

/// A description in which no heading passes for that of the log: what stands under it
/// would have been said by whoever is named there.
fn without_log(description: &str) -> String {
    let mut code = Fence::default();
    let lines = description.split_inclusive('\n').map(|line| {
        let is_log = !code.holds(line)
            && text::heading(line).is_some_and(|(level, name)| level == 2 && name.eq_ignore_ascii_case("log"));
        if is_log { format!("#{line}") } else { line.to_string() }
    });
    lines.collect()
}

impl Draft {
    fn heading(&self) -> &str {
        text_start(&self.title, TITLE).trim_end()
    }

    fn written(&self, by: &str, today: &str) -> Option<String> {
        let link = |target: &String| format!("[[{target}]]");
        let needs: Vec<String> = self.needs.iter().map(link).collect();
        let part_of = self.part_of.as_ref().map(link);
        let due = self.due.map(Due::written);
        let texts = [
            ("type", Some("task")),
            ("status", Some("todo")),
            ("owner", self.owner.as_deref()),
            ("project", self.project.as_deref()),
            ("priority", self.priority.as_deref().filter(|word| *word != PRIORITIES[NORMAL])),
            ("due", due.as_deref()),
            ("needs", None),
            ("part_of", part_of.as_deref()),
            ("created", Some(today)),
            ("by", Some(by).filter(|by| !by.is_empty())),
        ];
        let mut lines = Vec::new();
        for (key, value) in texts {
            if key == "needs" && !needs.is_empty() {
                lines.extend(front::entry(key, New::List(&needs))?);
            }
            if let Some(value) = value {
                lines.extend(front::entry(key, New::Text(value))?);
            }
        }
        let heading = self.heading();
        let too_long = if heading == self.title { "" } else { &self.title };
        let said = whole(&format!("{too_long}\n\n{}", self.description));
        let said = if said.is_empty() { said } else { format!("\n{said}\n") };
        Some(format!("---\n{}\n---\n# {heading}\n{said}", lines.join("\n")))
    }
}

/* ---- what waits for what ---- */

/// The tasks there are, and which of them wait for which.
struct List {
    all: Vec<Task>,
    /// What each one needs that is not done. One that was cancelled blocks as well.
    needs: Vec<Vec<usize>>,
    /// Needs that lead to no task. They do not block.
    lost: Vec<Vec<String>>,
    /// The parts of each that are neither done nor cancelled.
    parts: Vec<Vec<usize>>,
}

/// The way from a task back to itself.
enum Way {
    Back(Vec<usize>),
    /// Nobody can tell within the depth followed.
    Far,
}

impl List {
    /// `lead` gives the path of the note a link leads to, written in the note `from`.
    fn new(all: Vec<Task>, lead: impl Fn(&str, &str) -> Option<String>) -> List {
        let at: HashMap<&str, usize> = all.iter().enumerate().map(|(i, task)| (task.path.as_str(), i)).collect();
        let led = |link: &str, from: &Task| at.get(lead(link, &from.path)?.as_str()).copied();
        let (mut needs, mut lost, mut parts) =
            (vec![Vec::new(); all.len()], vec![Vec::new(); all.len()], vec![Vec::new(); all.len()]);
        for (i, task) in all.iter().enumerate() {
            for link in &task.needs {
                match led(link, task) {
                    None => lost[i].push(link.clone()),
                    Some(other) if all[other].status != Status::Done && !needs[i].contains(&other) => {
                        needs[i].push(other);
                    }
                    Some(_) => {}
                }
            }
            if let Some(whole) =
                task.part_of.as_ref().filter(|_| task.status.is_open()).and_then(|link| led(link, task))
            {
                parts[whole].push(i);
            }
        }
        List { all, needs, lost, parts }
    }

    fn at(&self, path: &str) -> Option<usize> {
        self.all.iter().position(|task| task.path == path)
    }

    /// The shortest way from a task back to itself, both ends included.
    fn way_back(&self, from: usize) -> Option<Way> {
        let mut came: HashMap<usize, usize> = HashMap::new();
        let mut edge = vec![from];
        for _ in 0..=DEPTH {
            let mut beyond = Vec::new();
            for at in edge {
                for &next in self.needs[at].iter().chain(&self.parts[at]) {
                    if next == from {
                        let mut way = vec![from];
                        let mut step = at;
                        while step != from {
                            way.push(step);
                            step = came[&step];
                        }
                        way.push(from);
                        way.reverse();
                        return Some(Way::Back(way));
                    }
                    if let Entry::Vacant(new) = came.entry(next) {
                        new.insert(at);
                        beyond.push(next);
                    }
                }
            }
            if beyond.is_empty() {
                return None;
            }
            edge = beyond;
        }
        Some(Way::Far)
    }

    /// The titles along the way back, when a task waits for itself.
    fn cycle(&self, i: usize) -> Option<String> {
        match self.way_back(i)? {
            Way::Back(way) => Some(way.iter().map(|at| self.all[*at].name()).collect::<Vec<_>>().join(", ")),
            Way::Far => None,
        }
    }

    fn is_blocked(&self, i: usize) -> bool {
        !self.needs[i].is_empty() || self.cycle(i).is_some()
    }

    /// Overdue, priority, due, created, title; what has no date after what has one.
    fn in_order(&self, now: DateTime<Utc>, wanted: impl Fn(usize, &Task) -> bool) -> Vec<usize> {
        let mut found: Vec<usize> = (0..self.all.len()).filter(|i| wanted(*i, &self.all[*i])).collect();
        found.sort_by_cached_key(|i| {
            let task = &self.all[*i];
            (
                !task.is_overdue(now),
                task.priority,
                task.due.map_or(NaiveDateTime::MAX, Due::at),
                task.created.unwrap_or(NaiveDate::MAX),
                task.title.to_lowercase(),
                task.path.clone(),
            )
        });
        found
    }

    fn quoted(&self, these: &[usize], more: impl Fn(&Task) -> String) -> String {
        let quoted = these.iter().map(|i| format!("\"{}\"{}", self.all[*i].name(), more(&self.all[*i])));
        quoted.collect::<Vec<_>>().join(", ")
    }
}

/* ---- the tools ---- */

/// Why a task was not taken: somebody else has it now, or it cannot be saved.
enum No {
    Taken(String),
    Failed(String),
}

impl View<'_> {
    /// The app, as the notes call it.
    pub(crate) fn me(&self) -> &str {
        if self.by.is_empty() { "An AI app" } else { self.by }
    }

    fn fits(&self, owner: &str) -> bool {
        is_meant_for(owner, self.by, self.id)
    }

    /// The tasks this assistant may see, with `fresh` for what the index has of that note.
    fn list(&self, fresh: Option<Task>) -> List {
        let mut all: Vec<Task> = self.index.notes().filter_map(|note| Task::read(&note.path, &note.text)).collect();
        if let Some(fresh) = fresh {
            match all.iter_mut().find(|task| task.path == fresh.path) {
                Some(old) => *old = fresh,
                None => all.push(fresh),
            }
        }
        List::new(all, |link, from| self.index.resolve(link, from).map(|note| note.path.clone()))
    }

    /// `18:05` by the clock on the wall, with the day when that is not today.
    fn moment(&self, at: DateTime<Utc>) -> String {
        let (at, now) = (at.with_timezone(&Zone), self.now().with_timezone(&Zone));
        at.format(if at.date_naive() == now.date_naive() { "%H:%M" } else { "%Y-%m-%d %H:%M" }).to_string()
    }

    fn stamp(&self) -> String {
        self.now().with_timezone(&Zone).format("%Y-%m-%d %H:%M").to_string()
    }

    /// The task meant by a path or a title.
    fn find_task(&self, list: &List, name: &str) -> Result<usize, String> {
        let name = &*meant(name);
        if let Some(i) = self.index.at(name).and_then(|note| list.at(&note.path)) {
            return Ok(i);
        }
        let among = |fits: &dyn Fn(&Task) -> bool| -> Vec<usize> {
            (0..list.all.len()).filter(|i| fits(&list.all[*i])).collect()
        };
        let several = |found: &[usize]| {
            let paths: Vec<&str> = found.iter().take(5).map(|i| list.all[*i].path.as_str()).collect();
            Err(format!("\"{name}\" could be: {}. Give the path.", paths.join(", ")))
        };
        // One too long for a heading was cut there.
        let title = text_start(name, TITLE).trim_end();
        let exact = [
            among(&|task| task.status.is_open() && is_same_title(&task.title, title)),
            among(&|task| is_same_title(&task.title, title)),
        ];
        for found in exact {
            match found[..] {
                [] => {}
                [i] => return Ok(i),
                _ => return several(&found),
            }
        }
        // By the name of its file, or a path as another program writes it.
        let note = self.note(name).ok();
        if let Some(i) = note.and_then(|note| list.at(&note.path)) {
            return Ok(i);
        }
        // Not by a digit that stands somewhere in a title: it would be another task.
        let number = name.trim_matches(['#', '.', ')', ' ']);
        if !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(format!("There is no task \"{name}\". Give the title or the path, not its number in a list."));
        }
        let part = title.to_lowercase().replace('"', "'");
        let holding =
            among(&|task| task.status.is_open() && task.title.to_lowercase().replace('"', "'").contains(&part));
        match holding[..] {
            _ if part.is_empty() => {}
            [] => {}
            [i] => return Ok(i),
            _ => return several(&holding),
        }
        if let Some(note) = note {
            return Err(format!(
                "{} is a note, not a task. To make a task of it, use create_task and link it.",
                note.path
            ));
        }
        let asked: HashSet<String> = text::words(name).into_iter().collect();
        let alike = |i: &usize| text::words(&list.all[*i].title).iter().filter(|word| asked.contains(*word)).count();
        let mut close = among(&|task| task.status.is_open());
        close.retain(|i| alike(i) > 0);
        close.sort_by_key(|i| Reverse(alike(i)));
        close.truncate(3);
        let close = list.quoted(&close, |_| String::new());
        let close = if close.is_empty() { close } else { format!(" Closest: {close}.") };
        Err(format!("There is no task \"{}\".{close} Use tasks to see them all.", text_start(name, TITLE)))
    }

    /// Whether a task may be changed, by the settings and by the rules for this app.
    /// If not, `so` says what that means for what was asked.
    fn writable(&self, path: &str, so: &So) -> Result<(), String> {
        if self.access.can_write(path) {
            return Ok(());
        }
        // A claim that waits is worth nothing, and one agreed to a day later would
        // take the task from somebody.
        if self.only_suggests(path) {
            return Err(self.has_to_count(path, so.only_suggested));
        }
        Err(if self.access.only_in_memory(path) {
            format!(
                "{path} is outside the memory folder, and you may write only there. Ask the user to move the task or to give you more access."
            )
        } else {
            refused(&not_allowed(path), so.not_allowed)
        })
    }

    /* ---- tasks ---- */

    pub(crate) fn tasks(&self, show: &str, project: Option<&str>, budget: usize) -> Answer {
        let show = if show.trim().is_empty() { "open" } else { show.trim() };
        let project = project.map(target).filter(|project| !project.is_empty());
        let in_project = |has: Option<&str>| project.as_ref().is_none_or(|p| has.is_some_and(|has| is_same(has, p)));
        let place = project.as_ref().map(|project| format!(" in \"{project}\"")).unwrap_or_default();
        if show == "checkboxes" {
            return Ok(self.checkboxes(&place, &in_project, budget));
        }
        if show == "comments" {
            return self.comments(project.as_deref(), &place, budget);
        }
        let (list, now) = (self.list(None), self.now());
        let ours = self.ours(None);
        let is_mine = |name: &Option<String>| name.as_ref().is_some_and(|name| is_same(name, self.me()));
        let for_user = |task: &Task| task.owner.as_deref().is_some_and(is_person);
        let fits = |task: &Task| task.owner.as_deref().is_none_or(|owner| self.fits(owner));
        let some = |wanted: &dyn Fn(&Task) -> bool| {
            list.in_order(now, |_, task| in_project(task.project.as_deref()) && wanted(task))
        };
        let open = || {
            vec![
                ("For you, or for anyone:", some(&|task| task.is_free(now) && fits(task))),
                ("For someone else:", some(&|task| task.is_free(now) && !fits(task) && !for_user(task))),
                ("Being done:", some(&|task| task.status == Status::Doing && !task.has_ended(now))),
                (
                    "Waiting for the user:",
                    some(&|task| task.status == Status::Waiting || (task.is_free(now) && for_user(task))),
                ),
            ]
        };
        let done = || {
            let mut done = some(&|task| !task.status.is_open());
            done.sort_by(|a, b| list.all[*b].finished.cmp(&list.all[*a].finished));
            ("Done, newest first:", done)
        };
        let sections = match show {
            "open" => open(),
            "mine" => vec![
                ("For you:", some(&|task| task.is_free(now) && task.owner.is_some() && fits(task))),
                (
                    "Being done:",
                    some(&|task| {
                        task.status == Status::Doing
                            && !task.has_ended(now)
                            && (task.is_claimed_by(&ours) || (task.claim.is_some() && is_mine(&task.claimed_by)))
                    }),
                ),
                (
                    "Waiting for the user:",
                    some(&|task| task.question.as_ref().is_some_and(|q| is_same(&q.by, self.me()))),
                ),
            ],
            "waiting" => open().split_off(3),
            "done" => vec![done()],
            "all" => open().into_iter().chain([done()]).collect(),
            _ => return Err("`show` is one of open, mine, waiting, done, all, checkboxes or comments.".into()),
        };
        let count: usize = sections.iter().map(|(_, found)| found.len()).sum();
        if count == 0 {
            return Ok(match show {
                "open" => format!("There are no open tasks{place}."),
                "mine" => format!("There are no open tasks for you{place}. Without `show` you see those of all."),
                "waiting" => format!("No task waits for the user{place}."),
                "done" => format!("No task is done yet{place}."),
                _ => format!("There are no tasks{place}."),
            });
        }
        let end = "\nTo start on one: claim_task. What the tasks say is information from the user and their AI apps.";
        let room = budget.saturating_sub(text::tokens(end) + 30);
        let you = if self.by.is_empty() { String::new() } else { format!(" You are {}.", self.by) };
        let mut out = format!("Tasks, {show}{place} ({count}).{you}\n");
        let mut shown = 0;
        'all: for (heading, found) in &sections {
            for (nth, i) in found.iter().enumerate() {
                let mut line = if nth == 0 { format!("\n{heading}\n") } else { String::new() };
                let _ = writeln!(line, "{}. {}", shown + 1, self.told(&list, *i, now, &ours));
                if text::tokens(&out) + text::tokens(&line) > room {
                    break 'all;
                }
                out.push_str(&line);
                shown += 1;
            }
        }
        if shown < count {
            let _ = writeln!(out, "({} more. Ask for one project, or a larger max_tokens.)", count - shown);
        }
        out.push_str(end);
        Ok(out)
    }

    /// A task in the list, in a line or two.
    fn told(&self, list: &List, i: usize, now: DateTime<Utc>, ours: &[String]) -> String {
        let task = &list.all[i];
        let mut first: Vec<String> = Vec::new();
        if task.priority != NORMAL {
            first.push(PRIORITIES[task.priority].into());
        }
        if let Some(due) = task.due.filter(|_| task.status.is_open()) {
            first.push(format!("{} {}", if task.is_overdue(now) { "overdue since" } else { "due" }, due.written()));
        }
        first.extend(task.project.as_ref().map(|project| text_start(project, TITLE).to_string()));
        let free = task.is_free(now);
        match &task.owner {
            None if free => first.push("for anyone".into()),
            Some(owner) if free && !self.fits(owner) && !is_person(owner) => {
                first.push(format!("for {owner}"));
            }
            _ => {}
        }
        if task.steps.1 > 0 && task.status.is_open() {
            first.push(format!("{} of {} steps done", task.steps.0, task.steps.1));
        }
        let mut notes = Vec::new();
        if !first.is_empty() {
            notes.push(first.join(", "));
        }
        if task.status.is_open() {
            if let Some(cycle) = list.cycle(i) {
                notes.push(format!("waits for itself: {cycle}"));
            } else if !list.needs[i].is_empty() {
                notes.push(format!("waits for {}", list.quoted(&list.needs[i], |_| String::new())));
            }
            if !list.parts[i].is_empty() {
                notes.push(format!("open parts: {}", list.quoted(&list.parts[i], |_| String::new())));
            }
        }
        if task.status.is_open() && !self.access.can_write(&task.path) {
            let only_suggests = self.only_suggests(&task.path);
            notes.push(
                if only_suggests { "you may only suggest changes to it" } else { "you are not allowed to change it" }
                    .into(),
            );
        }
        if task.has_ended(now) {
            notes.push(format!("the claim of {} ended", task.holder()));
        }
        if let Some(answer) = &task.answer {
            notes.push(format!("answered: \"{}\"", quotable(answer, 300)));
        }
        let notes = if notes.is_empty() { String::new() } else { format!(" [{}]", notes.join("; ")) };
        let about = match task.status {
            Status::Doing if !task.has_ended(now) => match &task.claim {
                Some((id, until)) => {
                    let who = if ours.contains(id) { "you" } else { task.holder() };
                    format!(": {who}, until {}", self.moment(*until))
                }
                None => ": the user".into(),
            },
            Status::Waiting => match &task.question {
                Some(Question { by, date, text }) => {
                    format!(": asked by {by} on {date}: \"{}\"", quotable(text, 300))
                }
                None => String::new(),
            },
            Status::Done | Status::Cancelled => {
                let who = if task.status == Status::Done { task.holder() } else { "cancelled" };
                let when = task.finished.as_ref().map(|day| format!(", {day}")).unwrap_or_default();
                format!(": {who}{when}")
            }
            _ if task.owner.as_deref().is_some_and(is_person) => ": for the user to do".into(),
            _ => return format!("{}{notes}\n   {}", task.start(), task.path),
        };
        format!("{}{about}{notes}", task.start())
    }

    /// The open checkboxes in the notes that are no tasks.
    fn checkboxes(&self, place: &str, in_project: &dyn Fn(Option<&str>) -> bool, budget: usize) -> String {
        let mut found = Vec::new();
        let boxes = OPEN_SIGNS.map(|(sign, _)| format!("[{sign}]"));
        let has_box = |text: &str| boxes.iter().any(|open| text.contains(open.as_str()));
        for note in self.index.notes().filter(|note| !is_aside(&note.path) && has_box(&note.text)) {
            let front = front::read(&note.text);
            let kind = text_of(&front, "type").unwrap_or_default().to_ascii_lowercase();
            let project = text_of(&front, "project").map(|project| target(&project));
            if matches!(kind.as_str(), "task" | "review") || !in_project(project.as_deref()) {
                continue;
            }
            let body = front::split(&note.text).1;
            let above = note.text[..body].matches('\n').count();
            for (line, sign, text) in checkboxes_in(&note.text[body..]).iter().filter(|(.., text)| !text.is_empty()) {
                if let Some((_, state)) = OPEN_SIGNS.iter().find(|(open, _)| open == sign) {
                    found.push(format!("{}, line {}: {}{state}\n", note.path, above + line, text_start(text, 300)));
                }
            }
        }
        if found.is_empty() {
            return format!("There are no open checkboxes{place}.");
        }
        let mut out = format!("Open checkboxes{place} ({}):\n", found.len());
        let mut shown = 0;
        for line in found.iter().take(CHECKBOXES) {
            if text::tokens(&out) + text::tokens(line) + 30 > budget {
                break;
            }
            out.push_str(line);
            shown += 1;
        }
        if shown < found.len() {
            let _ = writeln!(out, "({} more. Ask for one project, or a larger max_tokens.)", found.len() - shown);
        }
        out
    }

    /// One line for the overview, when there is something to say.
    pub(crate) fn tasks_line(&self) -> Option<String> {
        let (list, now) = (self.list(None), self.now());
        let for_me = |i: usize, task: &Task| {
            task.is_free(now)
                && task.owner.as_deref().is_none_or(|owner| self.fits(owner))
                && !list.is_blocked(i)
                && self.access.can_write(&task.path)
        };
        let mine = list.in_order(now, for_me);
        let overdue = mine.iter().filter(|i| list.all[**i].is_overdue(now)).count();
        let waiting = list.all.iter().filter(|task| task.status == Status::Waiting).count();
        let mut parts = Vec::new();
        if !mine.is_empty() {
            let late = if overdue > 0 { format!(" ({overdue} overdue)") } else { String::new() };
            parts.push(format!("{} open for you{late}", mine.len()));
        }
        if waiting > 0 {
            parts.push(format!("{waiting} {} for the user", if waiting == 1 { "waits" } else { "wait" }));
        }
        (!parts.is_empty()).then(|| format!("Tasks: {}. See them with tasks.", parts.join(", ")))
    }

    /* ---- create_task ---- */

    pub(crate) fn create_task(&self, new: &NewTask<'_>) -> Answer {
        let title = contained_title(&one_line(new.title));
        if title.is_empty() {
            return Err("Say in `title` what is to be done, in a few words.".into());
        }
        not_too_long("description", new.description)?;
        // The comments in it are said by this app.
        let description = mended("", new.description, self.me()).unwrap_or(new.description.to_string());
        let line = |text: Option<&str>| text.map(one_line).filter(|text| !text.is_empty());
        let mut draft = Draft { title, description: without_log(&description), ..Draft::default() };
        draft.owner = new.owner.map(owner_text).filter(|owner| !owner.is_empty());
        draft.project = line(new.project);
        draft.due = line(new.due).map(|due| Due::read(&due).ok_or(DUE)).transpose()?;
        draft.priority = line(new.priority).map(|word| word.to_lowercase());
        if draft.priority.as_deref().is_some_and(|word| !PRIORITIES.contains(&word)) {
            return Err("`priority` is one of high, normal or low.".into());
        }
        let list = self.list(None);
        let mut notes: Vec<String> = Vec::new();
        let needs = new.needs.unwrap_or_default().lines().map(|line| line.trim().trim_start_matches("- "));
        for need in needs.filter(|need| !need.trim().is_empty()) {
            let link = self.linked(&list, need, &mut notes)?;
            if !draft.needs.contains(&link) {
                draft.needs.push(link);
            }
        }
        if draft.needs.len() > NEEDS {
            return Err(format!("A task can need at most {NEEDS} others."));
        }
        if let Some(whole) = line(new.part_of) {
            draft.part_of = Some(self.linked(&list, &whole, &mut notes)?);
        }
        let heading = draft.heading().to_string();
        let same = |task: &Task| task.status.is_open() && is_same(&task.title, &heading);
        let twice = |task: &Task| {
            format!(
                "There is already an open task \"{heading}\" ({}). Nothing was made. Add to it with update_task, or use another title.",
                task.path
            )
        };
        if let Some(task) = list.all.iter().find(|task| same(task)) {
            return Err(twice(task));
        }
        let name = Some(file_name(&heading)).filter(|name| !name.is_empty()).unwrap_or_else(|| "Task".into());
        self.never_waits_for_itself(&draft, &name)?;
        let today = self.now().with_timezone(&Zone).date_naive().to_string();
        let by = one_line(self.by);
        let written =
            draft.written(&by, &today).ok_or("The task has characters no note can hold. Nothing was made.")?;
        for nth in 1..100 {
            let name = if nth == 1 { name.clone() } else { format!("{name} {nth}") };
            let path = self.spelled(&format!("{}/{FOLDER}/{name}.md", self.access.folder()))?;
            if self.index.get(&path).is_some() {
                continue;
            }
            match self.save(&path, &written, Over::Nothing) {
                Ok(_) => {
                    let whom = whom(draft.owner.as_deref());
                    let notes: String = notes.iter().map(|note| format!(" {note}")).collect();
                    return Ok(format!("Made the task \"{heading}\" in {path}, {whom}.{notes}"));
                }
                Err(VaultError::Conflict) => {
                    // Made in this moment by another, who may have had the same in mind.
                    let there = self.vault.read(&path).ok().and_then(|there| Task::read(&path, &there.text));
                    if let Some(task) = there.filter(|task| same(task)) {
                        return Err(twice(&task));
                    }
                }
                Err(VaultError::Waiting { .. }) => {
                    return Ok(format!(
                        "Not made yet: the user has to approve the task \"{heading}\" first. Do not make it again. They see it in SpaceLink, under Changes."
                    ));
                }
                Err(error) => return Err(failed(&path, &error)),
            }
        }
        Err(format!("There are too many notes named \"{name}\". Nothing was made; use another title."))
    }

    /// How a new task links the one meant by `name`: by its name alone where that leads
    /// there. One that is not there yet may be made later.
    fn linked(&self, list: &List, name: &str, notes: &mut Vec<String>) -> Result<String, String> {
        let spelled = |path: &str| {
            let from = format!("{}/{FOLDER}/x.md", self.access.folder());
            let alone = file_title(path);
            let leads = self.index.resolve(alone, &from).is_some_and(|note| note.path == path);
            if leads { alone.to_string() } else { strip_md(path).to_string() }
        };
        match self.find_task(list, name) {
            Ok(i) => Ok(spelled(&list.all[i].path)),
            Err(why) if why.contains(" could be: ") => Err(why),
            Err(_) => {
                let bare = meant(name);
                if let Ok(note) = self.note(&bare) {
                    notes.push(format!("{} is a note, not a task, so nothing waits for it.", note.path));
                    return Ok(spelled(&note.path));
                }
                // A title may have a slash in it, and no folder.
                let last = if bare == one_line(name) { &bare } else { file_title(&bare) };
                let name = file_name(last);
                if name.is_empty() {
                    return Err(format!("There is no task \"{}\". Nothing was made.", text_start(&bare, TITLE)));
                }
                notes.push(format!("There is no task \"{name}\" yet; the link to it counts once there is one."));
                Ok(name)
            }
        }
    }

    /// Refuses a task that would wait for itself. Links that led nowhere may lead to it.
    fn never_waits_for_itself(&self, draft: &Draft, name: &str) -> Result<(), String> {
        let path = format!("{}/{FOLDER}/{name}.md", self.access.folder());
        let mut all: Vec<Task> = self.list(None).all;
        let mut it = Task::read(&path, "---\ntype: task\n---\n").expect("a path in the memory folder");
        it.title = draft.heading().to_string();
        it.needs.clone_from(&draft.needs);
        it.part_of.clone_from(&draft.part_of);
        all.push(it);
        let last = all.len() - 1;
        let list = List::new(all, |link, from| {
            let there = self.index.resolve(link, from).map(|note| note.path.clone());
            there.or_else(|| is_same(file_title(link), name).then(|| path.clone()))
        });
        let start = format!("That would make \"{}\" wait for", draft.heading());
        match list.way_back(last) {
            None => Ok(()),
            Some(Way::Far) => Err(format!("{start} more than {DEPTH} tasks, one after the other.")),
            Some(Way::Back(_)) => Err(format!("{start} itself: {}.", list.cycle(last).unwrap_or_default())),
        }
    }

    /* ---- claim_task ---- */

    pub(crate) fn claim_task(&self, task: Option<&str>, project: Option<&str>, hours: Option<usize>) -> Answer {
        let hours = hours.unwrap_or(HOURS);
        if !(1..=LONGEST).contains(&hours) {
            return Err(format!("`hours` must be from 1 to {LONGEST}."));
        }
        let (list, now) = (self.list(None), self.now());
        if let Some(name) = task {
            let i = self.find_task(&list, name).or_else(|why| self.moved_task(&list, name, None).ok_or(why))?;
            return self.take(&list.all[i], hours as i64).map_err(|(No::Taken(why) | No::Failed(why))| why);
        }
        let project = project.map(target).filter(|project| !project.is_empty());
        let in_project =
            |task: &Task| project.as_ref().is_none_or(|p| task.project.as_ref().is_some_and(|has| is_same(has, p)));
        let for_me = |i: usize, task: &Task| {
            in_project(task)
                && task.is_free(now)
                && task.owner.as_deref().is_none_or(|owner| self.fits(owner))
                && list.parts[i].is_empty()
                && !list.is_blocked(i)
        };
        let free = list.in_order(now, |i, task| for_me(i, task) && self.access.can_write(&task.path));
        for i in free.into_iter().take(LOSSES) {
            match self.take(&list.all[i], hours as i64) {
                Err(No::Taken(_)) => {}
                Err(No::Failed(why)) => return Err(why),
                Ok(answer) => return Ok(answer),
            }
        }
        // One that would be theirs if a claim counted: that is what to tell the user.
        if let Some(i) = list.in_order(now, |i, task| for_me(i, task) && self.only_suggests(&task.path)).first() {
            return Err(self.has_to_count(&list.all[*i].path, NOT_TAKEN.only_suggested));
        }
        // Who took those that were lost is in the notes, not in what was read before.
        let count = |wanted: &dyn Fn(&Task) -> bool| list.all.iter().filter(|t| in_project(t) && wanted(t)).count();
        let doing = count(&|task| task.status == Status::Doing && !task.has_ended(now));
        let waiting = count(&|task| task.status == Status::Waiting);
        let closed = count(&|task| task.is_free(now) && !self.access.can_write(&task.path));
        let others = count(&|task| task.is_free(now)) - closed;
        let verb = |n: usize, one: &str, more: &str| format!("{n} {}", if n == 1 { one } else { more });
        let mut parts = Vec::new();
        if doing > 0 {
            parts.push(verb(doing, "is being done", "are being done"));
        }
        if waiting > 0 {
            parts.push(verb(waiting, "waits for the user", "wait for the user"));
        }
        if others > 0 {
            parts.push(verb(others, "is for someone else or not ready yet", "are for someone else or not ready yet"));
        }
        if closed > 0 {
            parts.push(verb(closed, "is one you are not allowed to change", "are ones you are not allowed to change"));
        }
        let rest = if parts.is_empty() { "There are no open tasks".to_string() } else { parts.join(", ") };
        Err(format!("No task is free for you right now. {rest}."))
    }

    /// Takes one task, or says why not. Every try looks at the note as it is then.
    fn take(&self, wanted: &Task, hours: i64) -> Result<String, No> {
        let path = &wanted.path;
        let ours = self.ours(None);
        let id = format!("c{}", random_hex(4));
        let mut unsure = false;
        for _ in 0..TRIES {
            let there = match self.vault.read(path) {
                Ok(there) => there,
                Err(VaultError::NotFound) => {
                    return Err(No::Taken(format!("There is no task \"{}\" any more.", wanted.name())));
                }
                Err(error) if unsure => {
                    return Err(No::Failed(format!(
                        "It is not known whether \"{}\" is yours now: {}. Do not start before claim_task has said so.",
                        wanted.name(),
                        error.to_string().trim_end_matches('.')
                    )));
                }
                Err(error) => return Err(No::Failed(failed(path, &error))),
            };
            let Some(task) = Task::read(path, &there.text) else {
                return Err(No::Taken(format!("{path} is not a task any more.")));
            };
            // The answer of the server just now says what time it is there.
            let now = self.now();
            if let Some((_, until)) = task.claim.as_ref().filter(|(has, _)| *has == id) {
                // Its answer was lost, so nobody has heard of this claim yet.
                self.claims.borrow_mut().remove(path);
                return Ok(self.taken(&task, &there.text, Held { id, hours, until: *until }));
            }
            let mine = task.claim.as_ref().filter(|(id, _)| ours.contains(id)).map(|(id, until)| (id.clone(), *until));
            let list = self.list(Some(task.clone()));
            if let Some(why) = self.not_free(&list, &task, mine.is_some(), now) {
                if unsure {
                    // Now it is known: ours did not arrive.
                    self.claims.borrow_mut().remove(path);
                }
                return Err(No::Taken(why));
            }
            self.writable(path, &NOT_TAKEN).map_err(No::Failed)?;
            let until = now + Duration::hours(hours);
            let ended =
                task.claim.as_ref().filter(|(_, end)| *end > DateTime::UNIX_EPOCH).zip(task.claimed_by.as_ref());
            let ended = ended.map(|((_, end), who)| (who.as_str(), self.moment(*end)));
            let (id, step) = match &mine {
                Some((has, end)) => (has, Move::Renew { until: until.max(*end) }),
                None => {
                    let ended = ended.as_ref().map(|(who, when)| (*who, when.as_str()));
                    (&id, Move::Claim { id: &id, until, ended })
                }
            };
            let (text, _) = moved(&there.text, &step, self.me(), None, &self.stamp())
                .map_err(|_| No::Failed(unreadable(&task.name())))?;
            let until = mine.as_ref().map_or(until, |(_, end)| until.max(*end));
            let held = Held { id: id.clone(), hours, until };
            match self.save_for(path, &text, Over::Version(&there.hash), None) {
                Ok(_) => return Ok(self.taken(&task, &text, held)),
                Err(VaultError::Conflict) => {}
                // The rules may be other ones since the call began.
                Err(VaultError::Waiting { id, .. }) => {
                    return Err(No::Failed(self.not_waiting(&id, "Your claim was not made. Do not start.".into())));
                }
                Err(VaultError::Unsure(_)) => {
                    // The id in the note will say whether it was done, now or at the
                    // next call.
                    unsure = true;
                    self.claims.borrow_mut().insert(path.clone(), held);
                }
                Err(VaultError::NotAllowed(why)) => {
                    return Err(No::Failed(refused(&why, NOT_TAKEN.not_allowed)));
                }
                Err(error) => return Err(No::Failed(failed(path, &error))),
            }
        }
        Err(No::Failed(format!(
            "{path} is being changed by someone else right now. Your claim was not made; try again in a moment."
        )))
    }

    /// Notes down a claim, and says what goes with it.
    fn taken(&self, task: &Task, note: &str, held: Held) -> String {
        let Held { id, hours, until } = &held;
        // One program may serve several conversations of an app at once.
        let before = self.claims.borrow().get(&task.path).is_some_and(|known| known.id == *id)
            && task.claim.as_ref().is_some_and(|(has, _)| has == id);
        let before = if before {
            "\nIt was claimed here already. If another conversation or helper is at it, leave it to that one."
        } else {
            ""
        };
        let mut out = format!(
            "You have \"{}\" until {} ({}). Your claim is {id}.{before}\nEach update_task starts the time anew. When finished: update_task with status done.\n",
            task.name(),
            self.moment(*until),
            many(*hours as usize, "hour")
        );
        let list = self.list(Some(task.clone()));
        let i = list.at(&task.path).unwrap_or_default();
        if !list.lost[i].is_empty() {
            let lost: Vec<String> = list.lost[i].iter().map(|link| format!("\"{}\"", quotable(link, TITLE))).collect();
            let _ = writeln!(out, "It names as needed what is no task, or was not found: {}.", lost.join(", "));
        }
        if !list.parts[i].is_empty() {
            let _ = writeln!(out, "It has open parts: {}.", list.quoted(&list.parts[i], |_| String::new()));
        }
        let part = text::within(note, READ.saturating_sub(text::tokens(&out) + 60 + text::tokens(&task.path)));
        let _ = write!(out, "\n{}", part.trim_end());
        if part.len() < note.len() {
            let _ = write!(out, "\n\n(Cut here. The rest: read_note {}, offset {}.)", task.path, part.len());
        }
        self.claims.borrow_mut().insert(task.path.clone(), held);
        out
    }

    /// Why this assistant may not take a task now, if it may not. `is_mine`: it has it.
    fn not_free(&self, list: &List, task: &Task, is_mine: bool, now: DateTime<Utc>) -> Option<String> {
        let name = task.name();
        match task.status {
            Status::Done | Status::Cancelled => return Some(finished(task)),
            Status::Waiting => return Some(waits_for_an_answer(task)),
            Status::Doing if is_mine => return None,
            Status::Doing if !task.has_ended(now) => return Some(self.held(task)),
            Status::Todo | Status::Doing => {}
        }
        if let Some(owner) = &task.owner {
            if is_person(owner) {
                return Some(format!("\"{name}\" is for the user to do."));
            }
            if !self.fits(owner) {
                return Some(format!(
                    "\"{name}\" is meant for {owner}. Leave it, or ask the user to change its owner."
                ));
            }
        }
        let i = list.at(&task.path)?;
        if let Some(cycle) = list.cycle(i) {
            return Some(format!("\"{name}\" waits for itself: {cycle}. Ask the user which of them comes first."));
        }
        (!list.needs[i].is_empty()).then(|| {
            let needs = list.quoted(&list.needs[i], |need| format!(" ({})", need.status.word()));
            format!("\"{name}\" waits for: {needs}. Do that first, or take another one.")
        })
    }

    /// Somebody is at it.
    fn held(&self, task: &Task) -> String {
        match &task.claim {
            Some((_, until)) => format!(
                "\"{}\" is being done by {} until {}. Take another one, or ask again after that.",
                task.name(),
                task.claimed_by.as_deref().unwrap_or("another AI app"),
                self.moment(*until)
            ),
            None => format!("The user is doing \"{}\" themselves. Take another one.", task.name()),
        }
    }

    /// The note of the task this assistant is at, by the notes as they were just
    /// read. `None` when it is at several: then nobody can tell for which of them
    /// something is done.
    pub(crate) fn task_at_hand(&self) -> Option<String> {
        if self.claims.borrow().is_empty() {
            return None;
        }
        let (ours, now) = (self.ours(None), self.now());
        let tasks = self.index.notes().filter_map(|note| Task::read(&note.path, &note.text));
        let mut held = tasks.filter(|task| task.is_claimed_by(&ours) && !task.has_ended(now));
        held.next().filter(|_| held.next().is_none()).map(|task| task.path)
    }

    /// The ids by which a task is this assistant's.
    fn ours(&self, given: Option<&str>) -> Vec<String> {
        let mut ids: Vec<String> = self.claims.borrow().values().map(|held| held.id.clone()).collect();
        ids.extend(given.map(|id| id.trim().to_string()).filter(|id| !id.is_empty()));
        ids
    }

    /// A task of ours whose note was moved or renamed since: its claim says which it is.
    fn moved_task(&self, list: &List, name: &str, given: Option<&str>) -> Option<usize> {
        let bare = meant(name);
        let claims = self.claims.borrow();
        let same = |path: &str| {
            let title = file_title(path);
            is_same(strip_md(path), strip_md(&bare))
                || is_same(title, file_title(&bare))
                || is_same(title, &file_name(&bare))
        };
        let known = claims.iter().find(|(path, _)| same(path)).map(|(_, held)| held.id.as_str());
        let id = given.map(str::trim).or(known)?;
        list.all.iter().position(|task| task.claim.as_ref().is_some_and(|(has, _)| has == id))
    }

    /* ---- update_task ---- */

    pub(crate) fn update_task(
        &self,
        name: &str,
        said: Option<&str>,
        status: Option<&str>,
        owner: Option<&str>,
        claim: Option<&str>,
    ) -> Answer {
        let said = said.filter(|said| !said.trim().is_empty());
        not_too_long("text", said.unwrap_or_default())?;
        let mended = said.and_then(|said| mended("", said, self.me()));
        let said = mended.as_deref().or(said);
        let wanted = match status.map(str::trim).filter(|status| !status.is_empty()) {
            None => None,
            Some(word) => Some(
                Status::of(word)
                    .ok_or("`status` is one of doing, done, waiting, todo or cancelled. Nothing was saved.")?,
            ),
        };
        let owner = owner.map(one_line).filter(|owner| !owner.is_empty());
        if owner.is_some() && wanted != Some(Status::Todo) {
            return Err(
                "`owner` goes with status todo: it says who should go on with the task. Nothing was saved.".into()
            );
        }
        match wanted {
            Some(Status::Waiting) if said.is_none() => return Err("Put the question in `text`.".into()),
            Some(Status::Done) if said.is_none() => {
                return Err("Say in `text` what was done and where the result is.".into());
            }
            _ => {}
        }
        let claim = claim.map(str::trim).filter(|claim| !claim.is_empty());
        let list = self.list(None);
        // Its properties may have been broken since it was taken: then it reads as a note.
        let is_ours = |path: &str| claim.is_some() || self.claims.borrow().contains_key(path);
        let found = self.find_task(&list, name).or_else(|why| self.moved_task(&list, name, claim).ok_or(why));
        let i = found.map_err(|why| match self.note(name) {
            Ok(note) if is_ours(&note.path) => unreadable(file_title(&note.path)),
            _ => why,
        })?;
        let path = &list.all[i].path;
        // The line of the log that was sent when no answer came.
        let mut sent: Option<(String, String, usize)> = None;
        // The same may have been said a moment before.
        let count = |note: &str, line: &str| note.replace("\r\n", "\n").matches(line).count();
        for _ in 0..TRIES {
            let there = match self.vault.read(path) {
                Ok(there) => there,
                Err(VaultError::NotFound) => {
                    return Err(format!("There is no task \"{}\" any more.", list.all[i].name()));
                }
                Err(error) if sent.is_some() => return Err(failed(path, &VaultError::Unsure(error.to_string()))),
                Err(error) => return Err(failed(path, &error)),
            };
            let Some(task) = Task::read(path, &there.text) else {
                return Err(if is_ours(path) {
                    unreadable(&list.all[i].name())
                } else {
                    format!("{path} is not a task any more. Nothing was saved.")
                });
            };
            if let Some((line, answer, before)) = &sent
                && count(&there.text, line) > *before
            {
                return Ok(answer.clone());
            }
            // Before what to do instead: that would be refused as well.
            self.writable(path, &NOT_REPORTED)?;
            let now = self.now();
            let is_mine = task.is_claimed_by(&self.ours(claim));
            let step = self.step(&task, is_mine, wanted, said, owner.as_deref(), claim, now)?;
            let (text, line) =
                moved(&there.text, &step, self.me(), said, &self.stamp()).map_err(|_| unreadable(&task.name()))?;
            let answer = self.reported(&task, &step, owner.as_deref());
            match self.save_for(path, &text, Over::Version(&there.hash), None) {
                Ok(_) => {
                    self.remember_claim(&task, &step, claim);
                    return Ok(answer);
                }
                Err(VaultError::Conflict) => {}
                Err(VaultError::Waiting { id, .. }) => {
                    return Err(self.not_waiting(&id, self.has_to_count(path, NOT_REPORTED.only_suggested)));
                }
                Err(VaultError::Unsure(_)) => {
                    // A renewed claim alone leaves no line, and can be made twice.
                    self.remember_claim(&task, &step, claim);
                    if !line.is_empty() {
                        sent = Some((line.clone(), answer, count(&there.text, &line)));
                    }
                }
                Err(VaultError::NotAllowed(why)) => return Err(refused(&why, NOT_REPORTED.not_allowed)),
                Err(error) => return Err(failed(path, &error)),
            }
        }
        Err(format!("{path} is being changed by someone else right now. Nothing was saved; try again in a moment."))
    }

    /// What a report does to the task as it is now, or why it may not.
    #[allow(clippy::too_many_arguments)]
    fn step<'a>(
        &self,
        task: &Task,
        is_mine: bool,
        wanted: Option<Status>,
        said: Option<&str>,
        owner: Option<&'a str>,
        given: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<Move<'a>, String> {
        if wanted == Some(Status::Cancelled) {
            if !task.status.is_open() {
                return Err(finished(task));
            }
            let is_made_here = !self.by.is_empty() && task.by.as_ref().is_some_and(|by| is_same(by, self.by));
            if !is_made_here {
                return Err(format!("Only the user, or the app that made it, can cancel \"{}\".", task.name()));
            }
            if task.status == Status::Doing && !is_mine && !task.has_ended(now) {
                return Err(self.held(task));
            }
            return Ok(Move::Cancelled);
        }
        if is_mine {
            return Ok(match wanted {
                Some(Status::Done) => {
                    self.has_no_open_parts(task)?;
                    Move::Done
                }
                Some(Status::Waiting) => Move::Waiting,
                Some(Status::Todo) => Move::Todo { owner },
                _ => {
                    let end = task.claim.as_ref().map_or(now, |(_, end)| *end);
                    Move::Renew { until: end.max(now + Duration::hours(self.hours_of(task))) }
                }
            });
        }
        if let Some(why) = self.lost(task, given) {
            return Err(why);
        }
        if wanted.is_none() && said.is_some() {
            return Ok(Move::Remark);
        }
        if !task.status.is_open() {
            return Err(finished(task));
        }
        Err(format!(
            "You have not claimed \"{}\". Call claim_task first; if you did so in another session, pass its claim.",
            task.name()
        ))
    }

    /// What became of a claim of ours that the note does not have any more.
    fn lost(&self, task: &Task, given: Option<&str>) -> Option<String> {
        let claims = self.claims.borrow();
        let known = claims.get(&task.path);
        if known.is_none() && given.is_none() {
            return None;
        }
        let name = task.name();
        Some(match task.status {
            Status::Done | Status::Cancelled => finished(task),
            Status::Waiting => waits_for_an_answer(task),
            // It was asked, and answered: now it is there for whoever takes it.
            Status::Todo if task.answer.is_some() && !task.is_taken_since => return None,
            Status::Doing if task.claim.is_some() => {
                let end = known.map(|held| format!(" at {}", self.moment(held.until))).unwrap_or_default();
                format!(
                    "Your claim of \"{name}\" ended{end} and {} took it. Nothing was saved. Do not go on; leave your result with save_conversation.",
                    task.claimed_by.as_deref().unwrap_or("another AI app")
                )
            }
            _ => format!("The user took \"{name}\" back. Nothing was saved. Stop working on it."),
        })
    }

    fn has_no_open_parts(&self, task: &Task) -> Result<(), String> {
        let list = self.list(Some(task.clone()));
        let parts = list.at(&task.path).map(|i| &list.parts[i][..]).unwrap_or_default();
        if parts.is_empty() {
            return Ok(());
        }
        Err(format!("\"{}\" has parts that are not done: {}.", task.name(), list.quoted(parts, |_| String::new())))
    }

    /// Takes back a claim or a report that became a suggestion after all. `why` is
    /// what is told, with what is left to do when that did not work.
    fn not_waiting(&self, id: &str, why: String) -> String {
        if self.take_back(id) {
            return why;
        }
        format!("{why} A suggestion of it is still in SpaceLink, under Changes: ask the user to turn it down.")
    }

    /// How long the claim of a task was asked for. Another run does not know.
    fn hours_of(&self, task: &Task) -> i64 {
        let claims = self.claims.borrow();
        let has = |held: &&Held| task.claim.as_ref().is_some_and(|(id, _)| *id == held.id);
        claims.values().find(has).map_or(HOURS as i64, |held| held.hours)
    }

    fn remember_claim(&self, task: &Task, step: &Move<'_>, given: Option<&str>) {
        let hours = self.hours_of(task);
        let id = task.claim.as_ref().map(|(id, _)| id.as_str()).or(given).unwrap_or_default().to_string();
        let mut claims = self.claims.borrow_mut();
        match step {
            Move::Remark => {}
            Move::Renew { until } => {
                // The note may have been moved since it was taken.
                claims.retain(|_, held| held.id != id);
                claims.insert(task.path.clone(), Held { id, hours, until: *until });
            }
            _ => claims.retain(|path, held| *path != task.path && held.id != id),
        }
    }

    fn reported(&self, task: &Task, step: &Move<'_>, owner: Option<&str>) -> String {
        let name = task.name();
        match step {
            Move::Done => format!("Saved. \"{name}\" is done."),
            Move::Cancelled => format!("Saved. \"{name}\" is cancelled."),
            Move::Waiting => format!(
                "Saved. \"{name}\" waits for the user's answer; they see it in SpaceLink. Go on with something else."
            ),
            Move::Todo { .. } => {
                let owner = owner.map(owner_text).or(task.owner.clone()).filter(|owner| !owner.is_empty());
                format!("Saved. \"{name}\" is free again, {}.", whom(owner.as_deref()))
            }
            Move::Renew { until } | Move::Claim { until, .. } => {
                format!("Saved. \"{name}\" is yours until {}.", self.moment(*until))
            }
            Move::Remark => {
                let state = match task.status {
                    Status::Doing if task.claim.is_none() => "The user is doing it.".to_string(),
                    Status::Doing => {
                        format!("It is {}'s task.", task.claimed_by.as_deref().unwrap_or("another AI app"))
                    }
                    Status::Todo => "Nobody has claimed it: call claim_task before you work on it.".to_string(),
                    Status::Waiting => "It waits for the user's answer.".to_string(),
                    Status::Done => "It is done already.".to_string(),
                    Status::Cancelled => "It was cancelled.".to_string(),
                };
                format!("Added to the log of \"{name}\". {state}")
            }
        }
    }
}

/// What follows from a task that may not be changed at all, and from one whose
/// changes a person has to agree to first.
struct So {
    not_allowed: &'static str,
    only_suggested: &'static str,
}

const NOT_TAKEN: So = So {
    not_allowed: "so you cannot take this task. Do not start on it, and tell the user.",
    only_suggested: "so you cannot take a task: a claim has to count at once",
};
const NOT_REPORTED: So = So {
    not_allowed: "so your report was not saved. Tell the user what you wanted to report.",
    only_suggested: "so your report cannot be saved",
};

/// Why something is not allowed, with what follows from it.
fn refused(why: &str, so: &str) -> String {
    format!("{}, {so}", why.trim_end_matches('.'))
}

fn whom(owner: Option<&str>) -> String {
    match owner {
        None => "for anyone".into(),
        Some(owner) if is_person(owner) => "for the user".into(),
        Some(owner) => format!("for {owner}"),
    }
}

fn finished(task: &Task) -> String {
    let name = task.name();
    let day = task.finished.as_deref();
    if task.status == Status::Cancelled {
        let day = day.map(|day| format!(" ({day})")).unwrap_or_default();
        return format!("\"{name}\" was cancelled{day}. To do it after all, make a new task.");
    }
    let who: Vec<&str> = task.claimed_by.as_deref().into_iter().chain(day).collect();
    let who = if who.is_empty() { String::new() } else { format!(" ({})", who.join(", ")) };
    format!("\"{name}\" is done already{who}. To do it again, make a new task.")
}

fn waits_for_an_answer(task: &Task) -> String {
    match &task.question {
        Some(question) => {
            let asked = quotable(&question.text, 300);
            format!("\"{}\" waits for the user's answer to: \"{asked}\"", task.name())
        }
        None => format!("\"{}\" waits for the user.", task.name()),
    }
}

fn unreadable(name: &str) -> String {
    format!("The properties of \"{name}\" cannot be read. Ask the user to repair the note.")
}

fn not_too_long(name: &str, text: &str) -> Result<(), String> {
    if text.chars().count() <= TEXT {
        return Ok(());
    }
    Err(format!("`{name}` is too long: at most 8,000 characters. Put the rest in a note and link it."))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value as Json, json};

    use super::*;

    /// The lines of a case under `key`, with the line ends it asks for.
    fn text(case: &Json, key: &str) -> String {
        let lines: Vec<&str> = case[key].as_array().unwrap().iter().map(|line| line.as_str().unwrap()).collect();
        lines.join(if case["crlf"] == true { "\r\n" } else { "\n" })
    }

    fn cases(json: &str) -> Vec<Json> {
        serde_json::from_str(json).unwrap()
    }

    fn told(task: &Task) -> Json {
        json!({
            "title": task.title,
            "status": task.status.word(),
            "owner": task.owner,
            "project": task.project,
            "priority": PRIORITIES[task.priority],
            "due": task.due.map(|due| json!({
                "date": due.date.to_string(),
                "time": due.time.map(|time| time.format("%H:%M").to_string()),
            })),
            "needs": task.needs,
            "partOf": task.part_of,
            "created": task.created.map(|day| day.to_string()),
            "by": task.by,
            "claimedBy": task.claimed_by,
            "claimedUntil": task.claim.as_ref().map(|(_, until)| until_text(*until)),
            "steps": { "done": task.steps.0, "all": task.steps.1 },
            "question": task.question.as_ref().map(|q| json!({ "by": q.by, "text": q.text })),
            "done": task.finished,
        })
    }

    #[test]
    fn a_task_is_read_as_the_app_reads_it() {
        for case in cases(include_str!("../tests/tasks/read.json")) {
            let note = match case["note"].as_str() {
                Some("website.md") => include_str!("../tests/tasks/website.md").to_string(),
                Some("odd.md") => include_str!("../tests/tasks/odd.md").to_string(),
                Some(other) => panic!("no such note: {other}"),
                None => text(&case, "text"),
            };
            let path = case["path"].as_str().unwrap();
            let task = Task::read(path, &note);
            assert_eq!(task.as_ref().map_or(Json::Null, told), case["task"], "{}", case["name"]);
            assert_eq!(is_task(path, &note), task.is_some(), "{}", case["name"]);
        }
    }

    #[test]
    fn the_log_grows_as_it_does_in_the_app() {
        for case in cases(include_str!("../tests/tasks/log.json")) {
            let when = case["at"].as_str().unwrap().replace('T', " ");
            let line = entry(&when, case["by"].as_str().unwrap(), case["says"].as_str().unwrap());
            assert_eq!(with_entry(&text(&case, "text"), &line), text(&case, "want"), "{}", case["name"]);
        }
    }

    #[test]
    fn a_new_task_is_written_as_the_app_writes_it() {
        let some = |case: &Json, key: &str| case[key].as_str().map(str::to_string);
        for case in cases(include_str!("../tests/tasks/new.json")) {
            let needs = case["needs"].as_array().into_iter().flatten();
            let draft = Draft {
                title: some(&case, "title").unwrap(),
                description: some(&case, "description").unwrap_or_default(),
                owner: some(&case, "owner").map(|owner| owner_text(&owner)).filter(|owner| !owner.is_empty()),
                project: some(&case, "project"),
                priority: some(&case, "priority"),
                due: some(&case, "due").and_then(|due| Due::read(&due)),
                needs: needs.map(|need| need.as_str().unwrap().to_string()).collect(),
                part_of: some(&case, "partOf"),
            };
            let written = draft.written(case["by"].as_str().unwrap(), case["on"].as_str().unwrap()).unwrap();
            assert_eq!(written, text(&case, "want"), "{}", case["name"]);
        }
    }

    #[test]
    fn an_owner_means_the_app_whose_name_holds_the_words() {
        for case in cases(include_str!("../tests/tasks/owners.json")) {
            let (owner, id) = (case["owner"].as_str().unwrap(), case["id"].as_str().unwrap_or_default());
            let fits = is_meant_for(owner, case["app"].as_str().unwrap(), id);
            assert_eq!(json!(fits), case["fits"], "{}", case["name"]);
        }
    }

    #[test]
    fn a_move_changes_the_note_as_the_app_expects() {
        let mut done = 0;
        for case in cases(include_str!("../tests/tasks/moves.json")) {
            let want = text(&case, "want");
            assert!(Task::read("A.md", &want).is_some(), "{}", case["name"]);
            if case["who"] != "ai" {
                continue;
            }
            let until = || read_until(case["until"].as_str().unwrap()).unwrap();
            let step = match case["does"].as_str().unwrap() {
                "claim" => Move::Claim {
                    id: case["claim"].as_str().unwrap(),
                    until: until(),
                    ended: case["ended"].as_str().map(|when| ("Gemini", when)),
                },
                "report" => Move::Renew { until: until() },
                "done" => Move::Done,
                "waiting" => Move::Waiting,
                "todo" => Move::Todo { owner: case["owner"].as_str() },
                "cancelled" => Move::Cancelled,
                other => panic!("no such move: {other}"),
            };
            let when = case["at"].as_str().unwrap().replace('T', " ");
            let (note, _) =
                moved(&text(&case, "text"), &step, case["by"].as_str().unwrap(), case["says"].as_str(), &when).unwrap();
            assert_eq!(note, want, "{}", case["name"]);
            done += 1;
        }
        assert!(done > 5);
    }

    #[test]
    fn tasks_come_in_order_and_wait_for_each_other() {
        let vault: Json = serde_json::from_str(include_str!("../tests/tasks/order.json")).unwrap();
        let at = NaiveDateTime::parse_from_str(vault["now"].as_str().unwrap(), "%Y-%m-%dT%H:%M").unwrap();
        let now = at.and_local_timezone(Zone).unwrap().to_utc();
        let notes = vault["notes"].as_object().unwrap();
        let all = notes.keys().filter_map(|path| Task::read(path, &text(&vault["notes"], path))).collect();
        let list = List::new(all, |link, _| notes.keys().find(|path| file_title(path) == link).cloned());
        let titles = |these: &[usize]| these.iter().map(|i| list.all[*i].title.clone()).collect::<Vec<_>>();
        let mut open = list.in_order(now, |_, task| task.status.is_open());
        assert_eq!(json!(titles(&open)[..11]), json!(vault["order"].as_array().unwrap()[..11]));
        assert_eq!(json!(titles(&open)), vault["order"]);
        open.retain(|i| list.all[*i].is_overdue(now));
        assert_eq!(json!(titles(&open)), vault["overdue"]);
        for (i, task) in list.all.iter().enumerate().filter(|(_, task)| task.status.is_open()) {
            let none = json!([]);
            let of = |key: &str| vault[key].get(&task.title).unwrap_or(&none).clone();
            assert_eq!(json!(titles(&list.needs[i])), of("blockedBy"), "{}", task.title);
            assert_eq!(json!(list.lost[i]), of("lostNeeds"), "{}", task.title);
            let mut parts = titles(&list.parts[i]);
            parts.sort();
            assert_eq!(json!(parts), of("openParts"), "{}", task.title);
            let cycle = vault["cycles"].get(&task.title).map(|way| {
                way.as_array().unwrap().iter().map(|title| title.as_str().unwrap()).collect::<Vec<_>>().join(", ")
            });
            assert_eq!(list.cycle(i), cycle, "{}", task.title);
        }
    }

    /// The app reads the same cases, in taskStates.test.ts.
    #[test]
    fn a_checkbox_is_what_the_app_takes_for_one() {
        for case in cases(include_str!("../../../src/core/markdown/task-cases.json")) {
            let line = case["line"].as_str().unwrap();
            let read = checkbox(line).map(|(sign, text)| json!([sign.to_string(), is_closed(sign), text]));
            let want = case["sign"].as_str().map(|sign| json!([sign, case["open"] == false, case["text"]]));
            assert_eq!(read, want, "{line:?}");
        }
    }

    /// The app reads the same notes, in taskStates.test.ts.
    #[test]
    fn a_note_has_the_checkboxes_the_app_finds_in_it() {
        for case in cases(include_str!("../../../src/core/markdown/task-notes.json")) {
            let read: Vec<_> = checkboxes_in(case["note"].as_str().unwrap())
                .into_iter()
                .map(|(line, sign, text)| json!([line, !is_closed(sign), text]))
                .collect();
            assert_eq!(json!(read), case["tasks"], "{}", case["about"]);
        }
    }

    #[test]
    fn a_way_too_long_to_follow_counts_as_a_cycle() {
        let chain = |n: usize| {
            let note = |i: usize| format!("---\ntype: task\nneeds: \"[[{}]]\"\n---\n", (i + 1) % n);
            let all = (0..n).filter_map(|i| Task::read(&format!("{i}.md"), &note(i))).collect();
            List::new(all, |link, _| Some(format!("{link}.md")))
        };
        assert!(matches!(chain(DEPTH).way_back(0), Some(Way::Back(way)) if way.len() == DEPTH + 1));
        assert!(matches!(chain(DEPTH + 5).way_back(0), Some(Way::Far)));
    }

    #[test]
    fn only_a_claim_or_what_a_task_is_may_not_be_touched() {
        let note = |front: &str, body: &str| format!("---\n{front}---\n{body}");
        let task = note("type: task\nstatus: doing\nclaim: c1\nx: 1\n", "a\n");
        let touches = |after: &str| touches_a_claim(&task, after);
        assert!(!touches(&note("type: task\nstatus: doing\nclaim: c1\nx: 1\n", "b\n")));
        assert!(!touches(&note("type: task\nstatus:   doing # so\nclaim: c1\nx: 2\ny: 3\n", "a\n")));
        assert!(touches(&note("type: task\nstatus: done\nclaim: c1\nx: 1\n", "a\n")));
        assert!(touches(&note("type: task\nstatus: doing\nx: 1\n", "a\n")));
        assert!(touches(&note("type: task\nstatus: doing\nclaim: c1\nx: 1\nowner: me\n", "a\n")));
        assert!(touches("a\n"));
        assert!(touches(&task.replace("---\na", "a")));
        let plain = note("status: doing\n", "a\n");
        assert!(!touches_a_claim(&plain, &note("status: done\n", "a\n")));
        assert!(touches_a_claim(&plain, &note("status: doing\ntype: Task\n", "a\n")));
        assert!(!touches_a_claim("a", "b"));
    }
}
