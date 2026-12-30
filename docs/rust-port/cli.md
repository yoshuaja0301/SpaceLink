# Command line and process

Flags, the help text, the account commands, the start-up order, the `--print-ready` line,
`runtime.json`, the banner, exit codes, signals, the stdin leash and shutdown. The source of truth
is `server/config.mjs` (CF) and `main` with its helpers in `server/index.mjs` (IX), both at
83798f1, where line references are given (README). That commit added the `--dist` option and the
`--accounts ""` lines of HELP; both are part of the contract, because the black-box harness passes
them on every run. `--set-vault` and `--remove-account` came later, to both servers at once.

The port's binary must accept exactly these flags and produce exactly these streams. The macOS app
(`macos/Sources/SyncServer.swift`) and the black-box harness (`server/testing/serverUnderTest.mjs`)
both drive the server this way.

---

## 1. Parser rules (`parseArgs`, CF:129-262)

- Walk `argv` after the program name, left to right.
- A flag that takes a value consumes the **next** argument. If there is none, or it **starts with
  `--`**, throw ‹${flag} needs a value.› (CF:177-182). A value can never begin with `--` (a
  password `--secret` cannot be passed); a single `-` is fine. An empty string is a value
  (`--accounts ""`).
- An unknown argument starting with `--` throws ‹Unknown option ${arg}.› (CF:228).
- Anything else, single-dash arguments other than `-h` included, is **positional**: the first one
  becomes `vault` only while `vault` is still `""` (CF:229). Later positionals are ignored. A
  positional before `--vault X` is replaced by `X`; one after it is ignored.
- A repeated flag: the last one wins.
- `--help` does not stop the walk: `--help --bogus` is a parse error.
- After the walk, in order (CF:233-261): port check, TLS pair check, token trim and check,
  **`--dist` resolved** (CF:258), `vaultChosen = vault !== ""`, `vault` resolved.

## 2. Flags

| flag | field | default | notes |
|---|---|---|---|
| `--vault <dir>` | `vault` | `""`, then `resolve(cwd, "vault")` | `vaultChosen` is false when no folder was named, or `--vault ""`. Resolved lexically (accounts.md §1.2). |
| positional | `vault` | | §1 |
| `--port <n>` | `port` | `4899` | `Number(value)`, §2.1 |
| `--host <addr>` | `host` | `127.0.0.1` | not validated |
| `--token <value>` | `token` | `null` | `js_trim`med; empty after that throws ‹--token was given nothing. Leave it out to use the stored token, or pass the token itself.› (CF:255). No minimum length. |
| `--accounts <file>` | `accounts` | `null` = `ACCOUNTS_FILE` | not resolved. **`""` turns accounts off** (§3). |
| `--add-account <email>` | `addAccount` | `null` | §5 |
| `--set-password <email>` | `setPassword` | `null` | §5 |
| `--set-vault <email>` | `setVault` | `null` | §5; needs `--vault` |
| `--remove-account <email>` | `removeAccount` | `null` | §5 |
| `--list-accounts` | `listAccounts` | `false` | §5 |
| `--password <value>` | `password` | `null` | answers both prompts |
| `--dist <dir>` | `dist` | `null` = the `dist` folder beside `server/` | resolved lexically when given (`--dist ""` is the working directory); served instead of the built app (http.md §7) |
| `--tls-cert <file>` | `tlsCert` | `null` | |
| `--tls-key <file>` | `tlsKey` | `null` | exactly one of the pair throws ‹--tls-cert and --tls-key must be given together.› (CF:240) |
| `--history-days <n>` | `historyDays` | `90` | 1 to 3650, digits only (not `Number()`), else ‹--history-days must be a number from 1 to 3650, not "${value}".› with what was typed |
| `--history-size <MB>` | `historySize` | `1000` | 10 to 100000, the same way (history.md §7) |
| `--get-meaning` | `getMeaning` | `false` | fetches the language model and stops, §5.7 |
| `--remove-meaning` | `removeMeaning` | `false` | deletes it and stops, §5.7. Not looked at with `--get-meaning` |
| `--models` | `models` | `false` | lists the connected AI models and stops, §5.8 |
| `--remove-models` | `removeModels` | `false` | disconnects them, deletes their keys and stops, §5.8 |
| `--print-ready` | `printReady` | `false` | §7, §8 |
| `--help`, `-h` | `help` | `false` | |

### 2.1 `--port`

`port = Number(value)`. It must be an integer in 0..=65535, or throw
‹--port must be a number between 0 and 65535, not "${port}".› (CF:236-238), showing the
**converted** number (`--port abc` says `not "NaN"`). Port 0 lets the system choose; the real port
is reported on the ready line and in the banner. Tests: `--port abc` and `--port 99999` both throw
something matching `/port/`.

JS `Number()` rules to copy:
- `""` and whitespace-only are **0** (`--port ""` picks a free port);
- surrounding `js_trim` whitespace is ignored (`" 12 "` is 12);
- `0x10` is 16, `0b11` is 3, `0o7` is 7, `1e3` is 1000, `12.0` is 12, `-0` is 0 (accepted, and
  printed as `0`), `+12` is 12;
- `12abc`, `1_000`, `0x` and `Infinity` are not integers and throw.

### 2.2 Errors and help (IX:1768-1779)

- A parse error: stderr `${message}\n\n${HELP}`, exit 1.
- `--help` (after a successful parse): stdout `HELP`, exit 0, nothing else runs.

## 3. `--accounts ""`

`options.accounts ?? ACCOUNTS_FILE` keeps the empty string (IX:1781), so `accountsFile` is `""`:
- `tightenMode("")` and the start-up `loadAccounts("")` both meet ENOENT, which is fine;
- the server runs with no accounts: sign-in answers 404 ‹This server has no accounts. It is
  reached with an access token.› without reading the body, and only the static token
  authenticates (http.md §6.2);
- the harness passes `--accounts ""` for every server that should have none;
- with an account command, see §5.

## 4. HELP, verbatim

`HELP` (CF:264-306) starts at `SpaceLink` (the leading newline is trimmed) and ends with one `\n`.
`…` is U+2026 and `—` is U+2014. The four lines marked `+` are the ones 83798f1 added; the rest
is as f67b534 had it, but for the entries of `--set-vault` and `--remove-account`, which are newer.
Tests require `--add-account`, `--set-password`, `--set-vault`, `--remove-account`,
`--list-accounts`, `--accounts` and `no sign-up page`. The usage line names `node server/index.mjs`; the Rust binary may name itself
there instead.

```
SpaceLink sync server — one vault, one owner, any number of devices.

  node server/index.mjs --vault ~/Notes [options]

Options
  --vault <dir>     Folder of Markdown files to serve. Created if missing.
  --port <number>   Port to listen on (default 4899). 0 asks the system for a
                    free one, which it then reports on the ready line below.
  --host <address>  Address to bind (default 127.0.0.1 — loopback only).
                    Use 0.0.0.0 to reach it from other devices on your network.
  --token <value>   Access token. Defaults to one stored in ~/.spacelink/server.json.
                    Surrounding whitespace is trimmed; an empty value is
                    refused rather than quietly falling back to the stored one.
+ --dist <dir>      The built web app to serve (default: the dist folder beside
+                   server/, which npm run build fills).
  --tls-cert <file> Certificate for HTTPS. Usually unnecessary: a tunnel
  --tls-key <file>  (Tailscale, Cloudflare) terminates TLS for you.
  --print-ready     Print one line of JSON on stdout once the server is
                    listening: {"spacelink":"ready","url":…,"port":…,"token":…,
                    "vault":…}. For a program launching this server — the macOS
                    app does — so it does not have to read the banner meant for
                    people.
  -h, --help        Show this.

Accounts — sign in from any device instead of pasting a token
  --add-account <email>   Make an account and ask for a password. The account
                          gets --vault as its folder of notes. Made here and
                          only here: the server has no sign-up page.
  --set-password <email>  Change a password. Every device signed in on that
                          account is signed out.
  --set-vault <email>     Point an account at another folder: the one named with
                          --vault. The password and the signed-in devices stay.
  --remove-account <email>
                          Remove an account and sign its devices out. The notes
                          stay where they are.
  --list-accounts         Show the accounts, where their notes live, and which
                          devices are signed in.
  --password <value>      Supply the password instead of being asked, for a
                          script. It will be visible in your shell history;
                          piping it in, one line per prompt, is not.
  --accounts <file>       Where accounts live (default ~/.spacelink/accounts.json).
+                         An empty value (--accounts "") turns accounts off:
+                         the server is reached with the access token alone.

+History — every change is kept, with who made it and the text before
+ --history-days <n>      How long old versions are kept, 1 to 3650 (default 90).
+ --history-size <MB>     How much space they may take, 10 to 100000 (default 1000).
+
+Search by meaning — find notes by what they say, also across languages
+ --get-meaning           Fetch the language model (76 MB, once, from
+                         huggingface.co) and stop. No note is ever sent.
+ --remove-meaning        Delete it again.
+
+AI models — answers from the notes, with a model you connect under Settings
+ --models                List the connected models. Keys are never shown.
+ --remove-models         Disconnect all of them and delete their keys.

See docs/SERVER.md for reaching it from other devices, and for keeping it
running in the background on a Mac.
```

(The `+` is not part of the text. Of an indented line it stands in the place of the first space.)

---

## 5. Account commands (`runAccountCommand`, IX:1691-1765)

They run **instead of** the server. One runs, chosen in this order, each only if its field is
**truthy**: `--list-accounts`, `--add-account`, `--set-password`, `--set-vault`,
`--remove-account`. The others are ignored. After a command the process exits 0 without listening. A thrown error: stderr `\n  ${message}\n\n`, exit 1
(IX:1791-1797). `tightenMode(accountsFile)` runs first, errors ignored (IX:1789).

With `--accounts ""`, `--list-accounts` prints the empty listing, and every other command throws
‹--accounts "" turns accounts off, so there is nowhere to keep an account.› before anything else:
before `--vault` is looked at and before a password is asked for.

### 5.1 `--list-accounts` (IX:1692-1735)

`store = loadAccounts(accountsFile)` (errors take the path above). No accounts: stdout exactly

```
\n  No accounts yet. Make one:\n\n    npm run server -- --vault <folder> --add-account you@example.com\n\n
```

Otherwise, with `now` in ms:

```
"\n  Accounts in " + accountsFile + "\n\n"                 // as given, or the default path
if unreadable > 0:
  "  ** " + n + (n == 1 ? " entry is" : " entries are") +
  " not an account or a session at all and had to be left out." +
  " They will be gone from the file the next time it is written.\n\n"
for each account (file order, index i):
  "    " + plainText(account.email) + "\n"
  "      notes  " + plainText(account.vault) + "\n"
  unless stat(account.vault) succeeds and is a folder (links followed):
    "             not there — moved, renamed, unmounted, or mistyped in --add-account\n"   // 13 spaces
  if problems[i]: "      ** " + problems[i] + "\n"                                          // accounts.md §7
  devices = sessions with accountId === account.id and expiresAt > now
  if none: "      no device signed in\n"
  for each device, sorted ascending by signedInAt (stable):
    "      signed in  " + plainText(device.device) + " — " + signedInOn(device) + "\n"
  "\n"
```

- `plainText` strips control characters and others that nobody sees (accounts.md §5.3).
- `signedInAt(s)` (IX:1673-1675) = `s.createdAt` if it is a finite JSON **number**, else 0.
- `signedInOn(s)` (IX:1678-1680) = the UTC date `YYYY-MM-DD` of a finite numeric `createdAt`,
  else `a date this file does not say`.
- Tests split the output on `/\n {4}(?=\S)/`: the email line starts with exactly 4 spaces and
  every other line with more. The output never holds a 64-hex session id or a password.

### 5.2 `--add-account <email>` (IX:1737-1753)

1. No folder named (`vaultChosen` false): throw ‹--add-account needs --vault, so the account has
   a folder of notes.›.
2. `stat(vault)`: exists and is not a folder: throw ‹${vault} is not a folder, so it cannot hold
   an account's notes.›. A missing folder is fine, and is made in step 5. Then the folder must not hold
   the file with the keys of the AI models (models.md §1); so it is with `--set-vault`, `--add-ai` and `--add-person`
   when they are given a `--vault`. Nothing is written in any of these cases.
3. `password = --password ?? ask("  Password for ${email}: ")`, then
   `again = --password ?? ask("  Again: ")`.
4. Different: throw ‹Those did not match.›.
5. `addAccount(...)` (accounts.md §3.11) with the resolved `vault`. A folder that was not there is
   made (recursively) after the email, the password and the duplicate check have passed and before
   the account is written, so a refused command leaves no new folder. When it cannot be made: throw
   ‹${vault} could not be made (${code}).›, `code` being the errno name, and no account is made.
   For a path that is, or goes through, a link that is broken or leads to itself, `code` is what
   `stat` says about the path (`ENOENT`, `ELOOP`), never the `EEXIST` that making the folder gives:
   the name being taken says nothing about a drive that is not mounted.
6. stdout:
   `\n  Made an account for ${account.email}\n    notes  ${account.vault}\n\n  Sign in from any device with that email and password.\n\n`.
   When the folder was made by this command the line reads `    notes  ${account.vault} (new folder)`:
   the path may be a mistyped one, or on a drive that is not mounted, and from then on the listing
   finds a folder there.

### 5.3 `--set-password <email>` (IX:1755-1762)

1. `password = --password ?? ask("  New password for ${email}: ")`, then
   `again = --password ?? ask("  Again: ")`.
2. Different: throw ‹Those did not match.›.
3. `setPassword(...)` (accounts.md §3.12).
4. stdout: `\n  Changed the password for ${email}.\n  Every device that was signed in has been signed out.\n\n`
   (`email` as typed).

No `--vault` needed. A running server sees the change through the file's mtime and ends the
revoked devices' streams within 5 s.

### 5.4 `--set-vault <email>`

In this order, each a thrown error:
1. No folder named: ‹--set-vault needs --vault, so the account has a folder to move to.›.
2. `stat(vault)` fails: ‹${vault} is not there. Move the notes there first, or make the folder, then
   run this again.›. The folder is not made here, unlike in §5.2: this account has notes, and a
   mistyped path would open an empty folder in their place.
3. It is not a folder: ‹${vault} is not a folder, so it cannot hold an account's notes.›.
4. `setVault(...)` (accounts.md §3.13): ‹There is no account for ${email}.›, or that more than one
   reads so (accounts.md §3.6).

stdout:
`\n  ${account.email} now uses\n    notes  ${account.vault}\n\n  The password is unchanged. Devices that are signed in stay signed in and open the new folder.\n\n`
(both as stored). A running server serves the new folder from the next request on, and ends the
open change streams of that account within 5 s, so the devices reconnect to it.

### 5.5 `--remove-account <email>`

`removeAccount(...)` (accounts.md §3.14); nothing is asked. stdout, from the first removed record:
`\n  Removed the account for ${account.email}.\n  Every device that was signed in has been signed out. The notes in ${account.vault} were not touched.\n\n`

### 5.6 Password prompts (`askPassword`, IX:1614-1659; `takeKeys`, IX:1579-1597)

The prompt goes to **stdout** first.

**stdin is not a terminal** (pipe, file, `/dev/null`, closed):
- The first prompt reads **all of stdin to its end** and splits it on `/\r?\n/`; the list is kept
  for the process (`pipedLines`, IX:1611).
- It must be valid UTF-8, or the prompt throws ‹The password that was piped in is not UTF-8 text.
  Send it as UTF-8, or type it when asked.› before anything is written. Decoded with replacement
  marks, both lines were wrong alike, and the account got a password nobody can type. A BOM is
  kept as part of the first line, so input with one ends in ‹Those did not match.›.
- Each prompt writes `"\n"` to stdout and takes the next line. If there is none, or the line is
  `""` and it was the last one (the empty tail after a final newline), throw
  ‹The input ended before the password was confirmed. Pipe it in twice, once per prompt, or pass
  --password.›. An empty stdin fails at the first prompt.
- `"pw\npw\n"` works; `"pw\n"` fails at `Again:` with exit 1 and no account made.

**stdin is a terminal:** raw mode, no echo, UTF-8, each chunk folded by `takeKeys` code point by
code point:

| key | effect |
|---|---|
| `\n`, `\r`, `\u0004` (Ctrl-D) | done; **the rest of the chunk is dropped** |
| `\u0003` (Ctrl-C) | leave raw mode, write `"\n"`, **exit 130** |
| `\u007f`, `\b` | remove the last **code point** |
| anything else | appended as it is (escape sequences included) |

When done: leave raw mode, write `"\n"`, return the text. `rpassword` does not behave like this
(it reads a cooked line, leaves a pasted remainder in the terminal buffer, and lets Ctrl-C be a
signal); use `crossterm` raw mode.

### 5.7 `--get-meaning`, `--remove-meaning`

Newer than the port. They come after the commands above and those of the keys, and like them run instead of the server.
What they do is in [meaning.md](meaning.md) §2; the folder is `<config directory>/meaning`. stdout
`\n  Search by meaning is ready. The model is in ${folder}.\n\n` or
`\n  Search by meaning is off. The model was deleted.\n\n`, exit 0. An error as above: stderr, exit 1.

### 5.8 `--models`, `--remove-models`

Newer than the port, and run instead of the server too. The file is `models.json` beside the accounts
([models.md](models.md) §1). An empty line before and after, two spaces before each line:

```
AI models in ${file}

Claude (claude), since 2026-12-26, with a key
Ollama on the big PC (own), since 2026-12-26, at http://192.168.1.20:11434

answers: claude-opus-5-6 of Claude
pictures: off
recordings: off
Who may ask: only the owner
```

`everybody with an account` when others may. **A key is never printed**, only that there is one. Without a connection:
‹No AI model is connected.› A file that cannot be read: the sentence of the server on stderr, exit 1.

`--remove-models` deletes that file, with what it leads to when it is a link and with what was left behind while it was
written (models.md §1): ‹No AI model is connected any more. The keys were deleted from this computer. To make them
worthless, delete them at the service too.› The counts of each day stay. No command connects a model: a key on a command line
stays in the history of the shell.

---

## 6. Start-up order (`main`, IX:1767-1929)

1. Parse (§2.2).
2. `--help` (§2.2).
3. `accountsFile = --accounts ?? ACCOUNTS_FILE` (IX:1781).
4. `tightenMode(accountsFile)`, errors ignored (IX:1789).
5. Account command (§5).
6. `loadAccounts(accountsFile)` as a check; an error writes `\n  ${message}\n\n` to stderr and
   exits 1 (IX:1804-1810). A missing file is fine. Example: `--accounts <regular file>/accounts.json`
   gives ENOTDIR, and stderr holds the path and `could not be read`.
7. Token: `--token`, or `loadOrCreateToken()` (accounts.md §2.3) (IX:1812-1815). A `--token` shorter than
   `MIN_TOKEN_LENGTH` (32 UTF-16 units, the bar a stored token must clear) is still taken, and
   one line on stderr says it is short and that nothing slows down a device guessing at it.
   Bearer guesses are not counted or delayed by either server: the stored token is 256 random
   bits, and the warning is for the one way to pick a weaker one.
   Then the PC's `device` (accounts.md §1.3).
8. `createSyncServer({vault, token, accountsFile, distDir?})` (IX:1816-1821; `distDir` only with
   `--dist`), then `ensureRoot()`: make the vault folder and those above it that are missing. A failure (a file at the
   vault path, no permission, a place where no folder can be made, such as `/proc/nope`) writes
   `SpaceLink: could not make the vault folder ${path} (${reason}).\n` to stderr and exits 1. The
   reason is each build's own: the errno in Node (`EEXIST`), the system's text in the port
   (`File exists (os error 17)`). Not Node's recursive `mkdir`, which goes round for ever in such a
   place (vault.md §7).
9. `startWatching(abortSignal)` with the platform's mode (IX:1824-1825; feed.md §3). The port does this
   after step 11: with the watch the history of the folder begins (history.md §10).
10. The listener (IX:1827-1833): HTTPS when both TLS files are given (each read whole as PEM; a
    read failure rejects `main`: stack trace, exit 1; bad PEM throws from `createServer`, the
    same), else HTTP. In Rust (rustls) accept a certificate chain and a PKCS#8, PKCS#1 or SEC1 key.
11. `listen(port, host)` (IX:1835). Node resolves `host` with `dns.lookup` and binds the first
    result (`localhost` may become `::1`); `::` is dual-stack on every system. Rust on Windows
    defaults to `IPV6_V6ONLY=1`: use `socket2` and `set_only_v6(false)` for `::`. A listen error
    (EADDRINUSE, EACCES) is an unhandled `error` event: stack trace on stderr, exit 1.
12. Once listening, in this order (IX:1835-1898): the real port (never the requested 0); with
    `--print-ready`, the ready line (§7) then `runtime.json` written in the background (§8); the
    banner (§9).
13. Signal handlers (§10) and, with `--print-ready`, the stdin leash (§10.2), installed right after
    `listen` is called, before it completes (IX:1917-1928).

Before all of it, Node raises the process's open-file soft limit to the hard limit (node.cc
`PlatformInit`; with an unlimited hard limit, the highest value `setrlimit` takes up to 2^20).
The port does the same in `crate::start` (`raise_open_file_limit`), so the Tauri app gets it
too. In Node a failure at step 10 or 11 stops the watcher started at step 9 before the error is
written, so a walk still running then has nothing to add to the one line. The port has none by then.

`scheme = "https"` when `--tls-cert` was given, else `"http"`.

## 7. The ready line (IX:1845-1854)

Exactly one line on **stdout**, compact JSON, keys in this order, then `\n`:

```
{"spacelink":"ready","url":"<scheme>://127.0.0.1:<port>/","port":<port>,"token":"<token>","vault":"<vault root>"}
```

- `port` is a JSON number; `vault` is the resolved root, escaped as `JSON.stringify` does
  (a Windows path's `\` becomes `\\`).
- Printed before the banner, and only with `--print-ready`. Without it stdout must not contain
  `"spacelink":"ready"`.
- One write, flushed at once. Readers take the first whole line that starts with `{` and parse it
  (the harness's `readReady`, with a 15 s timeout; the macOS app reads `url`, `port`, `token` and
  `vault` and ignores other keys). Tests require `url === "http://127.0.0.1:" + port + "/"` and
  `vault === <the folder passed>`.
- The parent keeps draining stdout and stderr; never block on a full pipe.
- `url` always says `127.0.0.1` (quirk 3).

## 8. `runtime.json` (IX:1856-1876, 1904-1910)

Only with `--print-ready`, right after the ready line; every error is ignored:
1. `mkdir -p dirname(RUNTIME_FILE)`, mode 0700 (it may not exist when `--token` was given);
2. write a temp file beside it with mode 0600 and `rename` it over `RUNTIME_FILE`, so a reader
   always finds a whole file. The temp file is removed when that fails;
3. content `JSON.stringify({url, port, token, vault, pid}, null, 2) + "\n"`:

```json
{
  "url": "http://127.0.0.1:53124/",
  "port": 53124,
  "token": "<token>",
  "vault": "/abs/vault",
  "pid": 12345
}
```

On shutdown, with `--print-ready`, it is removed synchronously (errors ignored), and only if the
`pid` in it is the server's own: two launched servers share the file, the last to start owns it, and
the first to stop must not take it away. It is never written once shutdown has begun. The harness
gives each server a scratch `HOME`, so this never touches the real one during tests.

## 9. The banner (IX:1879-1897)

Written to stdout after the ready line as `lines.join("\n") + "\n"`, with or without
`--print-ready`:

```
""
"  SpaceLink sync server"
"  vault    " + vaultRoot
"  token    " + tokenFile                      // CONFIG_FILE, or "(passed on the command line)"
""
"  this Mac       " + scheme + "://localhost:" + port + "/"
if host == "0.0.0.0" or host == "::":
    for each non-internal IPv4 address, in interface order (IX:268-277):
        "  same network   " + scheme + "://" + address + ":" + port + "/"
else:
    "  (bound to loopback — pass --host 0.0.0.0 to reach it from other devices)"
""
"  Connect a device: open the address above, choose \"Access token\","
"  and paste this:"
""
"    " + token
""
if a token was minted this run:
    "  (a new token was generated and saved; it will be reused next time)"
    ""
"  Reaching it from outside your network: see docs/SERVER.md"
""
```

The output starts with `\n` and ends with `docs/SERVER.md\n\n`. A test waits for
`Reaching it from outside`. Tailscale `100.x` addresses appear among the IPv4 addresses when
bound to `0.0.0.0`.

---

## 10. Signals, the leash and shutdown

### 10.1 `shutdown()` (`stopServing`)

Triggered by SIGINT, SIGTERM or the stdin leash, and with `--print-ready` by SIGHUP too: the terminal
a launched server belongs to has closed. Without `--print-ready` SIGHUP keeps its usual meaning, so
that `nohup` still keeps a server running.
1. abort the watchers, and refuse every change to the vault from now on (`503`, http.md §6.9
   step 3), including a save already under way whose body is still arriving;
2. with `--print-ready`, remove `runtime.json` if it is our own (§8);
3. `listener.close(cb)`: stop accepting; `cb` calls `process.exit(0)` once every connection is
   gone;
4. `endStreams()` (feed.md §5.6): the change streams are ended, and one asked for from now on ends as
   it opens. Every answer whose head is not sent yet says `connection: close`, the connections that
   are idle are closed after each answer, and after the last one those nothing was ever asked on as
   well (a browser opens one ahead of time). So `close` has nothing left to wait for, and the
   process exits within milliseconds of its last answer. Meanwhile, beside the requests that still end and not after them,
   every folder's history writes down what it has only in memory and gives its watch lock back. A drive
   that does not answer therefore costs the 2 s of step 5 once;
5. a fallback `process.exit(0)` after **2000 ms**, on an unref'd timer (it does not by itself keep
   the process alive).

`process.exit` in Node waits for every file operation under way, so a drive that does not answer
kept the server from stopping at all. Before each of the exits above Node therefore gives those
under way, the closing of a file included (on a network drive that is where what was written is
sent), 300 ms, and ends itself with SIGKILL when one is still out: gone within about 3 s of the
first signal, at once on a second, `runtime.json` removed first. The port's exit waits for no
thread, so it always ends with status 0.

All of this happens once: what stops the server a second time changes nothing, except a second
SIGINT or SIGTERM, which exits at once (quirk 7).

A request still running (a large upload, a slow bundle) can hold the process until the fallback.
In Node a change whose device has gone is finished all the same, since the handler does not depend
on the connection. The port runs each request in a task of its own for that reason (http.md §11),
and shutdown waits for those tasks too, within the same 2 s.
The exit code is 0 in every case but that kill in Node. On Windows there is no SIGTERM: handle Ctrl-C and Ctrl-Break
(and `CTRL_CLOSE_EVENT` / `CTRL_SHUTDOWN_EVENT` in a console app).

### 10.2 The stdin leash (IX:1924-1928)

With `--print-ready` **only**: stdin `end` (EOF) or `close` calls `shutdown()`. stdin flows and its
data is discarded.
- The harness stops every server with `child.stdin.end()` and expects exit code 0 within its
  5 s grace period (after that it sends SIGKILL); a test checks exit 0 within 10 s and that the port
  stops listening.
- Rust: a thread doing a blocking `read` loop on stdin; `Ok(0)` or `Err` triggers shutdown.
- stdin already at EOF at start (`/dev/null`, `stdio: 'ignore'`, a service manager without stdin)
  makes the server shut down almost at once, before or after the ready line (quirk 4).
- On Windows with no console stdin, `read` fails at once, with the same result.

### 10.3 Exit codes

| code | when |
|---|---|
| 0 | `--help`; an account command that succeeded; any shutdown (signal, leash, fallback) |
| 1 | a parse error (§2.2); an account command that threw (§5); the start-up accounts check (§6 step 6); a vault folder that cannot be made (§6 step 8); any unhandled error in `main` (stack trace on stderr): token file write failure, TLS file read, listen error |
| 130 | Ctrl-C at a terminal password prompt |

For the "unhandled" row the port prints one line, `SpaceLink: ${message}.` or the plain message,
to stderr and exits 1; a stack trace is not part of the contract.

### 10.4 Tests that stay in-process

`parseArgs`, `takeKeys` and the raw-mode prompt are tested by importing them, so those tests are
skipped when `SPACELINK_SERVER_CMD` is set. Give the Rust parser, the key folding and the prompt
their own unit tests with the same cases. Everything else here (exit codes, messages, the ready
line, the leash, piped prompts) is tested through the binary.

---

## 11. Node quirks the port reproduces

1. **`--help` does not stop parsing**: `--help --bogus` is an error, exit 1.
2. **JS `Number()` for `--port`** (§2.1), including `--port ""` meaning a free port and
   `--port 0x10` meaning 16.
3. **The ready line and `runtime.json` say `127.0.0.1`** whatever `--host` is. With a specific
   non-loopback address (`--host 192.168.1.5`) or `::1`, nothing listens there and the URL is
   unreachable. It is right for the default, `0.0.0.0` and `::`. The macOS app and the harness both
   use `127.0.0.1`.
4. **The stdin leash fires at once on a closed stdin.** `--print-ready` means "stdin must stay
   open"; document it, do not work around it.
5. **The banner says "this Mac" on every system**, lists only IPv4 addresses for `::`, and says
   "bound to loopback" for a specific LAN address. No test matches these lines except
   `Reaching it from outside`; the Tauri build may say "this computer".
6. **`--add-account ""`, `--set-password ""`, `--set-vault ""` and `--remove-account ""` are not
   commands** (the field is falsy), so the server starts instead.
7. **A second SIGINT or SIGTERM** exits at once, with 0, whatever is still under way: somebody has
   lost patience. SIGHUP and the end of stdin never do that, and are ignored once a stop has begun.
   A terminal that closes sends both, one right after the other, and that is one stop: counted as
   two, it cut off the saves still arriving. A signal after one of those two counts as the first.
8. **`runtime.json` comes after the ready line**, so a reader that has just seen the line may not
   find the file yet.

## 12. Node bugs the port fixes (and the Node fix that should follow)

1. **An out-of-range `createdAt` in `--list-accounts`** (above about 8.64e15) makes
   `toISOString()` throw, and the whole listing fails with exit 1.
   - Port: print `a date this file does not say` for it.
   - Node fix: check `Math.abs(createdAt) <= 8.64e15` in `signedInOn` and `signedInAt`.
2. **A file whose every account entry is `null`** prints "No accounts yet" without the
   left-out warning (IX:1694-1697).
   - Port: print the warning block (§5.1) before "No accounts yet" when `unreadable > 0`.
   - Node fix: move the warning above the early return.
