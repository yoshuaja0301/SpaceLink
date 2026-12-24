# Vault store

Path validation, skip rules, listing and hashing, the hash cache, the bundle, reads,
conditional writes, the atomic replace, folder creation, remove, rename and per-file
serialisation. The source of truth is `server/vaultStore.mjs` (VS) at 83798f1, and the routes
that call it in `server/index.mjs` (IX). `RV` is the web client, `src/core/vault/remoteVault.ts`.

The HTTP framing of each route (status, headers, catch layers) is in [http.md](http.md). The
change feed, and how `beforeChange` and `afterChange` feed echo suppression, are in [feed.md](feed.md).

**(f67b534)** marks behaviour that commit introduced or changed.

---

## 0. Constants and primitives

| Name | Value | Ref |
|---|---|---|
| `TEMP_PREFIX` | `.spacelink-tmp-` | VS:17 |
| `MAX_BODY_BYTES` | 33 554 432. Refused only when `received > limit`. | IX:70 |
| Hash | SHA-256 over raw bytes, lowercase hex, 64 chars (`hashOf`) | VS:168-170 |
| Empty-content hash | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | |

- `hashOf(x)`: when `x` is a JS string it is UTF-8 encoded first. The attachment pseudo-hash
  (§3.4) hashes an ASCII string of digits and `:`.
- `round(ms)`: JS `Math.round`, which is `floor(x + 0.5)`. It differs from Rust `f64::round`
  only for negative values ending in exactly .5 (pre-1970 mtimes). Use `(x + 0.5).floor() as i64`.
- `mtimeMs`: Node's float milliseconds, `sec * 1000 + nsec / 1e6`. Inside the process it is
  used only for exact-equality cache checks (§3.5), so any consistent representation works (an
  `(sec, nsec)` pair is fine). On the wire it is always `round(mtimeMs)` as a JSON integer.
- `readWithStats(absolute)` (VS:105-114) **(f67b534)**: open the file once, `fstat` the handle,
  read the whole file through the same handle, close. Bytes, size and mtime then describe one
  inode, even when an atomic save replaces the file at that moment. Every read that both hashes
  and records size and mtime goes through it: `hashFor`, `read`, `readAllMarkdown`, `writeNow`.
  In Rust: `File::open`, then `file.metadata()`, then `read_to_end` on the same `File`.

---

## 1. Errors

| Class | Status | Body | Ref |
|---|---|---|---|
| `VaultPathError` | 400 | `{"error": msg}` | VS:118-125 |
| `VaultNotFoundError` | 404 | `{"error": msg}` | VS:127-134 |
| `VaultUnreachableError` | 503 | `{"error": msg}` | VS:145-152 |
| `VaultConflictError` | 409 | `{"error": msg, "currentHash": "<hex or empty>"}`, in that order | VS:154-165, IX:817-819 |
| anything else | 500 | `{"error":"Something went wrong."}`; the real message only on stderr. Must never contain the vault's disk path. | IX:816 |

Every message the store produces. `<in>` is the raw input path as received; `<rel>` is the
normalised relative path (§2.1).

| Message | Status | Raised by | Ref |
|---|---|---|---|
| ‹A path is required.› | 400 | empty or blank input, `.` | VS:271, 280 |
| ‹That path is not valid.› | 400 | NUL in the input | VS:273 |
| ‹"<in>" must be relative to the vault.› | 400 | leading `/` after cleaning | VS:279 |
| ‹"<in>" is outside the vault.› | 400 | escapes the root, or is the root | VS:285 |
| ‹"<in>" is in a directory the vault does not sync.› | 400 | a skipped name in any segment | VS:294 |
| ‹"<in>" is hidden, and hidden files are not part of the vault.› | 400 | a segment starting with `.` | VS:297 |
| ‹"<in>" goes through a link, and the vault does not follow links.› | 400 | §2.2 | VS:357 |
| ‹That path, or a name in it, is too long for the disk the vault is on.› | 400 | ENAMETOOLONG anywhere **(f67b534)** | VS:82 |
| ‹"<rel>" is a folder, not a file.› | 400 | write, remove, rename source; EISDIR **(f67b534)** | VS:84, 581, 667, 693 |
| ‹"<rel>" cannot be created: a file sits where one of its folders would be.› | 400 | folder creation; ENOTDIR **(f67b534)** | VS:86, 642 |
| ‹The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.› | 503 | root missing | VS:326, 433 |
| ‹The path this vault points at is not a folder.› | 503 | root is not a folder | VS:325, 432 |
| ‹"<rel>" is not in the vault.› | 404 | read, remove, rename source | VS:495, 666, 670, 692 |
| ‹That file already exists.› | 409 | `If-Match: *` on an existing file | VS:602 |
| ‹The file changed since you last read it.› | 409 | hash mismatch on write, remove or rename | VS:605, 672 |
| ‹"<target rel>" already exists.› | 409, `currentHash: ""` | rename onto anything | VS:695 |

Two more 400s come from the rename route, not the store (IX:948, 953; http.md §6.11):
‹The request body is not valid JSON.› and ‹The request body must be a JSON object with a from and a to.›.

`pathRefusal(error, rel)` (VS:80-89) **(f67b534)** turns a disk refusal into a 400 and returns
null for anything else: ENAMETOOLONG gives the too-long sentence, EISDIR the folder sentence,
ENOTDIR the cannot-be-created sentence. Callers then rethrow the original error (a 500) when it
returns null. Map Rust `io::ErrorKind::InvalidFilename` (or raw ENAMETOOLONG, and on Windows
`ERROR_FILENAME_EXCED_RANGE` / `ERROR_INVALID_NAME`), `IsADirectory` and `NotADirectory` the
same way.

---

## 2. Paths

### 2.1 `resolvePath(input)`: lexical only (VS:269-301)

Input: the `path` query parameter (`searchParams.get('path') ?? ''`, decoded as
`application/x-www-form-urlencoded`, first occurrence; http.md §4), or the `from`/`to` strings of
a rename body. The first failing step wins:

1. Not a string, or `js_trim(input) == ""`: 400 ‹A path is required.›.
   - `js_trim` is the README set (WhiteSpace plus LineTerminator, **with** U+FEFF and **without**
     U+0085). Rust `str::trim` would strip U+0085 and keep U+FEFF; do not use it.
   - Only this test uses the trimmed value. Everything below uses the untrimmed input, so
     `" a.md"` names a file whose name starts with a space.
2. Contains NUL: 400 ‹That path is not valid.›.
3. `cleaned` = input with every `\` replaced by `/`, then every run of `/` collapsed to one.
4. `cleaned` starts with `/`: 400 ‹"<in>" must be relative to the vault.›. Catches `/etc/passwd`,
   `//x`, `\x`.
5. `cleaned` is `""` or `.`: 400 ‹A path is required.›.
6. `absolute = lexical_resolve(root, cleaned)`: Node `path.resolve`, which joins, resolves `.` and
   `..` lexically and drops trailing separators, without touching the disk. Then
   `inside = relative(root, absolute)`.
   - `inside == ""` (`a/..`, `./`) or `inside` **starts with the string `..`**: 400
     ‹"<in>" is outside the vault.›. A string-prefix test, so a top-level leaf named `..foo.md`
     is reported as outside, not as hidden. Keep that message.
7. For each segment of `inside`, at index `i`, **leaf included**:
   - `isSkippedDirectory(segment, i == 0)` (§2.3): 400 ‹"<in>" is in a directory the vault does
     not sync.›;
   - else the segment starts with `.`: 400 ‹"<in>" is hidden, and hidden files are not part of
     the vault.›.
   The first failing segment decides the message.
8. Return `{relative: inside joined with "/", absolute}`. `relative` is the **canonical** path
   that responses and events carry **(f67b534)**.

Consequences to reproduce:
- `./Home.md`, `Ideas/../Home.md` give `Home.md`; `notes/` gives `notes`; `a//b.md` and `a\b.md`
  give `a/b.md`.
- `..%2Foutside.md` decodes to `../outside.md` and is outside.
- A **file** named `node_modules`, `.DS_Store` or `x.band` is refused anywhere; a file named
  `Library` or `Applications` is refused only at the top level (§2.3). This matches the listing.
- `.spacelink-tmp-*` is hidden, so a temp file can never be addressed.
- `link/../x.md` is judged as `x.md`, even when `link` is a symlink.

**Windows.** Node runs the same code with `sep = '\\'` and win32 `path.resolve`, so `C:/x.md`,
`C:x.md` and `//server/share` are absolute or drive-relative there and come out "outside" (or
"must be relative" after step 4). In Rust, after step 4, refuse as **outside** any input whose
parsed path has a `Component::Prefix` or `RootDir`, and never let `PathBuf::join` replace the
root with an absolute right-hand side. This is the classic port vulnerability. See §12 for the
alternate-data-stream and device-name fixes.

Unicode normalisation is never applied: NFC and NFD spellings are different paths.

### 2.2 `resolveOnDisk(input)`: the link check (VS:342-364)

1. `entry = resolvePath(input)`. Validation errors come first, before any disk access.
2. `realRoot = realRootPath()` (§2.4). Can fail with 503.
3. `probe = entry.absolute`, then loop:
   - `real = realpath(probe)`:
     - ENAMETOOLONG: 400 too-long sentence **(f67b534)**;
     - ENOENT or ENOTDIR: no value, go on to the parent;
     - anything else (EACCES, ELOOP, EIO): rethrown, so a **500**. A symlink loop is a 500.
   - `real` present: if `real != join(realRoot, relative(root, probe))`, 400 ‹"<in>" goes through
     a link, and the vault does not follow links.›; otherwise return `entry`.
   - `probe == root`: return `entry`.
   - `probe = dirname(probe)`.

The deepest existing ancestor (or the leaf) must have a canonical path equal to its lexical path
re-rooted at the real root. So a symlink anywhere at or below the root is refused: a leaf link, or
a linked folder, even one pointing back inside the vault. A symlinked **root** is allowed. The
400 body never names the link target.

`resolveOnDisk` also returns where the file really is, or would be: `join(realRoot, relative)`. The
per-file lock is taken on that (§10).

The check runs outside the per-file lock (§10): a link swapped in between can be followed, as in
Node. Closing that window (`openat2(RESOLVE_NO_SYMLINKS | RESOLVE_BENEATH)`, or an `O_NOFOLLOW`
walk) is optional.

### 2.3 Skip rules (VS:19-65)

`isSkippedDirectory(name, topLevel)` (VS:63-65) is true when any of these holds, every
comparison made on `foldName(name)` (§13 item 8: every letter lower-cased, and a letter whose
upper case is one ASCII letter taken as that letter, so `ſ` is `s` and `ı` is `i`):
- `name` is in the set
  `.git`, `.obsidian`, `.spacelink`, `.spacefore`, `node_modules`, `.trash`, `.DS_Store` (VS:23-31);
- `name` matches `\.(photoslibrary|photolibrary|aplibrary|migratedaplibrary|musiclibrary|tvlibrary|imovielibrary|theater|fcpbundle|logicx|band)$` (VS:55-56);
- `topLevel` and `name` is `Library` or `Applications` (VS:46) **(f67b534)**. One level down
  these are ordinary note folders (`Reading/Library`).

Separately, every name starting with `.` is hidden.

The same predicate, with the same `topLevel` rule, applies to files and folders alike in the
listing (§3.2), path validation (§2.1) and both watchers (feed.md §3) **(f67b534: one predicate
everywhere)**. Use a single `is_skipped(name, top_level)` in Rust.

### 2.4 `realRootPath()` (VS:313-331)

- `realpath(root)`, asked every time and never remembered. Both servers used to keep the first
  answer: a folder that had gone was still said to be there by `GET /api/vault`, and one moved away
  with a link left in its place refused every note as "through a link" until a restart.
- A failure:
  - ENOTDIR: 503 ‹The path this vault points at is not a folder.›
  - ENOENT: 503 ‹The folder this vault lives in is not there. It may have been moved or renamed,
    or its drive may not be mounted.›
  - anything else: rethrown, so a 500.
- `root = path.resolve(vault)`: lexical, relative to the working directory, links not followed.

`GET /api/vault` calls it, then answers `{"name": <last segment of root, or "vault">, "writable": true, "id": …}`
(IX:835-844; http.md §6.5 for `id`).

---

## 3. Listing: `list()`, behind `GET /api/files` (VS:402-478, IX:846-849)

### 3.1 Response

`200 {"files": [VaultEntry, …]}`, each entry with keys in this order:

```json
{"path": "Ideas/Seed.md", "size": 7, "mtime": 1734567890123, "hash": "<64 hex>", "isMarkdown": true}
```

- `path`: POSIX, relative, built by joining directory-entry names with `/`. Not re-validated.
- `size`: `stat.size`. `mtime`: `round(stat.mtimeMs)`.
- `hash`: §3.4.
- `isMarkdown`: `/\.md$/i` on the name. `.MD` counts; `.markdown` and `.mdx` do not.

### 3.2 Walk

- Depth-first from the root, `readdir` with file types, each subfolder awaited in turn.
- **The root's readdir fails, with any code**: 503. ENOTDIR gets the not-a-folder sentence,
  every other code the not-there sentence (VS:425-434). The root is read directly, so a
  symlinked root is followed. A `chmod 000` root is therefore a 503, not a 500.
- **A subfolder's readdir fails**: that subtree is silently left out (VS:425).
- Each entry:
  1. Skip if the name starts with `.` or `isSkippedDirectory(name, isRoot)` (VS:437).
  2. A directory, by its own type (links not followed): recurse with `isRoot = false`.
  3. Not a regular file (symlink, FIFO, socket, device): skip. Use `DirEntry::file_type()`,
     which has lstat semantics.
  4. `stat(child)`; an error skips the entry (VS:469-471).
  5. Markdown: `hash = hashFor(child, stat)` (§3.5); `null` (unreadable) skips the entry (VS:453).
  6. Otherwise: `hash = hashOf("<size>:<round(mtimeMs)>")`, with no read (VS:460).
- Empty folders never appear. The listing holds files only.

### 3.3 Order

`entries.sort((a, b) => a.path.localeCompare(b.path))` (VS:476): ICU collation for the process
locale, not byte order (`a.md, ä.md, B.md`). Nothing depends on it: the web client re-sorts with a
code-unit compare, and every test sorts or searches. See quirk 6.

### 3.4 Hash per entry

| Kind | `hash` |
|---|---|
| Markdown | `sha256(bytes)`: the same value as `GET /api/file`'s ETag and `PUT`'s answer |
| Anything else | `sha256(ASCII "<size>:<round(mtimeMs)>")`, e.g. `sha256("4:1734567890123")` |

The attachment pseudo-hash never equals a content hash, and the client keeps the two apart. Do not
content-hash attachments in the listing: that is the whole-disk read the design avoids (VS:455-459).

### 3.5 The hash cache (VS:210, 237-263)

- `Map<absolute lexical path, {size, mtimeMs, hash}>`, in memory, per store, never persisted.
- `hashFor(absolute, info)` (VS:237-253): if the cached `size` and `mtimeMs` equal `info`'s
  exactly, return the cached hash without reading. A test counts reads across two listings and
  expects none the second time. Otherwise `readWithStats`; on failure delete the key and return
  null; on success hash the bytes and file them under the **size and mtime of the handle that
  read them**, not under `info` **(f67b534)**.
  - An empty file is a successful read. Do not treat zero length as failure.
- `rememberHash(absolute, info, hash)` (VS:261-263) is called by `read`, `readAllMarkdown`, the
  same-content write (with the read handle's stats) and a real write (with a `stat` after the
  rename).
- `remove` deletes the key. `rename` moves the entry from the source key to the target key.
- The listing caches only Markdown. Attachments enter the cache through `read`, `write` or `rename`.
- Entries for files deleted outside the API are never evicted. That is a slow, harmless leak:
  size and mtime are always rechecked.
- **(f67b534)** The watcher no longer reads this map to learn which files a vanished folder held;
  it keeps its own per-folder file sets (feed.md §3.3). The port need not expose the key set.

---

## 4. `GET /api/bundle` (IX:858-901, VS:524-536)

### 4.1 Sequence

1. `files = list()` before any byte is written, so a missing vault is an ordinary 503 JSON error.
2. Head: `200`, `content-type: application/x-ndjson; charset=utf-8`, `cache-control: no-store`,
   `transfer-encoding: chunked`, no length.
3. Records, each `JSON.stringify(record) + "\n"`:
   1. `{"type":"head","files":<files.length>,"notes":<Markdown count>}`;
   2. per Markdown entry of `files`, in order: `{"type":"note","path","mtime","hash","text"}`;
   3. per other entry of `files`, in order:
      `{"type":"attachment","path","size","mtime","hash","isMarkdown":false}` (no `text`);
   4. `{"type":"end"}`, only after everything else succeeded.

### 4.2 `readAllMarkdown(listing)` (VS:524-536) **(f67b534)**

- Uses the listing it is given; one walk per bundle. (It walks again only when called with none,
  which the server never does.)
- Per Markdown entry: `absolute = resolvePath(entry.path).absolute` (lexical only), then
  `readWithStats`. A failed read skips the note silently.
- `hash = sha256(bytes just read)`, `mtime = round(handle mtime)`, and the cache is updated
  (`rememberHash`). The note's hash always matches its text, even when a device saved between the
  listing and the read.
- `head.notes` counts the listing; a skipped note makes the note records fewer. Clients ignore the
  counts.
- `resolvePath` can throw for a listed name: on Linux a file literally named `a\b.md` lists as
  `a\b.md` but resolves to `a/b.md` (quirk 7). It does not throw for any name the walk keeps,
  because the walk and `resolvePath` use the same skip rules.
- **Text decoding**: lossy UTF-8 (invalid sequences become U+FFFD, the same substitution as
  `String::from_utf8_lossy`). A leading BOM is kept as U+FEFF. CR, LF and CRLF are kept. No
  normalisation. The hash covers the raw bytes.
- **Escaping** must match `JSON.stringify`: `\"`, `\\`, `\b \f \n \r \t`; other U+0000-U+001F as
  `\u00xx` with lowercase hex; everything else raw UTF-8, including `/`, DEL, U+2028 and U+2029.
  `serde_json::to_string` produces the same bytes for these strings.

### 4.3 Streaming

- A `close` on the response sets `gone`; before each note, and before the attachments, stop if
  `gone` (IX:876-879, 884, 894).
- When a note write reports a full buffer, wait for `drain` or `close` (IX:887-891), then ask again
  whether the credential still holds; so too when 5 s have passed since it was last asked. When it
  does not, the connection is broken off (http.md §6.7 step 5). In Rust,
  write through a bounded body channel and stop when the receiver is dropped.
- Attachment records and `end` are written without waiting.
- An error after the head ends the body without `end` (http.md §6.7, and §14 item 3 there for the
  fix).

---

## 5. `GET /api/file?path=` (IX:904-915, VS:484-497)

1. `resolveOnDisk(path)`: 400 or 503 (§2).
2. `readWithStats(absolute)` **(f67b534: one handle, no read/stat race)**:
   - ENAMETOOLONG: 400 too-long sentence;
   - any other error (ENOENT, EISDIR, EACCES): **404** ‹"<rel>" is not in the vault.›. A folder
     reads as 404, not 400.
3. `hash = sha256(body)`, `rememberHash`.
4. `200` with the raw bytes and `content-type` (by the lowercased `extname` of the **raw** query
   value), `content-length`, `etag: "<hash>"`, `x-spacelink-mtime: <round(mtimeMs)>`,
   `cache-control: no-store` (http.md §6.8).
5. The whole file is buffered. No `Range`, no conditional GET. A Rust port may stream, but the
   ETag needs the hash first (hash in a first pass, or use the cache when size and mtime match).

`createReadStream` (VS:539-545) and `exists` (VS:716-724) have no callers and need no port.

---

## 6. `PUT /api/file?path=` (IX:923-931, VS:566-628)

### 6.1 Route

1. `body = readBody(request)` first, before path validation. Over 32 MiB: 413 with
   `connection: close` (http.md §2.4). An empty body is a valid zero-byte file; the request
   `content-type` is ignored.
   Then the credential and its folder are asked about again, the drive is waited for and the stop is
   looked at (http.md §6.9 step 3): 401 or 503.
2. `expected = ifMatchOf(request)` (IX:262-265): absent header gives `undefined`; otherwise the
   value with one leading and one trailing `"` removed. Node joins repeated `If-Match` headers
   with `", "`.
3. `written = store.write(path, body, expected)`.
4. If `written.changed`: broadcast `{"type":"upsert","path":written.path,"hash":written.hash,"origin":client}`
   **(f67b534: not for a same-content save)**.
5. `200 {"path": written.path, "hash": written.hash, "mtime": written.mtime}` plus
   `etag: "<hash>"`. `path` is the canonical `rel` **(f67b534)**.

### 6.2 `write` / `writeNow`, in order

`resolveOnDisk` runs outside the lock (VS:567). Then, holding the lock on `absolute` (§10)
(VS:579-628):

1. `target = stat(absolute)`, any error meaning absent. Present and not a regular file: **400**
   ‹"<rel>" is a folder, not a file.›. This comes before `If-Match`, so `*` onto a folder is a 400.
2. `existing = readWithStats(absolute)`, **any** error meaning absent (quirk 3).
3. `current = existing ? sha256(existing.body) : ""`. An existing empty file gives the
   empty-content hash, not `""`.
4. `incoming = sha256(body)`.
5. **Same content (f67b534: before the precondition).** If `existing` and `current == incoming`:
   `rememberHash(absolute, existing.info, current)` and return
   `{path: rel, hash: current, mtime: round(existing.info.mtimeMs), changed: false}`. Nothing on
   disk is touched, so the mtime stays. This wins over **every** precondition, `*` and a stale
   hash included: a save whose 200 was lost is retried with the same body and must not become a
   conflict copy of itself (VS:586-595).
6. Precondition:
   - `expected == "*"` and `existing`: 409 ‹That file already exists.›, `currentHash = current`.
   - `expected` is any other defined value and `current != expected`: 409 ‹The file changed since
     you last read it.›, `currentHash = current` (`""` when the file is absent or unreadable).
   - `expected` undefined: no check.
7. `makeFolderFor(absolute, rel)` (§7).
8. Atomic replace (§6.3). `beforeChange(rel, incoming)` is called **after the temp file is
   written and before the rename** (VS:617) **(f67b534)**.
9. `info = stat(absolute)` (an error here is a 500), `rememberHash(absolute, info, incoming)`,
   return `{path: rel, hash: incoming, mtime: round(info.mtimeMs), changed: true}`.

The `If-Match` matrix, for an existing file holding `H` and a body hashing to `B`:

| `If-Match` | `B == H` | `B != H` |
|---|---|---|
| absent | 200, unchanged | 200, written |
| `*` or `"*"` | 200, unchanged | 409 already exists, `currentHash: H` |
| `"H"` | 200, unchanged | 200, written |
| `"X"`, `X != H` | 200, unchanged | 409 changed, `currentHash: H` |
| `""` (empty) | 200, unchanged | 409 changed, `currentHash: H` |
| `W/"H"` | 200, unchanged | 409 changed |

For a missing file: absent, `*` and `""` write it (empty `If-Match` compares `""` with `""`); any
other value gives 409 changed with `currentHash: ""`.

Concurrency: two PUTs with the same `If-Match` and different bodies give exactly one 200 and one
409, and the 409's `currentHash` is the winner's hash. Two with the same body both get 200.

### 6.3 Atomic replace (VS:609-624)

```
tmp = dirname(absolute) / (".spacelink-tmp-" + uuid_v4_lowercase_hyphenated)
write_all(tmp, body)            // mode of the file it replaces, else 0o666 & ~umask; no fsync
beforeChange(rel, incoming)
history.prepare(change, by)     // the text before, and who; may refuse an AI (history.md §4)
rename(tmp, absolute)           // atomic replace; MoveFileExW(REPLACE_EXISTING) on Windows
on any error in these steps: remove tmp (ignore errors), take the history entry back, then throw pathRefusal(error, rel) ?? error
```

- The temp file sits in the target's own folder (same filesystem), and its dot prefix keeps it
  out of the listing, the watchers and the file API.
- **(f67b534)** A folder or file appearing at the target, or a parent turned into a file, between
  the checks and the rename gives a 400 (EISDIR / ENOTDIR), not a 500.
- `afterChange` is called with the same path and hash once the rename (or the `rm`) is over, whether
  it worked or not; both servers do so for all three operations.
- `beforeChange` throwing would also land in this catch. The server's hook does not throw.
- The target keeps its group, owner and mode (Unix), as far as the server may set them; the temp
  file is its owner's alone until then. Where the group cannot be kept, the new one gets what
  everyone has. None of this fails a save.
- The target gets a new inode: xattrs, ACLs, hard links and birth time are not kept.
- Orphaned temp files from a crash are never cleaned up. They are invisible.

---

## 7. Folder creation (VS:637-646)

- `makeFolder(path)`, for the vault itself (`ensureRoot`), a note's folder and `--add-account`: make
  the folder; on ENOENT make the one above it first and try once more. Not Node's recursive `mkdir`,
  which goes round for ever where a folder is there and none can be made in it (`/proc`, a place
  where drives are mounted on demand and this one is away). A name that is taken is fine when `stat`
  finds a folder there; otherwise what `stat` says is the error, or EEXIST for a file. The port uses
  `create_dir_all`, which comes to an end everywhere, but for a note's folder, where it goes up the
  same way itself.
- `makeFolderFor(absolute, rel)`: `makeFolder(dirname(absolute))`, which **never makes the vault's own
  folder**, only those below it. Moved away, or its drive gone, just after §6.2 had found it there, it
  was made anew, empty but for the one note, and every device was told that the others were gone.
  `ensureRoot` and `--add-account` still make it.
- `checkRootAfter(error)`: when making the folder, the replace of §6.3 or the move of §9.2 fails with
  ENOENT, the root is looked at again, and one that is missing is the 503 of §2.4, not a 500.
- What else making the folder fails with: EEXIST or ENOTDIR (a file where a folder must go) is a 400
  ‹"<rel>" cannot be created: a file sits where one of its folders would be.›. Otherwise
  `pathRefusal` (ENAMETOOLONG gives 400 **(f67b534)**), else a 500.
  - Example: `PUT Home.md/inside.md` where `Home.md` is a file. `resolveOnDisk` passes (the leaf's
    realpath fails with ENOTDIR; `Home.md` is canonical), the stat and read count as absent, and
    `mkdir` fails: 400, with no disk path in the body.
  - In Rust this is `AlreadyExists` or `NotADirectory`; map both.
- Called by `write` (after the same-content and precondition checks) and by `rename` (for the target).
- There is no folder API, and folders never appear in listings.
- There is **no** empty-folder cleanup after remove or rename. Do not add it: a folder made by
  hand in another editor would vanish.

---

## 8. `DELETE /api/file?path=` (IX:933-940, VS:662-679)

1. Route: `expected = ifMatchOf(request)` **(f67b534)**. No body is read. Too late is asked as for a
   PUT (§6.1 step 1).
2. `resolveOnDisk(path)` outside the lock, then under the lock on `absolute`:
   1. `stat`, any error meaning absent: 404 ‹"<rel>" is not in the vault.›.
   2. Not a regular file: 400 ‹"<rel>" is a folder, not a file.›.
   3. **(f67b534)** If `expected` is defined and not `*`: `readFile(absolute)`; a failure is 404
      ‹"<rel>" is not in the vault.›; if `sha256 != expected`, 409 ‹The file changed since you
      last read it.› with `currentHash`. An empty `If-Match: ""` therefore refuses every existing
      file. Absent or `*` deletes unconditionally.
   4. The history (history.md §4), for which the file is read now even without `If-Match`, unless it
      is over 8 MiB. An `rm` that fails takes the entry back.
   5. `beforeChange(rel, "")`, then `rm(absolute, {force: true})`, then delete the cache key.
   6. Return `{path: rel}`.
3. Broadcast `{"type":"remove","path":rel,"origin":client}`, then `200 {"path": rel, "removed": true}`.

The web client sends `If-Match: "<hash>"` for a note it knows and treats a 409 as
`RemoteDeleteConflict` (RV:959-965).

---

## 9. `POST /api/rename` (IX:943-964, VS:687-713)

### 9.1 Body

- `JSON.parse(utf8(readBody(request)) || '{}')` inside one try. Any failure, the 413 and a stream
  error included, is 400 ‹The request body is not valid JSON.› with no `connection: close` (http.md
  §13 item 1). An empty body is `{}`.
- **(f67b534)** Not an object, `null` or an array: 400 ‹The request body must be a JSON object with
  a from and a to.›.
- `from = String(body.from ?? '')`, `to = String(body.to ?? '')`, with JS coercion: a number
  becomes its JS string, `true` becomes `"true"`, an object `"[object Object]"`, an array its
  elements joined with `,`, `null` becomes `""`. Missing fields give 400 ‹A path is required.›.
  Real clients send strings only.

### 9.2 Store

1. `source = resolveOnDisk(from)`, then `target = resolveOnDisk(to)`, in that order, outside the
   lock. A bad source is reported first.
2. Lock both absolute paths (sorted, de-duplicated).
3. `stat(source)`, any error meaning absent: 404 ‹"<source rel>" is not in the vault.›. Not a
   regular file: 400 ‹"<source rel>" is a folder, not a file.›.
4. `stat(target)` succeeds (file or folder): 409 ‹"<target rel>" already exists.› with
   `currentHash: ""`. There is no overwrite.
   Then `If-Match`, unless it is absent or `*`: the hash of the source's bytes, read in pieces
   (`""` when it cannot be read, or is 2 GiB or more), is another: 409 ‹The file changed since you
   last read it.› with it as `currentHash`. An AI that has to ask gets the same hash as the `base` of
   its suggestion.
5. `makeFolderFor(target)`.
6. `hash = hashFor(source, info) ?? ""` **(f67b534: computed before the move)**; for an attachment
   over 32 MiB the listing pseudo-hash instead, as the watcher has it (feed.md §3.5).
7. The history (history.md §4), then `beforeChange(source rel, "")`, then `beforeChange(target rel, hash)`.
8. `rename(source, target)`; an error becomes `pathRefusal(error, target rel) ?? error`. A vault
   spanning mount points gives EXDEV, which is a 500: there is no copy fallback.
9. Move the cache entry from the source key to the target key.
10. Return `{hash, from: source rel, to: target rel}`.

### 9.3 Route

Broadcast `{"type":"rename","from":<source rel>,"to":<target rel>,"origin":client}`, then
`200 {"from": <source rel>, "to": <target rel>, "renamed": true}` **(f67b534: canonical
strings, not the raw JSON values)**. The event carries no hash.

### 9.4 Same path and case-only renames

- `from` and `to` equal after normalisation: one lock key, the source exists, and the target stat
  finds it, so 409 ‹"X" already exists.›. The client skips the call in that case.
- Case-only rename (`a.md` to `A.md`): works on a case-sensitive volume. On a case-insensitive one
  (default APFS, NTFS) Node refuses it. Either the link check fails, if the platform's `realpath`
  returns the stored case, or the target stat finds the source and the answer is 409. The two lock
  keys differ by case, so the requests do not serialise either. See §12 item 4 for the fix.

---

## 10. Per-file serialisation (VS:378-391)

`serialized(keys, operation)`:
- **One table for the whole process**, not one per store. Two accounts can have folders inside one
  another, or a folder and a link to it: two stores and one file, and with a table each, two devices
  saving it with the same `If-Match` were both let through.
- `keys` are the files' **real** paths (`join(realRoot, relative)`, the root's real path asked anew
  for each operation, §2.4), NFC-normalised and lower-cased, then de-duplicated and
  **sorted**. One file reached by two spellings (letter case on APFS and NTFS, composed or
  decomposed accents on APFS) is one key; two files that differ only so on a disk that tells
  them apart share a lock, which costs a moment's wait and nothing else. (Node keyed the raw
  path, so the two spellings of one note were not serialised; both servers fold now.)
- The operation waits until everything earlier on **any** of its keys has settled. A failed
  predecessor still releases it. It then becomes the latest entry on each key, and the entry is
  removed when it settles if it is still the latest.
- Used by `write` (target), `remove` (target) and `rename` (source and target). Not used by
  `read`, `list`, the bundle, or the `resolveOnDisk` call before each locked operation.
- Rust: a static `Mutex<HashMap<…, Arc<tokio::sync::Mutex<()>>>>`, taken through `lock_files`. Take the guards in sorted key
  order (this avoids deadlock exactly as the JS sort does), drop the map entry when no one else
  holds the `Arc`, and run the filesystem work inside the guards (`spawn_blocking` or `tokio::fs`).
- Only this process is serialised. An outside editor can still change a file between the hash
  check and the rename, as in Node.
- One store per context, and so per folder that is open (feed.md §2.2).

---

## 11. Content and encoding

- The server never transforms content: no BOM handling, no line-ending change, no Unicode
  normalisation. Hashes cover raw bytes.
- Markdown and attachments share every read, write, remove and rename path. They differ only in
  the listing hash (§3.4), bundle inclusion and the GET content type.
- The only decoding is the bundle's `text` (§4.2).
- What the clients send, for context: the web client PUTs UTF-8 text with
  `content-type: text/markdown; charset=utf-8`; its `response.text()` strips a leading BOM, so a
  BOM is lost on the next save from a device; lossily decoded bundle text is written back as
  U+FFFD bytes; attachments are written without `If-Match` (last writer wins).
- File names: the listing reports what `readdir` returns. On Unix a name that is not valid UTF-8
  cannot round-trip through JSON (§12 item 6).

---

## 12. Node quirks the port reproduces

1. **A same-content PUT answers 200 whatever `If-Match` says** **(f67b534)**, `*` included, and
   broadcasts nothing (§6.2 step 5).
2. **`If-Match` parsing** strips one quote from each end only. `""` means "must not exist" for a
   PUT and refuses any existing file for a DELETE; `W/"…"` and lists never match.
3. *(Fixed, both servers: §13 item 7.)* An unreadable existing file used to count as absent
   for a PUT.
4. *(Fixed, both servers: §2.4.)* The real root used to be remembered for the life of the process,
   so a root that was a link pointed elsewhere refused every path until a restart.
5. **The root's readdir error is always a 503** with the not-there sentence unless it is ENOTDIR,
   EACCES included (VS:425-434).
6. **Listing order is `localeCompare`** (VS:476). Use an ICU4X `Collator` (root locale, default
   strength) to stay identical; a plain `str::cmp` is an acceptable documented difference, since
   no client or test depends on the order.
7. **A Linux file name containing `\`** lists under its real name but is addressed as if `\` were
   `/` (VS:275, 527): `GET a\b.md` reads `a/b.md`, and the bundle reads `a/b.md` (or skips the
   note) for it. Such names cannot be created through the API.
8. **A top-level name starting with `..`** gets the "outside" message, not "hidden" (VS:284).
9. **A symlink loop or an unreadable folder on the way to a path is a 500** (VS:353).
10. **Rename returns no hash and its event carries none.** The client refetches.
11. **No empty-folder cleanup**, and no folder API.

## 13. Node bugs the port fixes (and the Node fix that should follow)

1. **No fsync** (VS:616-618). A power loss can leave a zero-length or partial file under the real
   name (ext4 without `auto_da_alloc`, XFS, APFS), which breaks the promise at VS:8-9.
   - Port: `file.sync_all()` on the temp file before the rename; on Unix also open the folder and
     `sync_all()` it after the rename. On Windows, `FlushFileBuffers` through `sync_all()`; a
     folder cannot be synced.
   - Node fix: `handle.sync()` before closing the temp file, and an `fsync` of the folder after
     the rename.
2. **The link check refuses wrong-case and NFD paths on case-insensitive volumes** (VS:356). The
   check compares realpath strings, and platforms whose realpath returns the stored spelling make
   `home.md` (file `Home.md`) look like a link. Whether macOS `realpath(3)` and libuv on Windows
   fold case for every component has not been verified here; test it on each platform.
   - Port: do not compare strings. Walk the components from the root with `symlink_metadata`;
     refuse with the same 400 if any existing component is a symlink (on Windows, any
     name-surrogate reparse point, junctions included); stop at the first missing component.
     A link whose target is not there counts as a missing component, as Node's realpath makes
     of it: a read or delete of `dangling.md` is a 404 and a save replaces the link itself with
     the note. On Linux the answers are Node's, with two exceptions: a symlink loop is refused
     as a link (400) where Node answers 500 (§12 quirk 9), and a save or rename into a folder
     that is a link to nothing (`DanglingDir/x.md`) answers 400 ‹… cannot be created: a file
     sits where one of its folders would be.› where Node's `makeFolder` fails with a 500 (with a further
     folder below the link, `DanglingDir/Sub/x.md`, both answer that 400).
   - Node fix: the same `lstat` walk in `resolveOnDisk`.
3. **Windows names Node does not check.** An alternate data stream (`Home.md:x`), a reserved
   device name (`CON`, `nul.md`, `COM1`), and trailing dots or spaces (`Home.md.` is `Home.md`)
   pass validation.
   - Port, on Windows only: refuse `:` in any segment, reserved device names (with or without an
     extension), and segments ending in `.` or a space. Answer 400 ‹That path is not valid.›, an
     existing sentence, so no client needs to change.
   - Node fix: the same checks in `resolvePath` when `process.platform === 'win32'`.
   - **8.3 short names.** On an NTFS volume that keeps them (the system drive, by default),
     `GIT~1` is `.git`, `OBSIDI~1` is `.obsidian`, `NODE_M~1` is `node_modules`. Node's link check
     compares the native realpath, which returns the stored long names, so it refuses those
     spellings (as links). The `lstat` walk of item 2 does not see them, so the port reads each
     existing component's stored name (`FindFirstFileW`'s `cFileName`), applies the hidden and
     skip rules to it, and refuses with ‹That path is not valid.› any spelling that differs from
     the stored one other than by letter case. Without this a device could plant a git hook or an
     Obsidian plugin on the owner's machine.
4. **Case-only renames are impossible on case-insensitive volumes** (§9.4).
   - Port: after both paths resolve, if the target exists and is the **same file** as the source
     (`(dev, ino)` on Unix; volume serial and file index on Windows, via `GetFileInformationByHandle`
     or the `same-file` crate) and the relative paths differ, do the rename: APFS, HFS+ and NTFS
     then store the new case. Lock by a case-folded key on such volumes, or always lowercase lock
     keys (over-serialising is harmless).
   - Node fix: the same `(dev, ino)` comparison before the clash check.
5. **Windows rename sharing violations** (antivirus, editors holding the file without
   `FILE_SHARE_DELETE`) make `rename` fail, which is a 500 in Node.
   - Port: retry `ERROR_ACCESS_DENIED` and `ERROR_SHARING_VIOLATION` a few times (for example 5
     tries, about 50 ms apart) before giving up.
   - Node fix: the same retry loop around `rename` on win32.
6. **Names that are not UTF-8** (Unix only). Node emits U+FFFD names that then 404 on read.
   - Port: skip such entries in the listing and the watchers, and log once per name.
   - Node fix: skip such names in `list()` and the watchers in the same way.
7. **An unreadable existing file counted as absent** (VS:582, VS:669-670). `If-Match: *`, whose
   point is never to replace anything, replaced a note the server could not read (permissions,
   another program holding it on Windows), and so did `If-Match: ""`; a conditional DELETE of it
   answered 404.
   - Port and Node: existence is the stat's answer. Without a precondition the save goes ahead as
     before; with `*` it is a 409 ‹That file already exists.›, with any hash (`""` included) a 409
     ‹The file changed since you last read it.›, `currentHash` `""` in both. A conditional DELETE
     of such a file is the same 409. A file over 2 GiB, which Node's `readFile` refuses, counts as
     unreadable in the same way, and is left out of the listing (a note) and 404s on read, as in
     Node; the port hashes for writes and the listing by streaming, so it never holds a file only
     to compare it.
8. **The skip rules compared names exactly** (VS:63-65). On APFS and NTFS `library/` is the same
   folder as `Library/` and `Node_Modules/` the same as `node_modules/`, so a spelling in another
   case got round the rules: with the vault at a Mac's home folder a device could write
   `library/LaunchAgents/x.plist`, which runs at the next login, and the PUT announced a file the
   listing then left out.
   - Port and Node: every rule compares `foldName(name)` (§2.3). On a case-sensitive disk this
     only refuses spellings such as `library/` at the top, which no one syncs.
