//! The change event every open change stream receives (feed.md §5.3).

/// One change to a vault, as `GET /api/events` announces it.
///
/// An event caused by an API call carries the calling device's
/// `x-spacelink-client` value as `origin` (possibly `""`, the key still present).
/// An event the folder watcher found carries no `origin` key at all (feed.md
/// quirk 1), which is what `None` means.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeEvent {
    Upsert {
        path: String,
        hash: String,
        origin: Option<String>,
    },
    Remove {
        path: String,
        origin: Option<String>,
    },
    /// Only the API renames, so a rename always has an origin. The hash is not
    /// sent: it is for whoever may see the new name only, to whom this is a new file.
    Rename {
        from: String,
        to: String,
        hash: String,
        origin: String,
    },
}

impl ChangeEvent {
    /// The event as compact JSON, keys in Node's order, escaped as
    /// `JSON.stringify` escapes them. A stream writes it as `data: <json>\n\n`.
    pub fn to_json(&self) -> String {
        let quote = |s: &str| serde_json::to_string(s).expect("a string always serialises");
        let origin = |o: &Option<String>| match o {
            Some(o) => format!(",\"origin\":{}", quote(o)),
            None => String::new(),
        };
        match self {
            ChangeEvent::Upsert { path, hash, origin: o } => {
                format!("{{\"type\":\"upsert\",\"path\":{},\"hash\":{}{}}}", quote(path), quote(hash), origin(o))
            }
            ChangeEvent::Remove { path, origin: o } => {
                format!("{{\"type\":\"remove\",\"path\":{}{}}}", quote(path), origin(o))
            }
            ChangeEvent::Rename { from, to, hash: _, origin: o } => {
                format!("{{\"type\":\"rename\",\"from\":{},\"to\":{},\"origin\":{}}}", quote(from), quote(to), quote(o))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_and_watcher_events_differ_only_by_origin() {
        let api = ChangeEvent::Upsert { path: "Ideas/Seed.md".into(), hash: "ab".into(), origin: Some(String::new()) };
        assert_eq!(api.to_json(), r#"{"type":"upsert","path":"Ideas/Seed.md","hash":"ab","origin":""}"#);
        let seen = ChangeEvent::Remove { path: "a\nb.md".into(), origin: None };
        assert_eq!(seen.to_json(), r#"{"type":"remove","path":"a\nb.md"}"#);
        let moved = ChangeEvent::Rename {
            from: "a.md".into(),
            to: "b.md".into(),
            hash: "ab".into(),
            origin: "device-a".into(),
        };
        assert_eq!(moved.to_json(), r#"{"type":"rename","from":"a.md","to":"b.md","origin":"device-a"}"#);
    }
}
