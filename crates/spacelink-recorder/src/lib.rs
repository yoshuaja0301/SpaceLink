//! Writes down the work of the user's AI apps in SpaceLink, without asking an AI to.
//!
//! Claude Code, Codex, Gemini and Antigravity each keep their sessions in files on
//! the PC they run on. This looks through those files, and adds what was asked and
//! answered to a note for each session and day, in `Conversations/Recorded` of the
//! memory folder. The files are only read, and nothing is changed in the AI apps.
//! What is said in a browser or on a phone comes in from an export ([`exports`]).
//!
//! What the tools of an app gave, such as the text of a file it read, is not
//! written down, and neither are passwords and keys ([`secrets`]).

pub mod exports;
pub mod secrets;
mod session;
mod sources;
mod transcripts;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use spacelink_memory::{Kept, Memory, Page};

pub use session::{App, Session, Turn};
pub use sources::{Found, Places};

/// The most characters of a question and of an answer. The app has the rest.
const LONGEST_QUESTION: usize = 3000;
const LONGEST_ANSWER: usize = 8000;
/// The most files named with an answer.
const MOST_FILES: usize = 20;
/// From this size on a session goes on in another note: one is at most 5 MB, and a
/// long one is slow to open on a phone.
const LARGEST_NOTE: usize = 300_000;
/// How long a file is left alone after it was changed last: the app is still at it.
const QUIET: Duration = Duration::from_secs(20);
/// How long an answer that the app did not call finished is waited for.
const PATIENCE: Duration = Duration::from_secs(30 * 60);

/// What to write down.
#[derive(Debug, Clone, Default)]
pub struct Options {
    /// Nothing that was asked before.
    pub since: DateTime<Utc>,
    /// Work in these folders, or on files in them, is not written down. A name alone
    /// is every folder of that name.
    pub skip: Vec<String>,
    /// Secrets known word for word.
    pub secrets: Vec<String>,
}

/// What was done in one pass.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Report {
    /// Questions with their answers that were written down.
    pub turns: usize,
    /// The notes they are in.
    pub notes: Vec<String>,
    /// The apps whose files could not be understood: a newer version may write them
    /// in another way.
    pub not_understood: Vec<String>,
}

/// What is remembered of a session between two passes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Known {
    /// The size and time of the file when it was read last.
    size: u64,
    changed: u64,
    /// How many of its turns are dealt with, and a mark of the last one's answer.
    turns: usize,
    answer: u64,
    /// The note it goes on in, the day that is for, and how large it is by now.
    note: Option<String>,
    day: String,
    length: usize,
    /// The user deleted or moved the note: it is not begun again.
    gone: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
    version: u32,
    /// From when on sessions were written down. An earlier time looks at them anew.
    since: Option<i64>,
    sessions: BTreeMap<String, Known>,
}

/// The recorder, and the file it remembers in.
pub struct Recorder<'a> {
    memory: &'a Memory,
    file: &'a Path,
    state: State,
}

impl<'a> Recorder<'a> {
    /// `file` is made when there is none. One that cannot be read counts as none: what
    /// is in the notes already is not written there again.
    pub fn open(memory: &'a Memory, file: &'a Path) -> Recorder<'a> {
        let state = fs::read(file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Recorder { memory, file, state }
    }

    /// Looks through the files of the AI apps once. Fails when the notes cannot be
    /// reached or changed now; what was missed then comes with the next pass.
    pub fn pass(&mut self, places: &Places, options: &Options, stopped: &dyn Fn() -> bool) -> Result<Report, String> {
        let since = options.since.timestamp();
        if self.state.since.is_some_and(|before| since < before) {
            self.state.sessions.retain(|_, known| known.note.is_some() || known.gone);
        }
        self.state.since = Some(since);
        let now = SystemTime::now();
        let (mut report, mut done) = (Report::default(), Ok(()));
        // Of an app: whether a file changed lately had something in it.
        let mut understood: HashMap<&str, bool> = HashMap::new();
        for found in places.sessions() {
            if stopped() {
                break;
            }
            let Ok(about) = fs::metadata(&found.path) else { continue };
            let changed = about.modified().unwrap_or(now);
            let quiet = now.duration_since(changed).unwrap_or_default();
            let when = changed.duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
            let key = format!("{}:{}", found.app.id, found.path.display());
            let known = self.state.sessions.get(&key).cloned().unwrap_or_default();
            if quiet < QUIET
                || known.gone
                || (known.size, known.changed) == (about.len(), when)
                || DateTime::<Utc>::from(changed) < options.since
            {
                continue;
            }
            let Ok(session) = found.read() else { continue };
            let mut next = known;
            let mut whole = true;
            if let Some(session) = session {
                let any = !session.turns.is_empty();
                *understood.entry(found.app.name).or_default() |= any || about.len() < 2000;
                let ready = ready(&session, quiet);
                whole = ready == session.turns.len();
                if let Some(back) = session.turns.len().checked_sub(1).filter(|back| back + 1 < next.turns) {
                    // The user went back in the session, and goes on from there.
                    (next.turns, next.answer) = (back + 1, mark(&session.turns[back].answered));
                }
                done = self.write(&session, ready, options, &mut next, &mut report);
            }
            // A turn that is not finished is looked at again, with the file as it is.
            if whole && done.is_ok() {
                (next.size, next.changed) = (about.len(), when);
            }
            self.state.sessions.insert(key, next);
            if done.is_err() {
                break;
            }
        }
        // Those of files that are gone.
        self.state
            .sessions
            .retain(|key, _| key.split_once(':').is_some_and(|(app, path)| app == EXPORT || Path::new(path).exists()));
        self.keep()?;
        done?;
        report.not_understood =
            understood.into_iter().filter(|(_, any)| !any).map(|(app, _)| app.to_string()).collect();
        report.not_understood.sort();
        Ok(report)
    }

    /// Writes down the chats of an export. Those of an earlier one go on where they were.
    pub fn bring(
        &mut self,
        chats: &[Session],
        options: &Options,
        stopped: &dyn Fn() -> bool,
        told: &mut dyn FnMut(usize),
    ) -> Result<Report, String> {
        let mut report = Report::default();
        let mut done = Ok(());
        for (nth, chat) in chats.iter().enumerate() {
            if stopped() {
                break;
            }
            let key = format!("{EXPORT}:{}:{}", chat.app.id, chat.id);
            let mut known = self.state.sessions.get(&key).cloned().unwrap_or_default();
            if !known.gone {
                done = self.write(chat, chat.turns.len(), options, &mut known, &mut report);
                self.state.sessions.insert(key, known);
            }
            if done.is_err() {
                break;
            }
            told(nth + 1);
        }
        self.keep()?;
        done.map(|()| report)
    }

    /// Writes down the turns up to `ready` that are not dealt with yet.
    fn write(
        &self,
        session: &Session,
        ready: usize,
        options: &Options,
        known: &mut Known,
        report: &mut Report,
    ) -> Result<(), String> {
        let hide = |text: &str| secrets::hide(text, &options.secrets);
        // An older export, or an app that is at work again on what it seemed to have left.
        if ready < known.turns {
            return Ok(());
        }
        let mut waiting: Vec<(DateTime<Local>, String, String, usize)> = Vec::new();
        if let Some(last) = known.turns.checked_sub(1)
            && known.note.is_some()
        {
            // An app goes on by itself, when something it waited for is there.
            let turn = &session.turns[last];
            let answer = mark(&turn.answered);
            if answer != known.answer && !turn.answered.is_empty() && !skipped(session, turn, &options.skip) {
                let at = turn.at.with_timezone(&Local);
                let heading = format!("{}, {}, went on", at.format("%H:%M"), session.app.name);
                waiting.push((at, heading, short(&hide(&turn.answered), LONGEST_ANSWER), last));
            }
        }
        for (nth, turn) in session.turns.iter().enumerate().take(ready).skip(known.turns) {
            let nothing = turn.asked.is_empty() && turn.answered.is_empty();
            if turn.at < options.since || nothing || skipped(session, turn, &options.skip) {
                continue;
            }
            let at = turn.at.with_timezone(&Local);
            waiting.push((at, format!("{}, {}", at.format("%H:%M"), session.app.name), told(turn, &hide), nth));
        }
        let title = session.title.clone().unwrap_or_else(|| {
            let first = session.turns.iter().map(|turn| turn.asked.as_str()).find(|asked| !asked.is_empty());
            title(first.unwrap_or("Session"))
        });
        let hidden = hide(&title);
        let name = format!("{} ({})", self::title(&hidden), session.app.name);
        let title = hidden;
        let mut properties = vec![("app", session.app.name.to_string())];
        if let Some(folder) = &session.folder {
            properties.push(("folder", hide(folder)));
        }
        let mut rest = waiting.as_slice();
        while let Some((first, ..)) = rest.first() {
            let day = first.format("%Y-%m-%d").to_string();
            if known.day != day || known.length > LARGEST_NOTE {
                known.note = None;
                known.length = 0;
            }
            let mut take = 0;
            let mut length = known.length;
            while let Some((at, _, said, _)) = rest.get(take)
                && at.format("%Y-%m-%d").to_string() == day
                && (take == 0 || length < LARGEST_NOTE)
            {
                length += said.len();
                take += 1;
            }
            let (now, later) = rest.split_at(take);
            let parts: Vec<(String, String)> =
                now.iter().map(|(_, heading, said, _)| (heading.clone(), said.clone())).collect();
            let id = format!("{}:{}", session.app.id, session.id);
            let page = Page {
                path: known.note.as_deref(),
                date: &day,
                title: &title,
                name: &name,
                session: &id,
                properties: &properties,
                parts: &parts,
            };
            match self.memory.record(&page)? {
                Kept::Saved(path) => {
                    if !report.notes.contains(&path) {
                        report.notes.push(path.clone());
                    }
                    known.note = Some(path);
                }
                Kept::Gone => {
                    known.gone = true;
                    return Ok(());
                }
            }
            report.turns += now.len();
            (known.day, known.length) = (day, length);
            // What is written is written, also when the next part fails.
            if let Some((.., nth)) = now.last() {
                known.turns = nth + 1;
                known.answer = mark(&session.turns[*nth].answered);
            }
            rest = later;
        }
        known.turns = ready;
        known.answer = ready.checked_sub(1).map_or(0, |last| mark(&session.turns[last].answered));
        Ok(())
    }

    /// Writes the file anew, whole or not at all.
    fn keep(&mut self) -> Result<(), String> {
        self.state.version = 1;
        let failed = |error: std::io::Error| format!("SpaceLink could not save what it has recorded ({error}).");
        let text = serde_json::to_vec(&self.state).map_err(|error| failed(error.into()))?;
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder).map_err(failed)?;
        }
        let new = self.file.with_extension("json.new");
        fs::write(&new, text).map_err(failed)?;
        fs::rename(&new, self.file).map_err(failed)
    }
}

/// Before the key of a chat that came from an export.
const EXPORT: &str = "export";

/// How many of a session's turns can be written down: all but the last, and that one
/// too when it is finished, or nothing has come for long.
fn ready(session: &Session, quiet: Duration) -> usize {
    let all = session.turns.len();
    match session.turns.last() {
        Some(last) if !last.done && quiet < PATIENCE => all - 1,
        _ => all,
    }
}

fn told(turn: &Turn, hide: &dyn Fn(&str) -> String) -> String {
    let mut out = String::new();
    for line in short(&hide(&turn.asked), LONGEST_QUESTION).lines() {
        out.push_str(format!("> {line}").trim_end());
        out.push('\n');
    }
    let answer = short(&hide(&turn.answered), LONGEST_ANSWER);
    out.push('\n');
    out.push_str(if answer.is_empty() { "*No answer.*" } else { &answer });
    if !turn.files.is_empty() {
        let files: Vec<String> =
            turn.files.iter().take(MOST_FILES).map(|file| format!("`{}`", hide(file).replace('`', "'"))).collect();
        let more = turn.files.len().saturating_sub(MOST_FILES);
        let more = if more > 0 { format!(" and {more} more") } else { String::new() };
        out.push_str(&format!("\n\nFiles: {}{more}", files.join(", ")));
    }
    out.trim().to_string()
}

fn short(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((end, _)) => format!("{}… (shortened)", text[..end].trim_end()),
        None => text.to_string(),
    }
}

/// The beginning of the first question, whole words of it.
fn title(asked: &str) -> String {
    let line = asked.lines().map(|line| line.trim_matches(['#', '*', '>', '-', ' '])).find(|line| !line.is_empty());
    let line = line.unwrap_or("Session");
    let mut out = String::new();
    for word in line.split_whitespace() {
        if out.chars().count() + word.chars().count() > 60 {
            if out.is_empty() {
                out = word.chars().take(60).collect();
            }
            return out;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// A mark that is the same for the same text, also in the next version: FNV-1a.
fn mark(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3))
}

/// Whether it was work in a folder that is left out, or on a file there.
fn skipped(session: &Session, turn: &Turn, skip: &[String]) -> bool {
    let parts = |path: &str| -> Vec<String> {
        path.split(['/', '\\']).filter(|part| !part.is_empty()).map(str::to_lowercase).collect()
    };
    let places: Vec<Vec<String>> = session.folder.iter().chain(&turn.files).map(|path| parts(path)).collect();
    let skip =
        skip.iter().map(|folder| parts(folder.trim().trim_start_matches('~'))).filter(|folder| !folder.is_empty());
    skip.into_iter().any(|folder| places.iter().any(|place| place.windows(folder.len()).any(|some| some == folder)))
}

/// Where the recorder remembers, beside the settings file at `settings`.
pub fn state_file(settings: &Path) -> PathBuf {
    settings.with_file_name("recorder.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_is_whole_words() {
        assert_eq!(title("\n# Perbaiki login toko\nlalu"), "Perbaiki login toko");
        assert_eq!(title(&"kata ".repeat(40)).chars().count(), 59);
        assert_eq!(title(&"k".repeat(90)).len(), 60);
        assert_eq!(title(" "), "Session");
    }

    #[test]
    fn a_folder_is_left_out_by_its_name_or_path() {
        let mut session = Session::new(session::CODEX, "x");
        session.folder = Some(r"C:\Users\me\Kantor\Gaji".into());
        let turn = Turn { files: vec!["/home/me/Private/a.md".into()], ..Turn::default() };
        let skips = |skip: &str| skipped(&session, &turn, &[skip.to_string()]);
        assert!(skips("kantor") && skips("Kantor/Gaji") && skips("~/Private") && skips(r"C:\Users\me\Kantor"));
        assert!(!skips("Gaj") && !skips("") && !skips("me/Gaji"));
    }
}
