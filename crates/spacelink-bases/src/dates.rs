//! Dates and how long something takes, by the rules the app has them from
//! JavaScript.
//!
//! The calendar is worked out here. Of chrono only one thing is asked: how far
//! the clock of this PC is from UTC at a moment. A time that no clock shows, as
//! the summer time begins, goes on by what the clocks jump; one that is there
//! twice is the first of the two.

use chrono::{DateTime, FixedOffset, Local, Offset, TimeZone, Utc};

use crate::value::{Date, Duration, js_round, number_text, trim, units_of};

pub(crate) const DAY: f64 = 86_400_000.0;
const DAY_MS: i64 = 86_400_000;
/// A year is 365.2425 days, a month a twelfth of it; only for how long something is, never to move a date.
pub(crate) const YEAR: f64 = 365.2425 * DAY;
pub(crate) const MONTH: f64 = YEAR / 12.0;

/// No moment of JavaScript is further from 1970.
pub(crate) const LAST_MOMENT: i64 = 8_640_000_000_000_000;
const CLOCKS_KNOWN: i64 = 8_000_000_000_000_000;

/// The time zone dates are read and shown in.
#[derive(Debug, Clone, Copy)]
pub enum Zone {
    /// That of this PC.
    Local,
    Fixed(FixedOffset),
}

impl Zone {
    /// How far its clocks are from UTC at a moment, in milliseconds.
    fn offset(self, at: i64) -> i64 {
        let offset = match self {
            Zone::Fixed(offset) => offset,
            // Chrono cannot count quite as far as JavaScript, and nobody knows the clocks there.
            Zone::Local => DateTime::from_timestamp_millis(at.clamp(-CLOCKS_KNOWN, CLOCKS_KNOWN))
                .map_or_else(|| Utc.fix(), |at| Local.offset_from_utc_datetime(&at.naive_utc()).fix()),
        };
        i64::from(offset.local_minus_utc()) * 1000
    }

    /// The moment at which its clocks show this.
    fn moment(self, shown: i64) -> i64 {
        let [before, after] = [shown - DAY_MS, shown + DAY_MS].map(|near| self.offset(near));
        let is = |offset: i64| self.offset(shown - offset) == offset;
        match (is(before), is(after)) {
            (true, true) => shown - before.max(after),
            (false, true) => shown - after,
            // Also when neither is: the clocks have jumped over it.
            _ => shown - before,
        }
    }
}

/* ---- the calendar ---- */

/// The day as a number, 0 for the first of January 1970. A month may be any number.
fn day_number(year: i64, month: i64, day: i64) -> i64 {
    let (year, month) = (year + month.div_euclid(12), month.rem_euclid(12));
    // Counted from March, so that the day that is not always there is the last one.
    let (year, month) = if month < 2 { (year - 1, month + 10) } else { (year, month - 2) };
    let of_year = (month * 153 + 2) / 5 + day - 1;
    year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + of_year - 719_468
}

/// Year, month from 0, and day.
fn calendar(day_number: i64) -> (i64, i64, i64) {
    let days = day_number + 719_468;
    let era = days.div_euclid(146_097);
    let of_era = days.rem_euclid(146_097);
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * month + 2) / 5 + 1;
    let (month, next) = if month < 10 { (month + 2, 0) } else { (month - 10, 1) };
    (year + era * 400 + next, month, day)
}

/// A moment as the clocks and calendars of a zone show it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Shown {
    pub year: i64,
    /// From 0.
    pub month: i64,
    pub day: i64,
    /// From Sunday, 0.
    pub weekday: i64,
    pub hour: i64,
    pub minute: i64,
    pub second: i64,
    pub ms: i64,
    /// The day as a number, which no change of clocks can bend.
    pub day_number: i64,
    in_day: i64,
}

impl Shown {
    pub(crate) fn of(at: i64, zone: Zone) -> Shown {
        let shown = at + zone.offset(at);
        let (day_number, in_day) = (shown.div_euclid(DAY_MS), shown.rem_euclid(DAY_MS));
        let (year, month, day) = calendar(day_number);
        Shown {
            year,
            month,
            day,
            weekday: (day_number + 4).rem_euclid(7),
            hour: in_day / 3_600_000,
            minute: in_day / 60_000 % 60,
            second: in_day / 1000 % 60,
            ms: in_day % 1000,
            day_number,
            in_day,
        }
    }

    /// The same time on another day.
    fn on(self, year: i64, month: i64, day: i64, zone: Zone) -> i64 {
        zone.moment(day_number(year, month, day) * DAY_MS + self.in_day)
    }
}

/* ---- read ---- */

/// The next digits, exactly this many, as a number.
fn digits(text: &mut &[u8], count: usize) -> Option<i64> {
    let (found, rest) = text.split_at_checked(count)?;
    if !found.iter().all(u8::is_ascii_digit) {
        return None;
    }
    *text = rest;
    Some(found.iter().fold(0, |number, digit| number * 10 + i64::from(digit - b'0')))
}

fn sign(text: &mut &[u8], signs: &[u8]) -> Option<u8> {
    let (first, rest) = text.split_first()?;
    if !signs.contains(first) {
        return None;
    }
    *text = rest;
    Some(*first)
}

/// A whole ISO date, with or without a time; in local time unless it says otherwise.
pub(crate) fn read_date(text: &str, zone: Zone) -> Option<Date> {
    let rest = &mut text.as_bytes();
    let year = digits(rest, 4)?;
    sign(rest, b"-")?;
    let month = digits(rest, 2)? - 1;
    sign(rest, b"-")?;
    let day = digits(rest, 2)?;
    let mut in_day = 0;
    let mut offset = None;
    let time = !rest.is_empty();
    if time {
        sign(rest, b"T ")?;
        let hour = digits(rest, 2)?;
        sign(rest, b":")?;
        let minute = digits(rest, 2)?;
        let (mut second, mut ms) = (0, 0);
        if sign(rest, b":").is_some() {
            second = digits(rest, 2)?;
            if sign(rest, b".").is_some() {
                let count = rest.iter().take_while(|b| b.is_ascii_digit()).count();
                if !(1..=9).contains(&count) {
                    return None;
                }
                for place in 0..count {
                    let digit = digits(rest, 1)?;
                    if place < 3 {
                        ms += digit * [100, 10, 1][place];
                    }
                }
            }
        }
        if hour > 23 || minute > 59 || second > 59 {
            return None;
        }
        in_day = ((hour * 60 + minute) * 60 + second) * 1000 + ms;
        if !rest.is_empty() {
            let _ = sign(rest, b" ");
            offset = Some(match sign(rest, b"Z+-")? {
                b'Z' => 0,
                before => {
                    let hours = digits(rest, 2)?;
                    let _ = sign(rest, b":");
                    let minutes = hours * 60 + digits(rest, 2)?;
                    if before == b'-' { -minutes } else { minutes }
                }
            });
        }
        if !rest.is_empty() {
            return None;
        }
    }
    let number = day_number(year, month, day);
    if !(0..12).contains(&month) || calendar(number) != (year, month, day) {
        return None;
    }
    if let Some(offset) = offset {
        return Some(Date { at: number * DAY_MS + in_day - offset * 60_000, time });
    }
    // The day first and then the time, as the app does: some clocks change at midnight.
    let start = Shown::of(zone.moment(number * DAY_MS), zone);
    Some(Date { at: zone.moment(start.day_number * DAY_MS + in_day), time })
}

const HOUR: f64 = 3_600_000.0;

/// Months and milliseconds of a unit. `M` is a month and `m` a minute.
fn unit(name: &str) -> Option<(f64, f64)> {
    let small = name.to_ascii_lowercase();
    Some(match if name.len() == 1 { name } else { small.as_str() } {
        "y" | "year" | "years" => (12.0, 0.0),
        "M" | "month" | "months" => (1.0, 0.0),
        "w" | "week" | "weeks" => (0.0, 7.0 * DAY),
        "d" | "day" | "days" => (0.0, DAY),
        "h" | "hour" | "hours" => (0.0, HOUR),
        "m" | "minute" | "minutes" => (0.0, 60_000.0),
        "s" | "second" | "seconds" => (0.0, 1000.0),
        "millisecond" | "milliseconds" => (0.0, 1.0),
        _ => return None,
    })
}

/// `1d`, `2 weeks`, `1M 2d`. A sign counts for all that follows, up to the next one.
pub(crate) fn read_duration(text: &str) -> Option<Duration> {
    // Anything this long is not a duration, however it goes on.
    if text.is_empty() || units_of(text) > 200 {
        return None;
    }
    let mut rest = trim(text);
    let mut sign = 1.0;
    let mut found = Duration { ms: 0.0, months: 0.0 };
    loop {
        if let Some(after) = rest.strip_prefix(['+', '-']) {
            sign = if rest.starts_with('-') { -1.0 } else { 1.0 };
            rest = trim(after);
        }
        let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
        let mut end = digits(rest);
        if rest[end..].starts_with('.') {
            let part = digits(&rest[end + 1..]);
            // Without digits behind it, a point belongs to nothing.
            end += if part > 0 { part + 1 } else { 0 };
        }
        let number: f64 = rest[..end].parse().ok()?;
        rest = trim(&rest[end..]);
        let end = rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        let (months, ms) = unit(&rest[..end])?;
        found.months += sign * number * months;
        found.ms += sign * number * ms;
        rest = trim(&rest[end..]);
        if rest.is_empty() {
            return Some(found);
        }
    }
}

/* ---- moved ---- */

fn in_range(at: i64) -> Option<i64> {
    (at.abs() <= LAST_MOMENT).then_some(at)
}

/// The same day of another month, or its last day where there is no such day.
fn move_months(at: i64, months: f64, zone: Zone) -> Option<i64> {
    // More than there are between the first moment and the last.
    if months.abs() > 1e7 {
        return None;
    }
    let day = Shown::of(at, zone).day;
    let on = |at: i64, months: i64, day: i64| {
        let shown = Shown::of(at, zone);
        in_range(shown.on(shown.year, shown.month + months, day, zone))
    };
    let first = on(at, 0, 1)?;
    let moved = on(first, months as i64, Shown::of(first, zone).day)?;
    let last = on(moved, 1, 0)?;
    on(moved, 0, day.min(Shown::of(last, zone).day))
}

/// Nothing when it leads out of the years 0 to 9999.
pub(crate) fn move_date(date: Date, duration: Duration, sign: f64, zone: Zone) -> Option<Date> {
    let months = duration.months.trunc();
    let mut ms = js_round(sign * (duration.ms + (duration.months - months) * MONTH));
    if !ms.is_finite() || ms.abs() > 2e16 {
        return None;
    }
    let mut at = if months == 0.0 { date.at } else { move_months(date.at, sign * months, zone)? };
    if !date.time {
        // A whole day moves by whole days, also over a night of 23 hours.
        let days = (ms / DAY).trunc();
        if days != 0.0 {
            let shown = Shown::of(at, zone);
            at = in_range(shown.on(shown.year, shown.month, shown.day + days as i64, zone))?;
        }
        ms -= days * DAY;
    }
    at = in_range(at + ms as i64)?;
    (0..=9999).contains(&Shown::of(at, zone).year).then_some(Date { at, time: date.time || ms != 0.0 })
}

/// Counted by the calendar.
pub(crate) fn days_between(a: i64, b: i64, zone: Zone) -> i64 {
    Shown::of(a, zone).day_number - Shown::of(b, zone).day_number
}

pub(crate) fn date_minus_date(a: Date, b: Date, zone: Zone) -> Duration {
    let ms = if a.time || b.time { a.at - b.at } else { days_between(a.at, b.at, zone) * DAY_MS };
    Duration { ms: ms as f64, months: 0.0 }
}

pub(crate) fn start_of_day(at: i64, zone: Zone) -> Date {
    Date { at: zone.moment(Shown::of(at, zone).day_number * DAY_MS), time: false }
}

/* ---- written ---- */

fn pad(value: i64, width: usize) -> String {
    let text = value.to_string();
    format!("{}{text}", "0".repeat(width.saturating_sub(text.len())))
}

pub(crate) fn date_text(date: Date, zone: Zone) -> String {
    let at = Shown::of(date.at, zone);
    let day = format!("{}-{}-{}", pad(at.year, 4), pad(at.month + 1, 2), pad(at.day, 2));
    if !date.time {
        return day;
    }
    let seconds = if at.second == 0 { String::new() } else { format!(":{}", pad(at.second, 2)) };
    format!("{day} {}:{}{seconds}", pad(at.hour, 2), pad(at.minute, 2))
}

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const WEEKDAY_NAMES: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

fn ordinal(value: i64) -> String {
    let end = match (value % 100, value % 10) {
        (11..=13, _) => "th",
        (_, 1) => "st",
        (_, 2) => "nd",
        (_, 3) => "rd",
        _ => "th",
    };
    format!("{value}{end}")
}

/// The app counts days with `Date.UTC`, to which the years 0 to 99 are those from 1900 on.
fn counted(year: i64, month: i64, day: i64) -> i64 {
    day_number(if (0..100).contains(&year) { year + 1900 } else { year }, month, day)
}

/// The week a date is in, and the year that week belongs to: that of its
/// Thursday for weeks from Monday, that of its Saturday for weeks from Sunday.
fn week_of(at: Shown, iso: bool) -> (i64, i64) {
    let into_week = if iso { (at.weekday + 6) % 7 } else { at.weekday };
    let telling = counted(at.year, at.month, at.day) - into_week + if iso { 3 } else { 6 };
    let year = calendar(telling).0;
    (year, (telling - counted(year, 0, 1)).div_euclid(7) + 1)
}

fn offset_text(at: i64, zone: Zone, between: &str) -> String {
    let minutes = zone.offset(at) / 60_000;
    let size = minutes.abs();
    format!("{}{}{between}{}", if minutes < 0 { '-' } else { '+' }, pad(size / 60, 2), pad(size % 60, 2))
}

/// What a token stands for, or nothing when it is none.
fn token(name: &str, date: i64, at: Shown, zone: Zone) -> Option<String> {
    let twelve = if at.hour % 12 == 0 { 12 } else { at.hour % 12 };
    let (month, weekday) = (MONTH_NAMES[at.month as usize], WEEKDAY_NAMES[at.weekday as usize]);
    Some(match name {
        "YYYY" => pad(at.year, 4),
        "YY" => pad(at.year % 100, 2),
        "Q" => (at.month / 3 + 1).to_string(),
        "M" => (at.month + 1).to_string(),
        "MM" => pad(at.month + 1, 2),
        "MMM" => month[..3].to_string(),
        "MMMM" => month.to_string(),
        "D" => at.day.to_string(),
        "DD" => pad(at.day, 2),
        "Do" => ordinal(at.day),
        "d" => at.weekday.to_string(),
        "ddd" => weekday[..3].to_string(),
        "dddd" => weekday.to_string(),
        "E" => (if at.weekday == 0 { 7 } else { at.weekday }).to_string(),
        "w" => week_of(at, false).1.to_string(),
        "ww" => pad(week_of(at, false).1, 2),
        "gggg" => pad(week_of(at, false).0, 4),
        "W" => week_of(at, true).1.to_string(),
        "WW" => pad(week_of(at, true).1, 2),
        "GGGG" => pad(week_of(at, true).0, 4),
        "H" => at.hour.to_string(),
        "HH" => pad(at.hour, 2),
        "h" => twelve.to_string(),
        "hh" => pad(twelve, 2),
        "m" => at.minute.to_string(),
        "mm" => pad(at.minute, 2),
        "s" => at.second.to_string(),
        "ss" => pad(at.second, 2),
        "SSS" => pad(at.ms, 3),
        "A" => (if at.hour < 12 { "AM" } else { "PM" }).to_string(),
        "a" => (if at.hour < 12 { "am" } else { "pm" }).to_string(),
        "X" => date.div_euclid(1000).to_string(),
        "x" => date.to_string(),
        "Z" => offset_text(date, zone, ":"),
        "ZZ" => offset_text(date, zone, ""),
        _ => return None,
    })
}

/// A date written by a format such as `YYYY-MM-DD`. What is no token is copied,
/// and so is text in square brackets, without them.
pub(crate) fn format_date(format: &str, date: i64, zone: Zone) -> String {
    let at = Shown::of(date, zone);
    let mut out = String::new();
    let mut rest = format;
    while let Some(first) = rest.chars().next() {
        if first == '[' {
            let inside = &rest[1..];
            if let Some(end) = inside.find(['[', ']']).filter(|end| inside[*end..].starts_with(']')) {
                out.push_str(&inside[..end]);
                rest = &inside[end + 1..];
                continue;
            }
        }
        let length = if rest.starts_with("Do") {
            2
        } else if first.is_ascii_alphabetic() {
            rest.bytes().take_while(|b| *b == first as u8).count()
        } else {
            out.push(first);
            rest = &rest[first.len_utf8()..];
            continue;
        };
        let (piece, after) = rest.split_at(length);
        match token(piece, date, at, zone) {
            Some(text) => out.push_str(&text),
            None => out.push_str(piece),
        }
        rest = after;
    }
    out
}

/// `3 days ago`, `in 1 hour`.
pub(crate) fn relative(date: Date, now: i64, zone: Zone) -> String {
    let said = |count: f64, unit: &str, past: bool| {
        let many = if count == 1.0 { "" } else { "s" };
        let count = number_text(count);
        if past { format!("{count} {unit}{many} ago") } else { format!("in {count} {unit}{many}") }
    };
    let by_days = |days: i64, past: bool| {
        if days < 30 {
            return said(days as f64, "day", past);
        }
        let (length, unit) = if days < 365 { (MONTH, "month") } else { (YEAR, "year") };
        said(js_round(days as f64 * DAY / length).max(1.0), unit, past)
    };
    if !date.time {
        let days = days_between(date.at, now, zone);
        return match days {
            0 => "today".to_string(),
            -1 => "yesterday".to_string(),
            1 => "tomorrow".to_string(),
            _ => by_days(days.abs(), days < 0),
        };
    }
    let ms = date.at - now;
    let minutes = ms.abs() / 60_000;
    match minutes {
        0 => "just now".to_string(),
        1..60 => said(minutes as f64, "minute", ms < 0),
        60..1440 => said((minutes / 60) as f64, "hour", ms < 0),
        _ => by_days(minutes / 1440, ms < 0),
    }
}
