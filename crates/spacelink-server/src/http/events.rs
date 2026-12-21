//! `GET /api/events` as a client sees it (feed.md §5.1-§5.3, §5.5; http.md
//! §6.12): the head, `: connected\n\n` at once, `data: <json>\n\n` per event
//! from the context's [`crate::feed::Subscription`], `: ping\n\n` every 25 s,
//! and the 5 s credential re-check that ends the stream cleanly when the
//! credential stops identifying anyone. The stream also ends cleanly when the
//! subscription ends (shutdown's `end_streams`, a full queue) and when the
//! server shuts down; the timers stop in the same step (feed.md §8 fix 3).
