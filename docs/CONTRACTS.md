# SpaceLink — module contracts

`src/types.ts` holds the domain types. `src/state/store.ts` holds all mutable
state. Everything below is the **exact** public surface each module must export.
Signatures are binding: the store and the UI already import them by name.

Project rules that apply to every file:

- TypeScript `strict`, `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`.
  Type-only imports **must** be written `import type { X } from '...'`.
- No default exports except React components.
- Relative imports only, with no file extension (e.g. `import { parseNote } from '../markdown/parse'`).
- No new npm dependencies. Available: react, react-dom, zustand, markdown-it,
  dompurify, katex, `yaml`, the `@codemirror/*` packages with a language each,
  `@lezer/highlight`, `@lezer/markdown`, `@replit/codemirror-vim`, and
  `@mermaid-js/mermaid-base` with a `@mermaid-js/diagram-*` for each kind of diagram.
  None of the last three, and no language, is ever in the first download.
  `yaml` is for `.base` files only: notes keep `frontmatter.ts`, which changes one
  property and no other character.
- Browser-only APIs must be feature-detected — the test env is jsdom.
- Every module ships colocated `*.test.ts` files (vitest, `describe`/`it`/`expect` are globals).

---

## `src/core/markdown/parse.ts`

```ts
export function parseNote(source: string, fileName: string): ParsedNote
export function parseFrontmatter(source: string): {
  frontmatter: NoteFrontmatter
  raw: string
  body: string
  bodyOffset: number
}
export function extractWikiLinks(body: string, bodyOffset: number): WikiLink[]
export function extractMarkdownLinks(body: string, bodyOffset: number): MarkdownLink[]
export function extractTags(body: string, bodyOffset: number): TagRef[]
export function extractHeadings(body: string, bodyOffset: number): HeadingRef[]
export function extractTasks(body: string, bodyOffset: number): TaskRef[]
export function slugifyHeading(text: string): string
/** The `id` the renderer puts on the heading with `slug` (prefixed: `h-<slug>`), and its inverse. */
export function headingElementId(slug: string): string
export function slugOfHeadingId(id: string): string
/** `text ^id` -> the text, and the id `[[Note#^id]]` finds its block by; `id` is '' without one. */
export function splitBlockId(text: string): { text: string; id: string }
/** The `id` the renderer puts on the block that carries `^id` (prefixed: `block-<id>`). */
export function blockElementId(id: string): string
/** `body` without its `%%comments%%`; every other character and line break stays where it was. */
export function hideComments(body: string): string
/** Where they stand, as `[start, end)`, the `%%` included. */
export function findComments(body: string): [number, number][]
/** The words of a piece of a note, counted as `wordCount` counts those of the whole one. */
export function countWords(markdown: string): number
/** Strip markdown syntax down to readable prose (used for excerpts + search context). */
export function toPlainText(markdown: string): string
```

Notes:
- `bodyOffset` is added to every offset so the returned offsets index the
  **original source**, frontmatter included.
- Offsets returned by the extractors must be usable as `source.slice(start, end) === raw`.
- Links, tags and headings inside fenced code blocks (``` / ~~~), inline code
  spans, HTML comments and `%%comments%%` must be **ignored**. A comment is no part
  of an excerpt, a heading or a task either; `%%` inside code or math is text.
- A fence stands inside the quotes and list items its line is in, and ends with
  them: `> ``` ` is code until the quote is over. `crates/spacelink-memory` reads
  the same, but for one thing: in a list item without a quote it takes the lines
  after an open fence for code until that is closed.
- A `^id` at the end of a block is no part of its text (heading, task, excerpt).
- `#tag` must not match `#` used for headings, `#` inside a URL fragment, or a
  bare `#`. Tags may contain `/`, `-`, `_` and unicode letters; a tag that is
  all digits (`#1`) is not a tag.
- Frontmatter is a minimal YAML subset: `key: value`, `key: [a, b]`,
  block lists (`key:` then `  - item`), quoted strings, booleans, numbers,
  and nested one level. Never `eval`. Malformed YAML must not throw.
- `parseFrontmatter` only treats `---` as an opening fence when it is the very
  first line of the file. A byte order mark before it does not count, but it is a
  character of the source, and `bodyOffset` counts it.

## `src/core/markdown/render.ts`

```ts
export interface RenderContext {
  currentPath: NotePath
  /** Resolve `[[target]]` to a vault path, or null when the note does not exist. */
  resolveLink(target: string, fromPath: NotePath): NotePath | null
  /** Resolve an embedded image/attachment to a URL usable in `<img src>`. */
  resolveAsset?(target: string, fromPath: NotePath): string | null
  /** Raw markdown of an embedded note for `![[Note]]` transclusion. */
  getEmbedContent?(path: NotePath): string | null
  /** Recursion guard used internally by embeds. */
  depth?: number
  /** Show only this part: `#Heading`, `#^id`. Not there: the whole note. */
  part?: string
  /** The note `source` was cut out of: its footnotes and `[name]: address` lines count too. */
  whole?: string
  /** False: no picture, sound or film of a website; its words stand there. */
  web?: boolean
  /** A single line break is one on the page too (`!settings.strictLineBreaks`). Everything that shows a note passes it. */
  breaks?: boolean
  /** Code in colours, for one who fetches the languages first (a website). Everybody else gets them by themselves. */
  colour?(info: string, code: string): string | null
}

/** Returns sanitized HTML. Never returns untrusted markup. */
export function renderMarkdown(source: string, ctx: RenderContext): string
/** Rendered HTML for a heading-anchored table of contents. */
export function renderInline(source: string): string

/** What stands where in a note, by its lines, exactly as the reading view takes them. */
export interface NoteBlocks {
  lines: string[]      // the properties are empty lines, the comments are gone
  isText: boolean[]    // false for code, formulas, HTML, properties and footnote texts
  rules: number[]      // the lines that divide the note itself
  footnotes: { label: string; text: string; from: number; to: number }[]
}
export function readBlocks(source: string): NoteBlocks

/** Every block of a note by its lines, an outer one before those in it. */
export type BlockType = 'properties' | 'heading' | 'paragraph' | 'list' | 'quote' | 'callout' | 'code' | 'math'
  | 'html' | 'table' | 'rule' | 'embed' | 'footnote' | 'definition' | 'comment'
export interface Block {
  type: BlockType
  from: number   // lines of the note from 0, its properties counted; `to` is the first one after it
  to: number
  depth: number  // in how many lists, quotes and callouts it stands
  info?: string  // the language of code, the kind of a callout, the target of an embed
}
export function blocksOf(source: string): Block[]
```

- `blocksOf` reads with the parser and the rules of `renderMarkdown`, so the editor and the reading
  view cannot take a line for two things. In CodeMirror a block goes from `doc.line(from + 1).from`
  to `doc.line(to).to`. It reads the whole note (about as long as `readBlocks`): not for every key.

Requirements:
- Built on `markdown-it` with `html: true, linkify: true, typographer: false`,
  then sanitized through `dompurify`. Sanitization is mandatory.
- Wiki links render as
  `<a class="internal-link" data-href="TARGET" href="#">DISPLAY</a>`, and get an
  extra class `is-unresolved` when `resolveLink` returns null. Click handling
  lives in the UI, so `href` stays `#`.
- Tags render as `<a class="tag" data-tag="NAME" href="#">#NAME</a>`.
- `![[image.png]]` renders an `<img>` via `resolveAsset`; `![[Note]]` renders
  `<div class="embed"><div class="embed-title">…</div><div class="embed-body">…</div></div>`
  with the embedded note rendered recursively, max depth 3, cycles broken.
- Task list items render as `<li class="task-item"><input type="checkbox" disabled … data-line="N">`,
  with `data-task="SIGN"` for a sign other than a blank or `x` and the name of the state as
  `aria-label`. `clickTask(text, line)` is the note after a click on that box, wherever it is drawn.
- `$inline$` and `$$block$$` math render with KaTeX (`throwOnError: false`);
  a KaTeX failure must degrade to the raw text, never throw.
- Fenced code blocks render `<pre class="code-block" data-lang="LANG"><code>…</code></pre>`, with
  `<span class="tok-…">` around the words once the language is there (`core/code/`; the editor has
  the same classes from `CODE_WORDS`).
- A fence with `mermaid` renders as `<figure class="diagram">` with the picture as an `<img>` and its
  source in `<details>` (`core/diagram/`). Until it is drawn it is the block of code, with the class
  `is-coming`.
- Formulas, colours and diagrams come later than the text. `core/markdown/ready.ts` says when:
  whoever shows a page renders it again at `onPartReady`.
- Frontmatter is rendered as a small `<div class="frontmatter">` property table,
  not as body text — unless `ctx.showProperties` is `false`, which the preview
  passes because the page header above it shows the same properties and lets
  them be edited.
- A callout written with a fold marker (`> [!note]-` or `> [!note]+`) renders as
  `<details class="callout">` with the title as its `<summary>`; `+` carries
  `open`. Without a marker it stays a `<div>`, and nothing folds.
- External links get `target="_blank" rel="noopener noreferrer"` and class `external-link`.
- `%%comments%%`, inline or over several lines, are not in the output at all.
- `==text==` renders as `<mark>`, and `^[text]` as a footnote where it is used,
  numbered together with the named ones.
- `text ^id`, or `^id` alone under a list, a table, a quote or a fence, is not
  shown. Its block gets `id="block-<id>"` (`blockElementId`); a heading and raw
  HTML keep their own, and an empty `<span>` with the id goes with them. The first
  block with an id has it.
- A link to a block, `[[Note#^id]]`, carries `data-block="<id>"`, as one to a heading
  carries `data-heading`.

## `src/core/markdown/taskStates.ts`

```ts
export const TASK_STATES: readonly TaskState[]         // { sign, name, isOpen }, as a menu has them
export const TASK_SIGN: string                         // the class of all signs, for a pattern
export function taskStateOf(sign: string): TaskState | null
export function clickedSign(sign: string): 'x' | ' ' | null
export function readTaskLine(line: string): TaskLine | null   // { state, sign, at, text }
```

- The one list of what may stand between the brackets of a checkbox: space, `/`, `x`, `X`, `-`, `>`,
  `<`, `!`, `?`, `*`. Any other sign is text. `x`, `X` and `-` are closed, the others open.
- `task-cases.json` beside it is the test of this and of `checkbox` in
  `crates/spacelink-memory/src/tasks.rs`, and `task-notes.json` of the tasks in whole notes, with
  their code and hidden text. A rule that changes, changes there first.

## `src/core/places.ts`

```ts
export function newNoteFolder(settings, beside: NotePath | null): string
export function attachmentFolder(settings, note: NotePath | null): string
```

- Where a new note and an attached file go, by `newNotePlace` and `attachmentPlace`. The app asks
  through `folderOfNewNotes(state)` and `folderOfAttachments(state, note?)` of the store, and so does
  a button that wants to know from the rules whether something may be made there.

## `src/core/markdown/frontmatter.ts`

```ts
export type PropertyScalar = string | number | boolean | null
export type PropertyValue = PropertyScalar | readonly PropertyScalar[]
export interface PropertyEdit {
  source: string
  /** Set when nothing was changed, with the sentence to show. */
  refused?: string
}
export function editProperty(source: string, key: string, value: PropertyValue | undefined): PropertyEdit
export function editPropertyName(source: string, from: string, to: string): PropertyEdit
/** Properties a one-line field cannot show in full, each with the sentence that says so. */
export function lockedProperties(source: string): ReadonlyMap<string, string>
export function hasProperty(source: string, key: string): boolean
export function readProperties(source: string): NoteFrontmatter
/** The first two for a caller that has nobody to tell: the source, unchanged when refused. */
export function setProperty(source: string, key: string, value: PropertyValue | undefined): string
export function renameProperty(source: string, from: string, to: string): string
/** The whole block at once. Only for a note that has none yet. */
export function withFrontmatter(source: string, properties: Readonly<Record<string, unknown>>): string
export function serializeFrontmatter(properties: Readonly<Record<string, unknown>>): string
```

`editProperty` and `editPropertyName` are the **only** way to change a property.

- **Only the lines of that one property change.** The body, the other
  properties, comments, blank lines, the byte order mark and the line endings
  stay as they are, byte for byte. Comments right above a property belong to it
  and go when it is removed.
- A property keeps its place, and a new one goes last. A note without a block
  gets one; removing the last property removes the block.
- `undefined` removes the property, and so does an empty new name. Renaming
  changes the characters of the key and nothing else.
- **Refused rather than guessed.** The parser reads a subset of YAML, so an edit
  that cannot be told to be safe gives `source` as it was and `refused`, one of:
  - `These properties are written in a way SpaceLink cannot change safely. Edit them in the text of the note.`
  - `This property has several levels. Edit it in the text of the note.`
  - `This property has several lines. Edit it in the text of the note.`
  - `"status" is there twice. Edit the properties in the text of the note.`
  - `This note already has a property called "status".`

  The caller shows it. What was written is read back first: the property has the
  wanted value, and every other one the same lines and the same value.
- `hasProperty` also knows a property the parser could not read, so that adding
  one never replaces it.
- A value is quoted whenever it would not read back as itself: empty, padded,
  numeric-looking, boolean-looking, or holding `:`/`#`. Over-quoting is free;
  under-quoting silently changes a value.
- `withFrontmatter` writes the block from the values, so comments and whatever
  has no spelling here are lost from a note that has one.

## `src/core/table/folderTable.ts`

```ts
export function buildFolderTable(notes: ReadonlyMap<NotePath, Note>, folder: string): FolderTable
export function sortRows(rows: readonly TableRow[], key: string | null, direction: SortDirection): TableRow[]
export function filterRows(rows: readonly TableRow[], query: string): TableRow[]
export function compareCells(a: unknown, b: unknown): number
/** A cell as the text the table shows, sorts and searches. */
export function cellText(value: unknown): string
```

- A folder's table includes its **subfolders**. A project with `Tasks/2024/`
  under it is still the project.
- Columns are every frontmatter key the folder's notes use, minus `icon` and
  `cover` (the page header draws those), ordered by how many notes use them and
  then alphabetically.
- `cellText` writes a nested value as the page header shows it: `city: Bogor,
  at: {lat: -6.6, lon: 106.8}`, and a list that holds one in brackets.
- `inFolder` matches on a `/` boundary: `ProjectsOld/` is not inside
  `Projects/`.
- Numbers compare as numbers — `10` after `9` — and everything else as text,
  case-insensitively.
- An **empty cell sorts last in both directions**. Sorting by a column is how
  somebody asks to see what is in it.
- Ties break by name, so the same sort twice looks the same.
- Filtering is a case-insensitive **substring**, not the fuzzy match the quick
  switcher uses: in a list somebody can already see, "dr" quietly matching
  "Dashboard" is noise.

## `src/core/dates.ts`

```ts
export function formatMoment(format: string, date: Date): string
export const MONTH_NAMES: readonly string[]
export const WEEKDAY_NAMES: readonly string[]  // from Sunday
```

- The tokens of moment.js with its English names, in the reader's time zone:
  `YYYY YY Q M MM MMM MMMM D DD Do d ddd dddd E w ww gggg W WW GGGG H HH h hh m mm
  s ss SSS A a X x Z ZZ`. Text in `[square brackets]` is copied without them, and
  so is a letter that is no token. No date gives `Invalid date`.
- For templates, unique notes and `format` of a base. The **daily note** keeps
  `formatDate` of the store, where `DDDD` and `DDD` are the weekday, since a
  format somebody saved must not change its meaning; there `dddd` and `ddd` are
  the weekday too.

## `src/core/startAddress.ts` and `src/core/download.ts`

```ts
/** Take a `#/…` address out of the address bar. The first thing `main.tsx` does. */
export function takeStartAddress(): void
/** Those that wait, and every later one. One listener at a time. Returns the way to stop. */
export function onAddress(tell: (raw: string) => void): () => void
/** `#/safe` came at the start of this window. */
export function startedSafe(): boolean

export function downloadFile(fileName: string, content: string, mime: string): boolean
export function downloadBlob(fileName: string, blob: Blob): boolean
```

- An address comes from strangers. `startAddress.ts` only keeps it and reads nothing;
  `core/appAddress.ts` says what is asked. Up to ten wait until somebody listens. In a
  frame of another page the address is taken away and nobody is told.
- `#token=…`, `#client` and `#a-heading` have no `/` and stay. The two functions of
  `remoteConnection.ts` that look for a token pass over everything with one, so no
  link into the app can pair a device.
- The desktop app says an address with the event `spacelink:address`.

## `src/core/vaultLists.ts`

```ts
export type VaultList =
  | 'starred' | 'starredOrder' | 'recentSearches' | 'explorer.open'
  | 'reviewSeen' | 'tasksReminded' | 'weekWritten' | 'workspaces' | 'canvasLocked'
  | 'clips' | 'websites' | 'moves' | 'brain' | 'brainFolders' | 'asked' | 'askChoices'
export type VaultNames = readonly string[]
export function namesOf(adapter: VaultAdapter): VaultNames
export function loadVaultList(list: VaultList, names: VaultNames): string[]
/** Whether it was stored. */
export function saveVaultList(list: VaultList, names: VaultNames, value: readonly string[]): boolean
export function adoptSharedLists(names: VaultNames): void
/** Which of `entries` were not in the list yet. They are from now on; the newest `keep` stay. */
export function firstTime(list: VaultList, names: VaultNames, entries: readonly string[], keep: number): string[]
/** Forgets a list in all vaults of an account, on this device: for when it is signed out. */
export function forgetListOf(list: VaultList, email: string): void
```

Lists of names this browser keeps for each vault. `names` is `listsOf` of the
store. `reviewSeen`, `tasksReminded` and `weekWritten` are for the review, the
reminders and the weekly note; an entry of `workspaces` is a named layout as JSON,
and one of `canvasLocked` the path of a canvas. `clips` has one entry, the folder
for pages of the web, and an entry of `websites` is the choices for one folder as
JSON. An entry of `moves` is a folder on its way to another place, kept until all
links to it have followed, so that a page closed before that goes on with it when
the vault is opened again in the same browser; one of which some files could not be
moved is kept until they are. It waits while another vault of the same name is open,
and is free for any window once the one that moves it has left the vault. `brain` has one
entry, how the neurons are shown there, as JSON; under no name of a vault (`[]`) it says
whether this device was told what the lights mean. An entry of `brainFolders` is a folder that
was put somewhere else by hand, as JSON: its name and where it is, `["Work",0.4,-0.1,0.2]`; the last
40 are kept. An entry of `asked` is a conversation
with the notes, as JSON, and `askChoices` has one entry, how to ask. **`asked` holds the
words of notes**, so whoever signs an account out forgets it with `forgetListOf`;
`askChoices` holds none and may stay. All of these start empty, and only
the first four are taken over from the time when all vaults shared them.

## `src/core/templates.ts`

```ts
export interface TemplateValues {
  title: string
  now: Date
  dateFormat: string
  timeFormat: string
  extra?: Record<string, string>
}
export function fillTemplate(text: string, values: TemplateValues): string
```

Fills in `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}`, `{{time:FORMAT}}`
and the names in `extra`; others stay as written, and nothing is ever run as code.
Part of the first download, as every new note may be made from a template
(`textOfNewNote` in the store): what only a dialog needs belongs elsewhere.

## `src/core/compose.ts`, `footnotes.ts`, `slides.ts`, `sections.ts`, `workspaces.ts`

Pure, texts with `\n`. Each asks `readBlocks` or the parser what is text, so a mark in
a fence or a comment is none.

- `compose.ts`: `joinNotes(into, from, where)`, `joinProperties`, `addText`, `cutOut`,
  and `findAgain(content, start, text)`, the place of a text that may have moved.
  A property both notes have keeps the value of `into`; the others are told as
  `Difference`s. `ui/composeNotes.ts` does the saving, in an order that leaves the
  text in two places rather than in none when it is stopped.
- `footnotes.ts`: `footnotesOf(content)`, `footnoteStep(content, offset)` (from a mark to
  its text and back, or a new one), `applied(content, changes)`.
  `apartFrom(into, text)` gives footnotes of `text` another name where `into` has one of
  that name; `addText` does so itself. `textsMissing(part, whole)` gives the texts of
  the footnotes that `part` has only the marks of. All are quick on a note made to be
  slow (`^[^[^[…`): keep them to one pass.
- `slides.ts`: `slidesOf(content)`, divided at `rules`; `slideAt(slides, offset)`.
- `sections.ts`: `moveSection(content, index, at)`, with `placesFor` and `stepOf` for
  where a section may go: before another one under the same heading, or to the end.
- `workspaces.ts`: reads and writes the stored list `workspaces` (`workspacesIn`,
  `withWorkspace`, `withoutWorkspace`). What is no `WorkspaceLayout` is left out, so
  `openLayout` can trust what comes from here. Of two entries with one name, which an older
  version can leave, the later one has a number behind it. `readPanes(value)` is that for the panes
  alone. `under` and `heights` are optional: an older version shows the same panes side by side.

## `src/core/panes.ts`

- The list of panes stays flat. A pane with `under: true` stands below the one before it;
  every other begins a column. At most `MAX_COLUMNS` (3) of `MAX_ROWS` (2). `columnsOf(panes)`
  gives the columns, `mended(panes)` a list whose columns never begin with `under`.
- `withNewPane` and `withTabSplitOff` give null where there is no room; `whyNotSplit(panes, id, side)`
  says why, for a `title`. A side is `'right'` or `'under'`.
- `paneBeside(panes, id, 'left' | 'right' | 'above' | 'below')`: never take `panes[index + 1]` for
  the pane to the right, it can be the one below. `paneToGoTo` is the one to go on in when `id` closes.

## `src/core/bookmarks.ts` and `src/core/properties.ts`

- Bookmarks are the links in the lists of one note (`bookmarksNote`).
  `readBookmarks(text)` reads it. `addBookmark`, `removeBookmark`, `moveBookmark`,
  `stepBookmark` and `groupBookmark` go from text to `Edited` and fit the `edit` of
  `changeNote`. They name a bookmark by what is written in it and its groups
  (`BookmarkRef`), never by its line: another device may have added one above it.
- The app goes through `ui/bookmarking.ts`, fetched when used: `bookmark(link)`,
  `bookmarkFile`, `bookmarkFolder`, `bookmarkSearch`, `bookmarkTab`,
  `editBookmarks(edit)` and `openBookmark(target)`, which never makes a note.
- `listProperties(notes)`, `planRename` and the sentences of a rename are in
  `properties.ts`. `basePropertyNames.ts` renames in a base and brings `yaml`: import
  it lazily only. `ui/renameProperty.ts` renames in all notes and takes it back. A
  note that could not be saved has its old name again. ```` ```base ```` blocks inside notes keep
  the old name.

## `src/core/canvas/`

- `readCanvas(text)` answers `{ ok: true, model }` or the line and the sentence of what
  is wrong. `writeCanvas(model, before)` changes only what differs in `before`; it
  throws, with a sentence for the reader, over 5 MB.
- A `CanvasModel` and all in it are never changed in place. `ops.ts` has the changes and
  the steps to undo, `geometry.ts` the places, `types.ts` the limits and the readers
  of what a file may hold: colors and addresses only through `colorOf` and `addressOf`.
- `mergeCanvas(base, mine, theirs)` is the `MergeTexts` of a canvas; null when one card
  was changed in two ways.

On the screen, in `src/ui/canvas/`:

- `useCanvasDocument(path)` for a view; `canvasAt(path)`, `changeCanvas(path, change, tag?)`
  and `stepCanvas(path, 'undo' | 'redo')` for one that is open. **Every change goes
  through `changeCanvas`**, or the steps to undo are cleared. `change` is asked with the
  canvas as it is by then. Changes with one `tag` in a row are one step.
- `<CanvasEmbed path>` is the drawing of a canvas in a note. `followMoves(moves)` lets
  the cards of all canvases follow files with another name; the pack calls it.
- `--canvas-red`, `-orange`, `-yellow`, `-green`, `-cyan` and `-purple` are the colors
  `1` to `6`, for both themes (`styles/canvas.css`).

## `src/core/tasks.ts`

```ts
// Reading
export function readTask(note: Note): Task | null
export function readTasks(notes: ReadonlyMap<NotePath, Note>): Task[]
export function boardOf(tasks: readonly Task[], now: number, resolve: Resolve, me?: string): Board
export function checkboxes(notes: ReadonlyMap<NotePath, Note>): Checkbox[]
export function dueIn(text: string): Due | null
export function isForPerson(owner: string | null, me?: string): boolean
export function isMeantFor(owner: string, name: string): boolean
export function descriptionOf(content: string): string
export type Resolve = (target: string, from: NotePath) => NotePath | null

// Asked before an edit, as an edit sees one note only
export function finishRefusal(card: Card): string | null
export function waitsForItself(tasks: readonly Task[], path: NotePath | null,
  wanted: { title: string; needs?: readonly string[]; partOf?: string | null }, resolve: Resolve): string | null

// Making
export function newTask(input: NewTask): string
export function memoryFolder(notes: ReadonlyMap<NotePath, Note>): string
export function taskPath(folder: string, title: string, taken: (path: NotePath) => boolean): NotePath | null

// Changing: each gives a TextEdit for `changeNote`
export const edits: { take, finish, answer, reopen, release, cancel, addLog, setField, setTitle, setDescription,
  together, tick, linkBox }
export function renameInTask(content: string, path: NotePath, from: NotePath, to: NotePath,
  before: Resolve, after: Resolve): string
export function needsWithoutItself(content: string, path: NotePath, resolve: Resolve): string
```

What a task is and how it is written stands in [TASKS.md](TASKS.md). The AI apps
read and write the same notes in Rust (`crates/spacelink-memory/src/tasks.rs`), so
a rule changes in both, and with it the cases in
`crates/spacelink-memory/tests/tasks/`, which the tests of both read.

- Pure: no clock of its own (`now` is `Date.now()`), no store, no file.
- A task is read once for each `Note` object, and `boardOf` is quick enough to ask
  at every change of the notes.
- An edit looks at the text it is given, which may be newer than what the person
  saw, and answers `refused` with the sentence to show when it no longer fits. It
  changes the lines of its properties and adds to the log; every other byte stays.
- `take` and `release` get `seen`, the holder on the card the person clicked. A
  claim an AI app made in the meantime is then refused and not ended. Without
  `seen` it is ended.
- What a person typed as an answer or a result is kept in the log even when the
  task has moved on meanwhile. When `changeNote` does not say `saved`, the screen
  keeps it in its field.

## `src/core/guardian/`

```ts
// index.ts
export interface Input { notes: ReadonlyMap<NotePath, Note>; index: VaultIndex; now: number; hasFile?: HasFile }
export interface Report { findings: Finding[]; judgedFine: Judged[]; checked: number; review: NotePath | null; folder: string }
export function* inspect(input: Input): Generator<undefined, Report>    // a step is one note: pause between them
export function inspectNow(input: Input): Report
export function groupsOf(findings: readonly Finding[], most = 50): Group[]   // as the review shows them

// types.ts
export interface Finding { id: string; rule: Rule | Verdict; by: string | null; text: string; places: Place[]; fix?: Fix }
export interface Place { path: NotePath; line: number; quote: string }   // line from 1
export interface Fix { label: string; edit: TextEdit }                   // on the note of the first place

// reviewNote.ts: what `Review.md` remembers
export function readReview(content: string): Review
export function reviewNote(notes: ReadonlyMap<NotePath, Note>, folder: string): Note | null
export const reviewPath: (folder: string) => NotePath
export const NEW_REVIEW: string
export function dismiss(finding: Finding, now: number): TextEdit
export function showAgain(id: string): TextEdit

// ids.ts, week.ts
export function pairId(a: string, b: string): string
export function weekAt(time: number, further?: number): Week
export const weekPath: (folder: string, week: Week) => NotePath
export function weekNote(input: WeekInput): string | null                // null: nothing to say
```

What each rule finds, and how `Review.md` is written, stands in
[TASKS.md](TASKS.md#the-review). The AI apps read and write the same note in Rust
(`crates/spacelink-memory/src/review.rs`). `pair-ids.json` holds pairs of
statements and their ids, and the tests of both read it: an id that came out
differently would show again what somebody settled.

- Pure, as `core/tasks.ts` is: no clock, no store, no file. The rules never change a
  note; `fix.edit` is for `changeNote`, when the person asks for it.
- `Input.index` is of those very `notes`. What is read from one note is kept with its
  `Note` object, so the first look costs all notes and a later one those that changed.
- The test for a rule is that nine of ten findings are worth the look. A new one
  goes past `testing/notes.ts` first, which has notes that must give nothing.
- An id is made of what is said and not of where: a moved line stays settled, a
  changed one is new.
- `hasFile` is left out while the list of files is not there yet. No file is called
  missing then.

In the app: `useReview` (`src/ui/reviewState.ts`) holds the last `report`, and
whether something in it is new to this device. `useGuardian.ts` fills it after the
vault has been open for a moment, and again once nothing has changed for 30
seconds; `lookAgain()` does it now. Only `reviewState.ts` is in the first download.
`showTask(path)` (`src/ui/showTask.ts`) opens the board at a task.

## `src/core/names.ts`

```ts
/** The name of somebody who is not the reader, and who they are where it reads like the reader. */
export function named(name: string, kind?: Actor['kind']): string
/** The same for a name that is signed, in a comment or a finished task. */
export const otherName: (name: string) => string
```

- Wherever the name of somebody else stands beside "You", it goes through this: an app that
  calls itself "You", "User" or "Me", in letters that only look like it as well, is
  "You (an AI)". A person is "(another person)", and one of whom nothing is known but the
  name "(somebody else)".
- `otherName` leaves `User` as it is: whoever has no account signs so, and that may be the reader.
- `whoOf` and `whoIn` in `src/ui/changeWords.ts` are for an `Actor`, and say "You" of the reader.
- The settings of the desktop app cannot import it: `called` in `src-tauri/ui/rules.js` is
  a copy, and a test holds it to this one.

## `src/ui/editor/blockRange.ts`

```ts
export function frontmatterEnd(state: EditorState): number
export function blockAt(state: EditorState, pos: number): BlockRange | null
export function siblingsOf(state: EditorState, block: BlockRange): BlockRange[]
export function blockBefore(state: EditorState, block: BlockRange): BlockRange | null
export function blockAfter(state: EditorState, block: BlockRange): BlockRange | null
export function reorderSiblings(state: EditorState, siblings: readonly BlockRange[], from: number, to: number):
  { from: number; to: number; insert: string; landsAt: number } | null
```

The block model behind dragging a block and *Move block up/down*.

- A **block** is a top-level node of the Markdown syntax tree: a paragraph, a
  list, a quote, a fenced code block, a table. Blank lines are not blocks.
- A **heading is its section**: the heading plus everything up to the next
  heading of the same or a higher level (what folding it would hide). Setext
  headings count.
- **Frontmatter is never a block.** `frontmatterEnd` finds the closing fence by
  scanning lines, and it agrees with `parseFrontmatter` on where the
  frontmatter ends: anything inside it gets no grip and cannot be moved.
- A block moves only **among its siblings**: the blocks with the same parent
  section, so a paragraph cannot be dropped into the middle of another
  heading's section by accident.
- Reordering keeps the **separators in their slots**: the blank lines between
  blocks stay where they were, and only the blocks change places. No character
  is added or lost.
- A target past either end is clamped. `landsAt` is where the moved block
  starts afterwards, so the caret can follow it.
- The move is **one transaction** (`userEvent: 'move.block'`), so one undo
  puts it back.
- Dropping: over the top half of a block's lines it lands before that block,
  past the middle after it. A one-line block is split at the middle of the
  line, so it can take a drop on either side.

## `src/core/graph/index.ts`

```ts
export function emptyIndex(): VaultIndex
export function buildIndex(notes: Map<NotePath, Note>): VaultIndex
/** Obsidian-style resolution: the path (with or without `.md`), then basename, then alias. Case-insensitive. */
export function resolveLinkTarget(target: string, fromPath: NotePath, index: VaultIndex): NotePath | null
/** A note, or a file that is none; for a picture (`isPicture`) the files come first. */
export function leadOf(target: string, from: NotePath, index: VaultIndex, files: readonly { path: NotePath }[], isPicture?: boolean): NotePath | null
/** `to` as a link would write it, `written` being how it was; null when no way of writing finds it. */
export function spellLink(to: NotePath, written: string, find: (target: string) => NotePath | null, folder?: string, isNear?: boolean): string | null
export function getBacklinks(path: NotePath, index: VaultIndex, notes: Map<NotePath, Note>): BacklinkGroup[]
export function getUnresolvedLinks(index: VaultIndex): { target: string; count: number }[]
export function getOrphans(notes: Map<NotePath, Note>, index: VaultIndex): NotePath[]
export function getTagTree(index: VaultIndex): TagTreeNode[]

export interface TagTreeNode {
  name: string       // leaf segment
  fullTag: string    // "project/alpha"
  count: number      // notes carrying this exact tag
  totalCount: number // including descendants
  children: TagTreeNode[]
}

export interface GraphOptions {
  showUnresolved: boolean
  showTags: boolean
  /** Restrict to a note and everything within N hops; null = whole vault. */
  focus?: { path: NotePath; depth: number } | null
}
export function buildGraphData(notes: Map<NotePath, Note>, index: VaultIndex, options: GraphOptions): GraphData
```

Notes:
- `buildIndex` must run over a 5,000-note vault without pathological cost:
  build `byName` once, then resolve. No nested scans over all notes per link.
- `byName` maps lowercased basename **and** every frontmatter alias to paths.
- A path with a `./` or a `../` in it starts at the folder of the note and leads to the
  file at that place. Any other path starts at the top of the vault, and then at that
  folder. When nothing is there, the name at its end is looked for, as for a bare name.
  One that leaves the vault leads nowhere. The same holds for `[[…]]`, `[a](…)`,
  pictures and properties, and `paths.ts` has it for files that are not notes.
- `link-cases.json` holds the app, the AI memory (`crates/spacelink-memory`) and the
  importer (`crates/spacelink-import`) to the same answers. A new rule goes there first.
- `spellLink` is the one rule for a link that has to follow a note: one with a `./` or a
  `../` keeps starting at its folder; else its bare name while that finds the note, the
  path without `.md`, and the path. Notes, the `needs` of tasks and the cards of canvases
  use it, so all of them come out the same.
- `follow.ts` writes the links of a text anew after a rename or a move: `[[…]]`,
  `[a](…)`, `![](…)`, `[r]: …` and those in the properties. Only the part that names the
  file changes. Encoding, heading, words and size stay as they were written.
- Backlink `context` is the trimmed source line the link sits on.
- Graph nodes start at deterministic positions (a golden-angle spiral around the
  origin) — no `Math.random()`, so the layout is reproducible in tests.
- `radius` scales with degree: `4 + Math.min(10, Math.sqrt(degree) * 3)`.
- Tag nodes (when `showTags`) use id `#tagname` and `unresolved: false`.

## `src/core/graph/layout.ts`

```ts
export interface ForceLayoutOptions {
  linkDistance: number
  charge: number
  centerStrength: number
  width: number
  height: number
}

export class ForceLayout {
  constructor(data: GraphData, options: ForceLayoutOptions)
  readonly data: GraphData
  get alpha(): number
  setData(data: GraphData): void
  setOptions(patch: Partial<ForceLayoutOptions>): void
  /** Advance the simulation. Returns the new alpha. */
  tick(steps?: number): number
  reheat(alpha?: number): void
  nodeAt(x: number, y: number, tolerance?: number): GraphNode | null
  pin(id: NotePath, x: number, y: number): void
  unpin(id: NotePath): void
  /** Bounding box of all nodes, for fit-to-view. */
  bounds(): { minX: number; minY: number; maxX: number; maxY: number }
}
```

Notes:
- Plain Verlet/velocity integration: repulsion (Barnes–Hut not required, but
  cap cost with a simple grid when `nodes.length > 400`), spring attraction on
  edges, weak centering, velocity damping 0.85, alpha decay toward 0.
- `setData` preserves x/y/vx/vy for nodes that already existed (stable layout
  across re-index).
- Deterministic: no `Math.random()`.

## `src/core/search/fuzzy.ts`

```ts
/** Subsequence match with bonuses for word starts, camelCase and consecutive runs. */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null
/** Wrap the matched ranges in `<mark>`, escaping everything else. */
export function highlight(text: string, ranges: MatchRange[]): string
```

## `src/core/search/engine.ts`

```ts
export interface SearchFilters {
  terms: string[]
  phrases: string[]
  excluded: string[]
  tags: string[]
  paths: string[]
  /** Whole paths from the top, without a `/` at either end. */
  folders: string[]
  files: string[]
  regex: RegExp | null
  /** Every `/pattern/` in the query, all required; `regex` is the first of them. */
  regexes: RegExp[]
  properties: PropertyFilter[]
  excludedProperties: PropertyFilter[]
  /** What is behind the first `meaning:`, as it was typed. */
  meaning: string | null
}
/** Parse `tag:x path:y folder:v file:z "exact phrase" -excluded /re/ [name:value]` into filters. */
export function parseQuery(query: string): SearchFilters
/** The search for one property, or null for a name that cannot be written in one. */
export function propertyQuery(name: string): string | null

export interface SearchOptions {
  limit?: number
  maxMatchesPerNote?: number
  caseSensitive?: boolean
}
export function searchNotes(query: string, notes: Map<NotePath, Note>, options?: SearchOptions): SearchHit[]
export function quickSwitch(query: string, notes: Map<NotePath, Note>, limit?: number): QuickSwitchItem[]
```

Notes:
- `searchNotes('')` returns `[]`.
- Ranking: title hit > heading hit > body hit; more matches ranks higher; ties
  break on shorter path.
- `quickSwitch` fuzzy-matches basename first, then the full path, and when
  nothing matches returns a single `create: true` item for the query.
- `[name]` finds notes with the property, `[name:value]` and `[name:>3]` those with such
  a value, `["a name":"a value"]` takes quotes, and `-` before any of them leaves the
  notes out. `"[x]"` in quotes is the text.
- `meaning:"broken car"` is not for this engine: `searchNotes` goes by the other parts and
  gives every note that fits them. `ui/MeaningHits.tsx` asks the server and keeps those
  of its hits. A second `meaning:` is searched for as words.
- Regex queries that fail to compile must be treated as literal text, not throw.

## `src/core/vault/idb.ts`

```ts
export function idbAvailable(): boolean
export function openDB(name?: string): Promise<IDBDatabase>
export function idbGet<T>(db: IDBDatabase, store: string, key: string): Promise<T | undefined>
export function idbGetAll<T>(db: IDBDatabase, store: string): Promise<T[]>
export function idbSet(db: IDBDatabase, store: string, key: string, value: unknown): Promise<void>
export function idbDelete(db: IDBDatabase, store: string, key: string): Promise<void>
export function idbClear(db: IDBDatabase, store: string): Promise<void>
```
Object stores: `files` (key = path) and `meta`. Version 1.

## `VaultAdapter` (`src/types.ts`): the optional parts

```ts
change?(op: FileChange, marks?: ChangeMarks): Promise<'saved' | 'changed'>
accessOf?(path: NotePath): Access          // 'none' | 'read' | 'propose' | 'write'
readonly history?: VaultHistory            // below; only where the server keeps one
readonly meaning?: VaultMeaning            // below; only where the server has it
readonly models?: VaultModels              // below; only where the server has them
hashOf?(path: NotePath, text: string): Promise<string | null>

type Base = string | null | { hash: string }
type FileChange =
  | { kind: 'write'; path: NotePath; data: string | Blob; base: Base }
  | { kind: 'remove'; path: NotePath; base: Exclude<Base, null> }
  | { kind: 'rename'; from: NotePath; to: NotePath; base?: { hash: string } }
interface ChangeMarks { undo?: string[]; restore?: string; proposal?: string; why?: string }
```

Everything works with an adapter that has none of them.

- `change` is for a change that is not typing. It **never makes a conflict
  copy**. `'changed'` means that the vault does not hold `base` (or that the name
  of a rename or of a `write` with `base: null` is taken) and that nothing was
  done. Everything else that goes wrong is thrown, with the words `write` and
  `rename` use for it.
- A rename without a `base` is made whatever the file holds.
- A string `base` is the text as the file holds it, with its line endings and
  byte order mark; `null` means that there must be no such file.
- An answer that was lost is not `'changed'`: the adapter reads the file, and when
  it holds exactly what was sent, the change is `'saved'`.
- What `change` wrote counts as seen by this device, as after `write`.
- `marks` are sent only to a server that keeps a history.
- Without `accessOf` everything may be changed. With it, the server still
  decides, and refuses whatever was asked here: `accessOf` is so that nothing is
  offered, or sent, that would be refused. `'none'` is a file that is in no
  listing either. What it says can change while the vault is open: see
  [`watchAccess`](#srccorevaultaccessts).
- `hashOf` is for whoever has to say which version of a note they mean: the hash the
  vault gives this very text, with its `\n` line endings as the app holds it. `null`
  when this device cannot tell, or when the vault holds another text by now; then the
  note is saved first, or left out. It asks the server only when it has to.

### `VaultHistory`

```ts
readonly state: HistoryState               // { working, days, from?, problem?, older? }: as the vault was opened, or at the last check
check(): Promise<HistoryState>
list(query?: ChangeQuery): Promise<{ entries: ChangeEntry[]; next: string | null }>   // newest first, 100 a page
text(id: string, side: 'before' | 'after'): Promise<Blob>
present(path: NotePath): Promise<{ data: Blob; hash: string } | null>
forget(path: NotePath): Promise<number>
watch(listener: (news: HistoryNews | null) => void): () => void
// Only where the server keeps suggestions as well:
proposals?(query?: ProposalQuery): Promise<{ proposals: Proposal[]; next: string | null; waiting: number }>
proposalText?(id: string, side: 'base' | 'after'): Promise<Blob>
settle?(id: string, result: 'rejected' | 'withdrawn', reason?: string): Promise<void>
watchProposals?(listener: (news: Pick<Proposal, 'id' | 'path' | 'from' | 'state'> | null) => void): () => void
```

- What the server refuses is thrown in its own words (`RemoteSaid`), such as
  `That version is no longer kept.`; a server that is away is another error.
- `present` gives the file byte for byte, with a hash that can be compared with
  the `before` and `after` of an entry and used as the `base` of `change`. The
  browser cannot make that hash itself: `crypto.subtle` is missing on a page
  that came over plain `http` from another PC.
- `watch` tells of changes made here as well. `null` means that some may have
  been missed: ask for the list again. The first one comes as the feed opens.
  It hears only while the vault's own `watch` is in use, and does not open or
  keep the feed by itself: after a sign-out nothing may go on asking.
- `ChangeEntry.why` is the reason somebody gave, in their words: shown as plain text in
  quotation marks, never as Markdown. `task` is the note of the task it was made for, and is
  missing for a reader who may not read it. A `Proposal` has both as well, and the change
  that comes of it gets them from there.
- `ChangeEntry.textKept` is about the text **before**; `undone` is for the
  server to say.
- There is nothing called "accept": accepting is the change itself, by `change` or
  `renameNote`, with `marks.proposal`. So it has a `base` like any other, and what
  somebody wrote meanwhile is `'changed'` and never overwritten. Whether it has to
  be merged, and what is to be asked, is for `src/ui/suggestions.ts` to say.
- A suggested rename has a `base` too, and is accepted only for the text that was
  shown: the two names do not say what would come to the new one, and the AI may
  be free to write under the old one while the suggestion waits.
- `waiting` counts what the reader may **see**. What they may decide on is less when
  a folder is theirs to read only.
- `watchProposals` is as `watch`. A suggestion that another PC puts in the folder
  makes no event: it is there the next time the list is asked for.

### `VaultMeaning`

```ts
state(): Promise<MeaningState | null>      // null: this server does not know it after all
turn(on: boolean): Promise<MeaningState>
search(query: string, limit: number, signal?: AbortSignal): Promise<{ hits: MeaningHit[]; complete: boolean }>
related(path: NotePath, limit: number, signal?: AbortSignal): Promise<{ hits: MeaningHit[]; complete: boolean }>
holds?(text: string, hash: string): boolean

interface MeaningHit { path: NotePath; score: number; line?: number; hash?: string }
interface MeaningState {
  state: 'off' | 'downloading' | 'building' | 'ready' | 'failed'
  bytes: number; from: string; licence: string   // of the model, to be said before it is fetched
  mayChange: boolean
  received?: number                              // while it is fetched
  indexed?: number; total?: number               // left out for whoever may not read every note
  error?: string
}
```

- There only when the server says `meaning` in `features`. That it is there does not
  mean that it is on: ask `state`.
- One hit for each note, the closest first, and of `related` never the note itself.
  The server gives everything it has, however far away. What is close enough to
  be shown is for the app to say (`src/ui/useMeaning.ts`).
- `complete` is false while notes are still being read: what is there may be shown,
  and it says so.
- `line` counts from 1, unlike `spacelink:reveal-line`, in the version `hash` names.
  `holds` says whether a text is that version, as far as this device knows; where it
  is not, or nobody can tell, the line is not used. A browser cannot make the hash
  itself, as with `present` above.
- A search nobody waits for any more is ended with `signal`.
- What the server refuses is thrown in its own words.

### `VaultModels`

```ts
state(): Promise<ModelsState | null>             // null: this server does not know them after all
connect(what: NewConnection): Promise<Connected>
change(id: string, what: ConnectionChange): Promise<ModelsState>
remove(id: string): Promise<ModelsState>
listed(id: string): Promise<ModelList>
attempt(what: ModelTry): Promise<ModelTried>
set(what: ModelsChange): Promise<ModelsState>
used(days?: number): Promise<ModelsUsed>
ask(what: AskRequest, hear: (event: AnswerEvent) => void, signal?: AbortSignal): Promise<void>
watch?(tell: () => void): () => void

type ModelUse = 'answer' | 'look' | 'listen'
type ModelInUse = { on: false } | { on: true; service: string; company: string; model: string; outside: boolean; connection?: string }
type ModelsState = { mayUse: boolean; limitReached: boolean; uses: Record<ModelUse, ModelInUse> } &
  ({ mayChange: false } | ({ mayChange: true } & ModelsSet))

interface AskRequest {
  question: string; earlier: string[]
  passages: { path: NotePath; hash: string; from: number; to: number }[]
  replaced: [number, number][]; disagree: [number, number][]
  company?: string   // the one whoever asks was told of, '' for none; the server refuses to send it to another
}
type AnswerEvent =
  | { kind: 'start'; service; company; model; outside; sent; kept; gone; cut; closed }   // the last five: number[]
  | { kind: 'sentence'; text: string; sources: AnswerSource[]; numbers: string[] }
  | { kind: 'left'; text: string; why: 'none' | 'quote' | 'cut' }
  | { kind: 'again'; model: string }
  | { kind: 'end'; found: 'yes' | 'partly' | 'no'; missing: string; read: number; written: number; counted: boolean; model?: string; short?: true; unmatched?: true }
  | { kind: 'failed'; why: ModelWhy; error: string }
interface AnswerSource { passage: number; line: number; to: number; quote: string }

interface ModelsRefusal extends Error { status: number; why?: ModelWhy | 'limit'; until?: string; hidden?: NotePath[]; retryAfter?: number }
```

- There only when the server says `models` in `features`. That it is there does not mean
  that a model is on: ask `state`.
- `mayChange` is true for the owner of the server alone, and only then the settings are
  there as well (`ModelsSet`: who may ask, what is never sent, the limit, the connections).
  Everybody else is told which model answers and where what is sent goes, for
  they are the ones whose question it is. A key is never told to anybody: `hasKey`.
- `outside` says whether what is sent leaves the owner's own network. `company` is who
  gets it then, and empty when nobody does. `connection` is the id of the one it runs over, which
  only the owner is told. Others read *Program at home* for a program without a name of its own.
- All but `state` and `ask` are for the owner. What the server says no to is thrown as a
  `ModelsRefusal`, with its own words as the message; `refusalOf` (`src/ui/useModels.ts`)
  tells it from a server that is out of reach.
- `connect` and `attempt` ask the service, and `attempt` is paid for like a question.
- To turn on the first model outside, `set` has to be given the folders the owner was shown
  as `knowsHidden`. When they are others by now it is refused with status 409 and `hidden`:
  show those, and let the owner decide again.
- What is never sent is changed with `keepAdd` and `keepRemove`, folder by folder. `keep` puts another list
  in the place of the one there is, and with it goes what another window added meanwhile.
- **A passage is named, not sent**: which lines of which version. The server reads
  them itself, by the rights of whoever asks.
- **The number of a passage is its place in the request, from 1**, in the pairs and in
  every event. `replaced` is `[newer, older]`.
- `start` comes first and says what became of every number. `kept` are notes the
  owner does not let out, `gone` are no longer there or are another version, `cut` had no room.
  `closed` are those of `sent` that not everybody who comes into the vault may read:
  what rests on one is not put into a note without asking.
- Every `sentence` was checked by the server: each quote stands in the note at those
  lines. That the sentence says what the quote says is not proved by that, so the line is
  always shown with it. `numbers` are those the sources do not hold. `quote` is the
  note's own text; where the model left words out, ` … ` stands between the parts, so
  look for the parts and not for the whole.
- `again`: a model declined after it had begun, and another one starts from the
  beginning. Every `sentence` and `left` until then is taken away again. The same goes for
  `failed` with `why: 'refused'`; with any other `why` they stay.
- `missing` has no source. It is only ever shown behind the words *The notes do not say:*. The server
  leaves it empty when it is more than a sentence, or has an address or a telephone number in it.
- `unmatched`: sentences came, and not one of them had a quote that is in the notes. `found` is `no` then, but
  that is not the same as notes that do not say.
- `ask` is kept once `end` or `failed` was heard. It is broken with a `ModelsRefusal` when
  nothing was asked, with an `AbortError` after `signal`, and else with `The answer broke off.`
- Everything that is told is plain text, never Markdown.

## `src/core/ask/`, `src/core/inert.ts` and `src/core/aiApps.ts`

```ts
// find.ts
export function* findPassages(input: FindInput): Generator<undefined, Found>
export function searchedFor(question: string, before?: string): string   // what search by meaning is asked
export function dayOf(note: Note): string                                // `YYYY-MM-DD`, as a model is told it
export const MOST_PASSAGES = 12, MOST_OF_A_NOTE = 3
interface FindInput {
  question: string; before?: string
  notes: ReadonlyMap<NotePath, Note>; index: VaultIndex; folder?: NotePath | null; now: number
  templates?: NotePath                                                   // `Templates` when left out
  meaning?: readonly MeaningHit[]; holds?: (text: string, hash: string) => boolean
  report?: Report | null
}
interface Found { passages: FoundPassage[]; replaced: PassagePair[]; disagree: PassagePair[]; close: boolean; looked: number }
interface FoundPassage { path: NotePath; from: number; to: number; headings: string[]; text: string; day: string; score: number; as: 'match' | 'linked' | 'other-side' }

// passages.ts
export const PASSAGE = 1200
export function cutPassages(text: string, outline?: Outline): { from: number; to: number; headings: string[]; text: string }[]
export function headingsAt(line: number, headings: Outline['headings']): string[]
interface Outline { headings: readonly { level: number; text: string; line: number }[]; bodyOffset: number }   // `Note.parsed` is one

// words.ts
export function fold(text: string): string
export function wordsOf(text: string): string[]
export function asked(question: string): string[]
export function alike(want: string, word: string): number
export function tokens(text: string): number
export const COMMON: ReadonlySet<string>

// grow.ts
export function growPassages(input: { found: Found; notes; last?: readonly KeptSource[]; room?: number }): Grown
export function askRequest(question: string, earlier: readonly string[], grown: Grown, hashes: ReadonlyMap<NotePath, string>): Ready | null
interface Grown { passages: FoundPassage[]; replaced: PassagePair[]; disagree: PassagePair[] }
interface Ready { request: AskRequest; passages: FoundPassage[] }   // passages[0] is number 1

// saved.ts
export const ANSWERS = 'Answers'                                    // the folder they go to
export const MOST_CONVERSATIONS = 20, MOST_QUESTIONS = 20, MOST_BYTES = 200_000
export function isAnswer(note: Note): boolean                       // `type: answer`
export function answerName(question: string): string
export function answerNote(answer: KeptAnswer): string
export function withAnswer(text: string, answer: KeptAnswer): string
export function readConversations(entries: readonly string[]): Conversation[]
export function keptConversations(conversations: readonly Conversation[]): string[]

// ../inert.ts
export function inert(line: string): string
export function inertWithCode(line: string): string                 // its addresses as code

// ../aiApps.ts
export const LONGEST_QUESTION = 1000
export function questionOf(text: string): string                    // one line, no longer than that
export const AI_APPS: readonly { id: AiAppId; name: string; opens?: OpenedApp }[]
export function askText(question: string): string
export function askLink(app: OpenedApp, question: string, inDesktopApp: boolean): string
```

- `findPassages` finds and never answers. No score tells whether the notes say what was
  asked: `close` is false only when nothing comes near the question, and that it is true
  is no promise. Only a model that has read the passages may say *The notes do not say*.
- Step it for a few milliseconds at a time, and drop it when the question is another one.
  Nothing is kept between two questions. `growPassages` is done in one go: it reads no more
  than the notes that were found.
- `growPassages` gives twelve at most. What the answer before rested on (`last`) takes the
  places of what was found last, and a pair that disagrees stays whole.
- A question with fewer than three words of its own, like *And when?*, is looked for together
  with `before`. Ask search by meaning for `searchedFor(question, before)`, or the two look
  for different things.
- Without `meaning` only words find. The screen shows that list first, and looks again when
  search by meaning has answered.
- `replaced` and `disagree` come from what the guardian found last, and the
  other side of a pair is brought along. Without a `report` they are empty.
- Saved answers are never found, nor are templates, weekly reviews and the guardian's note.
  Give `templates` when the settings name another folder than `Templates`.
- `words.ts` follows `crates/spacelink-memory`, number for number: a question finds here what an
  AI app finds with it.
- `askRequest` leaves out what has no hash, counts the pairs anew, and gives back what each
  number stands for. Use those passages for the numbers of an answer, never `Found`.
- A `Conversation` holds questions that are over (`KeptAnswer`). On the device the last 20
  are kept, 20 questions each and 200 KB together, under the list `asked` of
  `vaultLists.ts`. Sentences that were left out are never kept.
- **What a model wrote never becomes Markdown that does something.** Whatever of it goes
  into a note goes through `inert`, line by line. It gives the same words back, and no link,
  picture, embed, tag, task, heading, property or HTML can come of them. An address that
  begins with `http` stays one that can be pressed; `inertWithCode`, which saved answers
  use, writes it as code, so that not even that is left.
- The links of `aiApps.ts` open an AI app with a text that is ready and not sent. Only the
  question goes along. In the desktop app the link is `spacelink-ask:<app>?question=…`, and the desktop
  app makes text and address itself.

## `src/core/history/`

Pure, and no dependency.

```ts
// diff.ts: lines keep their endings
export interface Hunk { at: number; to: number; removed: string[]; added: string[] }
export function splitLines(text: string): string[]
export function diffLines(a: string, b: string): Hunk[]
export function applyHunks(base: string, hunks: readonly Hunk[], chosen: ReadonlySet<number>): string
export function countLines(hunks: readonly Hunk[]): { added: number; removed: number }

// merge.ts
export type MergePiece = { text: string } | { conflict: { ours: string; theirs: string; base: string } }
export interface Merge { pieces: MergePiece[]; conflicts: number }
export function merge3(base: string, ours: string, theirs: string): Merge
/** `merge3`, but a `.canvas` whose lines do not fit is put together card by card, or is one conflict as a whole. */
export function mergeFile(path: string, base: string, ours: string, theirs: string): Merge
/** Conflicts take `ours`, those numbered in `theirs` take `theirs`. */
export function mergedText(merge: Merge, theirs?: ReadonlySet<number>): string
/** null when the bytes are not text; a byte order mark stays in. */
export function textIn(bytes: Uint8Array): string | null

// changes.ts
export interface ChangeGroup { key; actor; session?; from; to; notes; entries }
export function groupChanges(entries: readonly ChangeEntry[]): ChangeGroup[]
export function sameActor(a: Actor, b: Actor): boolean

// undo.ts
export interface UndoStep { action; file; path; newest; oldest; ids; problem? }
export function undoPlan(entries: readonly ChangeEntry[], all?: readonly ChangeEntry[]): UndoStep[]
export function nameBefore(rename: ChangeEntry, now: NotePath): NotePath | null
export function planCounts(steps: readonly UndoStep[]): { changes: number; notes: number; stuck: number }
```

- An undo is `mergeFile(path, after, present, before)`: `ours` is what is there
  now, `theirs` the old text. When the present hash is `after`, the bytes of
  `before` are written as they are.
- `all` is every change since the oldest of `entries`, by anybody. Only its
  renames tell what a file is called today.
- Steps are done in order. `path` is the name before the first of them; after a
  rename the new name counts for later steps with the same `file`.
- `ids` go into `ChangeMarks.undo`. There are at most 100, which is what the
  server takes.

## `src/core/vault/memoryVault.ts`

```ts
export interface MemoryVaultOptions { name?: string; writable?: boolean }
export function createMemoryVault(seed: Record<NotePath, string>, options?: MemoryVaultOptions): VaultAdapter
```
`kind: 'demo'`. Fully synchronous under the hood, promises resolved immediately.

## `src/core/vault/browserVault.ts`

```ts
/** IndexedDB-backed vault that survives reloads. Falls back to memory when IDB is unavailable. */
export function createBrowserVault(name?: string): Promise<VaultAdapter>
/** True when this browser session already has a persisted vault with content. */
export function hasStoredVault(name?: string): Promise<boolean>
export function seedVault(adapter: VaultAdapter, files: Record<NotePath, string>): Promise<void>
```
`kind: 'browser'`.

## `src/core/vault/directoryVault.ts`

```ts
export function isDirectoryVaultSupported(): boolean
/** Show the directory picker; resolves null when the user cancels. */
export function pickDirectoryVault(): Promise<VaultAdapter | null>
export function createDirectoryVault(handle: FileSystemDirectoryHandle, name?: string): VaultAdapter
/** Remember / restore the picked directory across reloads (handle stored in IDB). */
export function rememberVaultHandle(handle: FileSystemDirectoryHandle): Promise<void>
export function restoreVaultHandle(): Promise<FileSystemDirectoryHandle | null>
export function forgetVaultHandle(): Promise<void>
```
`kind: 'directory'`. Recursively walks the directory, skipping dot-directories
and `node_modules`. Types for the File System Access API go in
`src/core/vault/fsaccess.d.ts` if the DOM lib lacks them.

## `src/core/vault/demoVault.ts`

```ts
export const DEMO_NOTES: Record<NotePath, string>
export function createDemoVault(): VaultAdapter
```

A file of its own, which the first screen does not need: `App` fetches it with `import()`
when nothing else can be opened, and the form to choose a vault brings it along. Import it
from nowhere that the first screen reaches.

## `src/core/vault/access.ts`

Who may see and change what: the rules of `server/access.mjs` and of
`crates/spacelink-server/src/access.rs`, for the device's own screen. All three are
held to `server/testing/fixtures/access-cases.json`. The two servers are also held to
`opened-cases.json`, since when somebody may read a folder that was opened to them, and to
`moved-cases.json`, what is seen of the past of a note that was moved. [RULES.md](RULES.md#exactly-how-a-rule-is-read)
says how a rule is read.

```ts
export interface AccessRule { folder: string; access: string }
/** A list, ready to be asked about one path after another. No list: `'write'` for all. */
export function accessBy(rules: unknown, kind: 'person' | 'ai'): (path: string) => Access
export const mayWriteAnything: (rules: unknown, kind: 'person' | 'ai') => boolean

// Asked by the screen, of an adapter. Each sentence is for the reader, and null when nothing is in the way.
export const NOTE_READ_ONLY = 'You can read this note but not change it.'
export function isDenied(adapter: VaultAdapter | null, path: NotePath): boolean
export function whyNot(adapter: VaultAdapter | null, path: NotePath): string | null
export const mayMakeIn: (adapter: VaultAdapter | null, folder: string) => boolean
export function whyNotMake(adapter: VaultAdapter | null, path: NotePath, what?: 'notes' | 'files'): string | null
```

- `isDenied` is about the rules only. Whether the vault can be written to at all is
  `adapter.writable`.
- **When the rules change**, the server ends this device's change stream. The
  adapter asks for them as the stream opens again, before it compares the
  listing, and at once after a `403`. `watchAccess(adapter, tell)` of
  `remoteVault.ts` is told then, and the store raises **`accessEpoch`**: a
  component that shows who may change what reads that, and asks `whyNot` again.
- **Typed text is never thrown away over it.** `setNoteContent(path, content,
  { typed: true })` keeps what is typed in a note that may not be changed any
  more, unsaved; without `typed` such a change is not made. It is not sent to be
  refused again. `moveUnsaved(path, to)` makes another note of it,
  `dropUnsaved(path)` gives it up. When the right comes back, it is saved. For a
  file that is not a note, `documents.ts` does the same: the store tells it with
  `documentRightsChanged()`, and `dropUnsavedDocument(path)` gives up what was typed.
- A rename leaves the links in notes that may not be changed, and says how many.

## `src/core/vault/remoteVault.ts`

```ts
export interface RemoteVaultOptions {
  url: string
  token: string
  name?: string
  /** Set when `token` came from signing in, so a refusal can say the right thing. */
  email?: string
}
/** Which of the two credentials a call is carrying. */
export type Credential = 'token' | 'account'

/** A new id on every call: one per adapter, never stored. */
export function clientId(): string
export function normalizeServerUrl(input: string): string
export function describeDevice(agent?: string): string
export function probeServer(
  url: string,
  token: string,
  credential?: Credential,
): Promise<
  ({ ok: true; name: string; id?: string } & ServerSays) | { ok: false; error: string; refused?: true; said?: true }
>
/** `features` is empty, and the rest missing, from an older server. `access` is the list of rules as it was sent. */
export interface ServerSays { features: string[]; you?: Actor; history?: HistoryState; access?: unknown }
/** Hear when what `accessOf` and `writable` say has changed; before the notes that came or went with it. */
export function watchAccess(adapter: VaultAdapter, tell: () => void): () => void
/** Since when the server behind `adapter` cannot be reached; null while it can, and for a vault on no server. */
export const awaySince: (adapter: VaultAdapter | null) => number | null
/** Hear when what `awaySince` says has changed. */
export function watchReach(adapter: VaultAdapter, tell: () => void): () => void
/** What the server behind `adapter` said as it was opened; no features for a vault on no server. */
export function serverSays(adapter: VaultAdapter | null): ServerSays
export function signIn(
  url: string,
  email: string,
  password: string,
): Promise<{ ok: true; token: string; email: string; name: string } | { ok: false; error: string }>
export function signOut(url: string, token: string): Promise<void>
/** What `adapter` was opened with, or null for a vault that is on no server. */
export function connectionOf(adapter: VaultAdapter | null): OpenedWith | null
/** Whether this window has itself ended the session `adapter` works with. */
export function signedOutHere(adapter: VaultAdapter | null): boolean
/** An account's email as the server compares it. */
export const accountKey: (email: string) => string
/** Whether a change sent with `token` still waits for its answer. */
export function changesUnderway(token: string): boolean
/** Resolves once every change sent with `token` has been answered, or given up on. */
export function changesAnswered(token: string): Promise<void>
/** Resolves when the next of those changes has its answer; with none under way, never. */
export function nextAnswer(token: string): Promise<void>
/** Count `work`, more than one request to the vault, as one change under way until it is done. */
export function asOneChange<T>(adapter: VaultAdapter | null, work: Promise<T>): Promise<T>
/** This tab is done with `adapter`: it was replaced, or never opened. */
export function letGo(adapter: VaultAdapter): void
export class RemoteRefused extends Error {}
export class RemoteConflict extends Error {
  readonly conflictPath: NotePath
  /** The text the copy holds: the newest that was waiting when it was written. */
  readonly kept: string
}
/** A delete refused because the note changed elsewhere since this device saw it. */
export class RemoteDeleteConflict extends Error { readonly path: NotePath }
/** An attachment not written because another device has a file under that name this one never saw. */
export class RemoteFileExists extends Error { readonly path: NotePath }
export function createRemoteVault(options: RemoteVaultOptions): Promise<VaultAdapter>
/** The server's heartbeat interval, and the silence after which a stream is taken for dead. */
export const HEARTBEAT_MS = 25_000
export const STALE_AFTER_MS = HEARTBEAT_MS * 2.5
```
`kind: 'remote'`. Every write is conditional on the version its text was made
on; a refusal becomes a conflict copy rather than an overwrite.

- `write` and `remove` take that version as `base`: its text, or `null` for a
  note the vault has never held. The adapter keeps the hash of every text it has
  read or saved, by a fingerprint of the text that ignores how lines end, and
  sends the hash that goes with `base`. So the condition does not depend on
  what the adapter happened to learn meanwhile (a reload's listing, a read whose
  text was not shown, a rename), nor on the name the note has by then. A `base`
  no hash is known for is sent as `If-Match: "unknown"`, which matches nothing;
  `null` is create-only for `write`, and `"unknown"` for `remove`. When this
  adapter's own saves have replaced `base` since (one that brought back a note
  gone from the vault included), the hash of the last of them is sent. Without
  `base` (an adapter used on its own) what the adapter last saw of the path
  decides.
- What the adapter last saw comes from something this device **has seen**: a
  listing, the bundle, a read, or its own write. An `upsert` on the change stream
  does not teach a hash, nor does a `409`.
- A `read` teaches its hash only when nothing newer has been learned about the
  path since it was sent (a later read that landed first, this device's own
  save, a delete or a rename), so reads that come back out of order never leave
  the older hash behind. A note in what `readAll` brings counts as read when
  that was asked for, and one deleted since is left out.
- `read` of a file that is not there rejects with `File not found: <path>`, as
  every adapter does; the store takes that, for an announced note, as the note
  having been deleted since. The adapter counts the path as gone then, unless it
  has learned something newer of it, so that a note made there again is announced
  whatever it holds.
- `writeBinary` replaces an attachment the adapter knows of (listed, or
  uploaded by it) as asked. Once the vault has been listed, one it has never
  seen is written create-only, and a taken name rejects with
  `RemoteFileExists`; `attachFile` then tries the next free name and lists the
  other device's file. An attachment named on the change stream counts as known.
  With `null` as its `base`, which `attachFile` passes, it is create-only whatever
  the adapter knows.
- Changes to one path go out one at a time, in the order they were asked for;
  saves waiting behind another one of the same note become one save of the newest
  text. A save with the text and the `base` of the one that is on its way for the
  note, and nothing waiting behind that, is not sent: it has the answer of that one.
- A save, a delete or a rename waits 20 seconds for its answer, plus one for
  every 32 KB it carries, and is then taken for unanswered. At most four are sent
  at once, and the time runs from when one is sent: a browser has six connections
  to a server, and holds back what is asked for beyond them.
- A **rename** that got no answer is looked up in a listing, up to three times:
  the old name gone and the new one there means it happened. Otherwise it is
  sent again. Only a refusal, or no answer to any of that, rejects. A catch-up
  meanwhile leaves both names alone.
- After any request that got no answer or a `5xx` (a proxy's while the server
  restarts included), the adapter catches up — as the stream opens again or,
  when it never dropped, after a back-off of 2 to 30 seconds — and then emits
  `{ type: 'reachable' }` once, on which the store reads the notes it could not
  read before and saves everything unsaved. The catch-up is also what shows a
  delete or an upload whose answer was lost.
- A save that got **no answer** or a `5xx` is remembered. If the next save or
  delete of that note is refused, the note is read once: when it holds exactly
  the unanswered text, that version is taken as seen and the change is sent
  again on top of it, so a save whose answer was lost never makes a conflict copy
  of this device's own text. A conflict copy that got no answer is sent again
  under the same name.
- A **conflict copy** is named `<stem> (conflict <date> <time> <tag>).<ext>`,
  `<tag>` being four characters of this adapter's `clientId`, and is written
  create-only (`If-Match: *`); a name that is taken moves on to
  `… <tag> 2)`, `… <tag> 3)` and so on. An existing file is never overwritten by
  a copy. `RemoteConflict` is raised only once the copy is written. A copy that
  was written is announced as an `upsert` even when newer text could not be put
  in it, and counts as not seen until the store has read it.
- A path the adapter knows is **gone** — deleted or renamed away, here or on the
  stream — is saved create-only until it is seen again, so a note made there by
  somebody else since becomes a conflict copy rather than being overwritten. So
  is a path never heard of once the vault has been listed (the listing named
  every note there was, so one unseen since was made elsewhere): a note created
  while the server was out of reach never replaces the same note made on
  another device meanwhile. Before any listing a path never heard of is written
  unconditionally, as every adapter does.
- `remove` of a note is conditional on `base`, the text the reader was throwing
  away; a `409` raises `RemoteDeleteConflict` and deletes nothing (no copy:
  nothing of this device's is lost). Any other file is deleted unconditionally
  when the caller gives no `base` (its known hash is the listing's, which the
  server never matches), and on the same condition as a note when it does, as for
  a base or a canvas. A `base` the adapter has never seen in the vault, and
  `null`, are refused when there is a file. A `remove`
  waits for this adapter's own save of the same note to be answered first, so
  it carries the hash of that save rather than being refused over it. A save waits the same
  way for the previous save of the same note, so two autosaves in flight at
  once never conflict with each other, and so does a `rename` for the save of
  the note it moves, so the hash that save leaves behind moves with it. A
  `remove` of a name a rename is moving away from waits for that rename. A
  `remove` of a path the adapter knows is gone rejects with
  `File not found: <path>` without asking the server, and a `404` from the
  server makes the path gone.
- `exists` rejects when the vault cannot be asked: "no" always means that the
  file is not there.
- Paths from the server are kept exactly (`canonicalPath`, not
  `normalizePath`): a folder named ` Inbox` stays ` Inbox`.
- Events tagged with this adapter's own `clientId` are looked at once no change to
  that path waits for its answer, and dropped when they say what the adapter
  knows. Not otherwise: an event names a file the adapter takes for gone after an older
  `remove` or `rename` from elsewhere was heard late, and a save, delete, rename or
  upload it gave up on can reach the server long after. The path is then
  announced as an `upsert`, so the store reads what is there now (an attachment
  that went, as a `remove`). What another device did to an attachment while such
  an event waited stands. The id is new for every adapter, so two windows of
  one browser hear each other.
- Whenever a change stream **opens** and the adapter has a listing or the bundle
  to compare with — the first connection included — it lists the vault once and
  announces the difference as `upsert` / `remove` events, because the server
  keeps no backlog. A note that went and one that appeared with the same hash
  and the same `mtime` (one of each) are announced as a `rename`, and its known
  hash moves with it. A catch-up that fails is tried again, with the stream's
  back-off, for as long as that stream stays open. A reload that lists the vault
  and then cannot read it puts back what was known before, so that the next one
  still announces what the store has not shown.
- That catch-up skips a path whose hash moved while the listing was in flight
  (its own save landing, or a read), so it never announces this device's own
  change back to it or removes a note it has just written. A note with a change
  of this device's in flight, or answered meanwhile, is announced as an `upsert`
  after the answer when the listing holds neither the version from before nor the
  one it was saved as. An attachment this
  adapter uploaded is recognised by its size and mtime and not announced back.
- Attachments are compared listing-to-listing (the server hashes them from size
  and mtime there, and in the event of one over 32 MiB; from their bytes
  elsewhere), and each changed attachment is
  announced as an `upsert` or `remove` of its own path.
- A stream that has gone silent is treated as failed. The server sends a named
  `ping` event as a stream opens and every `HEARTBEAT_MS` (25 s); once one has
  been heard, any stream that says nothing — no event, no heartbeat — for
  `STALE_AFTER_MS` (62.5 s, two and a half beats) is closed and reconnected
  through the same path as a failure, so the reopened stream catches up. It is
  judged by the wall clock, since timers stop while a machine sleeps: when the
  page becomes visible or the browser goes `online`, a stream past the limit is
  dropped at once, and `online` also brings forward a reconnect waiting out its
  back-off. A server that never sends the heartbeat (an older build) never arms
  the watchdog. No timer or page listener outlives the last watcher, or a
  refusal.
- When a stream fails, the adapter checks its credential once
  (`GET /api/auth/me`). On a `401` it stops reconnecting and emits
  `{ type: 'refused', message }`; the store shows it as an error toast, worded as
  `reconnectFailure` words a refused credential, and stops following the vault
  (it unsubscribes; signing in again opens the vault afresh).

What the store does with the feed and with these errors (`src/state/store.ts`):

- An attachment `upsert`, `remove` or `rename` changes that attachment's entry in
  `attachments`, the tabs on it (they follow a rename; a remove leaves an empty
  tab, unless there is unsaved text in it) and its document (`documents.ts`), and
  nothing else: no `list()`, no reload, no new `watch`. A
  listing would teach the adapter every note's current version as seen, and a
  note with unsaved edits would then save over another device's change.
- A note `upsert` is read with `read`. If the reader typed in the note while the
  read was on its way, and the version read is not the one the edit was made on,
  the typed text becomes a conflict copy (the store names it
  `<stem> (conflict <date> <time> <tag>).md`, with a tag of its own window), the
  tabs on the note move to the copy, and the note shows the version read. A read
  answered `File not found` removes the note, unless it changed here meanwhile.
  Reads of one note are numbered, and one that lands after a newer one, or after a
  `remove` that came since it was sent, or a rename away or a delete, here or
  elsewhere, is dropped. One that lands after a save of the note did is read
  again.
- A `remove` or `rename` that names a note being renamed or deleted here waits for
  the answer to that. The note it says is gone is read then: still there, it was
  put there since, and both names are read instead.
- A note heard of while it had unsaved edits here, or still being read, is read
  again once it is deleted here: the name may be a new note's by then.
- A save of a note whose delete here has no answer yet waits for it, and is sent
  only when the note stays.
- A save that lands on a name this device has deleted the note of, or that the
  note left with its unsaved text, takes its file away again. When the note went
  because of another device's change, it is read instead: the save may be newer.
- A note `rename` moves the note, with anything unsaved in it, to the new name.
  It is then read under the new name, after its save when it has unsaved edits,
  so an edit saved just before the rename (whose read of the old name finds nothing) and a
  note this device never got both show what the other device renamed. Unsaved
  text in a note that already has the new name here becomes a conflict copy
  first.
- Whatever the feed says of a name this device is renaming a note from or to, or
  deleting, waits until that is settled. When a rename went through, the note is read under its
  new name; when it was refused, both names are read.
- A save of an unsaved note whose text is again the one the edit was made on
  sends nothing and clears the mark, unless a save of the note has failed since
  without a refusal: the vault may hold what was taken out again.
- A change to a note with unsaved edits here is not shown, and the reader is told
  so unless a save of the note is on its way. The note is read once it has no
  unsaved edits.
- Every save and delete goes out with the text the unsaved edit was typed on
  (`editBase`), or, for a note without one, the text on screen.
- `RemoteConflict` on a save: if nothing was typed since the write went out, the
  note loses its unsaved mark and is read again. If the reader kept typing, the
  latest text is written to `conflictPath` (it is what the copy is for), the tabs
  on the note move to the copy, and the note is read again. The note is never
  left unsaved against a version it was not edited on. If the note had left that
  name meanwhile (renamed, or deleted here), the copy is removed again and no
  conflict is reported, unless unsaved text was moved to that copy before. If the
  note has shown another device's version since the write went out, what is typed
  in it now belongs there, and the refusal changes nothing more.
- With `base`, `renameNote` and `renameFile` rename only that version, and throw what the
  vault says against it instead of showing it.
- A refused rename puts the note back under its old name, unless another note has
  been given that name here; then it stays, unsaved, and its save against the
  text it was made on makes a conflict copy beside the note that has the new one.
- `RemoteDeleteConflict`: the note stays, the reader is told, and the note is
  read again unless it has unsaved edits.
- `openVault` with another adapter first saves what is unsaved to the outgoing
  one, waiting about five seconds at most. An edit that could not be saved there
  is carried over only when the new adapter says it is the same vault
  (`sameVault`: the server's `id` for the folder, or the same picked folder):
  unsaved, and saved there, when the vault still holds the version the edit was
  made on or has no such note (one made while it was out of reach); as a conflict
  copy when it holds another version. Any other vault gets none of it: the notes
  are named in an error toast, and their text is offered as a download, an offer
  made again when another dialog takes its place. One whose save is only on its
  way there has five seconds more to arrive, and is not named when it does. A save
  the outgoing vault answers later changes nothing in the store; the reader is told
  when it was refused and kept as a conflict copy. An opening that another one, asked
  for later, has overtaken is not published.
- `reloadVault` (`openVault` with the adapter already open) keeps the change feed
  subscribed, and publishes what changed in the store while the vault was read —
  typed text with its unsaved mark, notes saved or being renamed, changes applied
  from the feed — over what the read returned. Of those, a note without unsaved
  edits that was read otherwise is read once more. An unsaved edit to a note
  whose read text is no longer the one the edit was made on becomes a conflict
  copy, as above. Saves go out during a reload as at any other time.

Two credentials reach the same API and are not interchangeable in what they
*mean*: an access token is the server's, a session belongs to one account and
opens only that account's folder. A [key](RULES.md) is given in the place of the
access token, and is a `'token'` here: what it may do comes from `/api/vault`. `signIn` exchanges a password for a session
and is the only place a password is ever sent — it is never stored, and only the
session it returns is. `signOut` ends that one session on the server, which is
what a borrowed device needs: forgetting the token locally would leave it valid
for its full 30 days. A session is ended only after `changesAnswered`: saves,
uploads, deletes and renames that are on their way or wait for their turn would
be refused otherwise. The whole of `createNote` counts as one of them, from its
question whether the name is free (`asOneChange`), so that a sign-out does not
fall between two notes of an import. A sign-out waits at most 5 s for the next answer
(`nextAnswer`), and a minute altogether. `createRemoteVault` writes the session down as used
(`tabSessions.ts`) before it asks the server anything, and `letGo` takes that
back once the last change is answered. `probeServer` and the adapter's own 401 handling take the
`Credential` so the message names the right fix: a rotated token is copied
again, an expired sign-in needs the password.

## `src/core/vault/remoteConnection.ts`

```ts
export interface RemoteConnection {
  url: string
  token: string
  name?: string
  /** The account this device signed in as; absent when it was paired with a token. */
  email?: string
}
export const REMOTE_KEY = 'spacelink.remote'

export function loadRemoteConnection(): RemoteConnection | null
export function saveRemoteConnection(connection: RemoteConnection): void
export function forgetRemoteConnection(): void
/** Keep the name the server gives the vault now, if `connection` is still the pairing. */
export function renameRemoteConnection(connection: RemoteConnection, name: string): void
export function isLoopbackOrigin(origin: string): boolean
/** A `#token=…` handed to this page by whatever launched it, consumed on read. */
export function takeHandoffConnection(location: Location, history: History): RemoteConnection | null
```
Kept in `localStorage` so a device reconnects by itself. Only a session token or
an access token is ever written there — never a password. A handoff is accepted
only from a loopback origin, and the fragment is cleared whether or not it is
used.

`name` is what the vault was called when it was last opened. It is not passed on
to `createRemoteVault`, whose `name` goes before the server's: the server may
call the vault something else by now.

## `src/core/vault/tabSessions.ts`

```ts
/** This tab uses the session `token` from now on. Returns how to say that it no longer does. */
export function holdSession(token: string): () => void
/** Whether a tab of this browser, this one included, uses it. True when that cannot be known. */
export function sessionInUse(token: string): boolean
```
Each page writes the sessions it uses to `localStorage`, under
`spacelink.tab.<id>`, as fingerprints and never as they are, with the time. The
id is made anew for every page and kept in memory only, so a duplicated tab has
its own. The entry goes when the page does (`pagehide`) and comes back with it;
one left behind is dropped after 30 days, which is as long as a session lasts.

## `src/state/store.ts`: files, tabs and links

```ts
export interface OpenOptions { newTab?: boolean; paneId?: string; mode?: ViewMode; heading?: string }
export interface OpenFileOptions extends OpenOptions { subpath?: string }
export type ViewKind = Exclude<TabKind, 'note' | 'table'>
export type TextEdit = (text: string) => string | null | { refused: string }

// Actions
openFile(path: NotePath, options?: OpenFileOptions): void
openLink(target: string, fromPath: NotePath, options?: OpenFileOptions): Promise<void>
openView(kind: ViewKind, options?: OpenOptions): void
editNotes(edits: ReadonlyMap<NotePath, string>, again?: boolean): void
changeNote(path: NotePath, edit: TextEdit): Promise<'saved' | 'unchanged' | 'refused' | 'missing' | 'failed'>
renameNote(from: NotePath, to: NotePath, marks?: ChangeMarks, base?: { hash: string }): Promise<boolean>
renameFile(from: NotePath, to: NotePath, marks?: ChangeMarks, base?: { hash: string }): Promise<boolean>
deleteFile(path: NotePath, base?: string): Promise<boolean>
createTextFile(path: NotePath, text: string): Promise<NotePath | null>
createNoteFromTitle(title: string, folder?: string): Promise<NotePath | null>  // without a folder: `folderOfNewNotes`
attachFile(file: File, note?: NotePath | null): Promise<{ path: NotePath; embed: string } | null>  // `note` it is put into; the file in front without it
createTask(task: Omit<NewTask, 'by' | 'now'>): Promise<NotePath | null>
deleteNote(path: NotePath, base?: string): Promise<'deleted' | 'changed' | 'failed'>

// Functions
export function makeOnce(path: NotePath, text: string): Promise<'made' | 'there' | 'refused' | 'failed'>
export function personName(adapter: VaultAdapter | null): string  // the reader in a task: `User`, or the name of their account
export const linkResolver: (index: VaultIndex) => Resolve         // for `boardOf` and the other rules of core/tasks.ts
export function resolveFileTarget(target: string, fromPath: NotePath, files: readonly { path: NotePath }[]): NotePath | null
export function plainName(path: NotePath): string  // the name a tab shows: `Plan`, `Report.pdf`
export function nameSettled(path: NotePath): Promise<void> | undefined
export function textOfNewNote(template: string, title: string, extra?: Record<string, string>): string
export const folderOfNewNotes: (state: AppState) => string
export const folderOfAttachments: (state: AppState, note?: NotePath | null) => string
export function whenMoved(listener: (from: NotePath, to: NotePath, joined: boolean) => void): () => void
```

Tabs:

| `kind` | `path` | `subpath` | opened with |
| --- | --- | --- | --- |
| `note` | the note, or null for an empty tab | | `openPath` |
| `base` | a `.base` file | the name of a view | `openFile` |
| `canvas` | a `.canvas` file | | `openFile` |
| `file` | any other file | a part of it: `page=3`, `t=90` | `openFile` |
| `table` | a folder | | `openTable` |
| `graph`, `search`, `changes`, `tasks`, `review`, `brain` | null | | `openView` |
| `ask`, `control`, `past` | null | | names only: this version has no view for them |

- `splitPane(side = 'right')` makes a pane beside or below the active one with a copy of its
  tab; `splitTab(from, tabId, at, side)` moves a tab into a new pane beside or below `at`. Both do
  nothing where there is no room. Whether the screen is wide enough is asked in the interface.
  `moveTab` to a pane that is gone does nothing.
- A note opens in `settings.defaultView`, and with `'last'` as the notes of that pane are shown.
  `openPath` with a `mode` wins.
- `keepPanes()` keeps the panes and tabs in `sessionStorage` (`OPEN_PANES_KEY`) whenever they change.
  They come back when the page is **reloaded** and the same vault is opened first, and at no other
  time: a second window starts with a copy of that storage and is to have panes of its own.
- `openFile` picks the kind by the extension, and a `.md` goes to `openPath`. A
  tab of the pane that shows the file already is used again: it takes `subpath`
  when one is given and keeps its own otherwise. Else the active tab is used,
  unless it is pinned. Files are not in `recent`.
- `openView` does nothing for `base`, `canvas` and `file`: they need a file.
- `KINDS` in `src/core/tabKinds.ts` says of every kind whether this version can show it.
  `openView` does nothing for one it cannot, and a stored workspace with such a tab is opened
  without it. A new view is switched on there, beside its pack.
- `openChanges(focus?: Omit<ChangesFocus, 'seq'>)` opens the Changes tab at one
  change (`entry`), one file (`path`), the suggestions that wait (`waiting`) or one of
  them (`proposal`, its id). `waitingCount` is how many the reader may decide on.
- `openLink` looks for a note first, then for a file (`resolveFileTarget`: the path,
  as for a note, then the name anywhere: one whose
  path ends as written first, then the folder of the note, then the shortest
  path). `subpath` is what stands behind the `#`, unless the options give one.
- A link that leads to nothing **makes the note**, except when it names a file:
  with an extension the app knows (`mimeTypeOf`, `.base`, `.canvas`) it says
  `"Report.pdf" is not in this vault.` and makes nothing. `.md` and `.js` are ends
  of note names too (`[[Node.js]]`), and so is an extension nobody knows
  (`v1.2 plan`).
- Where that note goes (`placeOfLink`): the heading, the `.md` and the folders
  are no part of its name. A bare name goes next to the note it was written in,
  or to the folder for new notes when that is at the top; a path starts at the
  vault, and at the folder of the note with a `./` or a `../`. A folder that is
  there keeps its spelling. A path that leaves the vault makes nothing:
  `This link leads out of this vault.`

Changes:

- `editNotes` is `setNoteContent` for many notes with one rebuild of the index.
  A path without a note, or with that text already, is passed over. With `again` the
  caller looks after each note that could not be saved and makes the change anew: a
  save that is refused then leaves no conflict copy of text nobody typed. Notes with
  unsaved text of the reader keep theirs all the same.
- `changeNote` is for a small change that is not typing: a ticked task, a
  property from a board. `edit` gets the text (with `\n`) as it is **by then** and
  may be asked several times, so it looks for its line again rather than trust a
  position. Changes to one note wait for each other, and for a rename or delete
  of it. A note with unsaved text is changed on the screen and saved. Otherwise
  the file is read, changed and written with that text as its base, up to five
  times when somebody else is faster, and never with a conflict copy. What went
  wrong has been said when it answers, except for `missing`. What is typed on the
  version before the change becomes a conflict copy if it cannot be saved on it.
- `renameFile` and `deleteFile` are for files that are not notes (`renameNote` and
  `deleteNote` are for those). Both let a save on its way finish first. Unsaved
  text moves along with a rename and goes with a delete. `renameFile` rewrites
  the links to the file in every note (a bare name stays one while it still finds
  the file), of every kind, as renaming a note does. A note that moves takes its
  own `./` and `../` links along: they lead where they led.
  `deleteFile` deletes only the version `base` names, or the one the open document
  was made on; when the vault has another by then, it stays and the reader is told.
- `createTextFile` takes the first free name (`Plan 1.canvas`, `Plan 2.canvas`) and
  never writes over a file. It opens nothing.
- `createTask` makes a task in `Tasks` of the memory folder (`memoryFolder`), also
  only under a free name. The task is in `notes` when it answers. With `null`
  nothing was made and why has been said: the form keeps what was typed. Ask
  `waitsForItself` before it.
- `makeOnce` makes the note at `path` and nowhere else, for a note that has its own
  place (`Review.md`, the note of a week). `'there'` is also one that another device
  made at that moment, and it is in `notes` then. It says nothing to the person, who
  may not have asked for it.
- `createNote` keeps its text as unsaved where the server alone knows that no note
  may be made. With `{ typed: false }`, for a text nobody typed, it does not: why is
  said, and the answer is null.
- `textOfNewNote` is what a new note starts with: the note at `template` (with or
  without `.md`) filled in, or `# title`. A template that is gone is said, and the
  note is made without it. `createNoteFromTitle` and a link to a missing note use
  `defaultTemplate`; `openDailyNote` uses `dailyNoteTemplate`, only to make the note.
- `whenMoved` tells of each note or file **this device** has given another name, once
  the vault has done it: not of a refused rename, nor of another device's, which sees
  to its own. A folder moves a file at a time, so there may be hundreds in a row.
- It also tells of a note that was merged into another and is gone, as `(merged, into)`:
  `into` is a note that was there before, so it may be listed already (`sayMoved`).
  `joined` is true for that alone.
- A rename also writes out the links that meant **another** note of the new name:
  `[[Plan]]` for `A/Plan.md` becomes `[[A/Plan]]` when `B/Old.md` is called `B/Plan.md`
  and would take it. This holds for notes, their own links and links by an alias, for
  files and for canvases. Links in notes that may not be changed are counted and said.
- `deleteNote` with `base` deletes the note only while it is that text (`\n` for line
  ends), here and in the vault, and says nothing of `deleted` and `changed`: the
  caller does. Why it `failed` has been said.
- `personName` cuts an address at its `@`, as notes are shared.
- `renameNote` also moves `needs` and `part_of` of tasks along, which are no links
  to the index. It does so with `changeNote`, after the vault has made the rename,
  as an AI app may be reporting on such a task at that moment.
- `openVault`, `saveAll`, `wouldLoseText` and a sign-out count the unsaved text of
  documents as they do that of notes.
- `index` of the store may be behind `notes`: after typing, and while many notes change
  elsewhere at once, when it is built every so often for all that have come. Whatever is done
  with a link (opened, written, counted) asks `indexNow()`. Only what is drawn goes by the one
  in the store, and is drawn again when that is another: by the hook, or in a subscription
  where `leadsAlike(state.index, before.index)` is not so. `indexReaders.test.ts` finds a place
  that does neither.

## `src/state/documents.ts`

```ts
export type DocumentStatus = 'loading' | 'ready' | 'missing' | 'failed'
export interface TextDocument {
  path: NotePath
  status: DocumentStatus
  text: string      // with \n
  saved: string
  error?: string
  dirty: boolean
  saving: boolean
  outside: number   // counts replacements from outside
  readOnly: boolean
}
/** Joins two versions made from one. null when they cannot be joined safely. */
export type MergeTexts = (base: string, mine: string, theirs: string) => string | null

export function useDocument(path: NotePath): TextDocument
export function useDirtyDocuments(): ReadonlySet<NotePath>
export function documentAt(path: NotePath): TextDocument | undefined
/** Reads the file; the returned function gives it up. The last one to leave saves. */
export function openDocument(path: NotePath, merge?: MergeTexts): () => void
export function setDocumentText(path: NotePath, text: string, options?: { typed?: boolean }): void
export function saveDocument(path: NotePath): Promise<void>
export function saveAllDocuments(): Promise<void>
export function unsavedDocuments(): { path: NotePath; text: string }[]
```

The **only** way to edit a `.base` or a `.canvas`. A view calls `openDocument` in an
effect and returns what it gets; the text comes from `useDocument` and goes back
through `setDocumentText`. The other exports are for the store.

- One text for each file, however many views show it. It is saved after
  `autosaveDelay`, when the last view leaves, and by `saveAll`; line endings and a
  byte order mark go back on. One that could not be saved stays, unsaved, after
  its views have gone, and opening the file again shows that text.
- `setDocumentText` does nothing unless the document is `ready` and not
  `readOnly`. A view that shows an input for a read-only document would lose what
  is typed, so it must not. Text that was being typed as the right to change the
  file went is given with `{ typed: true }`: it is kept, and shown as not saved.
- When `outside` changes, the text was replaced or joined with another version:
  undo steps of the view are about a text that is gone.
- A change from elsewhere is shown at once when nothing is unsaved. Otherwise
  `merge` joins the two, and the result is saved. When it cannot, the unsaved text
  stays and the reader is told.
- A save that is refused: `merge` again, and the conflict copy is removed **once
  the joined text is saved**. When they cannot be joined, the document shows the
  vault's version, and the copy holds all that was typed, also since the save.
- A file deleted elsewhere is `missing`, unless there is unsaved text: that stays,
  and the next save makes the file again.
- Going to another vault, unsaved text is saved first and offered as a download
  when that fails. In the same vault at another address, or after Reload, it goes
  along; when the file is another by then, it is joined or kept as a copy.
- Files over 5 MB are not opened: `failed`, with the reason in `error`.

## UI components

Every component reads state via `useAppStore` and calls store actions. Props are
listed per component in the task description. All components are named exports
plus a default export of the same component.

Styling: classes only, no inline style objects except for computed geometry
(pane widths, canvas transforms). All colors come from the CSS variables defined
in `src/styles/theme.css` — never hardcode a hex value in a component.

### Asking the notes

```ts
// src/ui/useAsk.ts
export const useAsk: UseBoundStore<StoreApi<AskState>>
export function ask(question: string): Promise<void>
export function stopAsking(): void
export function askAgain(): Promise<void>
export function newConversation(folder?: NotePath | null): void
export function setPassagesOnly(only: boolean): void
export function keepAsNotes(folder: NotePath | null): void
export function loadConversations(): void
export function openConversation(id: string): void
export function forgetConversation(id: string): void
export function forgetAllConversations(): void
interface AskState {
  cited: readonly { path: NotePath; number: number; at: number }[]
  open: OpenQuestion | null; conversation: Conversation | null; kept: readonly Conversation[]
  folder: NotePath | null; passagesOnly: boolean; notesIn: NotePath | null
}

// src/ui/useModels.ts
export function askModels(models: VaultModels, fresh?: number): Promise<boolean>
export function learnModels(models: VaultModels, state: ModelsState): void
export function useModelsState(models: VaultModels | undefined): ModelsState | null | undefined
export function useAskedModels(models: VaultModels | undefined): ModelsState | null | undefined
export function refusalOf(error: unknown): ModelsRefusal | null
export function openModelSettings(): void
export function takeWanted(): boolean
```

- `cited` is what Neurons lights: **one entry for each number on the screen, in their
  order**, so `cited[0].number` is 1. A number belongs to a passage, so two passages of one note are
  two entries. It grows with every sentence that was checked, and `at` is when that
  was. It is empty from a new question until its first sentence, after `again` and `refused`, and when
  the notes do not say. Without a model it holds the passages that are shown.
- Neurons reads `cited` and nothing else of the store: neither the question nor the answer
  is for it.
- The store is all that `useAsk.ts` brings with it. What finds and asks is fetched with
  the first question.
- The question leaves the device only with a press: to the server for an answer or for
  search by meaning, or into an AI app.
- The state of the models is asked for when the vault opens, when Ask or the settings do,
  when the server is back, and when the window comes to the front, then at most once a minute.
  Out of reach it says nothing, and what was last said holds.

### Packs, dialogs and what goes wrong in them

- A feature adds to the shell through its pack, `src/ui/packs/<name>.ts` (`Pack` in
  `packs/types.ts`): commands, menu items, buttons (also beside the search field,
  `searchActions`), status, tabs, panels of the right sidebar, settings, and a
  component that is always mounted. Views are `lazy()`. A panel of the right sidebar is
  drawn beside a note, and beside a canvas only when it says `onCanvas`. The
  hooks of a pack (`use…`) are called on every render.
- A dialog of a feature is one line in `OVERLAYS` (`Overlays.tsx`): the event that
  opens it, and its view, which gets the `detail` of the event and `onClose`. Make the
  view with `fetched(null, …)`, so that one that could not be loaded is fetched again.
- The settings of a pack are a section of their own, fetched with `fetched(null, …)`. One
  that has nothing to show yet, or not in this vault, says so with `useShown`.
- The styles of a feature are in `src/styles/<name>.css`, imported by its fetched
  views and not by `main.tsx`; its classes begin with `<name>-`.
- A view in which somebody approves something, signs in or decides about what cannot simply be taken
  back has a class of its own in `PLAIN` of `ui/look/wear.ts`: no look of one's own is worn while it is
  on the page. A question of `askConfirm` with a message or a red button has one already.
- Keys pressed inside an element with `data-own-keys` run no command: for a field that
  records keys, or a dialog with keys of its own. `Modal` closes with `Esc` all the same,
  but from inside `data-own-keys="escape"`. With `AltGr` a key writes a character and runs nothing either.
- What leads to a note outside the reading view has `data-preview`, the target as a
  link has it (`Plan#Risks`, `Plan#^id`, or a path), and `data-preview-from`, the note
  it is written in, when it is in one. `previewOf(element)` in `ui/ask.ts` reads both.
  Rows of the file list and of the search and links in a base have them. In the
  reading view it is `.internal-link` with `data-href`, `data-heading`, `data-block`.
  In the editor they have `data-preview` too; there the card needs Ctrl.
- `ui/noteLinks.ts` finds where a link leads: `targetOf(link)`, `noteAt(target, from)`,
  `openTarget(target, from, newTab)`. `ui/followLink.ts` is a click on a link outside the
  reading view, `ui/editorOfNote.ts` the open editor of a note, so that a change made
  elsewhere can be undone there. `ui/outgoing.ts` lists the links of a note and the
  names in it that could be one; `nameBlock(state, pos)` in `ui/editor/blockName.ts`
  gives the block at the cursor an `^id`.
- A `ContextMenu` closes when anything scrolls but itself: on a phone it can be longer
  than its place.
- `openAppLink(link)` and `searchFor(query)` in `ui/appLinks.ts` follow a `spacelink:`
  link and show the search, from anywhere. There are four such links:
  `spacelink:search?q=…`, `spacelink:folder?path=…`, `spacelink:graph` and `spacelink:brain`.
- `showNote(path)` of `ui/brain/BrainView.tsx` turns the neurons to a note, also when they
  are only opened after that. `ui/packs/brain.ts` fetches it: import nothing of
  `ui/brain/` that the first screen would bring along.
- `currentLayout()` and `openLayout(layout)` in `ui/layout.ts` take down what is open
  and bring it back. Opening saves first, keeps the tab of a text that could not be
  saved, leaves out files that are gone and resolves to how many those are.
- `Guard` (`Guard.tsx`) is around every view, panel, pack and dialog: one that
  throws, or whose code cannot be fetched, shows why and "Try again" in its own
  place, and the rest of the app stays. A small part (a button, a background
  component) is left out, and a dialog says so in a toast. Functions of packs are
  asked through `fromPacks`, which passes over one that throws.
- What AIs suggested is in `src/ui/waiting.ts` (the one list for the count, the toast
  and the tab) and `src/ui/suggestions.ts` (`accept`, `reject`, all of a group). Both
  are fetched only when a vault is opened whose server keeps suggestions. `accept`
  does the change or answers what has to be asked first, and then has written nothing.
  A text somebody began for a suggestion, and a reason, are kept as a form's are
  until they are sent: `acceptAll` leaves such a one alone.
- The shell's own lazy views are made with `fetched` (`lazy.tsx`), which fetches
  again after a failure; plain `lazy()` keeps a failure until the app is reloaded.
  `prefetch()` of such a view fetches it before it is shown, and it is then drawn at once, without
  a moment of nothing. What a key or a click opens belongs into `SOON` there, so that it has come
  when somebody asks. The palette, the search, the tags, the starred notes, the outline, the info
  and the vault picker are shown from `lazy.tsx` and not from their own files: a static import of
  one of them brings it back into the first download.
- The blocks drawn in the editor are `BlockKind`s (`ui/editor/blocks/types.ts`): `matches` a block
  of `blocksOf`, and `draw`s it. The frame around them has the selection, the height, the name and
  "Edit source". The kinds, keys and extensions of tables come from `ui/editor/tables/index.ts`.
- Sizes of panes are written with `setPaneSizes(widths, heights)` (`Workspace.tsx`), one number for each
  pane in the order of the list, and stored under `PANE_SIZES_KEY` and `PANE_HEIGHTS_KEY`.
- While a tab is dragged, `useTabDrag()` (`TabBar.tsx`) is what is dragged; `endTabDrag()` ends it.
  Each drop has an item in the menu of the tab and a command, both from `WAYS` in `packs/panes.ts`.
- To go to another pane call `focusPane(paneId)` (`packs/panes.ts`), which takes the focus along;
  `store.setActivePane` only marks it. `leavePane(paneId)` closes one and goes on in the next.
  `closeTabs(paneId, tabs)` closes several, with their place in "Reopen closed tab".
- "Open in new window" opens `#/open?path=…` of the app's own address, on a server vault only: two
  windows on a folder or a browser vault do not hear of each other. It is opened without `noopener`,
  because the new window gets the connection of this one with the copy of `sessionStorage`.
- `Ctrl+T` and `Ctrl+1` to `9` are given to commands only in the desktop app: a browser keeps them.
- `ui/editor/selected.ts` says how many words are selected in a pane: `setSelected(paneId, texts)`
  in the editor, `useSelected(paneId)` in the status bar. It holds no CodeMirror.

---

## UI component surface (binding)

`src/App.tsx` composes these. Signatures are fixed; add optional props only.

```ts
// src/ui/Editor.tsx
export function Editor(props: { path: NotePath; paneId: string }): JSX.Element

// src/ui/Preview.tsx
export function Preview(props: { path: NotePath; paneId: string; scrollSync?: boolean }): JSX.Element

// src/ui/GraphView.tsx
export function GraphView(props: { focusPath?: NotePath | null; local?: boolean; compact?: boolean }): JSX.Element

// src/ui/FileExplorer.tsx
export function FileExplorer(): JSX.Element

// src/ui/SearchPanel.tsx
export function SearchPanel(props: { variant?: 'sidebar' | 'tab' }): JSX.Element

// src/ui/TagPanel.tsx
export function TagPanel(): JSX.Element

// src/ui/StarredPanel.tsx
export function StarredPanel(): JSX.Element

// src/ui/BacklinksPanel.tsx
export function BacklinksPanel(props: { path: NotePath }): JSX.Element

// src/ui/OutlinePanel.tsx
export function OutlinePanel(props: { path: NotePath }): JSX.Element

// src/ui/CommandPalette.tsx
export function CommandPalette(): JSX.Element | null

// src/ui/commands.ts
export function useCommands(): Command[]

// src/ui/useHotkeys.ts
export function useHotkeys(commands: Command[]): void

// src/ui/Workspace.tsx  — renders panes, tab bars and routes each tab to Editor/Preview/GraphView/SearchPanel
export function Workspace(): JSX.Element

// src/ui/TabBar.tsx
export function TabBar(props: { pane: Pane }): JSX.Element

// src/ui/Ribbon.tsx    — the far-left icon rail. It does not scroll: in a low window the last buttons
// of the packs, by the order of `packsOfBar` (`packs/index.ts`), stand in the menu of its button "More".
export function Ribbon(props: { onOpenSettings: () => void }): JSX.Element

// src/ui/StatusBar.tsx
export function StatusBar(): JSX.Element

// src/ui/Toasts.tsx
export function Toasts(): JSX.Element

// src/ui/SettingsModal.tsx
export function SettingsModal(props: { open: boolean; onClose: () => void }): JSX.Element | null
// An import counts the notes the vault has taken. It stops when another vault is
// opened or this one is signed out, and says once how many of how many it was.

// src/ui/VaultPicker.tsx — demo vault / browser vault / open a folder / connect to a server
export function VaultPicker(props: { onReady?: () => void; onClose?: () => void; connect?: boolean }): JSX.Element

// src/ui/Icon.tsx — shared inline SVG icon set
export type IconName =
  | 'files' | 'search' | 'tag' | 'star' | 'graph' | 'settings' | 'menu'
  | 'chevron-right' | 'chevron-down' | 'close' | 'plus' | 'folder' | 'folder-open'
  | 'file' | 'edit' | 'eye' | 'columns' | 'split' | 'trash' | 'link' | 'pin'
  | 'sun' | 'moon' | 'calendar' | 'more' | 'arrow-left' | 'arrow-right' | 'check' | 'copy'
  | 'table' | 'history' | 'tasks' | 'shield' | 'base' | 'canvas' | 'bookmark' | 'board' | 'image'
  | 'microphone' | 'globe'
export function Icon(props: { name: IconName; size?: number; className?: string }): JSX.Element
```

`src/ui/Icon.tsx` is owned by the theme/design task and imported by everyone
else — do not redefine icons locally.

---

## Window event contract

Components that must talk across the tree do it with `CustomEvent`s on `window`
rather than by threading props through the workspace. Both sides are binding.

| Event | `detail` | Emitted by | Handled by |
| --- | --- | --- | --- |
| `spacelink:reveal-line` | `{ path: NotePath; line: number }` (0-based) | SearchPanel result rows, BacklinksPanel context lines | **Editor** — if its `path` matches, scroll the line into view and put the cursor on it. **Preview** — scroll to the rendered block carrying that line. |
| `spacelink:reveal-heading` | `{ path: NotePath; slug: string; line: number }` | OutlinePanel | **Editor** — scroll to `line`. **Preview** — scroll the heading whose id is `headingElementId(slug)` into view. |
| `spacelink:editor-scroll` | `{ paneId: string; ratio: number }` (0–1) | Editor, on scroll | **Preview** in the same pane, when `scrollSync` is on. |
| `spacelink:preview-scroll` | `{ path: NotePath; slug: string }` | Preview, as a heading crosses the top of the viewport | **OutlinePanel** — highlights the current heading. |
| `spacelink:open-vault-picker` | — | StatusBar, SettingsModal, commands | **App** |
| `spacelink:open-settings` | — | commands | **App** |
| `spacelink:task-form` | `TaskFormRequest` (`path` of the task to edit, none for a new one; `done(path)` once it is saved) | `askForTask` in `src/ui/useBoard.ts`: the board, commands | **packs/tasks** — opens the form, unless one is open already. |
| `spacelink:show-task` | none; `showTask(path)` keeps the path | `showTask` in `src/ui/showTask.ts`: the review | **TaskBoard**, through `whenAsked`, also when it is only fetched after that. |
| `spacelink:insert-template` | `TemplateRequest` (`{ paneId }`) | `askForTemplate`: command, slash menu | **TemplatePicker**, through `Overlays` |
| `spacelink:compose` | `ComposeRequest` (`{ mode: 'merge' \| 'extract'; path }`) | `askToCompose`: commands, menus | **NoteComposer**, through `Overlays` |
| `spacelink:slides` | `SlidesRequest` (`{ path }`) | `startSlides`: command, tab menu | **Slides**, through `Overlays` |
| `spacelink:workspaces` | — | `openWorkspaces`: command | **WorkspacesDialog**, through `Overlays` |
| `spacelink:canvas` | `CanvasRequest` (`'picture'`) | `askCanvas` in `ui/canvas/canvasEvents.ts`: command | **CanvasView** of the active pane |
| `spacelink:preview-link` | `PreviewRequest` (`{ target; from; anchor: Element }`) | `askForPreview(element)`: `Space` in the file list, a command in the editor | **packs/reading** — shows the card of the link beside `anchor`. |
| `spacelink:save-to-notes` | `SaveRequest` (`{ raw }`, the address that asks) | `askToSave`: **packs/outside**, command | **outside/SaveDialog**, through `Overlays` |
| `spacelink:website` | `WebsiteRequest` (`{ folder }`) | `askForWebsite`: folder menu, command | **publish/WebsiteDialog**, through `Overlays` |
| `spacelink:comment` | `CommentRequest` (`{ path; paneId }` for the block at the cursor there, or `{ path; card }`) | `askToComment`: tab menus, menu of a card, panel, command | **AskComment**, through `Overlays` |
| `spacelink:look` | `LookRequest` (`{ path }`) | `lookAtCss`: settings, toast | **look/LookDialog**, through `Overlays` |
| `spacelink:move-to` | `MoveRequest` (`{ path; isFolder }`) | `askWhereTo`: file menu, tab menu, command | **files/MoveDialog**, through `Overlays` |
| `spacelink:convert` | `ConvertRequest` (`{ folder }`) | `askToConvert`: folder menu, command | **files/ConvertDialog**, through `Overlays` |
| `spacelink:dialog-coming` | a promise | `dialogComing`: the commands "Save from the web" and "Rename a tag everywhere" | **Overlays** — keeps what is typed until the promise is over, and gives it to the field of the dialog that comes then |
| `spacelink:safe` | — | `takeLookOff`: **packs/outside**, for `#/safe` in a window that is open | **packs/look** — takes the look of one's own off. At the start `startedSafe()` tells it. |
| `spacelink:address` | the address as a string, `#/new?…` | the desktop app | `startAddress.ts`, which tells the one listening with `onAddress` |

From `insert-template` on, all but `spacelink:canvas` and `spacelink:address` have their
names, types and senders in `src/ui/ask.ts`.

Rules: emit with `window.dispatchEvent(new CustomEvent(name, { detail }))`;
every listener must ignore events for a different `path`/`paneId`, and must be
removed on unmount. A seam with no listener is a bug, not a placeholder.
