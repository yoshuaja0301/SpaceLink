//! Regular expressions that cannot hang.
//!
//! A base can come from an AI or from another person, and `/a*a*a*a*b/` on a
//! long text takes hours where all ways are tried. So no place of the pattern is
//! tried twice at the same place of the text, which bounds the work by the one
//! times the other, and every bit of it is counted by the caller.
//!
//! Written as in JavaScript, and told apart from what is no pattern as it is
//! there, with the older ways of writing it that hold without the flag `u`.
//! References back (`\1`) are refused: they need all places tried again. And a
//! repeated group that can match nothing, as in `(b??)?`, may stop earlier than
//! there.
//!
//! A text is looked at in units of UTF-16, as JavaScript does; with the flag `u`
//! by characters.

use std::collections::HashMap;
use std::sync::OnceLock;

use icu_properties::props::{GeneralCategory, GeneralCategoryGroup, Script};
use icu_properties::script::ScriptWithExtensions;
use icu_properties::{CodePointMapData, PropertyParser};

use crate::value::{Text, is_space};

const MAX_PATTERN: usize = 200;
const MAX_PROGRAM: usize = 2_000;

const TOO_SLOW: &str = "This pattern could run for a very long time.";
const NO_PATTERN: &str = "This pattern cannot be read.";

/// From one unit of a text to another.
pub(crate) type Part = (usize, usize);

pub(crate) struct Match {
    pub start: usize,
    pub end: usize,
    /// The groups, from the first on.
    pub groups: Vec<Option<Part>>,
}

/// A pattern of a formula, ready to run.
#[derive(Debug)]
pub struct Pattern {
    pub source: Text,
    pub flags: Text,
    unicode: bool,
    groups: usize,
    /// The numbers of the named groups, from 0.
    names: Vec<(String, usize)>,
    program: Vec<Step>,
}

impl Pattern {
    /// Or a sentence instead: why it is refused.
    pub(crate) fn new(source: &str, flags: &str) -> Result<Pattern, String> {
        if let Some(wrong) = flags.chars().find(|flag| !"gimsu".contains(*flag)) {
            return Err(format!("A pattern cannot have the flag \"{wrong}\"."));
        }
        let units: Vec<u16> = source.encode_utf16().collect();
        if units.len() > MAX_PATTERN {
            return Err(format!("This pattern is too long. It may have up to {MAX_PATTERN} characters."));
        }
        let has = |flag: char| flags.contains(flag);
        let twice = "gimsu".chars().any(|flag| flags.matches(flag).count() > 1);
        let chars = Chars { source: &units, unicode: has('u'), any_case: has('i'), dot_all: has('s') };
        if twice || !Checker::is_pattern(&chars) {
            return Err(NO_PATTERN.to_string());
        }
        let mut reader = Reader { chars: &chars, lines: has('m'), at: 0, groups: 0, names: Vec::new() };
        let tree = reader.read()?;
        let mut program = Program(Vec::new());
        program.write(&tree)?;
        program.add(Step::Done)?;
        Ok(Pattern {
            source: source.into(),
            flags: flags.into(),
            unicode: has('u'),
            groups: reader.groups,
            names: reader.names,
            program: program.0,
        })
    }

    pub(crate) fn is_global(&self) -> bool {
        self.flags.contains('g')
    }

    pub(crate) fn has_names(&self) -> bool {
        !self.names.is_empty()
    }

    /// The number of a named group.
    pub(crate) fn named(&self, name: &str) -> Option<usize> {
        self.names.iter().find(|(one, _)| one == name).map(|(_, number)| *number)
    }

    /// A search through one text. `spend` is told of the work, 1 for about a hundred steps, and may end it.
    pub(crate) fn on<'a, E>(
        &'a self,
        text: &'a [u16],
        spend: impl Fn(f64) -> Result<(), E> + 'a,
    ) -> Result<Search<'a, E>, E> {
        let width = text.len() + 1;
        // One bit for each place of the program at each place of the text.
        let bits = self.program.len() * width;
        spend(bits as f64 / 100_000.0)?;
        Ok(Search {
            pattern: self,
            text,
            spend: Box::new(spend),
            width,
            tried: vec![0; bits.div_ceil(64)],
            marks: Vec::new(),
            saved: vec![None; self.groups * 2],
            steps: 0,
        })
    }
}

/* ---- which characters are meant ---- */

/// What is the same but for capitals. Without the flag `u` JavaScript goes by
/// the capital of a unit, with it by the small letter: the Kelvin sign is a k
/// only there.
struct Cases {
    all: HashMap<u32, Vec<u32>>,
}

impl Cases {
    fn made(same: impl Fn(char) -> u32) -> Cases {
        let mut together: HashMap<u32, Vec<u32>> = HashMap::new();
        for c in (0..0x2_0000).filter_map(char::from_u32) {
            let to = same(c);
            if to != u32::from(c) {
                together.entry(to).or_insert_with(|| vec![to]).push(u32::from(c));
            }
        }
        let mut all = HashMap::new();
        for group in together.into_values() {
            for one in &group {
                all.insert(*one, group.clone());
            }
        }
        Cases { all }
    }

    fn of(unicode: bool) -> &'static Cases {
        static UNITS: OnceLock<Cases> = OnceLock::new();
        static CHARACTERS: OnceLock<Cases> = OnceLock::new();
        if unicode {
            CHARACTERS.get_or_init(|| {
                Cases::made(|c| match c {
                    // These two have no small letter of one character that is only theirs.
                    '\u{130}' | '\u{131}' => u32::from(c),
                    // And these are pairs, each the same letter made in two ways.
                    '\u{1fd3}' => 0x390,
                    '\u{1fe3}' => 0x3b0,
                    '\u{fb06}' => 0xfb05,
                    _ => u32::from(one(one(c, char::to_uppercase), char::to_lowercase)),
                })
            })
        } else {
            UNITS.get_or_init(|| {
                Cases::made(|c| {
                    let capital = one(c, char::to_uppercase);
                    // A unit is never more than one, and what is not ASCII never becomes it.
                    let stays = c > '\u{ffff}' || capital > '\u{ffff}' || (!c.is_ascii() && capital.is_ascii());
                    u32::from(if stays { c } else { capital })
                })
            })
        }
    }
}

/// The other case of a character, where that is one character.
fn one<I: Iterator<Item = char>>(c: char, change: impl Fn(char) -> I) -> char {
    let mut changed = change(c);
    match (changed.next(), changed.next()) {
        (Some(only), None) => only,
        _ => c,
    }
}

#[derive(Debug, Clone, Copy)]
enum Fold {
    None,
    Units,
    Characters,
}

#[derive(Debug, Clone)]
enum Member {
    Range(u32, u32),
    Digit,
    Space,
    Word { extra: bool },
    Category(GeneralCategoryGroup),
    Script(Script),
    ScriptWithMore(Script),
}

impl Member {
    fn has(&self, c: u32) -> bool {
        match self {
            Member::Range(from, to) => (*from..=*to).contains(&c),
            Member::Digit => (0x30..=0x39).contains(&c),
            Member::Space => char::from_u32(c).is_some_and(is_space),
            Member::Word { extra } => is_word(Some(c)) || (*extra && matches!(c, 0x17f | 0x212a)),
            Member::Category(group) => group.contains(CodePointMapData::<GeneralCategory>::new().get32(c)),
            Member::Script(script) => CodePointMapData::<Script>::new().get32(c) == *script,
            Member::ScriptWithMore(script) => ScriptWithExtensions::new().has_script32(c, *script),
        }
    }
}

/// `[a-z]`, `\w`, `.` or one letter.
#[derive(Debug, Clone)]
struct Set {
    /// Each with whether it is what is not that.
    members: Vec<(Member, bool)>,
    not: bool,
    fold: Fold,
}

impl Set {
    fn holds(&self, c: u32) -> bool {
        self.members.iter().any(|(member, not)| member.has(c) != *not)
    }

    fn has(&self, c: u32) -> bool {
        let unicode = match self.fold {
            Fold::None => return self.holds(c) != self.not,
            Fold::Units => false,
            Fold::Characters => true,
        };
        let found = match Cases::of(unicode).all.get(&c) {
            Some(same) => same.iter().any(|one| self.holds(*one)),
            None => self.holds(c),
        };
        found != self.not
    }
}

fn is_word(c: Option<u32>) -> bool {
    c.is_some_and(|c| u8::try_from(c).is_ok_and(|c| c.is_ascii_alphanumeric() || c == b'_'))
}

fn is_line_end(c: Option<u32>) -> bool {
    matches!(c, Some(0xa | 0xd | 0x2028 | 0x2029))
}

/* ---- a pattern, unit by unit ---- */

/// It is no pattern of JavaScript.
struct Wrong;

/// One part of a class: a character, or many that cannot be the end of a range.
enum Atom {
    One(u32),
    Many(Member, bool),
}

struct Chars<'a> {
    source: &'a [u16],
    unicode: bool,
    any_case: bool,
    dot_all: bool,
}

const fn unit(c: char) -> u16 {
    c as u16
}

impl Chars<'_> {
    fn unit(&self, at: usize) -> Option<char> {
        // Half of a pair is none of the signs that are asked for.
        self.source.get(at).map(|c| char::from_u32(u32::from(*c)).unwrap_or('\u{fffd}'))
    }

    fn is(&self, at: usize, what: &str) -> bool {
        what.chars().enumerate().all(|(i, c)| self.source.get(at + i) == Some(&unit(c)))
    }

    /// The character at a place, and behind it.
    fn character(&self, at: usize) -> Option<(u32, usize)> {
        character_at(self.source, at, self.unicode).map(|(c, length)| (c, at + length))
    }

    /// Digits as a number, and behind them.
    fn number(&self, mut at: usize) -> Option<(f64, usize)> {
        let mut digits = String::new();
        while let Some(digit) = self.unit(at).filter(char::is_ascii_digit) {
            digits.push(digit);
            at += 1;
        }
        digits.parse().ok().map(|number| (number, at))
    }

    fn hex(&self, at: usize, count: usize) -> Option<(u32, usize)> {
        let mut value = 0;
        for i in 0..count {
            value = value * 16 + self.unit(at + i)?.to_digit(16)?;
        }
        Some((value, at + count))
    }

    fn set(&self, members: Vec<(Member, bool)>, not: bool) -> Set {
        let fold = match (self.any_case, self.unicode) {
            (false, _) => Fold::None,
            (true, false) => Fold::Units,
            (true, true) => Fold::Characters,
        };
        Set { members, not, fold }
    }

    fn atom_set(&self, atom: Atom) -> Set {
        match atom {
            Atom::One(c) => self.set(vec![(Member::Range(c, c), false)], false),
            Atom::Many(member, not) => self.set(vec![(member, not)], false),
        }
    }

    fn dot(&self) -> Set {
        let ends = [(0xa, 0xa), (0xd, 0xd), (0x2028, 0x2029)];
        let members = ends.map(|(from, to)| (Member::Range(from, to), false)).to_vec();
        Set { members: if self.dot_all { Vec::new() } else { members }, not: true, fold: Fold::None }
    }

    /// What follows a `\` for one or more characters, and what is behind it. `at` is behind the `\`.
    fn escape(&self, at: usize, in_class: bool, names: bool) -> Result<(Atom, usize), Wrong> {
        let Some((c, after)) = self.character(at) else { return Err(Wrong) };
        let one = |c: u32| Ok((Atom::One(c), after));
        let Some(letter) = char::from_u32(c) else { return if self.unicode { Err(Wrong) } else { one(c) } };
        let many = |member: Member| Ok((Atom::Many(member, letter.is_ascii_uppercase()), after));
        match letter {
            'd' | 'D' => return many(Member::Digit),
            's' | 'S' => return many(Member::Space),
            'w' | 'W' => return many(Member::Word { extra: self.unicode && self.any_case }),
            'f' => return one(0xc),
            'n' => return one(0xa),
            'r' => return one(0xd),
            't' => return one(0x9),
            'v' => return one(0xb),
            'b' if in_class => return one(0x8),
            'x' => {
                if let Some((c, after)) = self.hex(after, 2) {
                    return Ok((Atom::One(c), after));
                }
            }
            'u' => {
                if let Some(found) = self.unicode_escape(after) {
                    return Ok((Atom::One(found.0), found.1));
                }
            }
            'c' => {
                if let Some(control) = self.unit(after).filter(char::is_ascii_alphabetic) {
                    return Ok((Atom::One(u32::from(control) % 32), after + 1));
                }
            }
            'p' | 'P' if self.unicode => {
                let (member, end) = self.property(after).ok_or(Wrong)?;
                return Ok((Atom::Many(member, letter == 'P'), end));
            }
            '0' if self.unicode => {
                return if self.unit(after).is_some_and(|c| c.is_ascii_digit()) { Err(Wrong) } else { one(0) };
            }
            '0'..='7' if !self.unicode => {
                // By their number in eights, as very old patterns have it.
                let (mut value, mut end) = (c - 0x30, after);
                while let Some(digit) =
                    self.unit(end).and_then(|c| c.to_digit(8)).filter(|_| value < 32 && end < at + 3)
                {
                    value = value * 8 + digit;
                    end += 1;
                }
                return Ok((Atom::One(value), end));
            }
            'k' if !self.unicode && names => return Err(Wrong),
            _ => {}
        }
        let sign = "^$\\.*+?()[]{}|/".contains(letter) || (in_class && letter == '-');
        if self.unicode && !sign { Err(Wrong) } else { one(c) }
    }

    /// `\u0041`, and with the flag `u` also `\u{41}` and two halves of a pair. `at` is behind the `u`.
    fn unicode_escape(&self, at: usize) -> Option<(u32, usize)> {
        if self.unicode && self.is(at, "{") {
            let mut value = 0;
            let mut end = at + 1;
            while let Some(digit) = self.unit(end).and_then(|c| c.to_digit(16)) {
                value = (value * 16 + digit).min(0x11_0000);
                end += 1;
            }
            return (end > at + 1 && self.is(end, "}") && value <= 0x10_ffff).then_some((value, end + 1));
        }
        let (first, end) = self.hex(at, 4)?;
        if self.unicode
            && (0xd800..0xdc00).contains(&first)
            && self.is(end, "\\u")
            && let Some((second, end)) = self.hex(end + 2, 4).filter(|(second, _)| (0xdc00..0xe000).contains(second))
        {
            return Some((0x1_0000 + ((first - 0xd800) << 10) + (second - 0xdc00), end));
        }
        Some((first, end))
    }

    /// `{L}`, `{General_Category=Lu}`, `{Script=Greek}`, `{scx=Grek}`.
    fn property(&self, at: usize) -> Option<(Member, usize)> {
        if !self.is(at, "{") {
            return None;
        }
        let length = self.source[at + 1..].iter().position(|c| *c == unit('}'))?;
        let inside = String::from_utf16(&self.source[at + 1..at + 1 + length]).ok()?;
        let category =
            |name: &str| PropertyParser::<GeneralCategoryGroup>::new().get_strict(name).map(Member::Category);
        let script = |name: &str| PropertyParser::<Script>::new().get_strict(name);
        let member = match inside.split_once('=') {
            None => category(&inside)?,
            Some(("General_Category" | "gc", name)) => category(name)?,
            Some(("Script" | "sc", name)) => Member::Script(script(name)?),
            Some(("Script_Extensions" | "scx", name)) => Member::ScriptWithMore(script(name)?),
            Some(_) => return None,
        };
        Some((member, at + length + 2))
    }

    /// `[…]`, and what is behind it. `at` is where it begins.
    fn class(&self, at: usize, names: bool) -> Result<(Set, usize), Wrong> {
        let not = self.is(at + 1, "^");
        let mut at = at + 1 + usize::from(not);
        let mut members = Vec::new();
        let member = |atom: Atom| match atom {
            Atom::One(c) => (Member::Range(c, c), false),
            Atom::Many(member, not) => (member, not),
        };
        while !self.is(at, "]") {
            let (first, after) = self.class_atom(at, names)?;
            at = after;
            if !self.is(at, "-") || self.is(at + 1, "]") || at + 1 >= self.source.len() {
                members.push(member(first));
                continue;
            }
            let (second, after) = self.class_atom(at + 1, names)?;
            at = after;
            match (first, second) {
                (Atom::One(from), Atom::One(to)) if from <= to => members.push((Member::Range(from, to), false)),
                (Atom::One(_), Atom::One(_)) => return Err(Wrong),
                _ if self.unicode => return Err(Wrong),
                // `[\w-.]` has a dash and no range.
                (first, second) => members.extend([member(first), member(Atom::One(0x2d)), member(second)]),
            }
        }
        Ok((self.set(members, not), at + 1))
    }

    fn class_atom(&self, at: usize, names: bool) -> Result<(Atom, usize), Wrong> {
        if !self.is(at, "\\") {
            return self.character(at).map(|(c, after)| (Atom::One(c), after)).ok_or(Wrong);
        }
        if !self.unicode && self.is(at + 1, "c") {
            // Here a digit or `_` may follow too. Anything else, and the `\` is only that.
            return Ok(match self.unit(at + 2).filter(|c| c.is_ascii_alphanumeric() || *c == '_') {
                Some(control) => (Atom::One(u32::from(control) % 32), at + 3),
                None => (Atom::One(0x5c), at + 1),
            });
        }
        self.escape(at + 1, true, names)
    }
}

fn character_at(text: &[u16], at: usize, unicode: bool) -> Option<(u32, usize)> {
    let first = u32::from(*text.get(at)?);
    if unicode
        && (0xd800..0xdc00).contains(&first)
        && let Some(second) = text.get(at + 1).map(|c| u32::from(*c)).filter(|c| (0xdc00..0xe000).contains(c))
    {
        return Some((0x1_0000 + ((first - 0xd800) << 10) + (second - 0xdc00), 2));
    }
    Some((first, 1))
}

/* ---- whether it is a pattern ---- */

/// The groups of a pattern, found before it is read: `\k<name>` may stand before the group it means.
struct Checker<'a> {
    chars: &'a Chars<'a>,
    at: usize,
    groups: usize,
    names: Vec<String>,
    /// References to a group: by number, or by name.
    numbers: Vec<f64>,
    named: Vec<String>,
}

impl Checker<'_> {
    fn is_pattern(chars: &Chars<'_>) -> bool {
        let check = |names: bool| {
            let mut checker =
                Checker { chars, at: 0, groups: 0, names: Vec::new(), numbers: Vec::new(), named: Vec::new() };
            let read = checker.either(names).is_ok() && checker.at == chars.source.len();
            (read, checker)
        };
        let (mut read, mut checker) = check(chars.unicode);
        // Without `u`, `\k` is a reference only where a group has a name.
        if !chars.unicode && !checker.names.is_empty() {
            (read, checker) = check(true);
        }
        let groups = checker.groups as f64;
        read && (!chars.unicode || checker.numbers.iter().all(|number| *number <= groups))
            && checker.named.iter().all(|name| checker.names.contains(name))
    }

    fn take(&mut self, what: &str) -> bool {
        let is = self.chars.is(self.at, what);
        self.at += if is { what.len() } else { 0 };
        is
    }

    fn either(&mut self, names: bool) -> Result<(), Wrong> {
        loop {
            while self.at < self.chars.source.len() && !self.chars.is(self.at, "|") && !self.chars.is(self.at, ")") {
                if self.one(names)? {
                    self.repeat()?;
                }
            }
            if !self.take("|") {
                return Ok(());
            }
        }
    }

    /// `*`, `+`, `?`, `{2,5}`, and a `?` behind them.
    fn repeat(&mut self) -> Result<(), Wrong> {
        if !(self.take("*") || self.take("+") || self.take("?")) {
            let Some((min, max, after)) = count_at(self.chars, self.at) else { return Ok(()) };
            // Beyond this all numbers are as good as endless.
            if min.min(2_147_483_647.0) > max.min(2_147_483_647.0) {
                return Err(Wrong);
            }
            self.at = after;
        }
        self.take("?");
        Ok(())
    }

    /// Whether what was read may be repeated.
    fn one(&mut self, names: bool) -> Result<bool, Wrong> {
        let chars = self.chars;
        match chars.unit(self.at) {
            Some('(') => return self.group(names),
            Some('^' | '$') => {
                self.at += 1;
                return Ok(false);
            }
            Some('[') => self.at = chars.class(self.at, names)?.1,
            Some('\\') => return self.escape(names),
            Some('*' | '+' | '?') => return Err(Wrong),
            Some('{') if chars.unicode || count_at(chars, self.at).is_some() => return Err(Wrong),
            Some('}' | ']') if chars.unicode => return Err(Wrong),
            _ => self.at = chars.character(self.at).ok_or(Wrong)?.1,
        }
        Ok(true)
    }

    fn escape(&mut self, names: bool) -> Result<bool, Wrong> {
        let chars = self.chars;
        let next = chars.unit(self.at + 1).ok_or(Wrong)?;
        match next {
            'b' | 'B' => {
                self.at += 2;
                return Ok(false);
            }
            '1'..='9' => {
                let (number, after) = chars.number(self.at + 1).ok_or(Wrong)?;
                self.numbers.push(number);
                self.at = after;
            }
            'k' if names => {
                self.at += 2;
                if !self.take("<") {
                    return Err(Wrong);
                }
                let name = self.name()?;
                self.named.push(name);
            }
            // Without a letter behind it, the `\` is only that.
            'c' if !chars.unicode && !chars.unit(self.at + 2).is_some_and(|c| c.is_ascii_alphabetic()) => self.at += 1,
            _ => self.at = chars.escape(self.at + 1, false, names)?.1,
        }
        Ok(true)
    }

    fn group(&mut self, names: bool) -> Result<bool, Wrong> {
        self.at += 1;
        let mut repeats = true;
        if self.take("?=") || self.take("?!") {
            repeats = !self.chars.unicode;
        } else if self.take("?<=") || self.take("?<!") {
            repeats = false;
        } else if self.take("?<") {
            self.groups += 1;
            let name = self.name()?;
            if self.names.contains(&name) {
                return Err(Wrong);
            }
            self.names.push(name);
        } else if self.take("?") {
            self.modifiers()?;
        } else {
            self.groups += 1;
        }
        self.either(names)?;
        if self.take(")") { Ok(repeats) } else { Err(Wrong) }
    }

    /// The `:` of `(?:`, or `i-ms:`, each of the letters once.
    fn modifiers(&mut self) -> Result<(), Wrong> {
        let mut seen = String::new();
        let mut less = false;
        loop {
            match self.chars.unit(self.at) {
                Some(':') if !less || seen.len() > 1 => {
                    self.at += 1;
                    return Ok(());
                }
                Some('-') if !less => less = true,
                Some(flag @ ('i' | 'm' | 's')) if !seen.contains(flag) => {}
                _ => return Err(Wrong),
            }
            seen.extend(self.chars.unit(self.at));
            self.at += 1;
        }
    }

    /// The name of a group, up to the `>` behind it.
    fn name(&mut self) -> Result<String, Wrong> {
        let mut name = String::new();
        // Pairs count as one character here with and without `u`.
        let chars = Chars { unicode: true, ..*self.chars };
        loop {
            let (mut c, mut after) = chars.character(self.at).ok_or(Wrong)?;
            if c == u32::from('>') && !name.is_empty() {
                self.at = after;
                return Ok(name);
            }
            if c == u32::from('\\') {
                if !chars.is(after, "u") {
                    return Err(Wrong);
                }
                (c, after) = chars.unicode_escape(after + 1).ok_or(Wrong)?;
            }
            let c = char::from_u32(c).ok_or(Wrong)?;
            if !(c == '$' || c == '_' || if name.is_empty() { starts_id(c) } else { goes_on_id(c) }) {
                return Err(Wrong);
            }
            name.push(c);
            self.at = after;
        }
    }
}

fn starts_id(c: char) -> bool {
    use icu_properties::{CodePointSetData, props::IdStart};
    CodePointSetData::new::<IdStart>().contains(c)
}

fn goes_on_id(c: char) -> bool {
    use icu_properties::{CodePointSetData, props::IdContinue};
    matches!(c, '\u{200c}' | '\u{200d}') || CodePointSetData::new::<IdContinue>().contains(c)
}

/// `{2}`, `{2,}` or `{2,5}` as the fewest and the most, and what is behind it.
fn count_at(chars: &Chars<'_>, at: usize) -> Option<(f64, f64, usize)> {
    if !chars.is(at, "{") {
        return None;
    }
    let (min, mut end) = chars.number(at + 1)?;
    let mut max = min;
    if chars.is(end, ",") {
        (max, end) = chars.number(end + 1).unwrap_or((f64::INFINITY, end + 1));
    }
    chars.is(end, "}").then_some((min, max, end + 1))
}

/* ---- the pattern as a tree ---- */

enum Tree {
    Char(Option<Set>),
    Place(Place),
    All(Vec<Tree>),
    Any(Vec<Tree>),
    Group(Box<Tree>, usize),
    Repeat { of: Box<Tree>, min: f64, max: f64, greedy: bool, groups: Part },
    Look { of: Box<Tree>, behind: bool, not: bool },
}

#[derive(Debug, Clone, Copy)]
enum Place {
    Start { lines: bool },
    End { lines: bool },
    WordEdge { not: bool },
}

struct Reader<'a> {
    chars: &'a Chars<'a>,
    lines: bool,
    at: usize,
    groups: usize,
    names: Vec<(String, usize)>,
}

impl Reader<'_> {
    fn read(&mut self) -> Result<Tree, String> {
        let tree = self.either()?;
        if self.at < self.chars.source.len() { Err(NO_PATTERN.to_string()) } else { Ok(tree) }
    }

    fn either(&mut self) -> Result<Tree, String> {
        let first = self.sequence()?;
        if !self.chars.is(self.at, "|") {
            return Ok(first);
        }
        let mut items = vec![first];
        while self.chars.is(self.at, "|") {
            self.at += 1;
            items.push(self.sequence()?);
        }
        Ok(Tree::Any(items))
    }

    fn sequence(&mut self) -> Result<Tree, String> {
        let mut items = Vec::new();
        while self.at < self.chars.source.len() && !self.chars.is(self.at, "|") && !self.chars.is(self.at, ")") {
            let before = self.groups;
            let item = self.one()?;
            items.push(self.repeated(item, before)?);
        }
        Ok(Tree::All(items))
    }

    fn repeated(&mut self, of: Tree, before: usize) -> Result<Tree, String> {
        let (min, max, after) = match self.chars.unit(self.at) {
            Some('*') => (0.0, f64::INFINITY, self.at + 1),
            Some('+') => (1.0, f64::INFINITY, self.at + 1),
            Some('?') => (0.0, 1.0, self.at + 1),
            _ => match count_at(self.chars, self.at) {
                Some(found) => found,
                None => return Ok(of),
            },
        };
        self.at = after;
        let greedy = !self.chars.is(self.at, "?");
        self.at += usize::from(!greedy);
        // Not needed for our own way of running it, but such a pattern would hang other programs that open the file.
        if varies(min, max) && holds_repeat(&of) {
            return Err(TOO_SLOW.to_string());
        }
        Ok(Tree::Repeat { of: Box::new(of), min, max, greedy, groups: (before, self.groups) })
    }

    fn one(&mut self) -> Result<Tree, String> {
        let chars = self.chars;
        let lines = self.lines;
        let set = |found: Result<(Set, usize), Wrong>| found.map_err(|_| NO_PATTERN.to_string());
        let (set, after) = match chars.unit(self.at) {
            Some('(') => return self.group(),
            Some('^') => {
                self.at += 1;
                return Ok(Tree::Place(Place::Start { lines }));
            }
            Some('$') => {
                self.at += 1;
                return Ok(Tree::Place(Place::End { lines }));
            }
            Some('\\') => return self.escape(),
            Some('[') => set(chars.class(self.at, false))?,
            Some('.') => (chars.dot(), self.at + 1),
            _ => {
                let (c, after) = chars.character(self.at).ok_or(NO_PATTERN)?;
                (chars.atom_set(Atom::One(c)), after)
            }
        };
        self.at = after;
        Ok(Tree::Char(Some(set)))
    }

    fn escape(&mut self) -> Result<Tree, String> {
        let chars = self.chars;
        match chars.unit(self.at + 1) {
            Some(edge @ ('b' | 'B')) => {
                self.at += 2;
                return Ok(Tree::Place(Place::WordEdge { not: edge == 'B' }));
            }
            Some(back @ ('1'..='9' | 'k')) => {
                return Err(format!("This pattern uses \"\\{back}\", which SpaceLink cannot run."));
            }
            // A `\` and a `c` are two characters, and never one; so it is in the app.
            Some('c') if !chars.unicode && !chars.unit(self.at + 2).is_some_and(|c| c.is_ascii_alphabetic()) => {
                self.at += 2;
                return Ok(Tree::Char(None));
            }
            _ => {}
        }
        let (atom, after) = chars.escape(self.at + 1, false, false).map_err(|_| NO_PATTERN.to_string())?;
        self.at = after;
        Ok(Tree::Char(Some(chars.atom_set(atom))))
    }

    fn group(&mut self) -> Result<Tree, String> {
        let from = self.at + 1;
        let look = [("?=", false, false), ("?!", false, true), ("?<=", true, false), ("?<!", true, true)];
        let look = look.into_iter().find(|(sign, _, _)| self.chars.is(from, sign));
        let mut number = None;
        self.at = from;
        if let Some((sign, _, _)) = look {
            self.at += sign.len();
        } else if self.chars.is(from, "?:") {
            self.at += 2;
        } else {
            if self.chars.is(from, "?<") {
                let rest = &self.chars.source[from + 2..];
                let end = rest.iter().position(|c| *c == unit('>')).ok_or(NO_PATTERN)?;
                self.names.push((String::from_utf16_lossy(&rest[..end]), self.groups));
                self.at += end + 3;
            } else if self.chars.is(from, "?") {
                // Such as `(?i:…)`, which not every browser knows.
                return Err("This pattern uses \"(?\", which SpaceLink cannot run.".to_string());
            }
            number = Some(self.groups);
            self.groups += 1;
        }
        let of = Box::new(self.either()?);
        if !self.chars.is(self.at, ")") {
            return Err(NO_PATTERN.to_string());
        }
        self.at += 1;
        Ok(match (look, number) {
            (Some((_, behind, not)), _) => Tree::Look { of, behind, not },
            (None, Some(number)) => Tree::Group(of, number),
            (None, None) => *of,
        })
    }
}

/// Whether it can be repeated a different number of times: `*`, `+`, `{2,5}`, but not `?` or `{3}`.
fn varies(min: f64, max: f64) -> bool {
    max > 1.0 && max != min
}

fn holds_repeat(tree: &Tree) -> bool {
    match tree {
        Tree::Repeat { of, min, max, .. } => varies(*min, *max) || holds_repeat(of),
        Tree::All(items) | Tree::Any(items) => items.iter().any(holds_repeat),
        Tree::Group(of, _) | Tree::Look { of, .. } => holds_repeat(of),
        Tree::Char(_) | Tree::Place(_) => false,
    }
}

/* ---- the tree as a program ---- */

#[derive(Debug, Clone)]
enum Step {
    /// Without a set, no character will do.
    Char(Option<Set>),
    Place(Place),
    /// Goes on at the first; at the second when that comes to nothing.
    Fork(usize, usize),
    Jump(usize),
    Save(usize),
    /// A group found the last time round does not count for this one.
    Forget(usize, usize),
    Look {
        behind: bool,
        not: bool,
        to: usize,
    },
    Done,
}

struct Program(Vec<Step>);

impl Program {
    fn add(&mut self, step: Step) -> Result<usize, String> {
        if self.0.len() >= MAX_PROGRAM {
            return Err(TOO_SLOW.to_string());
        }
        self.0.push(step);
        Ok(self.0.len() - 1)
    }

    fn write(&mut self, tree: &Tree) -> Result<(), String> {
        match tree {
            Tree::Char(set) => self.add(Step::Char(set.clone())).map(|_| ()),
            Tree::Place(place) => self.add(Step::Place(*place)).map(|_| ()),
            Tree::All(items) => items.iter().try_for_each(|item| self.write(item)),
            Tree::Any(items) => self.write_any(items),
            Tree::Group(of, number) => {
                self.add(Step::Save(number * 2))?;
                self.write(of)?;
                self.add(Step::Save(number * 2 + 1)).map(|_| ())
            }
            Tree::Look { of, behind, not } => {
                let look = self.add(Step::Done)?;
                self.write(of)?;
                self.add(Step::Done)?;
                self.0[look] = Step::Look { behind: *behind, not: *not, to: self.0.len() };
                Ok(())
            }
            Tree::Repeat { .. } => self.write_repeat(tree),
        }
    }

    fn write_any(&mut self, items: &[Tree]) -> Result<(), String> {
        let Some((last, others)) = items.split_last() else { return Ok(()) };
        let mut ends = Vec::new();
        for item in others {
            let fork = self.add(Step::Done)?;
            self.write(item)?;
            ends.push(self.add(Step::Done)?);
            self.0[fork] = Step::Fork(fork + 1, self.0.len());
        }
        self.write(last)?;
        for end in ends {
            self.0[end] = Step::Jump(self.0.len());
        }
        Ok(())
    }

    fn write_repeat(&mut self, tree: &Tree) -> Result<(), String> {
        let Tree::Repeat { of, min, max, greedy, groups: (from, to) } = tree else { return Ok(()) };
        let body = |program: &mut Program| {
            if to > from {
                program.add(Step::Forget(from * 2, to * 2))?;
            }
            program.write(of)
        };
        let mut done = 0.0;
        while done < *min {
            // Nothing repeated is still nothing, but would never reach the limit.
            let before = self.0.len();
            body(self)?;
            if self.0.len() == before {
                break;
            }
            done += 1.0;
        }
        let mut forks = Vec::new();
        if *max == f64::INFINITY {
            let start = self.add(Step::Done)?;
            forks.push(start);
            body(self)?;
            self.add(Step::Jump(start))?;
        } else {
            let mut done = *min;
            while done < *max {
                forks.push(self.add(Step::Done)?);
                body(self)?;
                done += 1.0;
            }
        }
        let leave = self.0.len();
        for fork in forks {
            self.0[fork] = if *greedy { Step::Fork(fork + 1, leave) } else { Step::Fork(leave, fork + 1) };
        }
        Ok(())
    }
}

/* ---- running it ---- */

/// The steps of the program that count as one of a formula.
const STEPS_AS_ONE: u64 = 100;

/// What to go back to.
enum Back {
    Step(usize, usize),
    /// What a group was before.
    Slot(usize, Option<usize>),
}

type Spend<'a, E> = Box<dyn Fn(f64) -> Result<(), E> + 'a>;

pub(crate) struct Search<'a, E> {
    pattern: &'a Pattern,
    text: &'a [u16],
    spend: Spend<'a, E>,
    width: usize,
    tried: Vec<u64>,
    marks: Vec<usize>,
    saved: Vec<Option<usize>>,
    steps: u64,
}

impl<E> Search<'_, E> {
    /// The first match at a place or later.
    pub(crate) fn from(&mut self, from: usize) -> Result<Option<Match>, E> {
        let is = |at: usize, half: std::ops::Range<u16>| self.text.get(at).is_some_and(|c| half.contains(c));
        for start in from..=self.text.len() {
            // Not inside a character made of two.
            if self.pattern.unicode && start > 0 && is(start, 0xdc00..0xe000) && is(start - 1, 0xd800..0xdc00) {
                continue;
            }
            self.saved.fill(None);
            if let Some(end) = self.run(0, start, None)? {
                let groups = self.saved.chunks(2).map(|both| Some((both[0]?, both[1]?))).collect();
                return Ok(Some(Match { start, end, groups }));
            }
        }
        Ok(None)
    }

    fn unmark(&mut self, to: usize) {
        for bit in self.marks.drain(to..) {
            self.tried[bit / 64] &= !(1 << (bit % 64));
        }
    }

    fn holds(&self, place: Place, at: usize) -> bool {
        let unit = |at: Option<usize>| at.and_then(|at| self.text.get(at)).map(|c| u32::from(*c));
        let (before, here) = (unit(at.checked_sub(1)), unit(Some(at)));
        match place {
            Place::Start { lines } => at == 0 || (lines && is_line_end(before)),
            Place::End { lines } => at == self.text.len() || (lines && is_line_end(here)),
            Place::WordEdge { not } => (is_word(before) != is_word(here)) != not,
        }
    }

    /// Where a match that begins at `at` ends. With `end`, only a match that ends there.
    fn run(&mut self, start: usize, at: usize, end: Option<usize>) -> Result<Option<usize>, E> {
        let pattern = self.pattern;
        let outer = self.marks.len();
        let mut back = vec![Back::Step(start, at)];
        while let Some(last) = back.pop() {
            let (mut step, mut place) = match last {
                Back::Step(step, place) => (step, place),
                Back::Slot(slot, was) => {
                    self.saved[slot] = was;
                    continue;
                }
            };
            loop {
                self.steps += 1;
                if self.steps.is_multiple_of(STEPS_AS_ONE) {
                    (self.spend)(1.0)?;
                }
                let bit = step * self.width + place;
                if self.tried[bit / 64] & (1 << (bit % 64)) != 0 {
                    break;
                }
                self.tried[bit / 64] |= 1 << (bit % 64);
                self.marks.push(bit);
                match &pattern.program[step] {
                    Step::Char(set) => match character_at(self.text, place, pattern.unicode) {
                        Some((c, length)) if set.as_ref().is_some_and(|set| set.has(c)) => {
                            place += length;
                            step += 1;
                        }
                        _ => break,
                    },
                    Step::Place(what) => {
                        if !self.holds(*what, place) {
                            break;
                        }
                        step += 1;
                    }
                    Step::Fork(first, second) => {
                        back.push(Back::Step(*second, place));
                        step = *first;
                    }
                    Step::Jump(to) => step = *to,
                    Step::Save(slot) => {
                        back.push(Back::Slot(*slot, self.saved[*slot]));
                        self.saved[*slot] = Some(place);
                        step += 1;
                    }
                    Step::Forget(from, to) => {
                        for (slot, saved) in (*from..*to).zip(&mut self.saved[*from..*to]) {
                            if saved.is_some() {
                                back.push(Back::Slot(slot, saved.take()));
                            }
                        }
                        step += 1;
                    }
                    Step::Look { behind, not, to } => {
                        let before = self.saved.clone();
                        let found = if *behind {
                            self.look_behind(step + 1, place)?
                        } else {
                            self.run(step + 1, place, None)?.is_some()
                        };
                        if found == *not {
                            self.saved = before;
                            break;
                        }
                        if *not {
                            self.saved = before;
                        } else {
                            for (slot, was) in before.into_iter().enumerate() {
                                if was != self.saved[slot] {
                                    back.push(Back::Slot(slot, was));
                                }
                            }
                        }
                        step = *to;
                    }
                    Step::Done => {
                        if end.is_some_and(|end| place != end) {
                            break;
                        }
                        // These places led somewhere, so they may be tried again.
                        self.unmark(outer);
                        return Ok(Some(place));
                    }
                }
            }
        }
        // They failed because of where they had to end: another end may do.
        if end.is_some() {
            self.unmark(outer);
        }
        Ok(None)
    }

    fn look_behind(&mut self, step: usize, end: usize) -> Result<bool, E> {
        for at in (0..=end).rev() {
            if self.run(step, at, Some(end))?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
