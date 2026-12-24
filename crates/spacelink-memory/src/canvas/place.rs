//! Where a new card goes. An AI says "beside" or "in"; here the room is found.
//! No card that is there is moved to make some.

use super::file::{Area, Card, Kind};

/// All places are on this grid, as in the app.
const GRID: f64 = 20.0;
/// Between a card and the one it is put beside.
const GAP: f64 = 40.0;
/// Between two cards with an arrow: room for a word on it.
const ARROW: f64 = 100.0;
/// Between a frame and its cards; above there is room for the name.
const AROUND: f64 = 20.0;
const ABOVE: f64 = 40.0;
/// Rows of a frame that are tried before a card goes under all that is in it.
/// More would only be tried in a frame made to use up the time.
const MOST_ROWS: usize = 100;

/// The highest a text card is made, and the highest a talk makes it.
pub const HIGHEST: f64 = 400.0;
pub const HIGHEST_TALK: f64 = 800.0;

fn up(value: f64) -> f64 {
    (value / GRID).ceil() * GRID
}

fn down(value: f64) -> f64 {
    (value / GRID).floor() * GRID
}

impl Area {
    pub fn right(&self) -> f64 {
        self.x + self.width
    }
    pub fn bottom(&self) -> f64 {
        self.y + self.height
    }
    pub fn size(&self) -> f64 {
        self.width * self.height
    }

    /// Edge to edge counts, as in the app.
    pub fn touches(&self, other: &Area) -> bool {
        self.x <= other.right() && other.x <= self.right() && self.y <= other.bottom() && other.y <= self.bottom()
    }

    pub fn holds(&self, other: &Area) -> bool {
        self.x <= other.x && self.y <= other.y && self.right() >= other.right() && self.bottom() >= other.bottom()
    }

    /// Whether the middle of `other` is in it: what makes a card one of a frame.
    pub fn has_middle_of(&self, other: &Area) -> bool {
        let (x, y) = (other.x + other.width / 2.0, other.y + other.height / 2.0);
        x >= self.x && x <= self.right() && y >= self.y && y <= self.bottom()
    }
}

/// How high a text needs its card to be, at 260 pixels wide.
pub fn height_of(text: &str, most: f64) -> f64 {
    /// Letters of 14 pixels on a line, and how high a line is.
    const WIDE: usize = 30;
    const LINE: f64 = 22.0;
    let mut lines = 0;
    for line in text.lines() {
        let wide: usize = line.chars().take(WIDE * 40).map(|c| if u32::from(c) < 0x1100 { 1 } else { 2 }).sum();
        lines += wide.div_ceil(WIDE).max(1);
        if lines > 40 {
            break;
        }
    }
    up(36.0 + LINE * lines.max(1) as f64).clamp(60.0, most)
}

/// How large a new card of this kind is.
pub fn size_of(kind: Kind, text: &str) -> (f64, f64) {
    match kind {
        Kind::Text | Kind::Other => (260.0, height_of(text, HIGHEST)),
        Kind::File => (380.0, 260.0),
        Kind::Link => (260.0, 100.0),
        // Two cards beside each other.
        Kind::Group => (600.0, 400.0),
    }
}

/// Where a card is that waits for a person to agree to it.
pub struct Placed {
    pub id: String,
    pub kind: Kind,
    pub area: Area,
}

/// What may not be covered.
#[derive(Default)]
pub struct Taken {
    cards: Vec<Area>,
    frames: Vec<Area>,
}

impl Taken {
    pub fn of(cards: &[Area]) -> Taken {
        Taken { cards: cards.to_vec(), frames: Vec::new() }
    }

    /// By all cards but those `free` names: what is being moved is not in its own way.
    pub fn by(cards: &[Card], free: impl Fn(usize) -> bool) -> Taken {
        let mut taken = Taken::default();
        for (_, card) in cards.iter().enumerate().filter(|(nth, _)| !free(*nth)) {
            let areas = if card.kind == Kind::Group { &mut taken.frames } else { &mut taken.cards };
            areas.push(card.area);
        }
        taken
    }

    /// These cards too, which are not on the canvas yet.
    pub fn and<'c>(mut self, cards: impl Iterator<Item = &'c Placed>) -> Taken {
        for card in cards {
            let areas = if card.kind == Kind::Group { &mut self.frames } else { &mut self.cards };
            areas.push(card.area);
        }
        self
    }

    /// What is in the way of something at home where `home` is. A frame is not,
    /// if it is around both: then the new card is in the same frame.
    fn first_in_the_way(&self, spot: &Area, home: Option<&Area>) -> Option<&Area> {
        let around = |frame: &Area| home.is_some_and(|home| frame.has_middle_of(home) && frame.holds(spot));
        let card = self.cards.iter().find(|card| card.touches(spot));
        card.or_else(|| self.frames.iter().find(|frame| frame.touches(spot) && !around(frame)))
    }

    /// How high `card` can be made before it comes near to what is below it.
    pub fn room_below(&self, card: &Area) -> f64 {
        let all = self.cards.iter().chain(&self.frames);
        let below = all.filter(|area| area.y > card.bottom() && area.x <= card.right() && card.x <= area.right());
        below.map(|area| down(area.y - GAP) - card.y).fold(f64::INFINITY, f64::min)
    }

    /// The first free place from `spot` on, to the right or downwards. One look
    /// at each card, since they are looked at in the order they stand in.
    fn along(&self, mut spot: Area, home: Option<&Area>, way: Way) -> Area {
        let start = |area: &Area| if way == Way::Right { area.x } else { area.y };
        let end = |area: &Area| if way == Way::Right { area.right() } else { area.bottom() };
        let go = |spot: &mut Area, behind: f64| match way {
            Way::Right => spot.x = up(behind + GAP),
            Way::Down => spot.y = up(behind + GAP),
        };
        let (mut around, frames): (Vec<_>, Vec<_>) =
            self.frames.iter().partition(|frame| home.is_some_and(|home| frame.has_middle_of(home)));
        let mut near: Vec<_> = self.cards.iter().chain(frames).collect();
        let crosses = |area: &Area| match way {
            Way::Right => area.y <= spot.bottom() && spot.y <= area.bottom(),
            Way::Down => area.x <= spot.right() && spot.x <= area.right(),
        };
        near.retain(|area| crosses(area));
        near.sort_by(|a, b| start(a).total_cmp(&start(b)));
        around.sort_by(|a, b| end(a).total_cmp(&end(b)));
        let (mut near, mut around) = (near.into_iter().peekable(), around.into_iter());
        loop {
            // What it is past it never meets again, so each is looked at once.
            while let Some(area) = near.next_if(|area| start(area) <= end(&spot)) {
                if area.touches(&spot) {
                    go(&mut spot, end(area));
                }
            }
            // Out of a frame it began in, it has to be out of it wholly.
            match around.find(|frame| frame.touches(&spot) && !frame.holds(&spot)) {
                Some(frame) => go(&mut spot, end(frame)),
                None => return spot,
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Way {
    Right,
    Down,
}

fn at(x: f64, y: f64, (width, height): (f64, f64)) -> Area {
    Area { x, y, width, height }
}

/// Beside a card: right, below, left, above, or else further right.
pub fn beside(near: &Area, size: (f64, f64), taken: &Taken) -> Area {
    let (x, y) = (down(near.x), down(near.y));
    let right = at(up(near.right() + GAP), y, size);
    let spots = [
        right,
        at(x, up(near.bottom() + GAP), size),
        at(down(near.x - GAP - size.0), y, size),
        at(x, down(near.y - GAP - size.1), size),
    ];
    let free = spots.into_iter().find(|spot| taken.first_in_the_way(spot, Some(near)).is_none());
    free.unwrap_or_else(|| taken.along(right, Some(near), Way::Right))
}

/// To the right of the card an arrow comes from, under those that are there already.
pub fn led_to(from: &Area, size: (f64, f64), taken: &Taken) -> Area {
    taken.along(at(up(from.right() + ARROW), down(from.y), size), Some(from), Way::Down)
}

/// In a frame, the first free place in rows. The frame may have to grow for it: see [`grown`].
pub fn within(frame: &Area, size: (f64, f64), taken: &Taken) -> Area {
    let (left, right) = (up(frame.x + AROUND), frame.right() - AROUND);
    let mut spot = at(left, up(frame.y + ABOVE), size);
    // A frame around this one is no more in the way than this one is.
    let mut all: Vec<&Area> = taken.cards.iter().collect();
    all.extend(taken.frames.iter().filter(|other| !other.has_middle_of(frame) || other.size() < frame.size()));
    let reach = right.max(left + size.0);
    all.retain(|area| area.x <= reach && area.right() >= left && area.bottom() >= spot.y);
    all.sort_by(|a, b| a.x.total_cmp(&b.x));
    for _ in 0..MOST_ROWS {
        spot.x = left;
        let mut next = f64::INFINITY;
        for area in &all {
            if area.touches(&spot) {
                spot.x = up(area.right() + GAP);
                next = next.min(area.bottom());
            }
        }
        if spot.x == left || spot.right() <= right {
            return spot;
        }
        spot.y = up(next + GAP);
    }
    let lowest = all.iter().map(|area| area.bottom()).fold(spot.y, f64::max);
    at(left, up(lowest + GAP), size)
}

/// `frame`, made larger to the right and downwards until `spot` is in it.
pub fn grown(frame: &Area, spot: &Area) -> Area {
    Area {
        width: frame.width.max(spot.right() + AROUND - frame.x),
        height: frame.height.max(spot.bottom() + AROUND - frame.y),
        ..*frame
    }
}

/// The smallest area that holds all of these.
pub fn around(mut areas: impl Iterator<Item = Area>) -> Area {
    let first = areas.next().unwrap_or_default();
    areas.fold(first, |all, one| {
        let (x, y) = (all.x.min(one.x), all.y.min(one.y));
        Area { x, y, width: all.right().max(one.right()) - x, height: all.bottom().max(one.bottom()) - y }
    })
}

/// Where cards go that nobody gave a place: below all there is, in rows of four.
#[derive(Default)]
pub struct Rows {
    next: Option<(f64, f64)>,
    many: usize,
}

impl Rows {
    pub fn next(&mut self, size: (f64, f64), taken: &Taken) -> Area {
        let here = self.next.filter(|_| self.many < 4).map(|(x, y)| at(x, y, size));
        let spot = here.filter(|spot| taken.first_in_the_way(spot, None).is_none()).unwrap_or_else(|| {
            self.many = 0;
            let all = || taken.cards.iter().chain(&taken.frames);
            let left = all().map(|area| area.x).reduce(f64::min).map_or(0.0, down);
            let top = all().map(Area::bottom).reduce(f64::max).map_or(0.0, |bottom| up(bottom + GAP));
            at(left, top, size)
        });
        self.many += 1;
        self.next = Some((spot.right() + GAP, spot.y));
        spot
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: f64, y: f64, width: f64, height: f64) -> Area {
        Area { x, y, width, height }
    }

    fn taken(cards: &[Area], frames: &[Area]) -> Taken {
        Taken { cards: cards.to_vec(), frames: frames.to_vec() }
    }

    const SIZE: (f64, f64) = (100.0, 60.0);

    #[test]
    fn beside_a_card_the_first_free_side_is_taken() {
        let near = area(0.0, 0.0, 200.0, 100.0);
        let mut cards = vec![near];
        for (x, y) in [(240.0, 0.0), (0.0, 140.0), (-140.0, 0.0), (0.0, -100.0), (380.0, 0.0), (520.0, 0.0)] {
            let spot = beside(&near, SIZE, &taken(&cards, &[]));
            assert_eq!((spot.x, spot.y), (x, y));
            cards.push(spot);
        }
        // Off the grid it stays 40 pixels away at least.
        let crooked = area(3.0, -7.0, 200.5, 100.0);
        assert_eq!(beside(&crooked, SIZE, &taken(&[crooked], &[])), area(260.0, -20.0, 100.0, 60.0));
    }

    #[test]
    fn a_frame_is_not_crossed() {
        let near = area(20.0, 40.0, 100.0, 60.0);
        // Room inside, so it stays inside.
        let wide = area(0.0, 0.0, 400.0, 200.0);
        assert_eq!(beside(&near, SIZE, &taken(&[near], &[wide])).x, 160.0);
        // Its border is in the way on the right and on the left; below is room.
        let high = area(0.0, 0.0, 200.0, 400.0);
        let spot = beside(&near, SIZE, &taken(&[near], &[high]));
        assert_eq!((spot.x, spot.y), (20.0, 140.0));
        // Nor does a card go into a frame of others.
        let other = area(140.0, 0.0, 600.0, 90.0);
        assert_eq!(beside(&near, SIZE, &taken(&[near], &[other])).y, 140.0);
        // Out of all of them, when nothing is left in them.
        let tight = area(10.0, 30.0, 220.0, 80.0);
        let full =
            [near, area(20.0, 140.0, 100.0, 60.0), area(-120.0, 40.0, 90.0, 60.0), area(20.0, -60.0, 90.0, 60.0)];
        let spot = beside(&near, SIZE, &taken(&full, &[tight]));
        assert_eq!((spot.x, spot.y), (280.0, 40.0));
    }

    #[test]
    fn cards_an_arrow_leads_to_stand_under_each_other() {
        let from = area(0.0, 0.0, 200.0, 100.0);
        let mut cards = vec![from];
        for y in [0.0, 100.0, 200.0] {
            let spot = led_to(&from, SIZE, &taken(&cards, &[]));
            assert_eq!((spot.x, spot.y), (300.0, y));
            cards.push(spot);
        }
    }

    #[test]
    fn a_frame_is_filled_in_rows_and_grows_downwards() {
        let mut frame = area(0.0, 0.0, 300.0, 160.0);
        let mut cards = Vec::new();
        for (x, y) in [(20.0, 40.0), (160.0, 40.0), (20.0, 140.0), (160.0, 140.0), (20.0, 240.0)] {
            let spot = within(&frame, SIZE, &taken(&cards, &[frame]));
            assert_eq!((spot.x, spot.y), (x, y));
            frame = grown(&frame, &spot);
            assert!(frame.holds(&spot));
            cards.push(spot);
        }
        assert_eq!(frame, area(0.0, 0.0, 300.0, 320.0));
        // A gap is filled before anything is put below.
        cards.remove(1);
        assert_eq!(within(&frame, SIZE, &taken(&cards, &[frame])).x, 160.0);
        // Wider than the frame: only then does it grow to the right.
        let spot = within(&frame, (380.0, 60.0), &taken(&cards, &[frame]));
        assert_eq!((spot.x, spot.y, grown(&frame, &spot).width), (20.0, 340.0, 420.0));
        // Cards under a frame stay uncovered.
        let below = area(0.0, 330.0, 300.0, 50.0);
        cards = vec![area(20.0, 40.0, 260.0, 260.0), below];
        assert_eq!(within(&frame, SIZE, &taken(&cards, &[frame])).y, 420.0);
    }

    #[test]
    fn without_a_word_it_goes_below_everything_in_rows_of_four() {
        let mut rows = Rows::default();
        let mut cards = vec![area(-50.0, 0.0, 100.0, 90.0)];
        let spots: Vec<_> = (0..5)
            .map(|_| {
                let spot = rows.next(SIZE, &taken(&cards, &[]));
                cards.push(spot);
                (spot.x, spot.y)
            })
            .collect();
        assert_eq!(spots, [(-60.0, 140.0), (80.0, 140.0), (220.0, 140.0), (360.0, 140.0), (-60.0, 240.0)]);
        assert_eq!(Rows::default().next(SIZE, &Taken::default()), area(0.0, 0.0, 100.0, 60.0));
    }

    #[test]
    fn a_text_card_is_as_high_as_its_text() {
        assert_eq!(height_of("Hi", HIGHEST), 60.0);
        assert_eq!(height_of(&"word ".repeat(30), HIGHEST), 160.0);
        assert_eq!(height_of(&"漢字".repeat(30), HIGHEST), 140.0);
        assert_eq!(height_of(&"a\n".repeat(1_000_000), HIGHEST), 400.0);
        assert_eq!(height_of(&"a".repeat(5_000_000), HIGHEST_TALK), 800.0);
    }
}
