//! What the recorder keeps of the AI apps' sessions: a note for each session and
//! day, that grows at its end. The app writes these by itself, without an AI.

use std::fmt::Write as _;

use crate::memory::{CONVERSATIONS, Done, Memory, View, file_name, text_start, under};
use crate::{comments, text};

/// The folder of these notes, within that of the conversations: an AI that asks
/// what was done last finds them there.
const RECORDED: &str = "Recorded";
/// The most notes of one name.
const NAMESAKES: usize = 200;
/// A session goes on while its note waits, and what comes next has no note to go into.
const ASKS: &str = "The memory folder is set to ask first, so nothing can be recorded there. Under \"What each AI app may do\", let \"Any other AI app\" change the memory folder.";

/// What is added to a session's note, or the note as it begins.
#[derive(Debug, Clone, Copy)]
pub struct Page<'a> {
    /// Where the note is, when it was begun before.
    pub path: Option<&'a str>,
    /// The day, as `2027-01-01`.
    pub date: &'a str,
    pub title: &'a str,
    /// What the note's file is called after the day. What a file may not be called is changed.
    pub name: &'a str,
    /// What tells the session from every other.
    pub session: &'a str,
    /// More properties of the note, each with its value as text.
    pub properties: &'a [(&'a str, String)],
    /// Each with its heading, the time and the app, and what was said.
    pub parts: &'a [(String, String)],
}

/// What became of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kept {
    /// The note's path.
    Saved(String),
    /// The note was begun before and is not there now: somebody deleted or moved it.
    Gone,
}

impl Memory {
    /// Adds to the note of a session, or begins it. What is there already is not
    /// added again, and what the user changed in the note stays.
    pub fn record(&self, page: &Page<'_>) -> Result<Kept, String> {
        let mut kept = None;
        self.changing(|view| {
            kept = Some(view.record(page)?);
            Ok(String::new())
        })?;
        kept.ok_or_else(|| "Nothing was saved.".into())
    }
}

impl View<'_> {
    fn record(&self, page: &Page<'_>) -> Result<Kept, String> {
        let parts: Vec<String> =
            page.parts.iter().map(|(heading, said)| format!("## {heading}\n\n{}", tame(said))).collect();
        if let Some(path) = page.path {
            if self.only_suggests(path) {
                return Err(ASKS.into());
            }
            let mut gone = false;
            let done = self.change(path, |there| {
                let Some(there) = there else {
                    gone = true;
                    return Ok(None);
                };
                Ok(added(&there.text, &parts))
            })?;
            return match done {
                Done::Waits => Err(ASKS.into()),
                _ if gone => Ok(Kept::Gone),
                _ => Ok(Kept::Saved(path.into())),
            };
        }
        let title = page.title.split_whitespace().collect::<Vec<_>>().join(" ");
        let title = text_start(&title, 200);
        let name = file_name(page.name);
        let name = if name.is_empty() { "Session".to_string() } else { name };
        let session = quoted(page.session);
        for nth in 1..=NAMESAKES {
            let end = if nth == 1 { String::new() } else { format!(" {nth}") };
            let folder = self.access.folder();
            let path = self.spelled(&format!("{folder}/{CONVERSATIONS}/{RECORDED}/{} {name}{end}.md", page.date))?;
            if self.only_suggests(&path) {
                return Err(ASKS.into());
            }
            let mut other = false;
            let done = self.change(&path, |there| {
                other = false;
                let Some(there) = there else {
                    let mut note = format!("---\ndate: {}\ntags: [conversation, recorded]\n", page.date);
                    for (key, value) in page.properties {
                        let _ = writeln!(note, "{key}: {}", quoted(value));
                    }
                    let title = comments::contained_title(title);
                    let _ = write!(note, "session: {session}\n---\n# {title}\n\n{}\n", parts.join("\n\n"));
                    return Ok(Some(note));
                };
                // The same session: its state was lost, or the answer to the last save.
                other = !there.text.lines().take(20).any(|line| line.trim_end() == format!("session: {session}"));
                Ok(if other { None } else { added(&there.text, &parts) })
            })?;
            if !other {
                return if matches!(done, Done::Waits) { Err(ASKS.into()) } else { Ok(Kept::Saved(path)) };
            }
        }
        Err(format!("There are {NAMESAKES} recorded notes \"{name}\" of {} already.", page.date))
    }
}

/// `note` with the parts that it does not have, or `None` when it has them all.
fn added(note: &str, parts: &[String]) -> Option<String> {
    let there = note.replace("\r\n", "\n");
    let new: Vec<&str> = parts.iter().map(String::as_str).filter(|part| !there.contains(*part)).collect();
    if new.is_empty() {
        return None;
    }
    Some(format!("{}\n\n{}\n", note.trim_end(), new.join("\n\n")))
}

/// What an AI or the user said, so that it is only text in the note it gets into:
/// its headings stand below that of the part, a block of code that it leaves open
/// ends with it, and its links, boxes and comments are none of the user's.
fn tame(said: &str) -> String {
    let mut fence = text::Fence::default();
    let said = said.replace("\r\n", "\n");
    let mut lines = Vec::new();
    for line in said.lines() {
        if fence.holds(line) {
            lines.push(line.to_string());
            continue;
        }
        let line = line.replace("[[", "[\u{200b}[");
        let bare = line.trim_start_matches([' ', '\t', '>']);
        let box_at =
            ["- [ ] ", "* [ ] ", "+ [ ] ", "- [x] ", "* [x] ", "- [X] "].iter().find(|mark| bare.starts_with(**mark));
        lines.push(match box_at {
            Some(mark) => {
                let sign = if mark.contains("[ ]") { "☐" } else { "☑" };
                format!("{}- {sign} {}", &line[..line.len() - bare.len()], &bare[mark.len()..])
            }
            None => line,
        });
    }
    comments::contained(&text::closed(&under(lines.join("\n").trim())))
}

/// A property's value that says nothing but itself, whatever is in it.
fn quoted(value: &str) -> String {
    serde_json::Value::String(value.split_whitespace().collect::<Vec<_>>().join(" ")).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_said_is_only_text_in_the_note() {
        let said = "# Done\n- [ ] pay\n  - [x] login\nSee [[Plan]].\n```sh\n[[ -f x ]] # - [ ] a\n";
        assert_eq!(
            tame(said),
            "### Done\n- ☐ pay\n  - ☑ login\nSee [\u{200b}[Plan]].\n```sh\n[[ -f x ]] # - [ ] a\n```"
        );
        assert_eq!(quoted("a: \"b\"\n---\nc"), r#""a: \"b\" --- c""#);
    }

    #[test]
    fn only_what_is_new_is_added_and_the_users_words_stay() {
        let parts = ["## 10:00, Codex\n\nOne".to_string(), "## 10:05, Codex\n\nTwo".to_string()];
        let note = "# T\r\n\r\n## 10:00, Codex\r\n\r\nOne\r\n\r\nMy own line\r\n";
        let more = added(note, &parts).unwrap();
        assert!(more.contains("My own line") && more.ends_with("## 10:05, Codex\n\nTwo\n"));
        assert_eq!(added(&more, &parts), None);
    }
}
