//! The path a link says, as `src/core/graph/paths.ts` of the app reads it.
//! `src/core/graph/link-cases.json` holds both to the same answers.

use crate::value::trim;

/// The path in a link, as it is written: without the words behind `|` and the part
/// behind `#` or `^`, and with `/` for `\`.
pub fn path_in(target: &str) -> String {
    let text = trim(target).split('|').next().unwrap_or_default();
    let text = trim(text.split(['#', '^']).next().unwrap_or_default());
    // One at the end is no part of a name: it stood before the `|` of a link in a table.
    trim(&text.strip_suffix('\\').unwrap_or(text).replace('\\', "/")).to_string()
}

/// Whether a path starts at the folder of the note: it says `.` or `..` somewhere.
pub fn is_relative(path: &str) -> bool {
    !path.starts_with('/') && path.split('/').any(|part| matches!(part, "." | ".."))
}

/// `path` from `folder` on, with its `.` and `..` followed; none when that leaves the vault.
pub fn join_from(folder: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            ".." => _ = parts.pop()?,
            "" | "." => {}
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The whole paths that `path`, written in the note `from`, can mean, the first
/// before the second; none: it leaves the vault. One with a `./` or a `../` in it
/// starts at the folder of the note, any other at the top and then at that folder.
pub fn whole_paths(path: &str, from: &str) -> Option<Vec<String>> {
    let near = join_from(from.rsplit_once('/').map_or("", |(folder, _)| folder), path);
    if is_relative(path) {
        return near.map(|near| vec![near]);
    }
    let top = join_from("", path)?;
    let near = near.filter(|near| *near != top);
    Some([top].into_iter().chain(near).collect())
}

/// The address of a link as the name it stands for.
pub fn plain_address(address: &str) -> String {
    let mut plain = String::with_capacity(address.len());
    let mut rest = address.chars().peekable();
    while let Some(c) = rest.next() {
        // `\(` is a bracket that belongs to the name.
        if c != '\\' || !rest.peek().is_some_and(char::is_ascii_punctuation) {
            plain.push(c);
        } else if let Some(c) = rest.next() {
            plain.push(c);
        }
    }
    let plain = plain.replace("&amp;", "&");
    decoded(&plain).unwrap_or(plain)
}

fn decoded(path: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(path.len());
    let mut parts = path.split('%');
    bytes.extend_from_slice(parts.next()?.as_bytes());
    for part in parts {
        let digits = part.get(..2).filter(|digits| digits.bytes().all(|b| b.is_ascii_hexdigit()))?;
        bytes.push(u8::from_str_radix(digits, 16).ok()?);
        bytes.extend_from_slice(&part.as_bytes()[2..]);
    }
    String::from_utf8(bytes).ok()
}

/// A target that leads nowhere, as it is shown: without the `./` or `/` before it.
pub(crate) fn shown(path: &str) -> &str {
    path.strip_prefix("./").unwrap_or(path).trim_start_matches('/')
}
