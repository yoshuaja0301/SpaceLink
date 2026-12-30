//! What of a model's answer is let through.
//!
//! A model can write anything. So each of its sentences has to come with words
//! copied out of the passages it was given; they are looked up here, and a sentence
//! whose words are not there is not shown as an answer. `server/ask.mjs` is the
//! same in Node, and `server/testing/fixtures/ask-check.json` is what both are
//! held to.

use std::collections::{HashMap, HashSet};

use icu_normalizer::ComposingNormalizerBorrowed;
use serde::Serialize;
use serde_json::Value;

use super::ask::{LONGEST_PASSAGE, Passage, cut_to, one_line};
use crate::common::js::{is_js_whitespace, js_len, js_trim, number, parse_json};

const LONGEST_SENTENCE: usize = 1_000;
const LONGEST_MISSING: usize = 300;
/// No passage is longer, so no quote of one is.
const LONGEST_QUOTE: usize = 2 * LONGEST_PASSAGE;

/// Words that turn round what comes after them. A quote that leaves one out says
/// the opposite.
#[rustfmt::skip]
const NOTS: [&str; 39] = [
    "not", "no", "never", "without", "cannot", "nor", "neither", "nobody", "tidak", "tak", "takkan", "bukan",
    "bukanlah", "bukannya", "belum", "jangan", "tanpa", "dilarang", "nggak", "gak", "enggak", "engga", "ga", "ngga",
    "kagak", "ndak", "tdk", "blm", "jgn", "forbidden", "prohibited", "banned", "unable", "impossible", "hardly",
    "avoid", "mustahil", "hindari", "haram",
];

/// What stands before one of these holds all the same: "free of charge without a
/// card".
const ONLY_AHEAD: [&str; 4] = ["without", "tanpa", "nobody", "neither"];

fn turns_round(word: &str) -> bool {
    NOTS.contains(&word) || word.ends_with("n't")
}

/// Words that stand in every note and say nothing of what it is about.
#[rustfmt::skip]
const SMALL: [&str; 227] = [
    "a", "about", "addition", "after", "again", "ago", "all", "also", "am", "an", "and", "any", "are", "as", "at",
    "be", "been", "before", "being", "but", "by", "can", "could", "day", "days", "did", "do", "does", "each",
    "example", "first", "for", "from", "had", "has", "have", "he", "her", "here", "him", "his", "how", "i", "if", "in",
    "instance", "into", "is", "it", "its", "last", "later", "many", "may", "me", "might", "more", "most", "much",
    "must", "my", "next", "now", "of", "off", "on", "one", "only", "or", "other", "our", "out", "over", "please",
    "she", "should", "so", "some", "such", "than", "thank", "thanks", "that", "the", "their", "them", "then",
    "there", "these", "they", "this", "those", "to", "today", "tomorrow", "too", "up", "us", "very", "was",
    "we", "week", "weeks", "were", "what", "when", "where", "which", "who", "whose", "why", "will", "with", "would",
    "year", "years", "yesterday", "yet", "you", "your", "ada", "adalah", "agar", "akan", "aku", "anda", "antara",
    "apa", "apakah", "atas", "atau", "bagaimana", "bagi", "bahwa", "banyak", "begitu", "berapa", "besok", "bisa",
    "boleh", "bulan", "contohnya", "dalam", "dan", "dapat", "dari", "dengan", "depan", "di", "dia", "dulu",
    "hanya", "hari", "harus", "hingga", "ini", "itu", "jadi", "jika", "juga", "kalau", "kali", "kami", "kamu", "kapan",
    "karena", "kasih", "ke", "kemarin", "kenapa", "kita", "lagi", "lain", "lalu", "luar", "mana", "masih",
    "mengapa", "mereka", "minggu", "misalnya", "namun", "nanti", "nya", "oleh", "pada", "para", "per", "pernah",
    "pertama", "pun", "saat", "saja", "sampai", "sangat", "satu", "saya", "sebagai", "sebelum", "sedang", "sejak",
    "sekarang", "selain", "semua", "seperti", "serta", "setelah", "setiap", "siapa", "sini", "situ", "sudah", "supaya",
    "tadi", "tahun", "tapi", "telah", "tentang", "terima", "tersebut", "tetapi", "tiap", "untuk", "waktu", "ya",
    "yaitu", "yang",
];

fn is_letter(c: char) -> bool {
    c.is_alphabetic() || c.is_numeric()
}

/// Of a script that puts no blanks between words.
#[rustfmt::skip]
fn is_unspaced(c: char) -> bool {
    matches!(c,
        '\u{0e00}'..='\u{0eff}' | '\u{1000}'..='\u{109f}' | '\u{1780}'..='\u{17ff}' | '\u{3040}'..='\u{30ff}'
        | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

/// What may stand at the ends of a quote and is not part of it.
#[rustfmt::skip]
fn is_at_ends(c: char) -> bool {
    is_js_whitespace(c) || matches!(c,
        '"' | '\'' | '.' | ',' | ';' | ':' | '!' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | '-'
        | '\u{3001}' | '\u{3002}' | '\u{300c}'..='\u{3011}' | '\u{ff01}' | '\u{ff08}' | '\u{ff09}' | '\u{ff0c}'
        | '\u{ff0e}' | '\u{ff1a}' | '\u{ff1b}' | '\u{ff1f}' | '\u{060c}' | '\u{061b}' | '\u{061f}')
}

/// A text as it is compared. `out` is what is left of it, a letter each, and `at`
/// where each of them stood in `src`. `items` counts what a letter is in: a
/// paragraph, a point of a list, a row of a table. `nots` are the words that turn
/// others round, the end not included. `struck` says of each letter whether it is
/// crossed out, and has none when nothing is.
#[derive(Debug)]
pub struct Bare {
    src: Vec<char>,
    out: Vec<char>,
    at: Vec<usize>,
    items: Vec<usize>,
    nots: Vec<(usize, usize)>,
    struck: Vec<bool>,
}

/// For each place the next `]` from there on, and for each `(` the `)` that closes
/// it, both on its own line. Looked for again at every bracket, a line of brackets
/// takes minutes.
struct Closings {
    brackets: Vec<Option<usize>>,
    rounds: HashMap<usize, usize>,
}

impl Closings {
    fn of(src: &[char]) -> Closings {
        let mut rounds = HashMap::new();
        let mut open = Vec::new();
        for (at, sign) in src.iter().enumerate() {
            match sign {
                '\n' => open.clear(),
                '(' => open.push(at),
                ')' => rounds.extend(open.pop().map(|from| (from, at))),
                _ => {}
            }
        }
        let mut brackets = vec![None; src.len()];
        let mut next = None;
        for (at, sign) in src.iter().enumerate().rev() {
            match sign {
                ']' => next = Some(at),
                '\n' => next = None,
                _ => {}
            }
            brackets[at] = next;
        }
        Closings { brackets, rounds }
    }

    /// The `]` behind `from`, before `end`.
    fn bracket(&self, from: usize, end: usize) -> Option<usize> {
        self.brackets.get(from).copied().flatten().filter(|close| *close < end)
    }
}

/// Where a link's own words are, and where it ends.
struct Link {
    from: usize,
    to: usize,
    end: usize,
}

impl Bare {
    /// A text without its marks, capitals and typography: a model gives back the
    /// words, and leaves out or straightens the rest.
    pub fn of(text: &str) -> Bare {
        let src: Vec<char> = ComposingNormalizerBorrowed::new_nfc().normalize(text).chars().collect();
        let closings = Closings::of(&src);
        let mut bare =
            Bare { src, out: Vec::new(), at: Vec::new(), items: Vec::new(), nots: Vec::new(), struck: Vec::new() };
        let mut item = 0;
        let mut from = 0;
        while from < bare.src.len() {
            let end = bare.src[from..].iter().position(|c| *c == '\n').map_or(bare.src.len(), |at| from + at);
            let line = &bare.src[from..end];
            let (mark, begins) = (beginning(line), Begins::of(line));
            item += usize::from(begins != Begins::Nothing);
            bare.walk(from + mark, (end + 1).min(bare.src.len()), &closings, item);
            // A heading ends with its line.
            item += usize::from(begins == Begins::Heading);
            from = end + 1;
        }
        while bare.out.last() == Some(&' ') {
            bare.out.pop();
            bare.at.pop();
            bare.items.pop();
        }
        bare.nots = nots_in(&bare.out);
        if let Some(struck) = struck_in(&bare.src) {
            bare.struck = bare.at.iter().map(|at| struck[*at]).collect();
        }
        bare
    }

    /// The link that begins with the bracket at `open`, if one does.
    fn link_at(&self, open: usize, end: usize, closings: &Closings) -> Option<Link> {
        let src = &self.src;
        if src.get(open + 1) == Some(&'[')
            && let Some(close) = closings.bracket(open + 2, end)
            && close + 1 < end
            && src[close + 1] == ']'
        {
            let bar = src[open + 2..close].iter().position(|c| *c == '|');
            return Some(Link { from: open + 2 + bar.map_or(0, |bar| bar + 1), to: close, end: close + 2 });
        }
        let close = closings.bracket(open + 1, end)?;
        // The address of a link can have brackets of its own.
        let last = closings.rounds.get(&(close + 1)).filter(|last| **last < end)?;
        Some(Link { from: open + 1, to: close, end: last + 1 })
    }

    fn walk(&mut self, from: usize, end: usize, closings: &Closings, item: usize) {
        let is_word = |src: &[char], at: Option<usize>| at.and_then(|at| src.get(at)).is_some_and(|c| is_letter(*c));
        let mut i = from;
        while i < end {
            let sign = self.src[i];
            let next = self.src.get(i + 1).copied();
            let open = if sign == '!' && next == Some('[') { i + 1 } else { i };
            let link = if self.src[open] == '[' { self.link_at(open, end, closings) } else { None };
            if let Some(link) = link {
                self.walk(link.from, link.to, closings, item);
                i = link.end;
            } else if matches!(sign, '*' | '`') {
                i += 1;
            } else if matches!(sign, '~' | '=') && next == Some(sign) && i + 1 < end {
                i += 2;
            } else if sign == '_' && !(is_word(&self.src, i.checked_sub(1)) && is_word(&self.src, Some(i + 1))) {
                i += 1;
            } else {
                self.put(sign, i, item);
                i += 1;
            }
        }
    }

    /// Adds what a sign is compared as.
    fn put(&mut self, sign: char, at: usize, item: usize) {
        let mut push = |letter: char| {
            if letter != ' ' || self.out.last().is_some_and(|last| *last != ' ') {
                self.out.push(letter);
                self.at.push(at);
                self.items.push(item);
            }
        };
        match sign {
            '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{ab}' | '\u{bb}' | '\u{2033}' => push('"'),
            '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{2032}' | '\u{b4}' => push('\''),
            '\u{2010}'..='\u{2015}' | '\u{2212}' => push('-'),
            '\u{2026}' => "...".chars().for_each(push),
            '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'
            | '\u{2066}'..='\u{2069}'
            | '\u{61c}'
            | '\u{feff}'
            | '\u{ad}' => {}
            _ if sign == '|' || is_js_whitespace(sign) => push(' '),
            _ => sign.to_lowercase().for_each(push),
        }
    }

    /// Whether what begins at `at` still belongs to the word whose last letter is
    /// at `last`.
    fn belongs(&self, last: usize, at: usize) -> bool {
        // The bars between the cells of a row are gone from what is compared.
        self.items[last] == self.items[at]
            && !ends_clause(&self.out[last + 1..at])
            && !has_bar(&self.src[self.at[last] + 1..self.at[at]])
    }

    /// Whether a word between `from` and `at` turns round what begins at `at`: the
    /// last of them, as what ends its hold ends that of all before it.
    fn is_turned(&self, from: usize, at: usize) -> bool {
        let not = self.nots.iter().rfind(|(begins, ends)| *begins >= from && *ends <= at);
        not.is_some_and(|(_, ends)| self.belongs(ends - 1, at))
    }

    /// Whether the word right behind `end` turns round what stands before it: "The
    /// server is" of "The server is not".
    fn is_turned_behind(&self, end: usize) -> bool {
        self.nots.iter().find(|(begins, _)| *begins == end + 1).is_some_and(|(begins, ends)| {
            let word: String = self.out[*begins..*ends].iter().collect();
            !ONLY_AHEAD.contains(&word.as_str()) && self.belongs(end - 1, *begins)
        })
    }

    /// Whether a word can begin or end there.
    fn is_edge(&self, at: usize) -> bool {
        if at == 0 || at >= self.out.len() {
            return true;
        }
        let (before, after) = (self.out[at - 1], self.out[at]);
        !is_letter(before) || !is_letter(after) || is_unspaced(before) || is_unspaced(after)
    }

    /// Whether what is there says enough without what is crossed out: that does not
    /// hold any more.
    fn holds(&self, from: usize, end: usize) -> bool {
        let Some(struck) = self.struck.get(from..end).filter(|struck| struck.contains(&true)) else { return true };
        let left: Vec<char> = self.out[from..end].iter().zip(struck).filter(|(_, is)| !**is).map(|(c, _)| *c).collect();
        says_enough(trimmed(&left))
    }

    /// Where these parts stand, one behind the other in the same paragraph, point of
    /// a list or row of a table: out of two of them, any two things could be put
    /// together. Places in `src`, the end not included. `strict`: no part may have
    /// lost a "not", or be crossed out.
    fn places_of(&self, parts: &[Vec<char>], strict: bool) -> Option<Vec<(usize, usize)>> {
        let mut since = 0;
        loop {
            let mut places = Vec::with_capacity(parts.len());
            let mut from = since;
            for part in parts {
                let (behind, is_first, is_last) = (from, places.is_empty(), places.len() + 1 == parts.len());
                let is_there = |from: usize| {
                    from + part.len() <= self.out.len() && (is_first || self.items[from] == self.items[behind - 1])
                };
                let fits = |from: usize| {
                    let end = from + part.len();
                    self.out[from..end] == part[..]
                        && self.is_edge(from)
                        && self.is_edge(end)
                        && !(strict
                            && (self.is_turned(if is_first { 0 } else { behind }, from)
                                || (is_last && self.is_turned_behind(end))
                                || !self.holds(from, end)))
                };
                while is_there(from) && !fits(from) {
                    from += 1;
                }
                if !is_there(from) {
                    if is_first {
                        return None;
                    }
                    break;
                }
                places.push((self.at[from], self.at[from + part.len() - 1] + 1));
                from += part.len();
            }
            if places.len() == parts.len() {
                return Some(places);
            }
            since = from;
        }
    }

    fn line_of(&self, at: usize) -> usize {
        self.src[..at].iter().filter(|c| **c == '\n').count() + 1
    }
}

/// What begins or ends code or a crossing-out: so many of a sign, or a tag. One that
/// neither opens nor closes anything is an empty line.
struct Sign {
    at: usize,
    end: usize,
    opens: Option<Mark>,
    closes: Option<Mark>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Mark {
    Run(char, usize),
    Tag(&'static str),
}

/// The tag that begins at `at`: its end, whether it closes one, and its name. It is
/// short, or it is none.
fn tag_at(src: &[char], at: usize) -> Option<(usize, bool, &'static str)> {
    let closes = src.get(at + 1) == Some(&'/');
    let from = at + 1 + usize::from(closes);
    ["s", "del", "strike"].into_iter().find_map(|name| {
        let behind = from + name.len();
        let is_it = src.get(from..behind)?.iter().zip(name.chars()).all(|(c, letter)| c.to_ascii_lowercase() == letter);
        let end = match src.get(behind).filter(|_| is_it)? {
            '>' => behind,
            ' ' | '\t' => {
                let end = src[behind + 1..]
                    .iter()
                    .take(201)
                    .position(|c| matches!(c, '>' | '\n'))
                    .map(|at| behind + 1 + at)?;
                (src[end] == '>').then_some(end)?
            }
            _ => return None,
        };
        Some((end + 1, closes, name))
    })
}

/// From where to where they go together, each with the next that closes it and none
/// in another. Only a block of code goes on over an empty line.
fn closed_in(signs: &[Sign]) -> Vec<(usize, usize)> {
    let mut next: HashMap<Mark, usize> = HashMap::new();
    let mut closing = vec![None; signs.len()];
    for (nth, Sign { opens, closes, .. }) in signs.iter().enumerate().rev() {
        if opens.is_none() && closes.is_none() {
            next.retain(|mark, _| matches!(mark, Mark::Run(_, 3..)));
        }
        closing[nth] = opens.and_then(|mark| next.get(&mark).copied());
        if let Some(mark) = closes {
            next.insert(*mark, nth);
        }
    }
    let mut pairs = Vec::new();
    let mut nth = 0;
    while nth < signs.len() {
        if let Some(last) = closing[nth] {
            pairs.push((signs[nth].at, signs[last].end));
            nth = last;
        }
        nth += 1;
    }
    pairs
}

/// Which signs of a text are crossed out; none when nothing is.
fn struck_in(src: &[char]) -> Option<Vec<bool>> {
    let is_blank = |at: Option<usize>| at.and_then(|at| src.get(at)).is_none_or(|c| is_js_whitespace(*c));
    let (mut code, mut others): (Vec<Sign>, Vec<Sign>) = (Vec::new(), Vec::new());
    let mut at = 0;
    while at < src.len() {
        let sign = src[at];
        let run = if matches!(sign, '`' | '~') { src[at..].iter().take_while(|c| **c == sign).count() } else { 1 };
        let mut end = at + run;
        match (sign, run) {
            ('~', 1) => {}
            ('~', 2) => {
                let mark = Mark::Run(sign, run);
                let (opens, closes) = (!is_blank(Some(end)), !is_blank(at.checked_sub(1)));
                if opens || closes {
                    others.push(Sign { at, end, opens: opens.then_some(mark), closes: closes.then_some(mark) });
                }
            }
            ('`' | '~', _) => {
                let mark = Some(Mark::Run(sign, run));
                code.push(Sign { at, end, opens: mark, closes: mark });
            }
            ('<', _) => {
                if let Some((behind, closes, name)) = tag_at(src, at) {
                    let mark = Some(Mark::Tag(name));
                    end = behind;
                    others.push(Sign { at, end, opens: mark.filter(|_| !closes), closes: mark.filter(|_| closes) });
                }
            }
            ('\n', _) => {
                let next = src[end..].iter().find(|c| **c == '\n' || !is_js_whitespace(**c));
                if next == Some(&'\n') {
                    code.push(Sign { at, end, opens: None, closes: None });
                    others.push(Sign { at, end, opens: None, closes: None });
                }
            }
            _ => {}
        }
        at = end;
    }
    if !others.iter().any(|sign| sign.opens.is_some()) {
        return None;
    }
    let mut in_code = closed_in(&code).into_iter().peekable();
    others.retain(|sign| {
        while in_code.next_if(|(_, end)| *end <= sign.at).is_some() {}
        in_code.peek().is_none_or(|(from, _)| sign.at < *from)
    });
    let pairs = closed_in(&others);
    if pairs.is_empty() {
        return None;
    }
    let mut struck = vec![false; src.len()];
    for (from, end) in pairs {
        struck[from..end].fill(true);
    }
    Some(struck)
}

/// The words that turn others round.
fn nots_in(out: &[char]) -> Vec<(usize, usize)> {
    let mut nots = Vec::new();
    let mut from = 0;
    for word in out.split(|c| !(is_letter(*c) || *c == '\'')) {
        let end = from + word.len();
        let word: String = word.iter().collect();
        if turns_round(word.trim_start_matches('\'')) {
            nots.push((from, end));
        }
        from = end + 1;
    }
    nots
}

/// How many letters at the beginning of a line are marks: of a quote, and then of a
/// heading or a list, with its box.
fn beginning(line: &[char]) -> usize {
    let blanks = |from: usize| line[from..].iter().take_while(|c| matches!(c, ' ' | '\t')).count();
    let mut at = blanks(0);
    while line.get(at) == Some(&'>') {
        at += 1;
        at += blanks(at);
    }
    let run = |is: fn(&char) -> bool| line[at..].iter().take_while(|c| is(c)).count();
    let (signs, digits) = (run(|c| *c == '#'), run(char::is_ascii_digit));
    let mark = match line.get(at) {
        Some('#') if signs <= 6 => signs,
        Some('-' | '*' | '+') => 1,
        Some(_) if (1..=9).contains(&digits) && matches!(line.get(at + digits), Some('.' | ')')) => digits + 1,
        _ => return at,
    };
    let after = blanks(at + mark);
    if after == 0 {
        return at;
    }
    at += mark + after;
    if line.get(at) == Some(&'[') && line.get(at + 2) == Some(&']') && line[at + 1] != ']' {
        let after = blanks(at + 3);
        return if after > 0 { at + 3 + after } else { at };
    }
    at
}

/// Whoever writes one of these begins something the word before it says nothing
/// about. `text` is as it is compared.
#[rustfmt::skip]
fn ends_clause(text: &[char]) -> bool {
    text.iter().enumerate().any(|(at, c)| match c {
        // Not in a number.
        '.' | ',' => {
            let is_figure = |c: Option<&char>| c.is_some_and(|c| c.is_numeric());
            !is_figure(at.checked_sub(1).and_then(|at| text.get(at))) || !is_figure(text.get(at + 1))
        }
        ';' | ':' | '!' | '?' | ')' | '\u{3001}' | '\u{3002}' | '\u{ff01}' | '\u{ff09}' | '\u{ff0c}' | '\u{ff0e}'
        | '\u{ff1a}' | '\u{ff1b}' | '\u{ff1f}' | '\u{060c}' | '\u{061b}' | '\u{061f}' => true,
        ' ' => text[at..].starts_with(&[' ', '-', ' ']),
        _ => false,
    })
}

/// Whether there is a bar that is not the one of a link.
fn has_bar(text: &[char]) -> bool {
    let mut at = 0;
    while at < text.len() {
        if text[at..].starts_with(&['[', '[']) {
            let inside = text[at + 2..].iter().take_while(|c| **c != ']').count();
            if let Some(bar) = text[at + 2..at + 2 + inside].iter().rposition(|c| *c == '|') {
                at += 2 + bar + 1;
                continue;
            }
        }
        if text[at] == '|' {
            return true;
        }
        at += 1;
    }
    false
}

/// Whether a line has nothing to do with the one above it: an empty one, a heading,
/// a point of a list, a row of a table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Begins {
    Nothing,
    Anew,
    Heading,
}

impl Begins {
    fn of(line: &[char]) -> Begins {
        let line = &line[line.iter().take_while(|c| matches!(c, ' ' | '\t' | '>')).count()..];
        let run = |is: fn(&char) -> bool| line.iter().take_while(|c| is(c)).count();
        let (signs, digits) = (run(|c| *c == '#'), run(char::is_ascii_digit));
        let is_blank = |at: usize| matches!(line.get(at), Some(' ' | '\t'));
        let is_anew = match line.first() {
            None | Some('|') => true,
            Some('#') if signs <= 6 && is_blank(signs) => return Begins::Heading,
            Some('-' | '*' | '+') => is_blank(1),
            Some(_) if (1..=9).contains(&digits) => matches!(line.get(digits), Some('.' | ')')) && is_blank(digits + 1),
            _ => false,
        };
        if is_anew { Begins::Anew } else { Begins::Nothing }
    }
}

fn trimmed(letters: &[char]) -> &[char] {
    let from = letters.iter().take_while(|c| is_at_ends(**c)).count();
    let end = letters[from..].iter().rev().take_while(|c| is_at_ends(**c)).count();
    &letters[from..letters.len() - end]
}

/// Whether so few words can be told from any others.
fn says_enough(letters: &[char]) -> bool {
    let real = letters.iter().filter(|c| is_letter(**c)).count();
    if letters.iter().any(|c| is_unspaced(*c)) {
        return real >= 4;
    }
    if real < 8 && (real < 5 || !letters.contains(&' ')) {
        return false;
    }
    // "is not in" stands in every note, and would carry any sentence.
    letters.split(|c| !(is_letter(*c) || *c == '\'')).any(|word| {
        let word: String = word.iter().collect();
        let word = word.trim_start_matches('\'');
        let begins = word.split('\'').next().unwrap_or_default();
        !word.is_empty() && !turns_round(word) && !SMALL.contains(&begins)
    })
}

/// The parts of a quote between the points that stand for words left out.
fn parts_of(letters: &[char]) -> Vec<&[char]> {
    let mut parts = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < letters.len() {
        let points = letters[at..].iter().take_while(|c| **c == '.').count();
        if points >= 3 {
            parts.push(&letters[from..at]);
            from = at + points;
        }
        at += points.max(1);
    }
    parts.push(&letters[from..]);
    parts.into_iter().map(trimmed).filter(|part| !part.is_empty()).collect()
}

/// A quote that was found. `cut`: it is there, but only where it has lost a "not" or is crossed out.
/// `parts` are the letters of the text itself, and `line` and `to` its lines from 1.
#[derive(Debug, PartialEq, Eq)]
pub struct Found {
    pub cut: bool,
    pub parts: Vec<String>,
    pub line: usize,
    pub to: usize,
}

/// A quote, in the ways it can be meant: as it is, or in parts with words left out
/// between them.
#[derive(Debug)]
pub struct Quoted(Vec<Vec<Vec<char>>>);

impl Quoted {
    pub fn of(quote: &str) -> Quoted {
        if js_len(quote) > 2 * LONGEST_QUOTE {
            return Quoted(Vec::new());
        }
        let quote = Bare::of(quote).out;
        let fits = |parts: &Vec<&[char]>| (1..=3).contains(&parts.len()) && parts.iter().all(|part| says_enough(part));
        let ways = [vec![trimmed(&quote)], parts_of(&quote)].into_iter().filter(fits);
        Quoted(ways.map(|parts| parts.into_iter().map(<[char]>::to_vec).collect()).collect())
    }
}

/// Looks a quote up.
pub fn find(text: &Bare, quote: &Quoted) -> Option<Found> {
    for strict in [true, false] {
        for parts in &quote.0 {
            let Some(places) = text.places_of(parts, strict) else { continue };
            return Some(Found {
                cut: !strict,
                parts: places.iter().map(|(from, to)| text.src[*from..*to].iter().collect()).collect(),
                line: text.line_of(places[0].0),
                to: text.line_of(places[places.len() - 1].1 - 1),
            });
        }
    }
    None
}

/* ------------------------------------------------------------ numbers */

/// Words that are a number: in a source they count as one.
#[rustfmt::skip]
const COUNTED: [(&str, u32); 65] = [
    ("one", 1), ("two", 2), ("three", 3), ("four", 4), ("five", 5), ("six", 6), ("seven", 7), ("eight", 8),
    ("nine", 9), ("ten", 10), ("eleven", 11), ("twelve", 12),
    ("satu", 1), ("dua", 2), ("tiga", 3), ("empat", 4), ("lima", 5), ("enam", 6), ("tujuh", 7), ("delapan", 8),
    ("sembilan", 9), ("sepuluh", 10), ("sebelas", 11), ("dua belas", 12),
    ("sehari", 1), ("seminggu", 1), ("sebulan", 1), ("setahun", 1),
    ("january", 1), ("february", 2), ("march", 3), ("april", 4), ("may", 5), ("june", 6), ("july", 7),
    ("august", 8), ("september", 9), ("october", 10), ("november", 11), ("december", 12),
    ("januari", 1), ("februari", 2), ("maret", 3), ("mei", 5), ("juni", 6), ("juli", 7), ("agustus", 8),
    ("oktober", 10), ("desember", 12),
    ("jan", 1), ("feb", 2), ("mar", 3), ("apr", 4), ("jun", 6), ("jul", 7), ("aug", 8), ("agu", 8), ("agt", 8),
    ("sep", 9), ("sept", 9), ("oct", 10), ("okt", 10), ("nov", 11), ("dec", 12), ("des", 12),
];

/// Beside no figure these are something else than a month: "may", "to mar".
const ALSO_WORDS: [&str; 2] = ["may", "mar"];

/// The months whose names are no other word: looked for in a sentence wherever they
/// stand.
#[rustfmt::skip]
const MONTHS: [&str; 19] = [
    "january", "february", "april", "june", "july", "august", "september", "october", "november", "december",
    "januari", "februari", "maret", "mei", "juni", "juli", "agustus", "oktober", "desember",
];

/// These are, so they are looked at only beside a figure.
#[rustfmt::skip]
const SHORT_MONTHS: [&str; 18] = [
    "may", "march", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "agu", "agt", "sep", "sept", "oct", "okt",
    "nov", "dec", "des",
];

fn counted(word: &str) -> Option<String> {
    COUNTED.iter().find(|(name, _)| *name == word).map(|(_, number)| number.to_string())
}

/// The figures of other scripts as everywhere, letter for letter.
fn plain_figures(text: &[char]) -> Vec<char> {
    let figure = |c: char| {
        // The nine others follow the first one.
        let nought = [0x660, 0x6f0, 0x966, 0xff10].into_iter().find(|nought| (0..10).contains(&(c as i64 - nought)));
        nought.and_then(|nought| char::from_digit((c as i64 - nought) as u32, 10)).unwrap_or(c)
    };
    let mut plain: Vec<char> = text.iter().map(|c| figure(*c)).collect();
    for at in 1..plain.len().saturating_sub(1) {
        let mark = match plain[at] {
            '\u{66b}' => ',',
            '\u{66c}' => '.',
            _ => continue,
        };
        if plain[at - 1].is_ascii_digit() && plain[at + 1].is_ascii_digit() {
            plain[at] = mark;
        }
    }
    plain
}

/// The words and the numbers in a text: where each begins, and as it is written.
fn words_in(text: &[char]) -> Vec<(usize, String)> {
    let is_figure = |at: usize| text.get(at).is_some_and(char::is_ascii_digit);
    let is_word = |at: usize| text.get(at).is_some_and(|c| c.is_alphabetic());
    let mut found = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let from = at;
        while is_word(at) {
            at += 1;
        }
        while at == from && is_figure(at) {
            while is_figure(at) || (matches!(text.get(at), Some('.' | ',')) && is_figure(at + 1)) {
                at += 1;
            }
        }
        if at > from {
            found.push((from, text[from..at].iter().collect()));
        } else {
            at += 1;
        }
    }
    found
}

fn is_number(word: &str) -> bool {
    word.starts_with(|c: char| c.is_ascii_digit())
}

/// Whether the word before or behind it is written in figures.
fn is_by_figure(words: &[(usize, String)], at: usize) -> bool {
    [at.checked_sub(1), Some(at + 1)]
        .into_iter()
        .flatten()
        .any(|at| words.get(at).is_some_and(|(_, word)| is_number(word)))
}

fn without_noughts(figures: &str) -> &str {
    let rest = figures.trim_start_matches('0');
    if rest.starts_with(|c: char| c.is_ascii_digit()) {
        rest
    } else {
        // The last nought stays.
        &figures[(figures.len() - rest.len()).saturating_sub(1)..]
    }
}

/// With a point before its parts of a whole, and none that say nothing.
fn decimal(number: &str) -> String {
    let number = number.replacen(',', ".", 1);
    let number = number.trim_end_matches('0');
    without_noughts(number.strip_suffix('.').unwrap_or(number)).to_string()
}

/// What a number says, however it is written: a comma and a point may stand for
/// each other. `parts` is what it says as a time or a day.
struct Said {
    is: String,
    parts: Vec<String>,
    is_day: bool,
}

fn number_in(written: &str) -> Said {
    let groups: Vec<&str> = written.split(['.', ',']).collect();
    let marks: Vec<char> = written.chars().filter(|c| matches!(c, '.' | ',')).collect();
    let said = |is: String| Said { is, parts: Vec::new(), is_day: false };
    // Thousands, and behind another mark the parts of a whole.
    let begins = groups[0].len() <= 3 && !groups[0].starts_with('0');
    let thousands = |upto: usize| {
        begins
            && upto > 1
            && groups[1..upto].iter().all(|group| group.len() == 3)
            && marks[..upto - 1].iter().all(|mark| *mark == marks[0])
    };
    let last = groups.len() - 1;
    if thousands(groups.len()) {
        return said(groups.concat());
    }
    if last > 0 && thousands(last) && marks[last - 1] != marks[0] {
        return said(decimal(&format!("{}.{}", groups[..last].concat(), groups[last])));
    }
    let parts: Vec<String> = groups.iter().map(|group| without_noughts(group).to_string()).collect();
    let is_short = |group: &str| (1..=2).contains(&group.len());
    let by_points = marks.iter().all(|mark| *mark == '.');
    match parts.len() {
        1 => said(parts[0].clone()),
        2 => {
            let is_below = |part: &str, most: u32| part.parse::<u32>().is_ok_and(|number| number < most);
            let is_time = by_points
                && is_short(groups[0])
                && groups[1].len() == 2
                && is_below(&parts[0], 25)
                && is_below(&parts[1], 60);
            Said { is: decimal(written), parts: if is_time { parts } else { Vec::new() }, is_day: false }
        }
        _ => {
            let is_day =
                parts.len() == 3 && by_points && is_short(groups[0]) && is_short(groups[1]) && groups[2].len() == 4;
            Said { is: parts.join("."), parts: if is_day { parts } else { Vec::new() }, is_day }
        }
    }
}

/// `9:05` in a text, as the numbers they are written with otherwise.
fn times_in(text: &[char]) -> Vec<String> {
    let is_figure = |at: Option<usize>| at.and_then(|at| text.get(at)).is_some_and(char::is_ascii_digit);
    let mut times = Vec::new();
    // The minutes of one are not the hours of the next.
    let mut behind = 0;
    for at in (0..text.len()).filter(|at| text[*at] == ':') {
        let hours = (1..=2).take_while(|back| is_figure(at.checked_sub(*back))).count();
        let is_time = hours > 0
            && at - hours >= behind
            && !is_figure(at.checked_sub(hours + 1))
            && is_figure(Some(at + 1))
            && is_figure(Some(at + 2))
            && !is_figure(Some(at + 3));
        if is_time {
            behind = at + 3;
            let written = |from: usize, to: usize| text[from..to].iter().collect::<String>();
            times.push(decimal(&format!("{}.{}", written(at - hours, at), written(at + 1, behind))));
        }
    }
    times
}

/// The numbers and the months of a sentence that its sources do not have, as they
/// are written in it, each once.
pub fn missing_numbers<'a>(sentence: &str, sources: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let letters = |text: &str| nfc.normalize(text).chars().collect::<Vec<char>>();
    let sentence = letters(sentence);
    let words = words_in(&plain_figures(&sentence));
    let mut asked: Vec<(usize, &str, Said)> = Vec::new();
    for (at, (from, written)) in words.iter().enumerate() {
        let word = written.to_lowercase();
        let is_month =
            MONTHS.contains(&word.as_str()) || (SHORT_MONTHS.contains(&word.as_str()) && is_by_figure(&words, at));
        if is_number(written) {
            asked.push((*from, written, number_in(written)));
        } else if let Some(is) = counted(&word).filter(|_| is_month) {
            asked.push((*from, written, Said { is, parts: Vec::new(), is_day: false }));
        }
    }
    if asked.is_empty() {
        return Vec::new();
    }
    let mut there: HashSet<String> = HashSet::new();
    for source in sources {
        let text = plain_figures(&letters(source));
        there.extend(times_in(&text));
        let text: Vec<char> = text.iter().collect::<String>().to_lowercase().chars().collect();
        let words = words_in(&text);
        for (at, (_, word)) in words.iter().enumerate() {
            if is_number(word) {
                let Said { is, parts, .. } = number_in(word);
                there.insert(is);
                there.extend(parts);
            } else if !ALSO_WORDS.contains(&word.as_str()) || is_by_figure(&words, at) {
                there.extend(counted(word));
                there.extend(words.get(at + 1).and_then(|(_, next)| counted(&format!("{word} {next}"))));
            }
        }
    }
    let mut missing: Vec<String> = Vec::new();
    for (from, written, Said { is, parts, is_day }) in asked {
        if there.contains(&is) || (is_day && parts.iter().all(|part| there.contains(part))) {
            continue;
        }
        let as_written: String = sentence[from..from + written.chars().count()].iter().collect();
        if !missing.contains(&as_written) {
            missing.push(as_written);
        }
    }
    missing
}

/* ------------------------------------------------------------ a sentence */

/// A point behind one of these ends no sentence: a name comes.
#[rustfmt::skip]
const BEFORE_NAMES: [&str; 35] = [
    "rp", "dr", "drs", "mr", "mrs", "ms", "prof", "ir", "hj", "sdr", "sdri", "bpk", "yth", "ny", "tn", "kh", "ust",
    "st", "mt", "jl", "jln", "gg", "kec", "kab", "kel", "prov", "tgl", "tel", "telp", "ca", "vs", "approx", "co", "pt",
    "cv",
];
/// Nor behind one of these, or a short name of a month, unless a word with a capital
/// comes: a number does, or the end of a list of things.
#[rustfmt::skip]
const BEFORE_NUMBERS: [&str; 22] = [
    "no", "nr", "hal", "hlm", "pp", "kav", "blok", "hp", "maks", "min", "max", "vol", "fig", "etc", "dll", "dst",
    "dkk", "dsb", "inc", "ltd", "corp", "tbk",
];

/// The letters behind the last of those that `is` holds for.
fn behind_last(text: &[char], is: impl Fn(char) -> bool) -> &[char] {
    &text[text.iter().rposition(|c| is(*c)).map_or(0, |at| at + 1)..]
}

/// Whether it is more than a word, as a yes or a no before a sentence is.
fn is_said(text: &[char]) -> bool {
    js_trim(&text.iter().collect::<String>()).contains(' ') || (text.iter().any(|c| is_unspaced(*c)) && text.len() > 4)
}

/// The lines of a text that say something, each as one of `one_line`.
fn in_lines(text: &str) -> String {
    let lines = text.split(['\n', '\r', '\u{2028}', '\u{2029}']).map(one_line);
    lines.filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

/// A letter by itself, or letters with points: `J`, `p.m`, `S.Kom`.
fn is_lettered(word: &[char]) -> bool {
    let is_short = |part: &[char], most| (1..=most).contains(&part.len()) && part.iter().all(|c| c.is_alphabetic());
    let parts: Vec<&[char]> = word.split(|c| *c == '.').collect();
    let first = if parts.len() == 1 { 1 } else { 2 };
    is_short(parts[0], first) && parts[1..].iter().all(|part| is_short(part, 4))
}

/// Whether the point behind `said` ends no sentence. `next`: from the next letter on.
fn is_shortened(said: &[char], next: &[char]) -> bool {
    let is_outside =
        |c| is_js_whitespace(c) || matches!(c, '(' | '"' | '\'' | '\u{201c}' | '\u{2018}' | '[' | '*' | '_');
    let word = behind_last(said, is_outside);
    let written: String = word.iter().collect();
    let small = written.to_lowercase();
    if is_lettered(word) || BEFORE_NAMES.contains(&small.as_str()) || written == "No" {
        return true;
    }
    // The number of a list.
    let before = &said[..said.len() - behind_last(said, |c| !c.is_ascii_digit()).len()];
    if before.len() < said.len() && (before.is_empty() || matches!(before, [.., ':' | ';' | ',', ' '])) {
        return true;
    }
    let is_short_month = SHORT_MONTHS.contains(&small.as_str()) && !matches!(small.as_str(), "may" | "march");
    if is_short_month || BEFORE_NUMBERS.contains(&small.as_str()) {
        return !matches!(next, [first, second, ..] if first.is_uppercase() && second.is_lowercase());
    }
    let is_long = word.len() >= 5 && word[word.len() - 5..].iter().all(|c| c.is_lowercase());
    next.first().is_some_and(|c| c.is_lowercase()) && !is_long
}

/// Whether a line begins with the sign of a point of a list.
fn is_listed(line: &[char]) -> bool {
    let sign = line.iter().position(|c| *c == ' ').map_or(line, |at| &line[..at]);
    match sign {
        _ if sign.len() == line.len() => false,
        ['-' | '*' | '+' | '\u{2022}' | '\u{2013}' | '\u{2014}'] => true,
        [name @ .., '.' | ')'] => {
            !name.is_empty() && (name.iter().all(char::is_ascii_digit) || matches!(name, [one] if one.is_alphabetic()))
        }
        _ => false,
    }
}

/// The sentences of a text, each on one line. A single word before one is a part of it.
fn sentences_of(text: &str) -> Vec<String> {
    // What stands together, though it may have been broken into lines.
    let mut parts: Vec<Vec<char>> = Vec::new();
    for line in in_lines(text).split('\n') {
        let line: Vec<char> = line.chars().collect();
        let is_small = line.iter().find(|c| is_letter(**c)).is_none_or(|c| c.is_lowercase());
        let goes_on = |before: &Vec<char>| {
            let end = before.iter().rposition(|c| !matches!(c, '*' | '_')).map(|at| before[at]);
            matches!(end, Some(':' | ',' | ';')) || !is_said(before) || (is_small && !is_listed(&line))
        };
        match parts.last_mut().filter(|before| goes_on(before)) {
            Some(before) => before.extend([' '].iter().chain(&line)),
            None => parts.push(line),
        }
    }
    parts.iter().flat_map(|part| sentences_in(part)).collect()
}

/// Those of a text on one line.
fn sentences_in(text: &[char]) -> Vec<String> {
    let run = |from: usize, is: fn(char) -> bool| text[from..].iter().take_while(|c| is(**c)).count();
    let joined = |letters: &[char]| js_trim(&letters.iter().collect::<String>()).to_string();
    let mut sentences = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < text.len() {
        let marks = run(at, |c| matches!(c, '.' | '!' | '?' | '\u{61f}' | '\u{964}'));
        let closers = |c| matches!(c, '"' | '\'' | '\u{201d}' | '\u{2019}' | ')' | ']' | '*' | '_');
        let closed = at + marks + run(at + marks, closers);
        let wide = run(at, |c| matches!(c, '\u{3002}' | '\u{ff01}' | '\u{ff1f}'));
        let end = if marks > 0 && text.get(closed) == Some(&' ') {
            closed + 1
        } else if wide > 0 {
            at + wide + run(at + wide, |c| matches!(c, '\u{300d}' | '\u{300f}' | '\u{ff09}'))
        } else {
            at += marks.max(1);
            continue;
        };
        let said = &text[from..at];
        let next = &text[text[end..].iter().position(|c| is_letter(*c)).map_or(text.len(), |to| end + to)..];
        let is_small = next.first().is_some_and(|c| c.is_lowercase());
        let is_point = text[at..end] == ['.', ' '];
        let is_within = (is_small && !is_point) || (text[at] == '.' && is_shortened(said, next));
        if !next.is_empty() && is_said(said) && !is_within {
            sentences.push(joined(&text[from..end]));
            from = end;
        }
        at = end;
    }
    sentences.push(joined(&text[from..]));
    sentences
}

/// A place in a note: `quote` in its own letters, `line` and `to` its lines from 1.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Source {
    pub passage: usize,
    pub line: usize,
    pub to: usize,
    pub quote: String,
}

/// Why a sentence was not let through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LeftOut {
    /// It lost a "not", or is crossed out in the note.
    Cut,
    /// Its words are nowhere.
    Quote,
    /// It gave none.
    None,
}

/// What becomes of a sentence.
#[derive(Debug, PartialEq, Eq)]
pub enum Judged {
    Passed { text: String, sources: Vec<Source>, numbers: Vec<String> },
    Left { text: String, why: LeftOut },
}

/// Who decides that, for the passages that were sent.
pub struct Judge {
    passages: Vec<(Passage, Bare)>,
}

impl Judge {
    pub fn new(passages: Vec<Passage>) -> Judge {
        let passages = passages.into_iter().map(|passage| {
            let bare = Bare::of(&passage.text);
            (passage, bare)
        });
        Judge { passages: passages.collect() }
    }

    /// Nothing for what is no sentence, and more than one when it holds more than its
    /// sources can carry.
    pub fn judge(&self, sentence: &Value) -> Vec<Judged> {
        let lines = in_lines(sentence.get("text").and_then(Value::as_str).unwrap_or_default());
        let lines = cut_to(&lines, LONGEST_SENTENCE);
        if lines.is_empty() {
            return Vec::new();
        }
        let mut sources: Vec<Source> = Vec::new();
        let mut why = LeftOut::None;
        for source in sentence.get("sources").and_then(Value::as_array).into_iter().flatten() {
            let Some(quote) = source.get("quote").and_then(Value::as_str) else { continue };
            if js_trim(quote).is_empty() {
                continue;
            }
            // The number may be wrong; the words may not.
            let named = source.get("passage").and_then(Value::as_number).map(number);
            let is_named = |passage: &Passage| named == Some(passage.number as f64);
            let first = self.passages.iter().filter(|(passage, _)| is_named(passage));
            let others = self.passages.iter().filter(|(passage, _)| !is_named(passage));
            let quote = Quoted::of(quote);
            let mut is_cut = false;
            let good = first.chain(others).find_map(|(passage, bare)| {
                let found = find(bare, &quote)?;
                is_cut |= found.cut;
                (!found.cut).then_some((passage, found))
            });
            let Some((passage, found)) = good else {
                if is_cut {
                    why = LeftOut::Cut;
                } else if why == LeftOut::None {
                    why = LeftOut::Quote;
                }
                continue;
            };
            let (line, to) = (passage.from + found.line - 1, passage.from + found.to - 1);
            let one = Source { passage: passage.number, line, to, quote: found.parts.join(" \u{2026} ") };
            if !sources.contains(&one) {
                sources.push(one);
            }
        }
        if sources.is_empty() {
            return vec![Judged::Left { text: one_line(lines), why }];
        }
        // One quote carries one sentence, and not all that a model puts behind it.
        let mut carried = sentences_of(lines);
        let rest = carried.split_off(sources.len().min(carried.len())).join(" ");
        let text = carried.join(" ");
        let behind = self.passages.iter().map(|(passage, _)| passage);
        let behind = behind.filter(|passage| sources.iter().any(|source| source.passage == passage.number));
        let said = behind.flat_map(|passage| {
            let headings = passage.headings.iter().map(String::as_str);
            [passage.path.as_str(), &passage.text].into_iter().chain(headings).chain(passage.date.as_deref())
        });
        let numbers = missing_numbers(&text, said);
        let passed = Judged::Passed { text, sources, numbers };
        let left = (!rest.is_empty()).then_some(Judged::Left { text: rest, why });
        [passed].into_iter().chain(left).collect()
    }
}

/* ------------------------------------------------------------ the answer as it comes */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum At {
    #[default]
    Before,
    In,
    After,
}

/// The key of the list the sentences are in.
const SENTENCES: &str = "sentences";

/// Reads an answer while it is still being written, so a sentence can be shown as
/// soon as it is whole.
#[derive(Debug, Default)]
pub struct Scanner {
    at: At,
    /// How many brackets are open around here.
    open: usize,
    in_text: bool,
    escaped: bool,
    /// The last text of the outermost object: before a colon it is a key. Longer
    /// ones than any key asked for are of no use.
    word: Vec<u8>,
    is_sentences: bool,
    /// Whether what is open is the list of sentences.
    in_list: bool,
    /// All of the answer.
    whole: String,
    /// Where in it the sentence begins that is being written.
    sentence: Option<usize>,
}

/// What the whole of an answer says beside its sentences.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Claims {
    pub found: Option<String>,
    pub missing: Option<String>,
}

impl Scanner {
    /// Takes the next piece, and gives the sentences that ended in it.
    pub fn push(&mut self, text: &str) -> Vec<Value> {
        let mut ended = Vec::new();
        let begins = if self.at == At::Before { text.find('{') } else { Some(0) };
        let Some(from) = begins.filter(|_| self.at != At::After) else { return ended };
        let piece = &text[from..];
        // Where in the whole this piece begins.
        let base = self.whole.len();
        let mut end = piece.len();
        // Every sign with a meaning is one byte, which no other letter has in it.
        for (i, sign) in piece.bytes().enumerate() {
            if self.in_text {
                match sign {
                    _ if self.escaped => self.escaped = false,
                    b'\\' => self.escaped = true,
                    b'"' => self.in_text = false,
                    _ if self.open == 1 && self.word.len() <= SENTENCES.len() => self.word.push(sign),
                    _ => {}
                }
                continue;
            }
            match sign {
                b'"' => {
                    self.in_text = true;
                    if self.open == 1 {
                        self.word.clear();
                    }
                }
                b':' if self.open == 1 => self.is_sentences = self.word == SENTENCES.as_bytes(),
                b'{' | b'[' => {
                    self.at = At::In;
                    if self.open == 1 {
                        self.in_list = sign == b'[' && self.is_sentences;
                    }
                    if sign == b'{' && self.in_list && self.open == 2 {
                        self.sentence = Some(base + i);
                    }
                    self.open += 1;
                }
                b'}' | b']' => {
                    self.open -= 1;
                    if self.open == 2
                        && let Some(since) = self.sentence.take()
                    {
                        // The part of it that came before, and what has just come.
                        let before = self.whole.get(since..).unwrap_or_default();
                        let now = &piece[since.saturating_sub(base)..=i];
                        ended.extend(parse_json(&format!("{before}{now}")).ok());
                    }
                    if self.open == 0 {
                        self.at = At::After;
                        end = i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        self.whole.push_str(&piece[..end]);
        ended
    }

    /// `None`: it is no answer in the form that was asked for.
    pub fn end(&self) -> Option<Claims> {
        let answer = if self.at == At::After { parse_json(&self.whole).ok()? } else { return None };
        answer.get("sentences")?.as_array()?;
        let text = |name| answer.get(name).and_then(Value::as_str).map(str::to_string);
        Some(Claims { found: text("found"), missing: text("missing") })
    }
}

/// Whether a number is a day, one with its thousands apart, or one year and the next.
fn is_day_or_amount(written: &str) -> bool {
    let groups: Vec<&str> = written.split(['.', ',', '/', '-']).collect();
    let marks: Vec<char> = written.chars().filter(|c| !c.is_ascii_digit()).collect();
    let lengths: Vec<usize> = groups.iter().map(|group| group.len()).collect();
    let Some(mark) = marks.first().copied().filter(|mark| marks.iter().all(|other| other == mark)) else {
        return false;
    };
    let is_year = |group: &&str| group.len() == 4 && (group.starts_with("19") || group.starts_with("20"));
    match lengths[..] {
        [4, 2, 2] if mark == '-' => true,
        [1..=2, 1..=2, 4] if mark != ',' => true,
        [1..=3, ref others @ ..] if matches!(mark, '.' | ',') => {
            !written.starts_with('0') && others.iter().all(|one| *one == 3)
        }
        [4, 4] => matches!(mark, '/' | '-') && groups.iter().all(is_year),
        _ => false,
    }
}

/// A text with an `x` for each of these.
fn without_amounts(text: &[char]) -> Vec<char> {
    let mut rest = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let is_part = |c: &&char| c.is_ascii_digit() || matches!(c, '.' | ',' | '/' | '-');
        let run = &text[at..at + text[at..].iter().take_while(is_part).count()];
        let last = run.iter().rposition(char::is_ascii_digit).filter(|_| text[at].is_ascii_digit());
        let written = &text[at..=at + last.unwrap_or(0)];
        if is_day_or_amount(&written.iter().collect::<String>()) {
            rest.push('x');
        } else {
            rest.extend(written);
        }
        at += written.len();
    }
    rest
}

/// Whether a text has something to go to or to call: an address, one of mail, the
/// number of a telephone.
fn leads_away(text: &str) -> bool {
    let text = without_amounts(&plain_figures(&text.chars().collect::<Vec<char>>()));
    let is_address =
        |four: &[char]| is_letter(four[0]) && four[1] == '.' && four[2..].iter().all(|c| c.is_alphabetic());
    if text.contains(&'@') || text.windows(3).any(|three| three == [':', '/', '/']) || text.windows(4).any(is_address) {
        return true;
    }
    let mut figures = 0;
    text.iter().any(|c| {
        figures = match c {
            '0'..='9' => figures + 1,
            '(' | ')' | '.' | '/' | '-' => figures,
            _ if is_js_whitespace(*c) => figures,
            _ => 0,
        };
        figures == 7
    })
}

/// What a model says is missing. No quote stands behind it, and a note can put words
/// into it: more than a sentence, or one that leads somewhere, is not what was asked
/// for.
fn missing_of(said: &str) -> String {
    let lines = in_lines(said);
    let lines = cut_to(&lines, LONGEST_MISSING);
    let missing = one_line(lines);
    if sentences_of(lines).len() > 1 || leads_away(&missing) { String::new() } else { missing }
}

/// What the app is told at the end. `unmatched`: the model did answer, and the quotes
/// of all its sentences failed. That is not the same as notes that do not say.
#[derive(Debug, Serialize)]
pub struct Ending {
    found: &'static str,
    missing: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unmatched: bool,
}

/// What passed counts, and not what the model claims: `passed` is how many sentences
/// did, and `left` how many did not. Of a whole answer nothing is missing, whatever
/// it says about that.
pub fn ending(claims: &Claims, passed: usize, left: usize) -> Ending {
    let found = claims.found.as_deref();
    if passed == 0 && left > 0 && found != Some("no") {
        return Ending { found: "no", missing: String::new(), unmatched: true };
    }
    if passed > 0 && !matches!(found, Some("no" | "partly")) {
        return Ending { found: "yes", missing: String::new(), unmatched: false };
    }
    let missing = missing_of(claims.missing.as_deref().unwrap_or_default());
    Ending { found: if passed == 0 { "no" } else { "partly" }, missing, unmatched: false }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cases() -> Value {
        parse_json(include_str!("../../../../server/testing/fixtures/ask-check.json")).unwrap()
    }

    fn of<'a>(cases: &'a Value, name: &str) -> impl Iterator<Item = (&'a Value, String)> {
        let list = cases[name].as_array().unwrap();
        assert!(!list.is_empty(), "no cases for {name}");
        list.iter().map(move |case| (case, format!("{name}: {}", case["about"])))
    }

    fn text(value: &Value) -> &str {
        value.as_str().unwrap()
    }

    fn texts(list: &Value) -> Vec<&str> {
        list.as_array().unwrap().iter().map(text).collect()
    }

    /// As the cases have it.
    fn told(judged: Vec<Judged>) -> Value {
        let told = judged.into_iter().map(|one| match one {
            Judged::Passed { text, sources, numbers } => json!({"text": text, "sources": sources, "numbers": numbers}),
            Judged::Left { text, why } => json!({"left": text, "why": why}),
        });
        told.collect()
    }

    #[test]
    fn a_text_is_compared_without_its_marks() {
        for (case, about) in of(&cases(), "bare") {
            assert_eq!(Bare::of(text(&case["text"])).out.iter().collect::<String>(), text(&case["is"]), "{about}");
        }
    }

    #[test]
    fn a_quote_is_found_in_its_own_letters_or_not_at_all() {
        for (case, about) in of(&cases(), "quotes") {
            let found =
                find(&Bare::of(text(&case["passage"])), &Quoted::of(text(&case["quote"]))).filter(|found| !found.cut);
            assert_eq!(json!(found.as_ref().map(|found| &found.parts)), case["stands"], "{about}");
            if let Some(found) = found {
                assert_eq!((json!(found.line), json!(found.to)), (case["line"].clone(), case["to"].clone()), "{about}");
            }
        }
        // No longer than two passages, however it is written.
        let long = "a word ".repeat(LONGEST_QUOTE / 7 * 2);
        assert!(find(&Bare::of(&long), &Quoted::of(&long)).is_some());
        assert_eq!(find(&Bare::of(&long), &Quoted::of(&format!("{long}{long}"))), None);
    }

    #[test]
    fn a_quote_that_lost_a_not_is_told_from_one_that_did_not() {
        for (case, about) in of(&cases(), "cut") {
            let found = find(&Bare::of(text(&case["passage"])), &Quoted::of(text(&case["quote"])));
            assert_eq!(found.map(|found| json!(found.cut)), Some(case["cut"].clone()), "{about}");
        }
        for word in texts(&cases()["words"]["nots"]) {
            let found = find(&Bare::of(&format!("This is {word} the way to do it.")), &Quoted::of("the way to do it"));
            assert_eq!(found.map(|found| found.cut), Some(true), "{word}");
        }
    }

    #[test]
    fn a_number_that_no_source_has_is_told() {
        for (case, about) in of(&cases(), "numbers") {
            let missing = missing_numbers(text(&case["text"]), texts(&case["sources"]));
            assert_eq!(json!(missing), case["numbers"], "{about}");
        }
        let words = &cases()["words"];
        for (word, number) in ["numbers", "months"].into_iter().flat_map(|name| words[name].as_object().unwrap()) {
            let source = format!("{word} 99");
            assert_eq!(missing_numbers(&format!("It is {number}."), [source.as_str()]), Vec::<String>::new(), "{word}");
            assert_eq!(missing_numbers("It is 77.", [word.as_str()]), ["77"], "{word}");
        }
        // The minutes of one time are not the hours of the next.
        assert_eq!(missing_numbers("At 20.30.", ["10:20:30"]), ["20.30"]);
    }

    fn judge(cases: &Value) -> Judge {
        let notes = cases["notes"].as_array().unwrap().iter().zip(1..).map(|(note, number)| Passage {
            number,
            path: text(&note["path"]).to_string(),
            headings: texts(&note["headings"]).into_iter().map(str::to_string).collect(),
            date: note["date"].as_str().map(str::to_string),
            text: text(&note["text"]).to_string(),
            from: note["from"].as_u64().unwrap() as usize,
        });
        Judge::new(notes.collect())
    }

    #[test]
    fn each_sentence_passes_with_its_sources_or_is_left_out_with_a_reason() {
        let cases = cases();
        let judge = judge(&cases);
        for (case, about) in of(&cases, "sentences") {
            assert_eq!(told(judge.judge(&case["sentence"])), case["gives"], "{about}");
        }
    }

    #[test]
    fn a_text_has_as_many_sentences_as_it_has() {
        for (case, about) in of(&cases(), "split") {
            assert_eq!(json!(sentences_of(text(&case["text"]))), case["sentences"], "{about}");
        }
    }

    #[test]
    fn it_is_done_in_no_time_whatever_a_model_or_a_note_says() {
        let odd = [
            "[",
            "[a](",
            "[[",
            "[[a|",
            "[a",
            "(",
            "*",
            "...",
            "n't ",
            "not ",
            "a ",
            "a. ",
            "kasir ... ",
            "_",
            "~~",
            "~~a",
            "~~a ",
            "`~",
            "<s>",
            "<s a",
            "</s>",
            "`~~a\n\n",
            "~~~\n",
        ];
        let passages = odd.iter().cycle().take(24).zip(1..).map(|(one, number)| Passage {
            number,
            path: "A.md".to_string(),
            headings: Vec::new(),
            date: None,
            text: one.repeat(4_000).chars().take(4_000).collect(),
            from: 1,
        });
        let judge = Judge::new(passages.collect());
        for one in odd {
            let quote: String = one.repeat(20_000).chars().take(15_000).collect();
            let began = std::time::Instant::now();
            judge.judge(&json!({"text": one.repeat(1_000), "sources": [{"passage": 1, "quote": quote}]}));
            assert!(began.elapsed().as_secs() < 3, "{one}: {:?}", began.elapsed());
        }
    }

    /// What a scanner makes of an answer that came in these pieces.
    fn scanned<'a>(pieces: impl IntoIterator<Item = &'a str>) -> Value {
        let mut scanner = Scanner::default();
        let sentences: Vec<Value> = pieces.into_iter().flat_map(|piece| scanner.push(piece)).collect();
        let claims = scanner.end();
        let Claims { found, missing } = claims.clone().unwrap_or_default();
        json!({"sentences": sentences, "found": found, "missing": missing, "whole": claims.is_some()})
    }

    #[test]
    fn an_answer_is_read_the_same_however_it_is_cut() {
        for (case, about) in of(&cases(), "streams") {
            let answer = text(&case["text"]);
            let gives = &case["gives"];
            assert_eq!(scanned([answer]), *gives, "{about}");
            assert_eq!(scanned(answer.split_inclusive(|_| true)), *gives, "{about}, letter by letter");
            for (at, _) in answer.char_indices() {
                let (before, after) = answer.split_at(at);
                assert_eq!(scanned([before, after]), *gives, "{about}, cut at {at}");
            }
        }
    }

    #[test]
    fn what_passed_counts_and_not_what_the_model_claims() {
        for (case, about) in of(&cases(), "ends") {
            let said = |name: &str| case["said"][name].as_str().map(str::to_string);
            let claims = Claims { found: said("found"), missing: said("missing") };
            let count = |name: &str| case[name].as_u64().unwrap_or_default() as usize;
            assert_eq!(json!(ending(&claims, count("passed"), count("left"))), case["gives"], "{about}");
        }
    }
}
