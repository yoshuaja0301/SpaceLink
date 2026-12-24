//! What an AI app writes into the text of a note itself, and not by `comment`: where that
//! is in a comment, it is held to what [`super::add`] and [`super::answer`] write.
//!
//! All that does no harm stays sign for sign.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use super::write::{closing, has_underline, signed, typed_line};
use super::{Seen, answer_of, comment_sign, fence_after, is_quoted, lines, may_hold, read, title_of, trim_start};
use crate::front::{trim, trim_end};
use crate::text::floor;

/// Which of the lines of `after` are not from `before`. A line that is there more often
/// than before is new in all places but as many: two of `$$` are not what one was.
fn new_lines(before: &[&str], after: &[&str]) -> Vec<bool> {
    let same = before.iter().zip(after).take_while(|(a, b)| a == b).count();
    let least = before.len().min(after.len()) - same;
    let end = before.iter().rev().zip(after.iter().rev()).take(least).take_while(|(a, b)| a == b).count();
    let mut left: HashMap<&str, usize> = HashMap::new();
    for line in &before[same..before.len() - end] {
        *left.entry(line).or_default() += 1;
    }
    let is_new = |(at, line): (usize, &&str)| {
        if at < same || at >= after.len() - end {
            return false;
        }
        let there = left.get_mut(*line).filter(|times| **times > 0);
        there.map(|times| *times -= 1).is_none()
    };
    after.iter().enumerate().map(is_new).collect()
}

/// What stands before the text of the line under this one.
fn margin(before: &str) -> String {
    let margin: String = before.chars().map(|c| if matches!(c, '>' | '\t') { c } else { ' ' }).collect();
    trim_end(&margin).to_string()
}

struct Mend<'t> {
    lines: Vec<&'t str>,
    is_new: Vec<bool>,
    /// The names and times of the entries that were there.
    known: HashSet<(String, String)>,
    me: &'t str,
    /// What becomes of a line, where that is another one; it can be more than one.
    made: HashMap<usize, Vec<String>>,
}

impl Mend<'_> {
    /// The name as it may stand there, if that is another one than was written.
    fn name(&self, name: &str, time: &str) -> Option<String> {
        if self.known.contains(&(name.to_string(), time.to_string())) {
            return None;
        }
        Some(signed(name, self.me)).filter(|signed| signed != name)
    }

    /// The lines of one comment; `starts` is where the text begins on each.
    fn comment(&mut self, span: Range<usize>, starts: &[usize]) {
        let parts = |line: usize| {
            let start = starts.get(line - span.start).copied().unwrap_or(0);
            self.lines[line].split_at(floor(self.lines[line], start))
        };
        let own: Vec<&str> = span.clone().map(|line| trim_end(parts(line).1)).collect();
        let before = |line: usize| parts(line).0;
        let last = own.iter().rposition(|line| !line.is_empty()).unwrap_or(0);
        let mut made: Vec<(usize, Vec<String>)> = Vec::new();
        // The code that is open, and whether it was begun just now.
        let (mut open, mut is_begun) = (None, false);
        for (nth, text) in own.iter().enumerate().take(last + 1) {
            let line = span.start + nth;
            let is_new = self.is_new[line];
            let margin = if nth == 0 { margin(before(line)) } else { trim_end(before(line)).to_string() };
            // What is said, without the name and the time before it.
            let entry = if nth == 0 {
                let sign = text.len() - trim_start(text).len();
                let title = sign + comment_sign(&text.as_bytes()[sign..]).unwrap_or(0);
                let (name, time) = title_of(&text[title..]);
                let sign = trim_end(&text[..title]);
                let name = self.name(&name, &time).filter(|_| is_new);
                let comma =
                    if name.as_ref().is_some_and(|name| !name.is_empty()) && !time.is_empty() { "," } else { "" };
                let title = name.map_or_else(
                    || text.to_string(),
                    |name| trim_end(&[format!("{sign} {name}{comma}").as_str(), &time].join(" ")).to_string(),
                );
                Some((title, ""))
            } else if open.is_none()
                && let Some((name, time, said)) = answer_of(text)
            {
                let title = self.name(trim(name), time).filter(|_| is_new).map_or_else(
                    || trim_end(&text[..text.len() - said.len()]).to_string(),
                    |name| if name.is_empty() { format!("**{time}:**") } else { format!("**{name}, {time}:**") },
                );
                Some((title, said))
            } else {
                None
            };
            let said = entry.as_ref().map_or(*text, |(_, said)| said);
            let was_open = open.is_some();
            open = fence_after(said, open);
            is_begun = if was_open { is_begun && open.is_some() } else { open.is_some() && is_new };
            let safe = if is_new && !was_open && open.is_none() { typed_line(said) } else { said.to_string() };
            let Some((title, _)) = entry else {
                if safe != *text {
                    made.push((line, vec![format!("{}{safe}", before(line))]));
                }
                continue;
            };
            // A line under the first words would make a heading of the name.
            let below: Vec<String> = [safe.as_str()]
                .into_iter()
                .filter(|_| nth > 0)
                .chain(own[nth + 1..].iter().copied())
                .map(str::to_string)
                .collect();
            let of_it = below.iter().take_while(|line| !line.is_empty()).count() + usize::from(nth == 0);
            let is_changed =
                (line..line + of_it.max(1)).any(|line| self.is_new.get(line).is_some_and(|is_new| *is_new));
            // And code begun behind the name is none on the page.
            let is_apart = is_changed && (has_underline(&below) || (nth > 0 && open.is_some()));
            let space = if text.len() > title.len() && text.starts_with(&title) {
                &text[title.len()..text.len() - said.len()]
            } else {
                " "
            };
            let first = if is_apart || safe.is_empty() { title } else { format!("{title}{space}{safe}") };
            if !is_apart && first == *text {
                continue;
            }
            let mut lines = vec![format!("{}{first}", before(line))];
            if is_apart {
                lines.push(margin.clone());
                lines.extend((nth > 0).then(|| format!("{margin} {safe}")));
            }
            made.push((line, lines));
        }
        if let Some(open) = open.filter(|_| is_begun) {
            let line = span.start + last;
            let close = format!("{} {}", trim_end(before(line)), closing(open));
            match made.last_mut().filter(|(at, _)| *at == line) {
                Some((_, lines)) => lines.push(close),
                None => made.push((line, vec![self.lines[line].to_string(), close])),
            }
        }
        self.made.extend(made);
    }
}

/// `after` with what is new in its comments made plain where it would not stay in its
/// place, and with a name that is not that of the app `me` marked. `None` when nothing
/// has to be changed.
pub(crate) fn mended(before: &str, after: &str, me: &str) -> Option<String> {
    if !may_hold(after) || before == after {
        return None;
    }
    let is_new = new_lines(&lines(before), &lines(after));
    // Where a comment is must be known before what is in it can be mended: half of a
    // `%%` may hide its end. The signs count for as many others, so every place stays.
    let mut plain = after.as_bytes().to_vec();
    let lines = lines(after);
    for (line, _) in lines.iter().zip(&is_new).filter(|(line, is_new)| **is_new && is_quoted(line.as_bytes())) {
        let start = line.as_ptr() as usize - after.as_ptr() as usize;
        plain[start..start + line.len()].iter_mut().filter(|c| matches!(c, b'%' | b'$' | b'<')).for_each(|c| *c = b'x');
    }
    let plain = String::from_utf8(plain).ok()?;
    let seen = Seen::of(&plain);
    let known = read(before).into_iter().flat_map(|comment| comment.entries).map(|entry| (entry.name, entry.time));
    let mut mend = Mend { lines, is_new, known: known.collect(), me, made: HashMap::new() };
    for found in &seen.scan.comments {
        let span = seen.lines.first + found.from..seen.end(found);
        mend.comment(span, &found.starts);
    }
    if mend.made.is_empty() {
        return None;
    }
    let ending = seen.ending(after);
    let mut out = String::with_capacity(after.len() + 64);
    let mut done = 0;
    for (nth, line) in mend.lines.iter().enumerate() {
        let start = line.as_ptr() as usize - after.as_ptr() as usize;
        if let Some(lines) = mend.made.get(&nth) {
            out.push_str(&after[done..start]);
            out.push_str(&lines.join(ending));
            done = start + line.len();
        }
    }
    out.push_str(&after[done..]);
    Some(out)
}
