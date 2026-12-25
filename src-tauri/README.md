# SpaceLink desktop app

One installable app per PC (Windows, macOS, Linux), built with Tauri 2. It runs
the Rust sync server (`crates/spacelink-server`) inside the app, with no Node and
no sidecar, and shows the web app from that server in its window. The design
follows docs/rust-port/tauri.md, Option B (§5.1).

## Using it on several PCs

1. Install the app on every PC.
2. On the PC that keeps the notes, choose the notes folder and "This PC keeps
   the notes". In settings (File → Settings…, Ctrl+, or Cmd+,, or the tray),
   turn on **Share with other PCs**. The settings window then shows each
   address other PCs can use (`http://<ip>:4899`; Tailscale addresses are
   marked) and the access token, with Copy buttons.
3. On every other PC, choose "This PC uses another PC's notes". In the
   SpaceLink window, click the vault name in the bottom-left corner, choose
   **Connect to a server**, and paste the address and the token. The web app
   remembers the connection.

Away from home, install Tailscale on the PCs and use the address marked
Tailscale. Never forward the share port on a router.

## What it does

- **Loopback server.** At start the app serves the notes folder on
  `127.0.0.1:<port>`. The port is saved and reused, because the web app's
  origin, and everything it remembers, includes it. Only when the saved port is
  taken does the app take one the system picks, and it saves that one. The
  first launch asks for 4898, below every system's ephemeral port range.
- **Main window.** It opens `http://127.0.0.1:<port>/#token=<token>` when this PC
  keeps the notes, and `http://127.0.0.1:<port>/` when it uses another PC's
  notes. The web app accepts a `#token=` only on a loopback origin
  (src/core/vault/remoteConnection.ts). The window has no Tauri IPC
  capability, but for printing on macOS (below). It navigates only within its own origin (plus `about:`, `blob:`,
  `data:`), sends web and mail links to the default browser, and saves
  downloads to the Downloads folder without overwriting.
- **Sharing** adds a second listener on `0.0.0.0:<share port>` (default 4899)
  over the same server state, with its own stop token, so it can be turned off
  while the window keeps working. If the port is taken, the settings window
  says so.
- **Token.** It is generated once (32 bytes from the system's CSPRNG, 43
  characters) and kept, because other PCs store it. "Make a new token" restarts
  the server on the same port with a new token, which signs every other PC out,
  and hands the new token to the window.
- **Tray and closing.** The tray menu has Open SpaceLink, Settings… and Quit.
  While sharing is on and the tray exists, closing the window keeps the app in
  the tray. Otherwise closing quits. A second launch always brings the window
  back (`--settings` opens settings). "Start when I sign in" starts the app
  with `--hidden`; with sharing on it then starts in the tray only.
- **Quitting** (menu, tray, Ctrl+Q, SIGTERM or SIGINT) stops sharing and the
  server, each within 2 s.

- **AI memory.** `spacelink-desktop mcp` is the same program without a window: a
  Model Context Protocol server over standard input and output, which AI apps
  start by themselves (`src/assistant.rs`, and `crates/spacelink-memory` for what
  it does). `spacelink-desktop memory …` answers one question and ends, for AI
  apps without that protocol. Both read `settings.json` for every call and never
  write it. While
  the app runs it goes through the app's loopback server; while the app is closed
  it runs one of its own. `assistant.lock` beside the settings keeps all of them
  in turn: an AI app holds it for each change, and the app while its server
  starts, stops or moves, so that never two servers write to the folder.

## Settings file

`settings.json` in the app config folder (`~/.config/md.spacelink.desktop/` on
Linux, `~/Library/Application Support/md.spacelink.desktop/` on macOS,
`%APPDATA%\md.spacelink.desktop\` on Windows), written with mode 0600 on unix:

```json
{ "version": 1, "vault": "/home/you/Documents/SpaceLink", "port": 4898,
  "token": "…", "role": "host", "share": { "enabled": false, "port": 4899 },
  "startAtLogin": false,
  "assistant": { "enabled": false, "access": "read", "folder": "Memory",
    "hidden": [], "address": "", "token": "" } }
```

A file that cannot be read as valid settings is renamed to
`settings.json.broken-<n>`. The app then starts with fresh settings, and the
welcome window says what happened.

## Building

```sh
npm ci
npm run desktop:build        # runs npm run build, then bundles (deb, rpm, AppImage / msi, nsis / app, dmg)
                             # takes the source maps out of dist/ first and prints its size
npx tauri build --bundles deb
npm run desktop:dev          # a debug build of the app
cargo test -p spacelink-desktop
```

`cargo build -p spacelink-desktop` works on its own too, as long as `dist/`
exists (`npm run build`): the built web app is bundled as a resource.

Linux needs webkit2gtk-4.1, libsoup-3, ayatana-appindicator and librsvg. An
AppImage also needs `patchelf`, and Tauri downloads its AppImage tools the
first time it builds one.

On GitHub, the `rust` job in `.github/workflows/ci.yml` builds and tests this
crate on Linux for every push and pull request. Installers for all three
systems come from `.github/workflows/desktop.yml`, which runs only when started
from the Actions tab (the installers are attached to the run) or when a `v*`
tag is pushed (a draft release with the installers attached). The tag has to
match `version` in `tauri.conf.json`, so `v0.2.0` for `0.2.0`. The builds are
unsigned for now; that workflow's header says what signing would take.

## Choices worth knowing

- **Identifier** `md.spacelink.desktop`, not the macOS wrapper's
  `md.spacelink.app`, so the two never share data folders. Do not change it:
  the settings and the web view's storage are kept under it.
- **Rust 1.94** for this crate, while the workspace says 1.92. Tauri 2.13.1
  links gtk 0.19. The only dialog plugin built on gtk 0.19 is 2.9.0 (through
  rfd 0.18), and it declares rust-version 1.94. 2.8.4 pulls gtk 0.18, and
  Cargo refuses two crates that link gtk-3.
- **`gen/schemas/` is committed**, as Tauri recommends: the capability file's
  `$schema` points into it, and a permission change shows up in review.
- **Printing on macOS** is the one thing the web app may ask Tauri for. The web
  view there cannot print by itself, so Tauri puts a call of its command
  `plugin:webview|print` in the place of `window.print()`, and refuses that call
  to a page without a capability for it. `may_print` in `src/app.rs` gives one:
  `core:webview:allow-print` alone, for the main window alone, and for
  `http://127.0.0.1:<port>` with the port the server has. It is added while the app
  runs because a file in `capabilities/` could only name every port. A **Print**
  entry in the menu would need no capability, but it would print the window as it
  is, and in the editor only the lines in view are drawn: the web app has to show
  the whole note first, and only it knows when that is done.
- **macOS** builds are ad-hoc signed (`signingIdentity: "-"`), so an unsigned
  download opens after the reader allows it in Privacy & Security, instead of
  being reported as damaged. `Info.plist` allows local networking and explains
  the local network prompt and the one for the microphone. Tauri signs for the
  hardened runtime, where the microphone also takes `Entitlements.plist`.
- **`spacelink://` links** are registered by the installers, from
  `plugins.deep-link` in `tauri.conf.json`. The bundler reads that by itself: the
  deep-link plugin is not used. Windows and Linux start the app with the link as
  an argument, macOS sends `RunEvent::Opened`; `links::app_fragment` says what is
  passed on, and `app.rs` hands it to the page as an event.
- **Windows** installers embed the WebView2 bootstrapper (about 1.8 MB). It
  does nothing on the Windows 10 and 11 PCs that already have WebView2, and
  downloads it on one that does not. The offline installer would make each
  installer about 290 MB.
