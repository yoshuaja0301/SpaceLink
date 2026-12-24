//! What a note is made of, as far as remembering goes: passages under
//! headings, the words in them, links and tags.

use std::ops::Range;

use chrono::NaiveDate;
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};

/// The longest passage, in bytes, before it is split at a line.
const PASSAGE: usize = 1200;

/// A piece of a note that is found, and shown, on its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Passage {
    /// The headings it is under, outermost first.
    pub headings: Vec<String>,
    /// Where it is in the note's text.
    pub range: Range<usize>,
    /// Whether it is the note's properties, not its text.
    pub front: bool,
}

/// The front matter's end (0 when there is none), and what matters of it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct FrontMatter {
    pub end: usize,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub date: Option<NaiveDate>,
    /// The lines between the `---`.
    pub inside: Range<usize>,
    /// Whether it says more than tags, aliases and a date.
    pub tells: bool,
}

/// Every line with its line break, and where it starts.
fn lines(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut at = 0;
    text.split_inclusive('\n').map(move |line| {
        let start = at;
        at += line.len();
        (start, line)
    })
}

pub fn front_matter(text: &str) -> FrontMatter {
    let mut found = FrontMatter::default();
    let mut all = lines(text);
    match all.next() {
        Some((_, line)) if line.trim_start_matches('\u{feff}').trim_end() == "---" => found.inside.start = line.len(),
        _ => return found,
    }
    // The key a `- item` line belongs to.
    let mut list = "";
    for (start, line) in all {
        let bare = line.trim();
        if bare == "---" || line.trim_end() == "..." {
            found.inside.end = start;
            found.end = start + line.len();
            return found;
        }
        let (name, values) = match bare.strip_prefix("- ") {
            Some(item) => (list, item),
            None => match bare.split_once(':') {
                Some((name, value)) => {
                    list = name.trim();
                    (list, value)
                }
                // A sentence between two lines across the page, or more of a value.
                None => {
                    found.tells |= !bare.is_empty() && !bare.starts_with('#');
                    continue;
                }
            },
        };
        let values = values.trim().trim_start_matches('[').trim_end_matches(']').split(',');
        let values = values.map(|v| v.trim().trim_matches(['"', '\'']).trim_start_matches('#').to_string());
        let values = values.filter(|v| !v.is_empty());
        match name.to_ascii_lowercase().as_str() {
            "tags" | "tag" => found.tags.extend(values),
            "aliases" | "alias" => found.aliases.extend(values),
            "date" => found.date = found.date.or(values.filter_map(|v| dated(&v).map(|(day, _)| day)).next()),
            _ => found.tells |= values.count() > 0,
        }
    }
    // Never closed: it is a line across the page, not front matter.
    FrontMatter::default()
}

/// A line's heading level and text.
pub fn heading(line: &str) -> Option<(usize, &str)> {
    let bare = line.trim_end();
    let level = bare.bytes().take_while(|b| *b == b'#').count();
    let rest = bare.get(level..)?;
    if !(1..=6).contains(&level) || !rest.starts_with([' ', '\t']) {
        return None;
    }
    let rest = rest.trim();
    let closed = rest.trim_end_matches('#');
    Some((level, if closed.len() < rest.len() && closed.ends_with(' ') { closed.trim_end() } else { rest }))
}

/// What follows a list marker at the start of `line`: `- `, `* `, `+ `, `1. `, `1) `.
pub(crate) fn list_item(line: &str) -> Option<&str> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    let after = match digits {
        0 => line.strip_prefix(['-', '*', '+'])?,
        1..=9 => line[digits..].strip_prefix(['.', ')'])?,
        _ => return None,
    };
    after.starts_with([' ', '\t']).then(|| after.trim_start())
}

/// The day a text starts with, `2026-12-23`, and what follows it.
pub fn dated(text: &str) -> Option<(NaiveDate, &str)> {
    let day = NaiveDate::parse_from_str(text.get(..10)?, "%Y-%m-%d").ok()?;
    let rest = &text[10..];
    (!rest.starts_with(|c: char| c.is_alphanumeric())).then_some((day, rest))
}

/// Tells the lines inside a fenced code block, fences included.
#[derive(Default)]
pub struct Fence(Option<Opener>);

struct Opener {
    mark: char,
    length: usize,
    /// How far in it stands; in a quote, how far behind its last sign.
    column: usize,
    /// What a block in a quote stands in, from the outside in: a quote, or an item
    /// with how far in its text begins. It ends with these, closed or not. Empty for a
    /// block that is in no quote.
    within: Vec<Option<usize>>,
}

/// `line` without the spaces it begins with, and the column that is then reached.
fn past_blanks(line: &str, mut column: usize) -> (&str, usize) {
    let bare = line.trim_start_matches([' ', '\t']);
    for sign in line[..line.len() - bare.len()].bytes() {
        column += if sign == b'\t' { 4 - column % 4 } else { 1 };
    }
    (bare, column)
}

/// What follows a quote sign that stands in `column`; one space is part of it.
fn past_quote(line: &str, column: usize) -> Option<(&str, usize)> {
    let rest = line.strip_prefix('>')?;
    Some(rest.strip_prefix(' ').map_or((rest, column + 1), |rest| (rest, column + 2)))
}

/// What follows the quote signs and the list markers of `line`, with what those are
/// and the column the last quote's text begins in.
fn containers(line: &str) -> (&str, Vec<Option<usize>>, usize) {
    let (mut within, mut quoted) = (Vec::new(), 0);
    let (mut bare, mut column) = past_blanks(line, 0);
    loop {
        if let Some((rest, begin)) = past_quote(bare, column) {
            within.push(None);
            quoted = begin;
            (bare, column) = past_blanks(rest, begin);
        } else if let Some(rest) = list_item(bare) {
            let mark = bare[..bare.len() - rest.len()].trim_end().len();
            (bare, column) = past_blanks(&bare[mark..], column + mark);
            within.push(Some(column - quoted));
        } else {
            return (bare, within, column - quoted);
        }
    }
}

impl Opener {
    /// What `line` says inside the quotes it stands in, or nothing if one of them, or
    /// an item, has ended before it.
    fn inside<'a>(&self, line: &'a str) -> Option<&'a str> {
        let (mut bare, mut quoted) = (line.trim_end_matches(['\r', '\n']), 0);
        for further in &self.within {
            let (text, column) = past_blanks(bare, quoted);
            match further {
                None => (bare, quoted) = past_quote(text, column)?,
                Some(further) if !text.is_empty() && column - quoted < *further => return None,
                Some(_) => {}
            }
        }
        Some(bare)
    }
}

impl Fence {
    /// The line that would end the block it is in. One in a quote ends with that.
    pub fn open(&self) -> Option<String> {
        let open = self.0.as_ref().filter(|open| open.within.is_empty())?;
        Some(format!("{}{}", " ".repeat(open.column), open.mark.to_string().repeat(open.length)))
    }

    pub fn holds(&mut self, line: &str) -> bool {
        let run_of = |bare: &str| {
            let mark = bare.chars().next().filter(|mark| matches!(mark, '`' | '~'))?;
            let run = bare.chars().take_while(|c| *c == mark).count();
            (run >= 3).then_some((mark, run))
        };
        if let Some(open) = &self.0 {
            if let Some(line) = open.inside(line) {
                let bare = line.trim_start();
                // Further in than its opener it is a line of the code.
                let ends = line.len() - bare.len() <= open.column.max(3)
                    && run_of(bare).is_some_and(|(mark, run)| {
                        mark == open.mark && run >= open.length && bare[run..].trim().is_empty()
                    });
                if ends {
                    self.0 = None;
                }
                return true;
            }
            self.0 = None;
        }
        // Most lines hold none.
        if !line.contains("```") && !line.contains("~~~") {
            return false;
        }
        // A block may start on the line of a list item or a quote, as in the app's parser.
        let (bare, mut within, mut column) = containers(line);
        let Some((mark, length)) = run_of(bare) else { return false };
        if mark == '`' && bare[length..].contains('`') {
            return false;
        }
        if !within.contains(&None) {
            within.clear();
            column = line.len() - bare.len();
        }
        self.0 = Some(Opener { mark, length, column, within });
        true
    }
}

/// `text` with the code block ended that it leaves open: all that is added
/// later would be code.
pub fn closed(text: &str) -> String {
    let mut fence = Fence::default();
    // How far in the text of the list item stands that the lines are in.
    let mut item = None;
    for line in text.lines() {
        let bare = line.trim_start();
        let column = line.len() - bare.len();
        if !bare.is_empty() && item.is_some_and(|item| column < item) {
            // The item ends here, and a block in it with it.
            item = None;
            fence = Fence::default();
        }
        let within = fence.0.is_some();
        fence.holds(line);
        if !within && let Some(rest) = list_item(bare) {
            item = Some(line.len() - rest.len());
        }
    }
    match fence.open() {
        Some(end) => format!("{}\n{end}", text.trim_end()),
        None => text.to_string(),
    }
}

/// Cuts a note into passages: its properties, one per section, and a long
/// section at its lines. Every note has one, if only an empty one, so that it
/// is found by its name.
pub fn passages(text: &str) -> Vec<Passage> {
    let mut found = Vec::new();
    let mut trail: Vec<(usize, String)> = Vec::new();
    let mut fence = Fence::default();
    let front = front_matter(text);
    let body = front.end;
    let mut start = body;
    // The line of the innermost heading.
    let mut line_of = 0..0;
    let close =
        |found: &mut Vec<Passage>, trail: &[(usize, String)], range: Range<usize>, line_of: Range<usize>, next| {
            let mut headings: Vec<String> = trail.iter().map(|(_, name)| name.clone()).collect();
            let before = found.len();
            for range in split(text, range) {
                if !text[range.clone()].trim().is_empty() {
                    found.push(Passage { headings: headings.clone(), range, front: false });
                }
            }
            // A heading with nothing under it, not even a smaller one, says it all itself.
            if found.len() == before && trail.last().is_some_and(|(level, _)| next <= *level) {
                headings.pop();
                found.push(Passage { headings, range: line_of, front: false });
            }
        };
    for (at, line) in lines(&text[body..]) {
        let at = at + body;
        if fence.holds(line) {
            continue;
        }
        if let Some((level, name)) = heading(line) {
            close(&mut found, &trail, start..at, line_of, level);
            line_of = at..at + line.len();
            trail.retain(|(above, _)| *above < level);
            trail.push((level, name.to_string()));
            start = at + line.len();
        }
    }
    close(&mut found, &trail, start..text.len(), line_of, 0);
    if front.tells || (found.is_empty() && !text[front.inside.clone()].trim().is_empty()) {
        found.push(Passage { headings: Vec::new(), range: front.inside, front: true });
    }
    if found.is_empty() {
        found.push(Passage { headings: Vec::new(), range: text.len()..text.len(), front: false });
    }
    found
}

/// `range` in pieces of at most [`PASSAGE`] bytes, cut after a line, or inside
/// one that is longer than that by itself.
fn split(text: &str, range: Range<usize>) -> Vec<Range<usize>> {
    let mut pieces = Vec::new();
    let mut start = range.start;
    let mut end = range.start;
    for (_, line) in lines(&text[range]) {
        let next = end + line.len();
        if next - start > PASSAGE && end > start {
            pieces.push(start..end);
            start = end;
        }
        end = next;
        while end - start > 2 * PASSAGE {
            let cut = floor(text, start + PASSAGE);
            pieces.push(start..cut);
            start = cut;
        }
    }
    if end > start {
        pieces.push(start..end);
    }
    pieces
}

/// The last character boundary at or before `at`.
pub fn floor(text: &str, at: usize) -> usize {
    (0..=at.min(text.len())).rev().find(|at| text.is_char_boundary(*at)).unwrap_or(0)
}

/// Scripts written without spaces: Han, kana, Thai and its neighbours.
fn unspaced(c: char) -> bool {
    matches!(u32::from(c), 0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF | 0x3040..=0x30FF
        | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x3FFFF)
}

/// The words of `text`, folded: lower case, without accents. Text written
/// without spaces gives each pair of neighbouring characters, and words with a
/// hyphen are there apart and as one: `wi-fi` is also `wifi`.
pub fn words(text: &str) -> Vec<String> {
    let bare = DecomposingNormalizerBorrowed::new_nfd().normalize(text).to_lowercase();
    let bare: String = bare.chars().filter(|c| !matches!(u32::from(*c), 0x0300..=0x036F)).collect();
    // Together again: a mark that makes another letter (`が`) is no accent.
    let folded = ComposingNormalizerBorrowed::new_nfc().normalize(&bare);
    let mut found = Vec::new();
    let mut word = String::new();
    let mut run: Vec<char> = Vec::new();
    // The parts of a hyphenated word, all but the one being read.
    let mut joined = String::new();
    let end_word = |word: &mut String, joined: &mut String, found: &mut Vec<String>, hyphen: bool| {
        if !word.is_empty() {
            joined.push_str(word);
            let parts = joined.len() > word.len();
            found.push(std::mem::take(word));
            if hyphen {
                return;
            }
            if parts && joined.chars().any(char::is_alphabetic) {
                found.push(std::mem::take(joined));
            }
        }
        joined.clear();
    };
    let end_run = |run: &mut Vec<char>, found: &mut Vec<String>| {
        match run.len() {
            0 => {}
            1 => found.push(run[0].to_string()),
            _ => found.extend(run.windows(2).map(|pair| pair.iter().collect())),
        }
        run.clear();
    };
    for c in folded.chars() {
        if unspaced(c) {
            end_word(&mut word, &mut joined, &mut found, false);
            run.push(c);
            continue;
        }
        end_run(&mut run, &mut found);
        if c.is_alphanumeric() {
            word.push(c);
        } else {
            end_word(&mut word, &mut joined, &mut found, matches!(c, '-' | '\u{2010}' | '\u{2011}'));
        }
    }
    end_run(&mut run, &mut found);
    end_word(&mut word, &mut joined, &mut found, false);
    found
}

/// The notes a text links to, as written: `[[Name]]`, `[[Name#Part|shown]]`,
/// and `[shown](folder/Name.md)`. Each once, in order.
pub fn links(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |target: &str| {
        let target = target.split(['#', '^']).next().unwrap_or_default().trim();
        if !target.is_empty() && !found.iter().any(|known| known == target) {
            found.push(target.to_string());
        }
    };
    let mut fence = Fence::default();
    for (_, line) in lines(text) {
        if fence.holds(line) {
            continue;
        }
        let mut rest = line;
        while let Some(at) = rest.find("[[") {
            rest = &rest[at + 2..];
            let Some(end) = rest.find("]]") else { break };
            add(rest[..end].split('|').next().unwrap_or_default().trim_end_matches('\\'));
            rest = &rest[end + 2..];
        }
        let mut rest = line;
        while let Some(at) = rest.find("](") {
            rest = &rest[at + 2..];
            let (target, after) = destination(rest);
            let target = target.split('#').next().unwrap_or_default();
            if target.to_ascii_lowercase().ends_with(".md") && !target.contains("://") {
                add(&percent_encoding::percent_decode_str(target).decode_utf8_lossy());
            }
            rest = after;
        }
    }
    found
}

/// The target of `[shown](target "title")`, from after its `(`, and the rest of
/// the line. It may hold spaces, and brackets in pairs.
fn destination(rest: &str) -> (&str, &str) {
    let start = rest.trim_start();
    if let Some((target, after)) = start.strip_prefix('<').and_then(|inside| inside.split_once('>')) {
        return (target.trim(), after);
    }
    let mut depth = 0;
    let end = start.find(|c| {
        depth += i32::from(c == '(') - i32::from(c == ')');
        depth < 0
    });
    let Some(end) = end else { return ("", rest) };
    let (target, after) = start.split_at(end);
    // A title is in quotes, after a space.
    let titled = target.trim_end();
    let quote = titled.chars().next_back().filter(|c| matches!(c, '"' | '\''));
    let title = quote.and_then(|quote| titled[..titled.len() - 1].rfind(&format!(" {quote}")));
    (title.map_or(target, |at| &target[..at]).trim(), after)
}

/// The `#tags` written in the text, without the `#`.
pub fn tags(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut fence = Fence::default();
    for (_, line) in lines(text) {
        if fence.holds(line) {
            continue;
        }
        for word in line.split_whitespace() {
            let Some(tag) = word.trim_start_matches(['(', ',']).strip_prefix('#') else { continue };
            let tag: String = tag.chars().take_while(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '/')).collect();
            if tag.chars().any(|c| !c.is_numeric()) && !found.contains(&tag) {
                found.push(tag);
            }
        }
    }
    found
}

/// Roughly how many tokens a model reads `text` as. Models differ; this errs
/// on the high side, so a budget is kept.
pub fn tokens(text: &str) -> usize {
    let (plain, other) = text.chars().fold(
        (0, 0),
        |(plain, other), c| {
            if c.is_ascii() { (plain + 1, other) } else { (plain, other + 1) }
        },
    );
    (plain * 2_usize).div_ceil(7) + other
}

/// The start of `text` that is at most `budget` tokens, cut at a line or a
/// word where there is one near.
pub fn within(text: &str, budget: usize) -> &str {
    if tokens(text) <= budget {
        return text;
    }
    let (mut plain, mut other) = (0_usize, 0_usize);
    let mut cut = 0;
    for (at, c) in text.char_indices() {
        if c.is_ascii() {
            plain += 1
        } else {
            other += 1
        }
        if (plain * 2).div_ceil(7) + other > budget {
            break;
        }
        cut = at + c.len_utf8();
    }
    let head = &text[..cut];
    let near = floor(head, cut - cut / 4);
    let line = head[near..].rfind('\n').or_else(|| head[near..].rfind(' ')).map(|at| near + at + 1);
    &text[..line.unwrap_or(cut)]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(text: &str) -> Vec<(String, String)> {
        passages(text).into_iter().map(|p| (p.headings.join(" > "), text[p.range].trim().to_string())).collect()
    }

    #[test]
    fn a_note_is_cut_at_its_headings() {
        let text = "---\ntags: [a, \"b c\"]\n---\nintro\n# One\nfirst\n## Deep\nsecond\n```\n# not a heading\n```\n# Two\nthird\n";
        assert_eq!(
            shown(text),
            [
                ("".into(), "intro".into()),
                ("One".into(), "first".into()),
                ("One > Deep".into(), "second\n```\n# not a heading\n```".into()),
                ("Two".into(), "third".into()),
            ]
        );
        assert_eq!(front_matter(text).tags, ["a", "b c"]);
        assert_eq!(shown("# Only\n"), [("".into(), "# Only".into())]);
        assert_eq!(shown(""), [("".into(), "".into())]);
    }

    #[test]
    fn a_heading_alone_and_properties_are_passages_too() {
        assert_eq!(
            shown("# Ideas\n## Scanner\n\n## Points\ntext\n### Last\n"),
            [
                ("Ideas".into(), "## Scanner".into()),
                ("Ideas > Points".into(), "text".into()),
                ("Ideas > Points".into(), "### Last".into()),
            ]
        );
        let person = "---\nphone: 0813\ntags: [family]\n---\n";
        assert_eq!(shown(person), [("".into(), "phone: 0813\ntags: [family]".into())]);
        assert_eq!(shown("---\nphone:\n  - 0813\n---\nSister.\n").len(), 2);
        // What a saved conversation starts with is no passage beside its text.
        assert_eq!(shown("---\ndate: 2026-01-02\ntags: [conversation]\n---\nText.").len(), 1);
        assert_eq!(shown("---\ntags: [family]\n---\n"), [("".into(), "tags: [family]".into())]);
    }

    #[test]
    fn a_long_section_is_cut_and_nothing_is_dropped() {
        for text in ["- a remembered line of some length\n".repeat(200), "é".repeat(9000), "word ".repeat(3000)] {
            let found = passages(&text);
            assert!(found.len() > 3);
            assert!(found.iter().all(|p| p.range.len() <= 2 * PASSAGE), "{:?}", found.iter().map(|p| p.range.len()));
            let whole: String = found.iter().map(|p| &text[p.range.clone()]).collect();
            assert_eq!(whole, text);
        }
    }

    #[test]
    fn front_matter_lists_and_a_line_across_the_page() {
        let read = front_matter("---\r\ntags:\r\n  - tea\r\n  - '#green'\r\naliases: Chai\r\n---\r\nx");
        assert_eq!((read.tags, read.aliases), (vec!["tea".into(), "green".into()], vec!["Chai".into()]));
        assert_eq!(front_matter("---\nnot closed: x\n"), FrontMatter::default());
        assert_eq!(front_matter("text\n---\ntags: a\n---\n"), FrontMatter::default());
    }

    #[test]
    fn words_are_folded_and_unspaced_text_is_paired() {
        assert_eq!(words("Café, cafe\u{301}! 3x"), ["cafe", "cafe", "3x"]);
        assert_eq!(words("茶が好き tea"), ["茶が", "が好", "好き", "tea"]);
        assert_eq!(words("茶"), ["茶"]);
        assert_eq!(words("  "), Vec::<String>::new());
        assert_eq!(
            words("wi-fi, e-mail - x 2026-12-23 a-"),
            ["wi", "fi", "wifi", "e", "mail", "email", "x", "2026", "12", "23", "a"]
        );
    }

    #[test]
    fn links_and_tags() {
        let text = "[[Tea]] and [[People/Ana#Work|her]], [[Tea|x]] [p](Work/My%20Plan.md#a) [w](https://x.md) ![[a.png]]\n```\n[[code]] #code\n```\n\\| [[In table\\|t]] #green-tea (#x/y) #12 a#b";
        assert_eq!(links(text), ["Tea", "People/Ana", "a.png", "Work/My Plan.md", "In table"]);
        assert_eq!(tags(text), ["green-tea", "x/y"]);
    }

    #[test]
    fn a_link_may_have_a_title_and_brackets() {
        let text =
            "[a](Log.md \"The (log)\") [b](A (1).md) [c](<My plan.md> 'x') [d](../B.md) [[C^b1]] [e](no [f](D.md)";
        assert_eq!(links(text), ["C", "Log.md", "A (1).md", "My plan.md", "../B.md", "D.md"]);
    }

    #[test]
    fn a_code_block_may_start_on_a_list_line() {
        for (open, close) in [("- ```sh", "  ```"), ("2. ~~~", "   ~~~"), ("* ```", "```"), ("1) ```", "```")] {
            let text = format!("{open}\n[[code]] #code\n# code\n{close}\n[[Ana]] #vip\n# Later\ntext\n");
            assert_eq!((links(&text), tags(&text)), (vec!["Ana".into()], vec!["vip".into()]), "{open}");
            assert_eq!(shown(&text)[1], ("Later".into(), "text".into()));
        }
        assert_eq!(links("-```\n[[Ana]]"), ["Ana"]);
        assert_eq!(links("> ```\n[[Ana]]"), ["Ana"]);
    }

    #[test]
    fn a_code_block_in_a_quote_is_code() {
        for text in [
            "> ```\n> [[code]] #code\n> ```\n> [[Ana]] #vip",
            "- > ```\n  > [[code]] #code\n  > ```\n- [[Ana]] #vip",
            "> 1. > ~~~ts\n>    > [[code]] #code\n>    > ~~~\n> [[Ana]] #vip",
            ">>```\n>>[[code]] #code\n>>```\n>>[[Ana]] #vip",
            "- - ```\n    [[code]] #code\n    ```\n- [[Ana]] #vip",
            // It ends with the quote or the item in it, closed or not.
            "> ```\n> [[code]] #code\n[[Ana]] #vip",
            "- > ```\n  > [[code]] #code\n\n  [[Ana]] #vip",
            "> - ```\n>   [[code]] #code\n> - [[Ana]] #vip",
            ">> ```\n>> [[code]] #code\n> [[Ana]] #vip",
            // A quote sign in a code block that stands in no quote is code.
            "```\n> ```\n[[code]] #code\n```\n[[Ana]] #vip",
        ] {
            assert_eq!((links(text), tags(text)), (vec!["Ana".into()], vec!["vip".into()]), "{text}");
        }
        // The quote ends before whatever is written after it, so nothing is left open.
        assert_eq!(closed("> ```\n> ls"), "> ```\n> ls");
    }

    #[test]
    fn a_block_ends_where_the_reading_view_ends_it() {
        // A fence further in is a line of the code.
        let code = "```py\ndef a():\n    \"\"\"\n    ```\n    # Run it\n    ```\n    \"\"\"\n```";
        assert_eq!(closed(code), code);
        assert!(shown(&format!("{code}\n# Next\nx")).len() == 2);
        for (open, end) in [
            ("```sh\nls", "```"),
            ("- a\n  ```sh\n  ls", "  ```"),
            ("- ```sh\n  ls", "  ```"),
            ("- a\n  - b\n    ~~~\n    ls\n", "    ~~~"),
            ("1. a\n\n   ```\n   ls", "   ```"),
        ] {
            assert_eq!(closed(open), format!("{}\n{end}", open.trim_end()), "{open}");
        }
        // The list has ended, and the block in it too.
        for whole in ["- a\n  ```sh\n  ls\nAll done.", "- ```\n  ls\n\nAll done.", "a\n~~~\n- x\n~~~\nb"] {
            assert_eq!(closed(whole), whole);
        }
    }

    #[test]
    fn what_stands_between_two_lines_is_not_lost() {
        for text in [
            "---\nThe passport is in the drawer.\n---\nMore.\n",
            "---\nnote:\n  the passport\n---\nMore.\n",
            "---\nplace: passport\n...\nMore.\n\n---\nEnd.\n",
        ] {
            assert!(shown(text).iter().any(|(_, part)| part.contains("passport")), "{text}");
        }
        assert_eq!(front_matter("---\ntags: [a]\n...\nText.\n\n---\n").tags, ["a"]);
        assert_eq!(shown("---\n# a remark\ntags: [a]\n---\nText.").len(), 1);
    }

    #[test]
    fn a_day_is_read() {
        assert_eq!(
            dated("2026-12-23 Trip").map(|(day, rest)| (day.to_string(), rest)),
            Some(("2026-12-23".into(), " Trip"))
        );
        for text in ["2026-13-01", "2026-12-233", "20é6-12-23", "x"] {
            assert_eq!(dated(text), None, "{text}");
        }
    }

    #[test]
    fn a_budget_is_kept() {
        for text in ["one two three four five six ".repeat(50), "é".repeat(500), "x".repeat(500), "a\nb\n".repeat(99)]
        {
            for budget in [0, 1, 7, 40] {
                let head = within(&text, budget);
                assert!(tokens(head) <= budget, "{budget}");
                assert!(text.starts_with(head));
            }
        }
        assert_eq!(within("short", 100), "short");
    }
}
