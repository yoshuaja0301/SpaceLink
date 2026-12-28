//! A canvas for an AI: its cards and arrows as text ([`show`]), and changes to
//! it by cards and arrows ([`edit`]). The AI never sees a place or a size, and
//! never the JSON.
//!
//! Nothing here knows of the vault or the server. Whoever calls it reads the
//! file, says which files the AI may read, and saves what comes out.

mod file;
mod ops;
mod place;

use std::collections::HashMap;
use std::ops::Range;

pub use file::{Canvas, Unreadable, read};
pub use ops::{Asked, Change, Edited, Ids, MOST_CHANGES, Read, changes_from, edit, ignored, is_comment};
pub(crate) use place::Placed;

use crate::memory::many;
use crate::tasks::quotable;
use crate::text;
use file::{Arrow, Card, Item, Kind};
use ops::{COLORS, is_color};

/// The path of the canvas an AI means. A name without an ending gets `.canvas`.
pub fn canvas_path(path: &str) -> Result<String, String> {
    let path = path.trim();
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    // `Offer 1.5` has no ending, `Plan.md` has.
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase()).filter(|ending| {
        (1..=8).contains(&ending.len())
            && ending.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && ending.bytes().any(|byte| byte.is_ascii_alphabetic())
    });
    let what = match ending.as_deref() {
        Some("canvas") => return Ok(path.to_string()),
        None => return Ok(format!("{path}.canvas")),
        Some("md") => "a note",
        Some("base") => "a base",
        Some(_) => "another kind of file",
    };
    Err(format!("\"{path}\" is {what}. edit_canvas changes files that end in \".canvas\"."))
}

/* ---- reading ---------------------------------------------------------- */

/// A canvas as an AI reads it.
pub struct Shown {
    /// `4 cards, 2 arrows. Those in a group are under it.`
    pub head: String,
    /// The cards and arrows: what `offset` counts in.
    pub text: String,
    /// Where each card and arrow is in `text`, in the order they come in, by
    /// [`Item::key`].
    places: Vec<(String, Range<usize>)>,
}

impl Shown {
    /// What an answer of `budget` tokens has room for from `offset` on: whole
    /// cards, or a part of one that is longer than all of it.
    pub fn part(&self, offset: usize, budget: usize) -> Range<usize> {
        let start = text::floor(&self.text, offset);
        let end = start + text::within(&self.text[start..], budget).len();
        if end == self.text.len() {
            return start..end;
        }
        let whole = self.places.iter().map(|(_, place)| place.end).take_while(|stop| *stop <= end).last();
        start..whole.filter(|stop| *stop > start).unwrap_or(end)
    }
}

/// How deep cards are indented under groups. More depth would only be there to use up the room.
const DEEPEST: usize = 10;

/// The canvas as text. `file` is that of [`Asked`]. A card's own path has to be
/// the file's to the letter, or the app would not find it either.
pub fn show(canvas: &Canvas<'_>, file: &dyn Fn(&str) -> Option<String>) -> Shown {
    let there = &|path: &str| file(path).is_some_and(|found| found == path);
    let shorts = shorts(canvas);
    let short = |id: &str| shorts.get(id).map_or("(no card)", String::as_str);
    let mut shown = Shown { head: String::new(), text: String::new(), places: Vec::new() };
    let order = in_order(&canvas.cards);
    for (nth, depth) in &order {
        let card = &canvas.cards[*nth];
        let start = shown.text.len();
        let indent = "  ".repeat(*depth.min(&DEEPEST));
        shown.text.push_str(&format!("{indent}[{}] {}\n", short(&card.item.id), said(card, &indent, there)));
        shown.places.push((card.item.key(), start..shown.text.len()));
    }
    if !canvas.arrows.is_empty() {
        shown.text.push_str("Arrows\n");
    }
    for arrow in &canvas.arrows {
        let start = shown.text.len();
        let (from, to) = (short(&arrow.from), short(&arrow.to));
        let sign = match (arrow.item.word("fromEnd") == "arrow", arrow.item.word("toEnd") == "none") {
            (false, false) => "->",
            (false, true) => "--",
            (true, false) => "<->",
            (true, true) => "<-",
        };
        let label = Some(one_line(arrow.item.word("label"))).filter(|label| !label.is_empty());
        let label = label.map(|label| format!(": {label}")).unwrap_or_default();
        let color = color_name(&arrow.item);
        shown.text.push_str(&format!("[{}] {from} {sign} {to}{label}{color}\n", short(&arrow.item.id)));
        shown.places.push((arrow.item.key(), start..shown.text.len()));
    }
    let nested = order.iter().any(|(_, depth)| *depth > 0);
    let nested = if nested { " Those in a group are under it." } else { "" };
    shown.head = format!("{}, {}.{nested}", many(canvas.cards.len(), "card"), many(canvas.arrows.len(), "arrow"));
    shown
}

/// What stands behind the id of a card.
fn said(card: &Card, indent: &str, there: &dyn Fn(&str) -> bool) -> String {
    let word = |key: &str| one_line(card.item.word(key));
    let color = color_name(&card.item);
    match card.kind {
        // The lines of the text come deeper than any card under this one would,
        // so that none of them can pass for a card.
        Kind::Text => {
            let text = card.item.word("text").trim_end().replace("\r\n", "\n");
            let mut lines = text.split(is_line_end);
            let mut out = format!("text{color}: {}", lines.next().unwrap_or_default().trim_end());
            for line in lines.map(str::trim_end) {
                out.push('\n');
                if !line.is_empty() {
                    out.push_str(indent);
                    out.push_str("    ");
                    out.push_str(line);
                }
            }
            out
        }
        Kind::File => {
            let gone = if there(card.item.word("file")) { "" } else { " (not among your notes)" };
            format!("file: {}{}{gone}{color}", word("file"), word("subpath"))
        }
        Kind::Link => format!("url: {}{color}", word("url")),
        Kind::Group => format!("group: {}{color}", word("label")),
        Kind::Other => {
            let kind = Some(word("type")).filter(|kind| !kind.is_empty()).unwrap_or_else(|| "unknown".into());
            let kind = if is_plain(&kind) { text_start(&kind) } else { in_quotes(&text_start(&kind)) };
            let text = Some(word("text")).filter(|text| !text.is_empty()).unwrap_or_else(|| word("label"));
            let text = if text.is_empty() { text } else { format!(": {}", in_quotes(&text)) };
            format!("{kind}{text}{color}")
        }
    }
}

fn in_quotes(text: &str) -> String {
    format!("\"{}\"", file::escaped(text))
}

fn text_start(text: &str) -> String {
    text.chars().take(40).collect()
}

/// Everything that some program ends a line with.
fn is_line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}')
}

fn one_line(text: &str) -> String {
    text.replace("\r\n", " ").replace(|c: char| c.is_control() || is_line_end(c), " ").trim().to_string()
}

fn color_name(item: &Item) -> String {
    let color = item.word("color");
    if !is_color(color) {
        return String::new();
    }
    let name = color.parse::<usize>().ok().and_then(|nth| COLORS.get(nth.wrapping_sub(1)));
    format!(" ({})", name.copied().unwrap_or(color))
}

fn is_plain(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// The cards as one reads: from top to bottom in rows of 80 pixels and then from
/// left to right, a group before what is in it. With how deep in groups each is.
fn in_order(cards: &[Card]) -> Vec<(usize, usize)> {
    let mut groups: Vec<usize> = (0..cards.len()).filter(|nth| cards[*nth].kind == Kind::Group).collect();
    groups.sort_by(|a, b| cards[*a].area.size().total_cmp(&cards[*b].area.size()));
    // Each is in the smallest group there is around it.
    let mut inside: HashMap<Option<usize>, Vec<usize>> = HashMap::new();
    for (nth, card) in cards.iter().enumerate() {
        let group = groups.iter().find(|group| **group != nth && card.is_in(&cards[**group]));
        inside.entry(group.copied()).or_default().push(nth);
    }
    let row = |nth: usize| (cards[nth].area.y / 80.0).floor();
    for some in inside.values_mut() {
        // The next to be taken is the last.
        some.sort_by(|a, b| {
            let along = cards[*b].area.x.total_cmp(&cards[*a].area.x);
            row(*b).total_cmp(&row(*a)).then(along).then(b.cmp(a))
        });
    }
    let mut open: Vec<(usize, usize)> =
        inside.remove(&None).unwrap_or_default().into_iter().map(|nth| (nth, 0)).collect();
    let mut order = Vec::with_capacity(cards.len());
    while let Some((nth, depth)) = open.pop() {
        order.push((nth, depth));
        open.extend(inside.remove(&Some(nth)).unwrap_or_default().into_iter().map(|one| (one, depth + 1)));
    }
    order
}

/// A comment on a canvas: a text card that is one.
#[derive(Debug, Clone)]
pub(crate) struct Remark {
    /// As it is shown.
    pub(crate) id: String,
    /// The card its arrow leads to: `b2d9 (Work/Budget.md)`.
    pub(crate) about: Option<String>,
    pub(crate) text: String,
}

/// The most letters of a card that say which one is meant.
const NAME: usize = 60;

pub(crate) fn remarks(canvas: &Canvas<'_>) -> Vec<Remark> {
    let is_one = |card: &&Card| card.kind == Kind::Text && is_comment(card.item.word("text"));
    if !canvas.cards.iter().any(|card| is_one(&card)) {
        return Vec::new();
    }
    let shorts = shorts(canvas);
    let short = |card: &Card| shorts.get(card.item.id.as_str()).cloned().unwrap_or_default();
    let called = |card: &Card| {
        let said = match card.kind {
            Kind::Text => quotable(card.item.word("text"), NAME),
            Kind::File => one_line(card.item.word("file")),
            Kind::Link => one_line(card.item.word("url")),
            Kind::Group | Kind::Other => quotable(card.item.word("label"), NAME),
        };
        let quoted = if matches!(card.kind, Kind::File | Kind::Link) { said } else { format!("\"{said}\"") };
        format!("{} ({quoted})", short(card))
    };
    let about = |id: &str| {
        let arrow = canvas.arrows.iter().find(|arrow| arrow.from == id)?;
        canvas.cards.iter().find(|card| card.item.id == arrow.to).map(called)
    };
    let remark =
        |card: &Card| Remark { id: short(card), about: about(&card.item.id), text: card.item.word("text").into() };
    canvas.cards.iter().filter(is_one).map(remark).collect()
}

/// Every id as it is shown: the shortest beginning, 4 letters or more, that no
/// other card or arrow has. In quotes, as JSON writes it, when it has other
/// letters than most ids have.
fn shorts<'c>(canvas: &'c Canvas<'_>) -> HashMap<&'c str, String> {
    let cards = canvas.cards.iter().map(|card| &card.item);
    let arrows = canvas.arrows.iter().map(|arrow: &Arrow| &arrow.item);
    let mut ids: Vec<&str> = cards.chain(arrows).map(|item| item.id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    let same = |a: &str, b: &str| a.bytes().zip(b.bytes()).take_while(|(a, b)| a == b).count();
    let mut out = HashMap::with_capacity(ids.len());
    for (nth, id) in ids.iter().enumerate() {
        let before = nth.checked_sub(1).map_or(0, |nth| same(ids[nth], id));
        let after = ids.get(nth + 1).map_or(0, |next| same(next, id));
        let start = start_of(id, before.max(after) + 1);
        out.insert(*id, if is_plain(start) { start.to_string() } else { format!("\"{start}\"") });
    }
    out
}

/// The first 4 letters of an id or more, until there are `least` bytes. An
/// escape is one letter, and is not cut.
fn start_of(id: &str, least: usize) -> &str {
    let (mut letters, mut chars) = (0, id.char_indices());
    while let Some((at, c)) = chars.next() {
        if letters >= 4 && at >= least {
            return &id[..at];
        }
        letters += 1;
        if c == '\\' && chars.next().is_some_and(|(_, c)| c == 'u') {
            chars.nth(3);
        }
    }
    id
}

/* ---- what was read ---------------------------------------------------- */

/// What an AI has seen of one version of a canvas. Kept beside the path and the
/// version: with it a change or a removal is held to what the AI knows.
#[derive(Debug, Clone, Default)]
pub struct Seen(HashMap<String, Got>);

/// A card or an arrow of that version, by its mark.
#[derive(Debug, Clone)]
struct Got {
    mark: u64,
    /// How far the AI has read it, from its beginning on.
    to: usize,
    whole: bool,
}

enum Known {
    Yes,
    /// There as it was, but the AI was not shown all of it.
    Part,
    /// Changed since, or new.
    No,
}

impl Seen {
    /// Nothing seen yet of this canvas.
    pub fn of(canvas: &Canvas<'_>) -> Seen {
        let cards = canvas.cards.iter().map(|card| &card.item);
        let all = cards.chain(canvas.arrows.iter().map(|arrow| &arrow.item));
        Seen(all.map(|item| (item.key(), Got { mark: item.mark(canvas.text), to: 0, whole: false })).collect())
    }

    /// This part was given to the AI. A long card may be read in pieces, one
    /// after the other.
    pub fn add(&mut self, shown: &Shown, part: &Range<usize>) {
        for (key, place) in &shown.places {
            if let Some(got) = self.0.get_mut(key)
                && part.start <= place.start + got.to
                && part.end > place.start
            {
                got.to = got.to.max(part.end.min(place.end) - place.start);
                got.whole |= got.to == place.len();
            }
        }
    }

    fn knows(&self, key: &str, mark: u64) -> Known {
        match self.0.get(key) {
            Some(got) if got.mark == mark && got.whole => Known::Yes,
            Some(got) if got.mark == mark => Known::Part,
            _ => Known::No,
        }
    }

    /// Takes over what an earlier version of the canvas showed and is still so.
    fn keep(&mut self, old: &Seen) {
        for (key, got) in &mut self.0 {
            got.whole |= matches!(old.knows(key, got.mark), Known::Yes);
        }
    }

    /// The AI wrote it itself.
    fn tell(&mut self, key: &str) {
        if let Some(got) = self.0.get_mut(key) {
            got.whole = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// The cases both languages run. The other half of this is `cases.test.ts`.
    const CASES: &str = include_str!("../../../../src/core/canvas/cases.json");

    /// The same new ids on every run, unlike each other from the first letter on.
    pub(super) fn ids(changes: usize) -> Ids {
        let mut nth = 0_u64;
        Ids::by(changes, || {
            nth += 1;
            format!("{:016x}", nth.wrapping_mul(0x9e37_79b9_7f4a_7c15))
        })
    }

    /// Whose name may stand there is not for the canvas to say.
    fn as_it_is(_: &str, now: &str) -> String {
        now.to_string()
    }

    fn run(one: &Value) -> Result<Edited, String> {
        let files: Vec<&str> = one["files"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let changes = changes_from(&one["changes"])?;
        let canvas = read(one["canvas"].as_str().unwrap()).map_err(|why| why.said("Plan.canvas"))?;
        let ids = ids(changes.len());
        let file = |path: &str| files.contains(&path).then(|| path.to_string());
        edit(
            canvas,
            &changes,
            &Asked {
                ids: &ids,
                read: Read::All,
                file: &file,
                waits: &[],
                words: &as_it_is,
                by: "Rina",
                time: "2026-12-24 14:05",
            },
        )
    }

    /// What a case says comes out, as this side has it.
    fn outcome(one: &Value) -> Value {
        match run(one) {
            Err(why) => json!({ "refused": why }),
            Ok(done) => json!({ "after": done.text, "news": done.news, "made": done.made }),
        }
    }

    /// As JavaScript writes it: without `.0`.
    fn number(value: f64) -> Value {
        if value.fract() == 0.0 { json!(value as i64) } else { json!(value) }
    }

    fn reading(text: &str) -> Value {
        match read(text) {
            Err(Unreadable { line, message }) => json!({ "line": line, "message": message }),
            Ok(canvas) => json!({
                "cards": canvas.cards.iter().map(|card| {
                    let Card { item, area, .. } = card;
                    let [x, y, width, height] = [area.x, area.y, area.width, area.height].map(number);
                    json!([format!("\"{}\"", item.id), x, y, width, height, item.word("text")])
                }).collect::<Vec<_>>(),
                "arrows": canvas.arrows.iter().map(|arrow| {
                    json!([format!("\"{}\"", arrow.item.id), arrow.item.word("label")])
                }).collect::<Vec<_>>(),
            }),
        }
    }

    #[test]
    fn the_cases_of_the_app_come_out_the_same() {
        let cases: Value = serde_json::from_str(CASES).unwrap();
        for one in cases["read"].as_array().unwrap() {
            let mut wanted = one.clone();
            let text = wanted.as_object_mut().unwrap().remove("text").unwrap();
            assert_eq!(reading(text.as_str().unwrap()), wanted, "{text}");
        }
        for one in cases["edit"].as_array().unwrap() {
            let mut wanted = one.clone();
            for key in ["about", "canvas", "changes", "files"] {
                wanted.as_object_mut().unwrap().remove(key);
            }
            assert_eq!(outcome(one), wanted, "{}", one["about"]);
        }
    }

    /// Thousands of canvases made up by the app's own side: `cases.test.ts` says
    /// how to run both halves of it.
    #[test]
    fn made_up_canvases_are_read_as_the_app_reads_them() {
        let Ok(folder) = std::env::var("SPACELINK_CANVASES") else { return };
        let asked: Value = serde_json::from_slice(&std::fs::read(format!("{folder}/asked.json")).unwrap()).unwrap();
        for one in asked["read"].as_array().unwrap() {
            assert_eq!(reading(one["text"].as_str().unwrap()), one["is"], "{}", one["text"]);
        }
        let done: Vec<Value> = asked["edit"].as_array().unwrap().iter().map(outcome).collect();
        std::fs::write(format!("{folder}/answered.json"), json!(done).to_string()).unwrap();
    }

    const PLAN: &str = r##"{
	"nodes":[
		{"id":"d411aaaaaaaaaaaa","type":"link","x":340,"y":420,"width":300,"height":120,"url":"https://example.com/hall"},
		{"id":"a1c0aaaaaaaaaaaa","type":"group","x":-40,"y":-60,"width":700,"height":420,"label":"This week"},
		{"id":"b2d9aaaaaaaaaaaa","type":"file","x":340,"y":0,"width":300,"height":300,"file":"Work/Budget.md","subpath":"#Risks","color":"4"},
		{"id":"07feaaaaaaaaaaaa","type":"text","x":0,"y":20,"width":260,"height":120,"text":"Decide the **format**"}
	],
	"edges":[
		{"id":"c3aaaaaaaaaaaaaa","fromNode":"07feaaaaaaaaaaaa","toNode":"b2d9aaaaaaaaaaaa","label":"needs"},
		{"id":"e09baaaaaaaaaaaa","fromNode":"b2d9aaaaaaaaaaaa","toNode":"d411aaaaaaaaaaaa"}
	]
}"##;

    fn budget(path: &str) -> Option<String> {
        (path == "Work/Budget.md").then(|| path.to_string())
    }

    fn shown(text: &str) -> Shown {
        show(&read(text).unwrap(), &budget)
    }

    /// All of `text` as it was read.
    fn seen(text: &str) -> Seen {
        let canvas = read(text).unwrap();
        let shown = show(&canvas, &budget);
        let mut seen = Seen::of(&canvas);
        seen.add(&shown, &shown.part(0, usize::MAX));
        seen
    }

    fn change(text: &str, changes: Value, read_so_far: Read<'_>) -> Result<Edited, String> {
        let changes = changes_from(&changes)?;
        let ids = ids(changes.len());
        let asked = Asked {
            ids: &ids,
            read: read_so_far,
            file: &budget,
            waits: &[],
            words: &as_it_is,
            by: "Rina",
            time: "2026-12-24 14:05",
        };
        edit(read(text).unwrap(), &changes, &asked)
    }

    fn refused(text: &str, changes: Value, read_so_far: Read<'_>) -> String {
        change(text, changes, read_so_far).err().unwrap()
    }

    #[test]
    fn a_canvas_is_shown_as_the_spec_has_it() {
        let shown = shown(PLAN);
        assert_eq!(shown.head, "4 cards, 2 arrows. Those in a group are under it.");
        assert_eq!(
            shown.text,
            "[a1c0] group: This week
  [07fe] text: Decide the **format**
  [b2d9] file: Work/Budget.md#Risks (green)
[d411] url: https://example.com/hall
Arrows
[c3aa] 07fe -> b2d9: needs
[e09b] b2d9 -> d411
"
        );
        let none = super::tests::shown("");
        assert_eq!((none.head.as_str(), none.text.as_str()), ("0 cards, 0 arrows.", ""));
    }

    #[test]
    fn nothing_in_a_card_can_pass_for_another_card() {
        let place = r#""x":0,"y":0,"width":9,"height":9"#;
        let canvas = |cards: &str| shown(&format!(r#"{{"nodes":[{cards}]}}"#)).text;
        for end in ["\\n", "\\r\\n", "\\r", "\\u2028", "\\u2029", "\\u0085", "\\u000b", "\\f"] {
            let text =
                canvas(&format!(r#"{{"id":"x","type":"text",{place},"text":"a{end}{end}[07fe] text: b{end}"}}"#));
            assert_eq!(text, "[x] text: a\n\n    [07fe] text: b\n");
            let group =
                canvas(&format!(r#"{{"id":"x{end}[y]","type":"group",{place},"label":"a{end}[07fe] text: b"}}"#));
            assert_eq!(group.lines().count(), 1, "{group}");
            assert!(group.starts_with("[\"x") && group.ends_with("] group: a [07fe] text: b\n"), "{group}");
        }
        let gone = canvas(&format!(r#"{{"id":"f","type":"file",{place},"file":"Hid\nden.md","color":"red;x"}}"#));
        assert_eq!(gone, "[f] file: Hid den.md (not among your notes)\n");
        let odd = canvas(&format!(r##"{{"id":"s","type":"sha\npe",{place},"text":"say \"a\"\nb","color":"#aBc"}}"##));
        assert_eq!(odd, "[s] \"sha pe\": \"say \\\"a\\\" b\" (#aBc)\n");
    }

    #[test]
    fn arrows_have_their_heads_and_ids_their_shortest_beginning() {
        let card = |id: &str| format!(r#"{{"id":"{id}","type":"group","x":0,"y":0,"width":0,"height":0,"label":""}}"#);
        let cards = ["card1", "card10", "abcdef", "abcdxx", "\\ud83d\\ude00\\t\\\"12345", "xy"].map(card).join(",");
        let ends = r#""fromNode":"card1","toNode":"gone""#;
        let arrows = [r#""toEnd":"none""#, r#""fromEnd":"arrow""#, r#""fromEnd":"arrow","toEnd":"none""#]
            .iter()
            .enumerate()
            .map(|(nth, more)| format!(r#"{{"id":"{nth}",{ends},{more}}}"#))
            .collect::<Vec<_>>()
            .join(",");
        let text = shown(&format!(r#"{{"nodes":[{cards}],"edges":[{arrows}]}}"#)).text;
        for line in [
            "[card1] group:",
            "[card10] group:",
            "[abcde] group:",
            "[abcdx] group:",
            "[\"😀\\t\\\"1\"] group:",
            "[xy] group:",
            "[0] card1 -- (no card)",
            "[1] card1 <-> (no card)",
            "[2] card1 <- (no card)",
        ] {
            assert!(text.lines().any(|one| one.trim_end() == line), "{line} in {text}");
        }
        // Every id is taken as it is shown.
        let canvas = format!(r#"{{"nodes":[{cards}]}}"#);
        let to = r#""😀\t\"1""#;
        let text = change(&canvas, json!({"do": "connect", "from": "abcde", "to": to}), Read::Not).unwrap().text;
        assert!(text.unwrap().contains(r#""toNode":"😀\t\"12345""#));
    }

    #[test]
    fn a_long_canvas_is_read_in_parts_to_its_end() {
        let long = "word ".repeat(3000);
        let cards: Vec<_> = (0..40)
            .map(|nth| {
                let text = if nth == 20 { long.clone() } else { format!("Card {nth}\nand more") };
                json!({"id": format!("{nth:04}"), "type": "text", "x": 0, "y": nth * 100, "width": 9, "height": 9, "text": text})
            })
            .collect();
        let text = json!({ "nodes": cards }).to_string();
        let canvas = read(&text).unwrap();
        let shown = show(&canvas, &budget);
        let mut seen = Seen::of(&canvas);
        let (mut at, mut all, mut parts) = (0, String::new(), 0);
        let known = |seen: &Seen, nth: usize| {
            let item = &canvas.cards[nth].item;
            seen.knows(&item.key(), item.mark(&text))
        };
        while at < shown.text.len() {
            let part = shown.part(at, 300);
            assert!(part.start == at && part.end > at);
            if !shown.text[part.clone()].contains("word") {
                assert!(shown.text[..part.end].ends_with("and more\n"));
            }
            all.push_str(&shown.text[part.clone()]);
            seen.add(&shown, &part);
            if all.ends_with("word") || all.ends_with("word ") {
                assert!(matches!(known(&seen, 20), Known::Part));
            }
            (at, parts) = (part.end, parts + 1);
        }
        assert_eq!(all, shown.text);
        assert!(parts > 10, "{parts}");
        assert!((0..40).all(|nth| matches!(known(&seen, nth), Known::Yes)));
        // Its end alone is not all of it.
        let mut end = Seen::of(&canvas);
        end.add(&shown, &(200..shown.text.len()));
        assert!(matches!(known(&end, 0), Known::Part) && matches!(known(&end, 30), Known::Yes));
        // Behind the end there is nothing, and that is no fault.
        assert!(shown.part(usize::MAX, 10).is_empty());
    }

    #[test]
    fn what_was_not_read_is_neither_changed_nor_removed() {
        let all = seen(PLAN);
        let all = Read::Part(&all);
        const FIRST: &str = "To change or remove what is there, pass the `version` read_note gave. Nothing was saved.";
        let retext = json!([{"do": "change", "id": "07fe", "text": "B"}]);
        let remove = json!([{"do": "remove", "id": "07fe"}]);
        assert_eq!(refused(PLAN, retext.clone(), Read::Not), FIRST);
        assert_eq!(refused(PLAN, remove.clone(), Read::Not), FIRST);
        assert!(change(PLAN, retext.clone(), all).is_ok() && change(PLAN, remove.clone(), all).is_ok());

        // Somebody wrote in it meanwhile, here with a key nobody knows.
        const CHANGED: &str =
            "The card \"07fe\" was changed since you read it. Nothing was saved. Read the canvas again.";
        let newer = PLAN.replace("\"text\":\"Decide", "\"mood\":1,\"text\":\"Decide");
        assert_eq!(refused(&newer, retext.clone(), all), CHANGED);
        assert_eq!(refused(&newer, remove.clone(), all), CHANGED);
        // Another card is none of its business, and neither is where it lies.
        let other = PLAN.replace("example.com", "example.org").replace("\"y\":20", "\"y\":40");
        assert!(change(&other, retext.clone(), all).is_ok() && change(&other, remove.clone(), all).is_ok());
        // An arrow to it, drawn or changed since, would be lost with it.
        let drawn = PLAN.replace("needs", "needs more");
        assert_eq!(refused(&drawn, remove.clone(), all), CHANGED);
        assert!(change(&drawn, retext.clone(), all).is_ok());

        // Only a part of it was read.
        let canvas = read(PLAN).unwrap();
        let shown = show(&canvas, &budget);
        let mut some = Seen::of(&canvas);
        some.add(&shown, &(0..40));
        assert_eq!(
            refused(PLAN, retext, Read::Part(&some)),
            "You have not read all of the card \"07fe\". Nothing was saved. Go on with read_note where it was cut."
        );
        // What adds something needs no version.
        let more = json!([{"do": "add", "id": "x", "text": "a"}, {"do": "change", "id": "x", "text": "b"},
            {"do": "connect", "from": "x", "to": "07fe"}, {"do": "comment", "id": "07fe", "text": "?"}, {"do": "remove", "id": "x"}]);
        assert!(change(PLAN, more, Read::Not).is_ok());
    }

    #[test]
    fn after_a_change_it_knows_what_it_wrote_and_what_it_had_read() {
        let first = seen(PLAN);
        let changes = json!([{"do": "add", "id": "x", "text": "a"}, {"do": "change", "id": "07fe", "text": "B"},
            {"do": "connect", "from": "x", "to": "07fe"}]);
        let done = change(PLAN, changes.clone(), Read::Part(&first)).unwrap();
        let text = done.text.unwrap();
        for id in ["9e37", "07fe", "b2d9"] {
            assert!(change(&text, json!({"do": "remove", "id": id}), Read::Part(&done.seen)).is_ok(), "{id}");
        }
        // Without having read, only its own.
        let done = change(PLAN, json!({"do": "add", "text": "a"}), Read::Not).unwrap();
        let text = done.text.unwrap();
        assert!(change(&text, json!({"do": "remove", "id": "9e37"}), Read::Part(&done.seen)).is_ok());
        assert!(refused(&text, json!({"do": "remove", "id": "07fe"}), Read::Part(&done.seen)).contains("not read all"));
    }

    #[test]
    fn what_it_changed_itself_it_may_change_again() {
        let first = seen(PLAN);
        for once in [
            json!({"do": "change", "id": "07fe", "color": "red"}),
            json!({"do": "change", "id": "c3aa", "label": "wants"}),
            json!({"do": "change", "id": "c3aa", "color": "red"}),
        ] {
            let done = change(PLAN, once.clone(), Read::Part(&first)).unwrap();
            let text = done.text.unwrap();
            for again in [json!({"do": "change", "id": "07fe", "text": "B"}), json!({"do": "remove", "id": "07fe"})] {
                let why = change(&text, again, Read::Part(&done.seen)).err();
                assert_eq!(why, None, "{once}");
            }
        }
    }

    #[test]
    fn a_card_and_an_arrow_with_one_id_are_not_taken_for_each_other() {
        let place = r#""x":0,"y":0,"width":9,"height":9"#;
        let text = format!(
            r#"{{"nodes":[{{"id":"same12","type":"text",{place},"text":"a"}},{{"id":"other1","type":"text",{place},"text":"b"}}],"edges":[{{"id":"same12","fromNode":"other1","toNode":"other1","label":"l"}}]}}"#
        );
        // Whoever means the arrow must not lose the card.
        const BOTH: &str = "Change 1: \"same\" is the id of a card and of an arrow. Only a person can change or remove them. Nothing was saved.";
        for given in ["same", "same12"] {
            for what in ["remove", "change"] {
                let one = json!({"do": what, "id": given, "color": "red"});
                assert_eq!(refused(&text, one, Read::All), BOTH.replace("same", given));
            }
            // Where only a card can be meant, it is.
            for one in
                [json!({"do": "add", "text": "x", "near": given}), json!({"do": "comment", "id": given, "text": "?"})]
            {
                assert!(change(&text, one, Read::Not).is_ok(), "{given}");
            }
        }
    }

    /// A card is in a frame when its middle is, and moves with it wholly.
    #[test]
    fn what_sticks_out_of_a_moved_frame_covers_nothing_either() {
        let card = |id: &str, kind: &str, [x, y, width, height]: [i64; 4]| json!({"id": id, "type": kind, "x": x, "y": y, "width": width, "height": height, "text": "t", "label": "l"});
        let text = json!({"nodes": [
            card("frame1", "group", [1000, 0, 300, 200]),
            // It begins 100 pixels before its frame and above it.
            card("inside", "text", [900, -100, 300, 220]),
            card("target", "text", [0, 0, 200, 100]),
            card("large1", "group", [0, 1000, 400, 400]),
            card("before", "text", [20, 1040, 60, 60]),
        ]})
        .to_string();
        for change_it in [json!({"near": "target"}), json!({"in": "large1"})] {
            let mut one = json!({"do": "change", "id": "frame1"});
            one.as_object_mut().unwrap().extend(change_it.as_object().unwrap().clone());
            let after = change(&text, one, Read::All).unwrap().text.unwrap();
            let after = areas(&after);
            let area = |id: &str| after[id];
            let (frame, inside) = (area("frame1"), area("inside"));
            assert_eq!((frame.x - inside.x, frame.y - inside.y), (100.0, 100.0), "{change_it}");
            for other in ["target", "before"] {
                assert!(!inside.touches(&area(other)) && !frame.touches(&area(other)), "{change_it} {other}");
            }
            if change_it.get("in").is_some() {
                assert!(area("large1").holds(&inside) && area("large1").holds(&frame));
            }
        }
    }

    fn card(id: &str, kind: &str, [x, y, width, height]: [i64; 4]) -> Value {
        json!({"id": id, "type": kind, "x": x, "y": y, "width": width, "height": height, "text": "> [!comment] A", "label": "l"})
    }

    fn areas(text: &str) -> HashMap<String, file::Area> {
        read(text).unwrap().cards.into_iter().map(|card| (card.item.id, card.area)).collect()
    }

    #[test]
    fn a_talk_that_grows_stays_in_its_frame_and_covers_nothing() {
        let said = json!({"do": "comment", "id": "talk", "text": "one\ntwo\nthree\nfour\nfive\nsix\nseven"});
        let frames = [card("wide", "group", [-100, -100, 900, 260]), card("frame", "group", [0, 0, 300, 140])];
        let mut cards = frames.to_vec();
        cards.push(card("talk", "text", [20, 40, 260, 60]));
        let after =
            areas(&change(&json!({ "nodes": cards }).to_string(), said.clone(), Read::Not).unwrap().text.unwrap());
        assert!(after["talk"].height > 200.0, "{:?}", after["talk"]);
        assert!(after["frame"].holds(&after["talk"]) && after["wide"].holds(&after["frame"]), "{after:?}");
        // Text in a card can be scrolled, a card that is covered cannot be read.
        cards.push(card("below", "text", [100, 240, 260, 60]));
        let after = areas(&change(&json!({ "nodes": cards }).to_string(), said, Read::Not).unwrap().text.unwrap());
        assert_eq!((after["talk"].height, after["frame"].height), (160.0, 220.0));
    }

    #[test]
    fn beside_a_card_and_in_a_frame_is_in_the_frame() {
        let text = json!({"nodes": [
            card("full", "group", [0, 0, 320, 200]),
            card("wide", "group", [0, 1000, 900, 400]),
            card("near", "text", [20, 40, 280, 140]),
            card("side", "text", [20, 1040, 280, 140]),
            card("move", "text", [2000, 0, 100, 100]),
        ]})
        .to_string();
        for one in [json!({"do": "add", "text": "x"}), json!({"do": "change", "id": "move"})] {
            // Beside it there is no room in the frame, so the frame grows. In the other there is.
            for (frame, near) in [("full", "near"), ("wide", "side"), ("wide", "near")] {
                let mut one = one.clone();
                one["near"] = near.into();
                one["in"] = frame.into();
                let done = change(&text, one.clone(), Read::All).unwrap();
                let after = areas(&done.text.unwrap());
                let id = done.made[0][0].as_deref().unwrap_or("move");
                assert!(after[frame].holds(&after[id]), "{one}: {after:?}");
                if near == "side" {
                    assert_eq!((after[id].x, after[id].y), (340.0, 1040.0));
                }
            }
        }
        let why = refused(&text, json!({"do": "add", "text": "x", "near": "near", "in": "side"}), Read::Not);
        assert!(why.contains("is no group"), "{why}");
    }

    #[test]
    fn a_second_try_after_a_lost_answer_adds_nothing_twice() {
        let changes = json!([{"do": "add", "id": "x", "text": "a", "near": "07fe"}, {"do": "add", "group": "G"},
            {"do": "connect", "from": "x", "to": "07fe", "label": "l"}, {"do": "comment", "id": "x", "text": "?"}]);
        let once = change(PLAN, changes.clone(), Read::Not).unwrap();
        let text = once.text.unwrap();
        assert!(change(&text, changes, Read::Not).unwrap().text.is_none());
    }

    #[test]
    fn a_full_canvas_takes_no_more() {
        let card = |nth: usize| format!(r#"{{"id":"{nth}","type":"text","x":0,"y":{nth},"width":1,"height":1}}"#);
        let cards = |many: usize| (0..many).map(card).collect::<Vec<_>>().join(",");
        let full = format!(r#"{{"nodes":[{}]}}"#, cards(5000));
        assert_eq!(
            refused(&full, json!({"do": "add", "text": "a"}), Read::Not),
            "Change 1: a canvas holds at most 5,000 cards. Nothing was saved."
        );
        let over = read(&format!(r#"{{"nodes":[{}]}}"#, cards(5001))).err().unwrap();
        assert_eq!(
            over.said("Big.canvas"),
            "\"Big.canvas\" cannot be read. This canvas has 5,001 cards. SpaceLink opens up to 5,000. The user can repair it with \"Edit as text\"."
        );
        let large = format!(r#"{{"nodes":[],"x":"{}"}}"#, "é".repeat(file::MOST_LONG - 200));
        let why = refused(&large, json!({"do": "add", "text": "a".repeat(300)}), Read::Not);
        assert_eq!(why, "This canvas would be too large to open again. The limit is 5 MB. Nothing was saved.");
        let why = read(&format!("{large}{}", " ".repeat(300))).err().unwrap();
        assert_eq!(why.message, "This canvas is too large to open here. The limit is 5 MB.");
    }

    #[test]
    fn a_name_without_an_ending_is_a_canvas() {
        for (path, is) in
            [("Plan", "Plan.canvas"), (" Work/Offer 1.5", "Work/Offer 1.5.canvas"), ("a.CANVAS", "a.CANVAS")]
        {
            assert_eq!(canvas_path(path).unwrap(), is);
        }
        assert_eq!(
            canvas_path("Plan.md").unwrap_err(),
            "\"Plan.md\" is a note. edit_canvas changes files that end in \".canvas\"."
        );
        assert!(canvas_path("x/data.json").is_err());
    }

    /// Files made to use up the time or the memory, each well under a second
    /// when it is built for use. Here it is not, so there is more room.
    #[test]
    fn hostile_canvases_cost_little() {
        use std::time::{Duration, Instant};
        // What the processor spent on it, where the system says so: on a busy PC the
        // clock counts the work of others too.
        let began = Instant::now();
        let spent = || {
            let said = std::fs::read_to_string("/proc/thread-self/schedstat").ok();
            let time = said.and_then(|said| said.split(' ').next()?.parse().ok());
            time.map_or_else(|| began.elapsed(), Duration::from_nanos)
        };
        let quick = |what: &str, run: &dyn Fn()| {
            let start = spent();
            run();
            let took = spent() - start;
            println!("{what}: {took:?}");
            assert!(took.as_secs() < 20, "{what}: {took:?}");
        };
        let most = file::MOST_LONG;
        for (what, text) in [
            ("open brackets", "[".repeat(most)),
            ("entries", format!("{{\"nodes\":[{}1]}}", "1,".repeat(most / 2 - 20))),
            ("members", format!("{{\"nodes\":[{{{}\"id\":\"a\"}}]}}", "\"\":1,".repeat(most / 5 - 20))),
            ("escapes", format!("{{\"nodes\":[{{\"id\":\"{}\"}}]}}", "\\u0001".repeat(most / 6 - 20))),
            ("spaces", " ".repeat(most)),
        ] {
            quick(what, &|| drop(read(&text)));
        }
        let long = format!(
            r#"{{"nodes":[{{"id":"c0","type":"text","text":"> [!comment]{}","x":0,"y":0,"width":9,"height":9}}]}}"#,
            "\\n> a".repeat(most / 5 - 9000)
        );
        for (what, one) in [
            ("one long card, colored", json!({"do": "change", "id": "c0", "color": "red"})),
            ("one long card, commented", json!({"do": "comment", "id": "c0", "text": "a"})),
        ] {
            quick(what, &|| drop(change(&long, json!(vec![one.clone(); 5]), Read::Part(&seen(&long)))));
        }
        let crowd = |kind: &str, at: &dyn Fn(usize) -> (usize, usize, usize)| {
            let cards = (0..4800).map(|nth| {
                let (x, y, size) = at(nth);
                format!(r#"{{"id":"c{nth}","type":"{kind}","x":{x},"y":{y},"width":{size},"height":{size},"text":"t","label":"l"}}"#)
            });
            let arrows =
                (0..9000).map(|nth| format!(r#"{{"id":"a{nth}","fromNode":"c0","toNode":"c{}"}}"#, nth % 4800));
            format!(
                r#"{{"nodes":[{}],"edges":[{}]}}"#,
                cards.collect::<Vec<_>>().join(","),
                arrows.collect::<Vec<_>>().join(",")
            )
        };
        let changes = |one: &dyn Fn(usize) -> Value| (0..200).map(one).collect::<Vec<_>>();
        for (what, text) in [
            ("groups in each other", crowd("group", &|nth| (nth, nth, 100_000 - 2 * nth))),
            ("cards in the same frame", {
                let text = crowd("text", &|nth| (nth, nth, 9));
                text.replacen("text", "group", 2400).replacen(
                    "\"width\":9,\"height\":9",
                    "\"width\":9000,\"height\":9000",
                    2400,
                )
            }),
        ] {
            let all = seen(&text);
            quick(what, &|| {
                shown(&text);
            });
            for (how, list) in [
                ("beside", changes(&|_| json!({"do": "add", "text": "x", "near": "c0"}))),
                ("in", changes(&|_| json!({"do": "add", "text": "x", "in": "c0"}))),
                ("nowhere", changes(&|_| json!({"do": "add", "text": "x"}))),
                ("in a new frame", {
                    let mut list = changes(&|_| json!({"do": "add", "text": "x", "in": "g"}));
                    list[0] = json!({"do": "add", "id": "g", "group": "G"});
                    list
                }),
                ("frames in frames", {
                    let one = |nth: usize| json!({"do": "add", "id": format!("n{nth}"), "group": "G", "in": format!("n{}", nth.wrapping_sub(1))});
                    let mut list = changes(&one);
                    list[0] = json!({"do": "add", "id": "n0", "group": "G"});
                    list
                }),
                ("one name for all", changes(&|_| json!({"do": "add", "id": "g", "group": "G", "in": "g"}))),
                ("moved", changes(&|nth| json!({"do": "change", "id": "c0", "near": format!("c{}", 4799 - nth)}))),
                ("removed", changes(&|nth| json!({"do": "remove", "id": format!("c{nth}")}))),
                ("connected", changes(&|nth| json!({"do": "connect", "from": format!("c{nth}"), "to": "c4799"}))),
            ] {
                quick(&format!("{what}, {how}"), &|| {
                    if let Err(why) = change(&text, json!(list), Read::Part(&all)) {
                        println!("  {why}");
                    }
                });
            }
        }
    }
}
