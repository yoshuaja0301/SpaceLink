# AI models: answers from the notes

A question about the notes, answered by a model the owner connected, and every sentence of the answer looked up in the
notes before anybody sees it. The source of truth is `server/models.mjs` with `address.mjs`, `ask.mjs` and
`modelKinds.mjs`; in Rust `src/models.rs`, `src/models/` and `src/common/address.rs`. All of this is newer than the revision
the other files were written against (README), so there are no line numbers here.

What a reader is told about it is in [ASK.md](../ASK.md), [AI-MODELS.md](../AI-MODELS.md) and
[SERVER.md](../SERVER.md#ai-models-answers-from-your-notes).

**The files of cases decide.** Both servers read `server/testing/fixtures/`: `addresses`, `ask-check`, `ask-prompt`,
`keep-cases`, `model-errors` and `model-streams`. Where one of them says something else than this page, the page is wrong.
`server/models.test.mjs` asks either server from outside, and a made-up service
(`server/testing/modelUnderTest.mjs`) writes down what reaches it.

Four rules hold throughout:

- nothing is sent anywhere before the owner chose a model, and then only the question, the questions before it and the
  passages the request names;
- the server reads the passages itself. No text of a note is ever taken from the app;
- a sentence whose quote is not in a passage that was sent never reaches the app as a sentence;
- the key of a service is in `models.json` and in the header of the request. It is in no answer, no log and no error.

*Characters* are code points here, *lines* count from 1 with both ends, a *day* is a day in UTC. *Cleaned* means that every run
of white space and control characters is one space, and then trimmed. `tokens(s)` is
`ceil(2 · ASCII characters / 7) + all other characters`.

---

## 1. The files

Beside `accounts.json`, with the rights of `keys.json`: folder 0700, file 0600, written beside and renamed, the mode tightened
when read. `models.json` may be a link: what it leads to is written. A file that was left behind while it was written
(`<name>.<12 hex>.tmp`) holds keys as well, and is deleted at the start, after each write and by `--remove-models`.

**None of them may lie in a vault**, where others could read it. The server does not start then, and the commands that give an
account or a key a folder (cli.md §5.2) change nothing: ‹models.json must not lie in a notes folder, where others could read
it. Choose another folder for the notes, or keep the accounts elsewhere with --accounts.› A server that runs answers everything
about such a vault with 503 ‹This folder also holds the keys of the AI models, so its notes are not given out. The owner of
this server has to choose another folder.›

**`models.json`**, read again whenever it has changed on the disk:

```json
{"version":1,
 "connections":[
  {"id":"c-7f3a9b2c41d0","kind":"claude","name":"Claude","key":"…","added":"2026-12-26"},
  {"id":"c-01d2aa90be11","kind":"own","name":"Ollama","address":"http://192.168.1.20:11434","key":null,"window":16384,"keptTo":null,"added":"2026-12-26"}],
 "uses":{"answer":{"connection":"c-7f3a9b2c41d0","model":"claude-opus-5-6","outside":true,"effort":true},"look":null,"listen":null},
 "who":"owner","keep":["Health"],"keepHidden":true,"limit":300000,"hours":3}
```

- A missing file counts as one with nothing connected. A request that only reads never makes it.
- A field nobody knows is kept when the file is written. `limit` and `hours` that are missing are 300000 and 3; `null` is
  no limit.
- It cannot be read when it is no JSON object, `version` is no number or above 1, or `connections` is no list. Then every use is off,
  nothing is written, and the owner is answered 409 to everything here (§5). One entry that makes no sense is passed over and
  kept.
- `keptTo` is `{"ip","model"}` or null: where the kept folders may go too (§3).

**`models-use.json`**: `{"version":1,"days":{"2026-12-26":[{"connection","service","outside","use","who","asked","read","written"}]}}`,
with `seconds` for `listen`. 62 days, written at most every 5 s and at the end. One that cannot be read is renamed to
`models-use.broken.json`.

## 2. Addresses

`whereTo(ip)` says `own`, `outside` or `never`; `addresses.json` has the cases. **Own** are `127.0.0.0/8`, `::1`,
`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` and `fc00::/7`, but not `100.100.100.200` and
`fd00:ec2::254`. An IPv4 address inside an IPv6 one is judged as itself.

- An own program is reached at an address that is `own`, and nowhere else, whoever typed it.
- **A name is looked up before every connection, what it leads to is judged, and the connection goes to that very
  address.** A name that changes afterwards leads nowhere new. Of several, those that are `own` are tried in their order.
- Redirects are never followed, and no proxy of the system is used.
- The form: `http` or `https`, a host, a port or none, then nothing, `/` or `/v1`. A host whose last part is all digits and
  that is no IPv4 address (`127.1`, `2130706433`) is refused as typed wrongly. Kept in small letters, without the end and
  without a usual port.
- A changed address forgets the key, unless the same request brings one.

## 3. What may leave

`mayLeave(path, use)` is the only place that decides it. `keep-cases.json` holds both servers to it.

| The use runs | In a kept folder | Elsewhere |
|---|---|---|
| at a company (`outside`) | no | yes |
| at `127.0.0.0/8` or `::1` | yes | yes |
| at another own address, and `keptTo` has this address and this model | yes | yes |
| at another own address, else | no | yes |

**Kept folders** are `keep`, and while `keepHidden` is true also every folder that an AI key or an app is refused by name
(`none`) in `keys.json`, with those the desktop app hands over (`hidden_from_ais`; Node has none). It is worked out at every request.
A folder means what it means in the rules: itself, all in it, and the note of its name beside it, whatever the capitals. When the
rules cannot be read, everything is kept.

**A kept file that gets another name stays kept** (`follow`, the `moves` of `keep-cases.json`). `POST /api/rename` asks for it before
the store moves anything, and not for a change that is only suggested. The files of a folder come one after the other, so a new folder
in which nothing else lies goes on `keep` in the place of the old one. Where other notes lie, the file goes on it by its own name, but
not when the owner moves it. Who agrees to what an AI suggested does not move it as the owner. When `models.json` cannot be written:
500 ‹It was not moved, because the settings of the AI models could not be written: CODE.› Without that file, and when it cannot be read, nothing
is looked at. A `PUT` and a `DELETE` are no rename, and what happens on the disk is not seen.

**An own program is looked at before every answer, every try and every choice**: `GET /api/tags`, and `GET /v1/models` where that
is no list. A model with a `remote_host` or `remote_model`, or a name that ends in `:cloud` or `-cloud`, runs at Ollama and is
`outside`. When the chosen one has become so, nothing is sent, the use is turned off, and the answer is 409 (§6). A list that
does not come is `away`, a model that is not in it `model`: what cannot be told is never taken for one's own.

## 4. What is spoken with each

| | Claude | OpenAI | Gemini | Own program |
|---|---|---|---|---|
| Models | `GET /v1/models?limit=1000` | `GET /v1/models` | `GET /v1beta/models?pageSize=1000` | `GET /api/tags`, else `/v1/models` |
| Answer | `POST /v1/messages` | `POST /v1/responses` | `POST /v1beta/interactions` | `POST /v1/chat/completions` |
| Key | `x-api-key` | `Authorization: Bearer` | `x-goog-api-key` | `Authorization: Bearer`, if any |
| Kept there | not said | `store: false` | `store: false` | |
| Whole when | `message_stop` | `response.completed` | `interaction.completed` | `[DONE]` or `finish_reason` |

The whole requests are in `ask-prompt.json`, the streams in `model-streams.json`. Easily missed:

- Beside `content-type`, `user-agent: SpaceLink` and the key there is no header that says who asks or from where.
- Claude: `anthropic-version: 2026-10-21`, no `temperature`. For the models that `ask-prompt.json` names, `"fallbacks":"default"`
  and the header `anthropic-beta: server-side-fallback-2026-07-01`, both or neither. A 400 to that is asked once more
  without them, and that is remembered until the server restarts. A block `fallback` in the stream means that another model begins
  anew: what came is thrown away (`again`, §7).
- **An own program is told not to think**, with `"reasoning_effort":"none"`. What a model thinks counts into `max_tokens`,
  and that was used up before the answer began. What it thinks all the same is passed over: `reasoning`, `reasoning_content`, and what
  stands between `<think>` and `</think>` at the beginning.
- One that answers 400 or 422 is asked again at once: without `reasoning_effort`, then with that and without
  `response_format`, the form written below the instructions, and then without both. What it took is remembered until the server restarts.
- **The form of the answer is sent as text, in its own order.** `sources` stand before `text`, so that a model names its source
  before it writes the sentence. A map that sorts its keys would turn that round.
- An unknown event is passed over. A stream that ends without its last event is `broken`, and so is a piece above 1 MiB or an
  answer above 2 MiB.

| | Service | Own program |
|---|---|---|
| connect | 10 s | 10 s |
| first piece of the body | 120 s | 300 s: it may load the model first |
| silence between two pieces | 60 s | 120 s |
| the whole answer | 5 min | 15 min |

**Before each request, the further ones too, it is asked whether it may still be sent**: by this person, over this connection,
about these notes. If not, nothing goes out and it is `stopped`.

Tried again at most twice, after 1 s and 4 s (times 1 to 1.2) or after a `retry-after` of up to 20 s, for 429, 500, 502, 503, 504, 529
and a connection that broke. Never once a piece came, never for `money`, never with `x-should-retry: false`, never when an own
program refused the connection.

A list of models has 20 s for all of it, at most 4 MiB and the first 500 names. A program at home is asked about those one by one
(`/api/show`, at most 1 MiB each), and about no more of them once the time is over. The certificates are those of the system; where
there are none, the log says so.

**What is counted** is what a service has and did not refuse: an answer 200, or a request that was sent and for whose answer nobody
waited, as it was stopped, took too long or broke off. It is paid for, so it counts with `tokens()` of what was sent. A status that
says no counts nothing, and neither does a connection that was never made. So it is with a recording.

## 5. Endpoints

After identify (http.md §4). `features` in `/api/vault` holds `models`; a client that does not find it asks nothing. A server
without a file for the models does not name it and answers 404 to all of these.

| Request | Who | Answers |
|---|---|---|
| `GET /api/models` | everybody who signed in | which model is on. The owner gets the settings with it |
| `POST /api/models` | owner | change `uses`, `who`, `keep`, `keepAdd`, `keepRemove`, `keepHidden`, `limit`, `hours`; then as `GET`. Of the list the whole `keep` counts first, then what is taken off, then what is put on it; 1 to 100 folders each, while the list itself may have more |
| `POST /api/models/connections` | owner | 201 `{"connection","models","usual"}`; the list of models is asked for first |
| `POST`, `DELETE /api/models/connections/<id>` | owner | as `GET /api/models`; 409 ‹This connection was changed meanwhile. Look at it once more.› when another request changed it while the new key or address was tried |
| `GET /api/models/connections/<id>/models` | owner | `{"models":[{"id","name","looks","listens","outside","effort"}],"usual"}`, kept 10 minutes |
| `POST /api/models/try` | owner | `{"ok":true,"ms","read","written"}`, for an own program `window` too |
| `GET /api/models/use?days=31` | owner | `{"today","limit","used","running","rows"}` |
| `POST /api/models/ask` | §6 | a stream, §7 |

**The owner is the access token itself.** An account, a key and an AI that uses that token are not.

In this order: 401; 404 for an address that is none; 403 ‹Only the owner of this server can connect AI models.›; 503 for a
change while stopping; 409 ‹The file models.json cannot be read, so no AI model is used. It is in ${folder}.›; 404 ‹There is no such
connection.›; 413 above 64 KiB; 400. So whoever may not change anything never learns which connections there are.

- **`key` is in no answer**, only `hasKey`.
- Everybody is told `mayChange`, `mayUse`, `limitReached` and, for each use, `on`, `service`, `company`, `model`, `outside`.
  `company` is empty when nothing leaves the owner's network. The owner is told the `connection` of each use too.
- **The usual name of an own program says where it is** (`Program at 192.168.1.20`). Everybody but the owner is told `Program at
  home` for each name that begins so, in this answer, in the stream and in every sentence.
- `hidden` is there while `keepHidden` is false too: it is what the owner decides about. A request that turns on the first use
  that is `outside` has to name those folders in `knowsHidden`, or it is 409 ‹The list of hidden folders has changed. Look at
  it again.›: nobody agrees to a list they have not seen.
- A use that is turned off, a connection that is removed or gets another key or address, and `who` back to `owner` end the
  answers that are running for it.
- A try sends one line with a made-up word and asks for that word. For an own program it fills the window behind it: one that cuts
  the beginning off without a word (`holds: false`) is found this way.

## 6. A question

```json
{"question":"why did we choose Rust?","earlier":["which language is the server in?"],
 "passages":[{"path":"Decisions.md","hash":"9f2c…","from":1,"to":9}],"replaced":[[2,1]],"disagree":[]}
```

1 to 1,000 characters and 1 to 24 passages, best first. **The number of a passage is its place in this list, everywhere.**
`earlier` holds questions, at most the last four; an answer is never sent back to a model.

| | Status | Sentence |
|---|---|---|
| 1 | 403 | ‹AI apps do not use the models of this server. The tool recall gives the passages.› |
| 2 | 403 | ‹Only the owner of this server can ask a model here.› |
| 3 | 503, 409, 413, 400 | §5 |
| 4 | 400 | ‹Ask a question of 1 to 1,000 characters.› ‹Give 1 to 24 passages, each with path, hash, from and to.› |
| 5 | 409 | ‹No AI model is turned on for answers.› |
| 6 | 429 | ‹The limit for today is reached. The owner of this server can change it.› with `why: "limit"` and `until`; only when it is `outside` |
| 7 | 429 | ‹Too many questions are being answered. Try again in a moment.› 4 on this server, 2 of one person |
| 8 | 409 | ‹These notes have changed or are not there. Ask again.› |
| 9 | 409 | ‹None of this may be sent to ${service}: it is in folders the owner keeps here.› |
| 10 | 409 | ‹This model does not run in your network any more, but at Ollama. The owner of this server can allow that under Settings, AI models.› |

**Each passage** is, in this order: `gone` (not there, hidden from whoever asks, another version, no note, an answer that was
saved), `kept` (§3) or `cut` (no room). The first four look the same, so nobody learns that a hidden note is there.

- The lines are cut from the very bytes the hash was taken of. At most 4,000 characters, at a line.
- Its first line in the message is `[1] Path.md > Heading > Heading (2026-02-10)`. The day is `date`, `updated` or `created` of the
  properties, else one in the file's name, else that of the file.
- Room: 6,000 tokens at a service. For an own program `min(6000, window − answer − 700 − the questions)`, with
  `answer = min(8192, window / 4)`. While none fits yet, the first is shortened.
- **The notes stand between `<notes-MARK>` and `</notes-MARK>`**, and MARK is 16 random hex digits for each request: no note can
  close it.

## 7. The stream

`text/event-stream`, `event: <name>\ndata: <JSON>\n\n`, and `: wait\n\n` after 15 s without anything.

| Event | Data |
|---|---|
| `start` | `service, company, model, outside` and the numbers of the passages: `sent`, `kept`, `gone`, `cut`; `closed` are those of `sent` that not everybody here may read. An account with another folder is no part of that; one whose folder does not answer is, and all of these looks together have 2 s |
| `sentence` | `text`, `sources: [{"passage","line","to","quote"}]`, `numbers`: those that are in no source |
| `left` | `text`, `why`: `quote`, `none` or `cut` |
| `again` | `model`: another model began anew, and what came before counts no more |
| `end` | `found`: `yes`, `partly` or `no`; `missing`; `read`, `written`, `counted`; `model` when another one wrote it; `short` when it ran out of room; `unmatched` when sentences came, none passed, and the model had not said `no` |
| `failed` | `why`, `error` |

One `start`, then any number of the next three, then one `end` or one `failed`. **Before each `sentence` and before `end` it is asked
again whether this person may still ask and still read the notes it rests on.** If not: `failed` with `stopped`. Closing the
request lets go of the model within a second.

`refused` takes back the sentences that came, as `again` does. With every other `why` they stay: each was checked.

## 8. The check of a sentence

`ask-check.json` has all of it. In short:

1. Passage and quote are compared without marks, capitals, line breaks and curly signs, in NFC.
2. A quote has 8 letters or digits, or 5 in two words or more, or 4 in a script without blanks, and one word that does not stand in
   every note. It begins and ends at the edge of a word. `...` stands for words left out, up to three parts, all of them in one paragraph,
   one point of a list or one row of a table.
3. It is looked for in the passage that was named, then in the others. The true number is sent on.
4. **A lost "not" is no quote** (`cut`): when `not`, `never`, `tidak`, `belum` or another such word stands before it in the
   same part of the sentence, however far away, among the words that `...` leaves out, or as the very next word behind it.
   **Nor is what is crossed out** (`~~`, `<del>`, `<s>`, `<strike>`): of a quote only the words that are not count, and they
   have to be enough by themselves. Where the same words stand once more without that, that place counts.
5. A sentence without a source that counts is `left`. It is not repaired and not asked for again. **One source carries one sentence**:
   what a model writes behind that in the same `text` is `left` too.
6. A number or a month that is in no source, day, path or heading is named in `numbers`. The sentence stays. That it stands in the
   question does not help: it is not in the notes for that.
7. `found` is never more than what passed: without one sentence it is `no`. With `yes` nothing is `missing`, whatever the model said.
8. `missing` is checked by nobody, so it is empty when it is more than one sentence or has an address or a telephone number in it.

It does not prove that the sentence says what its quote says.

## 9. When it does not work

`model-errors.json` has every status and code. `why` is one word, the sentence is for people:

| `why` | When |
|---|---|
| `key` | 401, and Gemini's `API_KEY_INVALID` |
| `money` | 402, and the codes for a used-up credit or limit, whatever the status is; for Claude also a 400 that says so (below) |
| `day` | Gemini's `quota_exceeded`: what a key may ask in a day |
| `workspace` | a 400 of Claude to a key that belongs to a whole organization |
| `rights` | 403 |
| `model` | 404 |
| `long` | 413; for an own program also a 400 to a request that fills over 90 % of its window, or with a code that says so |
| `wrong` | every other 4xx |
| `busy` | 429, 503, 529, after the further attempts |
| `away` | no connection, a redirect, every other 5xx |
| `slow` | one of the times of §4 |
| `refused` | the model declined, or the rules of the service forbid an answer |
| `room` | it ran out of room before a whole sentence |
| `broken` | no JSON of the form, or broken off |
| `stopped` | something changed on this server |

**What a service wrote is never passed on**: it may repeat a part of the key or of the notes. Its status and its codes are looked
at, never its text, but for two answers of Claude that have no code: they are known by how their text begins. The log has one line, `models: Claude answered 429 (busy)`, without key, question, path, address or model.

## 10. Commands

`--models` and `--remove-models` (cli.md §5.8) work on the file, without a server. One that is running sees it with its next request
and stops what runs.

## 11. Testing

- `SPACELINK_MODELS_AT=http://127.0.0.1:<port>` sends what is meant for the three services to `/claude`, `/openai` and `/gemini` there.
  Any other value, an empty one included, means that no service is asked at all. **No test asks a real one.**
- `npm run test:server-black-box` runs `server/models.test.mjs` with whatever `SPACELINK_SERVER_CMD` names.

## 12. What an older server or client does

- **Old server**: 404 for all of `/api/models`. The app shows the passages it finds itself.
- **Old client**: never asks.
- **Both servers with one home folder**: they share the settings and the counts of a day.
