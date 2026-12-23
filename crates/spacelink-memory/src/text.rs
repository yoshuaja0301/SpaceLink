//! What a note is made of, as far as remembering goes: passages under
//! headings, the words in them, links and tags.

use std::ops::Range;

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
}

/// The front matter's end (0 when there is none), and what matters of it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct FrontMatter {
    pub end: usize,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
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
    if all.next().is_none_or(|(_, line)| line.trim_start_matches('\u{feff}').trim_end() != "---") {
        return found;
    }
    // The key a `- item` line belongs to.
    let mut list = "";
    for (start, line) in all {
        let bare = line.trim();
        if bare == "---" {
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
                None => continue,
            },
        };
        let values = values.trim().trim_start_matches('[').trim_end_matches(']').split(',');
        let values = values.map(|v| v.trim().trim_matches(['"', '\'']).trim_start_matches('#').to_string());
        let values = values.filter(|v| !v.is_empty());
        match name.to_ascii_lowercase().as_str() {
            "tags" | "tag" => found.tags.extend(values),
            "aliases" | "alias" => found.aliases.extend(values),
            _ => {}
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

/// Tells the lines inside a fenced code block, fences included.
#[derive(Default)]
pub struct Fence(Option<(char, usize)>);

impl Fence {
    pub fn holds(&mut self, line: &str) -> bool {
        let bare = line.trim_start();
        let mark = bare.chars().next().unwrap_or(' ');
        let run = bare.chars().take_while(|c| *c == mark).count();
        let is_mark = matches!(mark, '`' | '~') && run >= 3;
        match self.0 {
            Some((open, length)) => {
                if is_mark && mark == open && run >= length && bare[run..].trim().is_empty() {
                    self.0 = None;
                }
                true
            }
            None if is_mark && !(mark == '`' && bare[run..].contains('`')) => {
                self.0 = Some((mark, run));
                true
            }
            None => false,
        }
    }
}

/// Cuts a note into passages: one per section, and a long section at its lines.
pub fn passages(text: &str) -> Vec<Passage> {
    let mut found = Vec::new();
    let mut trail: Vec<(usize, String)> = Vec::new();
    let mut fence = Fence::default();
    let body = front_matter(text).end;
    let mut start = body;
    let close = |found: &mut Vec<Passage>, trail: &[(usize, String)], range: Range<usize>| {
        let headings: Vec<String> = trail.iter().map(|(_, name)| name.clone()).collect();
        for range in split(text, range) {
            if !text[range.clone()].trim().is_empty() {
                found.push(Passage { headings: headings.clone(), range });
            }
        }
    };
    for (at, line) in lines(&text[body..]) {
        let at = at + body;
        if fence.holds(line) {
            continue;
        }
        if let Some((level, name)) = heading(line) {
            close(&mut found, &trail, start..at);
            trail.retain(|(above, _)| *above < level);
            trail.push((level, name.to_string()));
            start = at + line.len();
        }
    }
    close(&mut found, &trail, start..text.len());
    // A note that is only headings is still found by them.
    if found.is_empty() && !text[body..].trim().is_empty() {
        found.push(Passage { headings: Vec::new(), range: body..text.len() });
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
/// without spaces gives each pair of neighbouring characters.
pub fn words(text: &str) -> Vec<String> {
    let bare = DecomposingNormalizerBorrowed::new_nfd().normalize(text).to_lowercase();
    let bare: String = bare.chars().filter(|c| !matches!(u32::from(*c), 0x0300..=0x036F)).collect();
    // Together again: a mark that makes another letter (`が`) is no accent.
    let folded = ComposingNormalizerBorrowed::new_nfc().normalize(&bare);
    let mut found = Vec::new();
    let mut word = String::new();
    let mut run: Vec<char> = Vec::new();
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
            if !word.is_empty() {
                found.push(std::mem::take(&mut word));
            }
            run.push(c);
            continue;
        }
        end_run(&mut run, &mut found);
        if c.is_alphanumeric() {
            word.push(c);
        } else if !word.is_empty() {
            found.push(std::mem::take(&mut word));
        }
    }
    end_run(&mut run, &mut found);
    if !word.is_empty() {
        found.push(word);
    }
    found
}

/// The notes a text links to, as written: `[[Name]]`, `[[Name#Part|shown]]`,
/// and `[shown](folder/Name.md)`. Each once, in order.
pub fn links(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |target: &str| {
        let target = target.split('#').next().unwrap_or_default().trim();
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
            let Some(end) = rest.find(')') else { break };
            let target = rest[..end].trim().trim_matches(['<', '>']);
            let target = target.split('#').next().unwrap_or_default();
            if target.to_ascii_lowercase().ends_with(".md") && !target.contains("://") {
                add(&percent_encoding::percent_decode_str(target).decode_utf8_lossy());
            }
            rest = &rest[end + 1..];
        }
    }
    found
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
        assert_eq!(shown(""), []);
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
    }

    #[test]
    fn links_and_tags() {
        let text = "[[Tea]] and [[People/Ana#Work|her]], [[Tea|x]] [p](Work/My%20Plan.md#a) [w](https://x.md) ![[a.png]]\n```\n[[code]] #code\n```\n\\| [[In table\\|t]] #green-tea (#x/y) #12 a#b";
        assert_eq!(links(text), ["Tea", "People/Ana", "a.png", "Work/My Plan.md", "In table"]);
        assert_eq!(tags(text), ["green-tea", "x/y"]);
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
