//! Changes an AI app may only suggest: a person says yes or no to each. What the
//! app is told when one is kept, while it waits, and when it was turned down.
//! None of it counts as saved.

use std::collections::HashSet;
use std::fmt::Write as _;

use chrono::Utc;

use crate::client::{Suggestion, VaultError};
use crate::memory::{View, day, with_ending};
use crate::table::{is_base, is_canvas};
use crate::tasks::quotable;
use crate::text;

/// How long an app is told that a change was turned down, in milliseconds.
const REMEMBERED: i64 = 7 * 24 * 60 * 60 * 1000;
/// The most notes and refusals the overview names.
const NAMED: usize = 10;

/// What a tool answers when its change was kept and not made. No error: AI apps
/// try again what failed.
pub(crate) fn not_saved_yet(path: &str) -> String {
    format!(
        "Not saved yet: the user has to approve this change of \"{path}\" first. Do not send it again. Tell the user it is waiting in SpaceLink, under Changes."
    )
}

/// What was suggested, as short as it can be said.
fn change(suggestion: &Suggestion) -> String {
    let path = &suggestion.path;
    match suggestion.action.as_str() {
        "remove" | "delete" => format!("delete {path}"),
        "rename" => format!("rename {} to {path}", suggestion.from.as_deref().unwrap_or("a note")),
        _ => path.clone(),
    }
}

impl View<'_> {
    /// What this app suggested and may still know of. Not worth failing for: what
    /// was asked is answered all the same.
    pub(crate) fn suggested(&self, waiting: bool, path: Option<&str>) -> Vec<Suggestion> {
        if !self.about.as_ref().is_some_and(|about| about.keeps_suggestions()) {
            return Vec::new();
        }
        let mut found = self.vault.suggestions(waiting, path).unwrap_or_default();
        // The server knows of its own rules, not of what the settings hide.
        found.retain(|one| [Some(&one.path), one.from.as_ref()].into_iter().flatten().all(|p| self.access.can_read(p)));
        found
    }

    /// Said above a note, whose text is without what this app suggested to it: below, a
    /// note could say it of itself.
    pub(crate) fn waits_for_note(&self, path: &str) -> Option<String> {
        Some(match self.suggested(true, Some(path)).len() {
            0 => return None,
            1 => "(1 change you suggested to this note is waiting for approval. The text below is without it.)".into(),
            n => {
                format!(
                    "({n} changes you suggested to this note are waiting for approval. The text below is without them.)"
                )
            }
        })
    }

    /// Why there is no such note, when it is one this app suggested.
    pub(crate) fn maybe_waits(&self, path: &str, why: String) -> String {
        let path = with_ending(path);
        if self.suggested(true, Some(&path)).is_empty() {
            return why;
        }
        let what = if is_base(&path) || is_canvas(&path) { "file" } else { "note" };
        format!("There is no {what} \"{path}\" you can read. You suggested it, and it waits for the user's approval.")
    }

    /// Said under a table, when this app suggested changes to what is in it.
    pub(crate) fn waits_for_rows(&self, paths: &HashSet<&str>) -> Option<String> {
        let waiting = self.suggested(true, None);
        Some(match waiting.iter().filter(|one| paths.contains(one.path.as_str())).count() {
            0 => return None,
            1 => "(1 change you suggested to these notes is waiting for approval. The rows are without it.)".into(),
            n => format!(
                "({n} changes you suggested to these notes are waiting for approval. The rows are without them.)"
            ),
        })
    }

    /// What waits, and what was turned down lately and why: for a new conversation,
    /// which knows nothing of it. Empty when there is nothing.
    pub(crate) fn suggestions(&self, budget: usize) -> String {
        let mut waiting: Vec<(String, usize)> = Vec::new();
        for one in self.suggested(true, None) {
            let what = change(&one);
            match waiting.iter_mut().find(|(known, _)| *known == what) {
                Some((_, times)) => *times += 1,
                None => waiting.push((what, 1)),
            }
        }
        let since = Utc::now().timestamp_millis() - REMEMBERED;
        let mut refused = self.suggested(false, None);
        refused.retain(|one| one.result == "rejected" && one.settled_at >= since);
        refused.sort_by_key(|one| std::cmp::Reverse(one.settled_at));

        let mut out = String::new();
        let fits = |out: &str, more: &str| text::tokens(out) + text::tokens(more) + 12 <= budget;
        // Each leaves the other half of the room when both have much to say.
        let of_waiting = waiting.len().min(NAMED - refused.len().min(NAMED / 2));
        let mut named = 0;
        for (what, times) in &waiting[..of_waiting] {
            let start = if named == 0 { "\nWaiting for the user's approval, so not in the notes yet: " } else { ", " };
            let times = if *times > 1 { format!(" ({times})") } else { String::new() };
            let next = format!("{start}{what}{times}");
            if named > 0 && !fits(&out, &next) {
                break;
            }
            out.push_str(&next);
            named += 1;
        }
        if named > 0 {
            let more = waiting.len() - named;
            out.push_str(&if more > 0 { format!(" and {more} more.\n") } else { ".\n".into() });
        }
        let of_refused = refused.len().min(NAMED - named);
        let mut told = 0;
        for one in &refused[..of_refused] {
            let start = if told == 0 { "\nTurned down by the user:\n" } else { "" };
            let why = one.reason.as_deref().map(str::trim).filter(|why| !why.is_empty());
            // The newest is told of whatever the room, so its reason is cut to that.
            let room = if told == 0 { (budget.saturating_sub(text::tokens(&out)) * 3).clamp(60, 500) } else { 500 };
            let why = why.map(|why| format!(": \"{}\"", quotable(why, room))).unwrap_or_default();
            let next = format!("{start}- {} ({}){why}\n", change(one), day(one.settled_at));
            if told > 0 && !fits(&out, &next) {
                break;
            }
            out.push_str(&next);
            told += 1;
        }
        if told > 0 && told < refused.len() {
            let _ = writeln!(out, "- and {} more", refused.len() - told);
        }
        out
    }

    /// Takes back what should not have become a suggestion. Whether it is gone.
    pub(crate) fn take_back(&self, id: &str) -> bool {
        // Once more when no answer came; one that somebody settled waits no longer.
        let gone = || matches!(self.vault.withdraw(id), Ok(()) | Err(VaultError::Conflict | VaultError::NotFound));
        gone() || gone()
    }

    /// Whether changes of `path` are only kept for a person to decide on.
    pub(crate) fn only_suggests(&self, path: &str) -> bool {
        self.access.can_propose(path) && !self.access.can_write(path)
    }

    /// Why something that has to count at once is not done in a place where changes
    /// wait. `so` says what that means for what was asked.
    pub(crate) fn has_to_count(&self, path: &str, so: &str) -> String {
        let memory = self.access.folder();
        let folder = path.rsplit_once('/').map_or(path, |(folder, _)| folder);
        let in_memory = self.access.in_memory(path);
        let places = [in_memory.then_some(memory), Some(folder), Some(path)];
        // The one to be let into: the widest that is not open already.
        let closed = |place: &&str| !self.access.can_write(&self.access.inside(place));
        let place = places.into_iter().flatten().find(closed).unwrap_or(if in_memory { memory } else { folder });
        format!("You may only suggest changes in \"{place}\", {so}. Ask the user to let you change \"{place}\".")
    }
}
