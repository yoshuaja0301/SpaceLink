# Porting the sync server to Rust

> **Status (December 2026): the port is done.** `crates/spacelink-server` builds the
> `spacelink-server` binary (`cargo build --release -p spacelink-server`), and it passes
> the black-box suite run against it:
> `SPACELINK_SERVER_CMD=$PWD/target/release/spacelink-server npm run test:server-black-box`.
> Its `--help` is the Node server's word for word, so it takes the same flags
> (docs/SERVER.md). The Tauri app this port was for exists: `src-tauri` runs the crate
> inside the app, with no sidecar and no Node ([src-tauri/README.md](../../src-tauri/README.md),
> [docs/DESKTOP.md](../DESKTOP.md)). The rest of this file, and the spec files beside it,
> are kept as they were written for the port; where they say "the port must", read it as
> what the port does and what a change to either server must keep true.

The SpaceLink sync server (`server/*.mjs`) is being rewritten in Rust so that it
can be embedded in a Tauri app for Windows, macOS and Linux. The Rust server must
be a drop-in replacement. A browser, the macOS app, the MCP server and the test
suite must not be able to tell the two apart. That covers:

- the HTTP API wherever a client can see it: status codes, JSON bodies and their
  key order, error sentences, the headers that matter, and the SSE framing;
- the files on disk: `server.json`, `accounts.json`, `runtime.json`, `device`, the vault
  files with their atomic writes and temp names, and the history beside them;
- the command line: every flag, every message, the `--print-ready` line, exit codes,
  signals and the stdin leash.

The Node server stays in the repository as the reference implementation, with its
own tests. When this spec and the Node code disagree, the Node code is right and
the spec has a bug.

## The files

| File | What it covers |
|---|---|
| [http.md](http.md) | Transport, routing order, CORS, auth, every endpoint, static files, the error mapping, headers |
| [vault.md](vault.md) | Path rules, skip rules, listing and hashing, the hash cache, the bundle, reads, conditional writes and deletes, rename, locking, encodings |
| [feed.md](feed.md) | Per-folder contexts, echo suppression, the watchers (per-folder on Linux, recursive elsewhere), re-arming, the SSE stream |
| [accounts.md](accounts.md) | Config directory, `server.json`, `accounts.json`, the lock file, scrypt, sessions, the login limiter |
| [cli.md](cli.md) | Flags, HELP text, account commands and prompts, startup order, the ready line, `runtime.json`, banner, exit codes, signals, stdin leash, shutdown |
| [history.md](history.md) | Newer than the port: who changed what, the text before, the files in `.spacelink/history`, runs, outside changes, erasing, `/api/history` |
| [meaning.md](meaning.md) | Newer than the port: search by meaning, the model and how it is fetched, how a note becomes numbers, `/api/meaning` |
| [models.md](models.md) | Newer than the port: AI models somebody connects, answers from the notes with every quote looked up, `/api/models` |
| [tauri.md](tauri.md) | Hosting the server in Tauri 2: crate layout, start and stop, origins, plugins, CI, versions |

Each file ends with two separate lists:

- **Node quirks the port reproduces.** Odd behaviour that a client or a test can see.
  The port copies it so that it stays a drop-in.
- **Node bugs the port fixes (and the Node fix that should follow).** Behaviour that is
  wrong, where fixing it cannot break a client or a black-box test. The port fixes
  it, and the Node server should get the same fix so the two stay identical. Until
  Node is fixed, these are the only places the two servers may differ.

## Source revision and line numbers

Line references are to commit **83798f1** ("Test the sync server as a black box, against
any build of it"), the commit after f67b534. Check one with
`git show 83798f1:server/index.mjs | sed -n 'N,Mp'`.
They are written `index.mjs:123`, `vaultStore.mjs:123` and so on. Short forms:
**IX** = `server/index.mjs`, **VS** = `server/vaultStore.mjs`, **AC** = `server/accounts.mjs`,
**CF** = `server/config.mjs`.

f67b534 changed the server a lot compared with the earlier draft of this spec, which
was written against c39b3da. Sections that describe behaviour f67b534 introduced or
changed are marked **(f67b534)**. In brief:

- writes, deletes and renames answer and announce the canonical path, not the raw query;
- `DELETE` honours `If-Match`;
- a same-content `PUT` answers 200 whatever `If-Match` says (`*` included), and is not broadcast;
- `If-Match: *` stays create-only for any other body;
- the store tells the echo filter about a change *before* it lands, and the echo filter keeps a list of hashes per path;
- the bundle walks once and hashes the bytes it sends;
- `ENAMETOOLONG` and similar disk refusals answer 400, not 500;
- `Library` and `Applications` are skipped only at the top of the vault;
- the rename body must be a JSON object (400 otherwise);
- the Linux watcher survives unreadable, re-created and replaced folders and does not follow links;
- a vault folder that goes away and comes back is watched again;
- shutdown ends open change streams instead of waiting out the 2 s timer.

**What 83798f1 changed in the server.** It only adds the black-box harness (next section)
and what the harness needs: a `--dist <dir>` flag (`server/config.mjs`, passed on by
`server/index.mjs`) and two HELP lines that document `--accounts ""`. The routes, the
store, the watcher and the on-disk formats are as f67b534 left them. cli.md describes
both additions as part of the contract, because the harness passes them on every run.

## How the Rust server is verified

### The black-box harness

`server/testing/serverUnderTest.mjs` (added in 83798f1) decides which
server the tests talk to:

- **`SPACELINK_SERVER_CMD` unset.** Servers are built in-process with `createSyncServer`,
  and the command line is `node server/index.mjs`, exactly as before.
- **`SPACELINK_SERVER_CMD` set.** Every server is that program. The value is either a
  command line, split like a simple POSIX shell would split it (whitespace, single
  quotes, double quotes, backslash; no expansion), or a JSON array of strings when it
  starts with `[`. Examples: `SPACELINK_SERVER_CMD=/path/to/spacelink-server`, and
  `SPACELINK_SERVER_CMD='["C:\\Program Files\\SpaceLink\\spacelink-server.exe"]'`.

Running the suite against a Rust build:

```sh
cargo build --release -p spacelink-server
SPACELINK_SERVER_CMD="$PWD/target/release/spacelink-server" npx vitest run server/server.test.mjs
```

`npm run test:server-black-box` (`server/testing/blackBox.mjs`) runs the suites that talk to
the server (`server.test.mjs`, `history.test.mjs`, `access.test.mjs`, `accessRandom.test.mjs`,
`proposals.test.mjs`, `meaning.test.mjs` and `models.test.mjs` in `server/`, and
`src/core/vault/remoteVault.test.ts`) against whatever `SPACELINK_SERVER_CMD` names. Some of what `meaning.test.mjs` asks needs the engine without a
server around it: [meaning.md](meaning.md) §8. Left unset, it names `node server/index.mjs` run as a
program, which checks that the harness itself drives a program correctly.

What the harness does with the program, which is the process contract the port must
honour (cli.md has the details):

- `startServer` spawns
  `<cmd> --vault <dir> --port 0 --host 127.0.0.1 --token <T> --print-ready --accounts <file> --dist <dir>`.
  - It passes `--accounts ""` for a server with no accounts. The login route then answers
    404 (http.md §6.2).
  - `--dist` points at a folder that does not exist, unless the test names one. Every
    static path then answers the same 404 JSON from both servers.
- Each child gets its own scratch home directory through `HOME` and `USERPROFILE`, removed
  when it exits. The port must find the home directory through those variables first
  (accounts.md §1.1). Otherwise the tests would write `runtime.json` into the real home.
- The ready line is any whole stdout line that starts with `{`. The macOS app reads it the
  same way. `e2e/08-sync-server.mjs` is stricter and wants it on the first line. Print it
  first.
- `stop()` closes the child's stdin and waits up to 5 s for it to exit (then SIGKILL).
  The stdin leash (cli.md §10.2) is therefore how every external test server stops.
- `runCli` runs one command with stdin ignored (EOF at once) or piped, and collects the
  exit code, stdout and stderr. The CLI tests compare messages and exit codes.
- `openStream` reads `/api/events?token=…`, splits on `\n\n`, trims each chunk, and keeps
  chunks starting with `data: `. The heartbeat's chunk starts with `event: ping`, so it never
  lands among the events; its exact bytes and its cadence are pinned by the tests under
  "the change stream beats".
- Tests that need the server's insides (monkey-patched store methods, `watcher.emit`,
  `parseArgs`, `takeKeys`, the raw-mode prompt) are marked in-process only and skipped
  when the harness is pointed at a program (`EXTERNAL`). The Rust crate needs its own unit
  tests for those parts. Each spec file says which.

### What else to run

- The Rust crate's unit tests: path validation tables, the If-Match matrix, the echo
  filter, the limiter schedule, the scrypt and session-id test vectors (accounts.md §3.9 and §5.2),
  and JS-compatible helpers (`js_trim`, `js_string`, `Number()` for `--port`, `Math.round`).
- `node e2e/run.mjs` with the server under test: every suite that has a server starts it through the
  harness (e2e/08, 14 to 26, but 23 on its own for one step, and 41).
- The macOS app pointed at the Rust binary instead of `node server/index.mjs` (it reads
  the same ready line).

## Conventions every implementer needs

These come up in several files, so they are defined once here.

- **JS trim** (`String.prototype.trim`) strips U+0009–U+000D, U+0020, U+00A0, U+1680,
  U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. It does **not**
  strip U+0085. Rust's `str::trim` and `char::is_whitespace` include U+0085 and leave out
  U+FEFF, so neither may be used. Write one `js_trim` and use it everywhere this spec says
  "JS trim". The JS regex `\s` matches the same set.
- **JS length** is UTF-16 code units (`s.encode_utf16().count()`).
- **JS `String(x)`** on a JSON value: a string stays itself; a number becomes its JS text
  (`5`, `1e+21`, `-0` becomes `0`); `true`/`false`; `null` becomes `null` (but most call
  sites use `x ?? ''`, which turns null and missing into `""`); an array becomes its
  elements joined by `,` (null elements become empty); an object becomes `[object Object]`.
- **`Math.round(x)`** is `floor(x + 0.5)`. It differs from `f64::round` for negative
  halves only.
- **`JSON.stringify` output.** Compact, no spaces. Non-ASCII is written raw. `"` and `\` are
  escaped, `\b \f \n \r \t` use short forms, other C0 controls use `\u00xx` with
  lowercase hex, and DEL, U+2028 and U+2029 are written raw. A lone surrogate is written
  as `\udxxx`. `serde_json` gives the same bytes for valid strings. With `null, 2`
  (pretty) the indent is two spaces, `"key": value`, and an empty array is `[]`.
- **Key order.** Keys come out in insertion order, as listed in this spec. JS puts
  integer-like keys (`"0"`, `"10"`) first in numeric order. That only matters for
  hand-edited records in `accounts.json` (accounts.md §3.1).
- **Numbers.** JSON numbers that Node writes are JS numbers: `1700000000000`, never
  `1700000000000.0`. Store timestamps as `i64`, or use serde_json `arbitrary_precision`
  when passing unknown values through.
- **Lone surrogates.** `JSON.parse` accepts `"\ud800"`. `serde_json` rejects it. Where Node
  parses a request body (login, rename), the port must use a surrogate-tolerant parser,
  or answer exactly as Node would (http.md §6.2, §6.11).
- **URLs.** The request target is parsed the WHATWG way (`url` crate), and query strings as
  `application/x-www-form-urlencoded`: `+` is a space, `%XX` is decoded, a bad `%` is kept
  literally, invalid UTF-8 becomes U+FFFD, and the first of a repeated key wins (http.md §4).
- **HTTP/1.1 only.** Node's `http`/`https` modules speak HTTP/1.1. Do not enable h2 or h2c.
- **Lexical paths.** `path.resolve` is lexical: it never follows links. Use a lexical
  normaliser, never `std::fs::canonicalize`, wherever this spec says "resolve".
- **stderr lines** start with `SpaceLink: ` and end with `.\n` unless stated otherwise.
  The exact sentences are in each file.
