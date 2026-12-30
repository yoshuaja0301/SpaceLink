//! Who a request comes from: whoever its credential belongs to, or the AI app
//! it says it is. That can only take something away from the credential.

use std::sync::Arc;

use hyper::header::HeaderMap;
use percent_encoding::percent_decode_str;

use super::api::{FOLDER_CHANGED, NO_CREDENTIAL};
use super::auth::{Identity, identify, keys_unread};
use super::headers::joined;
use super::response::ApiError;
use crate::access::{self, Access, Rules, may_be_second_name};
use crate::accounts::{DEVICE_CHARS, is_blank, plain_text, short_text};
use crate::common::{Actor, ActorKind, ServerState, VaultError, Via};
use crate::feed::VaultContext;
use crate::history::{By, History};
use crate::proposals::Proposal;
use crate::vault::How;

/// How much of an app's name is kept.
const NAME_CHARS: usize = 64;
/// How many changes one save may take back.
const MOST_UNDOES: usize = 100;
/// How much is kept of why a change was made.
const WHY_CHARS: usize = 300;
/// A task with a longer path is passed over: half of it would name another note.
const TASK_CHARS: usize = 1_000;

/// Why a stream or a bundle ends when what its caller may see is not what it was.
/// Nobody reads it: the connection ends, and the device asks again.
const RULES_CHANGED: &str = "What you may see has just changed.";

/// Whoever opened a stream or a bundle, to be asked now and then whether they
/// still are who they were.
pub(super) struct Opened {
    pub state: Arc<ServerState>,
    pub context: Arc<VaultContext>,
    pub credential: String,
    pub headers: HeaderMap,
    pub caller: access::Caller,
}

impl Opened {
    /// Why it must not go on: the credential has stopped being one, leads to
    /// another folder now, or its rules are others.
    pub async fn refused(&self) -> Result<Option<&'static str>, ApiError> {
        let Some(now) = identify(&self.state, &self.credential).await? else { return Ok(Some(NO_CREDENTIAL)) };
        if !Arc::ptr_eq(now.context(), &self.context) {
            return Ok(Some(FOLDER_CHANGED));
        }
        let now = access::Caller::asking(&self.state, &now, &self.headers).await?;
        Ok((now.rules != self.caller.rules).then_some(RULES_CHANGED))
    }

    /// Who they are by now.
    pub async fn asks_now(&self) -> Result<access::Caller, ApiError> {
        access::Caller::by_now(&self.state, &self.context, &self.credential, &self.headers).await
    }
}

impl access::Caller {
    /// Who makes a request that came with the credential of `identity`, and what
    /// they are held to: the rules of the credential, and beside them those of
    /// the app it is used by. Whichever allows less counts.
    pub(super) async fn asking(
        state: &ServerState,
        identity: &Identity,
        headers: &HeaderMap,
    ) -> Result<Self, ApiError> {
        let credential = identity.actor();
        let (own, kind) = (identity.rules(), credential.kind);
        let caller = Self::of(headers, credential);
        let app = match caller.actor.via {
            Some(Via::App) => state.keys.app_rules(&caller.actor.id).await.map_err(keys_unread)?,
            _ => None,
        };
        let rules = Rules::lower_of(&[(own.as_ref(), kind), (app.as_ref(), ActorKind::Ai)]);
        Ok(access::Caller { rules, ..caller })
    }

    /// [`Self::asking`] with a credential, as of now. Refused is whoever was signed
    /// out meanwhile, or has another folder than `context` by now.
    pub(super) async fn by_now(
        state: &Arc<ServerState>,
        context: &Arc<VaultContext>,
        credential: &str,
        headers: &HeaderMap,
    ) -> Result<Self, ApiError> {
        match identify(state, credential).await? {
            None => Err(ApiError::Unauthorized(NO_CREDENTIAL)),
            Some(now) if !Arc::ptr_eq(now.context(), context) => {
                Err(VaultError::Unreachable(FOLDER_CHANGED.into()).into())
            }
            Some(now) => Self::asking(state, &now, headers).await,
        }
    }

    /// Who that is, without their rules yet. `credential` is who the request's
    /// credential belongs to. The key of an AI is that AI, whatever it says it is.
    ///
    /// An app whose name is no name is an AI all the same: a mistake must not
    /// turn one into the owner. And so is every memory command from before this
    /// header, which says no more than that it is an assistant.
    pub(super) fn of(headers: &HeaderMap, credential: Actor) -> Self {
        if credential.kind != ActorKind::Person {
            return access::Caller { actor: credential, rules: None };
        }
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

    /// Whether they may do as much as `level` with the file at `path`, as a
    /// listing has it.
    pub(super) fn may(&self, path: &str, level: Access) -> bool {
        access::can(self.rules.as_ref(), self.actor.kind, path, level)
    }

    /// The same for a path they sent. Windows may know another file by it, in any
    /// folder, so it is refused where a rule could be got round that way.
    pub(super) fn may_reach(&self, path: &str, level: Access) -> bool {
        let is_held = || self.rules.as_ref().is_some_and(|rules| rules.hold_below(level));
        self.may(path, level) && !(cfg!(windows) && may_be_second_name(path) && is_held())
    }

    /// Whether a listing has this for them: a file, or a folder to look into.
    pub(super) fn sees(&self, path: &str, is_folder: bool) -> bool {
        if is_folder {
            access::may_look_into(self.rules.as_ref(), self.actor.kind, path)
        } else {
            self.may(path, Access::Read)
        }
    }

    /// Whether something is hidden from them.
    pub(super) fn is_restricted(&self) -> bool {
        access::is_restricted(self.rules.as_ref(), self.actor.kind)
    }

    /// The refusal of a change they may not make, in the same words whether or
    /// not there is anything at `path`.
    pub(super) fn must_be_allowed_to_change(&self, path: &str) -> Result<(), VaultError> {
        match self.how_to_change(path)? {
            How::Make => Ok(()),
            How::Suggest => Err(may_not_change(path)),
        }
    }

    /// Whether they change this themselves or only suggest it, or the refusal.
    pub(super) fn how_to_change(&self, path: &str) -> Result<How, VaultError> {
        if self.may_reach(path, Access::Write) {
            return Ok(How::Make);
        }
        // Under another name of the file a suggestion could get round a rule too.
        let is_second_name = cfg!(windows) && may_be_second_name(path);
        if self.may(path, Access::Propose) && !is_second_name { Ok(How::Suggest) } else { Err(may_not_change(path)) }
    }

    /// Whether an entry of the history may be seen: both names of a rename, or
    /// it would tell of a file in a folder that is hidden.
    pub(super) fn may_read_both(&self, path: &str, from: Option<&str>) -> bool {
        self.may(path, Access::Read) && from.is_none_or(|from| self.may(from, Access::Read))
    }

    /// Whether a suggestion may be seen: by a person who may read what it is
    /// about, and by the AI that made it.
    pub(super) fn may_see(&self, proposal: &Proposal) -> bool {
        let is_theirs = self.actor.kind == ActorKind::Person || self.actor.is(&proposal.actor);
        is_theirs && self.may_read_both(&proposal.path, proposal.from.as_deref())
    }

    /// The same, and whether its note is hidden from them now, whatever it was
    /// called then.
    pub(super) fn may_know(&self, proposal: &Proposal, history: &History) -> Result<bool, VaultError> {
        if !self.may_see(proposal) {
            return Ok(false);
        }
        Ok(!self.is_restricted() || history.is_open(proposal, &|path| self.may(path, Access::Read))?)
    }

    /// The suggestion a person says yes to with this change. An AI's word for
    /// that is no word.
    pub(super) fn accepts(&self, headers: &HeaderMap) -> Result<Option<String>, VaultError> {
        if self.actor.kind != ActorKind::Person {
            return Ok(None);
        }
        Ok(changes_named(headers, "X-SpaceLink-Proposal", 1)?.pop())
    }

    /// Who asks for a change, and what the request says about it, for the history.
    pub(super) fn by(&self, headers: &HeaderMap) -> Result<By, VaultError> {
        let client = joined(headers, "x-spacelink-client").filter(|client| !client.is_empty());
        let actor = self.actor.clone();
        let (undoes, why, task) = (Vec::new(), None, None);
        let nothing = By { actor, client, session: None, why, task, undoes, restores: None, accepts: None };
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

fn may_not_change(path: &str) -> VaultError {
    VaultError::Refused { status: 403, message: format!("You are not allowed to change \"{path}\".") }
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

/// Why a change is made, as the request says it. What cannot be read is as if it
/// was not sent: nobody's save is refused for its reason.
pub(super) fn why_of(headers: &HeaderMap) -> Option<String> {
    let sent = decoded(&joined(headers, "x-spacelink-why")?)?;
    let mut line = String::with_capacity(sent.len());
    let mut is_broken = false;
    // Two lines become one, and their words stay two.
    for c in sent.chars() {
        match (breaks_a_line(c), std::mem::replace(&mut is_broken, breaks_a_line(c))) {
            (true, true) => {}
            (true, false) => line.push(' '),
            (false, _) => line.push(c),
        }
    }
    Some(short_text(&line, WHY_CHARS)).filter(|why| !why.is_empty())
}

/// The note of the task a change is part of, as it was sent. None with something
/// in it that nobody sees.
pub(super) fn task_of(headers: &HeaderMap) -> Option<String> {
    let task = decoded(&joined(headers, "x-spacelink-task")?)?;
    (task.chars().count() <= TASK_CHARS && plain_text(&task) == task && !is_blank(&task)).then_some(task)
}

fn breaks_a_line(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')
}

/// What an app calls itself.
fn app_name(sent: &str) -> Option<String> {
    Some(short_text(&decoded(sent)?, NAME_CHARS))
}

/// Percent-encoded UTF-8, read as strictly as `decodeURIComponent` does. `None`
/// when it is not that.
fn decoded(sent: &str) -> Option<String> {
    let bytes = sent.as_bytes();
    let whole = |at: usize| bytes.get(at + 1..at + 3).is_some_and(|two| two.iter().all(u8::is_ascii_hexdigit));
    let encoded = bytes.iter().enumerate().all(|(at, b)| matches!(b, 0x20..=0x7e) && (*b != b'%' || whole(at)));
    encoded.then(|| percent_decode_str(sent).decode_utf8().ok()).flatten().map(|text| text.into_owned())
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
    fn the_reason_of_a_change_is_one_short_line() {
        let why = |sent: &str| why_of(&headers(&[("x-spacelink-why", sent)]));
        assert_eq!(why_of(&headers(&[])), None);
        assert_eq!(why("Caf%C3%A9 moved"), Some("Caf\u{e9} moved".into()));
        assert_eq!(why("%20 one%0D%0A%09two%00three%C2%85%E2%80%A8four "), Some("one two three four".into()));
        assert_eq!(why(&"%F0%9F%93%9D".repeat(301)), Some("\u{1f4dd}".repeat(300)));
        // What cannot be read, or says nothing, is as if it was not sent.
        for nothing in ["", " ", "%0A%0D", "%", "50% off", "%zz", "%ff", "%ED%A0%80"] {
            assert_eq!(why(nothing), None, "{nothing:?}");
        }
        assert_eq!(why("100%25"), Some("100%".into()));
        assert_eq!(why("%E2%80%8B%E2%81%A0%EF%BB%BF"), None);
        assert_eq!(why("Mo%E2%80%8Bved%E2%80%8B"), Some("Moved".into()));
    }

    #[test]
    fn the_task_of_a_change_is_taken_as_it_was_sent() {
        let task = |sent: &str| task_of(&headers(&[("x-spacelink-task", sent)]));
        assert_eq!(task_of(&headers(&[])), None);
        assert_eq!(task("Tasks/Caf%C3%A9%20one.md"), Some("Tasks/Caf\u{e9} one.md".into()));
        assert_eq!(task(&"a".repeat(1000)), Some("a".repeat(1000)));
        for nothing in [&"a".repeat(1001), "a%0Ab.md", "a%00.md", "a%E2%80%A8.md", "%ff.md", "100%.md"] {
            assert_eq!(task(nothing), None, "{nothing:?}");
        }
        for unseen in ["a%E2%80%8B.md", "%E2%80%8D", "%20"] {
            assert_eq!(task(unseen), None, "{unseen:?}");
        }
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
        for name in ["%", "%4", "%zz", "%ff", "%ED%A0%80", "%00%20", "%E2%80%8B%E2%80%8D"] {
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
    fn only_a_person_accepts_a_suggestion_and_only_one_at_a_time() {
        let one = "0mk3x9r00-11ffab09";
        let accepts = |sent: &[(&str, &str)]| {
            let headers = headers(sent);
            access::Caller::of(&headers, owner(None)).accepts(&headers).map_err(|error| error.message().to_string())
        };
        assert_eq!(accepts(&[]), Ok(None));
        assert_eq!(accepts(&[("x-spacelink-proposal", one)]), Ok(Some(one.to_string())));
        for bad in ["", "x", &format!("{one},{one}")] {
            assert_eq!(
                accepts(&[("x-spacelink-proposal", bad)]).unwrap_err(),
                "X-SpaceLink-Proposal does not name a change."
            );
            assert_eq!(accepts(&[("x-spacelink-proposal", bad), ("x-spacelink-actor", "helper")]), Ok(None));
        }
    }

    #[test]
    fn a_change_is_made_or_suggested_or_neither() {
        let held = |kind: ActorKind, rules: serde_json::Value| {
            let actor = Actor { kind, ..app("helper", "Helper") };
            access::Caller { actor, rules: Rules::read(&rules) }
        };
        let rules = serde_json::json!([
            {"folder": "", "access": "propose"},
            {"folder": "Memory", "access": "write"},
            {"folder": "Private", "access": "read"},
        ]);
        let helper = held(ActorKind::Ai, rules.clone());
        assert_eq!(helper.how_to_change("Memory/a.md"), Ok(How::Make));
        assert_eq!(helper.how_to_change("a.md"), Ok(How::Suggest));
        let refusal = |path: &str| VaultError::Refused {
            status: 403,
            message: format!("You are not allowed to change \"{path}\"."),
        };
        assert_eq!(helper.how_to_change("private/a.md"), Err(refusal("private/a.md")));
        // What erases or decides is never only suggested.
        assert_eq!(helper.must_be_allowed_to_change("a.md"), Err(refusal("a.md")));
        assert_eq!(held(ActorKind::Person, rules).how_to_change("a.md"), Err(refusal("a.md")));
        if cfg!(windows) {
            assert_eq!(helper.how_to_change("PRIVAT~1/a.md"), Err(refusal("PRIVAT~1/a.md")));
        }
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
