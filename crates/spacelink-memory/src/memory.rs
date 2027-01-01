//! What an assistant can do with the vault. Each call reads the settings and
//! the vault anew, so a switch turned off, or a note edited, a moment ago
//! counts at once.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Local as Zone, NaiveDate, Utc};
use serde_json::Value;
use spacelink_server::HistoryOptions;
use spacelink_server::common::util::random_base64url;
use spacelink_server::vault::windows_refuses;

use crate::access::{Access, clean, fold, key};
use crate::app::App;
use crate::canvas::{Seen, canvas_path, changes_from};
use crate::client::{About, Because, Meanings, Over, Text, Vault, VaultError, too_large};
use crate::comments::{self, Entry};
use crate::files::{Meant, Remarks, only_a_base};
use crate::filters::{self, Query};
use crate::index::{Hit, Index, Note, answers, asked, day_of, strip_md, title};
use crate::local::Local;
use crate::meaning::{self, Off};
use crate::review::{Clash, Part, is_answer, is_of_the_week, is_review};
use crate::table::{Asked, is_base, is_canvas, with_room};
use crate::tasks::{Claims, NewTask, is_task, one_line, quotable, touches_a_claim};
use crate::waiting::not_saved_yet;
use crate::{text, turn};

/// Where the notes are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// A folder on this PC, served on this loopback port while the app runs.
    /// While it does not, every assistant app has a server of its own on the
    /// folder, and `lock` is the file that keeps changes in turn (`turn`). `keys`
    /// is the file with the rules of the AI apps, `history` how long old versions
    /// are kept, and `meaning` the folder of the language model, for search by
    /// meaning: the app's own, which hold while it is closed too.
    Here {
        root: PathBuf,
        port: u16,
        token: String,
        lock: PathBuf,
        keys: PathBuf,
        history: HistoryOptions,
        meaning: Option<PathBuf>,
    },
    /// Another PC that shares its notes. `token` is its access token, or a key made
    /// for this AI.
    Elsewhere { address: String, token: String },
}

/// What one call goes by.
#[derive(Debug, Clone)]
pub struct Settings {
    pub access: Access,
    pub place: Place,
}

/// Reads the settings, or says in a sentence why there is no memory now.
pub type Source = Box<dyn Fn() -> Result<Settings, String> + Send + Sync>;

/// What a tool answers: text for the assistant, or a sentence on what is wrong.
pub type Answer = Result<String, String>;

/// Who the reader is and what they prefer. Always told first.
pub const ABOUT: &str = "About me";
/// Where the app keeps its bookmarks, and with them the searches that were saved.
const BOOKMARKS: &str = "Bookmarks.md";
const GENERAL: &str = "General";
pub(crate) const CONVERSATIONS: &str = "Conversations";

/// Tokens of an answer, unless asked otherwise, and at most. AI apps cut a long
/// answer without a word to us, some in its middle: OpenClaw from 16 000
/// characters on, Codex from 40 000, Claude Code from 50 000. What was cut would
/// count as read, and a note could be replaced that nobody has seen.
const RECALL: usize = 2000;
const OVERVIEW: usize = 2000;
pub(crate) const READ: usize = 4000;
const TASKS: usize = 2000;
const TABLE: usize = 2000;
const LARGEST: usize = 4200;
const SMALLEST: usize = 200;
/// The most passages recall shows of notes that have none of the words, and the most
/// such notes it names after that.
const CLOSE_ONES: usize = 5;
const CLOSE_NAMES: usize = 15;
/// The most notes recall shows only the properties of: fifty meetings with the
/// same people would leave no room for what was said.
const PROPERTIES: usize = 8;

/// The most characters of a reason. The history keeps no more.
const REASON: usize = 300;

/// How long a change waits for the others: AI apps give up a call after a
/// minute, and would not hear that nothing was saved.
const PATIENCE: Duration = Duration::from_secs(20);

/// Or two could work at one task: a claim is worth something only while nothing
/// else can write one.
const OF_A_TASK: &str = "Use claim_task and update_task for a task's status. Nothing was saved; the text below the properties can be edited.";

/// Or an AI app could tick off for the user what it found itself.
const OF_THE_REVIEW: &str = "Use file_review for Review.md. Nothing was saved.";

/// After an answer that a search by meaning had a part in, before it was ready.
const STILL_READING: &str = "Search by meaning is still reading the notes, so some may be missing.";

/// Whoever writes the whole file anew loses cards.
const OF_A_CANVAS: &str = "Use edit_canvas for a canvas.";
/// Behind what was done, when a comment is not as the assistant wrote it.
const MENDED: &str = "What you wrote in a comment was changed so that it stays in its place, or under your own name: read the note before you change it again. edit_note with `comment` does this by itself.";

const STOPPED: &str = "Stopped. Nothing was saved.";

/// Tries at a change while others change the same note. All AI apps file into the one review
/// note, and of four at it an app loses three tries in four, while each try takes milliseconds.
const TRIES: usize = 30;

/// The memory, as one AI app asks for it. Copies share what is read.
#[derive(Clone)]
pub struct Memory {
    shared: Arc<Shared>,
    app: App,
    /// The id the app was connected with. Empty when its command says none.
    given: String,
    /// What the changes of one run have in common in the history. Without it
    /// they are put together by their time.
    session: Option<String>,
    /// Why the change of this call is made, as the assistant says it.
    why: Option<String>,
    stopped: Arc<dyn Fn() -> bool + Send + Sync>,
}

struct Shared {
    source: Source,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    local: Option<Local>,
    index: Index,
    shown: RefCell<HashMap<String, Shown>>,
    drawn: RefCell<HashMap<String, (String, Seen)>>,
    remarks: RefCell<Remarks>,
    claims: RefCell<Claims>,
    off: Off,
}

/// What this assistant has read of a note: the version, and how far from the
/// start without a gap. Only a version read to its end may be replaced whole.
struct Shown {
    hash: String,
    to: usize,
}

/// One call's view: where, how far, and the notes as they are now.
pub(crate) struct View<'a> {
    pub(crate) vault: Vault,
    pub(crate) access: Access,
    pub(crate) index: &'a Index,
    shown: &'a RefCell<HashMap<String, Shown>>,
    /// The same of canvases: the version, and which of its cards were read.
    pub(crate) drawn: &'a RefCell<HashMap<String, (String, Seen)>>,
    /// The comments on canvases, as far as those were looked at.
    pub(crate) remarks: &'a RefCell<Remarks>,
    /// The tasks this assistant has taken: the note's path, and what says that
    /// it is theirs.
    pub(crate) claims: &'a RefCell<Claims>,
    /// Whether the server said that it has no search by meaning now.
    off: &'a Off,
    /// The app's name, empty when it says none, and its id.
    pub(crate) by: &'a str,
    pub(crate) id: &'a str,
    why: Option<&'a str>,
    pub(crate) stopped: &'a dyn Fn() -> bool,
    /// The notes' folder, when it is on this PC.
    root: Option<PathBuf>,
    /// What the server says of itself; `None` when it knows no such question.
    pub(crate) about: Option<About>,
}

/// What became of a change.
pub(crate) enum Done {
    /// The note said so already.
    Nothing,
    /// Made; the note's hash now.
    Saved(String),
    /// Kept, until a person agrees to it.
    Waits,
}

impl Memory {
    pub fn new(source: Source) -> Memory {
        let shared = Arc::new(Shared { source, state: Mutex::default() });
        let (app, given) = (App::default(), String::new());
        Memory { shared, app, given, session: None, why: None, stopped: Arc::new(|| false) }
    }

    /// With the id of the app it is for, as `--app` gives it.
    pub fn set_up_as(self, id: &str) -> Memory {
        Memory { app: App::new(id, ""), given: id.to_string(), ..self }
    }

    /// For one app until it stops: what it changes meanwhile is one piece of work.
    pub fn in_one_session(self) -> Memory {
        Memory { session: Some(random_base64url(16)), ..self }
    }

    /// For one call: which app asks, and whether it has taken the call back.
    pub fn asked_by(&self, app: &str, stopped: impl Fn() -> bool + Send + Sync + 'static) -> Memory {
        Memory { app: App::new(&self.given, app), stopped: Arc::new(stopped), ..self.clone() }
    }

    /// With the reason for what is changed next. It is one line, and short.
    pub fn because(&self, why: Option<&str>) -> Memory {
        let why = why.map(one_line).map(|why| text_start(&why, REASON).trim_end().to_string());
        Memory { why: why.filter(|why| !why.is_empty()), ..self.clone() }
    }

    pub(crate) fn reading(&self, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        self.with(false, act)
    }

    pub(crate) fn changing(&self, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        self.with(true, act)
    }

    fn with(&self, changes: bool, act: impl FnOnce(&View<'_>) -> Answer) -> Answer {
        let mut settings = (self.shared.source)()?;
        let mut state = self.shared.state.lock().unwrap_or_else(PoisonError::into_inner);
        let state = &mut *state;
        let stopped = &*self.stopped;
        if stopped() {
            return Err(STOPPED.into());
        }
        // Before looking whether the app runs, which it starts and stops in a
        // turn of its own, so that the answer holds until the change is made.
        let mut _turn = None;
        if let (true, Place::Here { lock, .. }) = (changes, &settings.place) {
            let taken = turn::take_unless(lock, PATIENCE, stopped)
                .map_err(|error| format!("Could not save safely ({error}). Nothing was changed."))?;
            if stopped() {
                return Err(STOPPED.into());
            }
            _turn = Some(taken.ok_or("Another AI app is still saving. Nothing was changed; try again in a moment.")?);
            // The port may be another one since.
            settings = (self.shared.source)()?;
        }
        let (vault, about) = self.connect(&settings.place, &mut state.local)?;
        let access = settings.access.held_to(about.as_ref().and_then(About::rules));
        state.index.refresh(&vault, &access).map_err(|error| not_read(&error))?;
        let root = match settings.place {
            Place::Here { root, .. } => Some(root),
            Place::Elsewhere { .. } => None,
        };
        let (index, shown, claims, off) = (&state.index, &state.shown, &state.claims, &state.off);
        let (drawn, remarks) = (&state.drawn, &state.remarks);
        let (by, id, why) = (self.app.name.as_str(), self.app.told().0, self.why.as_deref());
        act(&View { vault, access, index, shown, drawn, remarks, claims, off, by, id, why, stopped, root, about })
    }

    pub fn overview(&self, max_tokens: Option<usize>) -> Answer {
        let budget = budget(max_tokens, OVERVIEW);
        self.reading(|view| view.overview(budget))
    }

    pub fn recall(&self, query: &str, folder: Option<&str>, max_tokens: Option<usize>) -> Answer {
        self.look_up(query, folder, max_tokens, false)
    }

    /// The same, to answer a question with: the passages alone, each with a number and
    /// its lines, for the source of every sentence.
    pub fn cite(&self, query: &str, folder: Option<&str>, max_tokens: Option<usize>) -> Answer {
        self.look_up(query, folder, max_tokens, true)
    }

    fn look_up(&self, query: &str, folder: Option<&str>, max_tokens: Option<usize>, cite: bool) -> Answer {
        let asked = filters::read(query, true);
        let budget = budget(max_tokens, RECALL);
        self.reading(|view| view.look_up(query, asked, folder, budget, cite))
    }

    pub fn remember(&self, what: &str, topic: Option<&str>) -> Answer {
        let what = what.trim();
        if what.is_empty() {
            return Err("There is nothing to remember in `text`.".into());
        }
        self.changing(|view| view.remember(what, topic.unwrap_or_default()))
    }

    pub fn read_note(&self, path: &str, offset: usize, max_tokens: Option<usize>) -> Answer {
        let budget = budget(max_tokens, READ);
        self.reading(|view| view.read_note(path, offset, budget))
    }

    pub fn write_note(&self, path: &str, content: &str, version: Option<&str>) -> Answer {
        if content.trim().is_empty() {
            return Err("`content` is empty. To take something out of a note, use edit_note.".into());
        }
        self.changing(|view| view.write_note(path, content, version))
    }

    pub fn edit_note(&self, path: &str, old: &str, new: &str, every: bool) -> Answer {
        if old.trim().is_empty() {
            return Err("`old_text` is empty. Copy the text to change from read_note.".into());
        }
        self.changing(|view| view.edit_note(path, old, new, every))
    }

    /// A comment about the block that holds `at`, or an answer when that is in a comment.
    pub fn comment_note(&self, path: &str, at: &str, text: &str) -> Answer {
        if at.trim().is_empty() {
            return Err("`old_text` is empty. Copy a piece of what the comment is about, or of the comment to answer, from read_note.".into());
        }
        if comments::says_nothing(text) {
            return Err("`comment` is empty.".into());
        }
        self.changing(|view| view.comment_note(path, at, text))
    }

    /// Notes as rows: those of a base, those a filter takes, or those of both.
    pub fn table(&self, asked: &Asked<'_>, max_tokens: Option<usize>) -> Answer {
        if asked.base.trim().is_empty() && asked.filter.trim().is_empty() {
            return Err("Give a base, a filter, or both.".into());
        }
        let budget = budget(max_tokens, TABLE);
        with_room(|| self.reading(|view| view.table(asked, budget)))
    }

    /// `changes` is a list of them as JSON, or text that holds one.
    pub fn edit_canvas(&self, path: &str, changes: &Value, version: Option<&str>) -> Answer {
        let path = canvas_path(path)?;
        let changes = changes_from(changes)?;
        self.changing(|view| view.edit_canvas(&path, &changes, version))
    }

    pub fn list_notes(&self, folder: Option<&str>, offset: usize, limit: usize) -> Answer {
        self.reading(|view| view.list_notes(folder, offset, limit.clamp(1, 200)))
    }

    pub fn links(&self, path: &str) -> Answer {
        self.reading(|view| view.links(path))
    }

    pub fn save_conversation(&self, name: &str, summary: &str) -> Answer {
        let summary = summary.trim();
        let whole = name.split(|c: char| c.is_whitespace() || c.is_control()).filter(|word| !word.is_empty());
        let whole = whole.collect::<Vec<_>>().join(" ");
        let name = file_name(&whole);
        if summary.is_empty() || name.is_empty() {
            return Err("Give the conversation a `title` and a `summary`.".into());
        }
        self.changing(|view| view.save_conversation(&name, text_start(&whole, 300), summary))
    }

    /// `show` is one of `open`, `mine`, `waiting`, `done`, `all`, `checkboxes` and
    /// `comments`; empty is `open`.
    pub fn tasks(&self, show: &str, project: Option<&str>, max_tokens: Option<usize>) -> Answer {
        let budget = budget(max_tokens, TASKS);
        self.reading(|view| view.tasks(show, project, budget))
    }

    pub fn create_task(&self, new: &NewTask<'_>) -> Answer {
        self.changing(|view| view.create_task(new))
    }

    /// Without `task` the next one that is free for this app.
    pub fn claim_task(&self, task: Option<&str>, project: Option<&str>, hours: Option<usize>) -> Answer {
        self.changing(|view| view.claim_task(task, project, hours))
    }

    /// `claim` is the id `claim_task` gave, for who took the task in another run.
    pub fn update_task(
        &self,
        task: &str,
        text: Option<&str>,
        status: Option<&str>,
        owner: Option<&str>,
        claim: Option<&str>,
    ) -> Answer {
        self.changing(|view| view.update_task(task, text, status, owner, claim))
    }

    /// The running app when there is one, else a server of our own. Ours stops as
    /// soon as the app is back: two would each keep their own order of writes.
    ///
    /// What the server says of itself comes along. When it does not say it, no call
    /// goes on as if there were no rules.
    fn connect(&self, place: &Place, local: &mut Option<Local>) -> Result<(Vault, Option<About>), String> {
        let vault = |address: &str, token: &str| Vault::new(address, token, &self.app, self.session.as_deref());
        let known = |vault: Vault| match vault.about() {
            Ok(about) => Ok((vault, Some(about))),
            Err(VaultError::NotFound) => Ok((vault, None)),
            Err(error) => Err(not_read(&error)),
        };
        match place {
            Place::Elsewhere { address, token } => {
                *local = None;
                let vault = vault(address, token);
                if !vault.is_there(Duration::from_secs(5)) {
                    return Err(format!(
                        "The PC that has the notes does not answer at {address}. SpaceLink must be running there, with sharing on."
                    ));
                }
                known(vault)
            }
            Place::Here { root, port, token, lock, keys, history, meaning } => {
                let app = vault(&format!("http://127.0.0.1:{port}"), token);
                if *port != 0 && app.is_there(Duration::from_millis(500)) {
                    match app.about() {
                        Ok(about) => {
                            *local = None;
                            return Ok((app, Some(about)));
                        }
                        // Another vault's server holds the port, or the app is just
                        // stopping.
                        Err(VaultError::Denied | VaultError::NotFound | VaultError::Unreachable(_)) => {}
                        // It is the app, and it will not have this one: a server of
                        // our own is not the way round that.
                        Err(error) => return Err(not_read(&error)),
                    }
                }
                if local.as_ref().is_none_or(|local| !local.serves(root, *history)) {
                    *local = None;
                    let started = Local::start(root, lock.parent(), keys, *history, meaning.as_deref());
                    *local = Some(started.map_err(|why| format!("Could not open the notes: {why}."))?);
                }
                let local = local.as_ref().expect("started above");
                known(vault(&local.address(), local.token()))
            }
        }
    }
}

impl View<'_> {
    /// The time by the server's clock. How long a task is somebody's is told by
    /// that one, for the clocks of two PCs may be hours apart.
    pub(crate) fn now(&self) -> DateTime<Utc> {
        Utc::now() + chrono::Duration::milliseconds(self.vault.ahead.get())
    }

    fn overview(&self, budget: usize) -> Answer {
        let access = &self.access;
        let folder = access.folder();
        let mut out = String::new();
        let about = self.about.as_ref();
        let name = about.map(|about| about.name.as_str()).unwrap_or_default();
        let Some(reach) = access.reach() else {
            return Ok(format!(
                "Vault \"{name}\". You are not allowed to see any of these notes. The user can change that in SpaceLink."
            ));
        };
        let _ = writeln!(out, "Vault \"{name}\": {}. {reach}", many(self.index.len(), "note"));
        if about.is_some_and(|about| !about.keeps_history()) {
            let _ = writeln!(out, "This server keeps no history, so changes made here cannot be undone in SpaceLink.");
        }
        out.push_str(&self.suggestions(budget.saturating_sub(text::tokens(&out)) / 4));
        // Tasks are told of in one line: forty of them would leave no room.
        let (tasks, notes): (Vec<&Note>, Vec<&Note>) =
            self.index.by_date().into_iter().partition(|note| is_task(&note.path, &note.text));
        let lines = [if tasks.is_empty() { None } else { self.tasks_line() }, self.comments_line()];
        let tasks_line =
            Some(lines.into_iter().flatten().collect::<Vec<_>>().join("\n")).filter(|line| !line.is_empty());
        // Nor is what was found in the notes and settled something that is remembered.
        let (reviews, notes): (Vec<&Note>, Vec<&Note>) = notes.into_iter().partition(|note| self.repeats(note));
        let (mut talks, topics): (Vec<&Note>, Vec<&Note>) =
            notes.into_iter().filter(|note| access.in_memory(&note.path)).partition(|note| self.is_talk(&note.path));
        if topics.is_empty() && talks.is_empty() {
            let has_others = tasks.iter().chain(&reviews).any(|note| access.in_memory(&note.path));
            let empty = if self.index.notes().next().is_none() || has_others {
                "Nothing is remembered yet.".to_string()
            } else {
                format!("Nothing is in the memory folder `{folder}/` yet.")
            };
            // Not what would be refused.
            let use_it = if access.can_propose(&format!("{folder}/{GENERAL}.md")) {
                " Use `remember` and `save_conversation` for what should outlast this conversation."
            } else {
                ""
            };
            let _ = writeln!(out, "\n{empty}{use_it}");
            if let Some(line) = &tasks_line {
                let _ = writeln!(out, "\n{line}");
            }
            // What is known may be in the notes themselves.
            let others = self.index.by_date().into_iter().filter(|note| !is_task(&note.path, &note.text));
            for (nth, note) in others.take(5).enumerate() {
                if nth == 0 {
                    let _ = writeln!(out, "\n# Notes changed last (recall searches all of them)");
                }
                let _ = writeln!(out, "- {} ({})", note.path, day(note.mtime));
            }
            return Ok(text::within(&out, budget).to_string());
        }
        by_day(&mut talks);
        // Each part leaves room for those after it: who the reader is, what was
        // done last, what there is, and what it says as far as that goes.
        let about = key(&self.in_there(format!("{folder}/{ABOUT}.md")));
        let (first, rest): (Vec<&Note>, Vec<&Note>) = topics.iter().partition(|note| key(&note.path) == about);
        let left = |out: &str| budget.saturating_sub(text::tokens(out));
        let tell = |out: &mut String, note: &Note, room: usize| {
            let head = format!("\n## {}", note.path);
            let room = room.saturating_sub(text::tokens(&head) + 10);
            if room < 30 {
                return false;
            }
            // The end is the newest part of a memory.
            let (cut, body) = ending(body(note), room);
            let _ = write!(out, "{head}{}\n{body}\n", if cut { " (its end)" } else { "" });
            true
        };
        for note in first {
            let room = left(&out) / 3;
            tell(&mut out, note, room);
        }
        if !talks.is_empty() {
            let room = left(&out) / 2;
            let _ = writeln!(out, "\n# Latest work, newest first, by all the user's AI apps");
            let shown = self.latest(&mut out, &talks, 3, room);
            let room = left(&out) / 2;
            let rest = &talks[shown..];
            let from = out.len();
            let mut named = 0;
            for note in rest.iter().take(8 - shown) {
                let line = format!("- {}\n", note.path);
                if text::tokens(&out[from..]) + text::tokens(&line) > room {
                    break;
                }
                out.push_str(&line);
                named += 1;
            }
            if named < rest.len() {
                let more = rest.len() - named;
                let _ = writeln!(out, "- and {more} more: see list_notes, folder `{folder}/{CONVERSATIONS}`");
            }
        }
        // The first to go when there is little room.
        if let Some(line) = tasks_line.filter(|line| text::tokens(line) * 10 <= left(&out)) {
            let _ = writeln!(out, "\n{line}");
        }
        if !topics.is_empty() {
            let _ = writeln!(out, "\n# Topics, newest first");
            let room = left(&out) / 2;
            let from = out.len();
            let mut named = 0;
            for note in topics.iter().take(20) {
                let line = format!("- {} ({})\n", note.path, day(note.mtime));
                if text::tokens(&out[from..]) + text::tokens(&line) > room {
                    break;
                }
                out.push_str(&line);
                named += 1;
            }
            if named < topics.len() {
                let _ = writeln!(out, "- and {} more: see list_notes, folder `{folder}`", topics.len() - named);
            }
        }
        for note in rest {
            let room = left(&out);
            if room < 80 || !tell(&mut out, note, room) {
                break;
            }
        }
        Ok(text::within(&out, budget).to_string())
    }

    /// Writes what the newest of `talks` say, at most `most`, the newest with
    /// the most room. Returns how many.
    fn latest(&self, out: &mut String, talks: &[&Note], most: usize, budget: usize) -> usize {
        let from = out.len();
        let mut shown = 0;
        let few = talks.len().min(most);
        for note in &talks[..few] {
            let left = budget.saturating_sub(text::tokens(&out[from..]));
            let share = if shown + 1 == few { left } else { left / 2 };
            let head = format!("## {}", note.path);
            let room = share.saturating_sub(text::tokens(&head) + 12);
            if room < 40 {
                break;
            }
            let (cut, said) = end_of_talk(body(note), room);
            let _ = write!(out, "{head}{}\n{said}\n\n", if cut { " (its end)" } else { "" });
            shown += 1;
        }
        shown
    }

    /// The saved conversations, newest first.
    fn talks(&self, inside: &dyn Fn(&str) -> bool) -> Vec<&Note> {
        let mut talks: Vec<&Note> =
            self.index.by_date().into_iter().filter(|note| self.is_talk(&note.path) && inside(&note.path)).collect();
        by_day(&mut talks);
        talks
    }

    /// What was done last, or on a day: the conversations, what was remembered
    /// on it, and the notes named after it. `else_last` tells of the latest work
    /// when there is nothing of that day.
    fn lately(&self, day: Option<NaiveDate>, else_last: bool, inside: &dyn Fn(&str) -> bool, budget: usize) -> String {
        let talks = self.talks(inside);
        let mut out = String::new();
        let Some(day) = day else {
            if !talks.is_empty() {
                let _ = writeln!(out, "# Latest work, newest first");
                self.latest(&mut out, &talks, 3, budget);
            }
            return out;
        };
        let _ = writeln!(out, "# Work of {day}");
        let of_day: Vec<&Note> = talks.iter().filter(|note| day_of_talk(note) == Some(day)).copied().collect();
        let shown = self.latest(&mut out, &of_day, 12, budget * 2 / 3);
        let mut any = !of_day.is_empty();
        let mut others: Vec<&str> = of_day[shown..].iter().map(|note| note.path.as_str()).collect();
        for note in self.index.by_date() {
            if self.is_talk(&note.path) || !inside(&note.path) {
                continue;
            }
            let said = if self.access.in_memory(&note.path) { memories_of(&note.text, day) } else { String::new() };
            let diary = said.is_empty() && note.day == Some(day);
            let said = if diary { body(note) } else { &said };
            if said.is_empty() && !diary {
                continue;
            }
            any = true;
            let head = format!("## {}", note.path);
            let room = budget.saturating_sub(text::tokens(&out) + text::tokens(&head) + 45);
            if room < 40 {
                others.push(&note.path);
                continue;
            }
            // Something is left for those after it.
            let room = room.min((room / 2).max(80));
            let part = if diary { text::within(said, room) } else { ending(said, room).1 };
            let cut = match (part.len() < said.len(), diary) {
                (true, true) => " (its start)",
                (true, false) => " (its end)",
                _ => "",
            };
            let _ = writeln!(out, "{head}{cut}\n{}\n", part.trim_end());
        }
        for (nth, path) in others.iter().enumerate() {
            let line = format!("- also of that day: {path}\n");
            if text::tokens(&out) + text::tokens(&line) + 10 > budget {
                let _ = writeln!(out, "- and {} more of that day", others.len() - nth);
                break;
            }
            out.push_str(&line);
        }
        if !any {
            let _ = writeln!(out, "Nothing was saved that day.");
            if else_last && !talks.is_empty() {
                let _ = writeln!(out, "\n# Latest work, newest first");
                self.latest(&mut out, &talks, 3, budget.saturating_sub(40));
            }
        }
        out
    }

    /// The newest conversations about what is asked, when it asks how far that
    /// is, or is the name of some. However well an older one fits, the newest
    /// has what is done and what is open now.
    fn last_about(&self, query: &str, inside: &dyn Fn(&str) -> bool) -> Vec<&Note> {
        let words = asked(query);
        let rest: Vec<&str> = words.iter().map(String::as_str).filter(|word| !LATELY.contains(word)).collect();
        if rest.is_empty() {
            return Vec::new();
        }
        let of_talks = |path: &str| self.is_talk(path) && inside(path);
        let hits = self.index.search(&rest.join(" "), &self.access, Zone::now().timestamp_millis(), &of_talks);
        let how_far = rest.len() < words.len();
        let mut talks: Vec<&Note> = Vec::new();
        for hit in hits.iter().filter(|hit| if how_far { hit.all } else { hit.named }) {
            if !talks.iter().any(|note| note.path == hit.note.path) {
                talks.push(hit.note);
            }
        }
        // Those of one day in the order they were changed.
        talks.sort_by_key(|note| std::cmp::Reverse((day_of_talk(note), note.mtime)));
        talks.truncate(if how_far { 3 } else { 1 });
        talks
    }

    /// Takes a query apart: what a saved search says, what leaves notes out, and what
    /// is looked for in the rest.
    fn look_up(&self, query: &str, mut asked: Query, folder: Option<&str>, budget: usize, cite: bool) -> Answer {
        let mut above: Vec<String> = Vec::new();
        let saved = asked.saved.take();
        let is_saved = saved.is_some();
        if let Some(name) = saved {
            let (name, saved) = self.saved_search(&name)?;
            above.push(format!("Search \"{}\": {}", quotable(&name, 100), quotable(&saved, 500)));
            asked = filters::read(&saved, false).and(asked);
        }
        let has_words = !text::words(&asked.words).is_empty();
        if !has_words && !asked.filters() && asked.meaning.is_none() {
            return Err(if is_saved {
                format!("{}. It has no words to look for.", above.join("\n"))
            } else {
                "Say what to look for in `query`, in a few words.".into()
            });
        }
        let inside = folder_filter(folder)?;
        if let Some(folder) = folder.map(str::trim)
            && self.index.len() > 0
            && !self.index.notes().any(|note| inside(&note.path))
        {
            return Ok(format!(
                "There are no notes in \"{folder}\" you can read. Leave `folder` out to look everywhere."
            ));
        }
        let by_meaning = asked.meaning.take();
        if asked.has_pattern {
            above.push("(A pattern is searched for by its words here.)".into());
        }
        if asked.has_phrase {
            above.push("(Words in quotes are searched for one by one here.)".into());
        }
        if let Some((name, value)) = &asked.bare
            && self
                .index
                .notes()
                .any(|note| note.own().properties.iter().any(|(own, _)| own.eq_ignore_ascii_case(name)))
        {
            let said = quotable(&format!("{name}:{value}"), 60);
            above.push(format!("({said} was taken as words. For the property write [{said}].)"));
        }
        if let Some(said) = &asked.bare_out {
            above.push(format!(
                "(-{} leaves out notes that say so in their text. For notes without a tag or outside a folder use table, with a filter such as !file.hasTag(\"x\").)",
                quotable(said, 60)
            ));
        }
        // Whoever only looks for words finds what was found before there were filters.
        let is_plain = !(is_saved || asked.filters() || asked.has_pattern || by_meaning.is_some());
        let mut words = if is_plain { query.to_string() } else { asked.words.clone() };
        let mut meaning = None;
        if let Some(close) = by_meaning {
            let knows = self.about.as_ref().is_some_and(About::knows_meaning);
            meaning = if knows { self.off.ask(&self.vault, &close) } else { None };
            if meaning.is_none() {
                above.push("Search by meaning is off, so this went by words.".into());
                words = format!("{words} {close}").trim().to_string();
            } else {
                // The rest of the words have to be there.
                asked.need(&words);
                words = close;
            }
        }
        let above = above.join("\n");
        let room = budget.saturating_sub(text::tokens(&above) + 1).max(SMALLEST / 2);
        let fits: Option<HashSet<&str>> = asked.filters().then(|| {
            let fits = self.index.notes().filter(|note| inside(&note.path) && asked.fits(note));
            fits.map(|note| note.path.as_str()).collect()
        });
        // An answer that was kept, and what is said of other notes, are no sources.
        let no_source: HashSet<&str> = if cite {
            let no_source = self.index.notes().filter(|note| is_answer(&note.text) || self.repeats(note));
            no_source.map(|note| note.path.as_str()).collect()
        } else {
            HashSet::new()
        };
        let filter = |path: &str| {
            fits.as_ref().map_or_else(|| inside(path), |fits| fits.contains(path)) && !no_source.contains(path)
        };
        let answer = if words.is_empty() {
            self.fitting(&asked, &filter, room)
        } else {
            let place = match (&fits, folder.map(str::trim)) {
                (Some(_), _) => "the notes that fit",
                (None, Some(folder)) if !folder.is_empty() => "that folder",
                _ => "the notes",
            };
            self.recall(&words, meaning, place, &filter, room, cite)?
        };
        Ok(if above.is_empty() { answer } else { format!("{above}\n\n{answer}") })
    }

    /// The name and the query of a search among the bookmarks. The name of the note is
    /// the app's usual one: another is a setting this program does not see.
    fn saved_search(&self, name: &str) -> Result<(String, String), String> {
        let note = self.index.get(BOOKMARKS).or_else(|| {
            let wanted = key(BOOKMARKS);
            self.index.notes().find(|note| key(&note.path) == wanted)
        });
        let mut saved = note.map(|note| filters::saved(&note.text)).unwrap_or_default();
        let same = |one: &str| one.to_lowercase() == name.to_lowercase();
        let at = saved.iter().position(|(one, _)| one == name).or_else(|| saved.iter().position(|(one, _)| same(one)));
        if let Some(at) = at {
            return Ok(saved.swap_remove(at));
        }
        let others = saved.iter().take(20).map(|(name, _)| quotable(name, 60)).collect::<Vec<_>>().join(", ");
        let others = if others.is_empty() { others } else { format!(" There is: {others}.") };
        Err(format!("There is no saved search \"{}\" in {BOOKMARKS}.{others}", quotable(name, 100)))
    }

    /// The notes that fit when no words were asked for, the one changed last first.
    fn fitting(&self, asked: &Query, inside: &dyn Fn(&str) -> bool, budget: usize) -> String {
        let notes: Vec<&Note> = self.index.by_date().into_iter().filter(|note| inside(&note.path)).collect();
        if notes.is_empty() {
            return self.none_fit(&asked.properties(), |own, named| own.to_lowercase() == named);
        }
        let (mut out, mut shown) = (String::new(), 0);
        for note in &notes {
            let said = asked.said(note);
            let said = if said.is_empty() { said } else { format!(" {said}") };
            let line = format!("- {} ({}){said}\n", note.path, day(note.mtime));
            if shown > 0 && text::tokens(&out) + text::tokens(&line) + 35 > budget {
                break;
            }
            out.push_str(&line);
            shown += 1;
        }
        let fit = if notes.len() == 1 { "1 note fits".into() } else { format!("{} notes fit", notes.len()) };
        let part = if shown < notes.len() { format!(", {shown} of them are above") } else { String::new() };
        format!("{out}\n{fit}{part}. table gives them as rows with other properties.")
    }

    /// `meaning` is what was found when only that counts, and not the words.
    fn recall(
        &self,
        query: &str,
        meaning: Option<Meanings>,
        place: &str,
        inside: &dyn Fn(&str) -> bool,
        budget: usize,
        cite: bool,
    ) -> Answer {
        let now = Zone::now();
        let only_meaning = meaning.is_some();
        let time = about_time(query, now.date_naive()).filter(|_| !only_meaning);
        if cite && time.is_some_and(|(_, more)| !more) {
            return Err("What was done at a time is told without `cite`: call recall again without it.".into());
        }
        let hits = if only_meaning {
            Vec::new()
        } else {
            self.index.search(query, &self.access, now.timestamp_millis(), inside)
        };
        let best = hits.first().map_or(0.0, |hit| hit.score);
        // Those that only repeat what others say come after them, also for `join`.
        let (mut repeats, mut hits): (Vec<Hit>, Vec<Hit>) = hits.into_iter().partition(|hit| self.repeats(hit.note));
        // Far weaker than the best is noise; than one that repeats it, it is not.
        let own_best = hits.first().map_or(0.0, |hit| hit.score);
        hits.retain(|hit| hit.score >= own_best * 0.2);
        repeats.retain(|hit| hit.score >= best * 0.2);
        hits.append(&mut repeats);
        // A time alone says nothing that a note could be close to.
        let asks = time.is_none_or(|(_, more)| more) && self.about.as_ref().is_some_and(About::knows_meaning);
        let meanings = meaning.or_else(|| asks.then(|| self.off.ask(&self.vault, query.trim())).flatten());
        let still = meanings.as_ref().is_some_and(|found| !found.complete);
        let budget = if still { budget - text::tokens(STILL_READING) } else { budget };
        let told = |out: String| Ok(if still { format!("{}\n\n{STILL_READING}", out.trim_end()) } else { out });
        let (mut hits, by_meaning) = match &meanings {
            Some(found) => meaning::join(self.index, hits, &found.hits, &self.access, now.timestamp_millis(), inside),
            None => (hits.into_iter().map(meaning::Place::of).collect(), false),
        };
        hits.sort_by_key(|place| self.repeats(place.hit.note));
        let mut out = String::new();
        let some = if hits.is_empty() { budget } else { budget / 2 };
        // "What did we do yesterday" is not about the word yesterday. To cite, there is
        // nothing but what has a number.
        if let Some((day, more)) = time
            && !cite
            && (day.is_some() || !more)
        {
            out = self.lately(day, !more || hits.is_empty(), inside, some);
        } else if !only_meaning && !cite {
            let talks = self.last_about(query, inside);
            if !talks.is_empty() {
                let _ = writeln!(out, "# Latest work on this, newest first");
                if self.latest(&mut out, &talks, 3, some) == 0 {
                    talks.iter().for_each(|note| _ = writeln!(out, "- {}", note.path));
                }
            }
        }
        if !out.is_empty() && !hits.is_empty() {
            out.push_str(if by_meaning { "\n# Notes on this\n" } else { "\n# Notes with these words\n" });
        }
        if hits.is_empty() {
            if !out.is_empty() {
                return told(out);
            }
            let _ = write!(out, "Nothing about \"{}\" in {place}. Other words may find it", query.trim());
            if cite {
                out.push_str("; if not, the notes do not say: tell the user so.");
                return told(out);
            }
            out.push('.');
            let talks: Vec<&str> = self.talks(inside).iter().take(3).map(|note| note.path.as_str()).collect();
            if !talks.is_empty() {
                let _ = write!(out, "\nThe latest work is in: {}.", talks.join(", "));
            }
            return told(out);
        }
        let asked = asked(query);
        let per_note = (budget / 700).max(3);
        // What was shown for its day is not shown again.
        let before = out.clone();
        let mut shown: Vec<(&Note, usize)> = Vec::new();
        // To cite: what is shown, where its text ends in the answer, and what is said last.
        let (mut sources, mut ends, mut last) = (Vec::new(), Vec::new(), String::new());
        let (mut left_out, mut properties) = (0, 0);
        // Something is always a little close, however little a question has to do with the
        // notes. The first are told whole, the next by name, or they take all the room.
        let (mut alone, mut alone_took) = (0, 0);
        let mut close: Vec<&str> = Vec::new();
        for meaning::Place { hit, line, alone: is_alone } in &hits {
            let passage = &hit.note.passages[hit.passage];
            let whole = hit.note.text[passage.range.clone()].trim();
            let talk = self.is_talk(&hit.note.path) && before.contains(&format!("## {}\n", hit.note.path));
            if talk || (!whole.is_empty() && before.contains(whole)) {
                continue;
            }
            if cite && whole.is_empty() {
                continue;
            }
            let day = hit.day.map(|day| day.to_string()).unwrap_or_default();
            let behind = passage.headings.iter().fold(String::new(), |all, heading| format!("{all} > {heading}"));
            let behind = format!("{behind} ({day})");
            let numbered = |part| {
                let (from, to) = lines_of(&hit.note.text, part);
                let lines = if from == to { from.to_string() } else { format!("{from}-{to}") };
                format!("## {}. {}:{lines}{behind}", shown.len() + 1, hit.note.path)
            };
            let mut head = if cite { numbered(whole) } else { format!("## {}{behind}", hit.note.path) };
            if cite && shown.is_empty() {
                last = format!(
                    "Put {} or the like beside each sentence. What no passage says, the notes do not say: tell the user so.",
                    self.link_to(&hit.note.path, "")
                );
            }
            let of_note = shown.iter().filter(|(note, _)| note.path == hit.note.path).count();
            let mut left = budget.saturating_sub(text::tokens(&out) + text::tokens(&head) + text::tokens(&last) + 40);
            if shown.is_empty() {
                left = left.max(60);
            }
            if *is_alone && (alone == CLOSE_ONES || alone_took * 2 >= budget) {
                if close.len() < CLOSE_NAMES {
                    close.push(&hit.note.path)
                } else {
                    left_out += 1
                }
                continue;
            }
            if of_note >= per_note || left < 60 || (hit.beside() && properties >= PROPERTIES) {
                left_out += 1;
                continue;
            }
            let part = match line {
                Some(line) => around(whole, left, &crate::index::asked(line)),
                None => around(whole, left, &asked),
            };
            if part.is_empty() && !whole.is_empty() {
                left_out += 1;
                continue;
            }
            if cite {
                head = numbered(part);
                sources.push(Part { note: hit.note, text: part, day: hit.day });
            }
            shown.push((hit.note, hit.passage));
            properties += usize::from(hit.beside());
            let before = if whole.starts_with(part) { "" } else { "[…] " };
            let after = if whole.ends_with(part) { "" } else { " […]" };
            let part = if whole.is_empty() { "(the note is empty)" } else { part };
            let took = text::tokens(&out);
            let _ = write!(out, "{head}\n{before}{part}{after}\n\n");
            ends.push(out.len() - 1);
            if *is_alone {
                alone += 1;
                alone_took += text::tokens(&out) - took;
            }
        }
        let clashes = self.clashes(&sources);
        for nth in (0..sources.len()).rev() {
            let against = against(nth, &clashes);
            if !against.is_empty() {
                out.insert_str(ends[nth], &format!("{against}\n"));
            }
        }
        let budget = budget.saturating_sub(text::tokens(&last));
        let mut names = String::new();
        for (nth, path) in close.iter().enumerate() {
            let next = format!("{}{path}", if nth == 0 { "Maybe close too: " } else { ", " });
            if text::tokens(&out) + text::tokens(&names) + text::tokens(&next) + 35 > budget {
                left_out += close.len() - nth;
                break;
            }
            names.push_str(&next);
        }
        if !names.is_empty() {
            let _ = writeln!(out, "{names}");
        }
        let mut related = String::new();
        for path in if cite { Vec::new() } else { self.related(&shown) } {
            let next = format!("{}{path}", if related.is_empty() { "Linked notes: " } else { ", " });
            if text::tokens(&out) + text::tokens(&related) + text::tokens(&next) + 35 > budget {
                break;
            }
            related.push_str(&next);
        }
        if !related.is_empty() {
            let _ = writeln!(out, "{related}");
        }
        if left_out > 0 {
            let _ = writeln!(
                out,
                "{} more left out: ask for something narrower, or read a note above whole with read_note.",
                many(left_out, "match")
            );
        }
        out.push_str(&last);
        told(out)
    }

    /// Notes the found ones link to or are linked from, not shown already.
    fn related(&self, shown: &[(&Note, usize)]) -> Vec<String> {
        let mut found: Vec<String> = Vec::new();
        // A note of a week links to most of what was changed in it.
        let mut repeats: Vec<String> = Vec::new();
        let mut from: Vec<&str> = Vec::new();
        for (note, _) in shown {
            if from.contains(&note.path.as_str()) || from.len() == 3 {
                continue;
            }
            from.push(&note.path);
            let out = note.links.iter().filter_map(|link| self.index.resolve(link, &note.path));
            for other in out.chain(self.index.backlinks(note)) {
                let list = if self.repeats(other) { &mut repeats } else { &mut found };
                if list.len() < 10 && !list.contains(&other.path) && !shown.iter().any(|(n, _)| n.path == other.path) {
                    list.push(other.path.clone());
                }
            }
        }
        found.append(&mut repeats);
        found.truncate(10);
        found
    }

    /// The note of a topic: the one that is meant when it is there, named by
    /// itself or by its path, as the overview shows it; else a new one.
    fn topic(&self, asked: &str) -> Result<String, String> {
        let folder = self.access.folder();
        let bare = strip_md(asked.trim()).trim_matches('/');
        for path in [format!("{bare}.md"), format!("{folder}/{bare}.md")] {
            if self.access.in_memory(&path) {
                match self.spelled(&path) {
                    Ok(path) if self.index.get(&path).is_some() => return Ok(path),
                    _ => {}
                }
            }
        }
        let inside = self.access.in_memory(bare).then(|| clean(bare)).flatten();
        let bare = inside.map_or(bare.to_string(), |path| {
            path.split('/').skip(folder.split('/').count()).collect::<Vec<_>>().join("/")
        });
        let name = file_name(&bare);
        self.spelled(&format!("{folder}/{}.md", if name.is_empty() { GENERAL } else { &name }))
    }

    fn remember(&self, what: &str, topic: &str) -> Answer {
        let path = self.topic(topic)?;
        let topic = comments::contained_title(title(&path));
        let today = Zone::now().format("%Y-%m-%d").to_string();
        let mended = comments::mended("", what, self.me());
        let what = mended.as_deref().unwrap_or(what);
        let entry = entry(what, &today, self.by);
        self.not_the_review(&path, &[])?;
        let mut known = false;
        let done = self.change(&path, |now| {
            let Some(now) = now else {
                return Ok(Some(format!("# {topic}\n\n{entry}\n")));
            };
            let text = append(&now.text, &entry);
            self.not_the_review(&path, &[&now.text, &text])?;
            known = holds(&now.text, what, &today);
            Ok((!known).then_some(text))
        })?;
        Ok(match done {
            Done::Waits => not_saved_yet(&path),
            _ if known => format!("{path} already says so."),
            _ => format!("Remembered in {path}."),
        })
    }

    /// Every part under a heading with its time and the app it is from, so that
    /// what was open in the morning is told from what is open in the evening.
    fn save_conversation(&self, name: &str, whole: &str, summary: &str) -> Answer {
        let now = Zone::now();
        let mut time = format!("## {}", now.format("%H:%M"));
        if !self.by.is_empty() {
            let _ = write!(time, ", {}", self.by);
        }
        let part = text::closed(&under(&summary.replace("\r\n", "\n")));
        let part = comments::mended("", &part, self.me()).unwrap_or(part);
        let part = comments::contained(&part);
        let whole = comments::contained_title(whole);
        let date = now.format("%Y-%m-%d").to_string();
        let path = self.spelled(&format!("{}/{CONVERSATIONS}/{date} {name}.md", self.access.folder()))?;
        let (mut added, mut said) = (false, false);
        let done = self.change(&path, |there| {
            let Some(there) = there else {
                return Ok(Some(format!(
                    "---\ndate: {date}\ntags: [conversation]\n---\n# {whole}\n\n{time}\n\n{part}\n"
                )));
            };
            added = true;
            // Said again, as after an answer that got lost.
            let now_there = there.text.replace("\r\n", "\n");
            said = now_there.trim_end().ends_with(&format!("\n\n{part}"));
            // Another title that makes the same name for a file.
            let other = !now_there.lines().any(|line| line.trim_end() == format!("# {whole}"));
            let other = if other { format!(": {whole}") } else { String::new() };
            Ok((!said).then(|| append(&there.text, &format!("\n{time}{other}\n\n{part}"))))
        })?;
        Ok(if matches!(done, Done::Waits) {
            not_saved_yet(&path)
        } else if said {
            format!("It is saved there already: {path}.")
        } else if added {
            format!("Added to {path}, which was there already.")
        } else {
            format!("Saved as {path}.")
        })
    }

    fn read_note(&self, path: &str, offset: usize, budget: usize) -> Answer {
        let note = match self.meant(path).map_err(|why| self.maybe_waits(path, why))? {
            Meant::Note(note) => note,
            Meant::File(file) => return self.read_file(file, offset, budget),
        };
        let waits = self.waits_for_note(&note.path).map(|line| format!("\n{line}")).unwrap_or_default();
        let start = text::floor(&note.text, offset);
        let rest = &note.text[start..];
        let part = text::within(rest, budget - text::tokens(&waits));
        let mut out = format!("{} (version {}, changed {})", note.path, short(&note.hash), day(note.mtime));
        if start > 0 {
            let _ = write!(out, ", from offset {start}");
        }
        let end = start + part.len();
        self.show(&note.path, &note.hash, start, end);
        if end < note.text.len() {
            let _ =
                write!(out, ", cut at offset {end} of {}: call again with offset {end} for the rest", note.text.len());
        }
        let _ = write!(out, "{waits}\n---\n{part}");
        Ok(out)
    }

    /// Notes down that the assistant has read this part.
    pub(crate) fn show(&self, path: &str, hash: &str, start: usize, end: usize) {
        let mut shown = self.shown.borrow_mut();
        let known = shown.entry(path.to_string()).or_insert(Shown { hash: String::new(), to: 0 });
        if known.hash != hash {
            *known = Shown { hash: hash.to_string(), to: 0 };
        }
        if start <= known.to {
            known.to = known.to.max(end);
        }
    }

    /// How far the assistant has read this version.
    fn read_to(&self, path: &str, hash: &str) -> Option<usize> {
        self.shown.borrow().get(path).filter(|shown| shown.hash == hash).map(|shown| shown.to)
    }

    /// Whether it is where the review note stands, or one of these texts would be taken
    /// for it.
    fn is_the_review(&self, path: &str, texts: &[&str]) -> bool {
        key(path) == key(&format!("{}/Review.md", self.access.folder()))
            || texts.iter().any(|text| is_review(path, text))
    }

    /// Whether it is the review note or that of a week: these say what other notes say.
    fn repeats(&self, note: &Note) -> bool {
        self.is_the_review(&note.path, &[&note.text]) || is_of_the_week(&note.text)
    }

    fn not_the_review(&self, path: &str, texts: &[&str]) -> Result<(), String> {
        if self.is_the_review(path, texts) { Err(OF_THE_REVIEW.into()) } else { Ok(()) }
    }

    fn write_note(&self, path: &str, content: &str, version: Option<&str>) -> Answer {
        if is_canvas(path.trim()) {
            return Err(OF_A_CANVAS.into());
        }
        // With a version it was read: by its name alone, maybe.
        let read = version.is_some_and(|version| !version.trim().is_empty());
        let there = match self.index.at(path) {
            Some(note) => Some(Meant::Note(note)),
            None => read.then(|| self.meant(path).ok()).flatten(),
        };
        let path = match there {
            Some(Meant::File(path)) if is_canvas(path) => return Err(OF_A_CANVAS.into()),
            Some(Meant::File(path)) => self.allowed(path)?,
            Some(Meant::Note(note)) => self.allowed(&note.path)?,
            None => self.spelled(&with_ending(&self.inside(path)?))?,
        };
        self.not_the_review(&path, &[content])?;
        only_a_base(&path, content)?;
        let whole = content;
        let version = version.map(str::trim).filter(|version| !version.is_empty());
        let there = match self.vault.read(&path) {
            Ok(there) => Some(there),
            Err(VaultError::NotFound) => None,
            Err(error) => return Err(failed(&path, &error)),
        };
        if let Some(there) = &there {
            self.not_the_review(&path, &[&there.text])?;
        }
        let over = match (&there, version) {
            (None, None) => {
                self.nameable(&path)?;
                Over::Nothing
            }
            (None, Some(_)) => return Err(format!("{path} is not there any more. Leave `version` out to create it.")),
            (Some(_), None) => {
                return Err(format!(
                    "{path} exists already. Read it with read_note and pass its `version` to replace it, or change a part with edit_note."
                ));
            }
            (Some(there), Some(version)) if is_version(version, &there.hash) => {
                let to = self.read_to(&path, &there.hash).unwrap_or(0);
                if to < there.text.len() {
                    return Err(format!(
                        "You have not read all of {path}. Nothing was saved. Go on with read_note from offset {to}, or change a part with edit_note."
                    ));
                }
                Over::Version(&there.hash)
            }
            (Some(_), Some(_)) => return Err(changed(&path)),
        };
        if let Some(there) = there.as_ref().filter(|there| is_task(&path, &there.text))
            && touches_a_claim(&there.text, content)
        {
            return Err(OF_A_TASK.into());
        }
        let mended = comments::mended(there.as_ref().map_or("", |there| &there.text), whole, self.me());
        match self.save(&path, mended.as_deref().unwrap_or(whole), over) {
            Ok(hash) => {
                let done = if there.is_some() { "Replaced" } else { "Created" };
                if mended.is_some() {
                    return Ok(format!("{done} {path}. {MENDED}"));
                }
                self.shown.borrow_mut().insert(path.clone(), Shown { hash: hash.clone(), to: whole.len() });
                Ok(format!("{done} {path} (version {}).", short(&hash)))
            }
            Err(VaultError::Waiting { .. }) => Ok(not_saved_yet(&path)),
            Err(VaultError::Conflict) if there.is_none() && self.vault.read(&path) == Err(VaultError::NotFound) => {
                Err(unreadable(&path))
            }
            Err(VaultError::Conflict) => Err(changed(&path)),
            Err(error) => Err(failed(&path, &error)),
        }
    }

    /// The note or base a piece of is changed.
    fn editable(&self, path: &str) -> Answer {
        if is_canvas(path.trim()) {
            return Err(OF_A_CANVAS.into());
        }
        let path = match self.meant(path)? {
            Meant::File(path) if is_canvas(path) => return Err(OF_A_CANVAS.into()),
            Meant::File(path) => self.allowed(path)?,
            Meant::Note(note) => self.allowed(&note.path)?,
        };
        self.not_the_review(&path, &[])?;
        Ok(path)
    }

    fn comment_note(&self, path: &str, at: &str, text: &str) -> Answer {
        let path = self.editable(path)?;
        if !path.to_lowercase().ends_with(".md") {
            return Err(format!(
                "{path} is not a note. A comment can stand in a note, or on a canvas with edit_canvas."
            ));
        }
        let time = self.now().with_timezone(&Zone).format("%Y-%m-%d %H:%M").to_string();
        let entry = Entry { name: self.me().to_string(), time, text: text.to_string() };
        let mut is_answer = false;
        let done = self.change(&path, |now| {
            let Some(now) = now else { return Err(format!("{path} is not there any more.")) };
            let place = only_place(&now.text, at).map_err(|why| format!("{path}: {why}"))?;
            // One that ends in a line end is about the line before it.
            let line = comments::line_at(&now.text, place);
            let held = comments::read(&now.text).into_iter().find(|one| (one.line..=one.end).contains(&line));
            is_answer = held.is_some();
            let made = match held {
                Some(comment) => comments::answer(&now.text, &comment, &entry),
                None => match comments::block_at(&now.text, line) {
                    Some((_, about)) => comments::add(&now.text, line, &about, &entry),
                    None => Err("There is no text there that a comment can be about."),
                },
            };
            let made = made.map_err(|why| format!("{path}: {why}"))?;
            if let Some(made) = &made {
                self.not_the_review(&path, &[&now.text, made])?;
            }
            Ok(made)
        })?;
        Ok(match done {
            Done::Waits => not_saved_yet(&path),
            Done::Nothing => format!("{path} already says so."),
            Done::Saved(_) if is_answer => format!("Answered in {path}."),
            Done::Saved(_) => format!("Commented in {path}."),
        })
    }

    fn edit_note(&self, path: &str, old: &str, new: &str, every: bool) -> Answer {
        let path = self.editable(path)?;
        let mut times = 0;
        let mut is_mended = false;
        // The length of the new text, when the old one was read to its end.
        let mut read = None;
        let done = self.change(&path, |now| {
            let Some(now) = now else { return Err(format!("{path} is not there any more.")) };
            let (text, n) = replace(&now.text, old, new, every).map_err(|why| format!("{path}: {why}"))?;
            if is_task(&path, &now.text) && touches_a_claim(&now.text, &text) {
                return Err(OF_A_TASK.into());
            }
            self.not_the_review(&path, &[&now.text, &text])?;
            only_a_base(&path, &text)?;
            times = n;
            if let Some(mended) = comments::mended(&now.text, &text, self.me()) {
                (is_mended, read) = (true, None);
                return Ok(Some(mended));
            }
            is_mended = false;
            read = self.read_to(&path, &now.hash).filter(|to| *to >= now.text.len()).map(|_| text.len());
            Ok(Some(text))
        })?;
        let hash = match done {
            Done::Waits => return Ok(not_saved_yet(&path)),
            Done::Saved(hash) => Some(hash),
            Done::Nothing => None,
        };
        let done = format!("Changed {} in {path}", many(times, "place"));
        if is_mended {
            return Ok(format!("{done}. {MENDED}"));
        }
        Ok(match (hash, read) {
            (Some(hash), Some(to)) => {
                let done = format!("{done} (version {}).", short(&hash));
                self.shown.borrow_mut().insert(path, Shown { hash, to });
                done
            }
            // Its version would pass for one that was read.
            _ => format!(
                "{done}. The rest of the note may differ from what you know: read it before you replace it whole."
            ),
        })
    }

    fn list_notes(&self, folder: Option<&str>, offset: usize, limit: usize) -> Answer {
        let inside = folder_filter(folder)?;
        let notes: Vec<&Note> = self.index.by_date().into_iter().filter(|note| inside(&note.path)).collect();
        if notes.is_empty() {
            return Ok("There are no notes there.".into());
        }
        let mut out = format!("{}, the one changed last first:\n", many(notes.len(), "note"));
        let mut next = offset;
        for note in notes.iter().skip(offset).take(limit) {
            let mut line = format!("- {} ({})", note.path, day(note.mtime));
            for tag in note.tags.iter().take(5) {
                let _ = write!(line, " #{tag}");
            }
            if next > offset && text::tokens(&out) + text::tokens(&line) > READ {
                break;
            }
            let _ = writeln!(out, "{line}");
            next += 1;
        }
        if next < notes.len() {
            let _ = writeln!(out, "Call again with offset {next} for the next ones.");
        }
        Ok(out)
    }

    fn links(&self, path: &str) -> Answer {
        // Of any such name, or it would tell which are there.
        if is_canvas(path.trim()) {
            return Err("links is for notes. read_note shows the cards and arrows of a canvas.".into());
        }
        let note = self.note(path)?;
        let mut out = format!("{}\n\nLinks to:\n", note.path);
        for link in &note.links {
            match self.index.resolve(link, &note.path) {
                Some(to) => writeln!(out, "- {}", to.path),
                None => writeln!(out, "- [[{link}]] (no such note)"),
            }
            .ok();
        }
        if note.links.is_empty() {
            out.push_str("- nothing\n");
        }
        out.push_str("\nLinked from:\n");
        let from = self.index.backlinks(note);
        for other in &from {
            let _ = writeln!(out, "- {}", other.path);
        }
        if from.is_empty() {
            out.push_str("- nothing\n");
        }
        let shown = text::within(&out, READ);
        let more = if shown.len() < out.len() { "\nThere are more than fit here." } else { "" };
        Ok(format!("{shown}{more}"))
    }

    fn is_talk(&self, path: &str) -> bool {
        self.access.in_part(CONVERSATIONS, path)
    }

    pub(crate) fn note(&self, path: &str) -> Result<&Note, String> {
        let inside = self.inside(path).unwrap_or_else(|_| path.to_string());
        self.index.find(&inside).ok_or_else(|| {
            if self.index.is_large(path) {
                return format!("{}.", too_large(path.trim()));
            }
            self.no_note(path)
        })
    }

    /// A path in the notes. An app that works with files gives a full one: the
    /// notes' own folder is taken off, and any other is no place for a note.
    pub(crate) fn inside(&self, path: &str) -> Result<String, String> {
        let parts = |path: &str| -> Vec<String> {
            path.replace('\\', "/").split('/').filter(|part| !part.is_empty()).map(str::to_string).collect()
        };
        let typed = parts(path.trim());
        let Some(first) = typed.first() else { return Ok(path.to_string()) };
        let drive = first.len() == 2 && first.ends_with(':') && first.starts_with(|c: char| c.is_ascii_alphabetic());
        let from_top = path.trim().starts_with(['/', '\\']);
        if !(drive || from_top || first == "~") {
            return Ok(path.to_string());
        }
        let roots = self.root.iter().flat_map(|root| [Some(root.clone()), root.canonicalize().ok()]).flatten();
        for root in roots {
            let root = parts(root.to_string_lossy().trim_start_matches(r"\\?\"));
            let same = typed.iter().zip(&root).all(|(a, b)| fold(a) == fold(b));
            if same && !root.is_empty() && typed.len() > root.len() {
                return Ok(typed[root.len()..].join("/"));
            }
        }
        let known = |name: &str| {
            let of_memory = self.access.folder().split('/').next().unwrap_or_default();
            fold(of_memory) == fold(name) || self.index.folders().iter().any(|folder| fold(folder) == fold(name))
        };
        if from_top && (typed.len() == 1 || known(first)) {
            return Ok(path.to_string());
        }
        Err(format!(
            "\"{}\" is not a path in the notes. Give one as list_notes shows them, such as `{}/Trip.md`.",
            path.trim(),
            self.access.folder()
        ))
    }

    /// Refuses a new note, or a new folder for it, whose name another PC cannot
    /// have or no `[[link]]` can hold.
    pub(crate) fn nameable(&self, path: &str) -> Result<(), String> {
        let end = path.len()
            - [is_base(path), is_canvas(path)].iter().zip([5, 7]).map(|(is, n)| if *is { n } else { 0 }).sum::<usize>();
        let (path, ending) = path.split_at(end);
        let parts: Vec<&str> = path.split('/').collect();
        let there = (1..parts.len()).rev().find(|depth| self.index.folders().contains(&parts[..*depth].join("/")));
        let there = there.unwrap_or(0);
        let good =
            |name: &str| !name.chars().any(|c| c.is_control() || FORBIDDEN.contains(c)) && !windows_refuses(name);
        if parts[there..].iter().all(|name| good(name)) {
            return Ok(());
        }
        let mut better: Vec<String> = parts[..there].iter().map(|name| name.to_string()).collect();
        better.extend(parts[there..].iter().map(|name| file_name(name)).filter(|name| !name.is_empty()));
        Err(format!(
            "No {} can be called \"{path}{ending}\" on every PC: names have none of {} and are not those of Windows devices. Nothing was saved. `{}{}` would do.",
            if ending.is_empty() { "note" } else { "file" },
            FORBIDDEN.chars().map(String::from).collect::<Vec<_>>().join(" "),
            better.join("/"),
            if ending.is_empty() { ".md" } else { ending }
        ))
    }

    /// `path`, if a change of it may be sent.
    pub(crate) fn allowed(&self, path: &str) -> Result<String, String> {
        if self.access.can_propose(path) {
            return Ok(path.to_string());
        }
        Err(if self.access.only_in_memory(path) {
            format!("You may write only in the folder `{}/`, not \"{path}\".", self.access.folder())
        } else {
            not_allowed(path)
        })
    }

    /// The path to write to, as the vault spells it if the note is there in
    /// other capitals, once it is known to be allowed.
    pub(crate) fn spelled(&self, path: &str) -> Result<String, String> {
        let path = clean(path.trim()).ok_or_else(|| {
            format!("SpaceLink cannot save to \"{path}\". No name in a path may be `..` or end with a dot or a space.")
        })?;
        self.allowed(&path)?;
        let path = self.in_there(path);
        if self.index.get(&path).is_some() || self.index.files().contains_key(&path) {
            return Ok(path);
        }
        let wanted = key(&path);
        if let Some(note) = self.index.notes().find(|note| key(&note.path) == wanted) {
            return Ok(note.path.clone());
        }
        if let Some(file) = self.index.files().keys().find(|file| key(file) == wanted) {
            return Ok(file.clone());
        }
        // A new note goes to the folder that is there: `memory/` beside
        // `Memory/` would be two on this PC and one on the next.
        let parts: Vec<&str> = path.split('/').collect();
        for depth in (1..parts.len()).rev() {
            let folder = parts[..depth].join("/");
            if self.index.folders().contains(&folder) {
                return Ok(path);
            }
            let wanted = key(&folder);
            if let Some(there) = self.index.folders().iter().find(|other| key(other) == wanted) {
                return Ok(format!("{there}/{}", parts[depth..].join("/")));
            }
        }
        Ok(path)
    }

    /// `path` with the memory folder as the notes spell it, when it is there in
    /// other letters only.
    fn in_there(&self, path: String) -> String {
        let parts: Vec<&str> = path.split('/').collect();
        let depth = self.access.folder().split('/').count();
        let folders = self.index.folders();
        if !self.access.in_memory(&path) || folders.contains(&parts[..depth].join("/")) {
            return path;
        }
        match folders.iter().find(|folder| self.access.is_memory(folder)) {
            Some(there) => format!("{there}/{}", parts[depth..].join("/")),
            None => path,
        }
    }

    /// Saves, unless the call was taken back meanwhile. When the answer does not
    /// come, the note says whether it was done.
    pub(crate) fn save(&self, path: &str, text: &str, over: Over<'_>) -> Result<String, VaultError> {
        let task = self.task_at_hand().filter(|task| task != path);
        self.save_for(path, text, over, task.as_deref())
    }

    /// The same, as part of the task with this note.
    pub(crate) fn save_for(
        &self,
        path: &str,
        text: &str,
        over: Over<'_>,
        task: Option<&str>,
    ) -> Result<String, VaultError> {
        if (self.stopped)() {
            return Err(VaultError::NotDone(STOPPED.into()));
        }
        let because = Because { why: self.why, task };
        let error = match self.vault.write(path, text, over, because) {
            Err(VaultError::Unreachable(why)) => why,
            done => return done,
        };
        if self.only_suggests(path) {
            // The note does not tell. The same suggestion again is still one.
            return match self.vault.write(path, text, over, because) {
                Err(VaultError::Unreachable(why)) => Err(VaultError::Unsure(why)),
                done => done,
            };
        }
        let before = match over {
            Over::Nothing => None,
            Over::Version(hash) => Some(hash),
        };
        match self.vault.read(path) {
            Ok(there) if there.text == text => Ok(there.hash),
            Ok(there) if before == Some(there.hash.as_str()) => Err(VaultError::Unreachable(error)),
            Err(VaultError::NotFound) if before.is_none() => Err(VaultError::Unreachable(error)),
            _ => Err(VaultError::Unsure(error)),
        }
    }

    /// Reads a note, has `edit` make its new text (`None` leaves it), and saves
    /// it only over the version that was read. When someone else got in first,
    /// their version is edited instead.
    pub(crate) fn change(
        &self,
        path: &str,
        mut edit: impl FnMut(Option<&Text>) -> Result<Option<String>, String>,
    ) -> Result<Done, String> {
        let mut never_read = true;
        for _ in 0..TRIES {
            let there = match self.vault.read(path) {
                Ok(there) => Some(there),
                Err(VaultError::NotFound) => None,
                Err(error) => return Err(failed(path, &error)),
            };
            never_read &= there.is_none();
            let Some(text) = edit(there.as_ref())? else { return Ok(Done::Nothing) };
            let over = there.as_ref().map_or(Over::Nothing, |there| Over::Version(&there.hash));
            match self.save(path, &text, over) {
                Ok(hash) => return Ok(Done::Saved(hash)),
                Err(VaultError::Waiting { .. }) => return Ok(Done::Waits),
                Err(VaultError::Conflict) => {}
                Err(error) => return Err(failed(path, &error)),
            }
        }
        if never_read {
            return Err(unreadable(path));
        }
        Err(format!("{path} is being changed by someone else right now. Nothing was saved; try again in a moment."))
    }
}

pub(crate) fn budget(asked: Option<usize>, usual: usize) -> usize {
    asked.unwrap_or(usual).clamp(SMALLEST, LARGEST)
}

pub(crate) fn many(n: usize, what: &str) -> String {
    let plural = if what.ends_with("ch") { "es" } else { "s" };
    if n == 1 { format!("1 {what}") } else { format!("{n} {what}{plural}") }
}

fn unreadable(path: &str) -> String {
    format!(
        "There is a file {path}, but the system does not let SpaceLink read it. Nothing was saved. The user can change its permissions."
    )
}

pub(crate) fn failed(path: &str, error: &VaultError) -> String {
    match error {
        VaultError::NotDone(why) | VaultError::NotAllowed(why) => return why.clone(),
        VaultError::Unsure(_) => {
            return format!(
                "{path}: {}. It may have been saved or not: read the note before you try again.",
                said(error)
            );
        }
        _ => {}
    }
    format!("{path} could not be read or saved: {}.", said(error))
}

/// The server's own words for it, so that a folder it told us of beforehand cannot
/// be told from one it kept to itself.
pub(crate) fn not_allowed(path: &str) -> String {
    format!("You are not allowed to change \"{path}\".")
}

fn not_read(error: &VaultError) -> String {
    format!("Could not read the notes: {}.", said(error))
}

/// An error, to go on after: the server's own sentences end with a full stop.
fn said(error: &VaultError) -> String {
    error.to_string().trim_end_matches('.').to_string()
}

pub(crate) fn changed(path: &str) -> String {
    format!(
        "{path} was changed since you read it. Nothing was saved. Read it again, keep what changed, and use the new `version`."
    )
}

/// A note's day, in this PC's time zone.
pub(crate) fn day(mtime: i64) -> String {
    day_of(mtime).map(|day| day.to_string()).unwrap_or_default()
}

/// A note's text without its properties.
fn body(note: &Note) -> &str {
    note.text[text::front_matter(&note.text).end..].trim()
}

/// A conversation's day: its name starts with it. A word corrected later makes
/// the file newer, not the conversation.
fn day_of_talk(note: &Note) -> Option<NaiveDate> {
    note.day.or(note.date).or_else(|| day_of(note.mtime))
}

/// Newest day first; those of a day stay as they are.
fn by_day(talks: &mut [&Note]) {
    talks.sort_by_key(|note| std::cmp::Reverse(day_of_talk(note)));
}

/// The end of a conversation, whole parts of it if possible, and always under
/// the heading that says when it was and with whom.
fn end_of_talk(text: &str, budget: usize) -> (bool, String) {
    if text::tokens(text) <= budget {
        return (false, text.to_string());
    }
    let mut fence = text::Fence::default();
    let (mut at, mut parts) = (0, Vec::new());
    for line in text.split_inclusive('\n') {
        if !fence.holds(line) && line.starts_with("## ") {
            parts.push(at);
        }
        at += line.len();
    }
    if let Some(start) = parts.iter().find(|start| text::tokens(&text[**start..]) <= budget) {
        return (true, text[*start..].to_string());
    }
    let last = &text[parts.last().copied().unwrap_or(0)..];
    let Some((head, rest)) = last.split_once('\n').filter(|(head, _)| head.starts_with("## ")) else {
        return (true, tail(last, budget).to_string());
    };
    let rest = tail(rest.trim(), budget.saturating_sub(text::tokens(head) + 4));
    (true, format!("{head}\n[…]\n{rest}"))
}

/// The memories of a day in a topic: its lines `- 2026-12-23: …`, with what is
/// indented under them.
fn memories_of(note: &str, day: NaiveDate) -> String {
    let mut out = String::new();
    let mut of_day = false;
    for line in note.lines() {
        if let Some(item) = line.strip_prefix("- ") {
            of_day = text::dated(item).is_some_and(|(from, _)| from == day);
        } else if !line.trim().is_empty() && !line.starts_with([' ', '\t']) {
            of_day = false;
        }
        if of_day {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.trim_end().to_string()
}

/// Words that ask for what was done lately, not for a thing of that name, in
/// English and Indonesian.
const LATELY: &[&str] = &[
    "yesterday",
    "today",
    "last",
    "latest",
    "lately",
    "recent",
    "recently",
    "previous",
    "previously",
    "earlier",
    "session",
    "sessions",
    "conversation",
    "conversations",
    "chat",
    "progress",
    "done",
    "doing",
    "worked",
    "working",
    "finished",
    "unfinished",
    "continue",
    // Indonesian
    "kemarin",
    "tadi",
    "barusan",
    "terakhir",
    "terbaru",
    "terkini",
    "sebelumnya",
    "sesi",
    "percakapan",
    "obrolan",
    "progres",
    "kerjakan",
    "dikerjakan",
    "mengerjakan",
    "selesai",
    "diselesaikan",
    "belum",
    "lanjut",
    "lanjutkan",
    "dilakukan",
];

/// Whether a question is about a time: the day, if it names one, and whether it
/// asks for something else as well.
fn about_time(query: &str, today: NaiveDate) -> Option<(Option<NaiveDate>, bool)> {
    let words = text::words(query);
    let says = |word: &str| words.iter().any(|said| said == word);
    let pair = |first: &str, second: &str| words.windows(2).any(|pair| pair[0] == first && pair[1] == second);
    let this_day = pair("hari", "ini");
    let two_ago = pair("before", "yesterday") || pair("kemarin", "lusa") || pair("lusa", "kemarin");
    let day = if two_ago {
        today.checked_sub_days(chrono::Days::new(2))
    } else if says("yesterday") || says("kemarin") {
        today.pred_opt()
    } else {
        (says("today") || this_day).then_some(today)
    };
    if day.is_none() && !LATELY.iter().any(|word| says(word)) {
        return None;
    }
    // Nothing in particular: `the latest work`, `what we worked on last`.
    let any = ["work", "thing", "things", "task", "tasks", "pekerjaan", "kerjaan", "tugas"];
    let of_time = |word: &String| {
        let word = word.as_str();
        LATELY.contains(&word)
            || any.contains(&word)
            || (this_day && word == "hari")
            || (two_ago && matches!(word, "day" | "before" | "lusa"))
    };
    Some((day, asked(query).iter().any(|word| !of_time(word))))
}

/// A summary's headings below that of its part, which is a `##`.
pub(crate) fn under(summary: &str) -> String {
    let mut fence = text::Fence::default();
    let mut lines: Vec<(Option<usize>, &str)> = Vec::new();
    for line in summary.lines() {
        let level = if fence.holds(line) { None } else { text::heading(line).map(|(level, _)| level) };
        lines.push((level, line));
    }
    let highest = lines.iter().filter_map(|(level, _)| *level).min().unwrap_or(3);
    let deeper = 3_usize.saturating_sub(highest);
    let moved = lines.into_iter().map(|(level, line)| match level {
        Some(level) => format!("{}{}", "#".repeat((level + deeper).min(6)), &line[level..]),
        None => line.to_string(),
    });
    moved.collect::<Vec<_>>().join("\n")
}

/// Enough of a hash to tell versions apart, for less to read and copy.
pub(crate) fn short(hash: &str) -> &str {
    hash.get(..12).unwrap_or(hash)
}

pub(crate) fn is_version(version: &str, hash: &str) -> bool {
    version.len() >= 8 && hash.starts_with(version)
}

pub(crate) fn with_md(path: &str) -> String {
    let path = path.trim();
    if strip_md(path).len() < path.len() { path.to_string() } else { format!("{path}.md") }
}

/// The same, but a base or a canvas keeps the ending it has.
pub(crate) fn with_ending(path: &str) -> String {
    let path = path.trim();
    if is_base(path) || is_canvas(path) { path.to_string() } else { with_md(path) }
}

/// What Windows allows in no name, or ends a `[[link]]`.
const FORBIDDEN: &str = r#"\/:*?"<>|#^[]"#;

/// A name a file can have everywhere, and a `[[link]]` can hold.
pub(crate) fn file_name(name: &str) -> String {
    let name: String =
        strip_md(name.trim()).chars().map(|c| if c.is_control() || FORBIDDEN.contains(c) { ' ' } else { c }).collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = name.trim_start_matches(['.', ' ']);
    let name = text_start(name, 80).trim_end_matches(['.', ' ']).to_string();
    // `con` and the like are devices on Windows, whatever follows the dot: the mark
    // goes before it.
    if name.is_empty() || !windows_refuses(&name) {
        return name;
    }
    let device = name.split('.').next().unwrap_or_default().trim_end().len();
    format!("{}_{}", &name[..device], &name[device..])
}

pub(crate) fn text_start(text: &str, chars: usize) -> &str {
    text.char_indices().nth(chars).map_or(text, |(at, _)| &text[..at])
}

/// A dated list item, with the app it is from; further lines are indented under
/// it. A code block starts on a line of its own: after the date it is none.
fn entry(what: &str, date: &str, by: &str) -> String {
    let by = if by.is_empty() { String::new() } else { format!(" ({by})") };
    let said = item(what);
    let gap = if said.starts_with('\n') { "" } else { " " };
    format!("- {date}{by}:{gap}{said}")
}

/// What is remembered, as it stands after the date.
pub(crate) fn item(what: &str) -> String {
    let what = text::closed(&what.strip_prefix("- ").unwrap_or(what).replace("\r\n", "\n"));
    let what = comments::contained(&what);
    let mut out = String::new();
    let code = text::Fence::default().holds(what.lines().next().unwrap_or_default());
    for (nth, line) in what.lines().enumerate() {
        if nth == 0 && !code {
            out.push_str(line.trim());
            continue;
        }
        out.push('\n');
        if !line.trim().is_empty() {
            out.push_str("  ");
            out.push_str(line.trim_end());
        }
    }
    out
}

/// Whether a note ends with this very memory, said `today` or on no day at all,
/// by whatever app. One further up does not count: what was so, and then was
/// not, can be so again; and what was so yesterday can happen today too.
fn holds(note: &str, what: &str, today: &str) -> bool {
    let note = note.replace("\r\n", "\n");
    let start = if note.starts_with("- ") { Some(0) } else { None };
    let Some(start) = note.rfind("\n- ").map(|at| at + 1).or(start) else { return false };
    let last = &note[start + 2..];
    // After `2026-12-23: ` or `2026-12-23 (Claude): `.
    let dated = text::dated(last);
    if dated.is_some_and(|(day, _)| day.to_string() != today) {
        return false;
    }
    let said = dated.and_then(|(_, rest)| {
        let rest = rest.strip_prefix(" (").and_then(|by| by.split_once(')')).map_or(rest, |(_, rest)| rest);
        rest.strip_prefix(':')
    });
    said.unwrap_or(last).trim() == item(what).trim()
}

/// `more` as lines of its own at the end, with the line breaks the note uses.
pub(crate) fn append(note: &str, more: &str) -> String {
    let line = if note.contains("\r\n") { "\r\n" } else { "\n" };
    let gap = if note.is_empty() || note.ends_with('\n') { "" } else { line };
    let more = more.replace("\r\n", "\n").replace('\n', line);
    format!("{note}{gap}{more}{line}")
}

/// The last whole lines of `text` that fit, and whether something was cut.
fn ending(text: &str, budget: usize) -> (bool, &str) {
    if text::tokens(text) <= budget {
        return (false, text);
    }
    let mut start = text.len();
    while let Some(line) = text[..start].trim_end_matches('\n').rfind('\n').map(|at| at + 1).or(Some(0)) {
        if line == start || text::tokens(&text[line..]) > budget {
            break;
        }
        start = line;
    }
    if start == text.len() {
        // Not even the last line fits: its start, not that of the text.
        let last = text.trim_end().rfind('\n').map_or(0, |at| at + 1);
        return (true, text::within(&text[last..], budget));
    }
    (true, &text[start..])
}

/// The end of a text that fits, from the start of a line, a sentence or a word:
/// what is still open stands last, also in one long paragraph.
fn tail(text: &str, budget: usize) -> &str {
    let (mut plain, mut other, mut start) = (0_usize, 0, text.len());
    for (at, c) in text.char_indices().rev() {
        if c.is_ascii() {
            plain += 1
        } else {
            other += 1
        }
        if (plain * 2).div_ceil(7) + other > budget {
            break;
        }
        start = at;
    }
    if start == 0 {
        return text;
    }
    let near = text::floor(text, start + (text.len() - start) / 3);
    let part = &text[start..near];
    let next = part.find('\n').map(|at| at + 1);
    let next = next.or_else(|| part.find(". ").map(|at| at + 2)).or_else(|| part.find(' ').map(|at| at + 1));
    text[start + next.unwrap_or(0)..].trim_start()
}

/// The first and the last line of `part`, which is a piece of `text`, from 1 as editors
/// count them.
fn lines_of(text: &str, part: &str) -> (usize, usize) {
    let start = part.as_ptr() as usize - text.as_ptr() as usize;
    let breaks = |text: &str| text.bytes().filter(|b| *b == b'\n').count();
    let first = breaks(&text[..start]) + 1;
    (first, first + breaks(part.trim_end()))
}

/// What is said below a numbered passage of the others that say otherwise.
fn against(nth: usize, clashes: &[Clash]) -> String {
    let mut by: Vec<usize> = clashes.iter().filter(|one| one.replaced && one.other == nth).map(|one| one.now).collect();
    let mut with: Vec<usize> = Vec::new();
    for one in clashes.iter().filter(|one| !one.replaced) {
        match (one.now == nth, one.other == nth) {
            (true, _) => with.push(one.other),
            (_, true) => with.push(one.now),
            _ => {}
        }
    }
    by.sort_unstable();
    with.sort_unstable();
    let listed = |says: &str, others: &[usize]| {
        let numbers: Vec<String> = others.iter().map(|other| (other + 1).to_string()).collect();
        let (last, before) = numbers.split_last()?;
        Some(if before.is_empty() {
            format!("{says} {last}.")
        } else {
            format!("{says} {} and {last}.", before.join(", "))
        })
    };
    let said = [listed("Replaced by", &by), listed("Disagrees with", &with)];
    said.into_iter().flatten().collect::<Vec<_>>().join(" ")
}

/// The part of `text` that fits and holds the most of what was asked, from its
/// start when that will do.
fn around<'a>(text: &'a str, budget: usize, asked: &[String]) -> &'a str {
    if text::tokens(text) <= budget {
        return text;
    }
    // Sentences, for a paragraph is one line.
    let mut pieces = vec![0];
    for (at, c) in text.char_indices() {
        let next = at + c.len_utf8();
        if matches!(c, '\n' | '。' | '！' | '？') || (c == ' ' && text[..at].ends_with(['.', '!', '?'])) {
            pieces.push(next);
        }
    }
    pieces.push(text.len());
    let mut best = (0.0, 0);
    for nth in 0..pieces.len() - 1 {
        let answer = answers(asked, &text[pieces[nth]..pieces[nth + 1]]);
        if answer > best.0 {
            best = (answer, nth);
        }
    }
    let (_, nth) = best;
    let piece = text[pieces[nth]..pieces[nth + 1]].trim_end();
    if text::tokens(piece) > budget {
        return window(piece, budget, asked);
    }
    if text::tokens(&text[..pieces[nth + 1]]) <= budget {
        return text::within(text, budget).trim_end();
    }
    // Back as far as the rest still fits.
    let start = (0..=nth).rev().take_while(|n| *n == nth || text::tokens(&text[pieces[*n]..]) <= budget).last();
    text::within(&text[pieces[start.unwrap_or(nth)]..], budget).trim_end()
}

/// The part of one long sentence, or of a list without any, that fits and holds
/// the most of what was asked.
fn window<'a>(piece: &'a str, budget: usize, asked: &[String]) -> &'a str {
    let head = text::within(piece, budget);
    let step = (head.len() / 4).max(1);
    let mut best = (answers(asked, head), head);
    for at in (step..piece.len()).step_by(step) {
        let at = text::floor(piece, at);
        // From the start of a word, when one is near.
        let near = text::floor(piece, at.saturating_sub(step / 2));
        let start = piece[near..at].rfind(' ').map_or(at, |space| near + space + 1);
        let part = text::within(&piece[start..], budget);
        let answer = answers(asked, part);
        if answer > best.0 {
            best = (answer, part);
        }
        if start + part.len() == piece.len() {
            break;
        }
    }
    best.1.trim_end()
}

/// Where `piece` is in the note, which it has to be once: its first word.
fn only_place(text: &str, piece: &str) -> Result<usize, String> {
    let at = piece.trim();
    let windows = at.replace("\r\n", "\n").replace('\n', "\r\n");
    let at = if text.contains(at) { at } else { &windows };
    let mut places = text.match_indices(at).map(|(place, _)| place);
    let first = places.next().ok_or_else(|| {
        "`old_text` is not in the note. Copy it exactly from read_note; the note may have changed.".to_string()
    })?;
    match places.count() {
        0 => Ok(first),
        more => Err(format!("`old_text` is there {} times. Take in more of the text around it.", more + 1)),
    }
}

/// Puts `new` in the place of `old`, which has to be there once, unless every
/// one is meant. A line that is taken out goes with its line break.
fn replace(text: &str, old: &str, new: &str, every: bool) -> Result<(String, usize), String> {
    let windows = |s: &str| s.replace("\r\n", "\n").replace('\n', "\r\n");
    let (mut old, mut new) = (old.to_string(), new.to_string());
    if text.contains("\r\n") {
        if !text.contains(&old) {
            old = windows(&old);
        }
        new = windows(&new);
    }
    let times = text.matches(&old).count();
    if times == 0 {
        return Err("`old_text` is not in the note. Copy it exactly from read_note; the note may have changed.".into());
    }
    if times > 1 && !every {
        return Err(format!(
            "`old_text` is there {times} times. Take in more of the text around it, or set `replace_all`."
        ));
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(&old) {
        out.push_str(&rest[..at]);
        out.push_str(&new);
        rest = &rest[at + old.len()..];
        if new.is_empty() && !old.ends_with('\n') && (out.is_empty() || out.ends_with('\n')) {
            rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n')).unwrap_or(rest);
        }
    }
    out.push_str(rest);
    Ok((out, times))
}

pub(crate) type Filter = Box<dyn Fn(&str) -> bool>;

/// Whether a path is in the folder asked for; every path when none was.
pub(crate) fn folder_filter(folder: Option<&str>) -> Result<Filter, String> {
    let Some(folder) = folder.map(str::trim).filter(|folder| !folder.trim_matches('/').is_empty()) else {
        return Ok(Box::new(|_| true));
    };
    let inside = key(folder).ok_or_else(|| format!("\"{folder}\" is not a folder."))?;
    Ok(Box::new(move |path| key(path).is_some_and(|path| path.len() > inside.len() && path.starts_with(&inside))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_memory_is_a_dated_item_once() {
        assert_eq!(entry("likes tea\n\nwith milk", "2026-01-02", ""), "- 2026-01-02: likes tea\n\n  with milk");
        assert_eq!(entry("likes tea", "2026-01-02", "Claude"), "- 2026-01-02 (Claude): likes tea");
        assert_eq!(entry("```sh\nls", "2026-01-02", ""), "- 2026-01-02:\n  ```sh\n  ls\n  ```");
        let holds = |note: &str, what: &str| holds(note, what, "2026-01-02");
        assert!(!holds("- 2026-01-01: took the pill\n", "took the pill"), "again, on another day");
        assert!(holds("- 2026-01-02 (Claude Code): likes tea\n", "likes tea"));
        assert!(holds("x\n- 2026-01-02:\n  ```sh\n  ls\n  ```\n", "```sh\nls\n```"));
        let note = "# T\n\n- 2026-01-01: likes tea\n- 2026-01-02: likes tea with milk\n- plain\n";
        assert!(holds(note, "plain") && holds(note, "- plain"));
        let note = note.strip_suffix("- plain\n").unwrap();
        assert!(holds(note, "likes tea with milk"));
        assert!(!holds(note, "likes tea"), "not the newest: said again, it is true again");
        assert!(!holds(note, "tea with milk"));
        assert!(holds(&note.replace('\n', "\r\n"), "likes tea with milk"));
        assert!(!holds("- 2026-01-02: a\n\n  b\n", "a"));
        assert!(!holds("- 2026-01-02: a\n  b\n", "a"));
    }

    #[test]
    fn appending_keeps_the_note_as_it_was() {
        assert_eq!(append("a", "b"), "a\nb\n");
        assert_eq!(append("a\r\n", "b\nc"), "a\r\nb\r\nc\r\n");
        assert_eq!(append("", "b"), "b\n");
    }

    #[test]
    fn a_replacement_is_exact() {
        let text = "one\r\ntwo\r\none\r\n";
        assert!(replace(text, "one", "x", false).unwrap_err().contains("2 times"));
        assert!(replace(text, "three", "x", false).is_err());
        assert_eq!(replace(text, "one", "x", true).unwrap(), ("x\r\ntwo\r\nx\r\n".into(), 2));
        assert_eq!(replace(text, "one\ntwo", "a\nb", false).unwrap().0, "a\r\nb\r\none\r\n");
        assert_eq!(replace(text, "two", "", false).unwrap().0, "one\r\none\r\n");
        assert_eq!(replace("a b c\n", " b", "", false).unwrap().0, "a c\n");
    }

    #[test]
    fn a_topic_becomes_a_name_a_file_can_have() {
        assert_eq!(file_name(" ../Work: a/b? "), "Work a b");
        assert_eq!(file_name("Tea.md"), "Tea");
        assert_eq!(file_name("..."), "");
        // The dot does not end the name of a device: `aux. cable_` is one still.
        for (name, safe) in
            [("con", "con_"), ("Aux. cable", "Aux_. cable"), ("COM1 .x", "COM1_ .x"), ("Con air", "Con air")]
        {
            assert_eq!(file_name(name), safe);
            assert!(!windows_refuses(&file_name(name)), "{name}");
        }
        assert_eq!(file_name(&"é".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn the_end_of_a_long_memory_is_kept() {
        let text = "- one two three\n- four five six\n- seven eight nine";
        assert_eq!(tail("One went by. Two is done. Three is open.", 10), "Two is done. Three is open.");
        assert_eq!(tail("One.\nTwo is done.\n\nThree is open.", 9), "Two is done.\n\nThree is open.");
        assert_eq!((tail("記憶記憶記憶", 3), tail("abc", 9), tail("", 9)), ("憶記憶", "abc", ""));
        assert_eq!(ending(text, 100), (false, text));
        assert_eq!(ending(text, 7), (true, "- seven eight nine"));
        assert!(ending(text, 3).1.starts_with("- seven"), "the start of the newest line");
    }

    #[test]
    fn what_was_asked_is_in_the_part_that_is_shown() {
        let text: String = (0..40).map(|n| format!("- fact {n} is about nothing much\n")).collect();
        let text = format!("{text}- Allergic to peanuts. {}", "And so on. ".repeat(30));
        let asked = asked("peanuts");
        for budget in [30, 100, 300] {
            let part = around(&text, budget, &asked);
            assert!(part.contains("peanuts") && text::tokens(part) <= budget, "{budget}: {part}");
        }
        assert!(text.ends_with(around(text.trim_end(), 250, &asked)) || around(&text, 250, &asked).contains("fact 39"));
        assert!(around(&text, 60, &["fact".into()]).starts_with("- fact 0"));
        assert_eq!(around("short", 60, &asked), "short");
        // Sentences without spaces between them, and a line without sentences.
        let chinese = format!("{}孩子对花生过敏。{}", "今天天气很好。".repeat(60), "没有别的事。".repeat(20));
        let one = format!("{}花生过敏{}", "天气很好，".repeat(120), "没有别的事，".repeat(20));
        let list = format!("{}peanuts, {}", "milk, rice, eggs, ".repeat(60), "salt, ".repeat(30));
        for (text, want) in [(&chinese, "花生过敏"), (&one, "花生过敏"), (&list, "peanuts")] {
            for budget in [60, 100, 300] {
                let part = around(text, budget, &super::asked(want));
                assert!(part.contains(want) && text::tokens(part) <= budget, "{budget}: {part}");
            }
        }
    }
}
