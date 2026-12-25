# SpaceLink on Tauri 2: feasibility research and integration spec

Key: `tauri`. Date: 2026-12-21. Repository facts are cited at commit `83798f1` of
/home/user/SpaceFore (the commit after f67b534; see README, "Source revision and line numbers").
The first draft of this file was written against c39b3da. This revision moves the server line
references, rewrites the shutdown notes for f67b534's stream ending (§3.3), corrects the scrypt
notes (§7) and the Tailscale row of §4.2, and marks claims nobody has tested yet as unverified.
The research itself, the versions and the CI notes are unchanged.

This file covers the shell around the Rust sync server: how to host it inside a Tauri 2
app on Windows, macOS and Linux, how the webview reaches it, which plugins to use, how
to build installers in CI, and which crate versions to pin. The HTTP API, on-disk formats
and CLI belong to the sibling spec files. They are mentioned here only where the shell
touches them.

Sources are cited as `[S#]` (list at the end). Repository facts are cited as `file:line`.
"Verified" means a doc page or registry said so on 2026-12-21. "Unverified" means the
claim needs a test on a real machine before anyone relies on it.

---

## 0. Verdict

- **It is feasible.** An embedded tokio/axum server inside a Tauri 2 app is an ordinary
  pattern. Tauri already runs a tokio runtime (`tauri::async_runtime`) [S1], so the
  server is a task spawned in `setup`.
- **Recommended UI model:** copy what the macOS app does today. Every PC runs the
  embedded server on `127.0.0.1:<stable port>`. The Tauri window navigates to
  `http://127.0.0.1:<port>/#token=<token>` (macos/Sources/SpaceLinkApp.swift:141-145),
  and the server serves `dist/` as it does now (server/index.mjs:747-750, 1512-1544). The page is
  then an `http://` loopback page, which:
  1. needs no change to the web client (`takeHandoffConnection` only accepts loopback
     origins, src/core/vault/remoteConnection.ts:152),
  2. has no mixed-content problem when it fetches `http://<LAN-IP>:4899` or
     `http://100.x.y.z:4899`, because the page itself is `http`,
  3. starts no Chromium Local Network Access check, because a request from loopback to
     the local network goes from more private to less private [S14], and
  4. keeps one origin per PC, as long as the port stays the same (see §3.4).
- **"Be the sync server"** means rebinding (or starting a second listener) on
  `0.0.0.0:4899` (or a port the user picks), with the same router. Other PCs' apps
  connect to it through the existing "Connect to a server" flow in the web client.
- **Outside access:** keep the server on loopback and use `tailscale serve`. That gives
  a real HTTPS `https://<machine>.<tailnet>.ts.net` address with no port opened to the
  internet (docs/SERVER.md:361-374). Plain `http://100.x.y.z:4899` over Tailscale also
  works from the recommended loopback page model.
- **Five or more PCs:** nothing in the shell limits the number of PCs. §10 lists the
  real limits: SSE connections per origin, inotify watches, and scrypt memory per
  concurrent login.

---

## 1. What this machine has (checked 2026-12-21)

Script: `/tmp/claude-0/s/652249377251/scratchpad/rust-spec/check-tauri-prereqs.sh`
(8 lines, read-only, builds nothing). Output:

| Item | Result |
|---|---|
| rustc / cargo | **1.97.0 / 1.97.0** (rustup 1.28.2). Tauri 2.13.1 needs at least 1.92, so this is fine. |
| node / npm | v22.23.5 / 10.9.9 |
| crates.io sparse index `https://index.crates.io/config.json` | **200, reachable** |
| crates.io API (`/api/v1/crates/tauri`) | 200 |
| npm registry `@tauri-apps/cli` | **200, reachable** |
| GitHub API / github.com (to read tauri-action releases) | **403 from the session proxy.** Not reachable from here, so the tauri-action version below comes from the Tauri docs, not from GitHub. |
| OS | Ubuntu 24.04.5 LTS |
| webkit2gtk-4.1 / javascriptcoregtk-4.1 | 2.52.6 (present) |
| libsoup-3.0 | 3.4.4 (present) |
| gtk+-3.0 | 3.24.41 (present) |
| ayatana-appindicator3-0.1 (tray) | 0.5.90 (present). Legacy `appindicator3-0.1` is missing, which does not matter: Tauri prefers ayatana [S9]. |
| librsvg-2.0 | 2.58.0 (present) |
| openssl (libssl-dev) | 3.0.13 (present) |
| libxdo-dev (`/usr/include/xdo.h`) | present |
| cc, pkg-config, file, wget | present |
| **patchelf** | **MISSING.** The Tauri CI recipe installs it for AppImage bundling [S10]. |
| **xdg-open (xdg-utils)** | **MISSING.** The Tauri CI recipe installs it [S10]. |

Conclusion: `cargo build` of a Tauri app should work here as is. `tauri build` producing
an **AppImage** needs `apt-get install patchelf xdg-utils` first. `.deb` and `.rpm`
bundles do not use patchelf.

---

## 2. Versions to pin (crates.io and npm, 2026-12-21)

Rule: pin `=x.y.z` in `Cargo.toml` for the Tauri family, because the Rust crates, the npm
CLI and `@tauri-apps/api` must stay on matching minor versions. Pin caret (`x.y`) for the
rest and commit `Cargo.lock`.

| Crate / package | Latest stable | MSRV | Notes |
|---|---|---|---|
| `tauri` | **2.13.1** | 1.92 | features: `tray-icon` (needed for the tray [S9]). Also available: `rustls-tls`, `devtools`, `macos-private-api`. |
| `tauri-build` | **2.8.1** | | build-dependency |
| `@tauri-apps/cli` (npm) | **2.13.1** | | must match the `tauri` minor version |
| `@tauri-apps/api` (npm) | **2.13.0** | | only if the page calls IPC. The recommended model needs none (§5.1). |
| `tauri-plugin-single-instance` | **2.5.5** | 1.90 | feature `deep-link` is optional |
| `tauri-plugin-autostart` | **2.7.0** | | |
| `tauri-plugin-window-state` | 2.5.1 | | optional: remembers window size and position |
| `tauri-plugin-opener` | 2.7.3 | | opens external links in the default browser |
| `tauri-plugin-dialog` | 2.9.0 | | vault folder picker |
| `tauri-plugin-log` | 2.10.2 | | optional |
| `tauri-plugin-updater` | 2.14.1 | | optional. Needs `TAURI_SIGNING_PRIVATE_KEY` [S12]. |
| `tauri-plugin-http` | 2.10.0 | | only for option C (§5.3) |
| `axum` | **0.8.9** | 1.80 | |
| `tokio` | **1.55.0** | 1.85 | features: `rt-multi-thread`, `net`, `fs`, `sync`, `time`, `signal`, `macros`, `io-util` |
| `tokio-util` | 0.7.20 | | `CancellationToken` |
| `hyper` | 1.13.1 | | comes in through axum |
| `tower-http` | 0.7.1 | | optional (static files). The Node `serveStatic` behaviour must be matched exactly, so a hand-written handler may be safer. |
| `notify` | **9.0.1** | 1.91 | |
| `notify-debouncer-full` | 0.8.0 | | optional |
| `scrypt` | **0.12.0** | 1.85 | use `default-features = false` and call the raw `scrypt::scrypt(...)` function (§7) |
| `rustls` | 0.23.49 | | for `--tls-cert/--tls-key` |
| `tokio-rustls` | 0.26.6 | | |
| `axum-server` | 0.9.2 | | alternative TLS listener |
| `serde` / `serde_json` | 1.0.230 / 1.0.157 | | |
| `subtle` | 2.6.1 | | constant-time compare (stands in for `timingSafeEqual`) |
| `getrandom` | 0.4.4 | | token and salt bytes (stands in for `randomBytes`) |
| `base64` | 0.23.1 | | |
| `wry` / `tao` | 0.58.2 / 0.38.0 | | transitive only. Do not depend on them directly. |
| `tauri-apps/tauri-action` (GitHub Action) | **`@v1`** | | the current Tauri docs pin `@v1` [S10]. The exact release tag could not be read from here (GitHub returned 403). |

The workspace MSRV is therefore **1.92** (set by `tauri`). Set `rust-version = "1.92"`
in `Cargo.toml`.

---

## 3. Running the embedded server inside Tauri

### 3.1 Crate layout (so the CLI and black-box tests keep working)

```
spacelink-server/        lib crate: router, vault store, accounts, config, watcher
  src/lib.rs             pub async fn run(opts, shutdown: CancellationToken, ready: impl FnOnce(Ready))
  src/bin/spacelink-server.rs   CLI: parse_args (same flags as server/config.mjs:129-262),
                                 --print-ready, SIGINT/SIGTERM, stdin leash
src-tauri/               Tauri app: depends on spacelink-server (lib), no child process
```

- The **CLI binary** must reproduce the Node process contract exactly, because the
  existing macOS app and black-box tests drive it that way. That covers: the ready line
  printed before the banner (server/index.mjs:1845-1854), the discovery file at
  `RUNTIME_FILE` written 0600 after the ready line and removed on shutdown
  (server/index.mjs:1856-1876, 1904-1910), exit on stdin EOF or close when
  `--print-ready` is set (server/index.mjs:1924-1928), and exit 0 on SIGINT or SIGTERM
  (server/index.mjs:1900-1918): open change streams are ended, idle connections closed,
  and a 2 s forced exit is kept only as a fallback (cli.md §10.1).
- The **Tauri app** calls the lib directly. It does not spawn the binary, so there is no
  stdin leash to emulate. The app owns the `CancellationToken`.
- **Option to keep:** the Tauri app could also bundle the CLI as a sidecar
  (`tauri-plugin-shell`) and drive it with `--print-ready`, exactly as SyncServer.swift
  does. That works, but it costs two binaries, sidecar signing on macOS (see
  `TAURI_SKIP_SIDECAR_SIGNATURE_CHECK` [S12]) and a child process to supervise. In-process
  is simpler.

### 3.2 Starting it

Tauri's `setup` hook runs after the app is created and before the event loop starts
[S1]. `tauri::async_runtime::spawn` puts a `Send + 'static` future on Tauri's tokio
runtime and returns a `JoinHandle` [S1]. Pattern:

```rust
struct ServerHandle {
    shutdown: tokio_util::sync::CancellationToken,
    join: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    addr: std::net::SocketAddr,
    token: String,
}

tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| { /* focus main window */ }))  // FIRST [S6]
    .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
    .setup(|app| {
        let shutdown = CancellationToken::new();
        // Bind synchronously inside block_on so the port is known before the window loads.
        let listener = tauri::async_runtime::block_on(
            tokio::net::TcpListener::bind(("127.0.0.1", saved_port_or_0)))?;
        let addr = listener.local_addr()?;   // never trust the requested port; see server/index.mjs:1839-1840
        let router = spacelink_server::router(state, shutdown.clone());
        let s = shutdown.clone();
        let join = tauri::async_runtime::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move { s.cancelled().await })
                .await;
        });
        app.manage(ServerHandle { shutdown, join: Mutex::new(Some(join)), addr, token });
        // then build/navigate the window to http://127.0.0.1:{addr.port()}/#token=…
        Ok(())
    })
```

- **Bind failure** (the saved port is taken): fall back to port 0, and save the new port.
  The web origin then changes, which is a known cost (see §3.4). The macOS app has the
  same fallback.
- `axum::serve` works with a `tokio::net::TcpListener` bound to port 0, and
  `local_addr()` returns the port the OS chose [S3]. It sets `TCP_NODELAY` on every
  accepted connection [S3].

### 3.3 Stopping it cleanly

- `axum::serve(...).with_graceful_shutdown(fut)` stops accepting new connections once
  `fut` resolves. It then **waits for every in-flight connection to finish** before
  returning [S3] (tower-serve `WithGracefulShutdown::run`).
- **Pitfall: SSE never finishes.** `/api/events` is an endless stream
  (server/index.mjs:966-1028). If the stream body does not watch the same
  `CancellationToken`, graceful shutdown hangs for as long as a client stays connected.
  Since f67b534 Node does not wait that out: `shutdown()` calls `endStreams()`
  (server/index.mjs:1188-1199), which ends every open stream cleanly (the final chunk is
  written, so `EventSource` sees an ordinary end and reconnects), and then
  `closeIdleConnections()` (server/index.mjs:1914). A server with open streams therefore
  exits within milliseconds; the 2 s timer (server/index.mjs:1915) only catches a
  connection that will not close. Required in the port:
  1. every SSE body stream must `select!` on `shutdown.cancelled()` and end with a clean
     final chunk, not a reset, so the client reconnects as it does after a Node restart
     (feed.md §5.6), and
  2. there must still be a hard cap like Node's 2000 ms fallback:
     `tokio::time::timeout(Duration::from_secs(2), join)`, and after that just drop or
     exit.
- **Where to trigger it in Tauri:** in `App::run`, on `RunEvent::ExitRequested`
  (cancel, and optionally `api.prevent_exit()` while waiting) or on `RunEvent::Exit`
  [S1]. `App::run` "never returns and exits the process directly when finished" [S1], so
  do the cancel, then a bounded wait with `block_on(timeout(2s, join))`, inside the
  callback. Remove the discovery file there too, if the app writes one.
- **The file watcher** (notify) stops when the `RecommendedWatcher` is dropped. Keep it
  in the server state, and drop it on cancel. This matches
  `controller.abort()` in server/index.mjs:1901.
- **Turning "be the sync server" off while the app keeps running:** keep a separate
  `CancellationToken` for the LAN listener (the `0.0.0.0` one). Cancel only that one and
  keep the loopback listener. Both listeners can serve the same `Router` (axum `Router`
  is `Clone`), so the vault state and the SSE listener set stay shared.

### 3.4 Port and origin stability (do not skip this)

localStorage, IndexedDB and the remembered "connect to server" settings are stored per
origin, which includes the port (macos/Sources/SyncServer.swift:155-159). The Tauri app
must therefore:
- save the port it got (for example in the app config dir as `{"port": N}`) and ask for
  the same one next launch, and
- fall back to 0 only on `AddrInUse`.

Windows adds a twist: WebView2 keeps per-origin storage in the app's own user-data
folder, so an `http://127.0.0.1:P` origin in Tauri does not share storage with the same
origin opened in Edge. That is fine, but it means the Tauri app and a browser tab are
two separate "devices" to the sync server.

### 3.5 Token and handoff

The page reads the token from `#token=` and only trusts it on a loopback origin
(src/core/vault/remoteConnection.ts:130-153). The Tauri app should generate a fresh
token per launch, exactly like SyncServer.swift (`freshToken`, `--token`), or reuse
`~/.spacelink` token storage when it acts as the CLI does. It should build the URL as
`http://127.0.0.1:{port}/#token={percent-encoded token}`. That is the same format as
SpaceLinkApp.swift:141.

---

## 4. Webview origin per OS, and mixed content

### 4.1 The origin of a *bundled* frontend (not the recommended model)

| OS | Webview | Origin of bundled assets | Source |
|---|---|---|---|
| macOS | WKWebView | `tauri://localhost` | [S2] `protocol::origin()` |
| Linux | WebKitGTK 4.1 | `tauri://localhost` | [S2] |
| Windows | WebView2 (Chromium) | **`http://tauri.localhost`** by default in Tauri 2. It is `https://tauri.localhost` only if `app.windows[].useHttpsScheme = true` (since 2.1.0). | [S4][S5] |

- The task text assumes `https://tauri.localhost` on Windows. That was **Tauri 1**. In
  Tauri 2 the default is `http://` [S5]. Changing `useHttpsScheme` between releases moves
  IndexedDB, cookies and localStorage to a new location, and the app loses access to the
  old data [S4].
- If the bundled-frontend model were used, the sync server's CORS already reflects any
  `Origin` (server/index.mjs:730-740). So `tauri://localhost` and `http://tauri.localhost`
  get `access-control-allow-origin: <that origin>`, and CORS itself would not block it.
  The Rust port must keep reflecting the origin verbatim, including non-http schemes
  such as `tauri://localhost`.

### 4.2 Is `fetch`/`EventSource` from that origin to `http://<LAN>` blocked as mixed content?

| Page origin | Target `http://192.168.x.y:4899` / `http://100.x.y.z:4899` | Evidence |
|---|---|---|
| `http://tauri.localhost` (Windows default) | **Not mixed content**, because the page is http. Chromium Local Network Access (LNA) is **off by default in WebView2** (`msWebViewAllowLocalNetworkAccessChecks` is needed to turn it on, as of runtime 159 prerelease, Nov 2026) [S13]. | verified (docs) |
| `https://tauri.localhost` (`useHttpsScheme: true`) | **Blocked as mixed content.** The Tauri docs say outright that https here "will NOT allow mixed content when trying to fetch http endpoints" [S4]. | verified (docs) |
| `tauri://localhost` (macOS, Linux) | **Conflicting evidence. Treat it as UNVERIFIED and test on a real Mac.** The Tauri config doc implies the `<scheme>://localhost` protocols on macOS and Linux *do* allow fetching `http` endpoints [S4]. One Tauri 2 project's architecture doc reports a LAN-IP `http` RPC "blocked as mixed content" from the "secure `tauri://localhost` webview", and works around it by relaying through Rust with reqwest [S15]. | conflicting |
| `http://127.0.0.1:P` (recommended model, all OSes) | **Not mixed content** (page is http). **No LNA check**: LNA only checks requests going from a less private to a more private address space (public → local → loopback). A loopback page talking to local or public addresses is going the other way [S14]. Tailscale's `100.64.0.0/10` (carrier-grade NAT) **is** in the LNA "local" space, in both the WICG spec table and Chromium's `ip_address_space_util.cc` [S26]; a loopback page calling it still goes toward the less private side, so the conclusion holds. A page served from a **public** origin that calls a `100.x` server does get the LNA prompt (Chrome 142 and later) [S26]. | verified (spec docs) |
| `https://<x>.ts.net` (Tailscale serve, the web client opened in a browser) | Same-origin to the server, so nothing is cross-origin at all. | — |

- The CORS preflight matters for every cross-origin model. The web client sends
  `authorization`, `content-type`, `if-match`, `x-spacelink-client` and
  `x-spacelink-device`, so preflights happen. The server must answer `OPTIONS` with 204
  and the full header list (server/index.mjs:730-745). This is identical in all models,
  except the recommended one when the remote server is the same origin.
- **EventSource across origins:** `new EventSource(url)` without `withCredentials` sends
  no cookies and needs `access-control-allow-origin` on the response. The Node server
  sets it on every response that has an `Origin` header (server/index.mjs:730-731), and that
  includes `/api/events`. The port must do the same. Putting a CORS layer only on
  non-streaming routes would break cross-device live sync silently.

### 4.3 macOS-specific network gates (all models)

- **App Transport Security:** WKWebView loads from an `http://` IP need
  `NSAppTransportSecurity > NSAllowsLocalNetworking = true`. The existing macOS app
  already sets it (macos/Info.plist). Since macOS 14, ATS no longer allows IP-address
  connections by default without it [S16]. Put this key in `src-tauri/Info.plist`, which
  Tauri merges into the bundle [S11].
- **Local Network privacy (macOS 15+):** the first time the app connects to a LAN
  address, macOS shows an "allow to find devices on your local network" alert. Until the
  user answers, the system blocks local-network operations. Launchd *agents* are not
  exempt [S17]. Add `NSLocalNetworkUsageDescription` to `src-tauri/Info.plist` [S11][S18].
  A client PC's first connection to `http://192.168.1.20:4899` will trigger this.
  Loopback (`127.0.0.1`) does not. Tailscale `100.x` addresses go through the utun
  interface. Whether they trigger it is unverified.
- **Application firewall:** binding `0.0.0.0` makes macOS ask "accept incoming network
  connections?" (and Windows Defender Firewall shows its own prompt on first listen;
  unverified). An
  unsigned or ad-hoc-signed app may ask again after every update, because the firewall
  keys on the code signature. This is unverified for ad-hoc signatures, but expect it.

---

## 5. UI options compared

### 5.1 Option B, recommended: navigate the window to the embedded server's loopback URL

- Window config: create the window in `setup` with
  `WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))`.
  `WebviewUrl::External` must be `http` or `https` [S7]. Alternatively, create it with a
  tiny bundled "starting…" page and then call `window.navigate(url)` [S7].
- **Capabilities / remote domains: none are required** as long as the page never calls
  Tauri IPC. After navigating to a remote URL, the IPC ACL origin changes: "the webview
  can only execute commands allowed by a capability whose `remote` context matches it"
  [S7]. With no IPC calls, nothing needs allowing. Keep all native features (tray,
  autostart toggle, "be the sync server" toggle, folder picker) on the Rust side:
  tray menu items plus a small native settings window, or a bundled local page that does
  use IPC.
- If the web page *must* call IPC (for example a "Be the sync server" switch inside the
  React UI), add a capability with a `remote` block [S8]:
  ```json
  { "identifier": "loopback-ui", "windows": ["main"],
    "remote": { "urls": ["http://127.0.0.1:*"] },
    "permissions": ["core:default", "autostart:allow-enable", "autostart:allow-disable", "autostart:allow-is-enabled"] }
  ```
  The `urls` entries are URL patterns. Check the port-wildcard syntax against
  `gen/schemas/remote-schema.json` when building (unverified). Security note: any page
  served on that origin gets those commands. Because the server serves only `dist/`,
  that is acceptable. Never list a LAN or ts.net origin there.
- **Navigation policy:** mirror SpaceLinkApp.swift:265-279. Allow only `127.0.0.1`,
  `localhost`, `about:`, `blob:` and `data:`, and open everything else in the default
  browser. In Tauri use `WebviewWindowBuilder::on_navigation(|url| …)`: return `false` to
  cancel, and hand the URL to `tauri-plugin-opener`. Downloads (Markdown export, the
  `/api/bundle` zip) need `on_download` handling on Linux and Windows. The macOS wrapper
  uses `WKDownload` (SpaceLinkApp.swift:319-347).
- **Client-only PCs** (they never host): they still run the loopback server, for their
  own local vault and to serve the UI. Then they use "Connect to a server" in the UI. A
  minimal alternative is a `--serve-ui-only` mode that serves `dist/` without opening a
  vault. That would be a **new** flag the Node server does not have, so keep it Tauri-only
  and do not add it to the CLI.

### 5.2 Option A: bundled frontend at `tauri://localhost` / `http://tauri.localhost`

Not recommended:
- `takeHandoffConnection` refuses non-loopback origins (remoteConnection.ts:152), so the
  token handoff needs a client change (for example passing the token through IPC).
- Mixed content on macOS and Linux is unverified (§4.2).
- `useHttpsScheme` would need to be locked forever [S4].
- The app's own vault would need a loopback server anyway, because the client only knows
  "browser vault", "directory vault" and "remote vault".

### 5.3 Option C: route the web client's network calls through `tauri-plugin-http`

The plugin's `fetch` runs in Rust (reqwest), so neither CORS nor mixed content applies.
The URL must be allowed by the plugin's scope (`allow`/`deny` URL patterns; deny wins)
[S19]. Response bodies stream chunk by chunk over IPC [S19], so an SSE reader built on
`response.body.getReader()` is possible. **But `EventSource` is not covered**: the
client's `new EventSource(...)` (remoteVault.ts:462) would have to be rewritten. Use this
only if Option B is rejected.

---

## 6. Plugins

### 6.1 Single instance

- `tauri-plugin-single-instance` 2.5.5. **Register it first** among plugins. Plugins run
  in the order they are added, and a second instance must be detected before the rest of
  setup runs [S6]. Getting this wrong means the second launch binds or loses the port
  and opens a second watcher on the same vault before it notices.
- Callback signature: `init(|app, argv: Vec<String>, cwd: String| …)` [S6]. Use it to
  `unminimize()` / `show()` / `set_focus()` the main window.
- This plugin is what stops two app instances from fighting over the saved port (§3.4)
  and over the same vault. It does **not** stop a CLI `spacelink-server` and the app from
  sharing a vault. That case already exists today and is out of scope.

### 6.2 Tray

- Cargo feature `tauri = { features = ["tray-icon"] }` [S9]. API: `TrayIconBuilder::new()`
  with `.menu(&menu)`, `.on_menu_event(|app, event| match event.id().as_ref() {...})` and
  `.on_tray_icon_event(...)` [S9]. Quit with `app.exit(0)` [S9]. That raises
  `RunEvent::ExitRequested`/`Exit`, which is where the server shutdown in §3.3 happens.
- `app.exit(0)` ends the web views without a word to their pages, and closing a window does
  too: no `beforeunload`. So every way out first goes through `src-tauri/src/leave.rs`,
  which sends the pages that event and waits until none asks for a moment more.
- Suggested menu: "Open SpaceLink", "Be the sync server" (check item), "Copy address for
  other PCs" (each LAN IP, from the `localAddresses()` equivalent, server/index.mjs:268-279, 1888-1890),
  "Copy token", "Start at login" (check item), "Quit".
- Close-to-tray: handle `WindowEvent::CloseRequested { api, .. }` with
  `api.prevent_close(); window.hide()`. That keeps the server running for the other PCs
  while the window is closed.
- **Linux:** the tray uses libayatana-appindicator (`TAURI_LINUX_AYATANA_APPINDICATOR=1`
  forces it [S12]). GNOME without the AppIndicator extension shows **no tray at all**, so
  the app must stay reachable without the tray (reopen through single-instance).
  Left-click events are not delivered on Linux appindicator, only the menu works
  (unverified for 2.13).

### 6.3 Autostart

- `tauri-plugin-autostart` 2.7.0: `init(macos_launcher: MacosLauncher, args: Option<Vec<&'static str>>)`
  [S6]. `MacosLauncher::LaunchAgent` (default, a plist in `~/Library/LaunchAgents`) or
  `AppleScript` (a login item through System Events) [S6]. There is no `SMAppService`
  variant in this version [S6].
- Pass an argument such as `--hidden` so a login launch starts in the tray without a
  window. That matters for the server PC.
- macOS note: a LaunchAgent counts as a launchd *agent*, so it is subject to the Local
  Network privacy alert [S17] (§4.3).

---

## 7. Notes the server port needs from the platform docs

These belong to the server spec, but they come from the library research done here.

- **scrypt (verify existing hashes):** Node stores `salt` (base64 of 16 random bytes),
  `hash` (base64 of the 64-byte output) and `kdf: {N, r, p, keylen}` = `{32768, 8, 1, 64}`
  (server/accounts.mjs:51, 317-325). If `kdf` is absent, those values are used
  (accounts.mjs:340). If `kdf` is present but lacks `N`, `r` or `p`, Node's `scrypt` fills
  **its own** defaults for the missing ones, **N=16384, r=8, p=1**, not the values above,
  and verifies normally. An explicit `null`, or a missing `keylen`, throws and gives
  `false`. accounts.md §3.9 has the full table and test vectors. Rust: `scrypt::Params::new(log_n: u8, r: u32, p: u32)` takes
  **log2(N)**, not N [S20]. So `N=32768` becomes `log_n = 15`. A stored `N` that is not a
  power of two must fail verification, as Node's call would throw and be caught as
  `false` (accounts.mjs:349-352). Call the raw `scrypt::scrypt(password_utf8, salt_bytes, &params, &mut out[..keylen])`.
  The output length comes from the buffer, and any length set in `Params` is ignored
  [S20]. Compare with `subtle::ConstantTimeEq` after checking the lengths match
  (accounts.mjs:348-349).
- **scrypt memory cap:** Node passes `maxmem: 96 MiB` (accounts.mjs:51, 346). OpenSSL
  rejects a record when `128*r*(N+2) + 128*r*p > 100663296`, and Node turns that into
  `false`. Examples: `N=65536, r=12` is rejected although `128·N·r` is exactly 96 MiB;
  `N=65536, r=11` passes; `N=32768, r=24` is rejected and `r=23` passes; `N=1` and `N=3`
  are rejected (N must be a power of two greater than 1). RustCrypto's `scrypt` has **no
  maxmem**, so a hand-edited `accounts.json` with `N=2^30` would allocate 1 TiB and abort
  the server. The port must apply exactly that formula, in 128-bit or checked arithmetic,
  after filling the defaults and before calling `scrypt`, and return false when it fails.
  This is a port risk, not a Node bug (accounts.md §3.9).
- **scrypt is CPU-bound** (about 32 MiB and tens of ms per hash). Run it in
  `tokio::task::spawn_blocking`. With the `parallel` feature, ROMix uses rayon [S20],
  which is pointless at `p=1`, so leave it off.
- **notify 9.0.1:** `RecommendedWatcher` is inotify on Linux, FSEvents on macOS and
  ReadDirectoryChangesW on Windows [S21]. Node uses a native recursive watch on
  macOS/Windows and per-folder watches on Linux (server/index.mjs:468; feed.md §3.3). notify's inotify
  backend with `RecursiveMode::Recursive` adds one watch per directory itself, which is
  the same per-folder strategy. Behaviour differences the port must absorb [S22]:
  - inotify: a rename inside the watched tree arrives as `Modify(Name(From))` plus
    `Modify(Name(To))`, with the same tracker id. A rename out of the tree arrives as
    `Remove`. A queue overflow produces a `Rescan` flag, and on that the port must do a
    full rescan or broadcast.
  - FSEvents: every rename is `Modify(Name(Any))`, and coalesced events produce
    `Rescan`. A removed watched root keeps being watched by path.
  - Treat `Rescan` as "the change stream may have missed things". That is the same
    situation the latest commit fixes on the client side ("Catch up after a dropped
    change stream").
- **SSE headers:** Node writes `content-type: text/event-stream; charset=utf-8`,
  `cache-control: no-store`, `connection: keep-alive`, `x-accel-buffering: no`, then the
  `: connected\n\n` comment, then the heartbeat `event: ping\ndata: {}\n\n` at once and every
  25 000 ms (`SSE_PING_MS`; feed.md §5.2).
  **Port risk:** if the Rust listener ever speaks HTTP/2 (axum `serve` can, or TLS with
  ALPN h2), the `connection` header is illegal there (RFC 9113 §8.2.2); whether hyper
  rejects or strips it is unverified.
  Either serve HTTP/1.1 only (as Node's `http`/`https` modules do) or leave `connection`
  out on h2.

---

## 8. Building installers with GitHub Actions

### 8.1 Workflow (from the current Tauri docs [S10])

```yaml
name: publish
on: { workflow_dispatch: {}, push: { branches: [release] } }
jobs:
  publish-tauri:
    permissions: { contents: write }
    strategy:
      fail-fast: false
      matrix:
        include:
          - { platform: macos-latest,   args: '--target aarch64-apple-darwin' }
          - { platform: macos-latest,   args: '--target x86_64-apple-darwin' }
          - { platform: ubuntu-22.04,   args: '' }
          - { platform: windows-latest, args: '' }
    runs-on: ${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v7
      - if: startsWith(matrix.platform, 'ubuntu')
        run: |
          sudo apt-get update
          sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf xdg-utils
      - uses: actions/setup-node@v6
        with: { node-version: lts/*, cache: npm }
      - uses: dtolnay/rust-toolchain@stable
        with: { targets: "${{ matrix.platform == 'macos-latest' && 'aarch64-apple-darwin,x86_64-apple-darwin' || '' }}" }
      - uses: swatinem/rust-cache@v2
        with: { workspaces: './src-tauri -> target' }
      - run: npm ci
      - uses: tauri-apps/tauri-action@v1
        env: { GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}' }
        with:
          tagName: app-v__VERSION__
          releaseName: 'SpaceLink v__VERSION__'
          releaseDraft: true
          prerelease: false
          args: ${{ matrix.args }}
```

- `ubuntu-22.04` is deliberate. An AppImage built on an older glibc runs on more
  distros. `ubuntu-22.04-arm` exists only for public repos [S10].
- The docs install `libappindicator3-dev` in CI, while the prerequisites page installs
  `libayatana-appindicator3-dev` [S10]. Either is probably fine; that Tauri picks
  whichever is present is unverified.
- `beforeBuildCommand` in `tauri.conf.json` should run `npm run build`, so `dist/` exists
  before bundling. The Rust server must find `dist/` inside the bundle: list it as a
  `bundle.resources` entry and resolve it through `app.path().resource_dir()`. Node
  resolves `dist/` relative to its own file (SyncServer.swift:171 comment).

### 8.2 What each OS needs, and what happens unsigned

| OS | Outputs | Runtime needs | Signing | Unsigned result |
|---|---|---|---|---|
| **Windows** | `.msi` (WiX), `-setup.exe` (NSIS) | WebView2 runtime. `bundle.windows.webviewInstallMode`: `downloadBootstrapper` (default, needs internet), `embedBootstrapper` (+~1.8 MB), `offlineInstaller` (+~127 MB, no internet needed), `fixedRuntime` (+~180 MB), `skip` [S23]. Windows 10/11 usually already have WebView2. | OV certificate with signtool, Azure Key Vault, or Azure Artifact Signing through `bundle.windows.signCommand` with `%1` [S24]. | It runs, but **SmartScreen warns** when the file came from a browser. **Windows 11 with Smart App Control on blocks unsigned unknown apps outright**, and the user can only turn Smart App Control off entirely [S24]. The app uses `embedBootstrapper`: `offlineInstaller` made each installer about 290 MB in practice. |
| **macOS** | `.app`, `.dmg` | WKWebView (built in). Default minimum macOS 10.13 [S11]. | `APPLE_CERTIFICATE` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`. Notarization through `APPLE_ID` + `APPLE_PASSWORD` (app-specific) + `APPLE_TEAM_ID`, or `APPLE_API_KEY` + `APPLE_API_ISSUER` (+ `APPLE_API_KEY_PATH`) [S12][S25]. Notarization is required with a Developer ID Application certificate [S25]. `hardenedRuntime` defaults to true [S11]. | Without any signature, an Apple Silicon download from GitHub Releases shows as **"damaged"**. Configure an **ad-hoc identity `-`** to avoid that [S10][S25]. Even ad-hoc signed, users must still allow the app in **Privacy & Security** [S25]. |
| **Linux** | `.deb`, `.rpm`, `.AppImage` | webkit2gtk-4.1, libsoup-3, ayatana-appindicator for the tray (deb/rpm declare these as dependencies; AppImage bundles most). | Optional: RPM GPG signing through `TAURI_SIGNING_RPM_KEY` [S12]. | Works. No OS gate. |

- The updater (optional) signs update bundles with `TAURI_SIGNING_PRIVATE_KEY` and its
  password [S12]. That is a separate key from OS code signing.
- Universal macOS binaries: the docs build two separate targets. `--target universal-apple-darwin`
  is the alternative (not checked here).

---

## 9. Configuration checklist (`src-tauri/tauri.conf.json`, abridged)

```jsonc
{
  "productName": "SpaceLink",
  "identifier": "app.spacelink.desktop",          // pick once and never change it: data dirs key on it
  "build": { "beforeBuildCommand": "npm run build", "frontendDist": "../dist" },
  "app": {
    "windows": [],                                 // create "main" in setup with WebviewUrl::External
    "security": { "csp": null }                    // the page is served by our server, which sets its own headers
    // do NOT set useHttpsScheme (it only matters to bundled assets; see §4.1)
  },
  "bundle": {
    "active": true,
    "targets": ["msi", "nsis", "dmg", "app", "deb", "rpm", "appimage"],
    "resources": { "../dist/": "dist/" },
    "windows": { "webviewInstallMode": { "type": "embedBootstrapper" } },
    "macOS": { "signingIdentity": "-", "minimumSystemVersion": "11.0" }
  }
}
```

`src-tauri/Info.plist` (merged [S11]): `NSAppTransportSecurity/NSAllowsLocalNetworking = true`
and `NSLocalNetworkUsageDescription = "SpaceLink connects to the sync server on your network."`.

---

## 10. Five or more PCs: what actually limits it

1. **SSE connections per origin.** Each open SpaceLink tab or window holds one
   `EventSource`. Browsers cap HTTP/1.1 connections at about 6 per origin, so one PC with
   5 or more SpaceLink tabs on the same server starves its own `fetch` calls (the figure of
   about 6 is unverified for WebView2 and WKWebView). Each Tauri window is one connection,
   so this does not limit the number of PCs. HTTP/2 over TLS removes the cap; whether
   Tailscale serve speaks h2 to the browser is unverified.
2. **Server side:** each SSE client costs one task, one 25 s timer and a periodic
   credential re-check every 5 s (`REVOCATION_CHECK_MS`, server/index.mjs:84, 977-1021).
   That is trivial for tens of PCs. The
   broadcast fan-out is O(clients) per change.
3. **scrypt per login:** 32 MiB × concurrent logins. Ten PCs signing in at the same time
   use about 320 MiB briefly. Put logins behind a small semaphore (for example 4), in
   `spawn_blocking`.
4. **inotify watches (Linux server):** one watch per vault folder.
   `fs.inotify.max_user_watches` defaults to roughly 8k on older kernels, and newer
   kernels scale it with RAM (both unverified; check the target distros). A vault with very many folders on a Linux host can hit
   `ENOSPC` when watching. Report it, and fall back to polling.
5. **Network reach:** LAN only works when every PC is on the same subnet and the host
   firewall allows the port (§4.3). From outside, every PC needs Tailscale (or a
   Cloudflare Tunnel, docs/SERVER.md:376). Never forward a port (docs/SERVER.md:355-359).

---

## 11. Port risks, and one documentation fix

These are not Node bugs, so none of them needs a matching Node change. Item 1 is a fix to
docs/SERVER.md; the rest are traps for the port.

1. **Documentation fix (docs/SERVER.md):** docs/SERVER.md:366-369 tells users to run the server with
   `--host 0.0.0.0` *and* `tailscale serve --bg 4899`. `tailscale serve` proxies to
   `127.0.0.1:<port>`, so `0.0.0.0` is not needed for it and also exposes plain HTTP on
   every interface (LAN, any public Wi-Fi). For the Tauri app: keep the loopback bind for
   Tailscale serve, and bind `0.0.0.0` only when "share on this network" is on.
2. **Port risk:** the graceful shutdown hang with open SSE streams (§3.3). Since f67b534
   Node ends the streams itself (`endStreams`, server/index.mjs:1188-1199, then
   `closeIdleConnections`, :1914) and keeps the 2 s `process.exit` (:1915) only as a
   fallback. The port must do both.
3. **Port risk:** the missing scrypt `maxmem` (§7).
4. **Port risk:** HTTP/2 combined with the `connection: keep-alive` SSE header (§7).
5. **Port risk:** CORS headers must also go on SSE responses and on error responses
   (401/404/500). Node sets them before routing, on every response that has `Origin`
   (server/index.mjs:730-740). An axum `CorsLayer` behaves differently: it adds
   `access-control-allow-credentials` rules, rejects some preflights with 4xx instead of
   204, and does not reflect non-http schemes unless configured. So hand-write the four
   headers exactly as Node does: allow-origin echoes the request's `Origin` verbatim,
   `vary: Origin`, allow-headers `authorization, content-type, if-match, x-spacelink-client, x-spacelink-device`,
   allow-methods `GET, PUT, POST, DELETE, OPTIONS`, expose-headers
   `etag, x-spacelink-mtime, retry-after`, max-age `600`. Answer every `OPTIONS` (any
   path) with 204 and no body, **before** auth (server/index.mjs:741-745).
6. **Platform risk:** the Windows Tauri origin default changed between Tauri 1 and 2
   (`https` → `http`) [S5]. Anyone following an old tutorial will set `useHttpsScheme`
   and break LAN `http` fetches [S4].
7. **Unverified:** mixed content from `tauri://localhost` on macOS/Linux (§4.2). That is
   the main reason to choose Option B.

---

## 12. Sources

- [S1] docs.rs `tauri`: `async_runtime::spawn`, `Builder::setup`, `App::run` / `RunEvent::ExitRequested`, `Manager::manage`. https://docs.rs/tauri/latest/tauri/async_runtime/index.html, https://docs.rs/tauri/latest/tauri/struct.App.html, https://docs.rs/tauri/latest/tauri/struct.Builder.html
- [S2] tauri source `crates/tauri/src/protocol/mod.rs` `origin()` and `Builder::register_uri_scheme_protocol` docs (origin per platform). https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/protocol/mod.rs
- [S3] axum examples graceful-shutdown and sse; tower-serve `serve.rs` and `listener.rs`. https://github.com/tokio-rs/axum
- [S4] Tauri config reference, `useHttpsScheme` (default false; https does not allow mixed content; data-location warning). https://tauri.app/reference/config/
- [S5] Migrating from Tauri 1: "New origin URL on Windows" (`http://tauri.localhost`). https://tauri.app/start/migrate/from-tauri-1/
- [S6] plugins-workspace: single-instance README and `lib.rs` (register first); autostart `lib.rs` (`init`, `MacosLauncher`). https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins
- [S7] docs.rs `tauri::webview::Webview::navigate` (IPC ACL origin changes on remote navigation); `WebviewUrl::External` (http/https only). https://docs.rs/tauri/latest/tauri/webview/struct.Webview.html, https://docs.rs/tauri/latest/tauri/enum.WebviewUrl.html
- [S8] Tauri capabilities, `remote.urls`. https://tauri.app/security/capabilities/, https://tauri.app/reference/acl/capability/
- [S9] Tauri system tray guide (`tray-icon` feature, `TrayIconBuilder`). https://tauri.app/learn/system-tray/
- [S10] Tauri GitHub pipeline guide (tauri-action@v1 workflow, apt packages, ad-hoc signing note). https://tauri.app/distribute/pipelines/github/; prerequisites https://tauri.app/start/prerequisites/
- [S11] macOS application bundle (Info.plist merge, minimumSystemVersion, hardenedRuntime). https://tauri.app/distribute/macos-application-bundle/
- [S12] Tauri environment variables (APPLE_*, TAURI_SIGNING_*, TAURI_LINUX_AYATANA_APPINDICATOR). https://tauri.app/reference/environment-variables/
- [S13] Microsoft Learn: WebView2 prerelease SDK 1.0.3848 (LNA off by default) and 1.0.4392 (LocalNetwork/LoopbackNetwork permissions, still opt-in, Nov 2026). https://learn.microsoft.com/microsoft-edge/webview2/release-notes/sdk/1-0-4392-prerelease
- [S14] Chrome "Local Network Access" guidance (address-space lattice, checks only toward more private). https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access; MDN https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Local_network_access
- [S15] openhuman `tauri-shell.md` (LAN `http` from `tauri://localhost` reported as mixed content). https://github.com/tinyhumansai/openhuman/blob/main/gitbooks/developing/architecture/tauri-shell.md
- [S16] Apple: NSAllowsLocalNetworking. https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking
- [S17] Apple TN3179, Understanding local network privacy (macOS 15; launchd agents not exempt). https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy
- [S18] Apple: NSLocalNetworkUsageDescription. https://developer.apple.com/documentation/BundleResources/Information-Property-List/NSLocalNetworkUsageDescription
- [S19] plugins-workspace http `guest-js/index.ts`, `commands.rs`, `scope.rs`. https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/http
- [S20] RustCrypto password-hashes, `scrypt::Params::new`, `scrypt::scrypt`. https://github.com/RustCrypto/password-hashes
- [S21] notify `lib.rs` (`RecommendedWatcher` per platform). https://github.com/notify-rs/notify
- [S22] notify wiki, "The Event Guide" (inotify and FSEvents rename/Rescan behaviour). https://github.com/notify-rs/notify/wiki/The-Event-Guide
- [S23] Tauri Windows installer (`webviewInstallMode`). https://tauri.app/distribute/windows-installer/
- [S24] Tauri Windows code signing (SmartScreen, Smart App Control, signCommand). https://tauri.app/distribute/sign/windows/
- [S25] Tauri macOS code signing (notarization, ad-hoc `-`). https://tauri.app/distribute/sign/macos/
- [S26] WICG Local Network Access spec, address-space table (100.64.0.0/10 is local); Chromium `services/network/public/cpp/ip_address_space_util.cc`; WICG/local-network-access issue #56 (prompt for public-to-CGNAT). https://wicg.github.io/local-network-access/
- Registry data: crates.io API `/api/v1/crates/<name>` and npm `registry.npmjs.org/<pkg>/latest`, both queried 2026-12-21.
