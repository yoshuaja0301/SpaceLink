//! The parts of a canvas that lead to files, by their places in its text. Every
//! other byte of it stays: what other programs keep in it, and how it is laid out.

use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::Range;

use serde::Deserialize;
use serde_json::value::RawValue;

/// What a card holds that can lead somewhere.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Part {
    /// The path of a file, whole from the top.
    File(String),
    /// Text as in a note.
    Text(String),
}

#[derive(Deserialize)]
struct Canvas<'t> {
    #[serde(borrow, default)]
    nodes: Vec<&'t RawValue>,
}

/// The parts and where each stands, with its quotes; `None` when it is no canvas.
pub(crate) fn parts(source: &str) -> Option<Vec<(Range<usize>, Part)>> {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    // An empty file is an empty canvas.
    if text.trim().is_empty() {
        return Some(Vec::new());
    }
    let canvas: Canvas = serde_json::from_str(text).ok()?;
    let mut found = Vec::new();
    for node in canvas.nodes {
        // Something else among the cards: the app says so, and it stays as it is.
        let Ok(card) = serde_json::from_str::<HashMap<Cow<'_, str>, &RawValue>>(node.get()) else { continue };
        let read = |key: &str| {
            let value = card.get(key)?.get();
            let text = serde_json::from_str::<String>(value).ok()?;
            // A borrowed value is a piece of the text it was read from.
            let start = value.as_ptr() as usize - source.as_ptr() as usize;
            Some((start..start + value.len(), text))
        };
        let kind = read("type").map(|(_, kind)| kind).unwrap_or_default();
        let part = match kind.as_str() {
            "file" => read("file").map(|(at, path)| (at, Part::File(path))),
            "group" => read("background").map(|(at, path)| (at, Part::File(path))),
            "text" => read("text").map(|(at, text)| (at, Part::Text(text))),
            _ => None,
        };
        found.extend(part);
    }
    found.sort_by_key(|(at, _)| at.start);
    Some(found)
}

/// A text as JSON writes it.
pub(crate) fn quoted(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_leads_somewhere() {
        let source = "\u{feff}{\n\t\"nodes\":[\n\t\t{\"id\":\"a\",\"type\":\"file\",\"file\":\"A/B \\u00e9.md\",\"x\":1},\n\
            {\"type\":\"text\",\"text\":\"see [[C]]\\n\"},{\"type\":\"link\",\"url\":\"https://example.com\"},7,\n\
            {\"type\":\"group\",\"background\":\"p.png\"}],\"edges\":[]}";
        let found = parts(source).unwrap();
        let texts: Vec<_> = found.iter().map(|(at, part)| (&source[at.clone()], part.clone())).collect();
        assert_eq!(
            texts,
            [
                ("\"A/B \\u00e9.md\"", Part::File("A/B é.md".into())),
                ("\"see [[C]]\\n\"", Part::Text("see [[C]]\n".into())),
                ("\"p.png\"", Part::File("p.png".into())),
            ]
        );
        assert_eq!(parts("{"), None);
        assert_eq!(parts(" \n"), Some(vec![]));
    }
}
