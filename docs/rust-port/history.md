# History

Who changed what, the text from before, the files that keep them, and the endpoints that read
them. The sources of truth are `server/history.mjs` (HI) and, for how it is called,
`server/vaultStore.mjs` (VS) and `server/index.mjs` (IX); in Rust `src/history.rs`,
`src/history/`, `src/vault/patient.rs` and `src/http/caller.rs`. All of this is newer than the
revision the other files were written against (README), so there are no line numbers here.

What a reader is told about it is in [SERVER.md](../SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it).
**A vault may be opened by either server in turn, or by several PCs through a synced folder, so
the files are a contract**: `server/testing/fixtures/history-log/` is read by the tests of both.

Two rules hold throughout:

- a person's change is made, whatever goes wrong here;
- an AI's is refused when its history cannot be kept, so that everything an AI did can be undone.

---

## 1. Constants

| What | Value |
|---|---|
| biggest text kept (`MAX_KEPT_BYTES`) | 8 MiB |
| biggest note copied before anybody changed it | 1 MiB |
| text files: known from before the first change | `.md`, `.base`, `.canvas`, any letter case |
| a run of a person's saves ends after | a pause of 10 min, or 60 min in all |
| a run is written down | once a minute, and at its end |
| watch lock: touched every, stale after | 5 s, 15 s (off this PC's clock either way) |
| a file is still before an outside change is written | 2 s, for the cases of §6 |
| outside changes are one session when closer than | 5 s |
| `known` is written | at most every 10 min, and at the end |
| texts never dropped to make room | those of the last 7 days |
| a text no log names is dropped after | 2 days |
| another PC's months and `known` are deleted | 30 days past the limit |
| a PC whose `known` cannot be read counts as in use | for 120 days after the last sign of it |
| a clock may be wrong | when it is over 30 days later than when this PC was last here |
| an outside entry is held against another PC's log for | 24 h |
| a question to the history is waited for | 3 s for a person's change, 10 s for anything else |
| undo ids in one request | 100 |
| page of `GET /api/history` | 1 to 500, default 100 |
| `--history-days`, `--history-size` | 1 to 3650, default 90; 10 to 100000 MB of 1 000 000 bytes, default 1000 |

---

## 2. Files

`<vault>/.spacelink/history/`, folders 0700 and files 0600. The vault's own folder is never made for
it. Nothing is written through a link: `.spacelink` or `history` being one, or no folder, is `ENOTDIR`,
and the history is not kept.

| Name | What |
|---|---|
| `.gitignore` | `*`, made again when it is missing and there is something to write; never a reason to fail |
| `YYYY-MM.<device>.ndjson` | the log of a month (UTC), one line of compact JSON for each change |
| `texts/ab/<sha256>.gz` | a text, gzip, under the SHA-256 of its bytes unpacked |
| `known.<device>.json` | `{"v":1,"time":…,"days":90,"keeps":1,"files":{"<path>":"<sha256>"}}`: when this PC last looked, how many days it keeps, and that it goes by the days of the others. 0.5 writes neither `days` nor `keeps`. While the clock is not gone by (§7) also `"doubted":{"seen":…,"since":…}`: what it said when it last was, and since when it is not |
| `since.<device>.json` | `{"v":1,"time":…}`: from when on nothing is missing from this PC's logs (§7) |
| `watch.<device>.lock` | the id of the process that records outside changes: 16 hex digits, no line end |
| `.tmp-…` | half-written files. None ends as a finished one does |

`<device>` is 8 lower-case hex digits (accounts.md §1.3). **Every PC writes only its own files and
reads those of all.** Two processes of one PC may append to one log: a line is one `write` in append
mode.

### 2.1 A line

Keys in this order, those with nothing to say left out (`false` and empty lists too):

```
v id time action path from names before after noBefore noAfter size actor session why task
undoes restores proposal approvedBy edited until saves late void spares
```

- `v` is 1. `id` is 9 characters of base 36, the time in ms with zeros in front, `-`, 8 hex digits:
  ids sort by time, and `time` is the time of the id.
- `action`: `create`, `edit`, `remove`, `rename`, or `forget`, which is no change (§7).
- `before`, `after`: hashes, also names in `texts/`. `noBefore`, `noAfter`: `"unknown"` or
  `"too-big"`, why there is no text. A hash can stand beside `"unknown"`: what was there is known by its hash
  alone.
- `size`: of `after`; of `before` for a remove whose text was not kept.
- `actor`: `{kind, id, name, via?, device?}` (§3).
- `why`: the reason, one line of up to 300 characters. `task`: the path of the note of the task (§3).
- `until` and `saves`: a run (§5). `late`: found afterwards, so `time` is when it was noticed.
- `void`: the change did not happen after all.
- `spares`: only in a `forget`, what it leaves alone (§7).
- `proposal`, `approvedBy`, `edited` are read and never written yet.
- **A line written again** has the same `id`, and the last one counts. It goes to the file of its
  `time`, not of now.

A reader drops keys it does not know. It skips a line that is no JSON, lacks a needed key or has an id
that is none, so a line torn by a crash costs only itself. A hash is looked up only when it is 64 hex
digits, since another PC's log could name `../../x`, and what is unpacked must have that hash: a text
cut short is "not kept", and is written again when it comes by.

---

## 3. Who (`caller.rs`; `identify` and the headers in IX)

| Credential | Actor |
|---|---|
| the access token | `{person, "owner", "Owner", token}`, `device` from `X-SpaceLink-Device` (cleaned, 80 characters) |
| a session | `{person, <account id>, <email>, account}`, `device` as the session has it |

On top of either, a header can **take away, never give**:

- `X-SpaceLink-Actor` (`^[a-z0-9-]{1,40}$` on the whole value) makes it `{ai, <id>, <name>, app}`. The name is
  `X-SpaceLink-Actor-Name`: printable ASCII, percent-decoded strictly, cleaned, 64 characters, and the
  id when nothing is left.
- An id that does not fit is `ai-app`, ‹An AI app›: a mistake must not turn an AI into the owner. Two such
  headers are joined with `, ` and so do not fit.
- No such header, but `X-SpaceLink-Client: assistant`: also `ai-app`. That is every memory command from
  before this header.
- `X-SpaceLink-Session` (`^[A-Za-z0-9_-]{1,64}$`) counts for an AI only; missing or wrong it is `none`.
- `X-SpaceLink-Undo` (1 to 100 ids, commas between, spaces around them allowed) and
  `X-SpaceLink-Restore` (one): 400 ‹X-SpaceLink-Undo does not name a change.› (or `-Restore`). Read once the
  body has come and the credential was asked again. An AI's are ignored.
- `X-SpaceLink-Proposal` is allowed by CORS and ignored.

From anybody, with every request that writes an entry or a suggestion, both percent-encoded as the name is;
what cannot be decoded counts as not sent, and none is ever a refusal:

- `X-SpaceLink-Why`: runs of control characters and line ends (`U+2028` too) are one space, then cleaned as a
  label, 300 characters. Empty is left out.
- `X-SpaceLink-Task`: not trimmed and not cut, as half a path names another note. Left out when over 1,000
  characters, with a character in it that a label loses (accounts.md §5.3), blank, or refused as a path; else as `/api/files` names it. Whether the
  note is there is not asked.

Accepting a suggestion takes both from the suggestion. A person's save with either is never joined with another.
`task` is left out for a reader who may not read that note, or not any more (§7.2).

`access.rs` and `access.mjs` hold the rules of an actor. Nobody has any yet, and no rules means
everything is allowed; every question below already goes through them.

---

## 4. A change through the API

`prepare(change, by)` is called with the file's lock held, **when the note's temp file is written and
synced, and before the rename over the note** (vault.md §6.3). Written before the temp file, the texts
took the last room of a full disk and the person's own save failed because of its history. A write that
fails earlier leaves no line; one that fails after it writes the line again with `void`.

1. For an AI, in this order: over 8 MiB on either side of a `PUT` or a `DELETE`: 413
   ‹"${path}" is too big to keep a copy of, so an AI cannot change or delete it.›; a text before that
   cannot be read: the 503 of point 4 with its code; full (§7): 503 ‹The change was not saved, because its
   history is full. The user can give it more room in the settings of SpaceLink.›
2. If what is there is not what was known, somebody outside changed it: a `late` outside entry goes
   first (not for a file nothing is known of).
3. The texts, then the line.
4. What fails is, for an AI, 503 ‹The change was not saved, because its history could not be kept.
   (${code})›. A person's goes on, with `noBefore`/`noAfter` or no entry, and one line on stderr for each vault:
   `SpaceLink: history cannot be kept for ${vault} (${code}). Notes are saved as usual; AI changes are refused.`

A drive can leave a call without an answer for ever. So whoever asks waits 3 s or 10 s (§1), and goes on as in
point 4 with `ETIMEDOUT`. Until that answer has come no other question is put, or each would keep one
more thread. The token of a change given up on is taken back when it does come.

`GET /api/vault` says `history: {working, days, problem?, older?}`. `older` is `true` when the `known` of another
PC has no `keeps` and was written in the last 30 days; only a person without rules is told, never an AI. The rest:
‹History cannot be kept (${code}). Notes are saved as usual; AI changes are refused.› or ‹History is
full. Notes are saved as usual; AI changes are refused until it is given more room in the settings of
SpaceLink.› It works again by itself.

---

## 5. Runs

A person's save joins the last entry when both are an `edit` of the same path, by the same actor and
the same `X-SpaceLink-Client`, less than 10 min after its `until`, less than 60 min after its `time`, and
no other entry about the path lies between. The entry keeps `before` and `id`, and takes the new `after`,
`until` and `saves`.

- The save that made the note, an undo and a restore are entries of their own. An AI's saves always are.
- Only the process that holds the watch lock joins; another one writes each save as an entry.
- A joined save is in memory until the minute is up, so a crash loses at most the last minute of
  history, and nothing of the notes.

---

## 6. Changes from outside

Written down by the one process of a PC that holds `watch.<device>.lock`, and by none with
`record_outside: false`: the server the memory command runs inside an AI app while SpaceLink is closed. That
one still records what comes through its API. Actor `{outside, "outside", "Outside SpaceLink"}`, session
`out-…`.

- `outside(path, after)` comes from the watcher, on a queue behind the announcement, with the file's lock
  held and the file read again. What is known already is no change.
- **The same bytes in an entry of the last 60 s, in any PC's log, are somebody's we know**, and not from
  outside: another server on the folder writes its line before its text lands.
- A remove, an emptied text file, an attachment and a file over 8 MiB wait until they have been still
  for 2 s. A remove and a create of the same hash in that time are a rename; one file removed and made again is one
  edit, or nothing.
- A file never seen is a `create` once the folder has been walked, and an `edit` with
  `noBefore: "unknown"` before that: undoing a create deletes.
- `catch_up` runs whenever a watch is taken: it compares the folder with `known` and the logs, and writes
  what differs as `late`. A known file gone and an unknown one with its hash are a rename. A folder that cannot be
  read is no removal of what was in it. With `replaced` (another folder is at the path: an empty mount
  point) nothing that was in memory counts.
- **The first copy.** On the first walk every text file up to 1 MiB is put in `texts/`: Node two at a time
  and behind the requests, Rust on one thread that rests 5 ms a note while somebody saves.
- An outside entry with the `before` and `after` of another PC's within 24 h is hidden: the change came
  here through a synced folder.
- Reports about `.spacelink` are dropped before the watcher counts them. With a recursive watch the
  first copy of 5 000 notes counted as a flood and ended every stream.

---

## 7. Keeping it small, and erasing

Once a day, by the holder of the watch lock:

- **everything goes by the longest `days` of all PCs that count**: this one, and each that was here within its own
  `days` and 30 more. A PC whose `known` says no `days` counts with 90, or with the `days` of this one when those are more;
- a `known` that is missing, empty or torn says nothing, and may be on its way. That PC counts with the days it said
  last while this server ran, or with 3650, for 120 days after the last sign of it: the time of any of its files, or the
  end of its last month. As long as such a PC counts no text goes for being named by no line: its list may name it;
- a log of this PC whose month has been over for 2 h is rewritten without what is older than that, and
  without what a later `forget` covers; lines that are JSON and cannot be understood stay;
- another PC's months go when they ended 30 days longer ago than that. Its `known`, `watch` and `since` go once it
  no longer counts and has no log any more: with its months still there the days of nobody would be known;
- a `forget` line is held as long as any line it may cover, of a PC that no longer counts as well: an entry somebody
  still has would be listed again without it;
- texts no line names go, once 2 days old. The texts notes hold now are kept, and do not count;
- while what is left is over `megabytes`, the texts of the oldest entries go, never one of the last 7 days. The
  entries stay, with `textKept: false`. The last 7 days alone being over it is "full".

**A full disk.** What there is no room to write is put off until the texts and the months of others are gone, and is
done then: the logs, `known`, `since`, the suggestions. `since` is written where it stands when there is no room for a
second file.

**A clock that jumps.** When it is over 30 days later than `known` or the last sweep says this PC was here, nothing is
cleared for a day, and then only if it still says so. What it said when it was last gone by (`seen`) and since when it is
not (`since`) are written into `known`, whenever that is written, as `doubted`; without it the next start would take the
time in `known` for right. So the day goes on over a start, by the clock that is doubted. Set back to before `since`, or on
by over 30 days once more, it is doubted for a day from then. As soon as it is no longer over 30 days later than `seen` it is
gone by again. While it runs the Node server also asks a clock that only goes forward for that day.

Entries older than `days` are left out of a listing from the moment they are, swept or not.

`forget(path)` writes one `forget` line whose `names` are the path and all its earlier names, then
deletes the texts nothing else uses, neither an entry nor a file as it is now. From that line on nothing older is known of those
names, whoever wrote it. The lines themselves go with the next sweep; they hold no text. A `task` that is one of
the names is taken out of this PC's lines at once, by spaces in its place, and out of the suggestions.

Somebody from whom something is hidden erases only what they see (§7.2). What there is about the names and they do not
see is in `spares`: ids in pairs, `[after, upTo, after, upTo, …]`, of entries and suggestions. What has an id above the first and
not above the second of a pair is not erased, as an entry, a suggestion or a task. `""` is before all ids. A `forget` without
`spares` erases all.

### 7.1 From when on it is whole

`since.<device>.json`, written only by the holder of the watch lock, only when it changes, and never made
earlier but by a first look at a folder. A first look: now. A `known` and no `since`: the oldest line of this PC, and at least 90 days
ago. No `known` that can be read and a `since`: now, as nobody knows what was changed meanwhile. A `known` without `keeps`, of any PC: at
least 90 days before its `time`, as 0.5 took the texts of all. A sweep
that takes own lines for their age moves it past them. Never later than now, and what a clock wrote that was ahead is put
right. One without `v`, or with a `time` that is no whole number from 0 on, is none. Nobody is told of it yet.

### 7.2 A note that is hidden now

For a reader from whom something is hidden, the lines are gone through from the newest to the oldest with a set of
closed names. A line is seen when its names may be read and its `path` is not closed. A rename from A to B with
B hidden or closed closes A. What opens a name again for what is older is only a `remove` or a `rename` away from it that a
person or an AI made, never what was seen from outside, which may be late, and not a `remove` that was taken
back. An entry that is not seen is as one in a hidden folder everywhere: not listed, not followed, not named in
`undoes` or `restores`, not to be taken back, a 404 for its text. A suggestion is asked for in the same way, at the place of its id
among the lines: one that is not seen is not listed or counted, told of, settled or accepted, and a 404 for its text.
`server/testing/fixtures/moved-cases.json` holds both servers to it.

What a name may be asked is remembered for one walk, and the task of an entry is looked at only when the entry is given
out. Node gives everybody else a turn after every 1 000 lines.

---

## 8. Endpoints

All need a credential, answer `cache-control: no-store`, and 503 ‹The history could not be read.
(${code})› when it cannot be. A wrong method is the 404 of http.md §6.13.

### 8.1 `GET /api/history`

Query, checked in this order, each 400; one that is there but empty is wrong too:

| Key | | Refused with |
|---|---|---|
| `limit` | 1 to 500 | ‹limit must be a number from 1 to 500.› |
| `since`, `until` | ms, digits only, compared with `time`, both ends included | ‹since must be a time in milliseconds.› |
| `kind` | `person`, `ai`, `outside` | ‹kind must be person, ai or outside.› |
| `before` | an id: only what is older | ‹before does not name a change.› |
| `path` | a path as everywhere | the 400s of vault.md §2 |
| `actor`, `session` | an id nobody has is an empty list | |

`200 {"entries":[…],"next":<id or null>}`, newest first. An entry is its line as in §2.1, plus `undone` (a later entry that is not itself undone names
it in `undoes`) and `textKept` (the text **before** is there; always true for a create and a rename). `next` is the
last id of the page when there are more.

`path` follows renames backwards: from the newest entry on, a rename *to* a name in the set adds its
`from`, which counts for older entries only. A rename away from the name is listed too.

### 8.2 `GET /api/history/text?id=…&side=before|after`

400 ‹side must be before or after.›, 404 ‹There is no such change.›, 410 ‹That version is no longer kept.›
(also for a side the entry never had). Else the bytes, with `content-type` by the entry's `path`,
`content-length` and `etag`. For `after` the file as it is now serves too, when its hash is that one.

### 8.3 `POST /api/history/forget`

The body as for a rename, with ‹The request body must be a JSON object with a path.›; then the credential
again. An AI: 403 ‹Only a person can erase history.› Not allowed to write there: 403 ‹You are not allowed to
change "${path}".› Not written: 503 ‹The history of this note could not be erased. (${code})›. Else
`200 {"path":…,"forgotten":<number of entries>}`.

### 8.4 The event

After the unnamed event of a change (feed.md §5.3), on the same stream:
`event: history\ndata: {"id","action","path","from"?,"actor"}\n\n`. A named event, so `onmessage` of an older
client never sees it. Sent for a new entry only: not for a save that joined one, a `void`, a `forget`, or what
`catch_up` finds.

---

## 9. What an older server or client does

- **Old server, folder with a history**: `.spacelink` begins with a dot, so it is never listed or touched.
  Its changes are found later, as `late` ones from outside.
- **Old client, this server**: no new header, so its changes are the credential's (or `ai-app`'s, §3). It ignores
  the new keys of `/api/vault` and the named event.
- **New client, old server**: no `features` in `/api/vault`, so it sends no new header (which that server's CORS would
  refuse) and shows no history.

## 10. Where the two servers differ

- **When watching begins.** Node before it listens, Rust once the port is bound: a server that could not
  start would leave files beside those of the one that has the port.
- **Which questions stop the next** (§4). In Node only a *change* given up on, in Rust any question. Seen only on a drive that
  does not answer.
- What a client can see on a drive that answers is the same: `server/history.test.mjs`, run
  with `SPACELINK_SERVER_CMD`, asks both the same questions about one folder and compares status, headers and
  body.
