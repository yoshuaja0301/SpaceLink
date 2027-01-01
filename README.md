# SpaceLink

A local-first, plain-text knowledge base in the browser — in the spirit of
[Obsidian](https://obsidian.md). Your notes are ordinary Markdown files in a
folder you control; SpaceLink adds the connective tissue: `[[wiki-links]]`,
backlinks, a live graph of your vault, instant search and a command palette.

No cloud service, no telemetry. Everything runs in the tab, against a folder you
control — and when you want the same notes on several devices, you run the server
yourself and sign in to it.

## Desktop app

SpaceLink also comes as an app for Windows, macOS and Linux, with the sync
server built in: no Node, no terminal. Install it on every PC; one PC keeps the
notes and turns on **Share with other PCs**, and the others connect to it with
its address and access token — five PCs or fifty, at home or over Tailscale.
[docs/DESKTOP.md](docs/DESKTOP.md) covers installing it on each system,
connecting the PCs, firewalls, conflicts and troubleshooting, in English and in
Bahasa Indonesia, and [docs/RULES.md](docs/RULES.md) who may see and change what. The installers are built by the desktop workflow in GitHub
Actions, or from source with `npm ci && npm run desktop:build`. The app lives in
[src-tauri](src-tauri/README.md). What each version brings is in
[CHANGELOG.md](CHANGELOG.md).

**Neurons** shows your notes as a network of nerve cells with a small chip in each, which you can
turn, throw and pull with your hand. What is changed lights up in the colour of whoever changed it,
you or one of your AIs. [docs/NEURONS.md](docs/NEURONS.md) says what each light means, how to move
them, and what is never shown.

**Ask your notes** answers a question from them, and behind every sentence stands the line it
rests on. It asks an AI model you choose, on your own PC or at a company, and none before you
connect one. [docs/ASK.md](docs/ASK.md) shows how, and [docs/AI-MODELS.md](docs/AI-MODELS.md)
says what is sent and where to.

AI apps on the PC (Claude, ChatGPT with Codex, Gemini, OpenClaw, Cursor and
others) can use the notes as one shared memory, and go on where another stopped:
turn on **AI memory** in the app's settings, and see
[docs/DESKTOP.md](docs/DESKTOP.md#ai-memory). They also share a list of tasks with
you and with each other: [docs/TASKS.md](docs/TASKS.md).

## Features

**Writing**
- CodeMirror 6 Markdown editor with live syntax styling and syntax hiding as
  you type — the markers reveal themselves when the cursor enters them. Pictures,
  tables, callouts, formulas, diagrams and embedded notes are drawn where they stand:
  put the cursor in one to change its text. *Show source only* shows everything as it
  is written
- **Tables you write into**: click a cell and type. `Tab` goes to the next cell and
  makes a new row after the last. Rows and columns are added, moved, copied, sorted and
  deleted from the menu of the table, and `Alt` with the arrow keys moves them. Only the
  letters that change are written, so the lines of the text are not lined up by
  themselves: *Line up the text of the table* does that when you want it. A table in a
  list or a quote, or with uneven rows, is drawn and changed as text. What you paste from a
  spreadsheet goes into the one cell, not over several
- **Diagrams**: a code block with the language `mermaid` is drawn as a picture, in the
  editor, in the preview, on slides, in print and on a website. Fourteen kinds: flowchart,
  sequence, class, state, entity relationship, gantt, pie, mind map, timeline, git graph,
  journey, quadrant, bar and line chart, and kanban. `"[[A note]]"` in a diagram becomes a
  link under the picture; pressing the picture itself opens nothing. One of another kind,
  or a very large one, stays text and says so
- **Code in colours**, for the usual languages, with a button to copy it
- **Paste from a web page or a word processor** and it becomes Markdown, when you
  turn on "Paste as Markdown" in the settings: headings, lists, links and tables.
  `Ctrl/⌘ Z` brings back the plain words, and `Ctrl/⌘ Shift V` pastes plain from the
  start. Pictures come as links to where they are, and nothing is fetched
- **Vim keys**, when you turn them on in the settings. The app's own shortcuts come
  first, `:w` has nothing to do, because notes save themselves, and a cell of a table is
  a plain field without them
- Arabic, Hebrew and other scripts from right to left stand on the right, paragraph by
  paragraph, without a setting
- Edit / split / preview modes per tab, with synchronised scrolling in split. The
  settings say how a note opens, and where new notes and attachments go
- Select words and the status bar counts them: "12 of 340 words"
- `[[` autocomplete over note names and aliases, `#` autocomplete over tags
- `/` block menu on an empty block — heading, list, to-do, quote, callout,
  toggle, code, table, divider — so the markup is picked rather than remembered
- Formatting commands (bold, italic, code, highlight, callouts, tables, task
  checkboxes, heading cycling, line move/duplicate) on standard shortcuts
- Fold a heading and everything under it, a list or the properties, one by one or all
  at once, and collapse a callout written with a fold marker (`> [!note]-`)
- **Tasks with more than two states**: `- [/]` half done, `- [-]` dropped, `- [>]` moved,
  `- [<]` planned, `- [!]` important, `- [?]` a question, `- [*]` starred, beside `- [ ]`
  and `- [x]`. Any other sign is text and no task, which differs from Obsidian
- Drag a block by the grip in the gutter to move it — a paragraph, a list, a
  table, or a heading with its whole section — or use *Move block up/down* from
  the command palette. A block moves among its siblings, frontmatter stays put,
  and one move is one undo
- **Templates**: *Insert template* puts a note of your template folder at the
  cursor, with its properties, the title and today's date filled in. New notes and
  daily notes can start from one
- **Print a note**, or save it as a PDF: *Print current note, or save it as a PDF*
  in the command palette. Only the note is printed, on white paper.
- **Merge and split**: join a note to another, or move the selection to a note of
  its own. Links to a merged note follow it, and nothing is deleted before the text
  is safely in its new place
- *New unique note* makes a note named after the date and time, for a thought that
  has no name yet
- Move a section by dragging its heading in the outline, or with `Alt` and the arrow
  keys there. Footnotes are listed below it, and *Insert a footnote* goes to the
  text and back

**Properties**
- A page header on every note: an emoji icon, a cover image, and the
  frontmatter as editable rows — collapsed until you ask for them
- `icon:` and `cover:` are ordinary frontmatter keys, so they travel with the
  file and can be typed by hand
- Editing a value keeps the kind it was: a list stays a list, a number stays a
  number while it still reads as one
- All properties of the vault in one list below the tags, with how many notes have each. Give one
  another name in all of them at once, bases included, and take that back

**A folder as a table**
- Right-click a folder → *Open as a table*: its notes are the rows, their
  frontmatter keys are the columns, and a cell writes back to that note
- Sortable by any column, filterable across every value, and nothing is stored
  — the table is computed from the notes, so it is never out of date

**Bases: tables, lists, cards, boards and calendars**
- Right-click a folder → *New base here*: its notes by their properties, with
  filters, sorting, groups, formulas and sums. A changed cell, or a card moved on
  a board, changes the note
- A base is a small `.base` text file; `![[Library.base#Board]]` shows it in a note
- PDF, audio and video open in tabs and in notes. HTML is only offered for download
- A calendar with nothing in the month you look at says so, and takes you to the next
  day that has something
- Rename or move a note or a folder and the filters and formulas that name it follow. See
  [docs/BASES.md](docs/BASES.md#when-a-note-gets-another-name-or-folder) for what does not
- Guide, also in Bahasa Indonesia: [docs/BASES.md](docs/BASES.md)

**Canvases: notes, pictures and thoughts on one sheet**
- Cards with text, notes, files and web addresses, joined by arrows and groups, on a
  sheet without edges. By mouse, by finger or by keyboard
- An open `.canvas` file that other apps read too. What they wrote and SpaceLink does
  not know stays in it
- Two devices can work on one canvas at once; `![[Plan.canvas]]` shows it in a note
- Guide, also in Bahasa Indonesia: [docs/CANVAS.md](docs/CANVAS.md)

**Linking**
- `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[Note#^block]]` and
  `![[Note]]` transclusion
- `[words](../Folder/Note.md)` and `[[../Folder/Note]]` start at the folder of the
  note. Every kind of link follows a rename or a move, written the way it was
- Backlinks panel with source context, plus **unlinked mentions** you can
  convert into real links with one click
- **Outgoing links** of a note, and the names of other notes in it that could be links
- Rest the mouse on a link to see the note, or only the part it leads to, in a card.
  It asks no website for anything
- Renaming a note rewrites every link that pointed at it
- Clicking an unresolved link creates the note

**Seeing the whole vault**
- **Neurons**: each folder a large nerve cell, its notes the small ones at the ends of its arms,
  and a light where something was just changed, in the colour of whoever did it. Take hold of a
  folder and put it where you like. It plays what happened today when you open it. By mouse, by
  finger, by keyboard, or as a plain list. Guide, also in Bahasa Indonesia:
  [docs/NEURONS.md](docs/NEURONS.md)
- Force-directed graph view — pan, zoom, drag, pin, focus on a local
  neighbourhood at any depth, with unresolved links and tags as optional nodes
- Outline panel, note info panel (word count, reading time, link counts,
  frontmatter properties)
- Tag tree with nested tags and counts. Right-click a tag to rename it everywhere, in the text, in
  properties and in bases, and take that back
- **Canvases in the graph and in the backlinks**: which canvases a note lies on, and which card. See
  [docs/CANVAS.md](docs/CANVAS.md#which-canvases-lead-to-a-note)

**Finding things**
- Full-text search with operators: `tag:`, `path:`, `folder:`, `file:`,
  `"exact phrase"`, `-excluded`, `/regex/`, `[property]` and `[property:value]`
- **Bookmarks** for notes, headings, blocks, folders and searches, in groups you
  arrange. They are links in one ordinary note, `Bookmarks.md`
- **Search by meaning**, when you turn it on: notes that say it in other words or in another
  language stand under the ordinary results, and **Related notes** beside a note. It needs a sync
  server or the desktop app, which fetches a language model once (76 MB) and then does all of it
  without internet. No note and no search leaves your server. See
  [docs/SERVER.md](docs/SERVER.md#search-by-meaning-finding-a-note-that-uses-other-words)
- *Open a random note*, to meet an old one again
- **Ask your notes**, `Ctrl+J`: a question in your own words, and an answer in which every sentence leads
  to its line. A quote that is not in the note is not shown, and when the notes do not say, you are told so.
  Without a model it shows the passages that fit. Guides, also in Bahasa Indonesia:
  [docs/ASK.md](docs/ASK.md) and [docs/AI-MODELS.md](docs/AI-MODELS.md)
- `Ctrl+P` quick switcher with fuzzy matching, `Ctrl+Shift+P` command palette,
  `Ctrl+Shift+O` go-to-heading

**Showing it, and picking up where you were**
- *Start presentation* shows a note as slides, divided where it has a line `---`
- *Workspaces* keep which notes are open, in which panes, under a name
- **Panes beside and below each other**: at most three columns of two. Split with a
  command, or drag a tab to the right or lower edge of a pane. A reload keeps them. On a
  phone one pane is shown, with a button to the next
- **A note in a window of its own**: *Open in new window* in the menu of a tab, for notes
  on a sync server and in the desktop app. Two windows with a folder you opened in the
  browser would not hear of each other, so there it is barred and says why

**Who changed what, and undo**
- With a sync server or the desktop app, every change to a note is kept with who
  made it: you, another device, an AI app by its name, or a program outside
  SpaceLink
- *History* in the right sidebar shows the changes to the open note, *Changes*
  those to all notes, deleted ones included
- An AI can say why it made a change, and the task it was working on stands beside it
- **Undo** takes one change back and keeps what was written since, also in the
  same note; everything an AI did in a session goes back in one go
- An AI's change whose old text cannot be kept is refused. Your own saves always
  go through. Old versions stay in the notes folder for 90 days. See
  [docs/SERVER.md](docs/SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it)

**An AI that asks first**
- With *Ask me first*, an AI app changes nothing in your notes by itself: what it
  wants to change waits, and the status bar says how many changes do
- Accept a suggestion whole or in part, edit it first, or turn it down with a reason
  the AI is told. What you wrote meanwhile stays, and what you accepted can still be
  undone. See [docs/RULES.md](docs/RULES.md#ask-me-first)

**Let somebody in with less**
- Give a person, or an AI on another PC, a key of their own, and say for each
  folder whether they see it, read it or change it. An AI can also be let suggest
  changes only. Taking the key away cuts them off within seconds
- A folder they may not see is not there for them: not in the list, the search,
  the history or the graph
- AI apps on your own PC can be held to rules too, but only while they use
  SpaceLink. What is a wall and what is only a label, the commands, and a guide in
  Bahasa Indonesia: [docs/RULES.md](docs/RULES.md)

**Tasks, shared with your AI apps**
- A board of what is to do, being done and done, and of what needs you: questions
  the AI apps asked, answered on the card
- An AI app takes a task before it starts, and no other one gets it meanwhile. A
  task whose AI app went away is free again after some hours
- Each task is a note with a log in it. Checkboxes in all other notes are listed
  below the board, and what is due is told while the app is open. See
  [docs/TASKS.md](docs/TASKS.md)

**Comments, answered where they stand**
- Ask something about a paragraph, a line of a list or a card of a canvas. A person or an AI app answers
  in the same place, and a panel beside the note shows which ones wait for you
- They are ordinary text in the note, `[!comment]`, and stay out of a website you publish. Guide, also in
  Bahasa Indonesia: [docs/COMMENTS.md](docs/COMMENTS.md)

**A second look at your notes**
- **Review** lists what is worth one: dates that have passed, links to a heading or a file that is gone,
  names with a slip in them, notes that are there twice, two values for the same thing, what the last
  conversation with an AI app left open, tasks that are stuck
- It changes nothing by itself. Dismiss a finding, make a task of it, or put a link right with one
  click. What is dismissed stays so on every device, as a line in an ordinary note
- An AI app looks for contradictions when you ask it to, and what it found stands in the same list. A
  short note about each week can be written too. See [docs/TASKS.md](docs/TASKS.md#the-review)

**From outside into your notes**
- A link in a mail or another program opens a note, or brings a text to keep. Nothing a link brings is
  saved before you have seen it and pressed **Save**
- A bookmark for your browser saves the page you are reading as a note, and an installed app is in the
  share sheet of an Android phone. See [docs/LINKS.md](docs/LINKS.md)

**A folder as a website**
- **Make a website of this folder** gives you a zip with plain web pages, for a web host or a USB stick.
  SpaceLink itself sends nothing anywhere
- Before that it lists the notes your pages name and that are not published. With a guide in Bahasa
  Indonesia: [docs/PUBLISHING.md](docs/PUBLISHING.md)

**A look and keys of your own**
- Use a CSS file of the vault as the look of the app. It is asked about before it stays, it goes back by
  itself when nobody answers, and one that an AI changed is not used before you agreed to it. Where you
  decide about something, the changes of an AI say, the app always has its plain look
- Give every command the keys you like. Both are kept on this device. The names you can rely on, the way
  back when a look hides the app, and a guide in Bahasa Indonesia: [docs/OWN-LOOK.md](docs/OWN-LOOK.md)

**Recording**
- **Record sound** puts what the microphone hears into the note you are in, while you go on writing. It is
  kept on this device until the vault has the file, through a reload, a crash and a server that is away.
  With a guide in Bahasa Indonesia: [docs/RECORDING.md](docs/RECORDING.md)
- **Record the work of your AI apps**: what you ask Claude Code, Codex, Gemini and
  Antigravity, and what they answer, becomes notes by itself: [docs/AI-RECORDING.md](docs/AI-RECORDING.md)

**Your vault, your files**
- **Open a folder** — reads and writes real `.md` files on disk through the
  File System Access API (Chrome, Edge, Opera)
- **Browser vault** — persisted in IndexedDB, survives reloads, works anywhere
- **From Obsidian** — an Obsidian folder opens as it is. To put it beside notes you have, the desktop app
  copies it in, keeps the links right and reports what did not come. Guide, also in Bahasa Indonesia:
  [docs/IMPORT.md](docs/IMPORT.md)
- **Sync server** — run one machine as the host and every device you own reads
  and writes the same folder, live. Sign in with an email and password, or paste
  the server's access token. See [docs/SERVER.md](docs/SERVER.md)
- **Demo vault** — a ready-made 22-note knowledge base that doubles as the
  product tour
- **Paste or drop a file into a note** — a screenshot goes in as
  `![[Pasted image …]]`, a dropped file keeps its own name, and both land in a
  folder you choose
- **Copy, move and find files** from their menu, by the right mouse button or by holding
  a finger on them: *Make a copy*, *Move to…* with links that follow, *Search in this
  folder*, and in the desktop app *Show in file manager*
- **Convert formatting from other apps** finds old names of properties, marked text, tags
  of several words, to-dos and links with only a number as other apps write them. It shows
  every place first, changes only what you tick, and can be undone
- Export the whole vault as one JSON file — notes *and* attachments — export a
  note as Markdown, import either back

## Installing it

For the desktop app on Windows, macOS or Linux, see
[docs/DESKTOP.md](docs/DESKTOP.md). Otherwise, two ways, depending on whether
you want the older Mac application or a browser one.

### As a Mac app

```bash
open macos/SpaceLink.xcodeproj      # then ⌘R
```

...or without opening Xcode at all:

```bash
./macos/build.sh --install
open /Applications/SpaceLink.app
```

A real `SpaceLink.app`: double-click it, choose your notes folder, done. It
starts its own server and shuts it down when you quit; there is no terminal to
keep open. Needs Xcode's command line tools (`xcode-select --install`) and Node.

It was written without a Mac, so `macos/Tests/run.sh` does what it can from
anywhere: it compiles and runs the half that starts and stops the notes server,
and typechecks the AppKit half against stubs taken from Apple's documentation.
[macos/README.md](macos/README.md) sets out exactly which is which before you
build it.

### As a web app

There is no installer to download. SpaceLink is built from source in about
fifteen seconds, and then installs itself from the browser — it is a progressive
web app, so the "install" is your browser's, not a package manager's.

You need [Node.js](https://nodejs.org) 20 or newer. Nothing else.

```bash
git clone <this repository> spacelink
cd spacelink
npm install
npm start -- --vault ~/Notes
```

`npm start` builds the app and serves it, printing the address to open and the
access token your other devices will need. Open that address, and install it:

- **macOS / Windows / Linux** — Chrome or Edge, the install icon in the address
  bar, or menu → *Cast, save and share* → *Install page as app*
- **iPhone / iPad** — Safari, Share, *Add to Home Screen*
- **Android** — Chrome, menu, *Install app*

Installed, it opens in its own window, keeps working with the network down, and
remembers which vault it was on. What survives losing the network is the app
itself and any vault held on the device — the demo vault, and a browser vault in
IndexedDB. A vault that lives on a **sync server** still needs the server:
`/api/` is deliberately never cached, because a cached note could be one the
vault no longer has, and a cached response could carry an access token.

The vault folder is created if it is not there. Point it at notes you already
have and it reads every `.md` file in the folder — nothing is converted, moved
or rewritten on the way in. If you would rather prove that to yourself first,
[docs/SERVER.md](docs/SERVER.md#try-it-on-a-copy-first) walks through doing it
on a copy.

> **To install on another device**, the server needs HTTPS — browsers only
> treat a page as an app over `https://` or `http://localhost`. Over plain HTTP
> on your Wi-Fi the app still works and still syncs; it just cannot be
> installed. [docs/SERVER.md](docs/SERVER.md#reaching-it-from-anywhere) sets up
> HTTPS with Tailscale in three commands.

### Without a server

You do not need one. `npm run dev` opens the app on `http://localhost:5173`,
and from there **Open a folder** reads and writes real files on disk through
the File System Access API (Chrome, Edge, Opera). The server exists so that
*several* devices can share one folder.

## Working on it

```bash
npm install
npm run dev      # http://localhost:5173
```

```bash
npm run build    # typecheck (app, server and scripts) + bundle into dist/
npm run preview  # serve the built bundle
npm start        # build, then serve it — add -- --vault ~/Notes
npm run server -- --vault ~/Notes   # serve an existing build
npm test         # vitest — 11542 unit and component tests
npm run e2e      # drive the built app in a real browser (needs `npm run build` first)
```

### Continuous integration

`.github/workflows/ci.yml` runs the same commands on every push and pull
request, all on Linux:

- `unit`: `npm run build` (which typechecks first) with `npm test`;
- `e2e`: the end-to-end suites in Chromium;
- `rust`: `cargo fmt --check`, `cargo clippy -- -D warnings` and
  `cargo test --workspace` over the Rust server and the desktop app, a check of
  each crate on the oldest Rust it claims (`rust-version`: 1.92 for the server, the AI memory and the bases,
  1.94 for the desktop app), then a release build of `spacelink-server` and the
  black-box server suite run against it.

A fourth job, `macos`, typechecks the Swift half of the macOS wrapper, and runs
**only when asked for** from the Actions tab. That is deliberate rather than an oversight:
this repository is private, where GitHub bills a macOS runner at ten times the
Linux rate, and the rest of the wrapper — the Xcode project, the resources it
copies, the macOS versions its APIs need — is already checked by the unit suite
on Linux.

`build/ci.test.mjs` checks the workflow against the project it is meant to
check: that every `npm run` in it names a script that still exists, that the
build comes before the suites that refuse a stale `dist/`, that it installs from
the lockfile, that it asks for no write permission, that the `rust` job runs the
black-box suite against the program it just built, and that the expensive job
is still gated. Installers come from a separate workflow,
`.github/workflows/desktop.yml`, which runs only when started from the Actions
tab or when a `v*` tag is pushed; `build/desktop-workflow.test.mjs` checks it the
same way ([src-tauri/README.md](src-tauri/README.md) has the details). A
workflow is the one file nothing runs locally, so it is also the one that rots
without anybody noticing.

### End-to-end tests

`npm run e2e` starts the preview server, opens a real browser and walks 973 real
user flows in Chromium, on a desktop and on phone-sized screens (Pixel 7 and one
390 px wide), and more in Firefox and WebKit where they are installed.
They expand folders, type, format, complete wiki-links, click links and tags,
tick a task inside a transclusion, use the search operators and the command
palette, open the graph, rename a note and watch the links follow it, delete,
switch vaults, reload, and navigate by keyboard alone. Any step that fails, and
any error the page logs, fails the run. `SPACELINK_E2E_PART=2/4` runs the second of
four parts, as the four computers of the CI do.

One suite covers the folder-on-disk vault against the browser's **real**
File System Access implementation. `showDirectoryPicker()` opens a native dialog
no automation can click, so that one call is stubbed — but it hands back a
genuine `FileSystemDirectoryHandle` from the origin private file system, and
every assertion about what is on disk reads through a *fresh* handle rather than
the adapter's cache. It checks that edits land in the file, that renaming moves
it and rewrites the links inside other files, that deleting removes it, that
`.obsidian` and `node_modules` are never walked or written to, that a file
changed by another editor is picked up on reload, that switching vaults mid-edit
leaves the folder untouched, and that a dropped directory permission falls back
without losing the folder.

It also pastes a real PNG into a note and drops another one on it, then reads
both back off disk, checks the bytes, and confirms the pasted image decodes in
the preview — because until this existed the app could *show* an image a folder
already contained but never add one, which is most of what attachments are for.

It finishes by exporting that folder as JSON and importing it into a **browser
vault**, then reading the result out of IndexedDB and comparing the attachment
byte for byte. That is how "Export vault as JSON" turned out to write
`state.notes` and nothing else: a folder of notes and images came back as a
folder of notes and broken links, silently, from the one button whose purpose is
not losing anything.

Another starts a real sync server over a real folder and pairs **two
independent browser contexts** with it — a stand-in for a laptop and a phone —
then checks that an edit on one appears on the other without a reload, that
creating and deleting propagate, that a file changed on the host reaches both,
and that two devices editing the same note end up with both versions. It also
makes an **account** the only way one can be made — running `--add-account` as a
child process before the server starts — then signs a third device in with that
email and password, checks it lands on the same notes and stays signed in across
a reload, that signing out kills the session on the *server* and not merely in
the browser, and that a wrong password is refused and remembered nowhere.

A third starts the same server and plays an **AI app** beside the reader: it
changes the note they have open, they type somewhere else in it, and undoing the
AI's change has to keep what they typed. It deletes and renames notes, which come
back byte for byte, and it does all of this again on a phone-sized screen.

A fourth gives **two keys to one folder**, a person's and an AI's, each kept from a
folder. Everything the server sends either of them is searched for the words that
are only in there. Then a right is taken away while the person types, and later the
key, and what they typed has to be on their screen still, and not in the note.

A fifth has an **AI that must ask first** suggest changes to a note while the person
writes in it. One is accepted in part, one written over before it is accepted, one
turned down with a reason, which the AI then reads. A rename and a deletion wait as
well. No note may change before the person decides, and nothing they typed may be lost
when they do.

A sixth has **two AI apps want the same task**, each through a program of its
own (`spacelink-desktop mcp`). One gets it, the other is told who has it; the one
that has it asks something, the person answers on the board, and it finishes. A
task taken back from an app is not written over by it, and half an answer is still
there after a reload. Then the **review** shows what is wrong in the same notes, one finding is
dismissed and stays so on a second device, and a contradiction an AI app files is on the
screen without a reload. These two use the program that was built last in `target/`, or
the one `SPACELINK_MCP_CMD` names. Where there is none that knows suggestions or
tasks, as in the `e2e` job, they play the AI apps by requests and say so.

A seventh turns on **search by meaning**, with a tiny model that the test makes and serves
itself. The download fails, is stopped in the middle and is finished; an Indonesian note is
found with English words; somebody with a key is never told of a note in a folder they may not
see, nor how many there are; the model's address is asked for two files and for nothing else.
With an older server the app has to look as if there were no such thing.

They exist because a whole class of defect passes every unit test and still
breaks the app: a keymap CodeMirror swallows before the app sees it, a panel
that never receives a height, a dialog the browser blocks outright. Each of
those was found here, not by the unit suite.

Three go through the **bases** and the media, each on a desktop and on a phone:
that a changed cell or a moved card changes one line of one note, on both devices;
that a picture out of a formula asks its website for nothing before it is clicked;
and that sound, film and PDF play where they are embedded while no script in any of
them runs.

One looks at the **neurons** and holds their pixels against the server's own history:
a change lights one place and then the picture is the same again, to the byte; a suggestion
keeps its square over a reload; a folder that is pulled stays where it was put, and nothing is sent
or written for it; and a change in a folder somebody may not see alters not one
pixel, and not a word of the list, for them. It counts the frames as well: none in a hidden
tab, and none at rest for somebody who wants no motion.

One reads the built bundle off disk and fails if the editor, KaTeX, the graph,
the neurons or the demo reappear in the chunk the first screen has to download, or if it grows
past its stated budget — one ordinary looking import would otherwise undo the
code splitting silently. It then opens a note for editing, opens the graph, and
renders an equation, each of which has to wait for a chunk to arrive.

Two suites leave Chromium. One runs the core journey in **Firefox and WebKit**,
because the paragraph on browser support below was a claim with nothing behind
it. The other runs at **phone metrics with touch** — an iPhone 14 in WebKit, a
Pixel 7 in Chromium — which is how the narrow layout turned out to be broken:
both sidebars opened as overlays over the note, one on top of the other, so the
first thing a reader met was a panel they could not dismiss covering a note they
could not reach. Neither suite fails when its engine is absent; it says so and
moves on.

The last one pulls the network out. It checks the manifest and its icons, that a
service worker takes charge, and then — with the network genuinely off — that
the app opens from cache, the vault is there, a note opens and takes keystrokes,
and that nothing from `/api/` was ever cached, since a stale note or a cached
token would both be worse than no cache at all. This one found that the offline
promise below was false: a worker is not in charge of the page that installs it,
so on a first visit it cached precisely nothing and the app needed three visits
before it survived losing the network. It now precaches during `install`, from a
list `build/precache.mjs` writes out of the finished build.

`node e2e/desktop-quit.mjs <the built desktop app>` is not part of that run: it
types into the real desktop app and closes it at once, with one window and with
two, and looks whether the words are on the disk. It needs Linux with Xvfb.

`npm run e2e` refuses to run against a `dist/` older than the source, because
`npm run build` typechecks first: a type error leaves the *previous* bundle in
place, and every check would then quietly run against code that no longer
exists. That is worse than a failure — a fix appears not to work, and something
deliberately broken appears to pass.

Playwright needs its browsers once:

```bash
npx playwright install chromium          # every suite but 10
npx playwright install firefox webkit    # suite 10 and the iPhone in 11, optional
```

Point `PLAYWRIGHT_CHROMIUM_PATH` at a Chromium you already have to skip the
first. A container that ships one at the root of `PLAYWRIGHT_BROWSERS_PATH` is
found without being told.

## Keyboard shortcuts

These are what the commands come with. You can change them:
[docs/OWN-LOOK.md](docs/OWN-LOOK.md#your-own-keys).

| Shortcut | Action |
| --- | --- |
| `Ctrl/⌘ P` | Quick switcher |
| `Ctrl/⌘ Shift P` | Command palette |
| `Ctrl/⌘ Shift F` | Search in vault |
| `Ctrl/⌘ Shift O` | Go to heading |
| `Ctrl/⌘ N` | New note |
| `Ctrl/⌘ Shift D` | Today's daily note |
| `Ctrl/⌘ S` | Save now |
| `Ctrl/⌘ E` | Toggle edit / preview |
| `Ctrl/⌘ G` | Graph view |
| `Ctrl/⌘ Alt B` | Toggle sidebar |
| `Ctrl/⌘ B` / `Ctrl/⌘ I` | Bold / italic |
| `Ctrl/⌘ K` | Insert link |
| `Ctrl/⌘ Enter` | Toggle task checkbox |
| `Ctrl/⌘ Shift V` | Paste without formatting |
| `Tab` / `Shift Tab` in a table | Next / last cell |
| `Alt` and the arrow keys in a table | Move the row or the column |
| `Ctrl/⌘ \` | Split right |
| `Ctrl/⌘ W` | Close tab |
| `Ctrl/⌘ ,` | Settings |

## How it is put together

```
src/
  types.ts              domain vocabulary — notes, links, graph, vault, search
  state/store.ts        the single zustand store: vault, workspace, UI, autosave
  core/
    markdown/parse.ts   frontmatter, wiki-links, tags, headings, tasks (offset-exact)
    markdown/render.ts  markdown-it pipeline + wiki-links, embeds, callouts, math,
                        sanitised with DOMPurify
    graph/index.ts      link index, resolution, backlinks, tag tree, graph data
    graph/layout.ts     deterministic force-directed simulation
    search/engine.ts    query parsing, ranking, quick switcher
    search/fuzzy.ts     fuzzy matcher + highlighter
    history/            comparing two texts, taking a change back out of a third, and
                         working a suggestion into it
    canvas/             reading, changing and joining canvases
    tasks.ts            the tasks shared with AI apps: reading, sorting and changing them
    guardian/           the review: what in the notes is worth a second look
    ask/                finding the passages for a question, and looking up what an answer quotes
    brain/              where every neuron stands, its arms, and the lights for what happened
    vault/              memory / IndexedDB / File System Access / sync-server adapters
  ui/                   editor, preview, graph, explorer, panels, palette, shell
  styles/               design tokens and theme, one dark-first system
```

The app was called **SpaceFore** until it was renamed. Everything visible moved;
two storage addresses deliberately did not. The browser vault's IndexedDB
database is still named `spacefore`, because a database name is an address
rather than a brand and renaming it would point the app at an empty one while
every note stayed in the old. Settings kept in `localStorage` *did* move, and
`src/core/renamedStorage.ts` copies the old keys across on first boot, so a
reader keeps their theme, their starred notes, their pane sizes and the server
they were signed in to. On the server side, `~/.spacefore` is still read when
`~/.spacelink` does not exist, so an existing access token and accounts file
survive.

```
server/                 the sync server: one folder per account, an HTTP API,
                        a change feed, a history of every change, search by
                        meaning, and passwords hashed with scrypt
e2e/                    browser-driven suites; see "End-to-end tests" above
```

`docs/CONTRACTS.md` is the binding module surface — every module is written
against it, including the window-event contract the panels talk over.

The design principle throughout: **the core is pure and testable**, the store
owns all mutation, and the UI only reads state and dispatches actions.

## Syncing across devices

One machine holds the notes and serves the app; every other device opens its
address, signs in on the form that is there at the first visit, installs the app and
syncs against it. Edits appear on the other
devices within moments, a file changed by any other program on the host is
picked up too, and two devices editing the same note at once keep both versions
rather than one silently winning.

```bash
npm run build
npm run server -- --vault ~/Notes --host 0.0.0.0
```

There are two ways in. Make yourself an account on the host —

```bash
npm run server -- --vault ~/Notes --add-account you@example.com
```

— and then sign in with that email and password on the Mac, the PC and the
phone: the same account reaches the same notes everywhere, and each device gets
its own session that can be ended without changing the password. Accounts are
made with that command and nowhere else; the server has no sign-up page, so
there is no sign-up page to attack.

Or paste the access token the server prints, which is what a single machine
needs and what the macOS app pairs itself with. The token may do everything. For
another person, or an AI on another machine, make a key instead, with rules for
what it opens: [docs/RULES.md](docs/RULES.md).

It binds to loopback unless you ask otherwise, and `docs/SERVER.md` covers
reaching it from outside your network (Tailscale or a Cloudflare tunnel — not a
forwarded router port), keeping it running on a Mac, and what each credential
does and does not protect.

Opening a vault is one request rather than one per note, so a folder of five
thousand notes appears in a few seconds rather than queueing behind the
browser's connection limit, and the splash counts them as they land.

The vault stays an ordinary folder of Markdown files. Time Machine, git and any
other backup you already have keep working.

## Browser support

Chrome / Edge / Opera get the full experience including opening a real folder.
Firefox and Safari lack the File System Access API, so the folder option is
disabled there — the browser vault, the demo vault and the sync server work
everywhere.

Installing it as an app needs `https://` or `http://localhost`, which is a
browser rule rather than one of ours. Over plain HTTP on a local network the app
runs and syncs normally but stays a page.

All three engines are exercised by the suites above: the core journey — loading,
the quick switcher, typing, preview, mathematics, search and the graph — runs in
Chromium, Gecko and WebKit, and the phone layout runs at real device metrics
with touch on an iPhone 14 (WebKit) and a Pixel 7 (Chromium).

Two caveats worth stating plainly. Playwright's WebKit is the engine behind
Safari, not Safari itself, so it will not catch everything Safari does — it does
catch the class of thing that actually differs between engines. And the older
app in `macos/` is compiled on a Mac by GitHub Actions, but nobody has used it on one;
what has and has not been checked is set out in [macos/README.md](macos/README.md).

## Licence

MIT.
