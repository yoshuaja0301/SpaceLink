//! A formula cut into its words.

use std::sync::Arc;

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

use crate::regexp::Pattern;
use crate::value::{is_space, units_of, with_commas};

pub(crate) const MAX_SOURCE: usize = 10_000;

/// Why a formula cannot be read, as a sentence.
pub(crate) type Unread = String;

#[derive(Debug, Clone)]
pub(crate) enum Word {
    Number(f64),
    Text(String),
    Pattern(Arc<Pattern>),
    Name(String),
    Sign(&'static str),
    End,
}

#[derive(Debug, Clone)]
pub(crate) struct Token {
    pub word: Word,
    pub from: usize,
    pub to: usize,
}

const SIGNS: [&str; 23] = [
    "&&", "||", "==", "!=", ">=", "<=", "-", "+", "*", "/", "%", "<", ">", "!", "(", ")", ".", ",", ":", "[", "]", "{",
    "}",
];

fn is_in(c: char, group: GeneralCategoryGroup) -> bool {
    group.contains(CodePointMapData::<GeneralCategory>::new().get(c))
}

pub(crate) fn is_letter(c: char) -> bool {
    if c.is_ascii() { c.is_ascii_alphabetic() } else { is_in(c, GeneralCategoryGroup::Letter) }
}

fn starts_name(c: char) -> bool {
    c == '_' || c == '$' || is_letter(c)
}

fn goes_on(c: char) -> bool {
    if c.is_ascii() {
        c.is_ascii_alphanumeric() || c == '_' || c == '$'
    } else {
        is_in(c, GeneralCategoryGroup::Letter.union(GeneralCategoryGroup::Mark).union(GeneralCategoryGroup::Number))
    }
}

pub(crate) fn name_in(text: &str) -> &str {
    if !text.starts_with(starts_name) {
        return "";
    }
    &text[..text.find(|c| !goes_on(c)).unwrap_or(text.len())]
}

pub(crate) fn tokens_of(source: &str) -> Result<Vec<Token>, Unread> {
    if units_of(source) > MAX_SOURCE {
        return Err(format!("This formula is too long. It may have up to {} characters.", with_commas(MAX_SOURCE)));
    }
    let mut tokens: Vec<Token> = Vec::new();
    let mut at = 0;
    while let Some(first) = source[at..].chars().next() {
        if is_space(first) {
            at += first.len_utf8();
            continue;
        }
        let (word, length) = read_word(&source[at..], first, tokens.last().is_some_and(ends_value))?;
        tokens.push(Token { word, from: at, to: at + length });
        at += length;
    }
    tokens.push(Token { word: Word::End, from: at, to: at });
    Ok(tokens)
}

/// After one of these a `/` divides; anywhere else a value is expected, and it begins a pattern.
fn ends_value(token: &Token) -> bool {
    !matches!(token.word, Word::Sign(sign) if !matches!(sign, ")" | "]" | "}"))
}

fn read_word(rest: &str, first: char, after_value: bool) -> Result<(Word, usize), Unread> {
    match first {
        '"' | '\'' => return read_text(rest, first),
        '/' if !after_value => return read_pattern(rest),
        _ => {}
    }
    // In `a.0` the point belongs to `a`.
    let number = if after_value && first == '.' { "" } else { number_in(rest) };
    if !number.is_empty() {
        let value: f64 = number.parse().unwrap_or(f64::INFINITY);
        if !value.is_finite() {
            return Err(format!("\"{number}\" is too large."));
        }
        return Ok((Word::Number(value), number.len()));
    }
    let name = name_in(rest);
    if !name.is_empty() {
        return Ok((Word::Name(name.to_string()), name.len()));
    }
    match SIGNS.iter().find(|sign| rest.starts_with(**sign)) {
        Some(sign) => Ok((Word::Sign(sign), sign.len())),
        _ if first == '=' => Err("Use \"==\" to compare two values.".to_string()),
        _ if first == '&' || first == '|' => Err(format!("Use \"{first}{first}\" between two conditions.")),
        _ => Err(format!("\"{first}\" is not expected here.")),
    }
}

/// `12`, `1.5`, `.5`, `1e9`; empty when the text does not begin with a number.
fn number_in(text: &str) -> &str {
    let bytes = text.as_bytes();
    let digits = |from: usize| bytes[from.min(bytes.len())..].iter().take_while(|b| b.is_ascii_digit()).count();
    let mut end = digits(0);
    if bytes.get(end) == Some(&b'.') && digits(end + 1) > 0 {
        end += 1 + digits(end + 1);
    }
    if end > 0 && matches!(bytes.get(end), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let power = digits(end + 1 + sign);
        if power > 0 {
            end += 1 + sign + power;
        }
    }
    &text[..end]
}

fn read_text(rest: &str, quote: char) -> Result<(Word, usize), Unread> {
    // In units of UTF-16, as `\ud83d\ude00` is one character written as two.
    let mut text: Vec<u16> = Vec::new();
    let mut chars = rest.char_indices().skip(1);
    while let Some((at, c)) = chars.next() {
        if c == quote {
            return Ok((Word::Text(String::from_utf16_lossy(&text)), at + 1));
        }
        if c != '\\' {
            text.extend_from_slice(c.encode_utf16(&mut [0; 2]));
            continue;
        }
        let Some((_, next)) = chars.next() else { break };
        if next == 'u' {
            let code = rest.get(at + 2..at + 6).filter(|code| code.bytes().all(|b| b.is_ascii_hexdigit()));
            if let Some(code) = code.and_then(|code| u16::from_str_radix(code, 16).ok()) {
                text.push(code);
                chars.nth(3);
                continue;
            }
        }
        let meant = match next {
            'n' => '\n',
            't' => '\t',
            'r' => '\r',
            'b' => '\u{8}',
            'f' => '\u{c}',
            other => other,
        };
        text.extend_from_slice(meant.encode_utf16(&mut [0; 2]));
    }
    Err(format!("A text that begins with {quote} does not end."))
}

fn read_pattern(rest: &str) -> Result<(Word, usize), Unread> {
    let mut in_class = false;
    let mut chars = rest.char_indices().skip(1);
    while let Some((at, c)) = chars.next() {
        match c {
            '\n' => break,
            '\\' => {
                chars.next();
            }
            '[' => in_class = true,
            ']' => in_class = false,
            '/' if !in_class => {
                let flags = &rest[at + 1..];
                let flags = &flags[..flags.bytes().take_while(u8::is_ascii_alphabetic).count()];
                let pattern = Pattern::new(&rest[1..at], flags)?;
                return Ok((Word::Pattern(Arc::new(pattern)), at + 1 + flags.len()));
            }
            _ => {}
        }
    }
    Err("A pattern that begins with / does not end.".to_string())
}
