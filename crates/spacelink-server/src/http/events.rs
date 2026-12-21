//! `GET /api/events` as a client sees it (feed.md §5.1-§5.3, §5.5; http.md
//! §6.12): the head, `: connected\n\n` at once, `data: <json>\n\n` per event
//! from the context's [`crate::feed::Subscription`], the `event: ping` heartbeat
//! at once and every 25 s, and the 5 s credential re-check that ends the stream cleanly when the
//! credential stops identifying anyone. The stream also ends cleanly when the
//! subscription ends (shutdown's `end_streams`, a full queue) and when the
//! server shuts down; the timers stop in the same step (feed.md §8 fix 3).

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::Response;
use tokio::sync::mpsc;
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use tokio_util::sync::CancellationToken;

use super::auth::identify;
use super::response::{ChannelBody, respond};
use super::{BoxError, REVOCATION_CHECK_MS, ResponseBody, SSE_PING_MS};
use crate::common::ServerState;
use crate::feed::{Subscription, VaultContext};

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

/// Opens a change stream on `context` for `credential`. The `: connected`
/// comment and the first heartbeat are queued before the stream joins the
/// listener list, so they are the first things the client reads (the
/// heartbeat at once tells it this server beats) and no event broadcast after
/// this call is missed. `stop` is the listener's own cancellation (the server's shutdown
/// for the main listener); the stream also ends on `state.shutdown`.
pub(super) fn open(
    state: Arc<ServerState>,
    context: &Arc<VaultContext>,
    credential: String,
    stop: CancellationToken,
) -> Response<ResponseBody> {
    open_with(state, context, credential, stop, Timing::NODE)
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

fn open_with(
    state: Arc<ServerState>,
    context: &Arc<VaultContext>,
    credential: String,
    stop: CancellationToken,
    timing: Timing,
) -> Response<ResponseBody> {
    let (sender, receiver) = mpsc::channel::<Result<Bytes, BoxError>>(STREAM_QUEUE);
    let _ = sender.try_send(Ok(Bytes::from_static(CONNECTED)));
    let _ = sender.try_send(Ok(Bytes::from_static(PING)));
    let subscription = context.subscribe();
    tokio::spawn(run(state, subscription, credential, sender, stop, timing));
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
    state: Arc<ServerState>,
    mut subscription: Subscription,
    credential: String,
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
            _ = state.shutdown.cancelled() => return,
            _ = stop.cancelled() => return,
            _ = sender.closed() => return,
            event = subscription.next() => match event {
                Some(json) => Bytes::from(format!("data: {json}\n\n")),
                None => return,
            },
            _ = ping.tick() => Bytes::from_static(PING),
            _ = recheck.tick() => {
                match identify(&state, &credential).await {
                    Ok(Some(_)) => continue,
                    // No one any more: end the stream, and the client's
                    // reconnect is answered 401.
                    Ok(None) => return,
                    // A check that could not be made is not a "no": keep the
                    // stream, and say why once.
                    Err(error) => {
                        if !complained {
                            complained = true;
                            eprintln!("SpaceLink: could not re-check an open stream ({}).", error.message);
                        }
                        continue;
                    }
                }
            }
        };
        tokio::select! {
            biased;
            _ = state.shutdown.cancelled() => return,
            _ = stop.cancelled() => return,
            sent = sender.send(Ok(item)) => if sent.is_err() { return },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{ChangeEvent, ServerConfig, WatchMode};
    use std::path::PathBuf;

    fn state() -> Arc<ServerState> {
        ServerState::new(&ServerConfig {
            vault: PathBuf::from("/nowhere/vault"),
            token: "t".repeat(43),
            accounts_file: None,
            dist_dir: PathBuf::from("/nowhere/dist"),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
        })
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
        let response = open_with(Arc::clone(&state), &context, "wrong".into(), CancellationToken::new(), FAST);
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
    async fn a_valid_stream_hears_events_and_pings_and_ends_on_end_streams() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let token = state.token.clone();
        let started = Instant::now();
        let mut body = open_with(Arc::clone(&state), &context, token, CancellationToken::new(), FAST).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        // The first heartbeat comes at once, before any timer has run.
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        assert!(started.elapsed() < FAST.ping);
        assert_eq!(context.listener_count(), 1);
        context.broadcast(&ChangeEvent::Upsert { path: "a.md".into(), hash: "h".into(), origin: Some(String::new()) });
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
        let mut body = open(Arc::clone(&state), &context, state.token.clone(), stop.clone()).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        stop.cancel();
        assert_eq!(next_chunk(&mut body).await, None);

        let mut body = open(Arc::clone(&state), &context, state.token.clone(), CancellationToken::new()).into_body();
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(CONNECTED));
        assert_eq!(next_chunk(&mut body).await.as_deref(), Some(PING));
        state.shutdown.cancel();
        assert_eq!(next_chunk(&mut body).await, None);
    }

    #[tokio::test]
    async fn a_client_that_goes_away_leaves_the_listener_list() {
        let state = state();
        let context = Arc::clone(state.vaults.primary());
        let body = open(Arc::clone(&state), &context, state.token.clone(), CancellationToken::new()).into_body();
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
