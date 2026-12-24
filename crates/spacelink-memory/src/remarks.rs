//! Comments that wait for an AI app, for `tasks` and one line of the overview. They are
//! read by `comments`, and written by `edit_note` and `edit_canvas`.
//!
//! What a comment says is what a note says: it is shown, and is no instruction.

use std::cmp::Reverse;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::app::is_an_app;
use crate::canvas;
use crate::client::VaultError;
use crate::comments::{self, Comment, Entry, about_words};
use crate::front;
use crate::memory::{Answer, View, text_start};
use crate::table::is_canvas;
use crate::tasks::{is_aside, is_meant_for, is_same, one_line, quotable, target, text_of};
use crate::text;

/// After so many entries by AI apps in a row it waits for none, whatever they name:
/// two of them could go on for ever.
const IN_A_ROW: usize = 6;
/// The most canvases that are looked at, the ones changed last.
const CANVASES: usize = 300;
/// How long new ones are read before the rest is left for the next call.
const PATIENCE: Duration = Duration::from_secs(5);
/// The most letters shown of what a comment is about, and of what it says.
const ABOUT: usize = 80;
const SAID: usize = 600;

/// One that waits for this app.
struct Waiting {
    path: String,
    /// The line, or the card with what that is about.
    place: String,
    comment: Comment,
    names_me: bool,
    /// How to answer it.
    how: String,
}

/// Every one of them, and how many canvases there are when not all were looked at.
pub(crate) struct AllWaiting {
    comments: Vec<Waiting>,
    looked_at: Option<(usize, usize)>,
}

/// The names behind an `@`, as they go on to the end of the text. The one in an e-mail
/// address is none.
fn named(text: &str) -> impl Iterator<Item = &str> {
    text.match_indices('@').filter_map(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = &text[at + 1..];
        let is_name = after.starts_with(char::is_alphabetic) && !before.is_some_and(char::is_alphanumeric);
        is_name.then_some(after)
    })
}

/// Whether a name behind an `@` is this app's. `@Claude` is also `Claude Code`, but
/// `@Claude Desktop` is not: the longest name of an app that stands there counts.
fn is_mine(name: &str, me: &str, id: &str) -> bool {
    let first = name.split(|c: char| !c.is_alphanumeric() && !matches!(c, '-' | '_')).next().unwrap_or_default();
    let said = name.chars().take(40).collect::<String>().to_lowercase();
    let whole =
        |app: &str| said.starts_with(&app.to_lowercase()) && !said[app.len()..].starts_with(char::is_alphanumeric);
    let known = crate::app::names().filter(|app| app.len() > first.len() && whole(app)).max_by_key(|app| app.len());
    is_meant_for(known.unwrap_or(first), me, id)
}

/// Whether it waits for the app of this name and id, and names it.
fn waits_for(entries: &[Entry], me: &str, id: &str) -> Option<bool> {
    let (first, last) = (entries.first()?, entries.last()?);
    // One that signed with another name has its own behind it.
    let is_app = |name: &str| is_same(name, me) || is_an_app(name) || name.contains(" (by ");
    if is_same(&last.name, me)
        || entries.iter().rev().take(IN_A_ROW).filter(|entry| is_app(&entry.name)).count() == IN_A_ROW
    {
        return None;
    }
    let mut names = named(&last.text).peekable();
    if names.peek().is_some() {
        return names.any(|name| is_mine(name, me, id)).then_some(true);
    }
    (is_same(&first.name, &last.name) && !is_app(&last.name)).then_some(false)
}

/// Whether two are the same comment, one of them with more entries.
fn goes_on(before: &Comment, after: &Comment) -> bool {
    after.entries.len() > before.entries.len() && after.entries.starts_with(&before.entries)
}

/// A piece of a comment that the note has only once, to find it by: the name and the time
/// of the last who spoke, or the first of its lines that does. Shown in one line, so
/// nothing that would not look there as it is.
fn piece_of(note: &str, comment: &Comment) -> Option<String> {
    let lines = comments::lines(note);
    let lines = lines.get(comment.line - 1..comment.end).unwrap_or_default();
    let signed = lines.iter().rev().find_map(|line| {
        let time = &comment.entries.last()?.time;
        let end = line.find(&format!("{time}:**")).filter(|_| !time.is_empty())? + time.len() + 3;
        line[..end].find("**").map(|start| &line[start..end])
    });
    let title = lines.first().and_then(|line| line.find("[!").map(|at| line[at..].trim_end()));
    let whole = lines.iter().skip(1).rev().map(|line| line.trim_start_matches([' ', '\t', '>']).trim_end());
    let is_plain = |piece: &&str| {
        (2..=200).contains(&piece.len())
            && one_line(piece) == **piece
            && !piece.contains("](")
            && !piece.contains(comments::is_unseen)
            && note.matches(*piece).count() == 1
    };
    signed.into_iter().chain(title).chain(whole).find(is_plain).map(str::to_string)
}

impl View<'_> {
    /// What waits on canvases. Each is read once for each of its versions.
    fn of_canvases(&self) -> (Vec<(String, canvas::Remark)>, usize, usize) {
        let mut canvases: Vec<_> = self.index.files().values().collect();
        canvases.retain(|file| is_canvas(&file.path) && !is_aside(&file.path));
        canvases.sort_by_key(|file| (Reverse(file.mtime), &file.path));
        let mut known = self.remarks.borrow_mut();
        known.retain(|path, (hash, _)| self.index.files().get(path).is_some_and(|file| file.hash == *hash));
        let (begun, mut looked_at) = (Instant::now(), 0);
        let mut found = Vec::new();
        for file in canvases.iter().take(CANVASES) {
            if !known.contains_key(&file.path) {
                if begun.elapsed() > PATIENCE || (self.stopped)() {
                    break;
                }
                let remarks = match self.vault.read(&file.path) {
                    // One nobody can read has no comments either.
                    Ok(there) => canvas::read(&there.text).map(|canvas| canvas::remarks(&canvas)).unwrap_or_default(),
                    Err(VaultError::Unreachable(_)) => break,
                    Err(_) => Vec::new(),
                };
                known.insert(file.path.clone(), (file.hash.clone(), remarks));
            }
            looked_at += 1;
            found.extend(known[&file.path].1.iter().map(|remark| (file.path.clone(), remark.clone())));
        }
        (found, looked_at, canvases.len())
    }

    /// The comments that wait for this app: those that name it first, and then the oldest.
    pub(crate) fn comments_waiting(&self, project: Option<&str>) -> AllWaiting {
        let (me, id) = (&comments::clean_name(self.me()), self.id);
        let mut comments = Vec::new();
        for note in self.index.notes().filter(|note| !is_aside(&note.path) && note.text.contains("[!")) {
            let found = comments::read(&note.text);
            if found.is_empty() {
                continue;
            }
            let of = project.is_none().then_some(()).or_else(|| {
                let of = text_of(&front::read(&note.text), "project").map(|name| target(&name));
                of.filter(|of| project.is_some_and(|project| is_same(of, project))).map(|_| ())
            });
            for comment in found.into_iter().filter(|_| of.is_some()) {
                let Some(names_me) = waits_for(&comment.entries, me, id) else { continue };
                let about = quotable(&about_words(&comment.about, ABOUT), ABOUT + 1);
                let about = if about.is_empty() { String::new() } else { format!(", about: \"{about}\"") };
                comments.push(Waiting {
                    path: note.path.clone(),
                    place: format!("line {}{about}", comment.line),
                    how: match piece_of(&note.text, &comment) {
                        Some(piece) => format!(
                            "To answer: edit_note with {{ \"path\": {}, \"old_text\": {}, \"comment\": ... }}",
                            json!(note.path),
                            json!(piece)
                        ),
                        None => "To answer: edit_note with `comment`, and as `old_text` a piece of it that the note has once.".to_string(),
                    },
                    comment,
                    names_me,
                });
            }
        }
        // A canvas is of no project.
        let (found, looked_at, all) = if project.is_none() { self.of_canvases() } else { (Vec::new(), 0, 0) };
        for (path, canvas::Remark { id: card, about, text }) in found {
            for comment in comments::read(&text).into_iter().take(1) {
                let Some(names_me) = waits_for(&comment.entries, me, id) else { continue };
                let about = about.as_ref().map(|about| format!(", about card {about}")).unwrap_or_default();
                let said = if card.starts_with('"') { card.clone() } else { format!("\"{card}\"") };
                comments.push(Waiting {
                    path: path.clone(),
                    place: format!("card {card}{about}"),
                    how: format!(
                        "To answer: edit_canvas with {{ \"do\": \"comment\", \"id\": {said}, \"text\": ... }}"
                    ),
                    comment,
                    names_me,
                });
            }
        }
        self.leave_out_answered(&mut comments);
        comments.sort_by(|a, b| {
            let key = |one: &Waiting| {
                let time = one.comment.entries.last().map(|entry| entry.time.clone()).unwrap_or_default();
                (!one.names_me, time.is_empty(), time)
            };
            key(a).cmp(&key(b)).then_with(|| (&a.path, a.comment.line).cmp(&(&b.path, b.comment.line)))
        });
        AllWaiting { comments, looked_at: (looked_at < all).then_some((looked_at, all)) }
    }

    /// An answer of this app that waits for approval is one all the same: it would
    /// suggest it again in every conversation.
    fn leave_out_answered(&self, comments: &mut Vec<Waiting>) {
        if !comments.iter().any(|one| self.only_suggests(&one.path)) {
            return;
        }
        for suggestion in self.suggested(true, None) {
            if !comments.iter().any(|one| one.path == suggestion.path) {
                continue;
            }
            let Ok(text) = self.vault.suggested_text(&suggestion.id) else { continue };
            let after: Vec<Comment> = if is_canvas(&suggestion.path) {
                let remarks = canvas::read(&text).map(|canvas| canvas::remarks(&canvas)).unwrap_or_default();
                remarks.iter().flat_map(|remark| comments::read(&remark.text)).collect()
            } else {
                comments::read(&text)
            };
            comments
                .retain(|one| one.path != suggestion.path || !after.iter().any(|after| goes_on(&one.comment, after)));
        }
    }

    /// The list `tasks` shows for `comments`.
    pub(crate) fn comments(&self, project: Option<&str>, place: &str, budget: usize) -> Answer {
        let AllWaiting { comments, looked_at } = self.comments_waiting(project);
        let looked_at = looked_at.map(|(some, all)| format!("\n({some} of {all} canvases were looked at.)"));
        let looked_at = looked_at.unwrap_or_default();
        if comments.is_empty() {
            return Ok(format!("No comment waits for an answer{place}.{looked_at}"));
        }
        let mut out = format!("{} for an answer{place}.\n", how_many(comments.len()));
        let mut shown = 0;
        for one in &comments {
            let Some(last) = one.comment.entries.last() else { continue };
            let name = quotable(&comments::clean_name(&last.name), 100);
            // To the assistant that is told, that would be itself.
            let name = if is_same(&name, "you") { format!("\"{name}\"") } else { name };
            let who = match (name.is_empty(), last.time.is_empty()) {
                (true, _) => "Somebody".to_string(),
                (_, true) => name,
                _ => format!("{name}, {}", last.time),
            };
            let said = one_line(&last.text);
            let start = text_start(&said, SAID);
            let more = if start.len() < said.len() { " […]" } else { "" };
            let how =
                if self.access.can_propose(&one.path) { &one.how } else { "You are not allowed to answer it there." };
            let next = format!("\n{}. {}, {}\n   {who}: {start}{more}\n   {how}", shown + 1, one.path, one.place);
            if shown > 0 && text::tokens(&out) + text::tokens(&next) + 50 > budget {
                break;
            }
            out.push_str(&next);
            shown += 1;
        }
        if shown < comments.len() {
            let _ = write!(out, "\n({} more. Ask for one project, or a larger max_tokens.)", comments.len() - shown);
        }
        Ok(format!("{out}{looked_at}"))
    }

    /// One line for the overview, when there is one that waits.
    pub(crate) fn comments_line(&self) -> Option<String> {
        let waiting = self.comments_waiting(None).comments.len();
        (waiting > 0).then(|| format!("{} for an answer: tasks with show `comments`.", how_many(waiting)))
    }
}

fn how_many(comments: usize) -> String {
    if comments == 1 { "1 comment waits".into() } else { format!("{comments} comments wait") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn waits(entries: &[(&str, &str)], me: &str, id: &str) -> Option<bool> {
        let entry =
            |(name, text): &(&str, &str)| Entry { name: name.to_string(), time: String::new(), text: text.to_string() };
        waits_for(&entries.iter().map(entry).collect::<Vec<_>>(), me, id)
    }

    #[test]
    fn it_waits_for_whom_it_names_or_until_an_ai_has_answered() {
        let waits = |entries: &[(&str, &str)]| waits(entries, "Claude Code", "claude-code");
        assert_eq!(waits(&[("Rina", "Is this so?")]), Some(false));
        assert_eq!(waits(&[("", "Is this so?")]), Some(false), "whoever wrote it");
        assert_eq!(waits(&[("Rina", "Is this so?"), ("Claude Code", "Yes.")]), None);
        assert_eq!(waits(&[("Rina", "Is this so?"), ("ChatGPT Codex", "Yes.")]), None, "one answer is enough");
        assert_eq!(waits(&[("Rina", "Is this so?"), ("Budi", "I think so.")]), None, "people talk");
        assert_eq!(waits(&[("Rina", "Is this so?"), ("Claude", "Yes."), ("Rina", "Sure?")]), Some(false));
        assert_eq!(waits(&[("Rina", "Hm"), ("Budi", "@claude what is it?")]), Some(true));
        assert_eq!(waits(&[("Rina", "@Codex what is it?")]), None);
        assert_eq!(waits(&[("Rina", "@Claude Code, or @Codex?")]), Some(true));
        assert_eq!(waits(&[("Rina", "@Budi what is it?")]), None);
        assert_eq!(waits(&[("Rina", "Write to you@example.com?")]), Some(false));
        assert_eq!(waits(&[("Codex", "I wonder.")]), None, "an app talks to itself");
        assert_eq!(waits(&[("Codex", "@Claude do you know?")]), Some(true));
        assert_eq!(waits(&[("Claude Code", "@Claude Code do you know?")]), None, "its own");
    }

    #[test]
    fn two_ai_apps_do_not_go_on_for_ever() {
        let mut talk = vec![("Rina", "@Codex and @Claude: which one?")];
        let mut answers = 0;
        for _ in 0..10 {
            for (me, id, other) in [("Claude Code", "claude-code", "@Codex ?"), ("ChatGPT Codex", "codex", "@Claude ?")]
            {
                if waits(&talk, me, id).is_some() {
                    talk.push((me, other));
                    answers += 1;
                }
            }
        }
        assert_eq!(answers, IN_A_ROW);
        talk.push(("Rina", "Go on, @Codex"));
        assert_eq!(waits(&talk, "ChatGPT Codex", "codex"), Some(true));
    }

    #[test]
    fn an_answer_is_told_where_it_belongs_by_what_is_there_once() {
        let piece = |note: &str| piece_of(note, comments::read(note).last().unwrap());
        let title = "[!comment] Rina, 2026-12-24 14:05";
        assert_eq!(piece(&format!("- One\n  > {title}\n  > Hm\n")).as_deref(), Some(title));
        let answer = "**Budi, 2026-12-24 14:20:**";
        assert_eq!(piece(&format!("One\n\n> {title}\n> Hm\n>\n> {answer} So\n")).as_deref(), Some(answer));
        let twice = format!("One\n\n> {title}\n> Hm\n\nTwo\n\n> {title}\n> Hm\n> Ah\n");
        assert_eq!(piece(&twice).as_deref(), Some("Ah"));
        assert_eq!(piece("One\n\n> [!comment]\n> Hm\n\n> [!comment]\n> Hm\n"), None);
    }
}
