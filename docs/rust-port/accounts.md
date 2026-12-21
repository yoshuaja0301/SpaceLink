# Accounts, sessions and the token

The config directory, `server.json`, `accounts.json`, the file lock, email and password rules,
scrypt, sessions, the sign-in limiter and the server's accounts cache. The source of truth is
`server/accounts.mjs` (AC), `server/config.mjs` (CF) and the parts of `server/index.mjs` (IX)
that use them, all at 83798f1. accounts.mjs has not changed since c39b3da.

The HTTP routes (`/api/auth/login`, `/logout`, `/me`, credential extraction, `identify`) are in
[http.md](http.md) §5-§6. The account commands, prompts, `main`, the ready line and
`runtime.json` are in [cli.md](cli.md).

Conventions (README): "JS length" is UTF-16 code units; `js_trim` is the JS trim set (with U+FEFF,
without U+0085); "JS lowercase" is `toLowerCase()` (Rust `str::to_lowercase` matches it,
final sigma included); times are integer milliseconds since the epoch.

---

## 1. Paths

### 1.1 The config directory (CF:26-36, IX:51)

```
home     = the home directory (below)
current  = home/.spacelink
previous = home/.spacefore            (the name before the rename)
CONFIG_DIRECTORY = current   if current exists (any type)
                 = previous  else if previous exists
                 = current   otherwise
CONFIG_FILE   = CONFIG_DIRECTORY/server.json
ACCOUNTS_FILE = CONFIG_DIRECTORY/accounts.json     (default for --accounts)
RUNTIME_FILE  = CONFIG_DIRECTORY/runtime.json      (IX:51)
```

- Worked out once at start-up and never again. "Exists" follows links (a broken link does not
  exist).
- **Home**: Node's `os.homedir()` reads `$HOME` first on Unix and `%USERPROFILE%` first on
  Windows, then falls back to the system. The black-box harness gives every spawned server a
  scratch `HOME` and `USERPROFILE` (`server/testing/serverUnderTest.mjs`), so the port **must**
  read those variables first. `dirs::home_dir()` ignores `USERPROFILE` on Windows; do not use it
  alone.
- `RUNTIME_FILE` sits beside the **default** accounts file even when `--accounts` points
  elsewhere. The MCP tool looks in `~/.spacelink/runtime.json`, then `~/.spacefore/runtime.json`.

### 1.2 Path resolution

- `--vault` and `--dist` are made absolute with Node's `path.resolve`: lexical, relative to the
  working directory, `.` and `..` folded, duplicate and trailing separators removed, links not
  followed. The result is what the ready line, `runtime.json`, the banner and a new account's
  `vault` field carry.
- **Never `std::fs::canonicalize`.** On macOS the temp folder is `/var/folders/…`, a link to
  `/private/var/…`, and a test compares `ready.vault` with the folder byte for byte. On Windows
  `canonicalize` also adds `\\?\`. Use `std::path::absolute` plus lexical `..` folding.
- `--accounts` is **not** resolved: it is used and printed as typed. The in-process write queue
  keys on `resolve(file)` (AC:265).

---

## 2. `server.json`: the static token

### 2.1 Format

`JSON.stringify({ token }, null, 2) + "\n"`, which is exactly `{\n  "token": "<token>"\n}\n`.
Other keys are ignored on read and lost when the file is regenerated.

### 2.2 Generation (CF:38-40)

32 CSPRNG bytes as base64url without padding: 43 characters of `[A-Za-z0-9_-]`. Session tokens
use the same encoding.

### 2.3 `loadOrCreateToken()` (CF:64-94)

1. Read `CONFIG_FILE` as UTF-8 and parse it.
2. If `parsed.token` is a string of **JS length >= 32**: `tightenMode(CONFIG_FILE)` and return
   `{token, created: false, file: CONFIG_FILE}`.
3. Otherwise, or if anything in 1-2 throws (missing, unreadable, bad JSON, short or non-string
   token, **or the chmod failing**), mint a new one:
   - `mkdir -p CONFIG_DIRECTORY`, mode 0700 (only for folders created now);
   - write `CONFIG_FILE.<12 lowercase hex>.tmp` (6 random bytes) with mode 0600;
   - `rename` it over `CONFIG_FILE`;
   - return `{token, created: true, file: CONFIG_FILE}`.
4. A failure in step 3 rejects `main`'s promise: Node prints the error with its stack and exits 1
   (cli.md §10.3).

No lock: two servers starting at once can each mint a token; the last rename wins. With
`--token`, `server.json` is neither read nor created and `file` is the literal
`(passed on the command line)` (IX:1812-1815).

### 2.4 Comparison (CF:47-58)

`tokensMatch(a, b)`: false unless both are strings; compare the UTF-8 bytes in constant time; on a
length mismatch do a dummy compare and return false. In Rust, `subtle::ConstantTimeEq` on the byte
slices (leaking the length is acceptable). The caller refuses an empty credential first (IX:689).
Header bytes are latin1 in Node (http.md §5.1).

### 2.5 `tightenMode(file)` (CF:111-114)

`stat(file)` (follows links, throws on error); if `mode & 0o077 != 0`, `chmod(file, 0o600)`. It
sets exactly 0600. Callers decide what an error means: `main` ignores it for the accounts file
(IX:1789); `loadOrCreateToken` treats it as "no token" (quirk 1). On Windows, do nothing.

A test runs `--list-accounts` on a 644 `accounts.json` and expects 600 afterwards **with
byte-identical content**: a chmod, never a rewrite.

---

## 3. `accounts.json`

### 3.1 Format

Written by `saveAccounts` (AC:164-174) as `JSON.stringify({ accounts, sessions }, null, 2) + "\n"`:
two-space indentation, `"key": value`, empty arrays as `[]`, non-ASCII raw, control characters
as `\n \t \r \b \f` or `\u00xx` (lowercase hex), DEL and U+2028/U+2029 raw. serde_json's
`PrettyFormatter::with_indent(b"  ")` gives the same bytes for this data. Only `accounts` and
`sessions` are written: **other top-level keys are dropped on the next write.**

```json
{
  "accounts": [
    {
      "id": "Xr3k9QpL2mNa",
      "email": "me@example.com",
      "vault": "/Users/me/Notes",
      "salt": "AAECAwQFBgcICQoLDA0ODw==",
      "hash": "eo40JB24mNWRdcaWU4xBdGepdf/laQaEJfFhiNMVnFj0PuNEj3nUd0jsmETzGZUn8qcsfAhkgx6BK+hi6clfog==",
      "kdf": {
        "N": 32768,
        "r": 8,
        "p": 1,
        "keylen": 64
      },
      "createdAt": 1766300000000
    }
  ],
  "sessions": [
    {
      "id": "0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a",
      "accountId": "Xr3k9QpL2mNa",
      "device": "Chrome on macOS",
      "createdAt": 1766300000000,
      "expiresAt": 1768892000000
    }
  ]
}
```

Account record, in creation order (AC:458-466):

| field | type | meaning |
|---|---|---|
| `id` | string | 9 random bytes as base64url: 12 chars. Never changes. |
| `email` | string | As typed, after `js_trim`. Compared case-insensitively (§3.6). |
| `vault` | string | `path.resolve` of the account's folder. |
| `salt` | string | 16 random bytes, standard padded base64 (24 chars). |
| `hash` | string | The scrypt output, standard padded base64 (64 bytes: 88 chars). |
| `kdf` | object | `{"N":32768,"r":8,"p":1,"keylen":64}`, in that order. |
| `createdAt` | number | ms epoch. |

Session record, in creation order (AC:526-537):

| field | type | meaning |
|---|---|---|
| `id` | string | Lowercase hex SHA-256 of the token's UTF-8 bytes. Never the token. |
| `accountId` | string | The account's `id`. |
| `device` | string | Cleaned label, at most 80 code points (§5.3). |
| `createdAt` | number | ms epoch. |
| `expiresAt` | number | `createdAt + 2_592_000_000` (30 days). |

**Unknown fields and field order inside records survive a rewrite** in Node (records are plain
objects; `setPassword` assigns `salt`, `hash`, `kdf` in place, appending `kdf` if it was
missing). In Rust keep records as `serde_json::Map` with `preserve_order`, never a closed struct.
Two JS facts cannot be copied by `preserve_order` alone:
- **Integer-like keys come first** in JS, in numeric order: `{"b":1,"10":2,"a":3}` is written
  back as `{"10":2,"b":1,"a":3}`. Reproduce that on write, or accept the difference (only a hand
  edit can create such keys).
- **Numbers**: JS writes `1.7e12` read from the file as `1700000000000`, `1e21` as `1e+21`, and
  `-0` as `0`; serde_json writes a float as `1700000000000.0`. Keep integers as `i64`, or use
  `arbitrary_precision`, and format the rest as JS would (README).

### 3.2 `loadAccounts(file)` (AC:120-153)

1. `readFile(file, 'utf8')` (lossy UTF-8).
   - ENOENT: the empty store `{accounts: [], sessions: [], unreadable: 0}`.
   - EISDIR: throw ‹${file} is a folder, not a file. --accounts wants the file the accounts live
     in.›. Windows reports a folder as access-denied, so check `metadata().is_dir()` first.
   - Anything else: throw ‹${file} could not be read (${code}).›, `code` being the errno name
     (`EACCES`, `ENOTDIR`). Map `io::Error` to those names.
2. `js_trim(raw) == ""`: the empty store.
3. `JSON.parse`; failure throws ‹${file} is not valid JSON. Move it aside to start over, or
   repair it — it holds every account.› (an em dash, U+2014). Lone surrogates parse in Node
   (README).
4. `accounts = Array.isArray(parsed?.accounts) ? parsed.accounts : []`, the same for `sessions`.
   A top-level array, number or `null` reads as empty.
5. Keep only records (`isRecord`, AC:109: an object, not `null`, not an array). `unreadable` is
   the number of dropped entries in both arrays. It is never written back.

### 3.3 `saveAccounts(file, store)` (AC:164-174)

1. `mkdir -p dirname(file)`, mode 0700 for folders created now. A test expects a fresh
   `~/.spacelink` to be 700 and `accounts.json` 600.
2. Write `${file}.<12 lowercase hex>.tmp` with mode 0600.
3. `rename` it over `file` (the file takes the temp file's mode).
4. No fsync, and a failed write leaves the temp file (fix 3).

On Windows, `std::fs::rename` uses `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` like libuv, and
fails if another process holds the target open without `FILE_SHARE_DELETE`. Open the file for
reading with full share flags.

### 3.4 The cross-process lock (`withFileLock`, AC:181-240)

```
LOCK_STALE_MS = 10_000    (AC:181)
LOCK_WAIT_MS  = 5_000     (AC:183)

lock = file + ".lock"
mkdir -p dirname(file), mode 0700
deadline = now + 5000
loop:
  try create(lock, O_CREAT | O_EXCL | O_WRONLY)   // Node "wx"; mode 0666 & ~umask; nothing written
  on error:
    if error is not EEXIST: propagate
    held = stat(lock) or null
    if held and now - held.mtimeMs > 10000:
        rm(lock, force); continue                  // at once, no sleep, no deadline check
    if now > deadline:
        throw `Could not get exclusive access to ${file}: ${lock} has been held for too long.`   (AC:227)
    sleep 15 + floor(random() * 20) ms             // 15..34
    continue
  on success:
    try result = work()
    finally close the handle and rm(lock, force), ignoring errors
    return result
```

- The lock file is empty and carries no PID; staleness is judged by mtime only.
- No scrypt work happens inside the lock: passwords are hashed before it is taken.
- The Node CLI may run against a file a Rust server is serving, so keep the same lock name and
  `O_EXCL` semantics.
- Windows: a lock deleted while its owner still has it open is "delete pending", and a new
  `create_new` fails with access-denied, not `AlreadyExists`. Treat `PermissionDenied` on create
  as "held" and retry until the deadline. Open the lock with `FILE_SHARE_DELETE`.

### 3.5 `updateAccounts(file, change)` (AC:264-291)

- One FIFO chain per `resolve(file)` inside the process: each call waits for the previous one to
  settle, then runs.
- Inside the file lock: `store = loadAccounts(file)`; `result = change(store)`. If `result` is
  the `UNCHANGED` sentinel (AC:246), nothing is written; otherwise `saveAccounts`. Return
  `result`.
- An exception from `change` propagates and nothing is written.
- `UNCHANGED` exists so an unauthenticated call (logout) can never force a write.
- Tests: six concurrent sign-ins keep six sessions; `--add-account` from another process while
  the lock is held for 600 ms keeps every session and both accounts.

### 3.6 Email comparison (AC:298-309)

```
sameEmail(a, b)   = js_lower(js_trim(String(a ?? ""))) == js_lower(js_trim(String(b ?? "")))
findAccount(list, email) = the first account where sameEmail(account.email, email), else null
```

`String(x)` matters only for hand-edited records: a number becomes its JS text, `true` becomes
`"true"`, `null` or missing becomes `""`, an object `"[object Object]"`, an array its elements
joined with `,`.

### 3.7 Email validation, only in `addAccount` (`assertUsableEmail`, AC:424-437)

On `address = js_trim(String(email ?? ''))`, in order:
1. JS length < 3 or > 254: ‹"${address}" does not look like an email address.› (AC:426)
2. Any char in U+0000-U+001F or U+007F-U+009F: ‹An email address cannot contain control
   characters.› (AC:430)
3. Any JS whitespace (`/\s/`, the `js_trim` set): ‹An email address cannot contain spaces.›
   (AC:432)
4. `@` missing, first, last, or more than one: ‹"${address}" does not look like an email
   address.› (AC:435)

Nothing else is checked.

### 3.8 Passwords

- `MIN_PASSWORD_LENGTH = 8` (AC:57), in **JS length** of `String(password ?? '')` (an emoji
  counts 2). Shorter: ‹The password must be at least 8 characters.›.
- Checked by `addAccount` (after the email) and `setPassword`; neither CLI path checks before
  prompting. Never checked at sign-in. No maximum (the sign-in body is capped at 4096 bytes).
- Passed to scrypt as UTF-8, with no normalisation and no trimming.

### 3.9 scrypt

Constants (AC:51): `N = 32768`, `r = 8`, `p = 1`, `keylen = 64`, `maxmem = 100_663_296` (96 MiB;
an OpenSSL guard, not a scrypt parameter). Standard RFC 7914 scrypt. The `scrypt` crate 0.12.0
gives identical output with `Params::new(15, 8, 1, 64)`.

**`hashPassword`** (AC:317-325): 16 CSPRNG bytes of salt; store `salt` and `hash` as padded
standard base64 and `kdf = {N, r, p, keylen}`.

**`verifyPassword(password, account)`** (AC:338-355). Every failure is `false`, never an error:

```
params   = account.kdf if it is neither undefined nor null, else {N:32768, r:8, p:1, keylen:64}
expected = base64_lenient(account.hash)      // not a string -> false
salt     = base64_lenient(account.salt)      // not a string -> false
N = params.N, r = params.r, p = params.p     // each, if undefined: 16384, 8, 1 (Node's defaults)
keylen = params.keylen                       // undefined -> false
validate (N, r, p, keylen) as Node does      // invalid -> false
derived  = scrypt(utf8(password), salt, N, r, p, keylen)
return len(derived) == len(expected) && constant_time_eq(derived, expected)
```

- **The parameters come from the record**, so raising the cost later never locks out old
  hashes.
- **A missing `N`, `r` or `p` inside `kdf` takes Node's own defaults, N=16384, r=8, p=1**, not
  the constants above, and still verifies. Only a missing `keylen` fails. An explicit `null` for
  any of them fails.
- Node's validation, applied **before** any allocation:
  - each of `N`, `r`, `p`, `keylen` must be a non-negative safe integer (a string or a float
    fails);
  - `N` must be a power of two greater than 1 (`N = 1` and `N = 3` fail);
  - OpenSSL's memory estimate `128*r*(N+2) + 128*r*p` must be `<= 100_663_296`.
    Checks: `N=65536, r=11` passes (92 278 912); `N=65536, r=12` fails (the looser `128*N*r`
    would wrongly pass it at exactly 100 663 296); `N=32768, r=23` passes; `r=24` fails;
    `N=131072, r=8` fails.
  A hand-edited `N` of 2^30 must give `false`, not a huge allocation.
- **Lenient base64**: Node's `Buffer.from(s, 'base64')` never throws; it skips characters
  outside the alphabet, accepts `-` and `_` as `+` and `/`, stops at `=`, and drops a trailing
  partial sextet. `"AAEC AwQF-_8="` decodes to `00 01 02 03 04 05 fb ff`. A strict decoder with
  a lenient fallback is fine; a decode failure is `false`.
- Run scrypt on a blocking thread; each call takes about 32 MiB and 50-100 ms. A small semaphore
  keeps simultaneous sign-ins from using unbounded memory.

Test vectors (Node `crypto.scryptSync`, N=32768, r=8, p=1, dkLen=64):

| password (UTF-8) | salt (base64) | hash (base64) |
|---|---|---|
| `correct horse battery staple` | `AAECAwQFBgcICQoLDA0ODw==` (bytes 00..0f) | `eo40JB24mNWRdcaWU4xBdGepdf/laQaEJfFhiNMVnFj0PuNEj3nUd0jsmETzGZUn8qcsfAhkgx6BK+hi6clfog==` |
| `pässwörd🔑` | `AAAAAAAAAAAAAAAAAAAAAA==` (16 zero bytes) | `iyIMRzDdVSqKl4gebQnGoti0ZaSbFt4ki630x7O7T5dBi+CTa2Qb3dv3ED4bNv3bY/ayOCkCLMOF6m6x2gRKPw==` |

### 3.10 `verifyLogin(accounts, email, password)` (AC:363-389)

- `account = findAccount(accounts, email)`.
- None: run one full `verifyPassword` against `DECOY` (AC:363: 16 zero bytes of salt, 64 zero
  bytes of hash, the default `kdf`) and return null, so an unknown address takes as long as a
  wrong password.
- Found: the account if `verifyPassword` is true, else null.
- Only the first case-insensitive match is tried, so a duplicated address can never sign in
  (§7).

### 3.11 `addAccount({file, email, password, vault})` (AC:445-470)

1. `address = js_trim(String(email ?? ''))`; validate it (§3.7).
2. Check the password length (§3.8).
3. Hash the password, outside the lock.
4. `updateAccounts`, and inside it: if `findAccount(store.accounts, address)` matches, throw
   ‹There is already an account for ${address}.› (AC:456; the trimmed input, not the stored
   address); otherwise push `{id, email: address, vault: resolve(vault), salt, hash, kdf, createdAt}`.
5. Return the account.

### 3.12 `setPassword({file, email, password})` (AC:480-494)

1. Check the password length (no email validation).
2. Hash it, outside the lock.
3. `updateAccounts`, and inside it: `findAccount(store.accounts, email)`, or throw
   ‹There is no account for ${email}.› (AC:487; `email` as given); set `salt`, `hash`, `kdf` in
   place; remove every session of that account. **Every device on that account is signed out.**
4. Return the account.

---

## 4. The server's accounts cache (IX:620-651)

- No accounts file configured (`--accounts ""`): always `{accounts: [], sessions: []}`.
- `stat(file)`: ENOENT gives the empty store; **any other error throws**
  ‹${file} could not be read (${code}).› (IX:640), which is a 500 for that request (http.md §2.3)
  and keeps an open stream open (feed.md §5.4). Never treat it as empty.
- A cached store whose `mtimeMs` equals the file's is reused; otherwise `loadAccounts` and cache
  `{mtimeMs, store}`.
- The server's own writes (sign-in, sign-out) reset the cache (IX:649-651).
- An account added or a password changed from the terminal therefore takes effect on the next
  request, and open streams of revoked sessions end within 5 s (feed.md §5.4).

---

## 5. Sessions

### 5.1 Lifetime

`SESSION_DAYS = 30` (AC:54): 2 592 000 000 ms from sign-in. No sliding renewal, no refresh.

### 5.2 Token and stored id (AC:504-506, 523-544)

- Token: 32 CSPRNG bytes as base64url (43 chars), returned once and never stored. A test checks
  `/^[\w-]{40,}$/`.
- `sessionId(token) = lowercase_hex(sha256(utf8(String(token))))`. Example: 43 × `A` gives
  `0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a`.

### 5.3 `createSession({file, account, device = 'a device', now})` (AC:523-544)

- Label (AC:534): `js_trim(first 80 code points of plainText(device)) || 'a device'`.
  - `plainText(x)` (AC:402-405) = `String(x ?? '')` with every char in U+0000-U+001F and
    U+007F-U+009F removed.
  - 80 **code points** (`[...s].slice(0, 80)`), so an emoji is never split.
- Inside `updateAccounts`: `sessions = [...sessions with expiresAt > now, newSession]`. This is
  the only place expired sessions are swept. The file is always written.
- At most `MAX_SESSIONS_PER_ACCOUNT = 100` live sessions per account (those whose `accountId`
  is `=== account.id`): before the new one is added, the oldest of the account's own are dropped
  until 99 are left. Other accounts' sessions are untouched. Both servers do this; before it, a
  password holder could add a thirty-day session per sign-in and grow the file without end.
- Returns `{token, session}`.

### 5.4 `accountForSession(store, token, now)` (AC:557-570)

```
token not a string, or "": null
session = the first s in store.sessions with s.id === sessionId(token)
!session or session.expiresAt <= now: null
owners = accounts with account.id === session.accountId
owners.length == 1 ? owners[0] : null
```

JS comparison rules apply to a hand-edited `expiresAt`: `null` is 0 (expired); a numeric string
is converted; a missing or non-numeric value makes `<=` false, so the session never expires here
(quirk 3).

### 5.5 `revokeSession({file, token})` (AC:618-628)

Inside `updateAccounts`: remove sessions whose `id === sessionId(token)`; if none were removed,
return `UNCHANGED` (no write). Returns whether anything was removed. The logout route checks the
cached store first, so an unknown token never reaches this (http.md §6.3).

### 5.6 Scale

No cap on sessions. One file holds accounts and sessions and is rewritten whole on every sign-in
and sign-out. For tens of devices that is fine; keep the same design.

---

## 6. The sign-in limiter (`createAttemptLimiter`, AC:639-772)

Two instances per server (IX:610-611), in memory, reset on restart:

| instance | key | free attempts | max delay | forget after | max keys |
|---|---|---|---|---|---|
| email | `limiterKey(email)`: `js_lower(email)`, first 254 UTF-16 units (IX:209-211) | 5 | 900 000 ms | 3 600 000 ms | 10 000 |
| address | the socket's remote address, or `unknown` (IX:224-226) | 25 | 900 000 ms | 3 600 000 ms | 10 000 |

(AC:639 `MAX_KEYS`, 641 `FREE_ATTEMPTS` default 5, 643 `MAX_DELAY_MS`, 645 `FORGET_AFTER_MS`.)
`limiterKey` may cut a surrogate pair; keying on `Vec<u16>`, or cutting at a char boundary, are
both fine.

Record per key: `{failures, last}`.

```
lockedUntil(rec) = rec.failures <= free ? 0
                 : rec.last + min(maxDelay, 1000 * 2^(rec.failures - free - 1))
retryAfter(key, now):
    rec = map[key]; none: 0
    now - rec.last > forget: delete key; return 0
    return max(0, lockedUntil(rec) - now)
fail(key, now):
    rec = map.remove(key)                       // re-inserting moves it to the newest end
    !rec or now - rec.last > forget: insert {failures: 1, last: now}
    else: insert {failures: rec.failures + 1, last: now}
    prune(now, except = key)
succeed(key): map.remove(key)
```

`prune(now, except)` after each `fail`:
1. delete every entry with `now - last > forget`;
2. if `size <= maxKeys`, stop;
3. walk from oldest to newest, skipping `except` and entries still locked
   (`failures > free && lockedUntil > now`), deleting until `size <= maxKeys`;
4. if still too big, walk from oldest again deleting anything but `except`.

Use an insertion-ordered map (`indexmap::IndexMap` with `shift_remove`).

The schedule for one email: attempts 1-6 in a window proceed; the 6th sets `failures = 6` and
locks 1 s; then 2 s, 4 s, 8 s … up to the 900 s cap (from 16 failures). The address key allows 26.
An hour with no counted attempt forgets the run.

How the sign-in route uses it (http.md §6.2): the check and both `fail` calls happen with no
await between them, before scrypt; a success calls `succeed` on both keys; a refused 429 is not
counted.

---

## 7. `accountProblems(accounts)` (AC:583-611)

A map from index to message, used by `--list-accounts`:
- key `js_lower(js_trim(String(email ?? '')))`: every account after the first with that address
  gets ‹another account already has this address, so this one can never be signed in to› (AC:594);
- key `String(id ?? '')`: **every** account in a group of two or more sharing an id gets
  ‹this account shares its id with another, so no device can sign in to either› (AC:607), which
  replaces the address message for that index.

A `null` entry anywhere in the arrays must not break sign-in, requests or the listing (§3.2).

---

## 8. Node quirks the port reproduces

1. **A chmod failure on `server.json` rotates the token** (CF:75-80). `tightenMode` throwing
   (a file owned by another user: EPERM) lands in the same catch as a missing file, and a new
   token is minted. So does a corrupt file. Reproduce it: the stored-token tests depend on
   rotate-on-short and rotate-on-bad-JSON, and the chmod case is the same code path. See fix 1
   for the Node change that would make both stop.
2. **A successful sign-in clears the address key.** Someone with one valid account can reset the
   per-address budget between guesses at other addresses. Each email keeps its own limiter. Keep
   it: the black-box suite signs in dozens of times from 127.0.0.1, some deliberately wrong, and
   relies on a success resetting the address budget.
3. **A session with a missing or non-numeric `expiresAt` never expires** in `accountForSession`,
   while the listing and the sweep (`> now`) treat it as expired. Only a hand edit creates one.
   Reproduce the JS comparison exactly (`null` → 0, numeric strings converted, anything else
   never `<=`).
4. **Present but non-array `accounts` or `sessions`** read as empty without counting as
   unreadable, and the next write replaces them. The CLI and server would otherwise disagree with
   a Node process sharing the file; reproduce, and see fix 2.
5. **Integer-like keys and number formatting** follow JS on rewrite (§3.1).
6. **Lone surrogates** in the file or a request body parse (README).
7. **mtime-only cache key** (§4). A write by another process in the same mtime tick as the cached
   read is missed until the file changes again. A port may key on `(mtime_ns, len, file id)`,
   which only ever reloads more often; that is not a visible difference.

## 9. Node bugs the port fixes (and the Node fix that should follow)

1. **`kdf.keylen: 0` with `hash: ""` matches any password** (AC:348-349). scrypt derives an empty
   key and the constant-time compare of two empty buffers is true.
   - Port: return `false` when `keylen < 16` or the decoded hash is shorter than 16 bytes. No
     record this server writes is affected.
   - Node fix: the same check in `verifyPassword`.
2. **Non-array `accounts` or `sessions` are lost silently** (quirk 4). The port reproduces the
   read, but **refuses to write** a file in that state: `updateAccounts` fails with ‹${file} is
   not valid JSON. Move it aside to start over, or repair it — it holds every account.›, so
   nothing is destroyed.
   - Node fix: the same refusal in `loadAccounts` when a present `accounts` or `sessions` is not
     an array.
3. **A failed write leaves `<file>.<hex>.tmp`** holding password hashes (AC:172-173), and nothing
   is fsynced.
   - Port: remove the temp file on failure; `sync_all()` before the rename, and fsync the folder
     on Unix.
   - Node fix: `rm(temporary, {force: true})` in a catch, and `handle.sync()` before the rename.
     The same applies to `server.json` (CF:90-92).
4. **Stale-lock takeover race** (AC:220-224). Two processes that both see a stale lock can both
   end up holding it.
   - Port: write the PID into the lock and take a stale one over by renaming a fresh lock onto it,
     which stays compatible because Node never reads the contents. Optional.
   - Node fix: the same rename-based takeover.
5. **`--accounts ""` with an account command** writes `./.lock` and `./.<hex>.tmp` in the working
   directory and fails at `rename(tmp, '')` (cli.md §12 item 1).
