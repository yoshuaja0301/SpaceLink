//! The connection to a model: a request goes to an address that was judged before,
//! its answer is given on piece by piece, and whoever drops it hangs up at once.
//! As in `server/modelKinds.mjs`.
//!
//! Never through a proxy that somebody set for other programs, which could read
//! along, and never on to where an answer points.

use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::client::conn::http1;
use hyper::header::{HeaderMap, HeaderValue};
use hyper_util::rt::TokioIo;
use rustls_pki_types::ServerName;
use rustls_platform_verifier::BuilderVerifierExt;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep, sleep_until};
use tokio_rustls::TlsConnector;
use tokio_util::sync::CancellationToken;
use tokio_util::task::AbortOnDropHandle;

use super::Later;
use super::kinds::{Asked, Kind, Learnt, Sent, Why, can_take_over, question_for, why_of};
use super::read::{End, Heard, Reader};
use crate::common::address::Address;
use crate::common::js::parse_json;
use crate::common::util::fill_random;

/// To connect, for the first byte, between two pieces, for the whole.
#[derive(Debug, Clone, Copy)]
pub struct Times {
    pub connect: Duration,
    pub first: Duration,
    pub silence: Duration,
    pub whole: Duration,
}

const fn times(connect: u64, first: u64, silence: u64, whole: u64) -> Times {
    let seconds = Duration::from_secs;
    Times { connect: seconds(connect), first: seconds(first), silence: seconds(silence), whole: seconds(whole) }
}

pub const OUTSIDE: Times = times(10, 120, 60, 300);
/// A program at home may first load the model.
pub const OWN: Times = times(10, 300, 120, 900);
/// Somebody stands before a list.
pub const LIST: Times = times(10, 20, 20, 20);
/// For the look at a program at home before it is sent anything.
pub const LOOK: Times = times(10, 10, 10, 10);
pub const AGAIN: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(4)];

/// How long somebody waits, and what makes them stop.
#[derive(Debug, Clone)]
pub struct Within {
    pub times: Times,
    /// When the whole has to be over.
    pub until: Instant,
    pub signal: CancellationToken,
    /// How much of an answer that is one piece of JSON is taken in, in bytes.
    pub most: usize,
}

const LARGEST_LIST: usize = 4 * 1024 * 1024;

impl Within {
    pub fn new(times: Times, signal: CancellationToken) -> Within {
        Within { times, until: Instant::now() + times.whole, signal, most: LARGEST_LIST }
    }

    /// What comes of it, unless the time is over first or they are told to stop.
    async fn wait_for<T>(&self, by: Instant, work: impl Future<Output = T>) -> Result<T, Trouble> {
        tokio::select! {
            biased;
            () = self.signal.cancelled() => Err(Trouble::of(Why::Stopped)),
            done = work => Ok(done),
            () = sleep_until(by.min(self.until)) => Err(Trouble::of(Why::Slow)),
        }
    }
}

/// Why nothing came. It says nothing of what was sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Trouble {
    pub why: Why,
    /// The same may go well in a moment.
    pub again: bool,
    /// Seconds, when they said how long.
    pub wait: Option<u64>,
    pub status: Option<u16>,
    /// They had what was sent, and refused nothing.
    pub sent: bool,
}

impl Trouble {
    pub fn of(why: Why) -> Trouble {
        Trouble { why, again: false, wait: None, status: None, sent: false }
    }
}

/// Where a request goes.
#[derive(Debug, Clone)]
pub struct Target {
    pub kind: Kind,
    pub address: Address,
    /// What stands before every path.
    pub base: &'static str,
    /// The numbers it may go to, each tried until one takes the connection. Without
    /// them the name is looked up as usual.
    pub ips: Option<Vec<IpAddr>>,
}

impl Target {
    /// A service, or on the port of a made-up one, for the tests.
    pub fn service(kind: Kind, stand_in: Option<u16>) -> Option<Target> {
        let base = match kind {
            Kind::Claude => "/claude",
            Kind::Openai => "/openai",
            Kind::Gemini => "/gemini",
            Kind::Own => return None,
        };
        Some(match stand_in {
            Some(port) => {
                Target { kind, address: Address { secure: false, host: "127.0.0.1".into(), port }, base, ips: None }
            }
            None => {
                let host = kind.service()?.host.to_string();
                Target { kind, address: Address { secure: true, host, port: 443 }, base: "", ips: None }
            }
        })
    }

    /// A program at home, at the numbers of its name that were found to be there.
    pub fn own(address: Address, ips: Vec<IpAddr>) -> Target {
        Target { kind: Kind::Own, address, base: "", ips: Some(ips) }
    }

    async fn connect(&self, within: &Within) -> Result<(Box<dyn Wire>, IpAddr), Trouble> {
        let by = Instant::now() + within.times.connect;
        let port = self.address.port;
        // Nobody at home listens there: in a second still nobody does.
        let nobody = Trouble { again: self.kind != Kind::Own, ..Trouble::of(Why::Away) };
        let Some(ips) = &self.ips else {
            let open = async {
                let found = tokio::net::lookup_host((self.address.host.as_str(), port)).await?;
                self.greet(first_of(found.collect()).await?).await
            };
            return within.wait_for(by, open).await?.map_err(|_| nobody);
        };
        for ip in ips {
            let open = async { self.greet(TcpStream::connect((*ip, port)).await?).await };
            // Another address of the same name may have somebody who listens.
            if let Ok(open) = within.wait_for(by, open).await? {
                return Ok(open);
            }
        }
        Err(nobody)
    }

    async fn greet(&self, stream: TcpStream) -> io::Result<(Box<dyn Wire>, IpAddr)> {
        let ip = stream.peer_addr()?.ip();
        // A question is one piece; it need not wait for a second one.
        let _ = stream.set_nodelay(true);
        if !self.address.secure {
            return Ok((Box::new(stream), ip));
        }
        let name = ServerName::try_from(self.address.host.clone()).map_err(io::Error::other)?;
        let secured = TlsConnector::from(tls().await?).connect(name, stream).await?;
        Ok((Box::new(secured), ip))
    }
}

trait Wire: AsyncRead + AsyncWrite + Send + Unpin {}

impl<T: AsyncRead + AsyncWrite + Send + Unpin> Wire for T {}

const NO_CERTIFICATES: &str =
    "models: no certificates were found on this system, so nothing can be reached over https. Install ca-certificates.";

/// With the certificates of this system, read once.
async fn tls() -> io::Result<Arc<rustls::ClientConfig>> {
    static TLS: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    if let Some(tls) = TLS.get() {
        return Ok(Arc::clone(tls));
    }
    let read = || -> Result<rustls::ClientConfig, rustls::Error> {
        // Deprecated for lacking post-quantum key exchange; still the provider that
        // builds on Windows without cmake or nasm, as for the server itself.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_platform_verifier()?
            .with_no_client_auth();
        tls.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(tls)
    };
    let tls = tokio::task::spawn_blocking(read).await.map_err(io::Error::other)?.map_err(|error| {
        // Whoever asks only hears that the service could not be reached.
        eprintln!("{NO_CERTIFICATES}");
        io::Error::other(error)
    })?;
    Ok(Arc::clone(TLS.get_or_init(|| Arc::new(tls))))
}

/// The first of these that takes a connection. While one is silent the next is tried
/// beside it: where the new addresses lead nowhere, nobody waits for them.
async fn first_of(found: Vec<SocketAddr>) -> io::Result<TcpStream> {
    const NEXT: Duration = Duration::from_millis(250);
    let mut left = found.into_iter();
    let mut tries = JoinSet::new();
    let mut last = io::Error::from(io::ErrorKind::NotFound);
    loop {
        let more = left.next().map(|at| tries.spawn(TcpStream::connect(at))).is_some();
        loop {
            tokio::select! {
                done = tries.join_next() => match done {
                    None => return Err(last),
                    Some(Ok(Ok(stream))) => return Ok(stream),
                    Some(Ok(Err(error))) => last = error,
                    Some(Err(error)) => last = io::Error::other(error),
                },
                () = sleep(NEXT), if more => {}
            }
            if more {
                break;
            }
        }
    }
}

/// An answer that has begun. Dropped, it hangs up.
pub struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    /// Who gave it.
    pub ip: IpAddr,
    body: Incoming,
    within: Within,
    has_begun: bool,
    /// Until when the next piece has to be there; `None` when nobody waits for it yet.
    by: Option<Instant>,
    _connection: AbortOnDropHandle<()>,
}

impl Answer {
    /// The next piece, or `None` at the end. Whoever stops waiting for it can ask
    /// again.
    pub async fn next(&mut self) -> Result<Option<Bytes>, Trouble> {
        loop {
            let by = *self.by.get_or_insert_with(|| Instant::now() + self.within.times.silence);
            let sent = |trouble| Trouble { sent: true, ..trouble };
            match self.within.wait_for(by, self.body.frame()).await.map_err(sent)? {
                None => return Ok(None),
                Some(Ok(frame)) => {
                    let Some(piece) = frame.into_data().ok().filter(|piece| !piece.is_empty()) else { continue };
                    self.has_begun = true;
                    self.by = None;
                    return Ok(Some(piece));
                }
                Some(Err(_)) if self.has_begun => return Err(sent(Trouble::of(Why::Broken))),
                Some(Err(_)) => return Err(Trouble { again: true, ..Trouble::of(Why::Away) }),
            }
        }
    }

    /// All of it, for one that is no stream.
    async fn whole(&mut self, most: usize) -> Result<String, Trouble> {
        let mut all = Vec::new();
        while let Some(piece) = self.next().await? {
            if all.len() + piece.len() > most {
                return Err(Trouble::of(Why::Broken));
            }
            all.extend_from_slice(&piece);
        }
        Ok(String::from_utf8_lossy(&all).into_owned())
    }

    /// What an answer without an answer comes to.
    async fn trouble(mut self, kind: Kind, long: bool) -> Trouble {
        const LARGEST_ERROR: usize = 64 * 1024;
        // The status alone says enough when the rest does not come.
        let body = self.whole(LARGEST_ERROR).await.unwrap_or_default();
        let verdict = why_of(kind, self.status, &self.headers, &body, long);
        let status = Some(self.status);
        Trouble { why: verdict.why, again: verdict.again, wait: verdict.wait, status, sent: false }
    }
}

/// Sends a request, and gives its answer as it comes. Nobody follows it elsewhere.
pub async fn send(target: &Target, sent: &Sent, within: &Within) -> Result<Answer, Trouble> {
    send_on(target.connect(within).await?, target, sent, within).await
}

/// The same on a connection that is open: whoever has it gets the request.
async fn send_on(
    (wire, ip): (Box<dyn Wire>, IpAddr),
    target: &Target,
    sent: &Sent,
    within: &Within,
) -> Result<Answer, Trouble> {
    let broke = Trouble { again: true, ..Trouble::of(Why::Away) };
    let (mut sender, connection) = http1::handshake(TokioIo::new(wire)).await.map_err(|_| broke)?;
    let connection = AbortOnDropHandle::new(tokio::spawn(async move {
        let _ = connection.await;
    }));
    let mut request = hyper::Request::builder()
        .method(&sent.method)
        .uri(format!("{}{}", target.base, sent.path))
        .header("host", target.address.authority())
        .header("connection", "close");
    if sent.body.is_empty() && sent.method != hyper::Method::GET {
        // Some want to know how much is coming, also when it is nothing.
        request = request.header("content-length", "0");
    }
    for (name, value) in &sent.headers {
        // A key that is no header value was never let in.
        let mut value = HeaderValue::from_str(value).map_err(|_| Trouble::of(Why::Key))?;
        value.set_sensitive(!matches!(*name, "user-agent" | "content-type"));
        request = request.header(*name, value);
    }
    let request = request.body(Full::new(sent.body.clone())).map_err(|_| Trouble::of(Why::Wrong))?;
    let first_by = Instant::now() + within.times.first;
    let response = within.wait_for(first_by, sender.send_request(request)).await;
    let response = response.map_err(|trouble| Trouble { sent: true, ..trouble })?.map_err(|_| broke)?;
    let (head, body) = response.into_parts();
    Ok(Answer {
        status: head.status.as_u16(),
        headers: head.headers,
        ip,
        body,
        within: within.clone(),
        has_begun: false,
        by: Some(first_by),
        _connection: connection,
    })
}

/// One request whose answer is one piece of JSON, and who gave it.
pub async fn ask_once(target: &Target, sent: &Sent, within: &Within) -> Result<(Value, IpAddr), Trouble> {
    let mut answer = send(target, sent, within).await?;
    if answer.status != 200 {
        return Err(answer.trouble(target.kind, false).await);
    }
    let body = answer.whole(within.most).await?;
    let broken = Trouble { status: Some(200), sent: true, ..Trouble::of(Why::Broken) };
    parse_json(&body).map(|said| (said, answer.ip)).map_err(|_| broken)
}

/// Waits before the same is tried once more, or gives the trouble back when it is not
/// worth it. `tried`: how often it was tried again already.
pub async fn rest(trouble: Trouble, tried: usize, again: &[Duration], within: &Within) -> Result<(), Trouble> {
    let Some(usual) = again.get(tried).filter(|_| trouble.again) else { return Err(trouble) };
    let wait = match trouble.wait {
        Some(seconds) => Duration::from_secs(seconds),
        None => {
            // Not all at the same moment, or whoever was too busy is so again.
            let mut by_chance = [0u8; 2];
            fill_random(&mut by_chance);
            usual.mul_f64(1.0 + f64::from(u16::from_ne_bytes(by_chance)) / f64::from(u16::MAX) / 5.0)
        }
    };
    if Instant::now() + wait >= within.until {
        return Err(trouble);
    }
    tokio::select! {
        biased;
        () = within.signal.cancelled() => Err(Trouble::of(Why::Stopped)),
        () = sleep(wait) => Ok(()),
    }
}

/// What came of a question.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Said {
    /// `None` when all went well.
    pub why: Option<Why>,
    /// It has the question and did not refuse it, also when nobody waited for the
    /// answer.
    pub asked: bool,
    pub status: Option<u16>,
    /// All it wrote, also what counts no more.
    pub text: String,
    pub read: Option<u64>,
    pub written: Option<u64>,
    /// The model that took over.
    pub other: Option<String>,
}

/// Whether what is asked may still be sent.
pub type MayGo<'a> = &'a (dyn Fn() -> Later<'a, bool> + Send + Sync);

/// A question, and the answer as it comes.
pub struct Conversation<'a> {
    target: Target,
    asked: Asked,
    within: Within,
    again: Vec<Duration>,
    learnt: Arc<Mutex<Learnt>>,
    long: bool,
    /// Found out before each time it is sent.
    pub may_go: Option<MayGo<'a>>,
    reader: Reader,
    answer: Option<Answer>,
    said: Said,
}

impl<'a> Conversation<'a> {
    /// `long`: by our own count, what is sent nearly fills the window.
    pub fn new(
        target: Target,
        asked: Asked,
        within: Within,
        again: &[Duration],
        learnt: Arc<Mutex<Learnt>>,
        long: bool,
    ) -> Conversation<'a> {
        let reader = Reader::new(target.kind);
        let (may_go, answer, said) = (None, None, Said::default());
        Conversation { target, asked, within, again: again.to_vec(), learnt, long, may_go, reader, answer, said }
    }

    /// More of the answer, or `None` when it is over. To be waited for to its end:
    /// left before the answer began, it would be asked again from the start.
    pub async fn next(&mut self) -> Option<Vec<Heard>> {
        loop {
            match self.piece().await {
                Ok(None) => return None,
                Ok(Some(heard)) if heard.is_empty() => {}
                Ok(Some(heard)) => {
                    for one in &heard {
                        if let Heard::Text(text) = one {
                            self.said.text.push_str(text);
                        }
                    }
                    return Some(heard);
                }
                Err(trouble) => {
                    self.said.why = Some(trouble.why);
                    if self.answer.is_none() {
                        self.said.status = trouble.status;
                    }
                    return None;
                }
            }
        }
    }

    pub fn end(mut self) -> Said {
        let End { read, written, other, .. } = self.reader.end();
        Said { read, written, other, ..self.said }
    }

    async fn piece(&mut self) -> Result<Option<Vec<Heard>>, Trouble> {
        if self.within.signal.is_cancelled() {
            return Err(Trouble::of(Why::Stopped));
        }
        if self.answer.is_none() {
            let mut tried = 0;
            let answer = loop {
                match self.begin().await {
                    Ok(answer) => break answer,
                    Err(trouble) => rest(trouble, tried, &self.again, &self.within).await?,
                }
                tried += 1;
            };
            self.said.status = Some(200);
            self.answer = Some(answer);
        }
        let piece = match &mut self.answer {
            Some(answer) if !self.reader.is_over() => answer.next().await?,
            _ => None,
        };
        match piece {
            Some(piece) => Ok(Some(self.reader.push(&piece))),
            None => {
                self.said.why = self.reader.end().why;
                Ok(None)
            }
        }
    }

    /// There are things a service or a program may not know yet, and is asked without
    /// then.
    async fn begin(&mut self) -> Result<Answer, Trouble> {
        let learnt = Arc::clone(&self.learnt);
        let known = || learnt.lock().unwrap_or_else(PoisonError::into_inner);
        let before = *known();
        let mut now = before;
        loop {
            if let Some(may_go) = self.may_go
                && !may_go().await
            {
                return Err(Trouble::of(Why::Stopped));
            }
            let sent = question_for(self.target.kind, &self.asked, now);
            let wire = self.target.connect(&self.within).await?;
            // Whoever gives up from here on has asked it.
            self.said.asked = true;
            let answer = send_on(wire, &self.target, &sent, &self.within).await;
            self.said.asked = match &answer {
                Ok(answer) => answer.status == 200,
                Err(trouble) => trouble.sent,
            };
            let answer = answer?;
            if answer.status == 200 {
                let mut known = known();
                known.thinks |= now.thinks;
                known.plain |= now.plain;
                known.alone |= now.alone;
                return Ok(answer);
            }
            let trouble = answer.trouble(self.target.kind, self.long).await;
            let is_own = self.target.kind == Kind::Own;
            let is_new = (trouble.status == Some(400) || (is_own && trouble.status == Some(422)))
                && (trouble.why == Why::Wrong || (trouble.why == Why::Long && self.long));
            if is_new && self.target.kind == Kind::Claude && !now.alone && can_take_over(&self.asked.model) {
                now.alone = true;
            } else if is_new && is_own && !now.thinks {
                now.thinks = true;
            } else if is_new && is_own && !now.plain && self.asked.schema.is_some() {
                // It does not say which of the two it was, and the other one is worth keeping.
                now = Learnt { plain: true, ..before };
            } else {
                return Err(trouble);
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::ask::SCHEMA;
    use super::super::kinds::{Part, list_for};
    use super::*;
    use crate::common::address::looked_up;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::mpsc;

    /// What a made-up service does on a connection, once it has read the request.
    #[derive(Debug, Clone)]
    pub enum Does {
        Says(String),
        /// Nothing more, until whoever asked hangs up.
        Waits,
        HangsUp,
    }
    use Does::{HangsUp, Says, Waits};

    pub struct Fake {
        pub port: u16,
        /// Each request as it came.
        pub asked: Arc<Mutex<Vec<String>>>,
        /// Each time somebody hung up while it waited.
        pub left: mpsc::UnboundedReceiver<()>,
        _task: AbortOnDropHandle<()>,
    }

    impl Fake {
        pub fn count(&self) -> usize {
            self.asked.lock().unwrap().len()
        }
    }

    /// Does one of these on each connection, and the last on every further one.
    async fn fake(each: Vec<Vec<Does>>) -> Fake {
        let at = AtomicUsize::new(0);
        fake_by(move |_| each[at.fetch_add(1, Ordering::Relaxed).min(each.len() - 1)].clone()).await
    }

    /// Does on each connection what `does` makes of the request there.
    pub async fn fake_by(does: impl Fn(&str) -> Vec<Does> + Send + Sync + 'static) -> Fake {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (gone, left) = mpsc::unbounded_channel();
        let (requests, does) = (Arc::clone(&asked), Arc::new(does));
        let task = tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (requests, gone, does) = (Arc::clone(&requests), gone.clone(), Arc::clone(&does));
                tokio::spawn(async move {
                    let request = request_of(&mut stream).await;
                    let does = does(&request);
                    requests.lock().unwrap().push(request);
                    for one in does {
                        match one {
                            // Whoever hung up needs no more.
                            Says(text) => drop(stream.write_all(text.as_bytes()).await),
                            HangsUp => return,
                            Waits => {
                                let _ = stream.read(&mut [0; 1]).await;
                                let _ = gone.send(());
                                return;
                            }
                        }
                    }
                });
            }
        });
        Fake { port, asked, left, _task: AbortOnDropHandle::new(task) }
    }

    async fn request_of(stream: &mut TcpStream) -> String {
        let mut all = Vec::new();
        loop {
            let mut some = [0; 4096];
            let read = stream.read(&mut some).await.unwrap_or(0);
            all.extend_from_slice(&some[..read]);
            let text = String::from_utf8_lossy(&all).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                if read == 0 {
                    return text;
                }
                continue;
            };
            let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")).unwrap_or("0");
            if read == 0 || body.len() >= length.parse().unwrap() {
                return text;
            }
        }
    }

    pub fn head(status: u16) -> Does {
        Says(format!("HTTP/1.1 {status} x\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n"))
    }

    pub fn piece(text: &str) -> Does {
        Says(format!("{:x}\r\n{text}\r\n", text.len()))
    }

    pub fn last() -> Does {
        piece("")
    }

    /// A piece of an answer of a program at home.
    pub fn says(text: &str) -> Does {
        piece(&format!("data: {}\n\n", json!({ "choices": [{ "delta": { "content": text } }] })))
    }

    pub fn done() -> [Does; 2] {
        [piece("data: [DONE]\n\n"), last()]
    }

    pub fn whole(status: u16, headers: &str, body: &str) -> Vec<Does> {
        vec![Says(format!("HTTP/1.1 {status} x\r\n{headers}content-length: {}\r\n\r\n{body}", body.len()))]
    }

    pub fn answers(text: &str) -> Vec<Does> {
        [vec![head(200), says(text)], done().to_vec()].concat()
    }

    fn own(port: u16) -> Target {
        let address = Address { secure: false, host: "127.0.0.1".into(), port };
        Target::own(address, vec![[127, 0, 0, 1].into()])
    }

    const SOON: [Duration; 2] = [Duration::from_millis(1); 2];

    fn within(times: Times) -> Within {
        Within::new(times, CancellationToken::new())
    }

    fn question(kind: Kind) -> Asked {
        let model = if kind == Kind::Claude { "claude-opus-5-6" } else { "m" };
        Asked {
            key: Some("test-key-not-real".into()),
            model: model.into(),
            parts: vec![Part::Text("Question: x".into())],
            schema: Some(SCHEMA.into()),
            most: 100,
            ..Asked::default()
        }
    }

    fn talk<'a>(target: Target, within: Within) -> Conversation<'a> {
        let asked = question(target.kind);
        Conversation::new(target, asked, within, &SOON, Arc::default(), false)
    }

    async fn heard(mut conversation: Conversation<'_>) -> Said {
        while conversation.next().await.is_some() {}
        conversation.end()
    }

    #[tokio::test]
    async fn the_question_was_asked_also_when_nobody_waited_for_the_answer() {
        let mut fake_one = fake(vec![vec![Waits]]).await;
        let short = Times { first: Duration::from_millis(60), ..OWN };
        let said = heard(talk(own(fake_one.port), within(short))).await;
        assert_eq!((said.why, said.asked, said.status), (Some(Why::Slow), true, None));
        fake_one.left.recv().await.unwrap();

        let stopped = within(OWN);
        let running = heard(talk(own(fake_one.port), stopped.clone()));
        let stops = async {
            while fake_one.count() < 2 {
                tokio::task::yield_now().await;
            }
            stopped.signal.cancel();
        };
        let (said, ()) = tokio::join!(running, stops);
        assert_eq!((said.why, said.asked, said.status), (Some(Why::Stopped), true, None));

        // Whoever falls over meanwhile has asked too, and nobody was asked where nobody is.
        let mut dropped = talk(own(fake_one.port), within(OWN));
        tokio::select! {
            _ = dropped.next() => panic!("it never answers"),
            () = async { while fake_one.count() < 3 { tokio::task::yield_now().await } } => {}
        }
        assert!(dropped.end().asked);
        assert!(!heard(talk(own(nobody().await), within(OWN))).await.asked);
    }

    #[tokio::test]
    async fn it_is_found_out_before_each_time_whether_it_may_still_be_sent() {
        for first in [whole(503, "", ""), whole(400, "", "")] {
            let fake = fake(vec![first, answers("yes")]).await;
            let tries = AtomicUsize::new(0);
            let may_go = || -> Later<'_, bool> { Box::pin(async { tries.fetch_add(1, Ordering::Relaxed) == 0 }) };
            let mut talk = talk(own(fake.port), within(OWN));
            talk.may_go = Some(&may_go);
            let said = heard(talk).await;
            assert_eq!((said.why, said.asked), (Some(Why::Stopped), false));
            assert_eq!(fake.count(), 1);
        }
    }

    /// A port where nobody listens.
    async fn nobody() -> u16 {
        TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port()
    }

    fn a(kind: Kind, port: u16) -> Target {
        Target::service(kind, Some(port)).unwrap_or_else(|| own(port))
    }

    #[tokio::test]
    async fn what_happens_to_a_connection_is_one_word() {
        let short = Duration::from_millis(60);
        let cases: Value =
            serde_json::from_str(include_str!("../../../../server/testing/fixtures/model-errors.json")).unwrap();
        for case in cases["lines"].as_array().unwrap() {
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let sent = list_for(kind, None);
            let gives = |trouble: Trouble| json!({ "why": trouble.why, "again": trouble.again });
            let mut times = LIST;
            let does = match case["happens"].as_str().unwrap() {
                "refused" => {
                    let trouble = send(&a(kind, nobody().await), &sent, &within(times)).await.err().unwrap();
                    assert_eq!(gives(trouble), case["gives"], "{}", case["about"]);
                    continue;
                }
                "no-name" => {
                    let mut target = a(kind, 1);
                    target.address.host = "nobody.invalid".into();
                    if kind == Kind::Own {
                        let ips = looked_up("nobody.invalid").await;
                        target.ips = Some(ips.into_iter().map(|(ip, _)| ip).collect());
                    }
                    let trouble = send(&target, &sent, &within(times)).await.err().unwrap();
                    assert_eq!(gives(trouble), case["gives"], "{}", case["about"]);
                    continue;
                }
                "broken" => vec![HangsUp],
                "broken-later" => vec![head(200), says("x"), HangsUp],
                "slow-connect" => {
                    times.connect = Duration::ZERO;
                    vec![Waits]
                }
                "slow-first" => {
                    times.first = short;
                    vec![head(200), Waits]
                }
                "slow-later" => {
                    times.silence = short;
                    vec![head(200), says("x"), Waits]
                }
                "slow-whole" => {
                    times.whole = short;
                    vec![Waits]
                }
                other => panic!("{other}"),
            };
            let fake = fake(vec![does]).await;
            let mut last = send(&a(kind, fake.port), &sent, &within(times)).await;
            let trouble = loop {
                match last {
                    Err(trouble) => break trouble,
                    Ok(mut answer) => match answer.next().await {
                        Err(trouble) => break trouble,
                        Ok(piece) => {
                            assert!(piece.is_some(), "{}", case["about"]);
                            last = Ok(answer);
                        }
                    },
                }
            };
            assert_eq!(gives(trouble), case["gives"], "{}", case["about"]);
        }
    }

    #[tokio::test]
    async fn what_may_pass_is_tried_again_and_nothing_else() {
        let busy = || whole(529, "", "");
        let fake_one = fake(vec![busy(), whole(503, "", ""), answers("yes")]).await;
        let said = heard(talk(own(fake_one.port), within(OWN))).await;
        assert_eq!((said.why, said.text.as_str(), said.status), (None, "yes", Some(200)));
        assert_eq!(fake_one.count(), 3);

        let fake_two = fake(vec![busy()]).await;
        let said = heard(talk(own(fake_two.port), within(OWN))).await;
        assert_eq!((said.why, said.asked, said.status), (Some(Why::Busy), false, Some(529)));
        assert_eq!(fake_two.count(), 3);

        let fake_three = fake(vec![whole(401, "", "")]).await;
        assert_eq!(heard(talk(own(fake_three.port), within(OWN))).await.why, Some(Why::Key));
        assert_eq!(fake_three.count(), 1);

        // It breaks before anything came, and after.
        let fake_four = fake(vec![vec![HangsUp]]).await;
        assert_eq!(heard(talk(own(fake_four.port), within(OWN))).await.why, Some(Why::Away));
        assert_eq!(fake_four.count(), 3);
        let fake_five = fake(vec![vec![head(200), says("a"), HangsUp]]).await;
        let said = heard(talk(own(fake_five.port), within(OWN))).await;
        assert_eq!((said.why, said.asked, said.text.as_str()), (Some(Why::Broken), true, "a"));
        assert_eq!(fake_five.count(), 1);
    }

    #[tokio::test]
    async fn somebody_waits_as_long_as_they_are_told() {
        let busy = |after: &str| whole(429, &format!("retry-after: {after}\r\n"), "");
        let fake_one = fake(vec![busy("0"), answers("yes")]).await;
        let slow = [Duration::from_secs(60); 2];
        let asked = question(Kind::Own);
        let one = Conversation::new(own(fake_one.port), asked, within(OWN), &slow, Arc::default(), false);
        assert_eq!(heard(one).await.why, None);
        // Too long, and longer than there is time for the whole.
        for (after, whole) in [("21", 900), ("20", 5)] {
            let fake = fake(vec![busy(after)]).await;
            let times = Times { whole: Duration::from_secs(whole), ..OWN };
            assert_eq!(heard(talk(own(fake.port), within(times))).await.why, Some(Why::Busy));
            assert_eq!(fake.count(), 1);
        }
    }

    #[tokio::test]
    async fn what_a_program_does_not_know_is_left_out_and_remembered() {
        let wrong = || whole(400, "", "");
        let thinks = Learnt { thinks: true, ..Learnt::default() };
        let plain = Learnt { plain: true, ..Learnt::default() };
        for (status, tries, known) in
            [(400, 1, thinks), (400, 2, plain), (422, 1, thinks), (422, 3, Learnt { thinks: true, ..plain })]
        {
            let learnt: Arc<Mutex<Learnt>> = Arc::default();
            let mut does = vec![whole(status, "", ""); tries];
            does.push(answers("yes"));
            let one = fake(does).await;
            for asked in [tries + 1, tries + 2] {
                let asked_one = question(Kind::Own);
                let talk = Conversation::new(own(one.port), asked_one, within(OWN), &SOON, Arc::clone(&learnt), false);
                assert_eq!(heard(talk).await.why, None);
                assert_eq!(one.count(), asked);
            }
            assert_eq!(*learnt.lock().unwrap(), known);
            let bodies = one.asked.lock().unwrap().clone();
            let first = &bodies[0];
            assert!(first.contains("\"reasoning_effort\":\"none\"") && first.contains("response_format"), "{first}");
            // Only what it does not know is left out.
            for body in &bodies[tries..] {
                let has = (body.contains("reasoning_effort"), body.contains("response_format"));
                assert_eq!(has, (!known.thinks, !known.plain), "{body}");
            }
        }

        // Nothing is learnt from a request that is wrong either way.
        let two = fake(vec![wrong()]).await;
        let learnt: Arc<Mutex<Learnt>> = Arc::default();
        let asked = question(Kind::Own);
        let two_long = Conversation::new(own(two.port), asked, within(OWN), &SOON, Arc::clone(&learnt), true);
        assert_eq!(heard(two_long).await.why, Some(Why::Long));
        assert_eq!((two.count(), *learnt.lock().unwrap()), (4, Learnt::default()));

        let three = fake(vec![wrong()]).await;
        let said = heard(talk(a(Kind::Claude, three.port), within(OUTSIDE))).await;
        assert_eq!(said.why, Some(Why::Wrong));
        let bodies = three.asked.lock().unwrap().clone();
        assert_eq!(bodies.iter().map(|body| body.contains("fallbacks")).collect::<Vec<_>>(), [true, false]);
        assert!(bodies[0].starts_with("POST /claude/v1/messages HTTP/1.1\r\n"), "{}", bodies[0]);
    }

    #[tokio::test]
    async fn it_hangs_up_the_moment_it_is_told_to() {
        let mut one = fake(vec![vec![head(200), says("some"), Waits]]).await;
        let within_one = within(OWN);
        let mut talk_one = talk(own(one.port), within_one.clone());
        assert_eq!(talk_one.next().await, Some(vec![Heard::Text("some".into())]));
        within_one.signal.cancel();
        assert_eq!(talk_one.next().await, None);
        assert_eq!(talk_one.end().why, Some(Why::Stopped));
        one.left.recv().await.unwrap();

        // Also when nobody listens to it any more.
        let mut two = fake(vec![vec![Waits]]).await;
        let mut talk_two = talk(own(two.port), within(OWN));
        tokio::select! {
            _ = talk_two.next() => panic!("it said nothing"),
            () = async { while two.count() == 0 { tokio::task::yield_now().await } } => {}
        }
        drop(talk_two);
        two.left.recv().await.unwrap();

        // And while it waits to ask again.
        let three = fake(vec![whole(503, "", "")]).await;
        let within_three = within(OWN);
        let slow = [Duration::from_secs(60)];
        let asked = question(Kind::Own);
        let mut talk = Conversation::new(own(three.port), asked, within_three.clone(), &slow, Arc::default(), false);
        let stop = async {
            while three.count() == 0 {
                tokio::task::yield_now().await;
            }
            within_three.signal.cancel();
        };
        assert_eq!(tokio::join!(talk.next(), stop).0, None);
        assert_eq!(talk.end().why, Some(Why::Stopped));
    }

    #[tokio::test]
    async fn it_goes_to_the_numbers_it_is_given_and_to_none_of_a_name() {
        let one = fake(vec![whole(200, "", "{\"data\":[]}")]).await;
        let address = Address { secure: false, host: "nobody.invalid".into(), port: one.port };
        let ips = vec![[127, 0, 0, 2].into(), [127, 0, 0, 1].into()];
        let sent = list_for(Kind::Own, Some("k"));
        let (said, ip) = ask_once(&Target::own(address.clone(), ips), &sent, &within(LIST)).await.unwrap();
        assert_eq!((said, ip), (json!({ "data": [] }), [127, 0, 0, 1].into()));
        let request = one.asked.lock().unwrap()[0].clone();
        assert!(request.contains(&format!("host: nobody.invalid:{}\r\n", one.port)), "{request}");
        assert!(request.contains("authorization: Bearer k\r\n") && !request.contains("content-length"), "{request}");
        let nowhere = ask_once(&Target::own(address, Vec::new()), &sent, &within(LIST)).await.unwrap_err();
        assert_eq!((nowhere.why, nowhere.again), (Why::Away, false));
    }

    #[tokio::test]
    async fn nobody_is_followed_elsewhere_and_a_page_is_no_list() {
        let sent = list_for(Kind::Own, None);
        let one = fake(vec![whole(307, "location: /api/tags\r\n", "")]).await;
        let trouble = ask_once(&own(one.port), &sent, &within(LIST)).await.unwrap_err();
        assert_eq!((trouble.why, trouble.again, trouble.status), (Why::Away, false, Some(307)));
        assert_eq!(one.count(), 1);
        let two = fake(vec![whole(200, "", "<html></html>")]).await;
        let trouble = ask_once(&own(two.port), &sent, &within(LIST)).await.unwrap_err();
        assert_eq!((trouble.why, trouble.status), (Why::Broken, Some(200)));
    }

    #[tokio::test]
    async fn the_first_to_take_the_connection_is_talked_to() {
        let one = fake(vec![whole(200, "", "{}")]).await;
        let at = |ip: [u8; 4], port| SocketAddr::from((ip, port));
        // Nobody answers at the first: that number is kept for examples.
        let found = vec![at([192, 0, 2, 1], 9), at([127, 0, 0, 1], one.port)];
        assert_eq!(first_of(found).await.unwrap().peer_addr().unwrap().port(), one.port);
        assert!(first_of(Vec::new()).await.is_err());
        assert!(first_of(vec![at([127, 0, 0, 1], nobody().await)]).await.is_err());
    }

    #[tokio::test]
    async fn the_certificates_of_this_system_are_there() {
        let (one, two) = (tls().await.unwrap(), tls().await.unwrap());
        assert!(Arc::ptr_eq(&one, &two));
        assert_eq!(one.alpn_protocols, [b"http/1.1"]);
        for kind in [Kind::Claude, Kind::Openai, Kind::Gemini] {
            let target = Target::service(kind, None).unwrap();
            assert!(target.address.secure && target.address.port == 443 && target.base.is_empty());
        }
    }
}
