//! JavaScript semantics the port has to copy exactly (docs/rust-port/README.md,
//! "Conventions every implementer needs").
//!
//! Rust's own versions are close enough to be tempting and different enough to
//! break a drop-in: `str::trim` strips U+0085 and keeps U+FEFF, `serde_json`
//! rejects the lone surrogates `JSON.parse` accepts, and a float written by
//! `serde_json` ends in `.0` where JavaScript writes none. Use these instead,
//! everywhere the spec says "JS".

use serde_json::{Map, Value};

/// Whether `c` is in JavaScript's whitespace set: what `String.prototype.trim`
/// strips and what the regex `\s` matches. U+FEFF is in it; U+0085 is not.
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// A string's JavaScript `length`: UTF-16 code units, so an emoji counts 2.
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `Math.round`, as an integer: `floor(x + 0.5)`. Used for every mtime on the wire.
/// It differs from `f64::round` for negative halves (pre-1970 mtimes).
pub fn math_round(x: f64) -> i64 {
    (x + 0.5).floor() as i64
}

/// `Number.prototype.toString()`: `5`, `1.5`, `1e+21`, `1.7e-7`, `NaN`,
/// `Infinity`; `-0` is `0`.
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if x == 0.0 {
        return "0".to_string();
    }
    ryu_js::Buffer::new().format(x).to_string()
}

/// A parsed JSON number as JavaScript holds it: the nearest `f64`, and
/// `Infinity` or `-Infinity` for one too large for an `f64` (`1e400`), which
/// `JSON.parse` gives and `Number::as_f64` refuses.
pub fn number(n: &serde_json::Number) -> f64 {
    n.as_f64().unwrap_or_else(|| n.as_str().parse().unwrap_or(f64::NAN))
}

/// `String(x)` for a parsed JSON value: a string stays itself, a number becomes
/// its JS text, `null` becomes `"null"`, an array its elements joined with `,`
/// (null elements empty), an object `"[object Object]"`.
pub fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => number_to_string(number(n)),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| if item.is_null() { String::new() } else { js_string(item) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// `String(x ?? '')`: a missing value or `null` gives `""`, anything else [`js_string`].
/// This is how Node reads every field of a request body and of a hand-edited record.
pub fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v),
    }
}

/// Why [`parse_json`] refused a text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonError(pub String);

/// `JSON.parse`, giving a `serde_json::Value` with keys in document order.
///
/// It accepts exactly what `serde_json` accepts, plus lone surrogate escapes
/// (`"\ud800"`), which `JSON.parse` takes and `serde_json` refuses. A lone
/// surrogate cannot live in a Rust `String`, so it becomes U+FFFD. That is the
/// same text Node ends up with wherever it matters: Node encodes a lone
/// surrogate as the UTF-8 of U+FFFD when it hashes a password or names a file.
///
/// Numbers keep their text (serde_json's `arbitrary_precision`), so one too
/// large for an `f64` (`1e400`) is read, and [`number`] gives `Infinity` for it
/// as `JSON.parse` does; [`stringify`] writes it as `null`, as `JSON.stringify`
/// does. A 21-digit integer is rounded once, by Rust's correctly rounded parse.
///
/// One known difference, out of reach of a real client or of any file either
/// server writes: nesting deeper than 128 levels is an error here. V8's parser
/// is iterative and takes any depth; serde_json recurses, and its limit is what
/// keeps a request body from overflowing the stack (as dropping such a value
/// would, too).
pub fn parse_json(text: &str) -> Result<Value, JsonError> {
    match serde_json::from_str(text) {
        Ok(value) => Ok(value),
        Err(first) => match replace_lone_surrogates(text) {
            Some(repaired) => serde_json::from_str(&repaired).map_err(|e| JsonError(e.to_string())),
            None => Err(JsonError(first.to_string())),
        },
    }
}

/// Rewrites every lone surrogate escape inside a JSON string literal as `\ufffd`.
/// Returns `None` when there was none, so the caller keeps the first error.
fn replace_lone_surrogates(text: &str) -> Option<String> {
    fn code_unit(bytes: &[u8], at: usize) -> Option<u16> {
        // `\uXXXX` starting at `at` (the backslash).
        if bytes.get(at) != Some(&b'\\') || bytes.get(at + 1) != Some(&b'u') {
            return None;
        }
        let hex = bytes.get(at + 2..at + 6)?;
        let hex = std::str::from_utf8(hex).ok()?;
        u16::from_str_radix(hex, 16).ok()
    }

    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut changed = false;
    let mut in_string = false;
    let mut copied_to = 0;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if !in_string {
            if b == b'"' {
                in_string = true;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' => {
                in_string = false;
                i += 1;
            }
            b'\\' => match code_unit(bytes, i) {
                Some(high @ 0xD800..=0xDBFF) => match code_unit(bytes, i + 6) {
                    Some(0xDC00..=0xDFFF) => i += 12,
                    _ => {
                        let _ = high;
                        out.push_str(&text[copied_to..i]);
                        out.push_str("\\ufffd");
                        i += 6;
                        copied_to = i;
                        changed = true;
                    }
                },
                Some(0xDC00..=0xDFFF) => {
                    out.push_str(&text[copied_to..i]);
                    out.push_str("\\ufffd");
                    i += 6;
                    copied_to = i;
                    changed = true;
                }
                // Any other escape is two bytes long (`\uXXXX` is skipped a byte
                // at a time harmlessly, its digits being plain ASCII).
                _ => i += 2,
            },
            _ => i += 1,
        }
    }
    if !changed {
        return None;
    }
    out.push_str(&text[copied_to..]);
    Some(out)
}

/// `JSON.stringify(value)`: compact.
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, None, 0);
    out
}

/// `JSON.stringify(value, null, 2)`: two-space indentation, `"key": value`, and
/// `[]` / `{}` for empty containers. This is the format of `accounts.json`,
/// `server.json` and `runtime.json` (each followed by one `\n` on disk).
pub fn stringify_pretty(value: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, Some("  "), 0);
    out
}

/// Writes one value the way `JSON.stringify` does. Differences from
/// `serde_json::to_string` that this takes care of: numbers are written as
/// JavaScript writes them (`1700000000000`, never `1700000000000.0`; `1e+21`),
/// non-finite numbers become `null`, and an object's integer-like keys come
/// first, in numeric order, as they do in every JavaScript object.
fn write_value(out: &mut String, value: &Value, indent: Option<&str>, depth: usize) {
    let newline = |out: &mut String, depth: usize| {
        if let Some(unit) = indent {
            out.push('\n');
            for _ in 0..depth {
                out.push_str(unit);
            }
        }
    };
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            let x = number(n);
            if x.is_finite() {
                out.push_str(&number_to_string(x));
            } else {
                out.push_str("null");
            }
        }
        // serde_json escapes a valid string exactly as JSON.stringify does: `\"`,
        // `\\`, the short forms, other controls as lowercase `\u00xx`, the rest raw.
        Value::String(s) => out.push_str(&serde_json::to_string(s).expect("a string always serialises")),
        Value::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(out, depth + 1);
                write_value(out, item, indent, depth + 1);
            }
            newline(out, depth);
            out.push(']');
        }
        Value::Object(map) => {
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (index, (key, item)) in js_key_order(map).into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(out, depth + 1);
                out.push_str(&serde_json::to_string(key).expect("a string always serialises"));
                out.push(':');
                if indent.is_some() {
                    out.push(' ');
                }
                write_value(out, item, indent, depth + 1);
            }
            newline(out, depth);
            out.push('}');
        }
    }
}

/// An object's entries in JavaScript's own-key order: array-index keys (`"0"`,
/// `"10"`, up to 2^32 − 2) first in ascending numeric order, then the rest in
/// insertion order.
pub fn js_key_order(map: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut indexed: Vec<(u32, &String, &Value)> = Vec::new();
    let mut named: Vec<(&String, &Value)> = Vec::new();
    for (key, value) in map {
        match array_index(key) {
            Some(index) => indexed.push((index, key, value)),
            None => named.push((key, value)),
        }
    }
    indexed.sort_by_key(|(index, _, _)| *index);
    indexed.into_iter().map(|(_, k, v)| (k, v)).chain(named).collect()
}

/// The key as an array index, if it is one: `"0"`, or digits not starting with
/// `0`, at most 4294967294.
fn array_index(key: &str) -> Option<u32> {
    let bytes = key.as_bytes();
    if bytes.is_empty() || !bytes.iter().all(u8::is_ascii_digit) || (bytes.len() > 1 && bytes[0] == b'0') {
        return None;
    }
    let value: u64 = key.parse().ok()?;
    if value <= 4_294_967_294 { Some(value as u32) } else { None }
}

#[cfg(test)]
mod tests {

    #[test]
    fn reads_numbers_as_json_parse_reads_them() {
        let parsed = parse_json(r#"[1e400, -1e400, 1e-400, 123456789012345678901, 0.1]"#).unwrap();
        let texts: Vec<String> = parsed.as_array().unwrap().iter().map(js_string).collect();
        assert_eq!(texts, ["Infinity", "-Infinity", "0", "123456789012345680000", "0.1"]);
        assert_eq!(stringify(&parsed), "[null,null,0,123456789012345680000,0.1]");
    }
    use super::*;
    use serde_json::json;

    #[test]
    fn trim_keeps_u0085_and_strips_ufeff() {
        assert_eq!(js_trim("\u{FEFF}\u{3000} a \u{2028}\t"), "a");
        assert_eq!(js_trim("\u{0085}a\u{0085}"), "\u{0085}a\u{0085}");
        assert!(!is_js_whitespace('\u{0085}'));
        assert!(is_js_whitespace('\u{FEFF}'));
    }

    #[test]
    fn length_counts_utf16_units() {
        assert_eq!(js_len("abc"), 3);
        assert_eq!(js_len("🔑"), 2);
        assert_eq!(js_len("pässwörd"), 8);
    }

    #[test]
    fn math_round_rounds_halves_up() {
        assert_eq!(math_round(1.5), 2);
        assert_eq!(math_round(-1.5), -1);
        assert_eq!(math_round(-2.5), -2);
        assert_eq!(math_round(1734567890123.4), 1734567890123);
    }

    #[test]
    fn numbers_read_as_javascript_writes_them() {
        assert_eq!(number_to_string(5.0), "5");
        assert_eq!(number_to_string(-0.0), "0");
        assert_eq!(number_to_string(1.7e12), "1700000000000");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(1.5), "1.5");
        assert_eq!(number_to_string(0.0000001), "1e-7");
        assert_eq!(number_to_string(f64::NAN), "NaN");
    }

    #[test]
    fn string_coercion_follows_javascript() {
        assert_eq!(js_string(&json!("a")), "a");
        assert_eq!(js_string(&json!(5)), "5");
        assert_eq!(js_string(&json!(true)), "true");
        assert_eq!(js_string(&json!(null)), "null");
        assert_eq!(js_string(&json!([1, null, "b", [2, 3]])), "1,,b,2,3");
        assert_eq!(js_string(&json!({"a": 1})), "[object Object]");
        assert_eq!(js_string_or_empty(None), "");
        assert_eq!(js_string_or_empty(Some(&json!(null))), "");
        assert_eq!(js_string_or_empty(Some(&json!(0))), "0");
    }

    #[test]
    fn parse_takes_lone_surrogates_as_replacement_characters() {
        let parsed = parse_json(r#"{"email":"a\ud800b","pair":"\ud83d\udd11","esc":"\\ud800"}"#).unwrap();
        assert_eq!(parsed["email"], json!("a\u{FFFD}b"));
        assert_eq!(parsed["pair"], json!("🔑"));
        assert_eq!(parsed["esc"], json!("\\ud800"));
        assert_eq!(parse_json(r#""\udc00\ud800""#).unwrap(), json!("\u{FFFD}\u{FFFD}"));
    }

    #[test]
    fn parse_refuses_what_json_parse_refuses() {
        assert!(parse_json("").is_err());
        assert!(parse_json("\u{FEFF}{}").is_err());
        assert!(parse_json("{'a':1}").is_err());
        assert!(parse_json(r#"{"a":"\ud800"#).is_err());
        assert_eq!(parse_json(" [1] ").unwrap(), json!([1]));
    }

    #[test]
    fn parse_keeps_document_order() {
        let parsed = parse_json(r#"{"b":1,"a":2}"#).unwrap();
        let keys: Vec<_> = parsed.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["b", "a"]);
    }

    #[test]
    fn stringify_matches_json_stringify() {
        let value = parse_json(r#"{"b":1,"10":2,"a":3.0,"2":[],"x":{},"t":1.7e12,"c":"\u0001\u007f\u2028"}"#).unwrap();
        assert_eq!(
            stringify(&value),
            "{\"2\":[],\"10\":2,\"b\":1,\"a\":3,\"x\":{},\"t\":1700000000000,\"c\":\"\\u0001\u{7f}\u{2028}\"}"
        );
    }

    #[test]
    fn pretty_matches_json_stringify_with_two_spaces() {
        let value = json!({"accounts": [], "sessions": [{"id": "x", "n": 1}], "kdf": {}});
        assert_eq!(
            stringify_pretty(&value),
            "{\n  \"accounts\": [],\n  \"sessions\": [\n    {\n      \"id\": \"x\",\n      \"n\": 1\n    }\n  ],\n  \"kdf\": {}\n}"
        );
        assert_eq!(stringify_pretty(&json!({"token": "t"})), "{\n  \"token\": \"t\"\n}");
    }

    #[test]
    fn array_index_keys_are_canonical_numbers_only() {
        assert_eq!(array_index("0"), Some(0));
        assert_eq!(array_index("4294967294"), Some(4294967294));
        assert_eq!(array_index("4294967295"), None);
        assert_eq!(array_index("01"), None);
        assert_eq!(array_index("-1"), None);
        assert_eq!(array_index(""), None);
    }
}
