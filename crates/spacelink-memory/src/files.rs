//! Canvases and bases among the notes: read by `read_note`, changed by `edit_canvas`,
//! and by `write_note` and `edit_note` for a base. Rules, approval and versions are
//! those of notes. The language of a base and the format of a canvas are elsewhere.

use std::collections::HashMap;
use std::fmt::Write as _;

use chrono::Local as Zone;

use crate::access::key;
use crate::canvas::{self, Asked, Change, Ids, Placed, Read, Seen};
use crate::client::VaultError;
use crate::comments;
use crate::index::Note;
use crate::memory::{Answer, Done, View, changed, day, failed, is_version, short};
use crate::table::{base_of, file_called, is_base, is_canvas, plain};
use crate::text;
use crate::waiting::not_saved_yet;

/// The comments on canvases, by the canvas and the version they were found in.
pub(crate) type Remarks = HashMap<String, (String, Vec<canvas::Remark>)>;

/// Suggested canvases that are looked at for where their cards are.
const MOST_WAITING: usize = 20;

/// What a name means to the tools that read and change text.
pub(crate) enum Meant<'a> {
    Note(&'a Note),
    /// The path of a base or a canvas.
    File(&'a str),
}

/// Refuses what would be a broken base.
pub(crate) fn only_a_base(path: &str, text: &str) -> Result<(), String> {
    if !is_base(path) {
        return Ok(());
    }
    let refused = |why: String| format!("This is not a base SpaceLink can read. {} Nothing was saved.", plain(&why));
    base_of(text).map(|_| ()).map_err(refused)
}

impl View<'_> {
    /// The note, base or canvas a name means. Without an ending the note comes first.
    pub(crate) fn meant(&self, path: &str) -> Result<Meant<'_>, String> {
        let name = self.inside(path).unwrap_or_else(|_| path.to_string());
        let file = |ending: &str, is: fn(&str) -> bool| {
            let files = self.index.files().keys().map(String::as_str).filter(|file| is(file));
            file_called(files, &name, ending).map(Meant::File)
        };
        let bare = name.trim().trim_end_matches("]]");
        let named = match (is_base(bare), is_canvas(bare)) {
            (true, _) => file(".base", is_base),
            (_, true) => file(".canvas", is_canvas),
            _ => None,
        };
        named.map_or_else(
            || {
                let note = self.note(path).map(Meant::Note);
                note.or_else(|why| file(".base", is_base).or_else(|| file(".canvas", is_canvas)).ok_or(why))
            },
            Ok,
        )
    }

    /// The path of the note or file that is meant, if this AI can read it.
    fn readable(&self, path: &str) -> Option<String> {
        if self.is_there(path) {
            return Some(path.to_string());
        }
        let wanted = key(path)?;
        let files = || self.index.files().keys().map(String::as_str);
        let same = files().find(|file| key(file).as_ref() == Some(&wanted));
        let note = || self.index.find(path).map(|note| note.path.as_str());
        same.or_else(note).or_else(|| file_called(files(), path, "")).map(str::to_string)
    }

    fn is_there(&self, path: &str) -> bool {
        self.index.get(path).is_some() || self.index.files().contains_key(path)
    }

    /// A base as its text, a canvas as its cards and arrows.
    pub(crate) fn read_file(&self, path: &str, offset: usize, budget: usize) -> Answer {
        let there = match self.vault.read(path) {
            Ok(there) => there,
            Err(VaultError::NotFound) => return Err(self.no_note(path)),
            Err(error) => return Err(failed(path, &error)),
        };
        let mut above = self.waits_for_note(path).map(|line| format!("\n{line}")).unwrap_or_default();
        let drawing = if is_canvas(path) {
            let canvas = canvas::read(&there.text).map_err(|why| why.said(path))?;
            let shown = canvas::show(&canvas, &|file| self.is_there(file).then(|| file.to_string()));
            let _ = write!(above, "\n{}", shown.head);
            Some((canvas, shown))
        } else {
            None
        };
        let all = drawing.as_ref().map_or(&there.text, |(_, shown)| &shown.text);
        let room = budget.saturating_sub(text::tokens(&above) + 60).max(50);
        let part = match &drawing {
            Some((_, shown)) => shown.part(offset, room),
            None => {
                let start = text::floor(all, offset);
                start..start + text::within(&all[start..], room).len()
            }
        };
        match &drawing {
            Some((canvas, shown)) => {
                let mut drawn = self.drawn.borrow_mut();
                let known = drawn.entry(path.to_string()).or_default();
                if known.0 != there.hash {
                    *known = (there.hash.clone(), Seen::of(canvas));
                }
                known.1.add(shown, &part);
            }
            None => self.show(path, &there.hash, part.start, part.end),
        }
        let mut out = format!("{path} (version {}, changed {})", short(&there.hash), day(there.mtime));
        if part.start > 0 {
            let _ = write!(out, ", from offset {}", part.start);
        }
        if part.end < all.len() {
            let end = part.end;
            let _ = write!(out, ", cut at offset {end} of {}: call again with offset {end} for the rest", all.len());
        }
        let _ = write!(out, "{above}\n---\n{}", &all[part]);
        Ok(out)
    }

    pub(crate) fn no_note(&self, path: &str) -> String {
        format!("There is no note \"{}\" you can read. recall or list_notes finds notes.", path.trim())
    }

    /// The cards of the canvases this app suggested for `path`. Not worth failing for.
    fn cards_that_wait(&self, path: &str) -> Vec<Placed> {
        let mut found = Vec::new();
        for suggestion in self.suggested(true, Some(path)).iter().take(MOST_WAITING) {
            let Ok(text) = self.vault.suggested_text(&suggestion.id) else { continue };
            let Ok(canvas) = canvas::read(&text) else { continue };
            for card in canvas.cards {
                found.push(Placed { id: card.item.id.to_string(), kind: card.kind, area: card.area });
            }
        }
        found
    }

    /// All changes or none, as one version of the canvas. `path` ends in `.canvas`.
    pub(crate) fn edit_canvas(&self, path: &str, changes: &[Change], version: Option<&str>) -> Answer {
        let version = version.map(str::trim).filter(|version| !version.is_empty());
        let inside = self.inside(path)?;
        // With a version it was read: by its name alone, maybe.
        let there = version.and_then(|_| match self.meant(path) {
            Ok(Meant::File(there)) if is_canvas(there) => Some(there),
            _ => None,
        });
        let path = match there {
            Some(there) => self.allowed(there)?,
            None => self.spelled(&inside)?,
        };
        let remembered = self.drawn.borrow().get(&path).cloned();
        let never = Seen::default();
        // Drawn once: a second try has to be the same canvas and the same suggestion.
        let ids = Ids::drawn(changes);
        let time = self.now().with_timezone(&Zone).format("%Y-%m-%d %H:%M").to_string();
        let file = |path: &str| self.readable(path);
        let words =
            |before: &str, now: &str| comments::mended(before, now, self.me()).unwrap_or_else(|| now.to_string());
        let waits = if self.only_suggests(&path) { self.cards_that_wait(&path) } else { Vec::new() };
        let mut edited = None;
        let done = self.change(&path, |now| {
            if now.is_none() {
                if version.is_some() {
                    return Err(format!("{path} is not there any more. Leave `version` out to create it."));
                }
                self.nameable(&path)?;
            }
            let read = match (version, &remembered, now) {
                (None, ..) => Read::Not,
                (Some(version), Some((hash, seen)), _) if is_version(version, hash) => Read::Part(seen),
                // Nobody here remembers what was shown: the command line, or a program started anew.
                (Some(version), None, Some(now)) if is_version(version, &now.hash) => Read::All,
                // Another version. New cards need none, and each card that is to be changed says so.
                _ => Read::Part(&never),
            };
            let canvas = canvas::read(now.map_or("", |now| &now.text)).map_err(|why| why.said(&path))?;
            let asked =
                Asked { ids: &ids, read, file: &file, waits: &waits, words: &words, by: self.me(), time: &time };
            let made = canvas::edit(canvas, changes, &asked)?;
            Ok(edited.insert(made).text.clone())
        })?;
        let Some(edited) = edited else { return Err(changed(&path)) };
        let said = match done {
            Done::Nothing => "The canvas said so already. Nothing was saved.".into(),
            Done::Waits => {
                let has_cards = edited.made.iter().any(|[card, _]| card.is_some());
                let ids = if has_cards { " The new cards have no ids until then." } else { "" };
                format!("{}{ids}", not_saved_yet(&path))
            }
            Done::Saved(hash) => {
                let said = format!("Saved {path} (version {}). {}", short(&hash), edited.news);
                self.drawn.borrow_mut().insert(path, (hash, edited.seen));
                said.trim_end().to_string()
            }
        };
        let ignored = canvas::ignored(changes);
        Ok(if ignored.is_empty() { said } else { format!("{said} {ignored}") })
    }
}
