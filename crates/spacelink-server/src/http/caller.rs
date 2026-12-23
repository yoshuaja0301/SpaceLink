//! Who a request comes from: whoever its credential belongs to, or the AI app
//! it says it is. That can only take something away from the credential.

use hyper::header::HeaderMap;
use percent_encoding::percent_decode_str;

use super::headers::joined;
use crate::access::{self, Access};
use crate::accounts::{DEVICE_CHARS, short_text};
use crate::common::{Actor, ActorKind, VaultError, Via};
use crate::history::{By, Entry};

/// How much of an app's name is kept.
const NAME_CHARS: usize = 64;
/// How many changes one save may take back.
const MOST_UNDOES: usize = 100;

impl access::Caller {
    /// `credential` is who the request's credential belongs to, and nobody has
    /// rules yet.
    ///
    /// An app whose name is no name is an AI all the same: a mistake must not
    /// turn one into the owner. And so is every memory command from before this
    /// header, which says no more than that it is an assistant.
    pub(super) fn of(headers: &HeaderMap, credential: Actor) -> Self {
        let id = joined(headers, "x-spacelink-actor");
        if id.is_none() && joined(headers, "x-spacelink-client").as_deref() != Some("assistant") {
            let sent = || joined(headers, "x-spacelink-device").map(|device| short_text(&device, DEVICE_CHARS));
            let device = credential.device.clone().or_else(sent).filter(|device| !device.is_empty());
            return access::Caller { actor: Actor { device, ..credential }, rules: None };
        }
        let known = id.filter(|id| is_word(id, 40, |b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-')));
        let (id, name) = match known {
            Some(id) => {
                let name = app_name(&joined(headers, "x-spacelink-actor-name").unwrap_or_default());
                (id.clone(), name.filter(|name| !name.is_empty()).unwrap_or(id))
            }
            None => ("ai-app".to_string(), "An AI app".to_string()),
        };
        access::Caller {
            actor: Actor { kind: ActorKind::Ai, id, name, via: Some(Via::App), device: None },
            rules: None,
        }
    }

    /// Whether they may do as much as `level` with the file at `path`.
    pub(super) fn may(&self, path: &str, level: Access) -> bool {
        access::can(self.rules.as_ref(), self.actor.kind, path, level)
    }

    /// Whether an entry of the history may be seen: both names of a rename, or
    /// it would tell of a file in a folder that is hidden.
    pub(super) fn may_see(&self, entry: &Entry) -> bool {
        self.may_read_both(&entry.path, entry.from.as_deref())
    }

    pub(super) fn may_read_both(&self, path: &str, from: Option<&str>) -> bool {
        self.may(path, Access::Read) && from.is_none_or(|from| self.may(from, Access::Read))
    }

    /// Who asks for a change, and what the request says about it, for the history.
    pub(super) fn by(&self, headers: &HeaderMap) -> Result<By, VaultError> {
        let client = joined(headers, "x-spacelink-client").filter(|client| !client.is_empty());
        let actor = self.actor.clone();
        let nothing = By { actor, client, session: None, undoes: Vec::new(), restores: None, accepts: None };
        if self.actor.kind != ActorKind::Person {
            let session = joined(headers, "x-spacelink-session")
                .filter(|session| is_word(session, 64, |b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')));
            return Ok(By { session: Some(session.unwrap_or_else(|| "none".to_string())), ..nothing });
        }
        let undoes = changes_named(headers, "X-SpaceLink-Undo", MOST_UNDOES)?;
        let restores = changes_named(headers, "X-SpaceLink-Restore", 1)?.pop();
        Ok(By { undoes, restores, ..nothing })
    }
}

fn is_word(text: &str, longest: usize, allowed: impl Fn(u8) -> bool) -> bool {
    (1..=longest).contains(&text.len()) && text.bytes().all(allowed)
}

/// `^[0-9a-z]{9}-[0-9a-f]{8}$`: what an entry of the history goes by.
pub(super) fn is_entry_id(id: &str) -> bool {
    id.split_once('-').is_some_and(|(time, rest)| {
        time.len() == 9
            && is_word(time, 9, |b| matches!(b, b'0'..=b'9' | b'a'..=b'z'))
            && rest.len() == 8
            && is_word(rest, 8, |b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// The changes a header names; none when it is not there.
fn changes_named(headers: &HeaderMap, name: &str, most: usize) -> Result<Vec<String>, VaultError> {
    let Some(sent) = joined(headers, name) else { return Ok(Vec::new()) };
    let ids: Vec<String> = sent.split(',').map(|id| id.trim_matches([' ', '\t']).to_string()).collect();
    if ids.len() > most || !ids.iter().all(|id| is_entry_id(id)) {
        return Err(VaultError::Path(format!("{name} does not name a change.")));
    }
    Ok(ids)
}

/// A name sent as percent-encoded UTF-8, read as strictly as
/// `decodeURIComponent` does. `None` when it is not that.
fn app_name(sent: &str) -> Option<String> {
    let bytes = sent.as_bytes();
    let whole = |at: usize| bytes.get(at + 1..at + 3).is_some_and(|two| two.iter().all(u8::is_ascii_hexdigit));
    let encoded = bytes.iter().enumerate().all(|(at, b)| matches!(b, 0x20..=0x7e) && (*b != b'%' || whole(at)));
    let name = encoded.then(|| percent_decode_str(sent).decode_utf8().ok()).flatten()?;
    Some(short_text(&name, NAME_CHARS))
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyper::header::{HeaderName, HeaderValue};

    fn headers(sent: &[(&str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in sent {
            headers.append(HeaderName::from_bytes(name.as_bytes()).unwrap(), HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    fn owner(device: Option<&str>) -> Actor {
        Actor {
            kind: ActorKind::Person,
            id: "owner".into(),
            name: "Owner".into(),
            via: Some(Via::Token),
            device: device.map(str::to_string),
        }
    }

    fn actor(sent: &[(&str, &str)]) -> Actor {
        access::Caller::of(&headers(sent), owner(None)).actor
    }

    fn app(id: &str, name: &str) -> Actor {
        Actor { kind: ActorKind::Ai, id: id.into(), name: name.into(), via: Some(Via::App), device: None }
    }

    #[test]
    fn a_request_is_its_credentials_own_unless_it_says_it_is_an_app() {
        assert_eq!(actor(&[]), owner(None));
        assert_eq!(actor(&[("x-spacelink-client", "a1b2")]), owner(None));
        assert_eq!(actor(&[("x-spacelink-device", " Lap\u{9}top ")]), owner(Some("Laptop")));
        assert_eq!(actor(&[("x-spacelink-device", " ")]), owner(None));
        let signed_in = access::Caller::of(&headers(&[("x-spacelink-device", "Other")]), owner(Some("Phone")));
        assert_eq!(signed_in.actor, owner(Some("Phone")), "the session's own label counts");

        let name = ("x-spacelink-actor-name", "Caf%C3%A9 %E2%80%AEhelper ");
        assert_eq!(actor(&[("x-spacelink-actor", "my-helper"), name]), app("my-helper", "Caf\u{e9} helper"));
        assert_eq!(actor(&[("x-spacelink-actor", "h"), ("x-spacelink-device", "Laptop")]), app("h", "h"));
        let long = "%F0%9F%93%9D".repeat(70);
        let long = actor(&[("x-spacelink-actor", "h"), ("x-spacelink-actor-name", &long)]);
        assert_eq!(long.name, "\u{1f4dd}".repeat(64));
    }

    #[test]
    fn what_says_it_is_an_app_and_cannot_be_read_is_an_app_all_the_same() {
        let nameless = app("ai-app", "An AI app");
        let long = "a".repeat(41);
        for id in ["", "My Helper", "helper_1", "a, b", &long] {
            let sent = [("x-spacelink-actor", id), ("x-spacelink-actor-name", "Someone")];
            assert_eq!(actor(&sent), nameless, "{id:?}");
        }
        assert_eq!(actor(&[("x-spacelink-actor", "a"), ("x-spacelink-actor", "b")]), nameless);
        assert_eq!(actor(&[("x-spacelink-client", "assistant")]), nameless);
        for name in ["%", "%4", "%zz", "%ff", "%ED%A0%80", "%00%20"] {
            assert_eq!(actor(&[("x-spacelink-actor", "h"), ("x-spacelink-actor-name", name)]), app("h", "h"), "{name}");
        }
    }

    fn by(sent: &[(&str, &str)]) -> Result<By, String> {
        let headers = headers(sent);
        access::Caller::of(&headers, owner(None)).by(&headers).map_err(|error| error.message().to_string())
    }

    #[test]
    fn a_change_says_what_it_takes_back() {
        let (one, other) = ("0mk3x9r00-11ffab09", "0mk3x9r01-00000000");
        let plain = by(&[]).unwrap();
        assert_eq!((plain.client, plain.session, plain.undoes, plain.restores), (None, None, vec![], None));
        let undo = by(&[("x-spacelink-undo", &format!("{one} ,\t{other}")), ("x-spacelink-session", "s")]).unwrap();
        assert_eq!((undo.undoes, undo.session), (vec![one.to_string(), other.to_string()], None));
        let several = [("x-spacelink-undo", one), ("x-spacelink-undo", other), ("x-spacelink-restore", one)];
        let several = by(&several).unwrap();
        assert_eq!((several.undoes.len(), several.restores.as_deref()), (2, Some(one)));

        let many = |count| vec![one; count].join(",");
        assert_eq!(by(&[("x-spacelink-undo", &many(100))]).unwrap().undoes.len(), 100);
        for bad in ["", "x", "0MK3x9r00-11ffab09", "0mk3x9r00-11ffab0", "0mk3x9r00-11ffab09,", &many(101)] {
            assert_eq!(by(&[("x-spacelink-undo", bad)]).unwrap_err(), "X-SpaceLink-Undo does not name a change.");
        }
        let two = by(&[("x-spacelink-restore", &many(2))]);
        assert_eq!(two.unwrap_err(), "X-SpaceLink-Restore does not name a change.");
    }

    #[test]
    fn an_app_takes_nothing_back_and_its_changes_belong_to_a_session() {
        let app = ("x-spacelink-actor", "helper");
        let sent = by(&[app, ("x-spacelink-undo", "nonsense"), ("x-spacelink-restore", "nonsense")]).unwrap();
        assert_eq!((sent.undoes, sent.restores, sent.session.as_deref()), (vec![], None, Some("none")));
        let long = "s".repeat(65);
        for (session, expect) in [("Run_1-a", "Run_1-a"), ("", "none"), ("a b", "none"), (&long, "none")] {
            let sent = by(&[app, ("x-spacelink-session", session)]).unwrap();
            assert_eq!(sent.session.as_deref(), Some(expect), "{session:?}");
        }
    }
}
