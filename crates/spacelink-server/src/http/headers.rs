//! Request headers as Node hands them to `index.mjs` (http.md §5.1, §6, §8).
//!
//! Node decodes header bytes as latin1, one character per byte, and strips
//! spaces and tabs from both ends of each value. For most headers it joins
//! repeated values with `", "`; for `authorization` it keeps only the first.
//! The routes read headers through these helpers so the port sees the same
//! strings Node's code sees.

use hyper::header::{HeaderMap, HeaderValue};

/// One header value as Node's string: latin1, spaces and tabs trimmed.
pub(super) fn latin1(value: &HeaderValue) -> String {
    let bytes = value.as_bytes();
    let start = bytes.iter().position(|b| *b != b' ' && *b != b'\t').unwrap_or(bytes.len());
    let end = bytes.iter().rposition(|b| *b != b' ' && *b != b'\t').map_or(start, |i| i + 1);
    bytes[start..end].iter().map(|&b| char::from(b)).collect()
}

/// `request.headers[name]` for a header Node joins: every value, in order,
/// joined with `", "`; `None` when the header is absent.
pub(super) fn joined(headers: &HeaderMap, name: &str) -> Option<String> {
    let mut values = headers.get_all(name).iter().peekable();
    values.peek()?;
    Some(values.map(latin1).collect::<Vec<_>>().join(", "))
}

/// `request.headers[name]` for a header Node keeps only the first of.
pub(super) fn first(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get(name).map(latin1)
}

/// The raw bytes of a joined header, for reflecting a value back exactly as it
/// came (the CORS origin). Node writes a latin1 string back as the same bytes.
pub(super) fn joined_raw(headers: &HeaderMap, name: &str) -> Option<HeaderValue> {
    let values: Vec<&HeaderValue> = headers.get_all(name).iter().collect();
    match values.as_slice() {
        [] => None,
        [only] => HeaderValue::from_bytes(trim_bytes(only.as_bytes())).ok(),
        several => {
            let mut out = Vec::new();
            for (index, value) in several.iter().enumerate() {
                if index > 0 {
                    out.extend_from_slice(b", ");
                }
                out.extend_from_slice(trim_bytes(value.as_bytes()));
            }
            HeaderValue::from_bytes(&out).ok()
        }
    }
}

fn trim_bytes(bytes: &[u8]) -> &[u8] {
    let start = bytes.iter().position(|b| *b != b' ' && *b != b'\t').unwrap_or(bytes.len());
    let end = bytes.iter().rposition(|b| *b != b' ' && *b != b'\t').map_or(start, |i| i + 1);
    &bytes[start..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&'static str, &[u8])]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.append(*name, HeaderValue::from_bytes(value).unwrap());
        }
        headers
    }

    #[test]
    fn values_are_latin1_and_trimmed_of_spaces_and_tabs_only() {
        let headers = map(&[("x-spacelink-client", b"\t caf\xc3\xa9 \xa0 ")]);
        // Each byte is one character: the UTF-8 of `é` is two, and the NBSP
        // byte is kept, because Node trims only spaces and tabs here.
        assert_eq!(first(&headers, "x-spacelink-client").unwrap(), "caf\u{c3}\u{a9} \u{a0}");
    }

    #[test]
    fn repeated_values_join_with_a_comma_and_a_space() {
        let headers = map(&[("if-match", b"\"a\""), ("if-match", b" \"b\"")]);
        assert_eq!(joined(&headers, "if-match").unwrap(), "\"a\", \"b\"");
        assert_eq!(first(&headers, "if-match").unwrap(), "\"a\"");
        assert_eq!(joined(&headers, "origin"), None);
        let origins = map(&[("origin", b"https://a.example"), ("origin", b"null")]);
        assert_eq!(joined_raw(&origins, "origin").unwrap(), "https://a.example, null");
    }
}
