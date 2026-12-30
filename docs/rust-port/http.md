# HTTP contract

Everything a client can see over the wire. The source of truth is `server/index.mjs` (IX)
at 83798f1. `vaultStore.mjs` (VS), `accounts.mjs` (AC) and `config.mjs` (CF) are cited where
they decide a status, a header or a body. The vault rules behind each file route are in
[vault.md](vault.md), the change feed in [feed.md](feed.md), and the account files and
limiter in [accounts.md](accounts.md).

Notation: a "JSON error" is a `sendJson` response (§2.1) whose body is `{"error":"<message>"}`.
Messages are quoted exactly between ‹ ›, with placeholders as `${…}`. The web client shows
`error` to people verbatim, and the tests match on parts of several messages (§12), so they
are part of the contract. **(f67b534)** marks behaviour that commit introduced or changed.

---

## 1. Transport

| Item | Value | Ref |
|---|---|---|
| Protocol | HTTP/1.1 only, from Node `http`/`https`. No h2, no h2c, no ALPN h2. | IX:1827-1833 |
| TLS | Only when both `--tls-cert` and `--tls-key` are given. Both PEM files are read whole. | IX:1828-1831 |
| Bind | `--host` (default `127.0.0.1`), `--port` (default `4899`; `0` lets the OS pick) | CF:141-142, IX:1835 |
| Keep-alive | On (Node default). Node defaults worth matching: `keepAliveTimeout` 5 s, `headersTimeout` 60 s, `requestTimeout` 300 s (the time to receive the whole request; it does not limit a streamed response), max header size 16 KiB (over it: 431). | Node 22 |
| `Expect: 100-continue` | Node answers `100 Continue` by itself, as soon as it has the head. The port's hyper sends it when the route starts reading the body, so a request refused without reading its body (401, 404, a login or note whose declared length is over the limit) gets its final answer with no `100` before it. RFC 9110 allows both, and a client waiting for `100` stops waiting at the final answer. Any other `Expect` on HTTP/1.1 is answered `417` with no CORS headers and an empty chunked body, before routing, by both. | Node |
| `Host` | Required on HTTP/1.1: a request without it is answered `400` with `connection: close` and an empty chunked body, before routing, by both. | Node |
| `requestTimeout` | The whole request, head and body, must arrive within 300 s of its start (`REQUEST_TIMEOUT_MS`), or the answer is `408` with `connection: close` and the connection closes. Node checks every 30 s, so its 408 comes up to 30 s late; the port's comes on time. Node's 408 is its raw `HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n`; the port's has `content-length: 0` and `date` as well. | Node |
| Headers Node adds | `Date`; `Connection: keep-alive` and `Keep-Alive: timeout=5` on keep-alive responses; `Transfer-Encoding: chunked` on a response with no length. The port should send `Date` and keep-alive. `Keep-Alive: timeout=5` is optional; no client reads it. | Node |
| HEAD | Not special-cased. The router sees method `HEAD`. Routes that match any method (static files, `/api/health`, OPTIONS) send their full headers, including `content-length`, and Node drops the body. API routes that require GET answer HEAD with the 404 JSON error (§6.13). | — |
| Header names | Written lowercase, as below. Case does not matter on the wire. | — |

No exception may escape a request. Every request goes through `handle` (IX:704-712), which
catches everything (§2.3).

### 1.1 Request heads, read as llhttp reads them

hyper parses with httparse, which accepts heads Node's llhttp refuses. A proxy in front that
reads such a head one way while the server reads it another is how a request gets past the
proxy, so the port puts `http/guard.rs` between the socket and hyper. It holds each head until
its empty line, judges it, and follows the body's framing to the next head.

- **Refused with Node's own bytes**, `HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n`,
  then the connection closes: a method that is not in `http.METHODS` (so lower case too); a
  line ending in a bare LF or a CR not followed by LF; a folded header line; a header with no
  colon, or a name with a byte that is not a token byte (a space before the colon); a target
  byte outside 0x21-0x7E; a version other than 1.0, 1.1, 0.9 and 2.0, or a space after it;
  `content-length` together with `transfer-encoding`; two `content-length` headers, even equal;
  a length that is not all digits; a `transfer-encoding` whose last coding is not `chunked`.
- **CONNECT** gets no answer: the connection closes, as Node closes it with no `connect`
  listener.
- **Taken, as llhttp takes them**: runs of spaces in the request line; `"`, `<`, `>` and the
  backtick in the target (handed to hyper percent-encoded, which the WHATWG parse every route
  goes through does to them anyway); HTTP/1.0, 0.9 and 2.0. hyper is told 1.1 for the older
  versions, so the answer starts `HTTP/1.1` as Node's does, and the connection follows Node's
  rule for them: closed after the answer, with `connection: close`, unless the client sent
  `connection: keep-alive`. A response of unknown length (the change stream, the bundle) goes
  to such a client chunked, where Node would end it by closing; no client of this server speaks
  1.0.
- **A refused head after good ones** is answered once hyper has answered what came before it.
  Node parses ahead, so when the refused head arrives in the same packet as a request still
  being answered, Node may send its 400 instead of that answer. Nothing after the refusal is
  answered by either.
- **A chunked body that breaks its framing** (a bare LF after a size, a missing CRLF after the
  data) fails the route's read, and Node's 400 is written before the connection closes.
- **A head over 16 KiB** is left to hyper, which answers 431 with `content-length: 0` and
  `date` where Node's answer is the bare status line and `Connection: close`.

---

## 2. Shared response machinery

### 2.1 `sendJson(response, status, body, headers)` (IX:126-135)

```
HTTP/1.1 <status>
content-type: application/json; charset=utf-8
content-length: <UTF-8 byte length of the payload>
cache-control: no-store
<extra headers, which replace the three above if they share a name>
<CORS headers set earlier, if any (§3)>

<JSON.stringify(body)>      compact, no trailing newline
```

Key order inside bodies is the order this document lists, which is JS insertion order.

### 2.2 Error body shape

Always `{"error": string}`, with one exception: a 409 from a `VaultConflictError` is
`{"error": string, "currentHash": string}`, in that key order (IX:817-819). `currentHash` is a
64-char lowercase hex SHA-256, or `""` when nothing readable is there (rename onto a taken
name, VS:697; a conditional write over a missing or unreadable file, VS:600-602).

### 2.3 Error-to-status mapping

"Deliberate" errors carry a numeric `status` (IX:239-243):

| Error | Status | Origin |
|---|---|---|
| `VaultPathError` | 400 | VS:118-125 |
| `VaultNotFoundError` | 404 | VS:127-134 |
| `VaultConflictError` | 409, plus `currentHash` | VS:154-165 |
| `VaultUnreachableError` | 503 | VS:145-152 |
| A body over its limit (from `readBody`) | 413, plus `connection: close`; the socket is closed only once the client has sent the rest (§2.4) | IX:171-192, IX:149-153 |
| Anything else | 500, with the message replaced by ‹Something went wrong.› | IX:816 |

Where errors are caught. There are three layers, and each logs differently:

1. **`handleApi`, the authenticated API** (IX:803-821).
   - A deliberate error answers its own status and its own message.
   - Anything else answers 500 ‹Something went wrong.›. The real message, which may hold the
     vault's absolute path, goes only to stderr:
     `SpaceLink: ${method} ${url.pathname} failed (${message}).\n` (IX:808). The pathname is
     the normalised one and carries no query string.
   - If the headers were already sent (a stream failed part-way), the server writes
     `SpaceLink: ${method} ${url.pathname} stopped part-way (${message}).\n` and ends the
     response **cleanly** (`response.end()`: the chunked body gets its terminating chunk)
     (IX:809-815). For a non-deliberate error both lines are written.
   - `refuseTooLarge` answers when `error.status === 413`: with `connection: close`, and it ends the
     answer only once the client has sent the rest of the body (§2.4).
2. **`handleAuth`, login and logout** (IX:764-770). *Any* error that escapes answers 500
   ‹Something went wrong.› and logs `SpaceLink: ${method} ${url.pathname} failed (${message}).\n`.
   Deliberate statuses are **not** honoured here. Login answers its own 413 and 400 before
   that point.
3. **`handle`, everything else** (IX:704-712). For example `identify` throwing because the
   accounts file exists but cannot be `stat`ed or parsed (§5.2). It logs
   `SpaceLink: ${method} ${request.url} failed (${message}).\n`. Note that this is the **raw
   request target, with its query string**, unlike layers 1 and 2. Then, if no headers were
   sent: 500 ‹Something went wrong.›. If headers were sent: destroy the socket.

### 2.4 Request bodies (`readBody`, IX:171-192)

- The body is buffered whole, then handed to the route.
- The limit is a strict `>`. A body of exactly the limit is accepted; one byte more is
  refused. The count is of raw received bytes, after transfer decoding.
- **On overflow:** stop reading (pause the stream, but do **not** destroy the socket) and
  reject with status 413 and the route's message. The route answers with that message and
  `connection: close` at once, then throws away what still comes, and only then ends the
  answer (`refuseTooLarge`): a browser looks for an answer once it has sent everything. The unread rest of the body is then never parsed as the
  next request on a keep-alive connection. The 413 must actually reach the client: the
  test "refuses a 33 MiB note and keeps serving" sends 33 MiB on one keep-alive socket,
  expects the 413 JSON, then expects the next request from the same agent to succeed.
  - Port note: closing a TCP socket while unread request bytes sit in the kernel's receive
    buffer makes Linux send RST, which can destroy the answer before the client reads it.
    So after an answer that left a body unread, the 413 and every other, the port shuts down
    the write half and keeps reading and discarding until the client closes, nothing has come
    for 2 s, 120 s have passed or 128 MiB have come (`DRAIN_*` in `http/mod.rs`). While the
    server is stopping that is 2 s in all.
- Limits:
  - `MAX_BODY_BYTES = 32 * 1024 * 1024` = 33 554 432 (IX:70). Message ‹That file is too large
    to sync.› (IX:171). Used by `PUT /api/file` and `POST /api/rename`. Rename turns it into a
    400, see §6.11.
  - `LOGIN_BODY_BYTES = 4 * 1024` = 4096 (IX:72). Message ‹That sign-in request is too large.›
    (IX:1057).
- A body whose declared `content-length` is already over the limit is refused before a byte of
  it is read; Node reads up to the limit and then refuses. Status, body and headers are the
  same; the port answers sooner, and then reads and throws away what the client still sends, as
  above, so the client is not reset before it reads the answer.
- A body-stream error (the client aborted mid-upload) rejects with a non-deliberate error.
  That gives 500 for `PUT` and 400 for login (§6.2 step 2) and rename (§6.11).
- The request `content-type` is never checked. Routes that do not read a body (GET routes,
  DELETE, logout, health, OPTIONS, 404s, and every refusal before the body: 401, 403, 400) ignore
  it, and Node drains it. The port reads up to 64 KiB of it that are there within 100 ms and keeps
  the connection; for more it says `connection: close` and drains as above.
  `server/unread.test.mjs` holds both to it.

---

## 3. CORS (IX:730-740)

CORS headers are applied to **every** request, before anything else (static files, 401s,
404s, 500s included), but **only when the request has an `Origin` header** (any value,
`null` included). The origin is reflected, not checked against a list:

```
access-control-allow-origin: <Origin header value, verbatim>
vary: Origin
access-control-allow-headers: authorization, content-type, if-match, x-spacelink-client, x-spacelink-device, x-spacelink-actor, x-spacelink-actor-name, x-spacelink-session, x-spacelink-undo, x-spacelink-restore, x-spacelink-proposal, x-spacelink-why, x-spacelink-task
access-control-allow-methods: GET, PUT, POST, DELETE, OPTIONS
access-control-expose-headers: etag, x-spacelink-mtime, retry-after
access-control-max-age: 600
```

- No `access-control-allow-credentials`. Auth is bearer-only, never cookies, and reflecting
  any origin is safe only because of that.
- The headers are set on the response object before the route runs, so they appear on
  whatever follows: JSON, static, SSE, 204.
- An axum `CorsLayer` does not behave like this (it answers preflights itself and filters
  origins). Write these six headers by hand in a middleware.

---

## 4. Routing order (IX:718-822). Implement it in exactly this order.

1. **Request target to path** (IX:724-725). If the raw request target starts with `/`, use
   it as it is. Otherwise (absolute form `http://host/x`, asterisk form `*`, empty) use `/`.
   Parse `http://localhost` + path with a **WHATWG URL parser**. Consequences to reproduce:
   - A leading `//` stays part of the path, not an authority. `GET //api/health` has
     pathname `//api/health` and is **not** the API.
   - Dot segments are resolved (`/a/../api/files` becomes `/api/files`; `%2e%2e` and `.%2E`
     count as `..`). `\` is treated as `/` (special scheme). Characters not allowed in a path
     are percent-encoded. An existing `%XX` (`%2F` and `%ZZ` included) stays as it is in
     `pathname`.
   - Route comparison is on this normalised, still percent-encoded pathname, and is
     case-sensitive. `/API/files` is a static path; `/api/%66iles` is a 404.
   - Query parameters are `application/x-www-form-urlencoded`: **`+` is a space**, `%XX` is
     decoded, a malformed `%` sequence is kept literally, invalid UTF-8 becomes U+FFFD, and
     the **first** occurrence of a repeated key wins (`searchParams.get`). In Rust, use the
     `url` crate: `Url::parse("http://localhost" + path)`, then `query_pairs()`.
   - An absolute-form target (`GET http://host/api/files`, as sent to proxies) becomes `/`
     and gets the app shell. Quirk; copy it.
2. **CORS headers** (§3).
3. **OPTIONS**, any path, with or without credentials or `Origin`: `204`, no body, no
   `content-type`, only the CORS headers if `Origin` was present (IX:741-745). Nothing else runs.
4. **A pathname that does not start with `/api/`** goes to the static file server (§7)
   (IX:747-750). `/api` with no trailing slash is static.
5. **`/api/health`**, **any method**, no auth: `200 {"ok":true,"service":"spacelink"}` (IX:754-757).
6. **Auth endpoints**, no credential needed, wrapped in the catch of §2.3(2) (IX:764-770):
   `POST /api/auth/login` (§6.2) and `POST /api/auth/logout` (§6.3). Any other method on these
   paths falls through to step 7. So `GET /api/auth/login` is 401 without a credential and
   404 with one.
7. **Credential** (IX:779-782):
   - If the pathname is exactly `/api/events` **and** the query has a `token` key (present at
     all, even empty or written `?token` with no `=`), the credential is that value, JS-trimmed.
     The `Authorization` header is then ignored completely, even if it is valid.
   - Otherwise the credential is the bearer token from `Authorization` (§5.1). A `?token=` on
     any other path is ignored, so `/api/files?token=<valid>` is 401.
8. **Identify** (§5.2). No match gives `401` ‹A valid access token is required.› (IX:784-788).
   This call is outside handleApi's catch, so a throw lands in §2.3(3).
9. **`GET /api/auth/me`** (§6.4) (IX:790-797).
10. **`handleApi`** (IX:831-1032), in this order, each matching on the exact pathname and method:
    `GET /api/vault`, `GET /api/files`, `GET /api/bundle`, `/api/file` with `GET`, `PUT` or
    `DELETE`, `POST /api/rename`, `GET /api/events`, and the three of
    [history.md](history.md) §8: `GET /api/history`, `GET /api/history/text`,
    `POST /api/history/forget`; then those of [meaning.md](meaning.md) §6: `GET` and
    `POST /api/meaning`, `GET /api/meaning/search`, `GET /api/meaning/related`; then those of
    [models.md](models.md) §5, all below `/api/models`. Otherwise 404 (§6.13).

---

## 5. Authentication

### 5.1 Bearer header (`bearerToken`, IX:246-254)

- Header `authorization`. Node keeps only the **first** if it is repeated.
- The regex is `/^bearer\s+(.*)$/i`: the scheme is case-insensitive, and at least one `\s`
  character must follow it. `\s` is the JS whitespace set (README), so a tab, NBSP, U+FEFF or
  U+2028 counts. `Bearer` alone gives an empty credential. The captured rest is JS-trimmed.
- Node decodes header bytes as **latin1** (one char per byte), so a raw 0xA0 byte is U+00A0
  and is matched and trimmed. A non-ASCII static token sent in a header is UTF-8 bytes read as
  latin1 and never matches; the same token through `?token=` (UTF-8 percent-decoding) does.
- No match, or no header, gives the credential `""`.
- Node strips leading and trailing spaces and tabs from header values before any of this.

### 5.2 `identify(credential)` (IX:683-695)

1. Not a string, or `""`: no caller. An empty static token must never match an absent header.
2. Constant-time compare with the static token (`tokensMatch`, CF:47-58): compare the UTF-8
   bytes; on a length mismatch do a dummy compare and return false. A match gives the caller
   `{kind: "token", context: primary}`. This runs **before** the accounts file is touched, so
   the static token keeps working when the accounts file is unreadable.
3. Load the accounts store (`accountsStore`, IX:622-647):
   - No accounts file configured (`--accounts ""`): an empty store.
   - `stat(file)`. ENOENT gives an empty store. Any other error **throws**
     ‹${accountsFile} could not be read (${code}).› (IX:640), which is a 500 through §2.3(3).
   - The store is cached and re-read only when `mtimeMs` changes. The server's own writes
     reset the cache (`forgetAccounts`, IX:649-651).
   - `loadAccounts` errors (folder, unreadable, bad JSON; accounts.md §3.2) also throw.
4. Session lookup (`accountForSession`, AC:557-570). The id is the lowercase hex SHA-256 of the
   credential's UTF-8 bytes. Find the session with that `id`. Reject if there is none, or if
   `expiresAt <= now` (ms since epoch). Reject unless **exactly one** account has
   `account.id === session.accountId`.
5. A match gives the caller `{kind: "account", account, context: vaultFor(account)}`.
   - `vaultFor` (IX:657-668) keys contexts by `path.resolve(account.vault)`. The primary
     (command-line) folder is registered first, so an account whose folder is the primary
     folder shares its listeners and its watcher.
   - Side effect: the first use of a new folder creates its context and starts watching it.
   - Which context that is can change from one request to the next: the account may be pointed at
     another folder, or the folder itself be replaced (feed.md §2.2).
   - A non-string `vault` makes `resolve()` throw, which is a 500 through §2.3(3).

**Asked again while a request is open.** The answer holds for the moment it was given, and a request
can stay open for minutes. So the same credential is identified again, and the context it leads to
now is compared with the one the request began on:
- for a change (PUT, DELETE, rename), once a body has arrived and before anything is done
  (§6.9 step 3): `401` ‹A valid access token is required.› when it no longer holds, `503` when it
  leads to another context, or when only memory says that it still leads to this one (feed.md §2.2).
  A check that throws is the ordinary 500, and nothing is changed;
- for a bundle, while it is being sent (§6.7 step 5);
- for a change stream, every 5 s (feed.md §5.4).

The static token always passes.

**Who it is, for the history.** The credential says whose folder this is; `X-SpaceLink-Actor` can say that it
is an AI app that came with it, which takes rights away and never gives any (history.md §3).

**A drive that does not answer.** When a folder has to be looked at to tell which context is the
caller's, and its drive has not answered after 15 s, `identify` fails with the `503` of a folder that
is not there (feed.md §2.2, §6.5), whatever the route.

The static token is either `--token` (JS-trimmed; empty is refused, CF:242-257) or the stored
one (accounts.md §2). Session tokens are 32 random bytes as base64url (AC:524), valid 30 days.

---

## 6. API endpoints

Unless stated otherwise, success bodies go through `sendJson` (§2.1) and errors follow §2.3.
`path` below means `searchParams.get('path') ?? ''` (IX:832): decoded per §4 step 1, **not**
normalised. `client` means `String(request.headers['x-spacelink-client'] ?? '')` (IX:833),
which is `""` when the header is absent. Node joins a repeated unknown header with `", "`.

Every route that touches the vault's files (§6.5 to §6.11) first waits until the drive the folder is
on answers, for 15 s at most (feed.md §2.2). If it does not: `503` ‹The folder this vault lives in is
not there. It may have been moved or renamed, or its drive may not be mounted.›, and nothing has been
done. A bundle has not begun by then. `/api/auth/me` and the change stream do not wait for it.

### 6.1 `/api/health` (IX:754-757). Any method, no auth.

`200 {"ok":true,"service":"spacelink"}`. Clients identify a SpaceLink server by
`service === "spacelink"` (src/core/vault/remoteVault.ts:142-143).

### 6.2 `POST /api/auth/login` (IX:1046-1141). No auth.

Steps, in order:

1. **No accounts file configured** (`accountsFile` is falsy): `404` ‹This server has no
   accounts. It is reached with an access token.›. The body is not read (IX:1047-1050).
   - From the command line this happens with `--accounts ""` (cli.md §3). The harness uses
     that for every server without accounts.
   - The client turns any 404 here into "this server does not use accounts"
     (remoteVault.ts:210).
2. **Read the body**, limit 4096 bytes (IX:1057). Over it: `413` ‹That sign-in request is too
   large.› plus `connection: close`. A body-stream error: `400` ‹The request body is not valid
   JSON.› (IX:1058-1068).
3. **Parse.** Decode as UTF-8 (invalid bytes become U+FFFD). An empty body is `{}`. Then
   `JSON.parse`: strict JSON, where a leading BOM or whitespace-only body is a parse error.
   Failure: `400` ‹The request body is not valid JSON.› (IX:1072-1077).
   - Lone surrogates (`"\ud800"`) parse in Node. A serde-based port must not answer 400 for
     them (README, "Lone surrogates").
4. **Shape.** Not an object, `null`, or an array: `400` ‹The request body must be a JSON object
   with an email and a password.› (IX:1082-1085).
5. **Fields** (IX:1086-1087), with JS coercion (README): `email = js_trim(String(body.email ?? ''))`
   and `password = String(body.password ?? '')`. The password is **not** trimmed.
   An object with a `toString` of its own that is not a function (`{"toString":1}`) is
   `"[object Object]"` like any other object. In Node `String()` throws for it; the sign-in then
   was a 500 that was never counted. The same holds for the device label and for a rename.
6. **Rate-limit check** (IX:1101-1115). Two in-memory limiters (IX:610-611; accounts.md §6):
   - email key: `limiterKey(email)`: folded as addresses are compared (trimmed, NFC, lower case;
     accounts.md §3.6), then cut to 254 UTF-16 units (IX:209-211), `freeAttempts = 5`;
   - address key: the socket's remote address (`socket.remoteAddress`, never
     `X-Forwarded-For`; `"unknown"` if absent; `::ffff:1.2.3.4` form on a dual-stack listener)
     (IX:224-226), `freeAttempts = 25`.
   - `wait = max(retryAfter(emailKey), retryAfter(addressKey))`. If `wait > 0`: `429`
     ‹Too many attempts. Try again in ${ceil(wait/1000)}s.› with the header
     `retry-after: ${ceil(wait/1000)}` (integer seconds as a string). A refused attempt is not
     counted.
   - Steps 1-4 are never counted or limited.
7. **Count first.** `fail()` on both keys **before** verifying (IX:1120). Nothing is awaited
   between the check in step 6 and this, so a concurrent burst is counted in arrival order. In
   Rust, do the check and both `fail` calls under one mutex.
8. **Load the accounts store** (IX:1122). A throw gives 500 through §2.3(2), and the attempt
   stays counted.
9. **Verify** (`verifyLogin`, AC:382-389). An unknown email still runs scrypt against a decoy,
   so the timing is the same; a password that has another NFC form is tried in both, for an unknown
   email too (accounts.md §3.10). Failure: `401` ‹That email and password do not match an
   account.› (IX:1127-1130). The message is the same for an unknown address, a wrong password
   and a malformed address.
10. **Success.** `succeed()` on both keys, which deletes their records (IX:1131).
11. **Device label** (IX:1132): `String(header x-spacelink-device ?? body.device ?? 'a device')`.
    The header wins even when it is `""`. `createSession` cleans the label (accounts.md §5.3).
12. **Create the session** (IX:1133). This writes the accounts file; a failure is a 500. Then
    reset the accounts cache (IX:1134). When the password was changed or the account removed since
    step 8, `createSession` writes nothing and answers null (accounts.md §5.3), and the answer is
    the `401` of step 9. The counts stay cleared: the password was right when it was checked.
13. `200 {"token": "<43-char base64url>", "email": account.email, "vault": <the last segment of
    the raw account.vault string, split on / or \, or "vault" if empty>}` (IX:1135-1139). Never
    the full path.
    - Note: this uses the **raw** `account.vault` string, while `/api/auth/me` (§6.4) uses the
      resolved root. A hand-edited `"/x/Notes/"` gives `"vault"` here and `"Notes"` there.
    - A non-string `vault` throws here, **after** the session was written: 500, with a session
      in the file whose token nobody received.

### 6.3 `POST /api/auth/logout` (IX:1143-1160). No auth.

- The credential comes from the bearer header only (§5.1). `?token=` is not read, and the body
  is not read.
- If an accounts file is configured and the credential is non-empty: load the store (a throw
  is a 500 through §2.3(2)). If `accountForSession` finds a live, unambiguously owned session,
  `revokeSession` removes it from the file and the cache is reset.
- A token that matches nothing must cause **no file write and no lock**: the lookup runs
  against the store in memory first. Expired and ambiguous sessions are not removed.
- Always `200 {"ok":true}`, including for the static token, an unknown token, or no token.

### 6.4 `GET /api/auth/me` (IX:790-797). Auth.

`200 {"signedIn": <kind === "account">, "email": <account.email, or null>, "vault": <last
segment of the caller's resolved vault root, or "vault">}`. GET only; other methods reach
handleApi and get 404.

The web client calls this once when its change stream fails, to tell a dropped connection from
a revoked sign-in. A 401 makes it stop reconnecting (remoteVault.ts:635-637).

### 6.5 `GET /api/vault` (IX:835-844). Auth.

1. `realRootPath()` (VS:313-331; vault.md §2.4), asked of the disk each time, so a folder that has
   gone since the server started is said to be gone here as it is by `/api/files`. ENOENT: `503` ‹The folder this vault lives in
   is not there. It may have been moved or renamed, or its drive may not be mounted.›. ENOTDIR:
   `503` ‹The path this vault points at is not a folder.›. Any other error: 500.
2. `200 {"name": <last segment of the resolved root (not the realpath), or "vault">, "writable": true, "id": <id>, "features": ["history", "proposals", "access", "meaning", "models"], "you": {kind, id, name, via}, "history": {"working": <bool>, "days": <n>, "problem"?: <sentence>, "older"?: true}}`.
   `writable` is always `true`. `features` and what follows it are newer than the port (history.md §3,
   §4); a client asks nothing about what is not named there. `meaning` says that the server
   has the search, and `models` that it can be given one, not that they are on.
3. `id` is the lowercase hex SHA-256 of the text `<inode>:<birth time>`, both in decimal, of the
   folder the root leads to (`stat`, links followed): the birth time in whole milliseconds since
   1970, rounded down. Left out when the inode or the birth time is 0 or not known. Node and Rust
   must agree on it: a device that finds the same `id` takes the vault for the one it had open.

The client uses this as its credential probe: 401 means refused; any other non-2xx shows
`error` (remoteVault.ts:146-152).

### 6.6 `GET /api/files` (IX:846-849). Auth.

`200 {"files": [VaultEntry, …]}`, where `VaultEntry` is
`{"path": string, "size": int, "mtime": int, "hash": string, "isMarkdown": bool}` in that key
order. Hashing, skip rules and ordering are in vault.md §3. A root that cannot be read gives
503 with the two sentences of §6.5.

### 6.7 `GET /api/bundle` (IX:858-901). Auth, streamed NDJSON.

1. List the vault **before** writing anything (IX:864), so a missing vault is an ordinary 503
   JSON error, not a dropped connection.
2. Head (IX:865-870), with no `content-length`:
   ```
   200
   content-type: application/x-ndjson; charset=utf-8
   cache-control: no-store
   transfer-encoding: chunked
   ```
3. Lines, each `JSON.stringify(record) + "\n"`:
   1. `{"type":"head","files":<listing length>,"notes":<count of isMarkdown>}` (IX:880).
   2. For each Markdown entry of **that same listing** **(f67b534)**:
      `{"type":"note","path","mtime","hash","text"}`. The note is read fresh, and `mtime` and
      `hash` describe the bytes just read, not the listing (VS:524-536). A note that vanished
      since the listing is skipped.
   3. For each non-Markdown entry of the listing:
      `{"type":"attachment","path","size","mtime","hash","isMarkdown":false}` (IX:895-898).
   4. `{"type":"end"}`, written with `end()` (IX:899).
4. Back-pressure: when a note write reports a full buffer, wait for `drain` or `close` before
   the next note (IX:886-891). Attachment records and `end` are written without waiting.
5. **The credential is asked again** (§5.2) after every wait for the client to drain, and otherwise
   before a note once `REVOCATION_CHECK_MS` have passed since it was last asked. When it no longer
   holds, or leads to another context than the one the bundle is made from, the connection is
   **broken off** with no terminating chunk, never ended: an end would let
   the client take a cut bundle for the whole vault. A check that throws keeps the bundle going. A
   device that stopped reading used to be handed notes written long after it was signed out. The
   port asks before the attachment lines too, and before the line that had to wait is sent.
6. Client disconnect: once the response's `close` fires, stop reading files and return
   without writing more (IX:877-879, 884, 893). Never block forever on a drain that will
   not come.
7. A failure after the head goes to §2.3(1) with headers sent: the chunked body ends cleanly
   with **no** `end` record. Since f67b534 there is one listing and unreadable notes are
   skipped, so this is now rare.

Record details (text decoding, escaping) are in vault.md §4.

### 6.8 `GET /api/file?path=…` (IX:904-915). Auth.

1. `store.read(path)` (VS:484-497; path rules in vault.md §2). It reads the file and its stats
   through one handle.
   - ENAMETOOLONG: `400` ‹That path, or a name in it, is too long for the disk the vault is
     on.› **(f67b534)**.
   - Any other failure (missing, EISDIR, EACCES): `404` ‹"${rel}" is not in the vault.›, where
     `rel` is the normalised relative path.
2. The response is the raw bytes, not JSON:
   ```
   200
   content-type: <CONTENT_TYPES[lowercased extname(path)] or application/octet-stream>
   content-length: <bytes>
   etag: "<sha256 hex of the bytes>"      (the double quotes are part of the value)
   x-spacelink-mtime: <Math.round(mtimeMs) as a decimal string>
   cache-control: no-store
   ```
   `extname` is Node's `path.extname` applied to the **raw** `path` value: `.md` for `a.md`,
   `''` for `.bashrc` (a leading dot does not count), `.` for `a.`, and only the last extension
   (`a.tar.gz` gives `.gz`). The table is in §7.4.
3. No conditional GET: `If-None-Match` and `If-Modified-Since` are ignored, and the answer is
   always 200. No `Range`.

### 6.9 `PUT /api/file?path=…` (IX:923-931). Auth.

1. **Read the body first** (32 MiB limit, IX:924), before the path is checked. An invalid path
   with an oversized body is a 413.
2. **`If-Match`** (`ifMatchOf`, IX:262-265). Only if the header is present. Node joins repeated
   `If-Match` headers with `", "`. Remove **one** leading `"` and **one** trailing `"`,
   independently (regex `/^"|"$/g`):
   - `"abc"` gives `abc`; `*` and `"*"` give `*`; `""` gives the empty string; `W/"abc"` gives
     `W/"abc` (never matches).
   - An absent header means an unconditional write.
3. **Too late?** Four checks, in this order, once the body has arrived:
   - the credential no longer holds (§5.2): `401` ‹A valid access token is required.›, nothing
     written. A body can take minutes, and a device signed out meanwhile still replaced the note;
   - the credential leads to another context than the one the request began on (`--set-vault`, or a
     link pointed elsewhere): `503` ‹This account's folder has just changed. Try again in a
     moment.›, nothing written. Never a 401, which would sign the device out: it keeps the text,
     and its next try reaches the right folder. Carried on with, the save landed in the folder just
     left; and since a context is known by the spelling that opened it, it could land in the new
     folder of another account whose link used to lead to this one's. The same `503` when that
     spelling's drive does not answer in time, so that only memory says where it leads
     (feed.md §2.2);
   - the drive the folder is on does not answer: the `503` above (§6), nothing written;
   - the server has begun to stop (cli.md §10.1, `RunningServer::shutdown`): `503` ‹The server is
     stopping. The change was not made; try again in a moment.›, nothing written. A save whose
     body was still arriving when the stop began used to land and be answered 200; when the stop
     is the desktop app's restart onto another folder, it landed in the folder just left, and the
     device then dropped the note.
   **`store.write(path, body, expected)`** (VS:566-628; full matrix in vault.md §6), serialised
   per file:
   - a folder at the target: `400` ‹"${rel}" is a folder, not a file.›;
   - **(f67b534)** the file exists and already holds exactly these bytes: no write and no
     broadcast, answered 200 **whatever `If-Match` says, `*` included**;
   - `*` and the file exists: `409` ‹That file already exists.› with `currentHash`;
   - any other expected value that is not the current hash: `409` ‹The file changed since you
     last read it.› with `currentHash` (`""` when the file is missing or unreadable);
   - a file where a parent folder must go: `400` ‹"${rel}" cannot be created: a file sits where
     one of its folders would be.›;
   - a disk refusal of the name: `400` ‹That path, or a name in it, is too long for the disk the
     vault is on.› **(f67b534)**;
   - the history: 400 for a mark that names no change; for an AI, 413 or 503 when the text from before
     cannot be kept (history.md §3, §4). Never for a person.
4. **Broadcast** `{"type":"upsert","path":<rel>,"hash":<hash>,"origin":<client>}` only if the
   write changed the file (IX:928) **(f67b534)**. It goes out **before** the HTTP response.
   The store noted the change for the echo filter before the file landed (feed.md §4). After it
   comes `event: history`, when the change is a new entry of the history (history.md §8.4); so for a
   delete and a rename.
5. `200 {"path": <rel>, "hash": "<hex>", "mtime": <int>}` with the extra header
   `etag: "<hash>"` (IX:929). **(f67b534)** `path` is the canonical relative path as a listing
   names it (`Notes\a.md`, `Notes//a.md` and `./Notes/a.md` all give `Notes/a.md`), not the raw
   query value. For a same-content PUT, `hash` and `mtime` are those of the file already there.

### 6.10 `DELETE /api/file?path=…` (IX:933-940). Auth.

1. `If-Match` is read exactly as for PUT (§6.9 step 2) **(f67b534)**. No body is read.
2. Too late: `401` or `503`, as for PUT (§6.9 step 3), nothing removed.
   `store.remove(path, expected)` (VS:662-679; vault.md §8):
   - missing: `404` ‹"${rel}" is not in the vault.›;
   - not a regular file: `400` ‹"${rel}" is a folder, not a file.›;
   - `expected` present and not `*`, and the current hash differs: `409` ‹The file changed since
     you last read it.› with `currentHash` **(f67b534)**. `If-Match: ""` therefore refuses every
     existing file;
   - the history, as for PUT. The file is read before it goes, unless it is over 8 MiB.
3. Broadcast `{"type":"remove","path":<rel>,"origin":<client>}`, then
   `200 {"path": <rel>, "removed": true}` (IX:937-938). `rel` is canonical **(f67b534)**.

The web client sends `If-Match` with every note it deletes: the hash of the text it was showing,
or `"unknown"`, which matches nothing, for a note it has never seen in the vault. It sends no
header for attachments.

### 6.11 `POST /api/rename` (IX:943-964). Auth.

1. Read the body (32 MiB) and `JSON.parse(utf8 || '{}')` **inside one try** (IX:945-949). Any
   failure, **including the 413 for an oversized body and a body-stream error**, becomes `400`
   ‹The request body is not valid JSON.›, **without** `connection: close`. See the quirks list.
2. **(f67b534)** Not an object, `null`, or an array: `400` ‹The request body must be a JSON
   object with a from and a to.› (IX:952-954).
3. `from = String(body.from ?? '')`, `to = String(body.to ?? '')` (JS coercion, README).
   Missing fields give `""`, and the store then answers 400 ‹A path is required.›.
4. Too late: `401` or `503`, as for PUT (§6.9 step 3), nothing moved.
   `store.rename(from, to)` (VS:687-713; vault.md §9): both resolved on disk; source missing:
   404 ‹"${source rel}" is not in the vault.›; source not a file: 400 ‹"${source rel}" is a
   folder, not a file.›; anything at the target (including `from === to`): `409`
   ‹"${target rel}" already exists.› with `currentHash: ""`; then `If-Match`, read as for PUT
   (§6.9 step 2) and compared with what the source holds as for DELETE (§6.10): 409 ‹The file
   changed since you last read it.› with `currentHash`; parent clash or disk refusal: 400.
5. Broadcast `{"type":"rename","from":<source rel>,"to":<target rel>,"origin":<client>}`, then
   `200 {"from": <source rel>, "to": <target rel>, "renamed": true}` (IX:961-962). **(f67b534)**
   Both are canonical paths, always strings. The old code echoed the raw JSON values.

### 6.12 `GET /api/events` (IX:966-1029). Auth by `?token=` or bearer.

Head, then `: connected\n\n` and the heartbeat `event: ping\ndata: {}\n\n` at once, then
`data: <json>\n\n` per event and the heartbeat again every 25 s; the credential is re-checked
every 5 s, and so is the folder it leads to. The full wire format and lifecycle are in feed.md §5.
Head:

```
200
content-type: text/event-stream; charset=utf-8
cache-control: no-store
connection: keep-alive
x-accel-buffering: no
```

### 6.13 Fallback

Any other `/api/…` request that passed auth: `404` ‹No such endpoint: ${method} ${pathname}›
(IX:1031). `pathname` is the normalised, still percent-encoded one. Examples:
‹No such endpoint: HEAD /api/files›, ‹No such endpoint: GET /api/events/›,
‹No such endpoint: PATCH /api/file›.

---

## 7. Static files (`serveStatic`, IX:1512-1544)

Static files are served for every pathname that does not start with `/api/`, with **any
method** (a POST to `/` serves the shell) and **no auth**. The body of such a request is
let go of, not kept and not logged: a share sheet posts one where the app's worker did not
catch it. The two headers against framing are on pages only, never on `/api/`: the app shows
a PDF of its own origin in a frame. The third, on pages too, leaves a website that has opened
the app in a window nothing to look at: it could count the frames in it.

### 7.1 Algorithm

```
decoded   = decodeURIComponent(pathname)
            on failure (a malformed %XX, or bytes that are not UTF-8 such as %FF or %C0%80)
            → 400 JSON ‹That address is not valid.›                          (IX:1514-1520)
candidate = path.resolve(distDir, "." + decoded)
inside    = candidate == distDir
            || candidate starts with distDir + "/"
            || candidate starts with distDir + "\"
target    = (inside && decoded != "/") ? candidate : distDir/index.html     (IX:1521-1523)
body      = readFile(target), any error (ENOENT, EISDIR, NUL in the name…) → null
if body is null:
    target = distDir/index.html; body = readFile(target)
    if still null → 404 JSON ‹The app has not been built yet. Run `npm run build`, then start the server again.›
content-type  = CONTENT_TYPES[lowercased extname(target)] ?? application/octet-stream
cache-control = target is under assets/ and no ".html" ? "public, max-age=31536000, immutable" : "no-cache"
if content-type is text/html:  content-security-policy: frame-ancestors 'self'; script-src 'self'; worker-src 'self';
                                                        object-src 'none'; base-uri 'none'
                               x-frame-options: SAMEORIGIN
                               cross-origin-opener-policy: same-origin
200, content-type, content-length, cache-control, the whole file                (IX:1536-1543)
```

- `distDir`: `--dist <dir>` when given (cli.md §2), else `<folder of index.mjs>/../dist`,
  resolved to an absolute path (IX:60-67). The containment check assumes an absolute
  `distDir` with no trailing separator. A relative or slash-terminated one makes every request
  serve `index.html`.
- `/%ZZ` must answer 400, and the server must keep running.
- `//`, `///` and `//assets/app.js` must answer below 500, and `//` must answer like `/`.
  Here `//` resolves to `distDir` itself, which is inside and not `/`, so the read fails with
  EISDIR and the shell is served.
- `/..%2F..%2Fetc%2Fpasswd` decodes to `/../../etc/passwd`, which is outside, so the shell
  is served.
- Links inside `dist/` are followed. Dot-files in `dist/` are served.
- No ETag, no Last-Modified, no Range, no compression, no directory listing. The query string
  is ignored.
- With the harness's missing `--dist` folder, every static path answers the 404 JSON above.

**Port guidance (Windows, macOS, Linux).** Do not rely on string prefix checks alone. Split the
percent-decoded path on both `/` and `\`, drop empty and `.` segments, and resolve `..` (one
that would climb above the root means "outside", so serve the shell). Treat any segment with
`:` or NUL as not found (Windows drive letters and alternate data streams), and on Windows
treat reserved device names (`CON`, `NUL`, …) as not found. Then join onto the dist root. The
observable result must stay: anything outside dist gets the shell.

### 7.2 Serving from inside the Tauri bundle

The Tauri app may embed `dist/` instead of reading it from disk. The URL-to-file mapping must
stay the same, including the fallback and the header rules (or their fixes, §13).

### 7.3 What `dist/` contains

`index.html`, `sw.js`, `manifest.webmanifest`, `favicon.svg`, `apple-touch-icon.png`,
`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, and
`assets/*-<hash>.{js,css,woff,woff2,ttf,js.map}`. Vite uses `base: './'`. The service worker
precaches `./` and `./index.html` as two keys, so `GET /` must return the shell. The service
worker never touches `/api/`.

### 7.4 `CONTENT_TYPES` (IX:99-118). Also used by `GET /api/file`.

| ext | content-type |
|---|---|
| `.html` | `text/html; charset=utf-8` |
| `.js`, `.mjs` | `text/javascript; charset=utf-8` |
| `.css` | `text/css; charset=utf-8` |
| `.json`, `.map` | `application/json; charset=utf-8` |
| `.svg` | `image/svg+xml` |
| `.png` | `image/png` |
| `.jpg`, `.jpeg` | `image/jpeg` |
| `.gif` | `image/gif` |
| `.webp` | `image/webp` |
| `.ico` | `image/x-icon` |
| `.woff` | `font/woff` |
| `.woff2` | `font/woff2` |
| `.ttf` | `font/ttf` |
| `.webmanifest` | `application/manifest+json` |
| `.md` | `text/markdown; charset=utf-8` |
| anything else, or none | `application/octet-stream` |

The lookup key is the extension lowercased (`.PNG` gives `image/png`).

---

## 8. Request headers read (complete list)

| Header | Where | Use |
|---|---|---|
| `Origin` | every request | CORS reflection (§3) |
| `Authorization` | authenticated routes, logout | `Bearer <token>` (§5.1) |
| `If-Match` | `PUT` and `DELETE /api/file` **(f67b534: DELETE)**, `POST /api/rename` | conditional write, delete or rename |
| `X-SpaceLink-Client` | `PUT`/`DELETE /api/file`, `POST /api/rename` | copied into the event's `origin`; the client drops events carrying its own id |
| `X-SpaceLink-Device` | `POST /api/auth/login`; the change routes with the static token | device label for the session; for the history |
| `X-SpaceLink-Actor`, `-Actor-Name`, `-Session` | every route after identify | an AI app, its name, and what its changes are grouped by (history.md §3) |
| `X-SpaceLink-Why`, `-Task` | the change routes | the reason, and the task it is for (history.md §3) |
| `X-SpaceLink-Undo`, `-Restore` | the change routes | which entries a person's change takes back or puts back |
| `Content-Type` | never | ignored |
| `X-Forwarded-For` | never, on purpose | rate-limit keys use the socket address |

Query parameters read: `path` (file routes), `token` (`/api/events` only) and those of the history
(history.md §8) and of search by meaning (`q`, `limit`, `path`: meaning.md §6).

## 9. Response headers sent (complete list)

- `content-type` and `content-length`.
- `cache-control`: `no-store` on every API response, SSE and bundle included; `no-cache` or
  `public, max-age=31536000, immutable` on static files.
- `etag`: `"<sha256hex>"`, on `GET` and `PUT /api/file`.
- `x-spacelink-mtime`: on `GET /api/file`.
- `retry-after`: on the login 429.
- `connection: close`: on the two 413s, and in the port on every answer that left a large body unread (§2.4).
- `connection: keep-alive` and `x-accel-buffering: no`: on SSE.
- `transfer-encoding: chunked`: on the bundle, set explicitly. Node adds it to SSE as well.
- The CORS set (§3).

---

## 10. Constants

| Name | Value | Ref |
|---|---|---|
| `MAX_BODY_BYTES` | 33 554 432 | IX:70 |
| `LOGIN_BODY_BYTES` | 4 096 | IX:72 |
| `ECHO_WINDOW_MS` | 4 000 | IX:75 |
| `REVOCATION_CHECK_MS` | 5 000 | IX:84 |
| `SSE_PING_MS` (heartbeat) | 25 000 ms | IX:102 |
| `WATCH_RETRY_MS` (the folder look, and the longest wait for a missing folder) | 5 000 | IX:96 |
| `WATCH_FIRST_RETRY_MS` / `WATCH_FAILING_RETRY_MS` (feed.md §3.2) | 100 / 60 000 | IX |
| `OTHERS_LOOK_MS` / `OWN_LOOK_MS` / `LOST_LOOK_MS` (feed.md §2.2) | 2 000 / 15 000 / 30 000 | IX |
| CORS max-age | 600 s | IX:739 |
| static immutable max-age | 31 536 000 s | IX:1541 |
| limiter free attempts | email 5, address 25 | IX:610-611 |
| limiter max delay / forget / keys | 900 000 ms / 3 600 000 ms / 10 000 | AC:639-645 |
| limiter email key length | 254 UTF-16 units | IX:210 |
| session lifetime | 30 days | AC:54 |
| default port / host | 4899 / 127.0.0.1 | CF:141-142 |

---

## 11. Ordering and concurrency rules visible over HTTP

- Login: validate (not counted), check the limit, count, load the store, verify, clear the
  counts, write the session, respond. No suspension point between the check and the count.
- PUT, DELETE, rename: note the change for the echo filter, change the disk, broadcast, then
  send the HTTP response. A device can therefore see its own event before its own response;
  it filters by `origin`.
- Writes to one file are serialised (vault.md §10). Of two concurrent PUTs carrying the same
  `If-Match` and different bodies, exactly one gets 200 and the other 409. Two concurrent PUTs
  with the same `If-Match` and the **same** body both get 200 **(f67b534)**. Rename locks both
  paths.
- **A change is finished although its device has gone.** Once the body of a PUT or a rename is
  whole, or a DELETE, sign-in or sign-out has begun, a connection that closes does not stop it, and
  the other devices hear of it. In Node that is how a handler works; hyper drops the handler with
  its connection, so the port runs each request in a task of its own, which shutdown waits for
  (cli.md §10.1). Without that, a note could be written and never announced. Half an upload still
  writes nothing, and event streams and bundles still end when the client goes. A task that panics
  is the ordinary 500.
- Accounts are re-read when the file's mtime changes, so an account added from the terminal
  works on the next request. The server's own session writes reset the cache at once.

---

## 12. Strings and statuses the client and tests match on

| What | Matched by |
|---|---|
| `/api/health`: 200, `service == "spacelink"` | client probe, e2e/08 |
| 401 on every credential failure | client (`RemoteRefused`), tests |
| 404 on `POST /api/auth/login` means "no accounts" | client remoteVault.ts:210 |
| ‹…access token…› in that 404 | test |
| `/do not match an account/i` | test |
| `Too many attempts. Try again in` plus `retry-after` > 0 | test |
| `/sign-in request is too large/i`, 413, and not `/json|file/i` | test |
| `/too large to sync/i`, 413 | test |
| `/JSON/` in the rename 400 | test |
| `/not there|moved|mounted/i`, 503 | tests |
| `/not a folder/i` and not `/moved or renamed/i` | test |
| `{"error":"Something went wrong."}` exactly, 500 | test |
| 409 plus `currentHash` | client remoteVault.ts:778 |
| 409 on a conditional DELETE | client remoteVault.ts:965 (`RemoteDeleteConflict`) |
| `etag` = `"<sha256>"` | test, client |
| bundle `content-type` matches `/ndjson/` | test |
| SSE `content-type` contains `text/event-stream` | test |
| `features` in `/api/vault` holds `history` | client: no History, Changes or new headers without it |
| ‹…could not be kept…›, ‹…is full…›, ‹…too big to keep a copy of…›, ‹Only a person can erase history.› | tests |
| 410 on `GET /api/history/text` means the version is no longer kept | test |
| OPTIONS: 204, reflected origin, allow-headers holds all eleven, expose-headers holds `retry-after` | test |
| `/%ZZ`: 400 | test |
| `GET /api/file` of a missing file: 404 (`File not found: <path>` in the client) | client remoteVault.ts:905, test |

---

## 13. Node quirks the port reproduces

1. **The rename body error swallows the 413.** An oversized `POST /api/rename` body answers
   `400` ‹The request body is not valid JSON.› (IX:945-949). A body-stream error answers the
   same. Reproduce the status and body. Node then reads the rest of the body and throws it
   away (`req._dump()` when the response finishes), so it says `connection: keep-alive` and
   keeps the connection. The port will not read an unbounded body only to discard it: hyper
   closes a connection whose request body was not read to the end, and the port says
   `connection: close` on that answer, so a client does not send its next request into a
   closing connection. The black-box test accepts either, as long as the header tells the
   truth. The same holds for any answer that leaves a body unread (a sign-in to a server with
   no accounts, a 408).
2. **Three log formats** (§2.3). `handle` logs `request.url` with its query string; handleApi
   and handleAuth log the normalised pathname. A test that greps stderr must expect the right
   one.
3. **Login and `/api/auth/me` name the vault differently** (§6.2 step 13). Login uses the raw
   `account.vault` string and me uses the resolved root, so a trailing slash gives `"vault"`
   from one and the folder name from the other.
4. **Absolute-form request targets get the app shell** (§4 step 1).
5. **`HEAD` on API routes** answers the 404 JSON error; on static paths and `/api/health` it
   answers the GET headers with no body.
6. **Any method on a static path** serves the file or the shell.
7. **The address limiter is cleared by any successful login** (§6.2 step 10). One valid
   account lets its holder reset the per-address budget between guesses at other addresses.
   Keep it: the black-box suite signs in dozens of times from 127.0.0.1, some on purpose with
   wrong passwords, and relies on a success resetting the address budget. Each email still has
   its own limiter.
8. **`If-Match` parsing** strips one quote from each end only. `W/"…"` and lists never match;
   `""` means "must not exist" for a PUT and "refuse" for a DELETE of an existing file.
9. **A same-content PUT wins over any precondition** **(f67b534)**, including `*` on an
   existing file. That is deliberate (a retried save whose answer was lost); see vault.md §6.
10. **Non-ASCII static tokens** work through `?token=` but not through the header (§5.1). The
    port compares the raw header bytes as latin1 characters to stay identical, or fixes it
    (§14).
11. **A session written without its token reaching anyone** when `account.vault` is not a
    string (§6.2 step 13). Only a hand-edited file can cause it.
12. **A non-ASCII origin comes back changed.** Node reads header bytes as latin1 and writes
    header characters as UTF-8, so an `Origin` byte above 0x7F is echoed in
    `access-control-allow-origin` as two bytes (`é` sent as `c3 a9` comes back as
    `c3 83 c2 a9`). Browsers send origins in ASCII, so nothing depends on it; the port echoes
    the same bytes.

## 14. Node bugs the port fixes (and the Node fix that should follow)

1. **The SPA fallback is served with the wrong type and caching** (IX:1536-1542). Type and
   cache header come from `target`, the path asked for, not the file served. So `/some/route`
   returns `index.html` as `application/octet-stream` with
   `public, max-age=31536000, immutable`, and `/missing.js` returns it as `text/javascript`
   cached for a year. A browser navigating to such a URL downloads a file instead of showing
   the app, and the bad response is pinned in its cache.
   - Port: when falling back to `index.html`, send `text/html; charset=utf-8` and `no-cache`.
     No test depends on the wrong values.
   - Node: done, `type` and `cache-control` come from the file actually read.
2. **Files that are not content-hashed are cached as immutable for a year**: `sw.js`,
   `manifest.webmanifest`, the icons, `*.map`. Only files under `assets/` are content-hashed.
   App updates still arrive, because browsers bypass the HTTP cache for the service-worker
   script, but icon and manifest changes may never reach a browser.
   - Port: `immutable` only for paths under `/assets/`; `no-cache` for everything else.
   - Node: done, the same rule in `serveStatic`.
3. **A truncated bundle looks complete.** When a bundle fails after its head, Node ends the
   chunked body cleanly without the `end` record, and the client (remoteVault.ts, bundle
   reader) does not check for `end`, so it loads a partial vault silently.
   - Port: on a failure after the head, abort the connection (no terminating chunk), so the
     client's reader throws.
   - Node fix: `response.destroy()` instead of `response.end()` in that branch, and the client
     should require the `end` record.
4. **SSE writes are buffered without bound** for a stalled reader. See feed.md §8.
5. **Lone surrogates.** Node accepts them in login and rename bodies. A serde-based port would
   answer 400 instead, which is a difference, not a fix. The port must parse them as Node does
   (README). Nothing to change in Node.
