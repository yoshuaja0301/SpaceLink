//! `edit_canvas`: a list of changes, made in order on the canvas in memory and
//! written as one. All of them or none.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use spacelink_server::common::util::random_hex;

use super::file::{
    Area, Arrow, Canvas, Card, Item, Kind, MOST_ARROWS, MOST_CARDS, New, count, id_from, key_of, read, shortened, write,
};
use super::place::{HIGHEST_TALK, Rows, Taken, around, beside, grown, height_of, led_to, size_of, within};
use super::{Known, Seen, shorts};

/// More changes than this are refused.
pub const MOST_CHANGES: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Do {
    Add,
    Change,
    Connect,
    Comment,
    Remove,
}

/// One change as it was asked for. What was sent empty was not sent: many AI
/// apps fill in every field they know of.
#[derive(Debug, Clone)]
pub struct Change {
    what: Do,
    said: HashMap<&'static str, String>,
    /// `label` was sent empty, which takes it away.
    no_label: bool,
}

const FIELDS: [&str; 11] = ["id", "text", "file", "url", "group", "near", "in", "from", "to", "label", "color"];

impl Change {
    fn get(&self, field: &str) -> Option<&str> {
        self.said.get(field).map(String::as_str)
    }
}

/// The changes of a call: a list, or a text that holds one, as some AI apps send it.
pub fn changes_from(value: &Value) -> Result<Vec<Change>, String> {
    const LIST: &str = "`changes` must be a list of changes, each with `do`.";
    let read;
    let value = match value.as_str() {
        Some(text) => {
            read = serde_json::from_str::<Value>(text).map_err(|_| LIST)?;
            &read
        }
        None => value,
    };
    let list = match value {
        Value::Array(list) => list.as_slice(),
        Value::Object(_) => std::slice::from_ref(value),
        _ => return Err(LIST.into()),
    };
    if list.is_empty() {
        return Err(LIST.into());
    }
    if list.len() > MOST_CHANGES {
        return Err(format!(
            "A call takes at most {MOST_CHANGES} changes, and these are {}. Nothing was saved.",
            count(list.len())
        ));
    }
    list.iter().enumerate().map(|(nth, one)| change_from(one).map_err(|why| at_change(nth, &why))).collect()
}

fn change_from(value: &Value) -> Result<Change, String> {
    let what = match value.get("do").and_then(Value::as_str).map(str::trim) {
        Some("add") => Do::Add,
        Some("change") => Do::Change,
        Some("connect") => Do::Connect,
        Some("comment") => Do::Comment,
        Some("remove") => Do::Remove,
        _ => return Err("`do` must be `add`, `change`, `connect`, `comment` or `remove`.".into()),
    };
    let mut change = Change { what, said: HashMap::new(), no_label: false };
    for field in FIELDS {
        let text = match &value[field] {
            Value::Null => continue,
            Value::String(text) => text.clone(),
            Value::Number(number) => number.to_string(),
            _ => return Err(format!("`{field}` must be text.")),
        };
        change.no_label |= field == "label" && text.trim().is_empty();
        if !text.trim().is_empty() {
            // Only of a text do the spaces around it mean something.
            change.said.insert(field, if field == "text" { text } else { text.trim().to_string() });
        }
    }
    Ok(change)
}

fn at_change(nth: usize, why: &str) -> String {
    format!("Change {}: {why} Nothing was saved.", nth + 1)
}

/// The ids for what a call makes: drawn once and kept while it tries again, so
/// that a second try is the same suggestion and not another one.
pub struct Ids(Vec<[String; 2]>);

impl Ids {
    pub fn drawn(changes: &[Change]) -> Ids {
        Ids::by(changes.len(), || random_hex(8))
    }

    pub(super) fn by(many: usize, mut draw: impl FnMut() -> String) -> Ids {
        Ids((0..many).map(|_| [draw(), draw()]).collect())
    }
}

/// What the AI has read of the canvas.
#[derive(Clone, Copy)]
pub enum Read<'a> {
    /// It gave no `version`.
    Not,
    /// It gave the one this process showed it, and this is what it saw.
    Part(&'a Seen),
    /// It gave the present one, and nobody here remembers what was shown: the command line.
    All,
}

/// All a call needs beside the canvas and the changes.
pub struct Asked<'a> {
    pub ids: &'a Ids,
    pub read: Read<'a>,
    /// The path of the note or file this is, if there is one and the AI can read it.
    pub file: &'a dyn Fn(&str) -> Option<String>,
    /// Who writes a comment, and when: `2026-12-24 14:05`.
    pub by: &'a str,
    pub time: &'a str,
}

pub struct Edited {
    /// `None`: the canvas said so already, and nothing is to be saved.
    pub text: Option<String>,
    /// `New cards: x = 81d0. New arrows: 3fb2.` Empty when there are none.
    pub news: String,
    /// What the AI knows of the canvas once this is saved: what it had read and
    /// nobody changed, and what it wrote itself.
    pub seen: Seen,
    /// The new ids of each change, for the tests.
    pub made: Vec<[Option<String>; 2]>,
}

enum No {
    /// Said with the number of the change.
    Change(String),
    /// Said as it is.
    Whole(String),
}

fn no<T>(why: impl Into<String>) -> Result<T, No> {
    Err(No::Change(why.into()))
}

/// Keys and what they are to say; `None` takes one away.
type Sets = Vec<(&'static str, Option<String>)>;

/// Which card or arrow an id means.
#[derive(Clone, Copy, PartialEq)]
enum Which {
    Card(usize),
    Arrow(usize),
}

struct Work<'t, 'a> {
    canvas: Canvas<'t>,
    changes: &'a [Change],
    asked: &'a Asked<'a>,
    /// The names of this call, and the ids they stand for.
    names: HashMap<&'a str, String>,
    /// The keys of what the AI had read and then changed itself, so that it knows it still.
    told: Vec<String>,
    /// The keys of what is sure to have been read. A card can be long, and is asked about once.
    sure: HashSet<String>,
    rows: Rows,
    /// How large the card of each change is, if it makes one.
    sizes: Vec<(f64, f64)>,
    made: Vec<[Option<String>; 2]>,
}

/// Makes the changes. Pure: asked again with a newer canvas, it does the same there.
pub fn edit(canvas: Canvas<'_>, changes: &[Change], asked: &Asked<'_>) -> Result<Edited, String> {
    let before = canvas.text;
    let made = vec![[None, None]; changes.len()];
    let mut work = Work {
        canvas,
        changes,
        asked,
        names: HashMap::new(),
        told: Vec::new(),
        sure: HashSet::new(),
        rows: Rows::default(),
        sizes: sizes_of(changes),
        made,
    };
    for (nth, change) in changes.iter().enumerate() {
        let done = match change.what {
            Do::Add => work.add(nth, change),
            Do::Change => work.change(change),
            Do::Connect => work.connect(nth, change),
            Do::Comment => work.comment(nth, change),
            Do::Remove => work.remove(change),
        };
        done.map_err(|why| match why {
            No::Change(why) => at_change(nth, &why),
            No::Whole(why) => why,
        })?;
    }
    let text = write(&work.canvas).map_err(|why| format!("{why} Nothing was saved."))?;
    if text == before {
        let seen = match asked.read {
            Read::Part(seen) => seen.clone(),
            _ => Seen::default(),
        };
        return Ok(Edited { text: None, news: String::new(), seen, made: work.made });
    }
    let news = work.news();
    // Read anew, since it is as a file that it will be asked about.
    let now = read(&text).map_err(|why| why.said("The canvas"))?;
    let mut seen = Seen::of(&now);
    if let Read::Part(old) = asked.read {
        seen.keep(old);
    }
    for [card, arrow] in &work.made {
        work.told.extend(card.iter().map(|id| key_of(id, false)).chain(arrow.iter().map(|id| key_of(id, true))));
    }
    for key in &work.told {
        seen.tell(key);
    }
    let made = work.made;
    Ok(Edited { text: Some(text), news, seen, made })
}

/// The kind of card an `add` makes, and what goes into it.
fn made_of(change: &Change) -> Result<(Kind, &str), No> {
    let kinds = [("text", Kind::Text), ("file", Kind::File), ("url", Kind::Link), ("group", Kind::Group)];
    let mut given = kinds.into_iter().filter_map(|(field, kind)| Some((kind, change.get(field)?)));
    match (given.next(), given.next()) {
        (Some(one), None) => Ok(one),
        _ => no("a card takes one of text, file, url and group. For a card inside a frame use \"in\"."),
    }
}

/// The size of the card each change makes. A frame is made as large as what the
/// same call puts into it, so that it does not grow over the next one. From the
/// last to the first, since a frame can hold only what comes later.
fn sizes_of(changes: &[Change]) -> Vec<(f64, f64)> {
    let mut sizes = vec![(0.0, 0.0); changes.len()];
    for (nth, change) in changes.iter().enumerate().rev().filter(|(_, change)| change.what == Do::Add) {
        let Ok((kind, what)) = made_of(change) else { continue };
        sizes[nth] = size_of(kind, what);
        let Some(name) = change.get("id").filter(|_| kind == Kind::Group) else { continue };
        let mut frame = Area { x: 0.0, y: 0.0, width: sizes[nth].0, height: sizes[nth].1 };
        let mut cards = Vec::new();
        for (later, change) in changes.iter().enumerate().skip(nth + 1) {
            if change.what == Do::Add && change.get("in") == Some(name) {
                let spot = within(&frame, sizes[later], &Taken::of(&cards));
                frame = grown(&frame, &spot);
                cards.push(spot);
            }
        }
        sizes[nth] = (frame.width, frame.height);
    }
    sizes
}

impl<'a> Work<'_, 'a> {
    fn all(&self) -> impl Iterator<Item = (Which, &Item)> {
        let cards = self.canvas.cards.iter().enumerate().map(|(nth, card)| (Which::Card(nth), &card.item));
        cards.chain(self.canvas.arrows.iter().enumerate().map(|(nth, arrow)| (Which::Arrow(nth), &arrow.item)))
    }

    /// What an id means: a name of this call, else a whole id, else its beginning.
    /// A new card has an id nobody was told, so no beginning of it counts. A card
    /// and an arrow may have the same id: both are found, the card first.
    fn find(&self, given: &str) -> Vec<(Which, &Item)> {
        if let Some(id) = self.names.get(given) {
            return self.all().find(|(_, item)| item.id == *id).into_iter().collect();
        }
        let id = id_from(given);
        let whole: Vec<_> = self.all().filter(|(_, item)| item.id == id).collect();
        if !whole.is_empty() || id.is_empty() {
            return whole;
        }
        self.all().filter(|(_, item)| !item.is_new() && item.id.starts_with(&id)).collect()
    }

    /// The one card an id means. An arrow with the same id is not in its way.
    fn find_card(&self, given: &str) -> Result<Option<usize>, No> {
        let found = self.find(given).into_iter();
        let mut cards = found.filter_map(|(which, _)| if let Which::Card(nth) = which { Some(nth) } else { None });
        match (cards.next(), cards.next()) {
            (Some(_), Some(_)) => no(format!("the id \"{}\" fits more than one card. Give more of it.", cut(given))),
            (one, _) => Ok(one),
        }
    }

    /// The card a field of this change names.
    fn card(&self, change: &Change, field: &str) -> Result<usize, No> {
        let Some(given) = change.get(field) else { return no(format!("`{field}` is missing.")) };
        match self.find_card(given)? {
            Some(nth) => Ok(nth),
            None => no(format!("there is no card \"{}\" on this canvas.", cut(given))),
        }
    }

    fn any(&self, change: &Change) -> Result<Which, No> {
        let Some(given) = change.get("id") else { return no("`id` is missing.") };
        match self.find(given)[..] {
            [(which, _)] => Ok(which),
            [] => no(format!("there is no card \"{}\" on this canvas.", cut(given))),
            // Whoever means the arrow must not lose the card.
            [(_, one), (_, other)] if one.id == other.id => no(format!(
                "\"{}\" is the id of a card and of an arrow. Only a person can change or remove them.",
                cut(given)
            )),
            _ => no(format!("the id \"{}\" fits more than one card or arrow. Give more of it.", cut(given))),
        }
    }

    fn room(&self, cards: usize, arrows: usize) -> Result<(), No> {
        if self.canvas.cards.len() + cards > MOST_CARDS {
            return no(format!("a canvas holds at most {} cards.", count(MOST_CARDS)));
        }
        if self.canvas.arrows.len() + arrows > MOST_ARROWS {
            return no(format!("a canvas holds at most {} arrows.", count(MOST_ARROWS)));
        }
        Ok(())
    }

    /// Only over what the AI has read may it write, or throw away what a person
    /// put there since. `which` is the `what` that is meant, or goes with it.
    fn has_read(&mut self, which: Which, what: &str, change: &Change) -> Result<(), No> {
        let item = match which {
            Which::Card(nth) => &self.canvas.cards[nth].item,
            Which::Arrow(nth) => &self.canvas.arrows[nth].item,
        };
        let key = item.key();
        if item.is_new() || self.sure.contains(&key) {
            return Ok(());
        }
        let known = match self.asked.read {
            Read::All => return Ok(()),
            Read::Not => {
                return Err(No::Whole(
                    "To change or remove what is there, pass the `version` read_note gave. Nothing was saved.".into(),
                ));
            }
            Read::Part(seen) => seen.knows(&key, item.mark(self.canvas.text)),
        };
        let id = named(change);
        match known {
            Known::Yes => {
                self.sure.insert(key);
                Ok(())
            }
            Known::Part => Err(No::Whole(format!(
                "You have not read all of the {what} \"{id}\". Nothing was saved. Go on with read_note where it was cut."
            ))),
            Known::No => Err(No::Whole(format!(
                "The {what} \"{id}\" was changed since you read it. Nothing was saved. Read the canvas again."
            ))),
        }
    }

    /* ---- adding ---------------------------------------------------------- */

    fn add(&mut self, nth: usize, change: &'a Change) -> Result<(), No> {
        let (kind, what) = made_of(change)?;
        self.room(1, 0)?;
        let name = change.get("id");
        if let Some(name) = name {
            if self.names.contains_key(name) {
                return no(format!("\"{}\" is the name of a new card already. Take another name.", cut(name)));
            }
            if let Some(there) = self.named_so(name) {
                return no(format!("\"{}\" is {there} already. Take another name.", cut(name)));
            }
        }
        let id = self.asked.ids.0[nth][0].clone();
        // The first try was saved after all, only its answer was lost.
        let there = self.canvas.cards.iter().any(|card| card.item.id == id);
        if !there {
            let size = self.sizes[nth];
            let area = if change.get("near").is_some() {
                let near = self.card(change, "near")?;
                self.beside(near, change, size, &[])?
            } else if change.get("in").is_some() {
                self.inside(change, size, &[])?
            } else if let Some(other) = self.connected_later(nth, name) {
                led_to(&self.canvas.cards[other].area, size, &self.taken(&[]))
            } else {
                self.rows.next(size, &self.taken(&[]))
            };
            let mut card = Card::made(id.clone(), kind, area);
            let mut sets = self.content(kind, what)?;
            if let Some(color) = change.get("color") {
                sets.push(("color", color_of(color)?));
            }
            sets.into_iter().for_each(|(key, value)| card.item.set(key, value.map(New::Text)));
            self.canvas.put(card);
        }
        if let Some(name) = name {
            self.names.insert(name, id.clone());
        }
        self.made[nth][0] = Some(id);
        Ok(())
    }

    /// What on the canvas goes by this name, as it is shown or in full.
    fn named_so(&self, name: &str) -> Option<&'static str> {
        let id = id_from(name);
        let long = id.chars().count() >= 4;
        let found = self.all().find(|(_, item)| item.id == id || (long && !item.is_new() && item.id.starts_with(&id)));
        found.map(|(which, _)| if matches!(which, Which::Card(_)) { "a card" } else { "an arrow" })
    }

    /// What goes into a card of this kind, checked.
    fn content(&self, kind: Kind, what: &str) -> Result<Sets, No> {
        Ok(match kind {
            Kind::Text => vec![("text", Some(what.to_string()))],
            Kind::Group => vec![("label", Some(what.to_string()))],
            Kind::Link => vec![("url", Some(address(what)?.to_string()))],
            Kind::File => {
                let (path, part) = self.file(what)?;
                vec![("file", Some(path)), ("subpath", part.map(str::to_string))]
            }
            Kind::Other => Vec::new(),
        })
    }

    /// `Work/Budget.md#Risks` as the path and the part. A name may hold a `#` itself.
    fn file<'w>(&self, what: &'w str) -> Result<(String, Option<&'w str>), No> {
        let whole = (self.asked.file)(what).map(|path| (path, None));
        let found = whole.or_else(|| {
            what.match_indices('#').take(20).find_map(|(at, _)| {
                let part = Some(&what[at..]).filter(|part| part.len() > 1);
                Some(((self.asked.file)(what[..at].trim_end())?, part))
            })
        });
        match found {
            Some(found) => Ok(found),
            None => no(format!("there is no note or file \"{}\" you can read.", cut(what))),
        }
    }

    /* ---- places ---------------------------------------------------------- */

    fn taken(&self, moving: &[usize]) -> Taken {
        Taken::by(&self.canvas.cards, |nth| moving.contains(&nth))
    }

    /// A place beside a card. When a group is named too it has to be in that one.
    fn beside(&mut self, near: usize, change: &Change, size: (f64, f64), moving: &[usize]) -> Result<Area, No> {
        let spot = beside(&self.canvas.cards[near].area, size, &self.taken(moving));
        if change.get("in").is_none() {
            return Ok(spot);
        }
        let nth = self.card(change, "in")?;
        let frame = &self.canvas.cards[nth];
        let there = frame.kind == Kind::Group && !moving.contains(&nth) && frame.area.holds(&spot);
        if there { Ok(spot) } else { self.inside(change, size, moving) }
    }

    /// A place in the group `in`, which grows for it, and the groups around it too.
    fn inside(&mut self, change: &Change, size: (f64, f64), moving: &[usize]) -> Result<Area, No> {
        let nth = self.card(change, "in")?;
        let frame = &self.canvas.cards[nth];
        if frame.kind != Kind::Group {
            let id = cut(change.get("in").unwrap_or_default());
            return no(format!("the card \"{id}\" is no group. For a place beside a card use \"near\"."));
        }
        if moving.contains(&nth) {
            return no("a group cannot be put into itself.");
        }
        let was = frame.area;
        let spot = within(&was, size, &self.taken(moving));
        self.grow(nth, &spot, moving);
        Ok(spot)
    }

    /// Makes a group so large that `spot` is in it, and the groups around it too.
    fn grow(&mut self, nth: usize, spot: &Area, moving: &[usize]) {
        let was = self.canvas.cards[nth].area;
        let now = grown(&was, spot);
        if now == was {
            return;
        }
        for (other, card) in self.canvas.cards.iter_mut().enumerate() {
            if card.kind == Kind::Group && !moving.contains(&other) && card.area.holds(&was) {
                let area = grown(&card.area, if other == nth { spot } else { &now });
                card.put(area);
            }
        }
    }

    /// Makes a card higher, as far as nothing below is in the way, and its group with it.
    fn heighten(&mut self, nth: usize, height: f64) {
        let was = self.canvas.cards[nth].area;
        let height = self.taken(&[nth]).room_below(&was).min(height);
        if height <= was.height {
            return;
        }
        let cards = &self.canvas.cards;
        let groups = (0..cards.len()).filter(|one| cards[*one].kind == Kind::Group);
        let around = groups.filter(|one| cards[*one].area.has_middle_of(&was));
        let group = around.min_by(|a, b| cards[*a].area.size().total_cmp(&cards[*b].area.size()));
        self.canvas.cards[nth].put(Area { height, ..was });
        if let Some(group) = group {
            // Only downwards: that a card sticks out at a side is how somebody laid it.
            let x = self.canvas.cards[group].area.x;
            self.grow(group, &Area { x, width: 0.0, height, ..was }, &[]);
        }
    }

    /// The card that a later change draws an arrow from or to, if it has its place already.
    fn connected_later(&self, nth: usize, name: Option<&str>) -> Option<usize> {
        let name = name?;
        self.changes[nth + 1..].iter().filter(|change| change.what == Do::Connect).find_map(|change| {
            let (from, to) = (change.get("from")?, change.get("to")?);
            let other = if to == name { from } else { (from == name).then_some(to)? };
            match self.find_card(other) {
                Ok(Some(nth)) if other != name => Some(nth),
                _ => None,
            }
        })
    }

    /// A card, and with a group all that is in it.
    fn with_members(&self, nth: usize) -> Vec<usize> {
        let cards = &self.canvas.cards;
        let (mut open, mut found) = (vec![nth], vec![nth]);
        let mut rest: Vec<usize> = (0..cards.len()).filter(|other| *other != nth).collect();
        while let Some(group) = open.pop() {
            let around = &cards[group];
            if around.kind != Kind::Group {
                continue;
            }
            let (inside, left): (Vec<usize>, Vec<usize>) =
                rest.into_iter().partition(|other| cards[*other].is_in(around));
            rest = left;
            found.extend(&inside);
            open.extend(inside);
        }
        found
    }

    fn moved(&mut self, nth: usize, change: &Change) -> Result<(), No> {
        let moving = self.with_members(nth);
        // Room for all that moves: a card may stick out of its group.
        let was = around(moving.iter().map(|one| self.canvas.cards[*one].area));
        let size = (was.width, was.height);
        let spot = if change.get("near").is_some() {
            let near = self.card(change, "near")?;
            if moving.contains(&near) {
                return no(if near == nth {
                    "a card cannot be put beside itself."
                } else {
                    "a group cannot be put beside a card that is in it."
                });
            }
            self.beside(near, change, size, &moving)?
        } else {
            self.inside(change, size, &moving)?
        };
        // From here on nothing can fail.
        for one in moving {
            let card = &mut self.canvas.cards[one];
            let (x, y) = (card.area.x + spot.x - was.x, card.area.y + spot.y - was.y);
            card.put(Area { x, y, ..card.area });
        }
        Ok(())
    }

    /* ---- the rest -------------------------------------------------------- */

    fn change(&mut self, change: &Change) -> Result<(), No> {
        let which = self.any(change)?;
        let id = named(change);
        let nth = match which {
            Which::Arrow(nth) => return self.change_arrow(nth, change),
            Which::Card(nth) => nth,
        };
        let card = &self.canvas.cards[nth];
        if card.kind == Kind::Other {
            return no(format!("the card \"{id}\" is of a kind SpaceLink does not know. Only a person can change it."));
        }
        let own = match card.kind {
            Kind::Text => "text",
            Kind::File => "file",
            Kind::Link => "url",
            Kind::Group | Kind::Other => "group",
        };
        for field in ["text", "file", "url", "group"] {
            if change.get(field).is_some() && field != own {
                return no(format!(
                    "the card \"{id}\" has no `{field}`, only `{own}`. For another kind of card add one and remove this."
                ));
            }
        }
        let mut sets = match change.get(own) {
            Some(what) => self.content(card.kind, what)?,
            None => Vec::new(),
        };
        if let Some(color) = change.get("color") {
            sets.push(("color", color_of(color)?));
        }
        let moves = change.get("near").or(change.get("in")).is_some();
        if !moves && sets.is_empty() {
            return no("nothing is said of what to change.");
        }
        sets.retain(|(key, value)| !card.item.says(key, value.as_deref()));
        if sets.is_empty() && !moves {
            return Ok(());
        }
        self.has_read(which, "card", change)?;
        let item = &mut self.canvas.cards[nth].item;
        self.told.push(item.key());
        sets.into_iter().for_each(|(key, value)| item.set(key, value.map(New::Text)));
        if moves { self.moved(nth, change) } else { Ok(()) }
    }

    fn change_arrow(&mut self, nth: usize, change: &Change) -> Result<(), No> {
        let id = named(change);
        for field in ["text", "file", "url", "group", "near", "in"] {
            if change.get(field).is_some() {
                return no(format!("\"{id}\" is an arrow, which has only `label` and `color`."));
            }
        }
        let mut sets: Sets = Vec::new();
        if change.no_label || change.get("label").is_some() {
            sets.push(("label", change.get("label").map(str::to_string)));
        }
        if let Some(color) = change.get("color") {
            sets.push(("color", color_of(color)?));
        }
        if sets.is_empty() {
            return no("nothing is said of what to change.");
        }
        sets.retain(|(key, value)| !self.canvas.arrows[nth].item.says(key, value.as_deref()));
        if !sets.is_empty() {
            self.has_read(Which::Arrow(nth), "arrow", change)?;
            let item = &mut self.canvas.arrows[nth].item;
            self.told.push(item.key());
            sets.into_iter().for_each(|(key, value)| item.set(key, value.map(New::Text)));
        }
        Ok(())
    }

    fn connect(&mut self, nth: usize, change: &Change) -> Result<(), No> {
        let (from, to) = (self.card(change, "from")?, self.card(change, "to")?);
        if from == to {
            return no("an arrow leads from one card to another.");
        }
        let [from, to] = [from, to].map(|nth| self.canvas.cards[nth].item.id.clone());
        let label = change.get("label").unwrap_or_default();
        let same = |arrow: &&Arrow| arrow.from == from && arrow.to == to && arrow.item.word("label") == label;
        if self.canvas.arrows.iter().any(|arrow| same(&arrow)) {
            return Ok(());
        }
        self.room(0, 1)?;
        let mut arrow = Arrow::made(self.asked.ids.0[nth][1].clone(), &from, &to);
        if !label.is_empty() {
            arrow.item.say("label", label);
        }
        if let Some(color) = change.get("color") {
            arrow.item.set("color", color_of(color)?.map(New::Text));
        }
        self.made[nth][1] = Some(arrow.item.id.clone());
        self.canvas.arrows.push(arrow);
        Ok(())
    }

    /// A remark is a yellow card beside the one it is about, with an arrow
    /// without a head. An answer goes into the card that has the question.
    fn comment(&mut self, nth: usize, change: &Change) -> Result<(), No> {
        let about = self.card(change, "id")?;
        let Some(text) = change.get("text") else { return no("`text` is missing.") };
        let Asked { by, time, ids, .. } = *self.asked;
        let by = name_of(by);
        let card = &mut self.canvas.cards[about];
        if typed(text).is_empty() {
            return no("`text` is missing.");
        }
        if card.kind == Kind::Text && is_comment(card.item.word("text")) {
            let Some(now) = answered(card.item.word("text"), &format!("**{by}, {time}:**"), text) else {
                return Ok(());
            };
            let height = card.area.height.max(height_of(&now, HIGHEST_TALK));
            card.item.say("text", now);
            self.heighten(about, height);
            return Ok(());
        }
        self.room(1, 1)?;
        let [id, arrow] = ids.0[nth].clone();
        self.made[nth] = [Some(id.clone()), Some(arrow.clone())];
        if self.canvas.cards.iter().any(|card| card.item.id == id) {
            return Ok(());
        }
        let text = format!("> [!comment] {by}, {time}\n{}", quoted(&typed(text)));
        let about = &self.canvas.cards[about];
        let mut drawn = Arrow::made(arrow, &id, &about.item.id);
        drawn.item.say("toEnd", "none");
        let area = beside(&about.area, size_of(Kind::Text, &text), &self.taken(&[]));
        let mut card = Card::made(id, Kind::Text, area);
        card.item.say("text", text);
        card.item.say("color", "3");
        self.canvas.put(card);
        self.canvas.arrows.push(drawn);
        Ok(())
    }

    fn remove(&mut self, change: &Change) -> Result<(), No> {
        let nth = match self.any(change)? {
            Which::Arrow(nth) => {
                self.has_read(Which::Arrow(nth), "arrow", change)?;
                self.canvas.arrows.remove(nth);
                return Ok(());
            }
            Which::Card(nth) => nth,
        };
        let card = &self.canvas.cards[nth];
        if card.kind == Kind::Other {
            let id = named(change);
            return no(format!("the card \"{id}\" is of a kind SpaceLink does not know. Only a person can remove it."));
        }
        let id = card.item.id.clone();
        self.has_read(Which::Card(nth), "card", change)?;
        // An arrow somebody drew to it since would be lost with it.
        for arrow in 0..self.canvas.arrows.len() {
            let Arrow { from, to, .. } = &self.canvas.arrows[arrow];
            if *from == id || *to == id {
                self.has_read(Which::Arrow(arrow), "card", change)?;
            }
        }
        self.canvas.cards.remove(nth);
        self.canvas.arrows.retain(|arrow| arrow.from != id && arrow.to != id);
        Ok(())
    }

    /// The new ids, as `edit_canvas` answers them.
    fn news(&self) -> String {
        let shorts = shorts(&self.canvas);
        let short = |id: &Option<String>| id.as_ref().and_then(|id| shorts.get(id.as_str()).cloned());
        let mut cards = Vec::new();
        let mut arrows = Vec::new();
        for (change, [card, arrow]) in self.changes.iter().zip(&self.made) {
            if let Some(id) = short(card) {
                let name = change.get("id").filter(|_| change.what == Do::Add);
                cards.push(name.map_or(id.clone(), |name| format!("{} = {id}", cut(name))));
            }
            arrows.extend(short(arrow));
        }
        let list = |what: &str, ids: Vec<String>| {
            if ids.is_empty() { String::new() } else { format!("New {what}: {}.", ids.join(", ")) }
        };
        [list("cards", cards), list("arrows", arrows)]
            .into_iter()
            .filter(|one| !one.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

fn cut(given: &str) -> String {
    shortened(&super::file::escaped(given))
}

/// What a change calls the card or arrow it is about.
fn named(change: &Change) -> String {
    cut(change.get("id").unwrap_or_default())
}

/// The names of the colors, as the format counts them from 1.
pub const COLORS: [&str; 6] = ["red", "orange", "yellow", "green", "cyan", "purple"];

/// Whether it is a color as the app takes one; anything else would go into a style as it is.
pub fn is_color(color: &str) -> bool {
    match color.strip_prefix('#') {
        Some(hex) => matches!(hex.len(), 3 | 6) && hex.bytes().all(|byte| byte.is_ascii_hexdigit()),
        None => matches!(color.as_bytes(), [b'1'..=b'6']),
    }
}

fn color_of(given: &str) -> Result<Option<String>, No> {
    let color = given.to_ascii_lowercase();
    if color == "none" {
        return Ok(None);
    }
    if let Some(nth) = COLORS.iter().position(|name| *name == color) {
        return Ok(Some((nth + 1).to_string()));
    }
    if is_color(given) {
        return Ok(Some(given.to_string()));
    }
    no(format!(
        "\"{}\" is no color here. Take red, orange, yellow, green, cyan, purple, none or one such as #4a90d9.",
        cut(given)
    ))
}

/// Only what a browser may be sent to.
fn address(given: &str) -> Result<&str, No> {
    let rest = ["http://", "https://"].iter().find_map(|start| {
        given.get(..start.len()).filter(|begin| begin.eq_ignore_ascii_case(start)).map(|_| &given[start.len()..])
    });
    let sound = rest.is_some_and(|rest| {
        rest.starts_with(|c: char| c.is_alphanumeric() || c == '[')
            && !given.contains(|c: char| c.is_whitespace() || c.is_control())
    });
    if sound { Ok(given) } else { no("a `url` has to begin with http:// or https:// and has no spaces.") }
}

/* ---- comments -------------------------------------------------------- */

// The format of `src/core/comments.ts`, as far as a card needs it.

/// Whether a card is a comment: its text begins with such a callout.
pub fn is_comment(text: &str) -> bool {
    let first = text.lines().find(|line| !line.trim().is_empty()).unwrap_or_default();
    let inside = first.trim_start().strip_prefix('>').map(str::trim_start).unwrap_or_default();
    inside.get(..10).is_some_and(|kind| kind.eq_ignore_ascii_case("[!comment]"))
}

/// A name in one line, without what would end the title or the bold words it stands in.
fn name_of(by: &str) -> String {
    let ends = |c: char| c.is_control() || c.is_whitespace() || "*`%$<>[]\\".contains(c);
    let name: String = by.split(ends).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ");
    name.chars().take(100).collect::<String>().trim_end().to_string()
}

fn quoted(lines: &[String]) -> String {
    let quote = |line: &String| if line.is_empty() { ">".to_string() } else { format!("> {line}") };
    lines.iter().map(quote).collect::<Vec<_>>().join("\n")
}

/// What was typed, as lines that are read as one entry by whoever wrote it: a
/// line that looks like the start of another's answer is made plain text, and
/// code that was left open is closed.
fn typed(text: &str) -> Vec<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut fence = None;
    let lines = text.split('\n').map(|line| {
        let line = line.replace(|c: char| c.is_control() && c != '\t', "");
        let line = line.trim_end();
        let was_code = fence.is_some();
        fence = fence_after(line, fence);
        if !was_code && fence.is_none() && is_entry(line) { line.replacen("**", "\\*\\*", 1) } else { line.to_string() }
    });
    let mut lines: Vec<String> = lines.skip_while(String::is_empty).collect();
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines.extend(closing(fence));
    lines
}

/// The sign and the length of what began the code block that is open.
type Fence = Option<(char, usize)>;

/// Which code block is open after this line.
fn fence_after(line: &str, open: Fence) -> Fence {
    let inside = line.trim_start_matches(' ');
    let sign = inside.chars().next().filter(|c| matches!(c, '`' | '~'));
    let Some(sign) = sign.filter(|_| line.len() - inside.len() <= 3) else { return open };
    let rest = inside.trim_start_matches(sign);
    let long = inside.len() - rest.len();
    match open {
        _ if long < 3 => open,
        Some((other, least)) if other != sign || long < least || !rest.trim().is_empty() => open,
        Some(_) => None,
        None if sign == '`' && rest.contains('`') => None,
        None => Some((sign, long)),
    }
}

fn closing(fence: Fence) -> Option<String> {
    fence.map(|(sign, long)| sign.to_string().repeat(long))
}

/// Whether a line begins an entry: `**name, 2026-12-24 14:05:**`.
fn is_entry(line: &str) -> bool {
    let Some(inside) = line.trim_start().strip_prefix("**") else { return false };
    inside.match_indices(":**").take(20).any(|(at, _)| {
        let time = |shape: &str| {
            let start = at.checked_sub(shape.len()).map(|start| &inside.as_bytes()[start..at]);
            start.is_some_and(|found| {
                found.iter().zip(shape.bytes()).all(|(byte, sign)| match sign {
                    b'0' => byte.is_ascii_digit(),
                    b' ' => matches!(byte, b' ' | b'T'),
                    _ => *byte == sign,
                })
            })
        };
        time("0000-00-00 00:00") || time("0000-00-00 00:00:00")
    })
}

/// The comment with one more entry at its end. `None`: it ends with that very
/// one already, since only the answer to the first try was lost.
fn answered(text: &str, title: &str, said: &str) -> Option<String> {
    let mut said = typed(said);
    // Code, lists and the like begin on a line of their own.
    let first = said[0].trim_start();
    let number = first.trim_start_matches(|c: char| c.is_ascii_digit());
    let apart = said[0].starts_with(['\t', '|'])
        || said[0].starts_with("    ")
        || ["```", "~~~", ">", "#", "- ", "+ ", "* "].iter().any(|sign| first.starts_with(sign))
        || (number.len() < first.len() && (number.starts_with(". ") || number.starts_with(") ")));
    if apart {
        said.splice(0..0, [title.to_string(), String::new()]);
    } else {
        said[0] = format!("{title} {}", said[0]);
    }
    let entry = quoted(&said);

    let (mut end, mut begun, mut fence) = (0, false, None);
    for line in text.split_inclusive('\n') {
        if let Some(inside) = line.trim_start().strip_prefix('>') {
            fence = fence_after(inside.strip_prefix(' ').unwrap_or(inside).trim_end(), fence);
            begun = true;
        } else if begun && !line.starts_with(char::is_alphabetic) || !begun && !line.trim().is_empty() {
            // A line of words without a `>` still goes on with the comment.
            break;
        }
        end += line.len();
    }
    let (comment, rest) = text.split_at(end);
    let empty = |line: &str| line.trim_start_matches(|c: char| c.is_whitespace() || c == '>').is_empty();
    let mut comment = comment.trim_end();
    while let Some((before, _)) = comment.rsplit_once('\n').filter(|(_, last)| empty(last)) {
        comment = before.trim_end();
    }
    if comment.ends_with(entry.as_str()) {
        return None;
    }
    let fence = closing(fence).map(|fence| format!("> {fence}\n")).unwrap_or_default();
    let gap = if rest.is_empty() { "" } else { "\n" };
    Some(format!("{comment}\n{fence}>\n{entry}{gap}{rest}"))
}
