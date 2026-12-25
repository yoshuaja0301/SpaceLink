//! What the text of a note says and what only looks like it: links and tags are
//! none in code, in formulas and in hidden text.
//!
//! The rules of `src/core/markdown/parse.ts`, and in its order, since a table has
//! to have the links and tags the app has. `text.rs` reads more roughly, which is
//! enough for a search.
//!
//! Everything goes by bytes: each sign that means something is ASCII, and what is
//! taken out is filled byte for byte, so that every place stays where it is.

use std::collections::HashMap;

use crate::front::is_space;

/// Stands where a comment was taken out from beside other text. No text in UTF-8
/// has this byte.
pub(crate) const GAP: u8 = 0xff;

/// What a note holds outside of code and hidden text.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Found {
    /// What stands in `[[…]]`, up to a `|` or `#`.
    pub(crate) links: Vec<String>,
    /// What stands in `![[…]]`.
    pub(crate) embeds: Vec<String>,
    /// The addresses of Markdown links into the vault.
    pub(crate) urls: Vec<String>,
    /// Without their `#`, each once whatever its capitals.
    pub(crate) tags: Vec<String>,
}

/* ---- lines ---- */

fn at(text: &[u8], i: usize) -> u8 {
    text.get(i).copied().unwrap_or(b'\n')
}

const fn is_blank(c: u8) -> bool {
    matches!(c, b' ' | b'\t')
}

/// Also past the end.
fn blank_at(text: &[u8], i: usize) -> bool {
    matches!(at(text, i), b' ' | b'\t' | b'\n' | b'\r')
}

fn line_end(text: &[u8], from: usize) -> usize {
    find(text, b"\n", from).unwrap_or(text.len())
}

fn find(text: &[u8], what: &[u8], from: usize) -> Option<usize> {
    let rest = text.get(from..)?;
    rest.windows(what.len()).position(|part| part == what).map(|at| from + at)
}

/// How many of these signs stand there in a row.
fn run(text: &[u8], from: usize, is: impl Fn(u8) -> bool) -> usize {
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
            let name = run(text, j + 2, |c| !matches!(c, b']' | b'\n'));
            let is_word = std::str::from_utf8(&text[j + 2..j + 2 + name]).is_ok_and(|name| !name.contains(is_space));
            name > 0 && is_word && at(text, j + 2 + name) == b']' && at(text, j + 3 + name) == b':'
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
            let own = std::str::from_utf8(rest).unwrap_or_default().trim_start_matches(is_space);
            let blanks = rest.len() - own.len();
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
    let filled: Vec<u8> = line[from..].iter().map(|c| if *c == GAP { b' ' } else { *c }).collect();
    let filled = std::str::from_utf8(&filled).unwrap_or_default();
    // The app marks a gap with this sign, so there one in the note is a gap as well.
    let shown = filled.trim_end_matches(|c: char| is_space(c) || c == '\u{fdd0}').as_bytes();
    // A bullet with nothing behind it keeps its gap: a bare `-` under a line of
    // text would make a heading of that line.
    let indent = run(shown, 0, is_blank);
    if !shown.is_empty() && marker(shown, indent) == shown.len() - indent && shown.len() > indent {
        return;
    }
    let keeps = from + shown.len();
    let mark = "\u{fdd0}".as_bytes();
    let signs: Vec<usize> = (keeps..line.len()).filter(|at| line[*at..].starts_with(mark)).collect();
    signs.into_iter().for_each(|at| line[at..at + mark.len()].fill(GAP));
    line[keeps..].iter_mut().filter(|c| **c == GAP).for_each(|c| *c = b' ');
}

/// The bytes as text again, as a reader sees them: without the gaps, and with one
/// space for the two around one.
pub(crate) fn seen(bytes: &[u8]) -> String {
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

/// Each line twice, with every byte in its place: only what is no code and no hidden
/// text, and what is shown of it, for `seen`.
pub(crate) fn lines(body: &str) -> Vec<(Vec<u8>, Vec<u8>)> {
    let shown = hide_comments(body);
    let mask = masked(&shown);
    let of = |text: &[u8]| text.split(|c| *c == b'\n').map(|line| chomp(line).to_vec()).collect::<Vec<_>>();
    of(&mask).into_iter().zip(of(&shown)).collect()
}

/// Whether code from one place to the other would run out of its paragraph.
fn crosses_a_block(text: &[u8], from: usize, to: usize) -> bool {
    (from..to).filter(|i| text[*i] == b'\n').any(|i| {
        let j = i + 1 + run(text, i + 1, is_blank);
        blank_at(text, j) || starts_block(text, j)
    })
}

/* ---- what is found ---- */

/// The links and tags of a note's text below its properties.
pub(crate) fn found(body: &str) -> Found {
    let mut found = Found::default();
    if !body.contains("[[") && !body.contains("](") && !body.contains('#') {
        return found;
    }
    let shown = hide_comments(body);
    let mask = masked(&shown);
    let wikis = wiki_links(&mask);
    for (start, end) in &wikis {
        if is_escaped(&mask, *start) {
            continue;
        }
        let inner = seen(&mask[start + 2..end - 2]);
        let link = inner.split('|').next().unwrap_or_default();
        let (target, part) = link.split_once('#').unwrap_or((link, ""));
        // `[[#Part]]` leads to the note itself.
        if target.trim().is_empty() && part.trim().trim_start_matches('^').trim().is_empty() {
            continue;
        }
        let embeds = *start > 0 && mask[start - 1] == b'!';
        let list = if embeds { &mut found.embeds } else { &mut found.links };
        list.push(target.trim().to_string());
    }
    urls(&shown, &mask, &mut found.urls);
    tags(&mask, &wikis, &mut found.tags);
    found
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

/// The addresses of `[text](address)`, but not those of pictures.
fn urls(shown: &[u8], mask: &[u8], out: &mut Vec<String>) {
    if find(mask, b"](", 0).is_none() {
        return;
    }
    let mut i = 0;
    let closes = brackets(mask);
    while i < mask.len() {
        if mask[i] != b'[' || (i > 0 && mask[i - 1] == b'!') {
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
        match end.and_then(|end| address(mask, end + 2)) {
            Some((from, to, behind)) => {
                let url = seen(&shown[from..to]);
                if is_internal(&url) {
                    out.push(url);
                }
                i = behind;
            }
            None => i += 1,
        }
    }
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

fn tags(mask: &[u8], wikis: &[(usize, usize)], out: &mut Vec<String>) {
    let mut known = std::collections::HashSet::new();
    let mut i = 0;
    while let Some(hash) = find(mask, b"#", i) {
        i = hash + 1;
        let end = i + run(mask, i, |c| c >= 0x80 && c != GAP || c.is_ascii_alphanumeric() || b"_/-".contains(&c));
        let rest = std::str::from_utf8(&mask[i..end]).unwrap_or_default();
        let long = rest.find(|c: char| !(c.is_alphanumeric() || "_/-".contains(c))).unwrap_or(rest.len());
        let tag = &rest[..long];
        let before = std::str::from_utf8(&mask[hash.saturating_sub(4)..hash]).ok();
        let before =
            before.or_else(|| (1..4).find_map(|n| std::str::from_utf8(&mask[hash.checked_sub(n)?..hash]).ok()));
        let before = before.and_then(|text| text.chars().next_back());
        i += long;
        if before.is_some_and(|c| c.is_alphanumeric() || r"/\.-&=?%#".contains(c)) {
            continue;
        }
        let tag = tag.trim_end_matches(['-', '/', '_']);
        let is_anchor = hash > 1 && &mask[hash - 2..hash] == b"](";
        if tag.is_empty() || tag.chars().all(char::is_numeric) || is_anchor {
            continue;
        }
        let nth = wikis.partition_point(|(_, end)| *end <= hash);
        if wikis.get(nth).is_some_and(|(start, _)| *start <= hash) {
            continue;
        }
        if known.insert(tag.to_lowercase()) {
            out.push(tag.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(text: &str) -> String {
        String::from_utf8(hide_comments(text).into_iter().map(|c| if c == GAP { b'_' } else { c }).collect()).unwrap()
    }

    #[test]
    fn hides_comments_as_the_app_does() {
        for (text, expected) in [
            ("a %%b%% c", "a _____ c"),
            ("a %%b%%", "a      "),
            ("`%%` a %%", "`%%` a %%"),
            ("> a %%b\n> c%% d", "> a    \n> ___ d"),
            ("```\n%%a%%\n```\n%%b%%", "```\n%%a%%\n```\n     "),
            ("- %%a%%", "- _____"),
            ("%%a", "%%a"),
            ("$$\n%%\n\n%%\n$$\n%%x%% y", "$$\n%%\n\n%%\n$$\n_____ y"),
            ("    %%a%%\n", "    %%a%%\n"),
            ("- a\n\n    %%b%% c\n", "- a\n\n    _____ c\n"),
        ] {
            assert_eq!(shown(text), expected, "{text}");
        }
    }

    #[test]
    fn finds_links_and_tags_as_the_app_does() {
        let text = "# Head\n[[A]] ![[p.png|100]] \\[[No]] `[[code]]` %%[[hidden]]%% [[B#Part|b]] [[#Here]] [[ ]]\n\
            [x](Notes/My%20plan.md#Next) [y](<a b.pdf> \"t\") ![z](z.png) [w](https://example.com) [m](mailto:x)\n\
            #work #Work #1 a#no (#yes/) [q](#anchor) <!-- #gone --> $$ #math $$ #größe/x-\n\
            ```\n[[C]] #code\n```\n[[A]](b.md) ^[foot](n.md)\n";
        let found = found(text);
        assert_eq!(found.links, ["A", "B", "", "A"]);
        assert_eq!(found.embeds, ["p.png"]);
        assert_eq!(found.urls, ["Notes/My%20plan.md#Next", "a b.pdf", "#anchor"]);
        assert_eq!(found.tags, ["work", "yes", "größe/x"]);
    }

    /// Signs that open and close things, in every order: no panic, and no byte moves.
    #[test]
    fn takes_any_text() {
        let signs = [
            "%%", "`", "```", "~~~", "$$", "<!--", "-->", "\n", "> ", "- ", "[[", "]]", "](", ")", "#ä", "\t", "é",
            "\\", "[", "]",
        ];
        let mut seed = 7_u64;
        for _ in 0..20_000 {
            let mut text = String::new();
            for _ in 0..12 {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                text.push_str(signs[(seed >> 33) as usize % signs.len()]);
            }
            assert_eq!(hide_comments(&text).len(), text.len());
            found(&text);
        }
    }
}
