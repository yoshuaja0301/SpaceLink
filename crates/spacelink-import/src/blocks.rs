//! Which lines of a note are a definition: `[name]: address`. That depends on every
//! block before them, as `[Anna]: too late` in the middle of a paragraph is what
//! somebody said, and in code it is code.
//!
//! The app asks its reading view (`definitionLines` in `src/core/markdown/render.ts`).
//! These are the same rules, those of markdown-it with the footnotes and formulas of
//! the app, without what they make of a block. `src/core/markdown/definition-cases.json`
//! holds both to the same answers.

use std::ops::Range;

use crate::text::{at, find, is_blank, run};

/// How deep quotes and lists are read.
const DEEPEST: usize = 100;

/// What is being read when a line may begin another block.
#[derive(Clone, Copy, PartialEq)]
enum Within {
    Paragraph,
    Definition,
    Quote,
    Table,
    List,
}

/// Where the text of a line is, without what it stands in, and how far in.
#[derive(Clone, Copy)]
struct Line {
    text: usize,
    end: usize,
    /// The columns before that. Below zero: it goes on with a paragraph of the quote before it.
    column: isize,
    /// The columns of the quote signs before those, which a tab counts from.
    before: isize,
}

struct Blocks<'t> {
    src: &'t [u8],
    lines: Vec<Line>,
    /// Behind the last line of the quote that is read.
    last: usize,
    indent: isize,
    list_indent: isize,
    depth: usize,
    found: Vec<(Range<usize>, bool)>,
}

/// The address of every definition, and whether it stands in `<…>`. `src` has no `\r`.
pub(crate) fn definitions(src: &[u8]) -> Vec<(Range<usize>, bool)> {
    if find(src, b"]:", 0).is_none() {
        return Vec::new();
    }
    let mut lines = Vec::new();
    let mut start = 0;
    for line in src.split(|c| *c == b'\n') {
        let blanks = run(line, 0, is_blank);
        let column = columns(&line[..blanks], 0, 0);
        lines.push(Line { text: start + blanks, end: start + line.len(), column, before: 0 });
        start += line.len() + 1;
    }
    let last = lines.len();
    lines.push(Line { text: src.len(), end: src.len(), column: 0, before: 0 });
    let mut blocks = Blocks { src, lines, last, indent: 0, list_indent: -1, depth: 0, found: Vec::new() };
    blocks.read(0, last);
    blocks.found
}

/// The column behind these blanks: a tab reaches to the next fourth one, counted from `before`.
fn columns(blanks: &[u8], from: isize, before: isize) -> isize {
    blanks.iter().fold(from, |to, c| to + if *c == b'\t' { 4 - (to + before) % 4 } else { 1 })
}

impl<'t> Blocks<'t> {
    fn text(&self, line: usize) -> &'t [u8] {
        let Line { text, end, .. } = self.lines[line];
        self.src.get(text..end).unwrap_or_default()
    }

    fn is_empty(&self, line: usize) -> bool {
        self.lines[line].text >= self.lines[line].end
    }

    /// Indented as code.
    fn is_far(&self, line: usize) -> bool {
        self.lines[line].column - self.indent >= 4
    }

    /// Read the blocks from `line` on; gives the line where they stop.
    fn read(&mut self, mut line: usize, end: usize) -> usize {
        while line < end {
            while line < self.last && self.is_empty(line) {
                line += 1;
            }
            if line >= end || self.lines[line].column < self.indent {
                break;
            }
            if self.depth >= DEEPEST {
                return end;
            }
            line = self.block(line, end);
            if line < end && self.is_empty(line) {
                line += 1;
            }
        }
        line
    }

    /// Behind the block that begins at `line`.
    fn block(&mut self, line: usize, end: usize) -> usize {
        if let Some(columns) = self.table(line, end) {
            return self.rows(line + 2, end, columns);
        }
        if self.is_far(line) {
            return self.code(line, end);
        }
        let text = self.text(line);
        if let Some(behind) = self.formula(line, end) {
            behind
        } else if is_fence(text) {
            self.fence(line, end)
        } else if text[0] == b'>' {
            self.quote(line, end)
        } else if is_rule(text) {
            line + 1
        } else if self.is_item(line, false) {
            self.list(line, end)
        } else if is_footnote(text) {
            (line + 1..end).find(|next| self.is_empty(*next) || is_footnote(self.text(*next))).unwrap_or(end)
        } else if let Some(behind) = self.definition(line) {
            behind
        } else if let Some(html) = Html::of(text) {
            self.html(line, end, html)
        } else if is_heading(text) {
            line + 1
        } else {
            self.paragraph(line, end)
        }
    }

    /// Whether another block begins at `line`, though the one before it is not over.
    fn begins(&mut self, line: usize, end: usize, within: Within) -> bool {
        if matches!(within, Within::Paragraph | Within::Definition) && self.table(line, end).is_some() {
            return true;
        }
        if self.is_far(line) {
            return false;
        }
        let text = self.text(line);
        let always = is_fence(text) || text.first() == Some(&b'>') || is_rule(text) || is_footnote(text);
        let unless_list = || {
            let html = Html::of(text).is_some_and(|html| html != Html::Tag);
            html || is_heading(text) || self.is_item(line, within == Within::Paragraph)
        };
        always || self.formula(line, end).is_some() || (within != Within::List && unless_list())
    }

    /* ---- one by one ---- */

    fn paragraph(&mut self, line: usize, end: usize) -> usize {
        let mut next = line + 1;
        while next < end && !self.is_empty(next) {
            let Line { column, .. } = self.lines[next];
            if column - self.indent <= 3 {
                if column >= self.indent && is_underline(self.text(next)) {
                    return next + 1;
                }
                if column >= 0 && self.begins(next, end, Within::Paragraph) {
                    break;
                }
            }
            next += 1;
        }
        next
    }

    fn code(&self, line: usize, end: usize) -> usize {
        let mut last = line + 1;
        for next in line + 1..end {
            if self.is_empty(next) {
                continue;
            }
            if !self.is_far(next) {
                break;
            }
            last = next + 1;
        }
        last
    }

    fn fence(&self, line: usize, end: usize) -> usize {
        let sign = self.text(line)[0];
        let long = run(self.text(line), 0, |c| c == sign);
        for next in line + 1..end {
            let text = self.text(next);
            if !text.is_empty() && self.lines[next].column < self.indent {
                return next;
            }
            let same = run(text, 0, |c| c == sign);
            if !self.is_far(next) && same >= long && text[same..].iter().all(|c| is_blank(*c)) {
                return next + 1;
            }
        }
        end
    }

    /// Behind `$$…$$`, over blank lines too.
    fn formula(&self, line: usize, end: usize) -> Option<usize> {
        let first = self.text(line).strip_prefix(b"$$")?;
        let ends = |text: &[u8]| text.trim_ascii_end().ends_with(b"$$");
        if ends(first) {
            return Some(line + 1);
        }
        (line + 1..end).find(|next| ends(self.text(*next))).map(|next| next + 1)
    }

    fn html(&self, line: usize, end: usize, html: Html) -> usize {
        if html.ends(self.text(line)) {
            return line + 1;
        }
        for next in line + 1..end {
            if self.lines[next].column < self.indent && (html.ends(b"") || !self.is_empty(next)) {
                return next;
            }
            if html.ends(self.text(next)) {
                return if self.is_empty(next) { next } else { next + 1 };
            }
        }
        end
    }

    /// How many columns the table has whose head is at `line`.
    fn table(&self, line: usize, end: usize) -> Option<usize> {
        if line + 2 > end || self.lines[line + 1].column < self.indent || self.is_far(line + 1) || self.is_far(line) {
            return None;
        }
        let under = self.text(line + 1);
        let is_one = |c: &u8| matches!(c, b'|' | b'-' | b':');
        if under.len() < 2 || !is_one(&under[0]) || !under.iter().all(|c| is_one(c) || is_blank(*c)) {
            return None;
        }
        if under[0] == b'-' && is_blank(under[1]) {
            return None;
        }
        let parts: Vec<&[u8]> = under.split(|c| *c == b'|').map(<[u8]>::trim_ascii).collect();
        let mut columns = 0;
        for (nth, part) in parts.iter().enumerate() {
            if part.is_empty() && (nth == 0 || nth == parts.len() - 1) {
                continue;
            }
            let dashes = part.strip_prefix(b":").unwrap_or(part);
            let dashes = dashes.strip_suffix(b":").unwrap_or(dashes);
            if dashes.is_empty() || dashes.iter().any(|c| *c != b'-') {
                return None;
            }
            columns += 1;
        }
        let head = self.text(line);
        (columns > 0 && head.contains(&b'|') && cells(head) == columns).then_some(columns)
    }

    fn rows(&mut self, from: usize, end: usize, columns: usize) -> usize {
        // So many cells are made up for rows that are too short, and no more.
        let mut missing = 0;
        for line in from..end {
            if self.lines[line].column < self.indent
                || self.is_empty(line)
                || self.is_far(line)
                || self.begins(line, end, Within::Table)
            {
                return line;
            }
            missing += columns as isize - cells(self.text(line)) as isize;
            if missing > 65_536 {
                return line;
            }
        }
        end
    }

    fn quote(&mut self, line: usize, end: usize) -> usize {
        let mut was = Vec::new();
        let last = self.last;
        let mut is_blank_line = false;
        let mut next = line;
        while next < end && !self.is_empty(next) {
            let now = self.lines[next];
            if self.src[now.text] == b'>' && now.column >= self.indent {
                let mut start = now.text + 1;
                let mut initial = now.column + 1;
                let sign = self.src.get(start).copied().filter(|c| start < now.end && is_blank(*c));
                let mut halved = 0;
                if sign == Some(b' ') || (sign == Some(b'\t') && (now.before + initial) % 4 == 3) {
                    start += 1;
                    initial += 1;
                } else if sign.is_some() {
                    // The first column of the tab belongs to the `>`.
                    halved = 1;
                }
                let blanks = run(&self.src[..now.end], start, is_blank);
                let column = columns(&self.src[start..start + blanks], initial, now.before + halved) - initial;
                was.push(now);
                self.lines[next] = Line {
                    text: start + blanks,
                    end: now.end,
                    column,
                    before: now.column + 1 + isize::from(sign.is_some()),
                };
                is_blank_line = start + blanks >= now.end;
            } else if is_blank_line {
                break;
            } else if self.begins(next, end, Within::Quote) {
                self.last = next;
                if self.indent != 0 {
                    was.push(now);
                    self.lines[next].column -= self.indent;
                }
                break;
            } else {
                was.push(now);
                self.lines[next].column = -1;
            }
            next += 1;
        }
        let indent = std::mem::replace(&mut self.indent, 0);
        self.depth += 1;
        let behind = self.read(line, next);
        self.depth -= 1;
        self.indent = indent;
        self.last = last;
        self.lines[line..line + was.len()].copy_from_slice(&was);
        behind
    }

    /// Whether an item of a list begins there. In the middle of a paragraph only one
    /// with a text, and with the number 1.
    fn is_item(&self, line: usize, ends_paragraph: bool) -> bool {
        let Line { column, .. } = self.lines[line];
        if self.list_indent >= 0 && column - self.list_indent >= 4 && column < self.indent {
            return false;
        }
        let text = self.text(line);
        let Some(long) = item_mark(text) else { return false };
        if !ends_paragraph || column < self.indent {
            return true;
        }
        let number = &text[..long - 1];
        let first =
            number.is_empty() || (number.ends_with(b"1") && number[..number.len() - 1].iter().all(|c| *c == b'0'));
        first && text[long..].iter().any(|c| !is_blank(*c))
    }

    fn list(&mut self, line: usize, end: usize) -> usize {
        let mut next = line;
        let Some(mut long) = item_mark(self.text(line)) else { return line + 1 };
        let is_numbered = long > 1;
        let sign = self.text(line)[long - 1];
        while next < end {
            let now = self.lines[next];
            let initial = now.column + long as isize;
            let blanks = run(&self.src[..now.end], now.text + long, is_blank);
            let text = now.text + long + blanks;
            let column = columns(&self.src[now.text + long..text], initial, now.before);
            let further = if text >= now.end || column - initial > 4 { 1 } else { column - initial };
            let list_indent = std::mem::replace(&mut self.list_indent, self.indent);
            self.indent = initial + further;
            self.lines[next].text = text;
            self.lines[next].column = column;
            self.depth += 2;
            let behind =
                if text >= now.end && self.is_empty(next + 1) { (next + 2).min(end) } else { self.read(next, end) };
            self.depth -= 2;
            self.indent = std::mem::replace(&mut self.list_indent, list_indent);
            self.lines[next].text = now.text;
            self.lines[next].column = now.column;
            next = behind;
            if next >= end
                || self.lines[next].column < self.indent
                || self.is_far(next)
                || self.begins(next, end, Within::List)
            {
                break;
            }
            match item_mark(self.text(next)) {
                Some(other) if (other > 1) == is_numbered && self.text(next)[other - 1] == sign => long = other,
                _ => break,
            }
        }
        next
    }

    /// Behind the definition that begins at `line`, if one does.
    fn definition(&mut self, line: usize) -> Option<usize> {
        if self.text(line).first() != Some(&b'[') {
            return None;
        }
        // The text as far as it is needed, and where each byte of it stands.
        let mut said = Said { text: Vec::new(), from: Vec::new(), next: line };
        said.add(self);

        let mut i = 1;
        loop {
            match said.text.get(i)? {
                b'[' => return None,
                b']' => break,
                b'\n' => _ = said.more(self),
                b'\\' => {
                    i += 1;
                    if said.text.get(i) == Some(&b'\n') {
                        said.more(self);
                    }
                }
                _ => {}
            }
            i += 1;
        }
        if String::from_utf8_lossy(&said.text[1..i]).trim().is_empty() || said.text.get(i + 1) != Some(&b':') {
            return None;
        }
        let start = said.past_blanks(i + 2, self);
        let (address, angled, stop) = destination(&said.text, start)?;
        if is_barred(&said.text[address.clone()]) {
            return None;
        }
        let mut behind = said.next;
        let is_end = |text: &[u8], from: usize| {
            let from = from + run(text, from, is_blank);
            from >= text.len() || text[from] == b'\n'
        };
        // A title may be on the next line, and go on over more.
        let title = said.past_blanks(stop, self);
        match said.title(title, self).filter(|_| title > stop) {
            Some(stop) if is_end(&said.text, stop) => behind = said.next,
            // `""` with words behind it is taken for one all the same.
            Some(stop) if stop == title + 2 => return None,
            _ if is_end(&said.text, stop) => {}
            _ => return None,
        }
        // `\` before the end of a line takes that in.
        let long = run(&said.text[..address.end], address.start, |c| c != b'\n');
        if long > 0 {
            let from = said.from[address.start];
            self.found.push((from..from + long, angled));
        }
        Some(behind)
    }
}

/// The text of a definition, which is read on a line at a time.
struct Said {
    text: Vec<u8>,
    from: Vec<usize>,
    /// The line that was not read yet.
    next: usize,
}

impl Said {
    fn add(&mut self, blocks: &Blocks) {
        let Line { text, end, .. } = blocks.lines[self.next];
        let end = (end + 1).min(blocks.src.len());
        self.text.extend_from_slice(&blocks.src[text..end]);
        self.from.extend(text..end);
        self.next += 1;
    }

    /// The next line too, if it is of the same paragraph.
    fn more(&mut self, blocks: &mut Blocks) -> bool {
        if self.next >= blocks.last || blocks.is_empty(self.next) {
            return false;
        }
        let Line { column, .. } = blocks.lines[self.next];
        let goes_on = column - blocks.indent > 3 || column < 0;
        if !goes_on && blocks.begins(self.next, blocks.last, Within::Definition) {
            return false;
        }
        self.add(blocks);
        true
    }

    fn past_blanks(&mut self, mut i: usize, blocks: &mut Blocks) -> usize {
        while let Some(c) = self.text.get(i) {
            match c {
                b'\n' => _ = self.more(blocks),
                b' ' | b'\t' => {}
                _ => break,
            }
            i += 1;
        }
        i
    }

    /// Behind the title that begins at `start`.
    fn title(&mut self, start: usize, blocks: &mut Blocks) -> Option<usize> {
        let open = *self.text.get(start)?;
        let close = match open {
            b'"' | b'\'' => open,
            b'(' => b')',
            _ => return None,
        };
        let mut i = start + 1;
        loop {
            while let Some(c) = self.text.get(i) {
                match *c {
                    c if c == close => return Some(i + 1),
                    b'(' if close == b')' => return None,
                    b'\\' if i + 1 < self.text.len() => i += 1,
                    _ => {}
                }
                i += 1;
            }
            if !self.more(blocks) {
                return None;
            }
        }
    }
}

/// The address at `start`, whether it stands in `<…>`, and what is behind it.
fn destination(text: &[u8], start: usize) -> Option<(Range<usize>, bool, usize)> {
    let mut i = start;
    if text.get(i) == Some(&b'<') {
        i += 1;
        loop {
            match text.get(i)? {
                b'\n' | b'<' => return None,
                b'>' => return Some((start + 1..i, true, i + 1)),
                b'\\' if i + 1 < text.len() => i += 1,
                _ => {}
            }
            i += 1;
        }
    }
    let mut depth = 0;
    while let Some(c) = text.get(i) {
        match c {
            0..=b' ' | 0x7f => break,
            b'\\' if text.get(i + 1).is_some_and(|c| *c != b' ') => i += 1,
            b'(' => {
                depth += 1;
                if depth > 32 {
                    return None;
                }
            }
            b')' if depth == 0 => break,
            b')' => depth -= 1,
            _ => {}
        }
        i += 1;
    }
    (i > start && depth == 0).then_some((start..i, false, i))
}

/// An address the reading view makes no link of.
fn is_barred(address: &[u8]) -> bool {
    let low = address.trim_ascii().to_ascii_lowercase();
    let pictures: [&[u8]; 4] = [b"data:image/gif;", b"data:image/png;", b"data:image/jpeg;", b"data:image/webp;"];
    let barred: [&[u8]; 4] = [b"vbscript:", b"javascript:", b"file:", b"data:"];
    barred.iter().any(|one| low.starts_with(one)) && !pictures.iter().any(|one| low.starts_with(one))
}

/* ---- what a line begins with ---- */

fn is_fence(text: &[u8]) -> bool {
    let sign = at(text, 0);
    let long = run(text, 0, |c| c == sign);
    long >= 3 && (sign == b'~' || (sign == b'`' && !text[long..].contains(&b'`')))
}

/// `---`, `* * *`
fn is_rule(text: &[u8]) -> bool {
    let sign = at(text, 0);
    matches!(sign, b'*' | b'-' | b'_')
        && text.iter().all(|c| *c == sign || is_blank(*c))
        && text.iter().filter(|c| **c == sign).count() >= 3
}

fn is_underline(text: &[u8]) -> bool {
    let sign = at(text, 0);
    let long = run(text, 0, |c| c == sign);
    matches!(sign, b'-' | b'=') && text[long..].iter().all(|c| is_blank(*c))
}

fn is_heading(text: &[u8]) -> bool {
    let long = run(text, 0, |c| c == b'#');
    (1..=6).contains(&long) && text.get(long).is_none_or(|c| is_blank(*c))
}

/// `[^1]:`
fn is_footnote(text: &[u8]) -> bool {
    let Some(rest) = text.strip_prefix(b"[^") else { return false };
    let Some(end) = rest.iter().position(|c| *c == b']') else { return false };
    let name = String::from_utf8_lossy(&rest[..end]);
    end > 0 && !name.contains(char::is_whitespace) && rest.get(end + 1) == Some(&b':')
}

/// How long the `-` or `12.` is that begins an item.
fn item_mark(text: &[u8]) -> Option<usize> {
    let digits = run(text, 0, |c| c.is_ascii_digit());
    let sign = *text.get(digits)?;
    let is_one =
        if digits == 0 { matches!(sign, b'-' | b'+' | b'*') } else { digits < 10 && matches!(sign, b'.' | b')') };
    (is_one && text.get(digits + 1).is_none_or(|c| is_blank(*c))).then_some(digits + 1)
}

/// How many cells a row of a table has.
fn cells(row: &[u8]) -> usize {
    let row = String::from_utf8_lossy(row);
    let row = row.trim().as_bytes();
    let mut bars = Vec::new();
    for (i, c) in row.iter().enumerate() {
        if *c == b'|' && (i == 0 || row[i - 1] != b'\\') {
            bars.push(i);
        }
    }
    let mut count = bars.len() + 1;
    if bars.first() == Some(&0) {
        count -= 1;
    }
    if count > 0 && (row.is_empty() || bars.last() == Some(&(row.len() - 1))) {
        count -= 1;
    }
    count
}

/* ---- HTML ---- */

/// What begins a block of HTML, which decides where that ends.
#[derive(Clone, Copy, PartialEq)]
enum Html {
    /// `<pre>`, `<script>`: what is in it is no Markdown.
    Raw,
    Comment,
    Question,
    Letter,
    Data,
    Block,
    /// Any other tag alone on its line. It cannot end a paragraph.
    Tag,
}

const RAW: [&str; 4] = ["script", "pre", "style", "textarea"];
const BLOCKS: &str = " address article aside base basefont blockquote body caption center col colgroup dd details \
    dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html \
    iframe legend li link main menu menuitem nav noframes ol optgroup option p param search section summary table \
    tbody td tfoot th thead title tr track ul ";

const fn is_space(c: u8) -> bool {
    matches!(c, b' ' | b'\t'..=b'\r')
}

impl Html {
    fn of(text: &[u8]) -> Option<Html> {
        let rest = text.strip_prefix(b"<")?;
        let word = |from: usize| {
            let long = run(rest, from, |c| c.is_ascii_alphanumeric());
            (
                String::from_utf8_lossy(&rest[from..from + long]).to_ascii_lowercase(),
                rest.get(from + long..).unwrap_or_default(),
            )
        };
        let (name, behind) = word(0);
        if RAW.contains(&name.as_str()) && behind.first().is_none_or(|c| is_space(*c) || *c == b'>') {
            return Some(Html::Raw);
        }
        if rest.starts_with(b"!--") {
            return Some(Html::Comment);
        }
        if rest.starts_with(b"?") {
            return Some(Html::Question);
        }
        if rest.starts_with(b"![CDATA[") {
            return Some(Html::Data);
        }
        if rest.starts_with(b"!") {
            return rest.get(1).filter(|c| c.is_ascii_alphabetic()).map(|_| Html::Letter);
        }
        let (name, behind) = word(usize::from(rest.starts_with(b"/")));
        let ends = behind.first().is_none_or(|c| is_space(*c) || *c == b'>') || behind.starts_with(b"/>");
        if !name.is_empty() && ends && BLOCKS.contains(&format!(" {name} ")) {
            return Some(Html::Block);
        }
        is_whole_tag(rest).then_some(Html::Tag)
    }

    fn ends(self, text: &[u8]) -> bool {
        match self {
            Html::Raw => {
                let low = text.to_ascii_lowercase();
                RAW.iter().any(|name| find(&low, format!("</{name}>").as_bytes(), 0).is_some())
            }
            Html::Comment => find(text, b"-->", 0).is_some(),
            Html::Question => find(text, b"?>", 0).is_some(),
            Html::Letter => text.contains(&b'>'),
            Html::Data => find(text, b"]]>", 0).is_some(),
            Html::Block | Html::Tag => text.is_empty(),
        }
    }
}

/// Whether a line is one tag and nothing else, without its `<`.
fn is_whole_tag(text: &[u8]) -> bool {
    let is_name = |c: u8| c.is_ascii_alphanumeric() || c == b'-';
    let spaces = |from: usize| from + run(text, from, is_space);
    let closes = text.first() == Some(&b'/');
    let mut i = usize::from(closes);
    if !text.get(i).is_some_and(u8::is_ascii_alphabetic) {
        return false;
    }
    i += run(text, i, is_name);
    loop {
        let from = spaces(i);
        let long = run(text, from, |c| is_name(c) || matches!(c, b'_' | b':' | b'.'));
        if closes || from == i || long == 0 || !(text[from].is_ascii_alphabetic() || matches!(text[from], b'_' | b':'))
        {
            break;
        }
        i = from + long;
        let equals = spaces(i);
        if text.get(equals) != Some(&b'=') {
            continue;
        }
        let value = spaces(equals + 1);
        i = match text.get(value) {
            Some(quote @ (b'"' | b'\'')) => match find(text, &[*quote], value + 1) {
                Some(end) => end + 1,
                None => return false,
            },
            _ => {
                let long = run(text, value, |c| c > b' ' && !matches!(c, b'"' | b'\'' | b'=' | b'<' | b'>' | b'`'));
                if long == 0 {
                    return false;
                }
                value + long
            }
        };
    }
    i = spaces(i);
    if !closes && text.get(i) == Some(&b'/') {
        i += 1;
    }
    text.get(i) == Some(&b'>') && spaces(i + 1) >= text.len()
}

#[cfg(test)]
mod tests {
    use crate::text::{Way, places};

    #[derive(serde::Deserialize)]
    struct Case {
        text: String,
        found: Vec<String>,
    }

    /// What the reading view of the app takes as a definition is one here, and nothing else.
    /// `DEFINITION_CASES` names a file with more of them, written by `linkPlaces.test.ts`.
    #[test]
    fn finds_the_definitions_the_app_does() {
        let mut texts = vec![include_str!("../../../src/core/markdown/definition-cases.json").to_string()];
        texts.extend(std::env::var("DEFINITION_CASES").ok().map(|path| std::fs::read_to_string(path).unwrap()));
        for text in texts {
            let cases: Vec<Case> = serde_json::from_str(&text).unwrap();
            let mut wrong = 0;
            for Case { text, found } in &cases {
                let is: Vec<&str> = places(text)
                    .into_iter()
                    .filter(|place| place.way == Way::Url && !place.broken)
                    .map(|place| &text[place.inner])
                    .collect();
                if is != *found {
                    wrong += 1;
                    if wrong <= 5 {
                        eprintln!("{text:?}\n  wanted {found:?}\n  found  {is:?}");
                    }
                }
            }
            assert_eq!(wrong, 0, "of {}", cases.len());
        }
    }
}
