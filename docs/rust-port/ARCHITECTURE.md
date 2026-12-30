# Rust server: architecture and ownership

How the Rust port of the sync server is laid out, who builds which part, how
the parts call each other, and how the work is checked. The other files in this
folder say *what* the server must do. This one says *where* each part goes.

Five implementers fill in the skeleton at the same time, each in their own git
worktree. Merge conflicts and mismatched interfaces are the main risk, so every
decision that crosses a module boundary is fixed here and in the skeleton's
signatures. If this file and the code disagree, the code's public signatures
are right, and this file has a bug.

This layout replaces the sketch in [tauri.md](tauri.md) §3.1. The binary is
`src/main.rs`, not `src/bin/spacelink-server.rs`, and the library's entry point is
`start(config)`, not `run(opts, shutdown, ready)`.

---

## 1. Layout

```
Cargo.toml                    workspace: members = crates/spacelink-server (src-tauri later)
Cargo.lock                    committed; pins every build
rustfmt.toml                  one format for every branch
crates/spacelink-server/
  Cargo.toml                  every dependency, declared once (§6)
  src/
    lib.rs                    pub mods; start(config) -> RunningServer        owner: http
    main.rs                   fn main() { exit(config::run_cli(args)) }       owner: cli
    common/                   shared types and helpers, finished              no owner (§2.1)
      address.rs  error.rs  event.rs  js.rs  rules.rs  state.rs  util.rs
    config/                   the command line                                owner: cli
      mod.rs  paths.rs  token.rs  runtime.rs  prompt.rs  commands.rs  cli.rs
    vault.rs                  the vault on disk                               owner: vault
    accounts.rs               accounts, sessions, scrypt, limiter, cache       owner: accounts
    history.rs  history/      who changed what, and the text before            newer than the port (history.md)
      files.rs  logs.rs  outside.rs  record.rs  sweep.rs  tests.rs
    access.rs                 what an actor may do
    vault/patient.rs          asking the history without waiting for it for good
    meaning.rs  meaning/      search by meaning                                newer than the port (meaning.md)
      words.rs  pieces.rs  index.rs  vaults.rs  files.rs  fetch.rs  tests.rs
    models.rs  models/        AI models, and answers from the notes            newer than the port (models.md)
    feed.rs                   contexts, echo filter, watchers, listeners       owner: feed
    http/                     listener, routing, endpoints, static files      owner: http
      mod.rs  server.rs  router.rs  response.rs  body.rs  auth.rs  api.rs  events.rs  statics.rs
      caller.rs               who a request comes from (history.md §3)
```

An owner may turn their single file into a folder (`vault.rs` into `vault/mod.rs`
plus submodules) or reshape the inside of their folder. The rule is one owner per
file or folder, and the public signatures listed in §3 stay as they are.

## 2. Owners and what each implements

| Owner | Files | Implements | Node source |
|---|---|---|---|
| **cli** | `src/config/`, `src/main.rs` | [cli.md](cli.md) (all), [accounts.md](accounts.md) §1-§2 (config directory, `server.json`, `tightenMode`) | `config.mjs`; `main`, `askPassword`, `takeKeys`, `runAccountCommand`, the banner in `index.mjs` |
| **vault** | `src/vault.rs` | [vault.md](vault.md) (all) | `vaultStore.mjs` |
| **accounts** | `src/accounts.rs` | [accounts.md](accounts.md) §3-§9, and the accounts cache of §4 | `accounts.mjs`; `accountsStore`, `forgetAccounts`, the two limiters in `index.mjs` |
| **feed** | `src/feed.rs` | [feed.md](feed.md) §1-§4, §5.4 (broadcast, listeners), §5.6, §7-§8 | `createVault`, `vaultFor`, `startWatching`, `watchEachFolder`, `watchRecursively`, `endStreams` in `index.mjs` |
| **http** | `src/http/`, `src/lib.rs` | [http.md](http.md) (all); feed.md §5.1-§5.3, §5.5 (the stream as a client sees it); vault.md §4.3 (bundle streaming); cli.md §6 steps 10-11 (TLS, binding) and §10.1 (shutdown); tauri.md §3.2-§3.3 | `handle`, `route`, `handleApi`, `serveStatic`, the auth routes, `sendJson`, `readBody` in `index.mjs` |

### 2.1 `common/` has no implementer

`common/` is finished in the skeleton and is tested. It holds the shared types and
the JavaScript-compatible helpers that every module needs. If two owners wrote their
own versions of these, the versions would drift apart. **Nobody edits `common/` in a
branch.** If something there is wrong or missing, keep a private helper in your own
module and report it. The fix is made once, on main.

The same goes for `Cargo.toml`, `Cargo.lock`, `rustfmt.toml`, the workspace
`Cargo.toml` and `.gitignore`.

### 2.2 What the skeleton already wrote in owned files

Most bodies are `todo!("<owner>: <spec section>")`. A few are written already,
because other owners need them to build and test their own parts:

- **feed:** `VaultContext::new` (it wires the store's before-change hook to the echo
  filter), the listener registry (`subscribe`, `broadcast` with the bounded queue,
  `end_streams`, `Subscription`), and the whole `Vaults` registry. The feed owner may
  rework them, as long as the signatures hold.
- **accounts:** `AttemptLimiter::new`, `SignInLimiter::new`, `AccountsCache::new`,
  and `session_id`.
- **vault:** `VaultStore::new` and `vault_name`.
- **cli:** `HELP`, `tokens_match`, `generate_token` and `run_cli`. `run_cli` builds the
  runtime and calls `cli::run`.
- **http:** `content_type_for`, `error_body`, `Serving::closed`, and all of `lib.rs`
  (`start`, `RunningServer`).

Every constructor that `ServerState::new` calls is already real, so a `ServerState`
can be built in any branch's tests.

## 3. Shared types and the cross-module API

### 3.1 In `common/`

| Item | What it is |
|---|---|
| `ServerConfig` | What `start` takes: `vault` (absolute, resolved), `token`, `accounts_file: Option<PathBuf>` (`None` is `--accounts ""`), `dist_dir`, `host`, `port`, `tls: Option<TlsFiles>`, `watch_mode`; for the history `device: Option<String>`, `history: HistoryOptions { days, megabytes }` and `record_outside` (false in the memory command's own server). `keys_file`, which holds the keys of AIs and people (`None` turns keys off), and `meaning_dir`, where the language model lives (`None` turns search by meaning off). `models_file`, which holds the AI models somebody connected with their keys (`None` turns them off), and `hidden_from_ais`, the folders the desktop app hides from AI apps. |
| `TlsFiles` | `{cert, key}` PEM paths. |
| `WatchMode` | `Folders` or `Recursive`. `WatchMode::platform_default()` gives Node's choice per platform. |
| `ServerState` | What every request shares, behind an `Arc`: `token`, `accounts_file`, `accounts: AccountsCache`, `sign_in: SignInLimiter`, `vaults: Vaults`, `meaning: Arc<Meaning>`, `dist_dir`, `shutdown: CancellationToken`. Built by `ServerState::new(&config)`. |
| `VaultError` | `Path` (400), `NotFound` (404), `Unreachable` (503), `Conflict { message, current_hash }` (409), `Internal` (500, stderr only). Has `status()`, `message()`, `is_deliberate()`, `body_json()`. `From<io::Error>` gives `Internal`. |
| `AccountsError` | `{ message }`. The CLI prints it; the server answers 500 and logs it. |
| `StartError` | `{ message }`. Why `start` failed. The CLI prints it and exits 1. |
| `ChangeEvent` | `Upsert { path, hash, origin: Option<String> }`, `Remove { path, origin }`, `Rename { from, to, origin: String }`. `to_json()` gives the exact SSE payload. `origin: None` means the watcher saw it, and the event has no `origin` key. |
| `js::*` | `is_js_whitespace`, `js_trim`, `js_len` (UTF-16 units), `math_round`, `number_to_string` (JS `Number#toString`), `js_string` / `js_string_or_empty` (`String(x)` / `String(x ?? '')`), `parse_json` (`JSON.parse`, lone surrogates become U+FFFD), `stringify` / `stringify_pretty` (`JSON.stringify`, with integer-like keys first and JS numbers), `js_key_order`. |
| `rules::*` | `TEMP_PREFIX`, `is_skipped(name, top_level)`, `is_hidden(name)`. These are the one skip rule shared by the listing, path validation and both watchers. |
| `util::*` | `now_ms`, `fill_random`, `random_base64url(n)`, `random_hex(n)`, `uuid_v4`, `sha256_hex`, `EMPTY_SHA256`, `resolve_lexical` / `resolve_from_cwd` (Node's lexical `path.resolve`, never `canonicalize`), `path_text`. |

### 3.2 Public API of each owned module (the contract)

Signatures are in the code with their doc comments. In brief:

- **`lib.rs`**: `start(ServerConfig) -> Result<RunningServer, StartError>`;
  `RunningServer::{local_addr, state, shutdown}`.
- **`vault`**: `VaultStore::new(root, Option<BeforeChange>)`, `root`, `ensure_root`,
  `resolve_path`, `resolve_on_disk`, `real_root`, `check_root`, `list`, `read`, `read_bundle_note`,
  `write(input, Bytes, expected)`, `remove(input, expected)`, `rename(from, to)`.
  Types: `ResolvedPath`, `VaultEntry` (serialises in Node's key order), `FileContents`,
  `WriteOutcome { changed }`, `RemoveOutcome`, `RenameOutcome`, `BundleNote`. Also
  `vault_name(root)`. Every error is a `VaultError`.
- **`accounts`**: `Record` (= `serde_json::Map`), `AccountsFile { accounts, sessions,
  unreadable }`. Blocking: `load_accounts`, `save_accounts`, `with_file_lock`.
  Async: `update_accounts(file, FnOnce(&mut AccountsFile) -> Result<Change<T>, _>)`,
  `hash_password`, `verify_password`, `verify_login`, `add_account`,
  `add_account_and_folder`, `set_password`, `set_vault`, `remove_account`, `create_session` (`None`
  when the account has changed since it was verified), `revoke_session`. Pure: `same_email`, `find_account` (an index),
  `verify_password_blocking`, `decode_base64_lenient`, `plain_text`, `session_id`,
  `account_for_session`, `live_sessions`, `account_problems`, `limiter_key`. Types:
  `AttemptLimiter`, `SignInLimiter::{admit, succeed}`, `AccountsCache::{new, file,
  store, forget}`.
- **`feed`**: `EchoFilter` (with `_at` twins for tests), `VaultContext::{new, root,
  store, echo, broadcast, subscribe, listener_count, end_streams, announce_change,
  start_watching}`, `Subscription::next`, `Vaults::{new, primary, vault_for,
  start_watching, end_streams}`.
- **`http`**: `bind(host, port)`, `load_tls(&TlsFiles)`, `serve(listener, tls, state,
  cancel) -> Serving`, `Serving::closed`, `handle(state, Request<B>, peer)`, `Identity`,
  `ResponseBody`, and the constants.
- **`config`**: `run_cli(args) -> i32`, `parse_args`, `Options`, `HELP`, `js_number`,
  `default_dist_dir`, `ConfigPaths`, `home_dir`, `load_or_create_token`, `tighten_mode`,
  `tokens_match`, `generate_token`, plus the prompt, runtime and command helpers.

If an owner needs something another module does not offer, they ask for it. The
other owner adds it, without changing what already exists. Nobody edits another
owner's file to get it.

## 4. How the modules call each other

Calls only go downward:

```
            main.rs
               │
            config ───────────────► accounts (account commands, the start-up check)
               │
             lib.rs: start / RunningServer
               │
             http ─────────────────► accounts (cache, limiter, sessions, scrypt)
               │                     config::tokens_match
               ▼
             feed  (Vaults, VaultContext, Subscription)
               │
               ▼
             vault (VaultStore) ───► history     all of them ──► common
```

- **Start** (`lib::start`, Node's order from cli.md §6):
  1. `ServerState::new` builds `Vaults::new(vault)`, which calls `VaultContext::new`,
     which calls `VaultStore::new(root, hook)`. The hook calls `EchoFilter::note_own_write`.
  2. `primary.store().ensure_root()`.
  3. `http::load_tls`.
  4. `http::bind`.
  5. `vaults.start_watching(shutdown.child_token(), mode)`: after the port is this server's, which is not
     Node's order (cli.md §6).
  6. `http::serve`.
- **A request** (`http::handle`):
  - CORS, then OPTIONS, then static files, then health.
  - Sign-in uses `SignInLimiter::admit`, `AccountsCache::store`, `verify_login`,
    `SignInLimiter::succeed`, `create_session` and `AccountsCache::forget`.
  - Sign-out uses `AccountsCache::store`, `account_for_session`, `revoke_session` and
    `forget`.
  - Identify uses `tokens_match`. If that fails, it uses `AccountsCache::store`,
    `account_for_session` and `Vaults::vault_for(account.vault)`.
  - A change with a body identifies again once the body has arrived, and a bundle while it
    is being sent (http.md §5.2).
  - Each request runs in a task of its own on a `TaskTracker`, so that a change is finished
    and announced although its connection has closed (http.md §11).
  - The vault routes call `identity.context().store().<op>()` and then
    `context.broadcast(&ChangeEvent::…)`, before the response is sent.
- **A watcher report**: notify's thread sends to the context's task over an mpsc
  channel. The task runs `announce_change(rel)` strictly in order. That calls
  `store.resolve_on_disk`, reads the file, consults the echo filter, and broadcasts.
- **A change stream**: `http::events` calls `context.subscribe()` and writes
  `: connected` and the heartbeat `event: ping` / `data: {}`. Then it writes
  `data: <json>` for each `Subscription::next()`, and the heartbeat every 25 s. Every 5 s it calls `identify(credential)` again. The stream ends
  cleanly when the subscription ends, when the check fails or leads to another context,
  or when `state.shutdown` fires.
- **Shutdown**:
  - The CLI removes `runtime.json`, then calls `RunningServer::shutdown()`.
  - `shutdown()` cancels `state.shutdown`. That stops the watchers and the accept loop,
    and it closes idle connections.
  - Then it calls `vaults.end_streams()`. Every subscription ends, so every stream
    writes its last chunk.
  - Then it waits up to 2 s for the connections and the requests under way to finish, and in
    the same 2 s for `vaults.close_histories()`, on a blocking thread, and for a download of the
    language model to let go of its lock (`meaning.let_go()`).
  - The CLI exits 0.
  - The Tauri app calls the same `shutdown()` from `RunEvent::Exit`.

## 5. Threading model

- **One tokio multi-thread runtime.** `config::run_cli` builds it for the binary. In
  Tauri the server runs on Tauri's runtime (`tauri::async_runtime`). The library never
  builds a runtime of its own. Anything it spawns goes on the current one, so `start`,
  `Vaults::vault_for` and `VaultContext::start_watching` must be called from inside a
  runtime.
- **Blocking file work stays off the async threads.**
  - Use `tokio::task::spawn_blocking` with `std::fs`, or `tokio::fs`.
  - `spawn_blocking` is preferred where several calls must act on one handle. Examples:
    `readWithStats`, which reads and `fstat`s through the same `File`, and the atomic
    replace.
  - Never call `std::fs` directly in an async function.
  - There are 512 such threads, and a drive that has stopped answering never gives one back.
    So a request first awaits `Vaults::answers`, one look for each folder however many
    requests wait, before it enters a store operation or a lookup (feed.md §2.2).
- **Per-file locks** (vault.md §10).
  - One static table for the process, from the file's real path to
    `Arc<tokio::sync::Mutex<()>>`, so two stores that reach one file take turns.
  - The guards are taken in sorted key order, and held across the blocking work of a
    write, remove or rename.
  - An entry is dropped from the table when nobody else holds it.
  - Reads, listings and the bundle take no lock.
- **Small shared maps sit behind `std::sync::Mutex` and are never held across an
  `.await`.** These are the echo filter, the listener lists, the folder registry, the
  limiters, and the accounts cache's slot.
- **Accounts file writes run one at a time per resolved file inside the process** (a
  FIFO, as `updateAccounts` does). Across processes they go through `<file>.lock`. The
  lock's sleeps happen on a blocking thread.
- **The history has locks of its own** (`state`, then `logs`), taken inside a file's lock and never
  held while its listener is called. It blocks, so `vault::patient` puts each question on a thread and waits 3 s
  or 10 s: a drive that never answers would keep the file's lock, and every save after it.
  Its first copy, catching up and the daily sweep run on one thread of its own, which ends at `close` or
  `Drop`.
- **scrypt runs on `spawn_blocking`** behind a small semaphore. Each verification costs
  about 32 MiB and 50-100 ms.
- **The watchers.**
  - `notify` calls back on its own thread. The callback only forwards events into a
    tokio mpsc channel.
  - One task per context drains the channel and runs `announce_change` strictly in
    order.
  - The 5 s retry and the folder-identity check are tokio timers.
  - Everything watches the context's cancellation token.
- **The stdin leash** is a plain `std::thread`, never `spawn_blocking`. A blocking read
  on the runtime's blocking pool would keep the runtime from shutting down. EOF or an
  error triggers shutdown. Signals come through `tokio::signal`.
- **Shutdown is one `CancellationToken`** (`ServerState::shutdown`). Every long-running
  task selects on it or on a child of it.

## 6. Dependencies, and why each one

Declared once in `crates/spacelink-server/Cargo.toml`. Versions were checked on
crates.io on 2026-12-21, and each one is the newest stable release. `Cargo.lock` is
committed.

| Crate | Version | Used by | Why |
|---|---|---|---|
| tokio | 1.55.0 | all | runtime, net, timers, signals, `spawn_blocking` |
| tokio-util | 0.7.20 | http, feed, lib | `CancellationToken`, `TaskTracker` |
| hyper | 1.13.1 (`server`, `client`, `http1`) | http, models | HTTP/1.1 server connections, and those to an AI model |
| hyper-util | 0.1.22 (`tokio`) | http | `TokioIo`, `TokioTimer` |
| http-body-util | 0.1.5 | http | `Full`, `BoxBody`, `BodyExt` |
| bytes | 1.12.2 | http, vault | bodies |
| tokio-rustls | 0.26.6 (`ring`, `tls12`) | http | `--tls-cert/--tls-key` |
| rustls-pki-types | 1.16.0 (`std`) | http | PEM parsing (`PemObject`); rustls-pemfile is unmaintained |
| serde / serde_json | 1.0.230 / 1.0.157 (`preserve_order`, `arbitrary_precision`) | all | JSON with insertion-ordered keys, numbers kept as their text |
| ryu-js | 1.0.4 | common | JS `Number#toString` |
| indexmap | 2.15.0 | accounts | the limiter's insertion-ordered map |
| sha2, hex | 0.11.3, 0.4.3 | common, vault, accounts | SHA-256 hex; sha2 0.11 is the one scrypt 0.12 uses |
| scrypt | 0.12.0 (no default features) | accounts | RFC 7914 scrypt via `scrypt::scrypt(…)` and `Params::new(log_n, r, p)` |
| subtle | 2.6.1 | config, accounts | constant-time compares |
| getrandom | 0.4.4 | common | every random byte (tokens, salts, ids, temp names, lock jitter); no `rand` |
| base64 | 0.23.1 | common, accounts | base64url tokens, standard base64 salts and hashes |
| flate2 | 1.1.11 | history | gzip for the kept texts; the default backend, which is Rust only |
| icu_normalizer, icu_properties | 2.4.0 | common, meaning | NFC as `String.normalize` makes it, and the kinds of characters a word ends at |
| ureq, rustls | 3.6.0, 0.23.49 (`ring`, the system's certificates) | meaning | fetching the language model, once |
| rustls-platform-verifier | 0.7.1 | models | the system's certificates for the services of AI models; here already through ureq |
| url | 2.5.9 | http | WHATWG target parsing, `form_urlencoded` queries |
| percent-encoding | 2.3.2 | http | `decodeURIComponent` for static paths |
| notify | 9.0.1 | feed | folder watching on all three platforms (§7.2) |
| socket2 | 0.6.7 | http | dual-stack `::`, backlog 511 |
| if-addrs | 0.16.0 | config | the banner's "same network" addresses |
| crossterm | 0.29.0 (no defaults, `windows`) | config | raw mode for the terminal password prompt |
| windows-sys | 0.101.0 (Windows only) | vault, feed | volume serial and file index (folder identity, same-file checks), reparse tags |
| tempfile (dev) | 3.27.0 | tests | scratch folders |

Left out on purpose:

- axum and tower (§7.1).
- chrono and time. The only date is `YYYY-MM-DD` in `--list-accounts`, which a
  days-to-civil function computes.
- An ICU collator (§7.5).
- `rand`, `uuid`, `regex`, `dirs` and `rpassword`.

`dirs` ignores `USERPROFILE` (accounts.md §1.1). `rpassword` does not fold keys the way
Node does (cli.md §5.6).

## 7. Decisions, with the reasons

### 7.1 Why hyper and not axum

The routing in http.md §4 is not a route table. It is one ordered chain of checks on a
pathname normalised the WHATWG way, and some of the checks run before routing at all
(CORS on every response, OPTIONS on any path, static files on any method). The
connection layer also has to do things that `axum::serve` hides:

- **HTTP/1.1 only.** The SSE response sends `connection: keep-alive`, which is illegal
  on HTTP/2 (tauri.md §7). TLS offers only `http/1.1` over ALPN.
- **A body left unread.** After an oversized body, or a refusal that did not look at the
  body, the server answers, half-closes and drains before it closes. Otherwise Linux resets
  the connection and the answer is lost (http.md §2.4). That needs the socket back after hyper is done with it
  (`Connection::without_shutdown`).
- **Shutdown.** Idle keep-alive connections close at once, busy ones finish, and there
  is a 2 s cap (cli.md §10.1). That is `Connection::graceful_shutdown` per connection,
  with a `TaskTracker`.

hyper's `server::conn::http1` gives all three, and one `handle` function gives the
exact order. axum would add a router that is never used.

### 7.2 Why notify and not a hand-rolled inotify watcher

feed.md §3.3 needs:

- a plain, non-recursive watch on each folder, added and dropped one at a time;
- an error per folder, with ENOSPC told apart from other failures;
- a report when a watched folder itself goes away.

notify 9.0.1 gives all of these on one `RecommendedWatcher`:

- each folder is a `watch(path, RecursiveMode::NonRecursive)` call;
- ENOSPC arrives as `ErrorKind::MaxFilesWatch`, other failures as `ErrorKind::Io` with
  the errno;
- a watched folder that is deleted or moved arrives as an event for the folder's own
  path.

It also gives the same API on macOS (FSEvents) and Windows (ReadDirectoryChangesW),
which a hand-rolled inotify watcher would not. Folders mode could then run everywhere
(feed.md §8, fix 2).

A hand-rolled watcher would mean `unsafe` FFI for Linux alone. It would gain nothing the
spec asks for.

Two notes for the feed owner:

- The watcher must not follow links. The walk `lstat`s each folder before watching it,
  so a link is never handed to notify.
- If notify turns out to miss something the spec needs, report it before working around
  it. The `inotify` crate is already in the dependency tree, through notify.

### 7.3 JSON

`serde_json` with `preserve_order` keeps keys in insertion order, as JavaScript objects
do. Every request body and every `accounts.json` is parsed with `common::js::parse_json`
and never with `serde_json::from_str`, so lone surrogates parse as they do in Node.

With `arbitrary_precision` a number keeps its text, so `1e400` parses as it does with
`JSON.parse` (which gives `Infinity`), and a 21-digit integer is rounded once, by Rust's
correctly rounded parse, where serde_json's own fast path was off in the last digit. Read a
number with `common::js::number` (which gives the infinities that `Number::as_f64` refuses)
and write values with `js::stringify`, which writes a non-finite number as `null` as
`JSON.stringify` does. The feature changes how `Number` goes through serde, so a crate that
joins the workspace and serialises a `serde_json::Value` with another format inherits it;
the Tauri app only speaks JSON. Nesting deeper than 128 levels is still refused: serde_json
recurses, and V8's iterative parser has no counterpart here.

A lone surrogate becomes U+FFFD. That gives the same bytes Node uses wherever bytes
matter (password hashing, file names). The one visible difference: a path or label
holding a lone surrogate comes back as `�`, where Node writes `\udxxx`. No real client
sends one.

Files Node writes with `JSON.stringify(x, null, 2)` are written with
`common::js::stringify_pretty`: `accounts.json`, `server.json` and `runtime.json`. Each
is followed by one `\n` on disk. Response bodies built from known strings and integers
may use `serde_json::to_string`, which gives the same bytes. A body that echoes a value
read from `accounts.json` uses `common::js::stringify` for that value. An example is the
`email` field of `/api/auth/me`.

### 7.4 Numbers and times

- Timestamps are `i64` milliseconds.
- mtimes on the wire are `common::js::math_round` of `secs * 1000 + nanos / 1e6`.
- A number read from a hand-edited file goes back out through
  `common::js::number_to_string`.

### 7.5 Listing order

Node sorts the listing with `localeCompare` (vault.md quirk 6). The port sorts with an
ICU4X `Collator` for the root locale (`icu_collator`), which gives Node's order under
English; most of ICU4X was already in the build through `url`. Names that collate as
equal fall back to code point order. The one difference left is that Node follows the
process locale (`LANG`) and the port does not.

### 7.6 Platform choices

- **Watch mode.** `WatchMode::platform_default()` is Node's choice per platform. The
  feed owner may run the folders-mode bookkeeping on every platform (feed.md §8, fix 2).
- **TLS.** rustls with ring. aws-lc-rs would need cmake and nasm on Windows.
- **The `--dist` default.** The harness and the Tauri app always say where the web app
  is. When `--dist` is left out, `config::default_dist_dir` looks first for the
  repository the binary was built in (the nearest folder above the binary that holds
  `server/index.mjs`, since a cargo build lands in `<repo>/target/<profile>/`) and uses
  its `dist`, the folder Node serves. Otherwise it uses `dist` beside the binary, where
  a packaged copy would keep the web app. The folder need not exist: without it every
  request outside `/api/` answers as Node does without a build.

## 8. Testing rules

- **Unit tests live in the owner's own files** (`#[cfg(test)] mod tests`). Disk tests
  use `tempfile` folders and never touch the real home directory. A test that needs a
  home sets `HOME` and `USERPROFILE` for a child process only. Never set them for the
  test process, because tests run in parallel.
- **Each owner ports the tests that are in-process only in Node.** The black-box suite
  skips those tests for an external server, so nothing else covers them.
  - **cli:** `parse_args` (every flag, every error, `--port` through `js_number`),
    `take_keys`, the piped prompt, the listing format, the banner and the ready line.
  - **vault:** the path validation tables, the `If-Match` matrix for PUT and DELETE,
    the hash cache (no reads on a second listing), the link check, and the same-content
    PUT.
  - **accounts:** the scrypt test vectors, the memory check boundaries, lenient base64,
    the session id vector, the limiter schedule and pruning, the lock (stale takeover,
    timeout), `updateAccounts` ordering, and the rewrite of unknown fields and key order.
  - **feed:** the echo filter's rules (feed.md §4.3, one test each), `announce_change`
    with a fake disk, the per-folder watcher's file sets and `forget`, re-arming, and
    the vanishing-folder case.
  - **http:** target parsing, bearer parsing, the routing order, CORS, `ifMatchOf`,
    `extname`, and the static path mapping. Call `http::handle` with an in-memory
    `Request` to test routes without a socket.
- **Integration is proven by the black-box suite**, which drives the binary exactly as
  the macOS app and the web client do:

  ```sh
  cargo build --release -p spacelink-server
  SPACELINK_SERVER_CMD="$PWD/target/release/spacelink-server" npm run test:server-black-box
  ```

  Left unset, `SPACELINK_SERVER_CMD` runs the same suite against the Node server as a
  program. That is the reference the Rust build must match.
- **Before every commit, in every branch:**

  ```sh
  cargo fmt --check
  cargo clippy --all-targets      # no errors; aim for no warnings
  cargo test
  ```

  When the http owner's module compiles without them, they remove the skeleton's
  `#![allow(dead_code)]` in `http/mod.rs`. The feed owner removes the one on
  `EchoState`.

## 9. Working in parallel without conflicts

- Edit only your own files (§2). Leave `common/`, the manifests, `Cargo.lock`,
  `rustfmt.toml` and `.gitignore` alone.
- Keep the public signatures of §3.2. To add to your public API, add; do not rename or
  remove.
- Run `cargo fmt` with the workspace `rustfmt.toml` before committing.
- Until a module you call is implemented, its functions panic with `todo!`. Test your own
  logic through your own functions, or behind a small seam (a function that takes the
  value the other module would return), rather than waiting.
- Do not add dependencies. If one is truly needed, report it, and it is added on main
  for everyone.
