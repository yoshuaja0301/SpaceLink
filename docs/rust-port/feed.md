# Change feed

Per-folder contexts, the folder watchers, echo suppression, and the `GET /api/events` stream.
The source of truth is `server/index.mjs` (IX) at 83798f1: `createVault` (IX:293-581), the
watchers (IX:1204-1505), the stream route (IX:966-1029) and `endStreams` (IX:1188-1199). `VS` is
`server/vaultStore.mjs`, `RV` is `src/core/vault/remoteVault.ts`.

**(f67b534)** marks behaviour that commit introduced or changed. That commit rewrote most of
this area: the echo map keeps several hashes per path, the store notes each change before it
lands, removes are de-duplicated, the per-folder watcher keeps its own file sets, and the root
watch is taken again when the vault's folder is replaced.

---

## 1. Constants

| Name | Value | Ref |
|---|---|---|
| `ECHO_WINDOW_MS` | 4 000 | IX:75 |
| `REVOCATION_CHECK_MS` | 5 000 | IX:84 |
| `WATCH_RETRY_MS` (the folder look, and the longest wait for a missing folder) | 5 000 | IX:96 |
| `WATCH_FIRST_RETRY_MS` (the first wait before taking a lost watch again) | 100 | IX |
| `WATCH_FAILING_RETRY_MS` (the longest wait while the folder is there and cannot be watched) | 60 000 | IX |
| `SSE_PING_MS` (heartbeat) | 25 000 | IX:102 |
| `OTHERS_LOOK_MS` (a look at another account's folder, §2.2) | 2 000 | IX |
| `OWN_LOOK_MS` (the look at a request's own folder, §2.2) | 15 000 | IX |
| `LOST_LOOK_MS` (when the disk is asked once more, §2.2) | 30 000 | IX |
| `TEMP_PREFIX` | `.spacelink-tmp-` | VS:17 |

---

## 2. Contexts

### 2.1 What a context holds (`createVault(root)`, IX:293-581)

`{root, store, listeners, broadcast, noteOwnWrite, isOwnEcho, announceChange, startWatching, abandon}`:
- `store`: a `VaultStore` for `root` (vault.md);
- `listeners`: the open SSE responses, in insertion order;
- the vault's history (history.md), which is told of the watch taken (`catch_up`), of every
  change announced by the watcher, and closed when the context is abandoned;
- `recentWrites: Map<rel, {hash, at, seq}[]>`, `lastLanded` and `recentRemoves: Map<rel, at>` (§4);
- `store.beforeChange = noteOwnWrite` (IX:381) **(f67b534)** and `store.afterChange = noteLanded`.

### 2.2 Registry (`byFolder`, IX:600, 657-668)

- `Map<path.resolve(folder), context>`. The command-line folder (`primary`) is entered first.
- `vaultFor(account)`: look up `resolve(account.vault)`; on a miss, create the context, register
  it, and start watching it if watching has started and was not aborted (IX:666). Two accounts
  naming the same folder, or an account naming the primary folder, share one context: one
  watcher, one echo window, one set of listeners.
- The key is lexical, and a spelling not seen before is looked up on disk: when it leads to a
  folder already open (through a link, in another letter case), judged by device and inode, it
  shares that folder's context and is registered as a second key for it. Two contexts for one
  folder would announce each other's saves as edits made outside the app.
- **Each context remembers its folder's identity**, from when it was opened or settled and from every
  look of its watch (§3.2). A new account's folder is compared with what is remembered, not with the
  disk: one drive that had stopped answering held up everybody who came for the first time. Only
  when one matches is the disk asked whether it still does. If it does not (another folder, or none),
  what was remembered is put right, and that context is compared again (below).
- **A look at another account's folder is waited for 2 s at most**, and there is at most one under way
  for each path: whoever asks meanwhile waits for the next one, since the one under way may have
  begun before the folder changed. In the port one that is overdue is not waited for at all (before
  a lookup, for 100 ms: a disk that wakes answers for two paths one after the other), so a drive that
  never answers costs one thread and one wait of 2 s.
- **A look that is out for 30 s is asked for once more**, and whichever answer comes first counts for
  everybody who waits. The usual way out of a network drive that hangs is to unmount it and mount it
  anew, and what was asked of the old one is never answered: the vault stayed at `503` until the
  server was started again. Each such question keeps one more thread. Node has one of them out at a
  time, for all drives together; the port asks when a request comes, the first time after 30 s and
  then after twice as long each time. In the port the folder's watch (§3.2) does not ask again, so
  changes made outside the app go unheard until a restart then.
- **A request's own folder is waited for 15 s at most**, since a disk that has to spin up takes up to
  ten seconds. A request that waited inside a file operation kept the thread it waited on (Node has
  four for files, the port 512), and once those were gone nobody was served, whatever folder was
  theirs. So before anything is done in a vault (http.md §6), and before a lookup looks at the
  account's path, the same shared look is waited for: one for each path however many requests ask,
  and none of them holds a thread. The one under way will do, because all it has to show is that the
  drive answers. Not answered 15 s after it was begun, or overdue already, the request is told
  `503` ‹The folder this vault lives in is not there. …› (http.md §6.5). What the look finds changes
  nothing: a folder that is missing gets the answer each route has for it. The primary folder is no
  exception. What this does not cover is an operation already begun when the drive stops answering.
- **A key that is not the context's own root is looked at again on every lookup.** When the two no
  longer lead to the same device and inode, or either is gone, the key is taken for a new spelling.
  A link can be replaced by a folder of the account's own; known by the old context for ever, that
  account went on reading and writing the other one's notes until a restart. When the context's own
  folder does not answer in time, that is not known, and the key keeps its context as long as it
  leads to the folder the context was last seen on: taken for another folder, one slow moment split a
  shared folder in two. That is good enough to read on and to keep a stream, but the context's
  own path may have been pointed elsewhere, and a save went where it led. So such an answer is marked
  as **remembered**, and a change is refused on the strength of it (http.md §6.9 step 3).
- **A context is unresolved** while another one may be open on the same folder: its own folder was
  missing when it was opened or last looked at, or is another one than before, or one that seemed to
  be the same could not be asked. On later lookups, once its folder is there, another context on the
  same device and inode is looked for, as above. Found, the two become one: every key of the
  one that is left goes to the one that is kept, the watch of the one left is ended, and so are its
  streams, whose devices reconnect to the one that is kept. The primary context is always the one
  that is kept, since the static token is given it without a look at this map; the token's lookups
  settle it in the same way. Not found, the mark is cleared. The other one not answering in time, the
  mark stays, and its account does not wait for that on every request: Node goes on comparing without
  the request, the port waits 100 ms for the next 5 s. An unresolved context whose folder is missing
  is passed over by the others, but for the primary one, which the port asks for 100 ms.
- **Any number of spellings asked for in the same moment** must end on one context too, although each
  is looked up before the others are entered. In the port every new context starts unresolved and is
  settled, as above, right after it is entered with its folder's identity, so of any two the later
  one finds the earlier. Contexts are given up meanwhile, so what was found is looked up in the map
  again before it is entered or handed out, and a context counts as settled only when nothing
  changed while it was compared; otherwise it is compared once more (32 times at the most, and it
  stays unresolved after that). When the key has come to lead to another context meanwhile, the
  lookup starts over, so that this one too is asked whether the key leads to its folder. Handed out
  unasked, it gave an account the notes of another one, whose link had shared its context and been
  pointed elsewhere. After 32 rounds the account gets the context whose own root its path is, opened
  if there is none, and never one that was not asked about. In Node nothing is waited for between the last look and the entry,
  and the search starts over when the key was entered meanwhile.
- Per-file locks do not depend on any of this: there is one table for the process, keyed by real
  paths (vault.md §10).
- Otherwise contexts are never removed.

### 2.3 Starting and stopping

- `createSyncServer(...).startWatching(signal, mode)` (IX:1169-1176) records the signal, starts the
  primary context's watch, then every other context's. `main` calls it with no signal and the
  platform default mode (IX:1824-1825).
- Aborting the signal closes each watcher (IX:576).
- In the port the watch starts once the port is bound (cli.md §6 step 9): with it the history of the
  folder begins, and a server that cannot start is to leave no files there.

---

## 3. Watching

### 3.1 Mode (IX:468)

`folders` on Linux, `recursive` everywhere else. Both feed one emitter with `change(type, relPath)`,
`error(err)` and, in folders mode, `gone`.

### 3.2 `startWatching(signal, mode)` per context (IX:468-578) **(f67b534)**

- Returns `null` if the signal is already aborted.
- `error` handler (IX:476-482): ENOENT is ignored. Anything else is
  `sayFailing('stopped watching the vault')` and `rearm()`. It used to close the watcher for good,
  the look included, while the API went on serving: that vault never announced an outside change
  again until a restart.
- `change` handler (IX:484-491): queue `announceChange(filename)` on one promise chain, **strictly
  one at a time, in arrival order**. A failure logs
  `SpaceLink: could not announce a change (${message}).\n` and the chain continues. A report of a
  filename that is already queued and has not started yet is dropped: the queued one reads the
  file when its turn comes. Without that, every chunk of a big file being copied in was its own
  turn, each hashing the whole file so far, and a note edited meanwhile waited seconds behind them.
- Flood: inotify keeps at most `max_queued_events` (16384 by default) unread reports and drops the
  rest, and libuv discards the notice that says so. A queue is read until empty in one turn of the
  event loop, so when one turn delivers `floor(max_queued_events / 2)` reports (8192 where the file
  cannot be read), Node logs the overflow line of §3.7 once and ends the folder's change streams,
  as the Rust server does on a real overflow. Half a second later it looks through the folders
  (§3.7), and ends the streams once more if that found a folder to watch.
- Windows drops everything waiting when the buffer of a recursive watch runs over, and libuv reports
  that as a change whose filename is null: the same overflow, acted on the same way, at most once a
  second.
- `attach()` (IX:528-546):
  1. `statSync(root)` (not a folder is an error), then the platform watch (`watchRecursively` or
     `watchEachFolder`), then remember the folder's identity `{dev, ino, born: birthtimeMs}`.
  2. ENOENT: try again later (an unref'd timer): after 100 ms, then twice as long each time, up to
     5 s. The first such try logs `SpaceLink: ${root} is not there yet; watching for it.\n` on
     start, or `SpaceLink: ${root} has gone; watching for it to come back.\n` after a watch was
     lost; the count starts over once a watch is taken.
  3. Any other error (a permission, no inotify watches left): `sayFailing('could not watch the
     vault')`, and try again later: after 100 ms, then twice as long each time, up to 60 s.
- **Catching up.** Every successful `attach()` but one that succeeds at the very start follows a
  time when nobody was watching, and nothing of what changed then is announced. So once the watch is
  back **and the first walk has reached every folder**, every change stream of the folder is ended
  (§5.6): each device reconnects and catches up from a listing. Ended before the walk was done, a
  device could list the vault and then miss a change in a folder not watched yet. While the folder
  is missing the streams are left open: there would be nothing to list (503).
- **`sayFailing(what)`** logs `SpaceLink: ${what} (${message}); trying again until it can be watched.\n`,
  once: not again until a watch has held for 60 s, whichever of the two reasons comes next.
- **The look** (IX:505-506, 559-566): every 5 s (an unref'd interval), if a watch is held,
  `stat(root)`; if the result is missing, or not the same folder (`dev`, `ino` and `birthtimeMs`
  all equal, IX:1224-1226), `rearm()`. What it finds is what the context remembers (§2.2). No look
  is begun while the last one has not come back: in Node four of them, at a drive that did not
  answer, took every file thread, and no account was served. This catches a folder replaced by a copy, a drive mounted
  over an empty mount point, and a folder deleted and re-made.
- **`rearm()`** (IX:549-556): unless closed or no watch is held, stop the current watch and
  `attach()` again after the wait of step 3 above: 100 ms, long enough for `mv` and `mkdir` to
  both be done. A watch that held for 60 s starts that wait over; one that did not makes the next
  wait twice as long, so a watch taken and lost again at once (or a filesystem that gives a folder
  a new inode at every look) neither spins nor ends the streams over and over.
- A `gone` event from the per-folder watch calls `rearm()` (IX:570).
- The folders below the root already reported as impossible to watch (§3.3, `refused`) are kept
  from one watch to the next, so each is said once however often the watch is taken again.
- `close()` (IX:507-514): stop the look, the retry and the watch.
- In the port, the platform's thread ending (its channel closing) is a watch failure too.

Folder identity on each platform:
- Unix: `st_dev`, `st_ino` and the birth time (`statx` on Linux; `0` where the filesystem keeps
  none, and then a folder re-made under the same inode cannot be told apart). Where Linux has no
  `statx` (a kernel before 4.11, an older Docker's seccomp filter) there is no birth time either.
  Node reports the time of the last change instead, which moves with every save into the folder, so
  the Node server recognises such a system and takes the birth time for unknown.
- Windows: Node reports the volume serial as `dev` and the 64-bit file index as `ino`. Stable
  Rust has no accessor for either: use `GetFileInformationByHandle` (windows-sys) or the
  `file-id` crate, and `Metadata::created()` for the birth time.

### 3.3 Folders mode: `watchEachFolder(root, facade)` (IX:1271-1505) **(f67b534)**

Linux has no recursive inotify, and Node's emulation stops reporting a file once it has been
replaced by an atomic save. So every folder gets its own plain watch.

State:
- `watchers: Map<absolute folder, {native, dev, ino, born, files: Set<leaf name>}>`: every file
  seen in that folder, attachments included, whether or not any device has listed the vault;
- `refused: Set<folder>`: folders already reported as unwatchable;
- `forgotten: Map<folder, at>`: folders whose watch ended within the last 4 s.

Rules:
- **Skip rule** (IX:1299): `name.startsWith('.') || isSkippedDirectory(name, parent === root)`,
  the listing's own rule (vault.md §2.3).
- **`refuse(folder, error)`** (IX:1306-1316): ENOENT and ENOTDIR say nothing. Otherwise, once per
  folder: ENOSPC logs
  `SpaceLink: too many folders to watch; changes under ${folder} will not be noticed (raise fs.inotify.max_user_watches).\n`,
  anything else
  `SpaceLink: cannot watch ${folder} (${code}); changes under it will not be noticed.\n`.
  The rest of the vault keeps its watch.
- **`watchFolder(folder, stats)`** (IX:1348-1383): no-op if closed or already watched. A failure
  to watch the root throws (a failure to start); any other folder is refused and skipped.
  - Its `error`: on the root, ENOENT emits `gone` and anything else emits `error`; on another
    folder, refuse it and `forget` it.
  - Its `change(type, name)`: ignored without a name or if this watch was replaced; otherwise
    `onEntry`. A failure logs `SpaceLink: could not follow a change in ${folder} (${message}).\n`.
- **`walk(folder, announce)`** (IX:1391-1419): if not watched, `lstat` it and watch it (links are
  never followed); `readdir` (a failure ends quietly); for each entry not skipped: a folder
  recurses, a regular file is added to the folder's file set and, with `announce`, emitted as
  `change('rename', rel)`.
- **`forget(folder)`** (IX:1325-1339): record it in `forgotten` (pruning entries older than 4 s),
  close and drop the watches on it and everything under it, and emit `change('rename', rel)` for
  every file their sets held. `announceChange` then checks each one against the disk: gone is a
  remove, still there (the folder was replaced by one holding a file of the same name) is an
  upsert.
- **`folderGone(folder, entry)`** (IX:1427-1444): `stat` the root (links allowed there) or `lstat`
  any other folder. Still the same folder: nothing (Linux reports `chmod` and `touch` on a
  folder like a deletion). The root: emit `gone`. Otherwise `forget` it and, if a folder now has
  its name, walk that one with `announce`.
- **`onEntry(folder, entry, type, name)`** (IX:1452-1492):
  1. A watch reports its own folder going under the folder's own name. If `name` is the folder's
     basename, no file or watched folder inside has that name, and `lstat(folder/name)` finds
     nothing: on `rename` call `folderGone`, and stop either way.
  2. If the name is not skipped, `lstat(folder/name)`:
     - a folder: drop the name from the file set; if a watch under that name is on a different
       folder, `forget` it; if the name is not watched, `walk` it with `announce` (a folder moved
       in has its files announced);
     - a file: add the name to the set; nothing there: remove it from the set;
     - if a watch was held under the name (a watched folder is gone or replaced by a file):
       `forget` it, and stop if nothing is there now;
     - else if nothing is there and the name is in `forgotten`: stop (the parent's second report
       of a folder already handled).
  3. Emit `change(type, rel)`. Skipped names are emitted too; `announceChange` drops them.
- Start (IX:1494-1499): `watchFolder(root, statSync(root))` synchronously, then `walk(root, false)`
  in the background (failure logs
  `SpaceLink: could not watch every folder of the vault (${message}).\n`). Stopping closes every
  watch.
- In Node, `onEntry` calls for different events run concurrently. A port may serialise them per
  context; the result is the same or better.

**Found in a new folder, in the port.** A note moved into a folder made for it is found by the walk of
that folder before the report that it left its old place, and the history took it for a new note and a
deleted one. So files a walk finds are announced after the reports already on their way: up to five
rounds, 20 ms apart, while walks keep finding something. Node passes the reports on in the order they came.

### 3.4 Recursive mode: `watchRecursively` (IX:1233-1238)

The platform's recursive watch, relayed as it is. See quirk 4 for what it misses.

### 3.5 `announceChange(filename)` (IX:405-434): the single decision point

1. No filename: nothing.
2. `rel` = the filename split on `/` or `\` and joined with `/`.
3. The leaf starts with `.` (the temp prefix included): nothing.
4. `mark = lastLanded` (§4.1), taken before anything is read.
   `entry = store.resolveOnDisk(rel)`; any error (hidden, skipped, a link, outside, root missing):
   nothing.
5. `info = stat(entry.absolute)` (an error means absent). A folder: nothing.
6. An attachment over 32 MiB (the most the API takes; `tooBigToRead`) goes by its listing
   pseudo-hash `sha256("size:mtime")` and is not read: a recording of a few GiB took seconds at each
   change, and everything behind it in the queue waited, past the echo window. It is announced at
   most once a second; sooner than that, `announceChange` answers how long to wait, and the report
   is queued again then, so the last change is always announced.
   Otherwise, when `info` exists, `hash` = the SHA-256 of the file's bytes, read a piece at a time (1 MiB) and
   never held whole, with no size limit. A read error means absent for a note (`/\.md$/i`, which a
   listing also leaves out when it cannot read it); an attachment that cannot be read (locked by the
   program copying it in, not ours to read) gets its listing pseudo-hash `sha256("size:mtime")`
   (vault.md §3.4) instead and is announced as present. One gone since step 5 (ENOENT, ENOTDIR) is
   absent. Reading it whole once took the Rust server
   to the file's size in memory and made Node announce a file over 2 GiB as removed.
7. **Absent:**
   - `isOwnEcho(entry.relative, "")`: nothing;
   - `alreadyAnnouncedGone(entry.relative)`: nothing **(f67b534)**;
   - otherwise `noteSeen(rel, "", mark)` and broadcast `{"type":"remove","path":rel}`.
8. **Present:** `isOwnEcho(rel, hash)`: nothing. Otherwise
   `noteSeen(rel, hash, mark)` and broadcast `{"type":"upsert","path":rel,"hash":hash}`.

Watcher events carry **no `origin` key**. Paths are canonical (`entry.relative`).

### 3.6 Atomic replaces

- The server's own writes create `.spacelink-tmp-<uuid>` and rename it over the target. The temp
  name is dropped at step 3; the rename's event for the target is an echo (§4).
- An outside atomic replace produces an event for the target name on the folder's watch.
  Watch **folders**, never individual files, or replaced files go silent.

### 3.7 Rust notes

- `notify` 9.0.1 (inotify, FSEvents, ReadDirectoryChangesW) is fine. Whatever its recursive mode
  does, keep the explicit walk-and-announce for folders that appear and the announce-known-files
  step for folders that go: `notify` synthesises neither.
- `notify` yields absolute paths. Make them relative to both `root` and its canonical form
  (FSEvents reports `/private/var/…` for `/var/…`), and drop anything under neither.
- A folder moved away and straight back is the same folder at the same name by the time its parent's
  reports are handled. `notify` drops its watches on a path reported moved away and on every folder
  under it, where Node's follow the folder. So with one watch per folder, a rename report for a
  watched folder counts as its going and coming back: its files are announced, and it is walked and
  watched anew. Any other report of a folder that is still the same one is no news.
- Queue overflow (`IN_Q_OVERFLOW`, notify's `Rescan` flag): log once
  `SpaceLink: may have missed some changes under ${root} (too many at once); devices were told to catch up.\n`,
  look through the folders without announcing (end the watch of every folder that went or is not
  the one the watch was taken on, then walk and watch every folder without one: those made,
  replaced or renamed meanwhile), and end every change stream of the folder (§5.6), at every overflow: each device reconnects and catches up from a listing, which
  holds whatever was dropped. Only logging left every device stale until it happened to reconnect.
  Node cannot see the overflow (libuv drops the notice), so it ends the streams on the flood
  itself (§3.2).
- Run `announce_change` strictly in order per context (one task and an mpsc channel), dropping a
  path that is already waiting its turn, as Node does (§3.2).

---

## 4. Echo suppression **(f67b534)**

### 4.1 Data and functions (IX:296-399)

```
recentWrites:  Map<rel, [{hash, at, seq}]> // every hash in the last 4 s, oldest first
lastLanded:    integer                     // the seq of the change that landed last, across every path
recentRemoves: Map<rel, at>

noteOwnWrite(path, hash):
    now = now_ms()
    recentWrites[path] = recentWrites[path] (or []) + [{hash, at: now, seq: null}]   // not landed
    for each (key, writes): keep only entries with now - at <= 4000; drop the key if none are left
    if hash != "": delete recentRemoves[path]

noteLanded(path, hash):                    // the change is on disk now, or failed
    lastLanded += 1
    seq = lastLanded for every entry of recentWrites[path] with that hash and seq null

noteSeen(path, hash, mark):                // the watcher's own finding, not an echo
    now = now_ms()
    later = entries of recentWrites[path] with seq null or > mark   // saves the read may have missed
    recentWrites[path] = ([{hash, at: now, seq: mark}] if hash != "" else []) + later
                         (the key dropped if that is empty)
    prune every path past the window, as noteOwnWrite does
    if hash != "": delete recentRemoves[path]

alreadyAnnouncedGone(path) -> bool:        // IX:370-376
    now = now_ms()
    drop every recentRemoves entry with now - at > 4000
    if path in recentRemoves: return true
    recentRemoves[path] = now; return false

isOwnEcho(path, hash, mark) -> bool:       // IX:387-399
    writes = recentWrites[path] (or []) filtered to now - at <= 4000
    index = last index i with writes[i].hash == hash; if none: return false
    if any of writes[index+1..] has seq not null and <= mark: return false   // put back since
    recentWrites[path] = writes[index..]   // everything older is already replaced on disk
    return true
```

`hash == ""` means "gone". A suppressed event does not extend the window.

### 4.2 Who records what

| Action | Recorded | Broadcast |
|---|---|---|
| `PUT` that changed the file | `noteOwnWrite(rel, newHash)` by the store, after the temp file is written and **before** the rename (VS:617) | `{"type":"upsert","path":rel,"hash":h,"origin":client}` |
| `PUT` with the same content | nothing | nothing |
| `DELETE` | `noteOwnWrite(rel, "")` **before** the `rm` (VS:674) | `{"type":"remove","path":rel,"origin":client}` |
| `rename` | `noteOwnWrite(from, "")` then `noteOwnWrite(to, hash)`, **before** the move (VS:700-701); `hash` is `hashFor(source)` (cache when size and mtime match, else read), or the listing pseudo-hash of an attachment over 32 MiB (§3.5) | `{"type":"rename","from":from,"to":to,"origin":client}`, no hash |
| watcher upsert | `noteSeen(rel, hash, mark)` (§4.1) | `{"type":"upsert","path":rel,"hash":h}` |
| watcher remove | `noteSeen(rel, "", mark)`; `recentRemoves[rel]` set | `{"type":"remove","path":rel}` |
| any of these, once the rename or `rm` is over, failed or not | `noteLanded` with the same path and hash | |
| any failed API call | nothing (a note made before a failing rename stays; harmless) | nothing |

- `rel`, `from` and `to` are the store's canonical paths, so API and watcher use the same keys.
- The broadcast goes out before the HTTP response.
- `client = String(header x-spacelink-client ?? "")`: a missing header gives `"origin":""`, the
  key still present.

### 4.3 What the rules achieve (the tests depend on each)

- An API save is announced once, with its origin; the watcher's echo is dropped even under load,
  because it is noted before it can be seen.
- Two quick saves of one note (A then B) are both noted; the watcher reading A after B was noted
  still finds A in the list and drops it, then keeps only B onward.
- A save put back over a later one is announced: with v1 and v2 both saved through the API, v1
  found on disk after v2 had landed is a program on the sharing PC restoring it, not the echo of
  the first save. (`mark` is `lastLanded` taken before the watcher reads, as for `noteSeen`.)
- A later outside change that repeats an earlier hash is announced, because `isOwnEcho` forgets
  everything before the matched entry, and `noteSeen` forgets everything noted before the watcher
  began to read. Without the second, an API save of v1, an outside save of v2 and an outside undo
  back to v1 within the window left `[v1, v2]`, and the undo was dropped as v1's echo; an API
  delete, an outside restore and an outside delete again left `["", restored]`, and the second
  delete was dropped. A save that had not landed when the read began stays, so its echo is still
  dropped; going by when it was noted instead, a save still on its way to disk was forgotten and
  announced as nobody's (150 of 6000 in the Rust server, which syncs the file in between).
- An outside delete reported several times (a folder's own watch and its parent's, `sed -i`'s
  scratch file) goes out as one remove. A file written since (by the API or seen by the watcher)
  clears the record, so delete, restore and delete again announces two removes.
- A file deleted and put back with the same bytes after an API write is announced as `remove`
  then `upsert`: the remove forgets `recentWrites[rel]` (`noteSeen(rel, "", mark)`).
- A rename gives no origin-less upsert for `to` and no remove for `from`.
- The window is 4 s. A notification delayed longer (FSEvents latency, a loaded machine, a network
  filesystem) leaks through as an origin-less event. Keep 4000 ms.

---

## 5. `GET /api/events`

### 5.1 Request

- Reached after CORS, OPTIONS, health and the auth endpoints (http.md §4). The pathname must be
  exactly `/api/events` and the method `GET`; anything else is the 404 fallback.
- Credential: `?token=` if the key is present (JS-trimmed, first occurrence, `+` as space), which
  overrides the `Authorization` header; otherwise the bearer header (http.md §5.1).
- Failure: `401 {"error":"A valid access token is required."}`.

### 5.2 Response

```
200
content-type: text/event-stream; charset=utf-8
cache-control: no-store
connection: keep-alive
x-accel-buffering: no
```

plus the CORS headers when `Origin` was sent, and `Date` and `Transfer-Encoding: chunked` from the
HTTP layer. Body, UTF-8, each item flushed at once:

1. `: connected\n\n` immediately (IX:973). The headers and this comment must reach the client
   right away: `EventSource.onopen` fires on them and starts the client's catch-up.
2. The heartbeat, `event: ping\ndata: {}\n\n`, immediately after it and before the stream joins
   the listeners, then every 25 s from the open (`SSE_PING_MS`). Byte for byte: a named event
   with the data `{}`. It replaced a `: ping\n\n` comment, which `EventSource` never shows to
   script, so a client could not tell a quiet stream from a connection that had died without a
   FIN (sleep, roaming, a NAT that forgot the mapping). A named event reaches
   `addEventListener('ping')` only; `onmessage`, all an older client listens with, never sees
   it. The `data:` line is what makes a browser dispatch it at all (an event with no data is
   dropped), and `{}` keeps a naive line-by-line reader that parses every `data:` as JSON from
   choking on it. The one at the open tells a client from the start that this server beats.
3. Each change: `data: <compact JSON>\n\n`. One `data:` line, one space, never `event:`, `id:` or
   `retry:`. The client listens with `onmessage`, which drops named events.
   After it, when the change is a new entry of the history, `event: history\ndata: <compact JSON>\n\n`
   (history.md §8.4). An entry for a change from outside can come 2 s after the change itself.
4. No backlog, no replay, no `Last-Event-ID`.

Each of these goes only to a listener who may read the file. Nobody has rules yet, so that is everybody;
a rename one of whose names may not be read would arrive as an `upsert` or a `remove`.

No compression and no timeout on this response.

### 5.3 Event JSON (key order as listed)

| Source | JSON |
|---|---|
| API PUT | `{"type":"upsert","path":"<rel>","hash":"<64 hex>","origin":"<client>"}` |
| API DELETE | `{"type":"remove","path":"<rel>","origin":"<client>"}` |
| API rename | `{"type":"rename","from":"<rel>","to":"<rel>","origin":"<client>"}` |
| watcher change | `{"type":"upsert","path":"<rel>","hash":"<64 hex>"}` |
| watcher deletion | `{"type":"remove","path":"<rel>"}` |

- Paths: `/`-separated, relative, canonical, never with a hidden or skipped segment.
- `hash` is the SHA-256 of the file's bytes, attachments included, so it never equals an
  attachment's listing pseudo-hash (vault.md §3.4), except for an attachment the watcher could not
  read (§3.5 step 6), which carries that pseudo-hash. The client ignores `hash` in events.
- Escaping follows `JSON.stringify`; a newline in a name stays inside one `data:` line.

### 5.4 Lifecycle (IX:966-1029, 326-348)

- The response joins `context.listeners` after `: connected` is written.
- `broadcast(event)`: serialise once; for each listener in insertion order, drop it if ended or
  destroyed, else write; a throwing write drops it. Errors never propagate.
- No back-pressure: Node buffers without limit for a stalled reader (fix 1).
- **Re-check** every 5 s (IX:992-1021) with `identify(sameCredential)`:
  - someone, whose context is the one this stream was opened on: keep the stream (a static-token
    stream always passes);
  - someone whose folder is another one now (`--set-vault`, a replaced link): end the stream as
    below. The device reconnects and hears of the folder it now has. Kept, the stream went on
    telling it about the notes in the old one, which can be somebody else's;
  - none: clear the re-check and `response.end()` (a clean end of the chunked body, no final
    event); the client's reconnect then gets 401;
  - throws (for example an unreadable accounts file): keep the stream and log
    `SpaceLink: could not re-check an open stream (${message}).\n` once per stream.
  - Side effect: `identify` may open and watch a new folder through `vaultFor`.
- The request's `close` clears both timers and removes the listener (IX:1023-1027).

### 5.5 What the web client expects (RV)

- One `EventSource` per adapter, opened only while something watches:
  `${origin}/api/events?token=${encodeURIComponent(token)}` (RV:651-663).
- `clientId()` is a fresh `crypto.randomUUID()` per adapter (RV:82), sent as `x-spacelink-client`
  on every request (RV:438). Events whose `origin` equals it are dropped (RV:681).
- Only `upsert`, `remove` and `rename` are accepted. Paths go through the client's
  `canonicalPath`, so an unusual spelling would be normalised or dropped there. `hash` is never
  used: the store re-reads the note.
- `onopen` resets the backoff and, after a drop or once a baseline exists, runs catch-up:
  `GET /api/files`, diffed against what it knows, retried with a 1 s to 30 s backoff while the
  stream stays open (RV:526-606). Catch-up is the only recovery, so the listing must be correct
  and cheap.
- `onerror` closes the stream (the browser's own retry is never used, so `retry:` is pointless),
  reconnects after 1 s doubling to 30 s (RV:40-41), and calls `GET /api/auth/me` once to tell a
  drop from a refusal; a 401 there stops reconnecting and emits `refused` (RV:619-637).
- Comments (`: connected`) are ignored.
- **Watchdog** (RV `HEARTBEAT_MS`, `STALE_AFTER_MS`): once the server has been heard sending a
  `ping` event, on any stream, a stream that says nothing (no event, no heartbeat, not even
  opening) for 62 500 ms (2.5 heartbeats) is taken for dead and goes through the `onerror`
  path: closed, reconnected after the back-off, credential checked, and the reopened stream
  catches up. Staleness is judged by `Date.now()`, because timers do not run while a machine
  sleeps. On `visibilitychange` to visible and on `online`, a stale stream is dropped at once;
  on `online`, a reconnect waiting out its back-off is made now. A server that never sends the
  named heartbeat never arms it. Every timer and page listener stops with the last watcher and
  on a refusal.
- The black-box harness's reader (`server/testing/serverUnderTest.mjs`, `openStream`) splits on
  `\n\n`, trims each chunk and keeps those starting with `data: `. Comments must never start with
  `data:`, and the heartbeat's chunk starts with `event:`, so it is skipped there too.
  `followStream` beside it is a whole device: it reopens a stream the server ends after 1 s, lists
  the vault, and counts the differences as events (`caughtUp: true`).

### 5.6 Shutdown (IX:1188-1199)

`endStreams()` removes every stream from every context's listeners and ends it, resolving when all
have been written out. `main` calls it before `closeIdleConnections()` (cli.md §10.1), so a stop with
devices connected takes milliseconds, not the 2 s fallback. Clients see the stream end and
reconnect when the server is back.

---

## 6. Tests that touch the feed

Black-box (they run against any binary through `SPACELINK_SERVER_CMD`):
- 200 with `text/event-stream` for `?token=<token>`; 401 for a wrong or empty token; a padded
  `?token=<token>%0A` is accepted.
- A PUT with `x-spacelink-client: device-a` arrives with `origin: "device-a"` and a `hash`.
- A folder shared by two accounts gives exactly one event, with no anonymous echo.
- A rename gives no origin-less upsert for `to`, and its event carries `origin`.
- Delete then recreate with the same bytes: `remove`, then `upsert`.
- A changed note in an existing subfolder is announced within seconds.
- The stream stays open while the re-check throws.
- A replaced vault folder is watched again, and what changed while it was being replaced reaches
  the device; the stream stays open while the folder is missing and is ended once it is back.
- A vault folder the server may not read is said once, tried again, and caught up on once it may.
- Outside deletes are announced once.

In-process only (`it.skipIf(EXTERNAL)`; they use JS internals such as `watcher.emit` or
`server.listeners`): the vanishing-folder-while-scanning test and similar. Port them as Rust unit
tests over the context, the echo maps and `announce_change`.

---

## 7. Node quirks the port reproduces

1. **Watcher events have no `origin` key**; API events always do, possibly `""`.
2. **Same-content saves are silent**, from the API and from the watcher alike (the watcher's hash
   is an echo of the last noted one).
3. **No backlog**: events while a device is disconnected are lost; catch-up reconciles.
4. **Recursive mode (macOS, Windows) misses folder-level changes.** A folder deleted or moved away
   reaches `announceChange` as its own path and is dropped at step 5 or announced as a `remove`
   of the folder path if it is already gone. Its files are announced only if the platform reports
   each (FSEvents usually does for `rm -r`, not for a move to the Trash; ReadDirectoryChangesW
   reports only the folder). A folder moved in is ignored, and its files are not announced. The
   client tolerates a `remove` of a folder path. A port that uses one strategy everywhere (§3.3)
   is better; see fix 2.
5. **Lexical context keys** (fixed in both servers, §2.2): one real folder under two spellings
   was watched twice and had two sets of per-file locks. A new spelling now joins the context
   of the folder it leads to, if that folder is already open, and leaves it once it leads elsewhere.
6. **Changes while the root is away are not announced** one by one; the streams are ended once it is
   watched again, and each device finds them in a listing (§3.2).

## 8. Node bugs the port fixes (and the Node fix that should follow)

1. **Unbounded buffering for a stalled reader** (IX:343). A device that stops reading (a sleeping
   laptop behind a proxy that keeps the TCP connection) makes Node hold every event in memory.
   - Port: a bounded queue per listener (for example 1 024 events); on overflow, end that stream.
     The client reconnects and catches up, so nothing is lost.
   - Node fix: check `listener.writableLength` before writing and end the stream past a limit.
2. **Recursive-mode gaps** (quirk 4).
   - Port: use the folders-mode logic on every platform: keep per-folder file sets from the
     events and walks, announce each known file when a folder goes, and walk a folder that
     appears. Never announce a folder path as a remove.
   - Node fix: use `watchEachFolder` on macOS and Windows too, or add the same bookkeeping to
     `watchRecursively`.
3. **Timers cleared only on `close`** (IX:1023-1027). When the server ends a stream (a failed
   re-check, shutdown), the keep-alive and re-check timers run until the connection's `close`
   fires; a ping written in between goes to an ended response.
   - Port: stop the keep-alive, the re-check and the listener registration in the same step that
     ends the stream.
   - Fixed in Node: the beat stops at a stream that was ended, and an ended stream not read
     within five seconds is destroyed. A beat written to one used to end the process.
