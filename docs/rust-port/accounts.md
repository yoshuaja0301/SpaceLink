# Accounts, sessions and the token

The config directory, `server.json`, `accounts.json`, the file lock, email and password rules,
scrypt, sessions, the sign-in limiter and the server's accounts cache. The source of truth is
`server/accounts.mjs` (AC), `server/config.mjs` (CF) and the parts of `server/index.mjs` (IX)
that use them. Line references are to 83798f1 (README); both servers have changed since, and the
text here describes them as they are now.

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
  keys on `resolve(file)` (AC:265). Only a write follows links, to the real file (§3.3).

### 1.3 `device`: which PC this is

Newer than the port. Eight lower-case hex digits and a `\n`, mode 0600, in the folder of the accounts file:
the name of this PC in the history files it writes (history.md §2).

- Read, trimmed and used if it is `^[0-9a-f]{8}$`. Otherwise made: written to a temp file beside it, then
  `link`ed into place, so of two servers started at once one names the PC and the other reads that name.
  Where links are not possible, or something else is in the file, `rename`.
- `~/.spacelink` is made for it (0700). A folder named with `--accounts` is not: it may be on a drive that is away.
- When it cannot be kept, and with `--accounts ""`, a name is made for this process alone. Never a reason not to
  start.
- The desktop app keeps it in its settings folder, and the server its memory command runs uses the same one.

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
| `access` | array | The person's rules, only when they were given some. See [RULES.md](../RULES.md#exactly-how-a-rule-is-read). |
| `opened` | object | Since when they may see a folder that was hidden before, folder to ms epoch. Only when there is one. The names are in the order a JavaScript object has them: whole numbers first. Both servers are held to `server/testing/fixtures/opened-cases.json`. |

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
4. `accounts` and `sessions`: left out or `null` is an empty list; anything else that is not an
   array throws the "is not valid JSON" sentence of step 3. (Read as empty, as both servers once
   did, one account written without its brackets was listed as "No accounts yet", and the next
   write lost it.) So every account command says it, the server does not start on such a file
   (cli.md §6 step 6), and a running one answers 500, not 401, until it is repaired (§4).
   A top-level array, number or `null` reads as empty.
5. Keep only records (`isRecord`, AC:109: an object, not `null`, not an array). `unreadable` is
   the number of dropped entries in both arrays. It is never written back.

### 3.3 `saveAccounts(file, store)` (AC:164-174)

0. `real` is the file the path leads to (below). Everything here happens beside `real`; the
   messages keep the path as it was typed.
1. `mkdir -p dirname(real)`, mode 0700 for folders created now. A test expects a fresh
   `~/.spacelink` to be 700 and `accounts.json` 600. In Node this is `makeFolder` (vault.md §7) with
   that mode, not its recursive `mkdir`, which goes round for ever where a folder is there and none
   can be made in it (`--accounts /proc/x/accounts.json`): the command never came back. The same for
   the lock below. A failure names the folder that was wanted: ‹ENOENT: no such file or directory,
   mkdir '/proc/x'›.
2. Write `${real}.<12 lowercase hex>.tmp` with mode 0600.
3. `rename` it over `real` (the file takes the temp file's mode).
4. When 2 or 3 fails the temp file is removed: it holds every password hash. The port also
   syncs the file before the rename, and the folder after it on Unix; Node does not (§9 fix 2).

**A path that is a link** (`realFile`; `real_file` in Rust) is resolved again for every write:
- `realpath(file)`, when that works;
- when it fails because something is missing, `readlink` a step at a time, at most 40 steps, each
  target read from the real folder of its link, until a name that is not a link: the file is made
  there, and the link stays a link;
- any other failure, or more than 40 links: the path as given.

A rename onto the link used to replace the link. The link and the file it had led to then went
their own ways: a password changed through one was still refused, or still taken, through the
other. The folder the link leads to must be writable. The lock (§3.4) sits beside the real file
too, so an older SpaceLink running at the same time through the link uses another lock name and
does not take turns with this one. On Windows the port follows links of the last part of the path
only.

On Windows, `std::fs::rename` uses `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` like libuv, and
fails if another process holds the target open without `FILE_SHARE_DELETE`. Open the file for
reading with full share flags.

### 3.4 The cross-process lock (`withFileLock`, AC:181-240)

```
LOCK_STALE_MS = 10_000    (AC:181)
LOCK_WAIT_MS  = 5_000     (AC:183)

lock = real + ".lock"                             // real as in §3.3
mkdir -p dirname(real), mode 0700
deadline = 5000 ms from now, on a clock that only goes forward
first = null
loop:
  try create(lock, O_CREAT | O_EXCL | O_WRONLY)   // Node "wx"; mode 0666 & ~umask; nothing written
  on error:
    if error is not EEXIST: propagate
    held = stat(lock) or null
    if held and now - held.mtimeMs > 10000:
        rm(lock, force); continue                  // at once, no sleep, no deadline check
    first = first ?? held                          // the lock this wait began behind
    if past the deadline:
        if held has the mtime and inode of first, and held.mtimeMs - now > 10000:
            rm(lock, force); continue              // dated ahead, and nobody has touched it
        throw `Could not get exclusive access to ${file}: ${lock} has been held for too long.
               If no SpaceLink server or command is running, delete that file.`      // one line
    sleep 15 + floor(random() * 20) ms             // 15..34
    continue
  on success:
    try result = work()
    finally close the handle and rm(lock, force), ignoring errors
    return result
```

- **A lock dated in the future** never gets ten seconds old: one left behind before the clock was
  set back stopped every sign-in until the clock had caught up. It is waited for like any held
  lock, because on a network drive whose clock runs ahead a lock that is really held has such a
  date, and it is taken away only when it is still the same one at the deadline.
- The lock file is empty and carries no PID; staleness is judged by mtime only.
- No scrypt work happens inside the lock: passwords are hashed before it is taken.
- Either server's commands may run against a file the other is serving, so keep the same lock name and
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
foldEmail(x)      = js_lower(nfc(js_trim(String(x ?? ""))))
sameEmail(a, b)   = foldEmail(a) == foldEmail(b)
findAccount(list, email) = the first account where sameEmail(account.email, email), else null
```

NFC comes before the lower-casing: some systems type `é` as `e` and an accent after it, which looks
the same and used to be another address. The limiter's key (§6) and `accountProblems` (§7) fold
the same way. The stored address stays as it was typed.

`setPassword`, `setVault` and `removeAccount` find their account with `accountsMeant(list, email,
file)` (`account_meant` in Rust):
1. the accounts that `sameEmail` matches, if there is one; the first of them is the one changed;
2. otherwise the one account for which `sameEmail(plainText(account.email), email)`: whose address
   reads as the one typed where `--list-accounts` prints it (`plainText`, §5.3). An
   earlier version took an address with a mark in it that nobody sees, and the listing leaves the
   mark out;
3. more than one such: throw ‹More than one account reads as ${email}. Change the address of one of
   them in ${file}, then run this again.› (`file` as typed);
4. none: throw ‹There is no account for ${email}.› (`email` as given).

Signing in and `addAccount` use `findAccount` alone, and so do not take one address for another.

`String(x)` matters only for hand-edited records: a number becomes its JS text, `true` becomes
`"true"`, `null` or missing becomes `""`, an object `"[object Object]"`, an array its elements
joined with `,`.

### 3.7 Email validation, only in `addAccount` (`assertUsableEmail`, AC:424-437)

On `address = js_trim(String(email ?? ''))`, in order:
1. JS length < 3 or > 254: ‹"${address}" does not look like an email address.› (AC:426)
2. Any char in U+0000-U+001F or U+007F-U+009F: ‹An email address cannot contain control
   characters.› (AC:430)
3. Any invisible character (`/\p{Cf}/u`: zero-width spaces and joiners, the soft hyphen, direction
   marks): ‹That email address contains an invisible character. Type it instead of pasting it.›
4. Any JS whitespace (`/\s/`, the `js_trim` set): ‹An email address cannot contain spaces.›
   (AC:432)
5. `@` missing, first, last, or more than one: ‹"${address}" does not look like an email
   address.› (AC:435)

Nothing else is checked, and an account already in the file is never refused for its address.

### 3.8 Passwords

- `MIN_PASSWORD_LENGTH = 8` (AC:57), in **JS length** of the NFC form of `String(password ?? '')`
  (an emoji counts 2; an accent typed apart from its letter does not count). Shorter: ‹The
  password must be at least 8 characters.›.
- Checked by `addAccount` (after the email) and `setPassword`; neither CLI path checks before
  prompting. Never checked at sign-in. No maximum (the sign-in body is capped at 4096 bytes).
- A new hash is made from the **NFC form** of the password, as UTF-8, with no trimming. Sign-in
  tries the text as it was sent and then its NFC form (§3.10), so a password matches however the
  system it is typed on spells its accents.
- An account whose password was stored by an earlier version keeps the form it was typed in. One
  stored decomposed is still matched only by the same decomposed text, until the password is set
  again.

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
- None: the record to check is `DECOY` (AC:363: 16 zero bytes of salt, 64 zero bytes of hash, the
  default `kdf`), and the answer is null whatever comes out, so an unknown address takes as long
  as a wrong password.
- `verifyPassword` with the password **as it was sent**; when that fails and its NFC form differs,
  again with the NFC form. The second try is made for the decoy too, or its time would tell which
  addresses have an account.
- Found and either try is true: the account. Else null.
- Only the first matching account is tried, so a duplicated address can never sign in
  (§7).

### 3.11 `addAccount({file, email, password, vault, beforeAdding})` (AC:445-470)

1. `address = js_trim(String(email ?? ''))`; validate it (§3.7).
2. Check the password length (§3.8).
3. Hash the password, outside the lock.
4. `updateAccounts`, and inside it: if `findAccount(store.accounts, address)` matches, throw
   ‹There is already an account for ${address}.› (AC:456; the trimmed input, not the stored
   address). Then `beforeAdding`, whose failure leaves the file as it is: `--add-account` makes the
   folder of notes there (cli.md §5.2), after everything that could still refuse, so a refused
   command leaves no empty folder. In Rust this is `add_account_and_folder`. Then push
   `{id, email: address, vault: resolve(vault), salt, hash, kdf, createdAt}`.
5. Return the account.

### 3.12 `setPassword({file, email, password})` (AC:480-494)

1. Check the password length (no email validation).
2. Hash it, outside the lock.
3. `updateAccounts`, and inside it: find the account (`accountsMeant`, §3.6, which throws when there
   is none; AC:487); set `salt`, `hash`, `kdf` in place; remove every session of that account. **Every device on that account is signed out.**
4. Return the account.

### 3.13 `setVault({file, email, vault})`

`updateAccounts`, and inside it: find the account (`accountsMeant`, §3.6); set `vault = resolve(vault)` and nothing else. Return the
account. The sessions stay: who may read has not changed, only where the notes are. The next
request of each device gets the new folder, and its open change stream is ended at the next
re-check (feed.md §5.4).

### 3.14 `removeAccount({file, email})`

`updateAccounts`, and inside it: take out **every** account that `accountsMeant` (§3.6) gives, all
those with the address or the one that reads so, and every session whose `accountId` is the `id` of
one of them. Return the first of the removed records. Taking only the first would let the
second in, which could not be signed in to until then (§7). The notes are not touched.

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

- `account` is the record the password was found right for, which was a moment ago. Inside
  `updateAccounts` the first account with that `id` is looked up again; when it is gone, or its
  `salt` or `hash` is another, nothing is written and the answer is null (`None`). Sign-in then
  answers its ordinary 401 (http.md §6.2 step 12). Without this, a sign-in that overlapped
  `--set-password` made a session with the old password after every device had been signed out.
- Label (AC:534): `js_trim(first 80 code points of plainText(device)) || 'a device'`.
  - `plainText(x)` = `String(x ?? '')` without what nobody sees: U+0000-U+001F, U+007F-U+009F,
    U+00AD, U+034F, U+061C, U+115F, U+1160, U+17B4, U+17B5, U+180E, U+200B, U+200E, U+200F,
    U+2028-U+202E, U+2060-U+206F, U+3164, U+FEFF, U+FFA0, U+FFF0-U+FFFB, U+1BCA0-U+1BCA3,
    U+1D173-U+1D17A, U+E0000-U+E00FF and U+E01F0-U+E0FFF. The joiners U+200C and U+200D stay, and the
    variation selectors: some emoji and scripts are held together by them. Of U+E0000-U+E00FF only
    three texts stay, the flags of England, Scotland and Wales: U+1F3F4, `gbeng`, `gbsct` or `gbwls`
    with U+E0000 added to each letter, U+E007F. Any other of that shape would carry a text nobody
    sees. Both servers are held to `server/testing/fixtures/emoji-cases.json`.
  - A label of nothing but white space and those that stay is empty too.
  - 80 **code points** (`[...s].slice(0, 80)`), so no character is split. What is cut goes through
    `plainText` once more: of a flag that is cut only U+1F3F4 stays.
- Inside `updateAccounts`: `sessions = [...sessions with expiresAt > now, newSession]`. This is
  the only place expired sessions are swept. The file is always written, unless the account was
  refused as above.
- At most `MAX_SESSIONS_PER_ACCOUNT = 100` live sessions per account (those whose `accountId`
  is `=== account.id`): before the new one is added, the oldest of the account's own are dropped
  until 99 are left. Other accounts' sessions are untouched. Both servers do this; before it, a
  password holder could add a thirty-day session per sign-in and grow the file without end.
- Returns `{token, session}`, or null.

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
| email | `limiterKey(email)`: `foldEmail(email)` (§3.6), first 254 UTF-16 units (IX:209-211) | 5 | 900 000 ms | 3 600 000 ms | 10 000 |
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
    if rec.last > now: rec.last = now           // the clock was set back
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
1. set `last = now` on every entry whose `last` is later than `now`, then delete every entry with
   `now - last > forget`;
2. if `size <= maxKeys`, stop;
3. walk from oldest to newest, skipping `except` and entries still locked
   (`failures > free && lockedUntil > now`), deleting until `size <= maxKeys`;
4. if still too big, walk from oldest again deleting anything but `except`.

A `last` later than now was noted before the clock was set back. Kept, it made the wait as long as
the clock had moved: a day for a clock set back by a day.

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
- key `foldEmail(email)` (§3.6): every account after the first with that address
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
4. **Integer-like keys and number formatting** follow JS on rewrite (§3.1).
5. **Lone surrogates** in the file or a request body parse (README).
6. **mtime-only cache key** (§4). A write by another process in the same mtime tick as the cached
   read is missed until the file changes again. A port may key on `(mtime_ns, len, file id)`,
   which only ever reloads more often; that is not a visible difference.

## 9. Node bugs the port fixes (and the Node fix that should follow)

1. **`kdf.keylen: 0` with `hash: ""` matches any password** (AC:348-349). scrypt derives an empty
   key and the constant-time compare of two empty buffers is true.
   - Port: return `false` when `keylen < 16` or the decoded hash is shorter than 16 bytes. No
     record this server writes is affected.
   - Node fix: the same check in `verifyPassword`.
2. **Nothing is synced to the disk** before the rename (AC:172-173), so a power cut can leave an
   empty or missing file.
   - Port: `sync_all()` before the rename, and fsync the folder on Unix.
   - Node fix: `handle.sync()` before the rename. The same applies to `server.json` (CF:90-92).
3. **Stale-lock takeover race** (AC:220-224). Two processes that both see a stale lock can both
   end up holding it.
   - Port: write the PID into the lock and take a stale one over by renaming a fresh lock onto it,
     which stays compatible because Node never reads the contents. Optional.
   - Node fix: the same rename-based takeover.

Fixed in Node since, and so the same in both: a list that is not one (§3.2 step 4), the temp file
left behind by a failed write (§3.3 step 4), and `--accounts ""` with an account command (cli.md §5).
