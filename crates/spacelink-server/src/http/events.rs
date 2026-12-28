//! `GET /api/events` as a client sees it (feed.md §5.1-§5.3, §5.5; http.md
//! §6.12): the head, `: connected\n\n` at once, `data: <json>\n\n` per event
//! from the context's [`crate::feed::Subscription`], the `event: ping` heartbeat
//! at once and every 25 s, and the 5 s credential re-check that ends the stream cleanly when the
//! credential stops identifying anyone, or leads to another folder. The stream also ends cleanly when the
//! subscription ends (shutdown's `end_streams`, a full queue) and when the
//! server shuts down; the timers stop in the same step (feed.md §8 fix 3).

use std::time::Duration;

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::Response;
use tokio::sync::mpsc;
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use tokio_util::sync::CancellationToken;

use super::caller::Opened;
use super::response::{ChannelBody, respond};
use super::{BoxError, REVOCATION_CHECK_MS, ResponseBody, SSE_PING_MS};
use crate::access::{Access, Caller};
use crate::common::ChangeEvent;
use crate::feed::{FeedItem, News, Subscription};

/// How many framed items may wait for hyper to write them. The subscription
/// has its own bounded queue behind this one, which is what ends a stalled
/// reader's stream (feed.md §8 fix 1).
const STREAM_QUEUE: usize = 16;

const CONNECTED: &[u8] = b": connected\n\n";
/// The heartbeat (feed.md §5.2). A named event, not a comment: `EventSource`
/// hides comments from script, so a client could not tell a quiet stream from
/// a dead one, while a named event reaches `addEventListener('ping')` and is
/// never seen by a client that listens only with `onmessage`.
const PING: &[u8] = b"event: ping\ndata: {}\n\n";

/// Opens a change stream for `opened`. The `: connected` comment and the first
/// heartbeat are queued before the stream joins the listener list, so they are
/// the first things the client reads (the heartbeat at once tells it this server
/// beats) and no event broadcast after this call is missed. `stop` is the
/// listener's own cancellation (the server's shutdown for the main listener);
/// the stream also ends on `state.shutdown`.
pub(super) fn open(opened: Opened, stop: CancellationToken) -> Response<ResponseBody> {
    open_with(opened, stop, Timing::NODE)
}

/// What `caller` hears of an event: `None` for one about a file they may not
/// read. The feed knows nothing of that.
fn framed(item: &FeedItem, caller: &Caller) -> Option<Bytes> {
    let may = |path: &str| caller.may(path, Access::Read);
    let data = |json: &str| Bytes::from(format!("data: {json}\n\n"));
    match &item.news {
        News::Entry { path, from } => {
            let framed = || Bytes::from(format!("event: history\ndata: {}\n\n", item.json));
            caller.may_read_both(path, from.as_deref()).then(framed)
        }
        News::Suggestion(proposal) => {
            let framed = || Bytes::from(format!("event: proposal\ndata: {}\n\n", item.json));
            caller.may_see(proposal).then(framed)
        }
        News::Change(ChangeEvent::Upsert { path, .. } | ChangeEvent::Remove { path, .. }) => {
            may(path).then(|| data(&item.json))
        }
        // Somebody who may see only one of the names sees a file come or go.
        News::Change(ChangeEvent::Rename { from, to, hash, origin }) => match (may(from), may(to)) {
            (true, true) => Some(data(&item.json)),
            (false, true) => {
                let (path, hash, origin) = (to.clone(), hash.clone(), Some(origin.clone()));
                Some(data(&ChangeEvent::Upsert { path, hash, origin }.to_json()))
            }
            (true, false) => {
                Some(data(&ChangeEvent::Remove { path: from.clone(), origin: Some(origin.clone()) }.to_json()))
            }
            (false, false) => None,
        },
    }
}

/// Whether they may still hear of it. For somebody from whom something is hidden
/// the note of a suggestion may have been moved to where it is since.
async fn is_open(item: &FeedItem, who: &Opened) -> bool {
    let News::Suggestion(proposal) = &item.news else { return true };
    if !who.caller.is_restricted() {
        return true;
    }
    let (proposal, caller) = (proposal.clone(), who.caller.clone());
    let asked = who.context.store().ask_history(move |history| caller.may_know(&proposal, history));
    asked.await.is_ok_and(|open| open == Some(true))
}

/// How often a stream pings and re-checks. Node's values everywhere but in
/// the tests, which shorten them because tokio's paused clock is not built in.
#[derive(Debug, Clone, Copy)]
struct Timing {
    ping: Duration,
    recheck: Duration,
}

impl Timing {
    const NODE: Timing =
        Timing { ping: Duration::from_millis(SSE_PING_MS), recheck: Duration::from_millis(REVOCATION_CHECK_MS) };
}

fn open_with(opened: Opened, stop: CancellationToken, timing: Timing) -> Response<ResponseBody> {
    let (sender, receiver) = mpsc::channel::<Result<Bytes, BoxError>>(STREAM_QUEUE);
    let _ = sender.try_send(Ok(Bytes::from_static(CONNECTED)));
    let _ = sender.try_send(Ok(Bytes::from_static(PING)));
    let subscription = opened.context.subscribe();
    tokio::spawn(run(opened, subscription, sender, stop, timing));
    respond(
        200,
        &[
            ("content-type", "text/event-stream; charset=utf-8".to_string()),
            ("cache-control", "no-store".to_string()),
            ("connection", "keep-alive".to_string()),
            ("x-accel-buffering", "no".to_string()),
        ],
        ChannelBody::new(receiver).boxed(),
    )
}

/// One stream's life. Returning drops the sender, which ends the chunked body
/// cleanly, and drops the subscription, which leaves the listener list: the
/// pings, the re-check and the registration all stop in that one step.
async fn run(
    who: Opened,
    mut subscription: Subscription,
    sender: mpsc::Sender<Result<Bytes, BoxError>>,
    stop: CancellationToken,
    timing: Timing,
) {
    let opened = Instant::now();
    let mut ping = interval_at(opened + timing.ping, timing.ping);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut recheck = interval_at(opened + timing.recheck, timing.recheck);
    recheck.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut complained = false;

    loop {
        let item: Bytes = tokio::select! {
            biased;
            _ = who.state.shutdown.cancelled() => return,
            _ = stop.cancelled() => return,
            _ = sender.closed() => return,
            event = subscription.next() => match event {
                Some(item) => match framed(&item, &who.caller) {
                    Some(framed) if is_open(&item, &who).await => framed,
                    _ => continue,
                },
                None => return,
            },
            _ = ping.tick() => Bytes::from_static(PING),
            _ = recheck.tick() => {
                match who.refused().await {
                    Ok(None) => continue,
                    // No one any more: end the stream, and the client's
                    // reconnect is answered 401. Or an account that has been
                    // pointed at another folder: it is served that one from its
                    // next request on, and must not go on hearing about the old
                    // one, which can be somebody else's. Or one with other rules
                    // now: it lists the vault again, and drops what it may no
                    // longer see.
                    Ok(_) => return,
                    // A check that could not be made is not a "no": keep the
                    // stream, and say why once.
                    Err(error) => {
                        if !complained {
                            complained = true;
                            eprintln!("SpaceLink: could not re-check an open stream ({}).", error.message());
                        }
                        continue;
                    }
                }
            }
        };
        tokio::select! {
            biased;
            _ = who.state.shutdown.cancelled() => return,
            _ = stop.cancelled() => return,
            sent = sender.send(Ok(item)) => if sent.is_err() { return },
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::access::Rules;
    use crate::common::{Actor, ActorKind, HistoryOptions, ServerConfig, ServerState, Via, WatchMode};
    use crate::feed::VaultContext;
    use crate::history::Action;
    use crate::http::auth::identify;
    use crate::proposals::Proposal;
    use std::path::PathBuf;
    use std::sync::Arc;

    pub(in crate::http) fn state() -> Arc<ServerState> {
        ServerState::new(&ServerConfig {
            vault: PathBuf::from("/nowhere/vault"),
            token: "t".repeat(43),
            accounts_file: None,
            dist_dir: PathBuf::from("/nowhere/dist"),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
            keys_file: None,
            device: None,
            history: HistoryOptions::default(),
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        })
    }

    /// Whom a stream belongs to does not say what its credential is worth.
    fn owner() -> Caller {
        Caller::of(
            &hyper::HeaderMap::new(),
            Actor { kind: ActorKind::Person, id: "owner".into(), name: "Owner".into(), via: None, device: None },
        )
    }

    pub(in crate::http) fn opened(state: &Arc<ServerState>, context: &Arc<VaultContext>, credential: &str) -> Opened {
        Opened {
            state: Arc::clone(state),
            context: Arc::clone(context),
            credential: credential.into(),
            headers: hyper::HeaderMap::new(),
            caller: owner(),
        }
    }

    #[test]
    fn a_listener_hears_only_of_what_it_may_read() {
        let hidden = serde_json::json!([{"folder":"","access":"write"},{"folder":"Private","access":"none"}]);
        let some = Caller { rules: Rules::read(&hidden), ..owner() };
        let change = |event: ChangeEvent| FeedItem { json: event.to_json(), news: News::Change(event) };
        let rename = |from: &str, to: &str| {
            let (from, to) = (from.to_string(), to.to_string());
            change(ChangeEvent::Rename { from, to, hash: "h".into(), origin: "o".into() })
        };
        let entry = |path: &str, from: Option<&str>| {
            let news = News::Entry { path: path.into(), from: from.map(str::to_string) };
            FeedItem { news, json: "{}".into() }
        };
        let both = r#"data: {"type":"rename","from":"Private/a.md","to":"b.md","origin":"o"}"#;
        for (item, to_the_owner, to_the_other) in [
            (
                change(ChangeEvent::Upsert { path: "a.md".into(), hash: "h".into(), origin: None }),
                r#"data: {"type":"upsert","path":"a.md","hash":"h"}"#,
                Some(r#"data: {"type":"upsert","path":"a.md","hash":"h"}"#),
            ),
            (
                change(ChangeEvent::Remove { path: "private/a.md".into(), origin: None }),
                r#"data: {"type":"remove","path":"private/a.md"}"#,
                None,
            ),
            (
                rename("Private/a.md", "b.md"),
                both,
                Some(r#"data: {"type":"upsert","path":"b.md","hash":"h","origin":"o"}"#),
            ),
            (
                rename("b.md", "Private/a.md"),
                r#"data: {"type":"rename","from":"b.md","to":"Private/a.md","origin":"o"}"#,
                Some(r#"data: {"type":"remove","path":"b.md","origin":"o"}"#),
            ),
            (
                rename("Private/a.md", "Private/b.md"),
                r#"data: {"type":"rename","from":"Private/a.md","to":"Private/b.md","origin":"o"}"#,
                None,
            ),
            (entry("a.md", Some("b.md")), "event: history\ndata: {}", Some("event: history\ndata: {}")),
            (entry("a.md", Some("Private/b.md")), "event: history\ndata: {}", None),
            (entry("Private/a.md", None), "event: history\ndata: {}", None),
        ] {
            let whole = |text: &str| Bytes::from(format!("{text}\n\n"));
            assert_eq!(framed(&item, &owner()), Some(whole(to_the_owner)));
            assert_eq!(framed(&item, &some), to_the_other.map(whole), "{to_the_owner}");
        }
    }

    #[test]
    fn an_ai_hears_only_of_what_it_suggested_itself() {
        let ai = |id: &str| Actor {
            kind: ActorKind::Ai,
            id: id.into(),
            name: "A".into(),
            via: Some(Via::App),
            device: None,
        };
        let suggested = |path: &str, from: Option<&str>| {
            let proposal = Proposal {
                id: "0mk3x9r00-11ffab09".into(),
                time: 5,
                action: Action::Rename,
                path: path.into(),
                from: from.map(str::to_string),
                base: None,
                after: None,
                actor: ai("helper"),
                session: None,
                why: None,
                task: None,
            };
            FeedItem { json: "{}".into(), news: News::Suggestion(Box::new(proposal)) }
        };
        let hidden = serde_json::json!([{"folder":"","access":"propose"},{"folder":"Private","access":"none"}]);
        let caller = |actor: Actor| Caller { actor, rules: Rules::read(&hidden) };
        let [person, helper, other] = [caller(owner().actor), caller(ai("helper")), caller(ai("other"))];
        for (item, heard) in [
            (suggested("a.md", None), [true, true, true, false]),
            (suggested("a.md", Some("b.md")), [true, true, true, false]),
            (suggested("a.md", Some("Private/b.md")), [true, false, false, false]),
            (suggested("Private/a.md", None), [true, false, false, false]),
        ] {
            let frames = [&owner(), &person, &helper, &other].map(|caller| framed(&item, caller));
            assert_eq!(frames.each_ref().map(Option::is_some), heard);
            assert_eq!(frames[0].as_deref(), Some(&b"event: proposal\ndata: {}\n\n"[..]));
        }
    }

    async fn next_chunk(body: &mut ResponseBody) -> Option<Bytes> {
        loop {
            let frame = body.frame().await?.ok()?;
            if let Ok(data) = frame.into_data() {
                return Some(data);
            }
        }
    }

    /// Node's 5:1 ratio of ping to re-check, a thousand times faster.
    const FAST: Timing = Timing { ping: Duration::from_millis(250), recheck: Duration::from_millis(50) };

    #[test]
    fn node_timing() {
        assert_eq!(Timing::NODE.ping, Duration::from_secs(25));
        assert_eq!(Timing::NODE.recheck, Duration::from_secs(5));
    }

    #[tokio::test]
    async fn a_credential_that_stops_identifying_anyone_ends_the_stream_at_the_next_recheck() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let started = Instant::now();
        let response = open_with(opened(&state, &context, "wrong"), CancellationToken::new(), FAST);
        let mut body = response.into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        // The credential identifies nobody, so the first re-check ends the
        // stream cleanly; no timed ping was due before it.
        assert_eq!(next_chunk(&mut body).await, None);
        assert!(started.elapsed() >= FAST.recheck);
        assert_eq!(context.listener_count(), 0);
    }

    #[tokio::test]
    async fn an_account_pointed_at_another_folder_stops_hearing_about_the_old_one() {
        use crate::accounts;
        let home = tempfile::tempdir().unwrap();
        let (file, old, new) = (home.path().join("accounts.json"), home.path().join("Old"), home.path().join("New"));
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(&new).unwrap();
        let state = ServerState::new(&ServerConfig {
            vault: home.path().join("Primary"),
            token: "t".repeat(43),
            accounts_file: Some(file.clone()),
            dist_dir: PathBuf::from("/nowhere/dist"),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
            keys_file: None,
            device: None,
            history: HistoryOptions::default(),
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        });
        let account = accounts::add_account(&file, "me@example.com", "correct horse", &old).await.unwrap();
        let session = accounts::create_session(&file, &account, "a device", crate::common::util::now_ms());
        let token = session.await.unwrap().unwrap().token;
        let context = Arc::clone(identify(&state, &token).await.unwrap().unwrap().context());
        assert_eq!(context.root(), old);
        let mut body = open_with(opened(&state, &context, &token), CancellationToken::new(), FAST).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        // Several re-checks pass while nothing changes.
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        accounts::set_vault(&file, "me@example.com", &new).await.unwrap();
        state.accounts.forget();
        let ended = tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(chunk) = next_chunk(&mut body).await {
                assert_eq!(chunk, PING);
            }
        });
        ended.await.expect("it is still told about the old folder");
        assert_eq!(identify(&state, &token).await.unwrap().unwrap().context().root(), new);
    }

    #[tokio::test]
    async fn a_valid_stream_hears_events_and_pings_and_ends_on_end_streams() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let token = state.token.clone();
        let started = Instant::now();
        let mut body = open_with(opened(&state, &context, &token), CancellationToken::new(), FAST).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        // The first heartbeat comes at once, before any timer has run.
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        assert!(started.elapsed() < FAST.ping);
        assert_eq!(context.listener_count(), 1);
        context.broadcast(ChangeEvent::Upsert { path: "a.md".into(), hash: "h".into(), origin: Some(String::new()) });
        assert_eq!(
            next_chunk(&mut body).await.as_deref(),
            Some(&b"data: {\"type\":\"upsert\",\"path\":\"a.md\",\"hash\":\"h\",\"origin\":\"\"}\n\n"[..])
        );
        // The re-checks pass (the static token always does), then the ping.
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        assert!(started.elapsed() >= FAST.ping);
        state.vaults.end_streams();
        assert_eq!(next_chunk(&mut body).await, None);
    }

    #[tokio::test]
    async fn shutdown_and_the_listener_token_end_the_stream() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let stop = CancellationToken::new();
        let mut body = open(opened(&state, &context, &state.token), stop.clone()).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        stop.cancel();
        assert_eq!(next_chunk(&mut body).await, None);

        let mut body = open(opened(&state, &context, &state.token), CancellationToken::new()).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        state.shutdown.cancel();
        assert_eq!(next_chunk(&mut body).await, None);
    }

    #[tokio::test]
    async fn a_client_that_goes_away_leaves_the_listener_list() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let body = open(opened(&state, &context, &state.token), CancellationToken::new()).into_body();
        assert_eq!(context.listener_count(), 1);
        drop(body);
        for _ in 0..100 {
            if context.listener_count() == 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the stream's task did not notice the client leaving");
    }
}
