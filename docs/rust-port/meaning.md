# Search by meaning

Notes that say what is asked for, also in other words or in another language. The source of truth is
`server/meaning.mjs` (ME) and, for how it is called, `server/index.mjs`; in Rust `src/meaning.rs` and
`src/meaning/`. All of this is newer than the revision the other files were written against (README), so there
are no line numbers here.

What a reader is told about it is in
[SERVER.md](../SERVER.md#search-by-meaning-finding-a-note-that-uses-other-words).
**Both servers give the same answers to the last digit**: `server/testing/fixtures/meaning/cases.json` is read by
the tests of both, and `server/meaning.test.mjs` holds each against a third, slow reading of these rules
(`server/testing/meaningBySpec.mjs`) and against each other.

Three rules hold throughout:

- being on *is* having the model's files. There is no setting that could disagree with them;
- no note is ever written, moved or deleted, and the indexes are in memory only;
- nothing goes out but the two requests of §2, which hold no note, question, name or credential.

---

## 1. Constants

| What | Value |
|---|---|
| weight of the heading, and of the path (`HEADING_WEIGHT`, `PATH_WEIGHT`) | 0.7 each, the text being 1 |
| longest piece of a note, and most that counts of a heading | 500 code points |
| what is read of a note | the first 1 MiB, up to its last line end |
| most pieces of one vault in memory | 400,000: about 200 MB |
| how long a request waits for the index | 2 s, then it answers from what is ready |
| how old a listing may be when nobody said that something changed | 2 s |
| most of a question that counts | 1,000 code points |
| `limit` | 1 to 200, 20 when left out |
| waits before each further attempt to fetch | 1, 2, 4, 8 s: five attempts in all |
| silence that ends an attempt | 30 s |
| redirects followed | 5, each to `https:` |
| lock: touched every, stale after | 10 s, 60 s |

## 2. The model and getting it

`blink-multilingual-64M-int8`: a table of 250,000 rows of 256 small numbers (`model.safetensors`, 64,000,088 bytes)
and the words they belong to (`tokenizer.json`, 11,647,800 bytes). Its model card gives MIT as its licence. Both
addresses name one fixed revision on huggingface.co, and the SHA-256 of both files is in the source.

They live in `<config directory>/meaning/<model id>/`, made with mode 0700. A later model has another id and so
another folder.

1. A file that has the right size and checksum is kept.
2. The rest goes into `<name>.part`. One that is there is continued with `Range`; a `200` in answer to that begins anew.
3. More bytes than expected: stop. Cut off, or silent for 30 s: again, after the waits of §1.
4. The checksum decides: right is a rename, wrong deletes the `.part`.

`https:` only; `SPACELINK_MEANING_MANIFEST` (§8) is the one exception. A `.part` alone is `off`.

**One at a time.** The file `lock`, made exclusively, holds `{"pid","host","id"}`. Whoever finds one that is alive says
‹The model is already being fetched.› It is taken over when its process is gone, on the same host, or when neither it
nor a `.part` has changed for 60 s. Whoever finds its own lock gone in the middle stops with ‹The model is no longer
being fetched.›

**With every request** the size, time and inode of both files are compared with those in use. Others: the checksums are
taken once more and the model is opened anew. So files that somebody copied in by hand are found, and files that somebody
deleted are missed, by the next request.

| What went wrong | Sentence |
|---|---|
| no connection, or cut off five times | ‹The model could not be fetched from huggingface.co. Check the internet connection and try again.› |
| another status than 200 or 206 | ‹huggingface.co answered 404 instead of the model.› |
| wrong checksum | ‹What arrived is not the expected model, so it was thrown away. Try again.› |
| `ENOSPC`, `EDQUOT` | ‹There is not enough room on the disk for the model (76 MB).› |
| not written | ‹The model could not be saved in ${folder} (${code}).›; to anybody but the owner without the folder |
| not deleted | ‹The model could not be deleted from ${folder} (${code}).› |
| held by another program (Windows) | ‹The model is in use by another program. Close it and try again.›; it stays on |
| files that are not the model, or can no longer be read | ‹The model's files are damaged. Turn search by meaning off and on again.› |

## 3. From text to numbers

1. NFC.
2. The words of `added_tokens` that are not `special` are looked for in the raw text, leftmost and longest first.
3. In the rest: U+0000, U+FFFD and the categories Cc, Cf and Co are dropped, but tab, LF and CR are white space. White
   space ends a word. A CJK ideograph and a punctuation character (P) are a word each. Every character is
   lower-cased **on its own**: a sigma at the end of a word would become another letter otherwise.
4. A word of over 100 characters is cut every 100.
5. The longest piece first, `##` before each that continues. A word that cannot be put together counts for nothing.

The two servers may know different versions of Unicode, which touches only characters that are new.

## 4. From a note to pieces

- A byte order mark is dropped. A line ends at LF, and a CR before it is dropped.
- The front matter is one block. A block ends at an empty line, a heading, a fence, a list item or a table row. What is in
  a fence is one block without the fence; one that is not closed runs to the end.
- A heading (`#` to `######`) counts for the blocks under it, up to the next. With nothing under it, it is a piece itself.
- A block of over 500 code points is cut between lines; a longer line at its last white space after the 250th, else at the
  500th.
- `http(s)://…` and runs of over 200 printable ASCII characters are taken out: an embedded picture, a key.
- `line` is where a piece begins, **counted from 1**.

`# Car\n\n- Service every six months\n- Papers end in May` gives two pieces, lines 3 and 4, both under `Car`.

## 5. Scores

`sum(t)` is the sum of the rows of the words of `t`, in whole numbers.

- A piece: `sum(text)/|…| + 0.7·sum(heading)/|…| + 0.7·sum(path without .md)/|…|`, then
  `floor(v·127/max|v| + 0.5)`: whole numbers from -127 to 127. The path is the whole one, with its folders.
- A question: its text alone. A note as a whole, for §6.4: the sum of its pieces and its path.
- Two of them: the integer dot product divided by the product of their lengths. A note scores as its best piece, and the
  first wins a tie. Notes are in the order of their scores, then of their paths by UTF-16 code units.
- Sent as `floor(x·10000 + 0.5)/10000`.

Only `+ - * /`, `sqrt` and `floor` are used, on doubles, and **in the order the code has them**: IEEE 754 defines each of
them exactly, so both servers get the same digits. Do not reorder a sum or let a compiler fuse it.

**One index per vault folder**, held by hash: a listing (`list()`, vault.md) says which notes have another hash than the
one that was read, and only those are read again. A change the server made or was told of has it list at the next request. One
update at a time; whoever asks meanwhile waits for the same one. With more than 400,000 pieces the notes changed
last come first and the rest is left out. Folders that begin with a dot are not in a listing, so never here.

Node works in slices of 12 ms, also inside one note, and gives way after each; Rust works on a blocking thread.

## 6. Endpoints

After identify (http.md §4), like every other. `features` in `/api/vault` holds `meaning` always; a client that does not
find it asks nothing. A server without a folder for the model (`meaning_dir: None`) is `off` and may not be changed. While stopping,
each answers `503` ‹Search by meaning is not working: the server is stopping.›

### 6.1 `GET /api/meaning`

`200 {"state","model","licence","from","bytes","mayChange",…}`.

| `state` | Means | And |
|---|---|---|
| `off` | no model here | |
| `downloading` | being fetched | `received` |
| `building` | the first index of this vault is being made | `indexed`, `total` |
| `ready` | in use | `indexed`, `total` |
| `failed` | not fetched, or damaged | `error` |

With the model there, asking is what starts the first index. `mayChange` is true for the access token itself, and not for an
account, a key or an AI that uses that token. `indexed` and `total` are left out for a caller with a rule below
`read` anywhere: they would tell how many notes are hidden.

### 6.2 `POST /api/meaning` with `{"on":true}` or `{"on":false}`

In this order: 403 ‹Only the owner of this server can turn search by meaning on or off.›; 400 ‹Send {"on":true} or
{"on":false}.›, with `connection: close` for a body of over 1,000 bytes; 503 as every change while stopping.

Then the state of §6.1: with `202` when a download begins, else `200`. On after `failed` is another attempt. Off stops a
download, forgets the indexes and deletes the model's folder. Requests are done one after the other.

### 6.3 `GET /api/meaning/search?q=…&limit=…`

`200 {"complete":true,"hits":[{"path","line","score","hash"}]}`, each note once. `hash` says of which text `line` is. No score
is too low: the caller decides. A question without a word the model knows finds nothing.

### 6.4 `GET /api/meaning/related?path=…&limit=…`

`200 {"complete":true,"hits":[{"path","score"}]}`, without the note itself.

### 6.5 What both refuse, in this order

| Status | Sentence |
|---|---|
| 400 | ‹Say what to look for, as ?q=...›; for `related` those of a path (vault.md) and ‹"photo.png" is not a note.› |
| 400 | ‹limit must be a whole number from 1 to 200.› |
| 503 | ‹Search by meaning is not working: ${error of §2}› |
| 409 | ‹Search by meaning is off on this server.›; also when it is turned off meanwhile |
| 404 | `related`: ‹"Private/x.md" is not in the vault.› |

**Rights.** What the caller may not read is taken out *before* ranking and cutting to `limit`. A hidden note and one that is
not there get the same 404, and while the vault is still being read both get an empty answer. `complete` is `false` while
the index is not up to date, or when notes were left out that this caller may read.

## 7. Commands

`--get-meaning` and `--remove-meaning` (cli.md §5.7) do §2 without a server. One that is running sees either with its next
request.

## 8. Testing

- `SPACELINK_MEANING_MANIFEST=<file>` replaces the model of §2 by the one the file describes, and lets it come from
  `http://127.0.0.1`. The tests make a model of a few dozen words and serve it themselves; none goes to the network.
- `SPACELINK_MEANING_HOST=<program>` lets `server/meaning.test.mjs` hold the engine of the Rust server against Node's, single
  texts included. The program is an example of this crate:

  ```sh
  cargo build --release -p spacelink-server --example meaning_host
  SPACELINK_MEANING_HOST="$PWD/target/release/examples/meaning_host" \
    SPACELINK_SERVER_CMD="$PWD/target/release/spacelink-server" npm run test:server-black-box
  ```

- `node server/testing/fixtures/meaning/make.mjs` makes the shared cases anew, from Node's answers.

## 9. What an older server or client does

- **Old server**: 404 for all of `/api/meaning`. The app then shows no section in Settings, in the search or beside a note, and
  the memory of an AI answers as it did.
- **Old client**: never asks.
- **Both servers at one folder**: they share the model. Each has its own indexes.
