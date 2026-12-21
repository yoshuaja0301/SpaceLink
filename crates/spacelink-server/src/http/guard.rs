//! Request heads read the way Node's parser reads them, before hyper sees them
//! (http.md §1.1).
//!
//! hyper parses with httparse, which accepts what Node's llhttp refuses: any
//! method name, lines ending in a bare LF, a body framed by both
//! `content-length` and `transfer-encoding`, two `content-length` headers,
//! bytes above 0x7E in the target, a CONNECT. A server is the place to be
//! strict about those, because a proxy in front that reads the same bytes
//! differently is how requests get smuggled past it. The reverse also holds:
//! llhttp takes a run of spaces in the request line, `"`, `<`, `>` and a
//! backtick in the target, and the versions 0.9 and 2.0, which httparse refuses.
//!
//! So each connection's bytes pass through [`Guarded`], which holds a head
//! until it is complete, judges it, and hands hyper either the head (rewritten
//! where llhttp is the more lenient) or nothing. Past a head it follows the
//! body's framing, so that it knows where the next head starts. A refused head
//! is answered with Node's own bytes once hyper has finished what came before.

use std::collections::VecDeque;
use std::io;
use std::pin::Pin;
use std::sync::Mutex;
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::Notify;

use super::MAX_HEADER_BYTES;

/// llhttp's methods for HTTP (Node's `http.METHODS`). Anything else is a 400.
const METHODS: &[&str] = &[
    "ACL",
    "BIND",
    "CHECKOUT",
    "CONNECT",
    "COPY",
    "DELETE",
    "GET",
    "HEAD",
    "LINK",
    "LOCK",
    "M-SEARCH",
    "MERGE",
    "MKACTIVITY",
    "MKCALENDAR",
    "MKCOL",
    "MOVE",
    "NOTIFY",
    "OPTIONS",
    "PATCH",
    "POST",
    "PROPFIND",
    "PROPPATCH",
    "PURGE",
    "PUT",
    "QUERY",
    "REBIND",
    "REPORT",
    "SEARCH",
    "SOURCE",
    "SUBSCRIBE",
    "TRACE",
    "UNBIND",
    "UNLINK",
    "UNLOCK",
    "UNSUBSCRIBE",
];

/// Node's answer to a head its parser refuses, byte for byte.
pub(super) const BAD_REQUEST: &[u8] = b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";

/// How the connection should end once hyper is done.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Verdict {
    /// Write [`BAD_REQUEST`] and close.
    BadRequest,
    /// Close without a word: Node's answer to CONNECT when nothing listens for it.
    HangUp,
}

/// What the guard tells the connection about the bytes it has seen.
#[derive(Default)]
pub(super) struct Report {
    verdict: Mutex<Option<Verdict>>,
    /// Fires once, when a verdict is given and hyper has every byte before it.
    pub(super) refused: Notify,
    /// One entry per head handed to hyper, in order: whether the client spoke
    /// a version llhttp treats as HTTP/1.0 (1.0, 0.9, 2.0). hyper is told 1.1
    /// for those, so that its answer starts `HTTP/1.1` as Node's does, and the
    /// service closes the connection after the response, as Node does.
    legacy: Mutex<VecDeque<bool>>,
}

impl Report {
    pub(super) fn verdict(&self) -> Option<Verdict> {
        *self.verdict.lock().unwrap_or_else(|poison| poison.into_inner())
    }

    /// Whether the request hyper has just parsed came in as a legacy version.
    pub(super) fn next_is_legacy(&self) -> bool {
        self.legacy.lock().unwrap_or_else(|poison| poison.into_inner()).pop_front().unwrap_or(false)
    }
}

/// Where the guard is in the byte stream.
enum Mode {
    /// Collecting a head.
    Head,
    /// Inside a body of known length: this many bytes are still to come.
    Fixed(u64),
    /// Inside a chunked body.
    Chunked(Chunk),
    /// Everything goes to hyper as it is: a head too large to hold came
    /// before, which hyper refuses with 431, so nothing after it is a request.
    Through,
    /// A verdict was given; hyper is sent nothing more.
    Stopped,
}

/// The chunked framing, one state per place a byte can land.
#[derive(Clone, Copy)]
enum Chunk {
    Size { digits: u32, size: u64 },
    Extension { size: u64 },
    SizeLf { size: u64 },
    Data(u64),
    DataCr,
    DataLf,
    TrailerStart,
    TrailerLine,
    TrailerLf,
    FinalLf,
}

/// A connection's stream with the guard in front of its reads. Writes pass
/// straight through.
pub(super) struct Guarded<S> {
    pub(super) inner: S,
    report: std::sync::Arc<Report>,
    mode: Mode,
    head: Vec<u8>,
    input: Vec<u8>,
    taken: usize,
    output: Vec<u8>,
    given: usize,
    pending: Option<Verdict>,
    broken: bool,
    ended: bool,
}

impl<S> Guarded<S> {
    pub(super) fn new(inner: S, report: std::sync::Arc<Report>) -> Self {
        Guarded {
            inner,
            report,
            mode: Mode::Head,
            head: Vec::new(),
            input: Vec::new(),
            taken: 0,
            output: Vec::new(),
            given: 0,
            pending: None,
            broken: false,
            ended: false,
        }
    }

    /// Looks at every byte read and not yet looked at, until they run out or
    /// a verdict is given.
    fn process(&mut self) {
        while self.taken < self.input.len() && self.pending.is_none() && !self.broken {
            let rest = &self.input[self.taken..];
            match &mut self.mode {
                Mode::Stopped => return,
                Mode::Through => {
                    self.output.extend_from_slice(rest);
                    self.taken = self.input.len();
                }
                Mode::Fixed(remaining) => {
                    let count = rest.len().min(usize::try_from(*remaining).unwrap_or(usize::MAX));
                    self.output.extend_from_slice(&rest[..count]);
                    self.taken += count;
                    *remaining -= count as u64;
                    if *remaining == 0 {
                        self.mode = Mode::Head;
                    }
                }
                Mode::Chunked(Chunk::Data(remaining)) => {
                    let count = rest.len().min(usize::try_from(*remaining).unwrap_or(usize::MAX));
                    self.output.extend_from_slice(&rest[..count]);
                    self.taken += count;
                    *remaining -= count as u64;
                    if *remaining == 0 {
                        self.mode = Mode::Chunked(Chunk::DataCr);
                    }
                }
                Mode::Chunked(state) => {
                    let byte = rest[0];
                    self.taken += 1;
                    match next_chunk_state(*state, byte) {
                        Some(Some(next)) => {
                            *state = next;
                            self.output.push(byte);
                        }
                        Some(None) => {
                            self.output.push(byte);
                            self.mode = Mode::Head;
                        }
                        None => {
                            // hyper is in the middle of this body, so it is
                            // told the stream broke (the route's read fails and
                            // the connection ends), and Node's 400 follows.
                            self.broken = true;
                            *self.report.verdict.lock().unwrap_or_else(|poison| poison.into_inner()) =
                                Some(Verdict::BadRequest);
                        }
                    }
                }
                Mode::Head => {
                    let byte = rest[0];
                    self.taken += 1;
                    self.head_byte(byte);
                }
            }
        }
    }

    fn head_byte(&mut self, byte: u8) {
        // Empty lines before a request are skipped, as llhttp skips them.
        if self.head.is_empty() && (byte == b'\r' || byte == b'\n') {
            return;
        }
        let previous = self.head.last().copied();
        if (previous == Some(b'\r') && byte != b'\n') || (byte == b'\n' && previous != Some(b'\r')) {
            self.pending = Some(Verdict::BadRequest);
            return;
        }
        self.head.push(byte);
        if self.head.ends_with(b"\r\n\r\n") {
            let head = std::mem::take(&mut self.head);
            self.judge(&head);
        } else if self.head.len() > MAX_HEADER_BYTES {
            // hyper answers 431 for it, as Node does.
            self.output.append(&mut self.head);
            self.mode = Mode::Through;
        }
    }

    fn judge(&mut self, head: &[u8]) {
        match inspect(head) {
            Judged::Refuse => self.pending = Some(Verdict::BadRequest),
            Judged::HangUp => self.pending = Some(Verdict::HangUp),
            Judged::Pass { head, legacy, body } => {
                self.report.legacy.lock().unwrap_or_else(|poison| poison.into_inner()).push_back(legacy);
                self.output.extend_from_slice(&head);
                self.mode = match body {
                    Body::None | Body::Fixed(0) => Mode::Head,
                    Body::Fixed(length) => Mode::Fixed(length),
                    Body::Chunked => Mode::Chunked(Chunk::Size { digits: 0, size: 0 }),
                };
            }
        }
    }
}

/// The next chunked state after `byte`: `Some(None)` when the body is complete,
/// `None` when the byte breaks the framing.
fn next_chunk_state(state: Chunk, byte: u8) -> Option<Option<Chunk>> {
    let next = match (state, byte) {
        (Chunk::Size { digits, size }, _) if byte.is_ascii_hexdigit() => {
            let digit = u64::from((byte as char).to_digit(16)?);
            Chunk::Size { digits: digits + 1, size: size.checked_mul(16)?.checked_add(digit)? }
        }
        (Chunk::Size { digits, size }, b';' | b' ' | b'\t') if digits > 0 => Chunk::Extension { size },
        (Chunk::Size { digits, size }, b'\r') if digits > 0 => Chunk::SizeLf { size },
        (Chunk::Extension { size }, b'\r') => Chunk::SizeLf { size },
        (Chunk::Extension { .. }, b'\n') => return None,
        (Chunk::Extension { size }, _) => Chunk::Extension { size },
        (Chunk::SizeLf { size: 0 }, b'\n') => Chunk::TrailerStart,
        (Chunk::SizeLf { size }, b'\n') => Chunk::Data(size),
        (Chunk::DataCr, b'\r') => Chunk::DataLf,
        (Chunk::DataLf, b'\n') => Chunk::Size { digits: 0, size: 0 },
        (Chunk::TrailerStart, b'\r') => Chunk::FinalLf,
        (Chunk::TrailerStart | Chunk::TrailerLine, b'\n') => return None,
        (Chunk::TrailerLine, b'\r') => Chunk::TrailerLf,
        (Chunk::TrailerStart | Chunk::TrailerLine, _) => Chunk::TrailerLine,
        (Chunk::TrailerLf, b'\n') => Chunk::TrailerStart,
        (Chunk::FinalLf, b'\n') => return Some(None),
        _ => return None,
    };
    Some(Some(next))
}

enum Body {
    None,
    Fixed(u64),
    Chunked,
}

enum Judged {
    /// llhttp refuses it: Node answers 400.
    Refuse,
    /// A CONNECT: Node closes the connection.
    HangUp,
    Pass {
        head: Vec<u8>,
        legacy: bool,
        body: Body,
    },
}

/// Judges one complete head (ending in an empty line, every line ending in CRLF).
fn inspect(head: &[u8]) -> Judged {
    let mut lines = head.split(|&byte| byte == b'\n').map(|line| line.strip_suffix(b"\r").unwrap_or(line));
    let Some(request_line) = lines.next() else { return Judged::Refuse };
    let mut words = request_line.split(|&byte| byte == b' ').filter(|word| !word.is_empty());
    let (Some(method), Some(target), Some(version), None) = (words.next(), words.next(), words.next(), words.next())
    else {
        return Judged::Refuse;
    };
    if request_line.first() == Some(&b' ')
        || request_line.last() == Some(&b' ')
        || !METHODS.iter().any(|known| known.as_bytes() == method)
    {
        return Judged::Refuse;
    }
    let legacy = match version {
        b"HTTP/1.1" => false,
        b"HTTP/1.0" | b"HTTP/0.9" | b"HTTP/2.0" => true,
        _ => return Judged::Refuse,
    };
    if !target.iter().all(|&byte| (0x21..=0x7e).contains(&byte)) {
        return Judged::Refuse;
    }

    let mut lengths = Vec::new();
    let mut encodings = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if matches!(line[0], b' ' | b'\t') {
            // A folded line (obs-fold).
            return Judged::Refuse;
        }
        let Some(colon) = line.iter().position(|&byte| byte == b':') else { return Judged::Refuse };
        let (name, value) = (&line[..colon], trim_whitespace(&line[colon + 1..]));
        if name.is_empty() || !name.iter().all(|&byte| is_token_byte(byte)) {
            return Judged::Refuse;
        }
        if name.eq_ignore_ascii_case(b"content-length") {
            lengths.push(value);
        } else if name.eq_ignore_ascii_case(b"transfer-encoding") {
            encodings.push(value);
        }
    }
    let body = if !encodings.is_empty() {
        if !lengths.is_empty() {
            return Judged::Refuse;
        }
        let last = encodings.last().and_then(|value| value.split(|&byte| byte == b',').next_back());
        match last.map(trim_whitespace) {
            Some(coding) if coding.eq_ignore_ascii_case(b"chunked") => Body::Chunked,
            _ => return Judged::Refuse,
        }
    } else {
        match lengths.as_slice() {
            [] => Body::None,
            [value] => match parse_length(value) {
                Some(length) => Body::Fixed(length),
                None => return Judged::Refuse,
            },
            _ => return Judged::Refuse,
        }
    };
    if method == b"CONNECT" {
        return Judged::HangUp;
    }

    // The request line as hyper accepts it: single spaces, `"`, `<`, `>` and
    // the backtick percent-encoded (the WHATWG parse that every route goes through
    // encodes them the same way), and 1.1 for every version.
    let mut rewritten = Vec::with_capacity(head.len() + 8);
    rewritten.extend_from_slice(method);
    rewritten.push(b' ');
    for &byte in target {
        match byte {
            b'"' => rewritten.extend_from_slice(b"%22"),
            b'<' => rewritten.extend_from_slice(b"%3C"),
            b'>' => rewritten.extend_from_slice(b"%3E"),
            b'`' => rewritten.extend_from_slice(b"%60"),
            _ => rewritten.push(byte),
        }
    }
    rewritten.extend_from_slice(b" HTTP/1.1");
    rewritten.extend_from_slice(&head[request_line.len()..]);
    Judged::Pass { head: rewritten, legacy, body }
}

fn trim_whitespace(mut bytes: &[u8]) -> &[u8] {
    while let [b' ' | b'\t', rest @ ..] = bytes {
        bytes = rest;
    }
    while let [rest @ .., b' ' | b'\t'] = bytes {
        bytes = rest;
    }
    bytes
}

fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

fn parse_length(value: &[u8]) -> Option<u64> {
    if value.is_empty() || !value.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(value).ok()?.parse().ok()
}

impl<S: AsyncRead + Unpin> AsyncRead for Guarded<S> {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        loop {
            if this.given < this.output.len() {
                let count = buf.remaining().min(this.output.len() - this.given);
                buf.put_slice(&this.output[this.given..this.given + count]);
                this.given += count;
                if this.given == this.output.len() {
                    this.output.clear();
                    this.given = 0;
                }
                return Poll::Ready(Ok(()));
            }
            if this.broken {
                return Poll::Ready(Err(io::Error::new(io::ErrorKind::InvalidData, "malformed chunked body")));
            }
            if let Some(verdict) = this.pending.take() {
                // Only now, with everything before the refused head in hyper's
                // hands, may the connection start to wind down.
                this.mode = Mode::Stopped;
                *this.report.verdict.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(verdict);
                this.report.refused.notify_one();
            }
            if matches!(this.mode, Mode::Stopped) {
                return Poll::Pending;
            }
            if this.taken < this.input.len() {
                this.process();
                continue;
            }
            if this.ended {
                // A head cut short by the end of the stream goes to hyper,
                // which says what it says about it.
                if !this.head.is_empty() {
                    this.output.append(&mut this.head);
                    continue;
                }
                return Poll::Ready(Ok(()));
            }
            this.input.clear();
            this.taken = 0;
            let mut chunk = [0u8; 16 * 1024];
            let mut read = ReadBuf::new(&mut chunk);
            match Pin::new(&mut this.inner).poll_read(cx, &mut read) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Err(error)) => return Poll::Ready(Err(error)),
                Poll::Ready(Ok(())) if read.filled().is_empty() => this.ended = true,
                Poll::Ready(Ok(())) => this.input.extend_from_slice(read.filled()),
            }
        }
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Guarded<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, data)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::AsyncReadExt;

    /// What hyper would be handed for `input`, and the verdict.
    async fn through(input: &[u8]) -> (Vec<u8>, Option<Verdict>, Vec<bool>) {
        let report = Arc::new(Report::default());
        let mut guarded = Guarded::new(input, Arc::clone(&report));
        let mut seen = Vec::new();
        let mut buffer = [0u8; 64];
        loop {
            let read = tokio::time::timeout(std::time::Duration::from_millis(50), guarded.read(&mut buffer)).await;
            match read {
                Ok(Ok(0)) | Ok(Err(_)) | Err(_) => break,
                Ok(Ok(count)) => seen.extend_from_slice(&buffer[..count]),
            }
        }
        let legacy = report.legacy.lock().unwrap().iter().copied().collect();
        (seen, report.verdict(), legacy)
    }

    #[tokio::test]
    async fn refuses_what_llhttp_refuses() {
        for head in [
            &b"FOO / HTTP/1.1\r\nHost: a\r\n\r\n"[..],
            b"get / HTTP/1.1\r\nHost: a\r\n\r\n",
            b"GET / HTTP/1.1\nHost: a\n\n",
            b"GET / HTTP/1.1\r\nHost: a\rX: b\r\n\r\n",
            b"GET / HTTP/1.1\r\nHost: a\r\nX: a\r\n b\r\n\r\n",
            b"GET / HTTP/1.1\r\nHost : a\r\n\r\n",
            b"GET / HTTP/1.2\r\nHost: a\r\n\r\n",
            b"GET / HTTP/1.1 \r\nHost: a\r\n\r\n",
            b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n",
            b"GET /\xc3\xa9 HTTP/1.1\r\nHost: a\r\n\r\n",
            b"POST /x HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
            b"POST /x HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\nContent-Length: 3\r\n\r\nabc",
            b"POST /x HTTP/1.1\r\nHost: a\r\nContent-Length: +3\r\n\r\nabc",
            b"POST /x HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: gzip\r\n\r\n",
            b"GET / HTTP/1.1\r\nHost: a\r\nNoColon\r\n\r\n",
        ] {
            let (seen, verdict, _) = through(head).await;
            assert!(seen.is_empty(), "{:?}", String::from_utf8_lossy(head));
            assert_eq!(verdict, Some(Verdict::BadRequest), "{:?}", String::from_utf8_lossy(head));
        }
        let (seen, verdict, _) = through(b"CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n").await;
        assert!(seen.is_empty());
        assert_eq!(verdict, Some(Verdict::HangUp));
    }

    #[tokio::test]
    async fn takes_what_llhttp_takes_in_the_form_hyper_takes() {
        let (seen, verdict, legacy) = through(b"\r\nGET  /a<b>`c?\"  HTTP/1.0\r\nX-Y: z\r\n\r\n").await;
        assert_eq!(String::from_utf8_lossy(&seen), "GET /a%3Cb%3E%60c?%22 HTTP/1.1\r\nX-Y: z\r\n\r\n");
        assert_eq!((verdict, legacy), (None, vec![true]));
    }

    #[tokio::test]
    async fn follows_bodies_to_the_next_head() {
        // A body that looks like a refused head is a body, and the head after
        // it is judged as a head.
        let input = b"PUT /x HTTP/1.1\r\nContent-Length: 6\r\n\r\nFOO /\nPOST /y HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3;a=b\r\nbad\r\n0\r\nT: v\r\n\r\nget / HTTP/1.1\r\n\r\n";
        let (seen, verdict, legacy) = through(input).await;
        let cut = input.len() - b"get / HTTP/1.1\r\n\r\n".len();
        assert_eq!(seen, &input[..cut]);
        assert_eq!((verdict, legacy), (Some(Verdict::BadRequest), vec![false, false]));
    }

    #[tokio::test]
    async fn a_broken_chunk_breaks_the_stream() {
        let input = b"POST /y HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3\nabc\r\n0\r\n\r\n";
        let (seen, verdict, _) = through(input).await;
        assert_eq!(String::from_utf8_lossy(&seen), "POST /y HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n3");
        assert_eq!(verdict, Some(Verdict::BadRequest));
    }

    #[tokio::test]
    async fn leaves_a_head_too_large_to_hold_to_hyper() {
        let mut input = b"GET / HTTP/1.1\r\nX: ".to_vec();
        input.extend(std::iter::repeat_n(b'a', MAX_HEADER_BYTES));
        input.extend_from_slice(b"\r\n\r\nFOO / HTTP/1.1\r\n\r\n");
        let (seen, verdict, _) = through(&input).await;
        assert_eq!(seen, input);
        assert_eq!(verdict, None);
    }
}
