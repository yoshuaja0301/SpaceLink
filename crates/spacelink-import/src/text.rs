//! Where the links of a note stand: in its text, and not in code, in formulas or
//! in hidden text, where they are none.
//!
//! What hides them is read as `src/core/markdown/parse.ts` reads it. All of it up
//! to "links" is the same as in `crates/spacelink-memory/src/prose.rs`, which
//! wants to know what a note links to; here it is where, to the byte.

use std::collections::HashMap;
use std::ops::Range;

use crate::blocks::definitions;

/// Stands where a comment was taken out from beside other text. No text in UTF-8
/// has this byte.
const GAP: u8 = 0xff;

/* ---- lines ---- */

pub(crate) fn at(text: &[u8], i: usize) -> u8 {
    text.get(i).copied().unwrap_or(b'\n')
}

pub(crate) const fn is_blank(c: u8) -> bool {
    matches!(c, b' ' | b'\t')
}

/// Also past the end.
fn blank_at(text: &[u8], i: usize) -> bool {
    matches!(at(text, i), b' ' | b'\t' | b'\n' | b'\r')
}

fn line_end(text: &[u8], from: usize) -> usize {
    find(text, b"\n", from).unwrap_or(text.len())
}

pub(crate) fn find(text: &[u8], what: &[u8], from: usize) -> Option<usize> {
    let rest = text.get(from..)?;
    rest.windows(what.len()).position(|part| part == what).map(|at| from + at)
}

/// How many of these signs stand there in a row.
pub(crate) fn run(text: &[u8], from: usize, is: impl Fn(u8) -> bool) -> usize {
    text.get(from..).unwrap_or_default().iter().take_while(|c| is(**c)).count()
}

fn chomp(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\r").unwrap_or(line)
}

/// How long `1.` or `-` is there, with nothing said of what follows; 0 is none.
fn marker(line: &[u8], from: usize) -> usize {
    match at(line, from) {
        b'-' | b'+' | b'*' => 1,
        b'0'..=b'9' => {
            let digits = run(line, from, |c| c.is_ascii_digit());
            if digits <= 9 && matches!(at(line, from + digits), b'.' | b')') { digits + 1 } else { 0 }
        }
        _ => 0,
    }
}

/// Whether the text that begins at `j` opens a new block.
fn starts_block(text: &[u8], j: usize) -> bool {
    match at(text, j) {
        b'>' => true,
        c @ (b'`' | b'~') => at(text, j + 1) == c && at(text, j + 2) == c,
        b'#' => blank_at(text, j + run(text, j, |c| c == b'#').min(6)),
        _ => {
            let long = marker(text, j);
            long > 0 && blank_at(text, j + long)
        }
    }
}

#[derive(Clone)]
struct Fence {
    sign: u8,
    long: usize,
    /// Counted from the last quote sign.
    indent: usize,
    /// What it stands in on its own line, from the outside in: `None` is a quote,
    /// else how many columns further in than the quote the text of the item stands.
    within: Vec<Option<usize>>,
}

/// Behind the spaces, and the column that is: a tab reaches to the next fourth one.
fn past_blanks(line: &[u8], mut from: usize, mut column: usize) -> (usize, usize) {
    while from < line.len() && is_blank(line[from]) {
        column += if line[from] == b'\t' { 4 - column % 4 } else { 1 };
        from += 1;
    }
    (from, column)
}

/// The fence a line opens, also behind the marks of quotes and list items.
fn opened(line: &[u8]) -> Option<Fence> {
    if find(line, b"```", 0).is_none() && find(line, b"~~~", 0).is_none() {
        return None;
    }
    let mut within = Vec::new();
    let mut quoted = (0, 0);
    let mut spot = past_blanks(line, 0, 0);
    loop {
        if spot.0 < line.len() && line[spot.0] == b'>' {
            within.push(None);
            let gap = if line.get(spot.0 + 1) == Some(&b' ') { 2 } else { 1 };
            quoted = (spot.0 + gap, spot.1 + gap);
            spot = past_blanks(line, quoted.0, quoted.1);
            continue;
        }
        let long = marker(line, spot.0);
        if long == 0 || !line.get(spot.0 + long).is_some_and(|c| is_blank(*c)) {
            break;
        }
        spot = past_blanks(line, spot.0 + long, spot.1 + long);
        within.push(Some(spot.1.saturating_sub(quoted.1)));
    }
    let sign = *line.get(spot.0)?;
    let long = run(line, spot.0, |c| c == sign);
    if !matches!(sign, b'`' | b'~') || long < 3 || (sign == b'`' && line[spot.0 + long..].contains(&b'`')) {
        return None;
    }
    Some(Fence { sign, long, indent: spot.0.saturating_sub(quoted.0), within })
}

fn closes(line: &[u8], fence: &Fence) -> bool {
    let indent = run(line, 0, is_blank);
    let long = run(line, indent, |c| c == fence.sign);
    long >= fence.long && line[indent + long..].iter().all(|c| is_blank(*c)) && indent <= fence.indent.max(3)
}

/// Where the fence that was opened just above `from` stops: with the quote or the
/// list item it stands in, closed or not. A forgotten one would hide the rest.
fn fence_end(text: &[u8], from: usize, fence: &Fence) -> usize {
    let mut start = from;
    while start < text.len() {
        let end = line_end(text, start);
        let line = chomp(&text[start..end]);
        let mut quoted = (0, 0);
        for further in &fence.within {
            let inside = past_blanks(line, quoted.0, quoted.1);
            match further {
                None => {
                    if line.get(inside.0) != Some(&b'>') {
                        return start;
                    }
                    let gap = if line.get(inside.0 + 1) == Some(&b' ') { 2 } else { 1 };
                    quoted = (inside.0 + gap, inside.1 + gap);
                }
                Some(further) if inside.0 < line.len() && inside.1.saturating_sub(quoted.1) < *further => {
                    return start;
                }
                Some(_) => {}
            }
        }
        if closes(line.get(quoted.0..).unwrap_or_default(), fence) {
            return end;
        }
        start = end + 1;
    }
    text.len()
}

/* ---- %%comments%% ---- */

/// How long the `> > ` is a line begins with, and how deep.
fn quote_prefix(line: &[u8], most: usize) -> (usize, usize) {
    let (mut length, mut depth) = (0, 0);
    while depth < most {
        let k = length + run(line, length, is_blank);
        if line.get(k) != Some(&b'>') {
            break;
        }
        length = if line.get(k + 1) == Some(&b' ') { k + 2 } else { k + 1 };
        depth += 1;
    }
    (length, depth)
}

/// Where the paragraph around a place ends at the latest. Asked onward only.
struct Paragraphs<'t> {
    text: &'t [u8],
    end: Option<usize>,
}

impl Paragraphs<'_> {
    fn end(&mut self, from: usize) -> usize {
        if let Some(end) = self.end.filter(|end| *end >= from) {
            return end;
        }
        let text = self.text;
        let mut end = line_end(text, from);
        let start = text[..from].iter().rposition(|c| *c == b'\n').map_or(0, |at| at + 1);
        if !is_title(text, start) {
            while end < text.len() {
                let j = end + 1 + run(text, end + 1, is_blank);
                if blank_at(text, j) || starts_block(text, j) || breaks(text, j) {
                    break;
                }
                end = line_end(text, end + 1);
            }
        }
        self.end = Some(end);
        end
    }
}

/// A heading or the title of a callout, also in a quote or a list item: one line.
fn is_title(text: &[u8], mut i: usize) -> bool {
    loop {
        if matches!(text.get(i), Some(b' ' | b'\t' | b'>')) {
            i += 1;
            continue;
        }
        let long = marker(text, i);
        if long == 0 || !text.get(i + long).is_some_and(|c| is_blank(*c)) {
            break;
        }
        i += long + 1;
    }
    let signs = run(text, i, |c| c == b'#');
    if signs > 0 {
        return signs <= 6 && blank_at(text, i + signs);
    }
    let kind = run(text, i + 2, |c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'));
    text.get(i..).is_some_and(|rest| rest.starts_with(b"[!")) && kind > 0 && at(text, i + 2 + kind) == b']'
}

/// What else ends a paragraph: a footnote, a table row, a rule, the line under a heading.
fn breaks(text: &[u8], j: usize) -> bool {
    let first = at(text, j);
    let ends = |i: usize| {
        let i = if text.get(i) == Some(&b'\r') { i + 1 } else { i };
        i >= text.len() || text[i] == b'\n'
    };
    match first {
        b'|' => true,
        b'[' if at(text, j + 1) == b'^' => {
            let name = run(text, j + 2, |c| c != b']' && !c.is_ascii_whitespace());
            name > 0 && at(text, j + 2 + name) == b']' && at(text, j + 3 + name) == b':'
        }
        b'-' | b'=' | b'*' | b'_' => {
            let same = run(text, j, |c| c == first);
            if first != b'*' && first != b'_' && ends(j + same + run(text, j + same, is_blank)) {
                return true;
            }
            let long = run(text, j, |c| matches!(c, b'-' | b'*' | b'_') || is_blank(c));
            let signs = text[j..j + long].iter().filter(|c| !is_blank(**c)).count();
            signs >= 3 && ends(j + long)
        }
        _ => false,
    }
}

/// Whether what follows the quote signs is indented as code: by four columns.
fn is_indented(line: &[u8], from: usize) -> bool {
    let (_, column) = past_blanks(line, from, from);
    // The first column of a tab right behind a `>` belongs to the `>`.
    let behind = usize::from(line.get(from) == Some(&b'\t') && from > 0 && line[from - 1] == b'>');
    column - from - behind >= 4
}

/// `- ` at the start of a line, or a `-` alone on it.
fn is_item(rest: &[u8]) -> bool {
    let from = run(rest, 0, is_blank);
    let long = marker(rest, from);
    long > 0 && rest.get(from + long).is_none_or(|c| is_blank(*c))
}

/// Every `%%…%%`. Whatever opens first wins: one in code, in a formula or in an HTML
/// comment opens nothing, and one without an end is ordinary text.
fn comments(text: &[u8]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    if find(text, b"%%", 0).is_none() {
        return found;
    }
    let mut paragraphs = Paragraphs { text, end: None };
    let mut runs = Runs::of(text);
    let mut math = Onward::new(b"$$");
    let mut html = Onward::new(b"-->");
    let mut math_blocks = true;
    let (mut block, mut has_text, mut in_list, mut in_code) = (None, false, false, false);
    let mut i = 0;
    while i < text.len() {
        if i == 0 || text[i - 1] == b'\n' {
            let end = line_end(text, i);
            let line = chomp(&text[i..end]);
            let (length, depth) = quote_prefix(line, usize::MAX);
            let rest = &line[length..];
            let blanks = run(rest, 0, |c| c.is_ascii_whitespace());
            let after_blank = !has_text;
            has_text = false;
            block = None;
            if blanks < rest.len() {
                // Indented text is code, but in a list it is more likely the item's own.
                let indented = is_indented(line, length);
                if indented && !in_list && (after_blank || in_code) {
                    in_code = true;
                    has_text = true;
                    i = end + 1;
                    continue;
                }
                in_code = false;
                let in_item = is_item(rest);
                if in_item {
                    in_list = true;
                } else if after_blank && blanks == 0 {
                    in_list = false;
                }
                if let Some(fence) = if indented && !in_list { None } else { opened(line) } {
                    i = fence_end(text, end + 1, &fence);
                    if in_item && i > 0 && text.get(i - 1) == Some(&b'\n') {
                        in_list = false;
                    }
                    continue;
                }
                if depth == 0 && !in_item && (in_list || !indented) {
                    block = Some(i + blanks);
                }
            }
            i += length;
            if i >= text.len() {
                break;
            }
        }
        let c = text[i];
        let begins = block == Some(i);
        if c == b'%' && at(text, i + 1) == b'%' {
            let Some(close) = find(text, b"%%", i + 2) else { break };
            if text[i..close].contains(&b'\n') {
                has_text = false;
            }
            found.push((i, close + 2));
            i = close + 2;
            continue;
        }
        if matches!(c, b' ' | b'\t' | b'\r' | b'\n') {
            i += 1;
            continue;
        }
        has_text = true;
        i = match c {
            b'\\' => i + 2,
            b'`' => {
                let long = run(text, i, |c| c == b'`');
                match runs.next(i + long, long) {
                    Some(close) if close < paragraphs.end(i) => close + long,
                    _ => i + long,
                }
            }
            b'$' if at(text, i + 1) == b'$' => {
                if begins && math_blocks {
                    // One that begins a line runs over blank lines too.
                    if let Some(end) = math_block_end(text, i + 2) {
                        i = end;
                        continue;
                    }
                    math_blocks = false;
                }
                match math.next(text, i + 2) {
                    Some(close) if close < paragraphs.end(i) => close + 2,
                    _ => i + 2,
                }
            }
            b'<' if text[i..].starts_with(b"<!--") => {
                let close = html.next(text, i + 4);
                if close.is_none() && begins {
                    break;
                }
                match close {
                    Some(close) if begins || close < paragraphs.end(i) => close + 3,
                    _ => i + 4,
                }
            }
            _ => i + 1,
        };
    }
    found
}

/// Behind the first `$$` that ends a line.
fn math_block_end(text: &[u8], from: usize) -> Option<usize> {
    let mut from = from;
    while let Some(at) = find(text, b"$$", from) {
        let after = at + 2 + run(text, at + 2, |c| matches!(c, b' ' | b'\t' | b'\r'));
        if after >= text.len() || text[after] == b'\n' {
            return Some(at + 2);
        }
        from = at + 1;
    }
    None
}

/// A search that only goes onward, and looks through nothing twice.
struct Onward {
    what: &'static [u8],
    at: Option<usize>,
    over: bool,
}

impl Onward {
    fn new(what: &'static [u8]) -> Onward {
        Onward { what, at: None, over: false }
    }

    fn next(&mut self, text: &[u8], from: usize) -> Option<usize> {
        if !self.over && self.at.is_none_or(|at| at < from) {
            self.at = find(text, self.what, from);
            self.over = self.at.is_none();
        }
        self.at.filter(|_| !self.over)
    }
}

/// The runs of backticks by their length. Asked onward only.
struct Runs(HashMap<usize, (usize, Vec<usize>)>);

impl Runs {
    fn of(text: &[u8]) -> Runs {
        let mut all: HashMap<usize, (usize, Vec<usize>)> = HashMap::new();
        let mut i = 0;
        while i < text.len() {
            let long = run(text, i, |c| c == b'`');
            if long > 0 {
                all.entry(long).or_default().1.push(i);
            }
            i += long.max(1);
        }
        Runs(all)
    }

    fn next(&mut self, from: usize, long: usize) -> Option<usize> {
        let (next, starts) = self.0.get_mut(&long)?;
        while starts.get(*next).is_some_and(|at| *at < from) {
            *next += 1;
        }
        starts.get(*next).copied()
    }
}

/// `body` without its `%%comments%%`, but with every other byte and every line break
/// where it was. The `>` of a quote that a comment runs through stay.
pub(crate) fn hide_comments(body: &str) -> Vec<u8> {
    let text = body.as_bytes();
    let mut out = text.to_vec();
    let comments = comments(text);
    let (mut next, mut from, mut depth) = (0, 0, 0);
    while next < comments.len() {
        let goes_on = comments[next].0 < from;
        if !goes_on {
            from = text[..comments[next].0].iter().rposition(|c| *c == b'\n').map_or(0, |at| at + 1);
        }
        let end = line_end(text, from);
        let line = &text[from..end];
        let own_depth = quote_prefix(line, usize::MAX).1;
        let start_of_text = from + quote_prefix(line, if goes_on { depth } else { usize::MAX }).0;
        while next < comments.len() && comments[next].0 < end {
            let (start, stop) = comments[next];
            for k in start.max(start_of_text)..stop.min(end) {
                if text[k] != b'\r' {
                    out[k] = GAP;
                }
            }
            if stop > end {
                if start >= from {
                    depth = own_depth;
                }
                break;
            }
            next += 1;
        }
        finish_line(&mut out[from..end]);
        from = end + 1;
    }
    out
}

/// The gaps of a line that need not hold a place become spaces.
fn finish_line(line: &mut [u8]) {
    let from = quote_prefix(line, usize::MAX).0;
    let shown: Vec<u8> = line[from..].iter().map(|c| if *c == GAP { b' ' } else { *c }).collect();
    let shown = shown.trim_ascii_end();
    // A bullet with nothing behind it keeps its gap: a bare `-` under a line of
    // text would make a heading of that line.
    let indent = run(shown, 0, is_blank);
    if !shown.is_empty() && marker(shown, indent) == shown.len() - indent && shown.len() > indent {
        return;
    }
    let keeps = from + shown.len();
    line[keeps..].iter_mut().filter(|c| **c == GAP).for_each(|c| *c = b' ');
}

/// The bytes as text again, as a reader sees them: without the gaps, and with one
/// space for the two around one.
fn seen(bytes: &[u8]) -> String {
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let gaps = run(bytes, i, |c| c == GAP);
        if gaps > 0 {
            i += gaps;
            if out.last().is_some_and(|c| is_blank(*c)) && bytes.get(i).is_some_and(|c| is_blank(*c)) {
                out.pop();
            }
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/* ---- code, formulas and HTML comments ---- */

fn blank(out: &mut [u8], from: usize, to: usize) {
    let to = to.min(out.len());
    out[from..to].iter_mut().filter(|c| !matches!(c, b'\n' | b'\r')).for_each(|c| *c = b' ');
}

/// `shown` with spaces where no link and no tag can be.
fn masked(shown: &[u8]) -> Vec<u8> {
    let mut out = shown.to_vec();
    let mut start = 0;
    while start < shown.len() {
        let mut end = line_end(shown, start);
        if let Some(fence) = opened(chomp(&shown[start..end])) {
            end = fence_end(shown, end + 1, &fence);
            blank(&mut out, start, end);
            // It ended before a line that is not part of it, and that has to be read.
            if end > 0 && shown.get(end - 1) == Some(&b'\n') {
                end -= 1;
            }
        }
        start = end + 1;
    }

    let mut runs = Runs::of(&out);
    let mut more_html = true;
    let mut i = 0;
    while i < out.len() {
        match out[i] {
            b'`' => {
                let long = run(&out, i, |c| c == b'`');
                // As in CommonMark, the one that closes is exactly as long.
                match runs.next(i + long, long).filter(|close| out[*close] == b'`') {
                    Some(close) if !crosses_a_block(&out, i, close + long) => {
                        blank(&mut out, i, close + long);
                        i = close + long;
                    }
                    _ => i += long,
                }
            }
            b'<' if out[i..].starts_with(b"<!--") => {
                match if more_html { find(&out, b"-->", i + 4) } else { None } {
                    Some(end) => {
                        blank(&mut out, i, end + 3);
                        i = end + 3;
                    }
                    None => {
                        more_html = false;
                        // One without an end hides the rest only where it begins a block.
                        let spaces = shown[..i].iter().rev().take_while(|c| **c == b' ').count();
                        if spaces <= 3 && (i == spaces || shown[i - spaces - 1] == b'\n') {
                            let to = out.len();
                            blank(&mut out, i, to);
                            i = to;
                        } else {
                            i += 4;
                        }
                    }
                }
            }
            b'$' if at(&out, i + 1) == b'$' => match find(&out, b"$$", i + 2) {
                Some(end) => {
                    blank(&mut out, i, end + 2);
                    i = end + 2;
                }
                // None is left behind it either.
                None => i += 2,
            },
            _ => i += 1,
        }
    }
    out
}

/// Whether code from one place to the other would run out of its paragraph.
fn crosses_a_block(text: &[u8], from: usize, to: usize) -> bool {
    (from..to).filter(|i| text[*i] == b'\n').any(|i| {
        let j = i + 1 + run(text, i + 1, is_blank);
        blank_at(text, j) || starts_block(text, j)
    })
}

/* ---- links ---- */

/// How a link is written, which decides how it is spelled when it has to change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Way {
    /// `[[…]]`
    Wiki,
    /// `![[…]]`
    Embed,
    /// `[words](address)`, or `[name]: address` on a line of its own.
    Url,
    /// `![words](address)`
    Picture,
}

/// A link in a text, by the place of what stands in its brackets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub(crate) way: Way,
    pub(crate) inner: Range<usize>,
    /// It has a comment in it, so that what it says is not what stands there.
    pub(crate) broken: bool,
    /// An address in `<…>`, where a space needs no `%20`.
    pub(crate) angled: bool,
}

/// Every link in the text of a note below its properties, in the order they stand.
pub(crate) fn places(body: &str) -> Vec<Place> {
    let mut found = Vec::new();
    if !body.contains("[[") && !body.contains("](") && !body.contains("]:") {
        return found;
    }
    let shown = hide_comments(body);
    let mask = masked(&shown);
    let mut add = |way, inner: Range<usize>, angled| {
        let broken = shown[inner.clone()].contains(&GAP);
        found.push(Place { way, inner, broken, angled });
    };
    for (start, end) in wiki_links(&mask) {
        if !is_escaped(&mask, start) {
            let embeds = start > 0 && mask[start - 1] == b'!';
            add(if embeds { Way::Embed } else { Way::Wiki }, start + 2..end - 2, false);
        }
    }
    addresses(&shown, &mask, &mut add);
    // `[Anna]: [[Plan]]` is one too, and who wrote it meant the link.
    let own: Vec<Range<usize>> = found.iter().map(|place| place.inner.clone()).collect();
    for (inner, angled) in definitions(&lines_of(&shown)) {
        let said = &shown[inner.clone()];
        let is_other = (find(said, b"[[", 0).is_some() || find(said, b"](", 0).is_some())
            && own.iter().any(|other| other.end > inner.start && other.start < inner.end);
        if !is_other && !said.trim_ascii().is_empty() && is_internal(&seen(said)) {
            found.push(Place { way: Way::Url, broken: said.contains(&GAP), inner, angled });
        }
    }
    found.sort_by_key(|place| place.inner.start);
    found
}

/// With one sign at the end of each line, and every other byte where it was.
fn lines_of(shown: &[u8]) -> Vec<u8> {
    let ends = |i: usize| if shown.get(i + 1) == Some(&b'\n') { b' ' } else { b'\n' };
    shown.iter().enumerate().map(|(i, c)| if *c == b'\r' { ends(i) } else { *c }).collect()
}

/// The addresses of `[text](address)` and `![text](address)` that lead into the vault.
fn addresses(shown: &[u8], mask: &[u8], add: &mut impl FnMut(Way, Range<usize>, bool)) {
    if find(mask, b"](", 0).is_none() {
        return;
    }
    let mut i = 0;
    let closes = brackets(mask);
    while i < mask.len() {
        if mask[i] != b'[' {
            i += 1;
            continue;
        }
        if at(mask, i + 1) == b'[' {
            let end = i + 2 + run(mask, i + 2, |c| !matches!(c, b'[' | b']' | b'\n'));
            if mask.get(end..).is_some_and(|rest| rest.starts_with(b"]]")) {
                i = end + 2;
                continue;
            }
        }
        let end = closes.get(&i).copied().filter(|end| at(mask, end + 1) == b'(');
        let end = end.filter(|end| {
            // `^[note](x)` is a footnote, and then `(x)`.
            let footnote = i > 0 && mask[i - 1] == b'^' && !is_escaped(mask, i - 1);
            !(footnote && shown[i + 1..*end].iter().any(|c| !c.is_ascii_whitespace()))
        });
        let picture = i > 0 && mask[i - 1] == b'!' && !is_escaped(mask, i - 1);
        match end.and_then(|end| address(mask, end + 2)) {
            Some((from, to, behind)) => {
                if is_internal(&seen(&shown[from..to])) {
                    let angled = from > 0 && mask[from - 1] == b'<';
                    add(if picture { Way::Picture } else { Way::Url }, from..to, angled);
                }
                // A link can have a picture for its words: `[![](a.png)](b.md)`.
                i = if picture || !shown[i + 1..from].windows(2).any(|two| two == b"![") { behind } else { i + 1 };
            }
            None => i += 1,
        }
    }
}

/// Every `[[…]]`, from its first bracket to behind its last.
fn wiki_links(mask: &[u8]) -> Vec<(usize, usize)> {
    let mut all = Vec::new();
    let mut i = 0;
    while let Some(start) = find(mask, b"[[", i) {
        let end = start + 2 + run(mask, start + 2, |c| !matches!(c, b'[' | b']' | b'\n'));
        if mask.get(end..).is_some_and(|rest| rest.starts_with(b"]]")) {
            all.push((start, end + 2));
            i = end + 2;
        } else {
            i = start + 1;
        }
    }
    all
}

/// Behind an odd number of backslashes. The `!` of an embed stands before the link.
fn is_escaped(text: &[u8], at: usize) -> bool {
    text[..at].iter().rev().take_while(|c| **c == b'\\').count() % 2 == 1
}

fn is_internal(url: &str) -> bool {
    let url = url.trim();
    let scheme = url.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))).next();
    let scheme = scheme.unwrap_or_default();
    let has_one = scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && url[scheme.len()..].starts_with(':');
    !url.starts_with("//") && !has_one
}

/// For every `[` the `]` that closes it, on one line.
fn brackets(mask: &[u8]) -> HashMap<usize, usize> {
    let (mut closes, mut open) = (HashMap::new(), Vec::new());
    let mut i = 0;
    while i < mask.len() {
        match mask[i] {
            b'\\' => i += 1,
            b'\n' => open.clear(),
            b'[' => open.push(i),
            b']' => _ = open.pop().map(|from| closes.insert(from, i)),
            _ => {}
        }
        i += 1;
    }
    closes
}

/// An address cannot be longer: more is looked through in vain for each `](` of a row.
const LONGEST_ADDRESS: usize = 4000;

/// The address that begins behind the `(`, and what is behind the `)`.
fn address(mask: &[u8], open: usize) -> Option<(usize, usize, usize)> {
    let near = &mask[..mask.len().min(open + LONGEST_ADDRESS)];
    let skip = |from: usize| from + run(near, from, is_blank);
    let mut from = skip(open);
    let to;
    let mut k;
    if near.get(from) == Some(&b'<') {
        from += 1;
        to = from + run(near, from, |c| !matches!(c, b'>' | b'\n'));
        if near.get(to) != Some(&b'>') {
            return None;
        }
        k = skip(to + 1);
    } else {
        let (mut depth, mut i) = (0, from);
        while let Some(c) = near.get(i) {
            match c {
                b'\\' => i += 1,
                b' ' | b'\t' | b'\n' => break,
                b'(' => depth += 1,
                b')' if depth == 0 => break,
                b')' => depth -= 1,
                _ => {}
            }
            i += 1;
        }
        to = i.min(near.len());
        k = skip(to);
    }
    if let Some(quote @ (b'"' | b'\'' | b'(')) = near.get(k) {
        let quote = if *quote == b'(' { b')' } else { *quote };
        k = skip(find(near, &[quote], k + 1)? + 1);
    }
    (near.get(k) == Some(&b')')).then_some((from, to, k + 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> Vec<(Way, &str)> {
        places(text).into_iter().map(|place| (place.way, &text[place.inner])).collect()
    }

    #[test]
    fn finds_links_where_the_app_does() {
        let text = "# Head\r\n[[A]] ![[p.png|100]] \\[[No]] `[[code]]` %%[[hidden]]%% [[B#Part|b]] [[#Here]]\n\
            [x](Notes/My%20plan.md#Next) [y](<a b.pdf> \"t\") ![z](z.png) [w](https://example.com) [m](mailto:x)\n\
            $$ [[math]] $$ <!-- [[gone]] -->\n```\n[[C]]\n```\n[![](k.png)](k.md) ^[foot](n.md)\n\n\
            [one]: One.md \"t\"\n  [two]: <Two two.md>\n[^3]: Three.md\n[four]: https://example.com\n    [five]: code\n";
        use Way::*;
        assert_eq!(
            found(text),
            [
                (Wiki, "A"),
                (Embed, "p.png|100"),
                (Wiki, "B#Part|b"),
                (Wiki, "#Here"),
                (Url, "Notes/My%20plan.md#Next"),
                (Url, "a b.pdf"),
                (Picture, "z.png"),
                (Picture, "k.png"),
                (Url, "k.md"),
                (Url, "One.md"),
                (Url, "Two two.md"),
            ]
        );
    }

    /// Signs that open and close things, in every order: no panic, and every place is
    /// one where a text can be cut.
    #[test]
    fn takes_any_text() {
        let signs = [
            "%%", "`", "```", "~~~", "$$", "<!--", "-->", "\n", "> ", "- ", "[[", "]]", "](", ")", "#ä", "\t", "é",
            "\\", "[", "]", "]:", "<", ">", "!",
        ];
        let mut seed = 7_u64;
        for _ in 0..20_000 {
            let mut text = String::new();
            for _ in 0..12 {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                text.push_str(signs[(seed >> 33) as usize % signs.len()]);
            }
            let mut before = 0;
            for place in places(&text) {
                assert!(text.get(place.inner.clone()).is_some() && place.inner.start >= before, "{text:?}");
                before = place.inner.start;
            }
        }
    }
}
