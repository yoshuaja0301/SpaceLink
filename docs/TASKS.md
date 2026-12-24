# Tasks shared with your AI apps

You and the AI apps on your PC can share one list of tasks. You write down what
has to be done; an AI app takes a task, works on it, asks you when it cannot
decide, and writes what came of it. Another AI app sees that the task is taken
and leaves it alone.

A task is an ordinary note. There is nothing else to back up or to sync, and a
PC without SpaceLink can still read all of it.

The first part of this page is for whoever uses it, [also in Bahasa
Indonesia](#panduan-singkat-bahasa-indonesia). [How a task is
written](#how-a-task-is-written) is for those who edit the notes by hand or
write a program for them.

---

## Using the board

Open it with **Tasks** in the ribbon, or *Open tasks* in the command palette
(`Ctrl+Shift+P`, `Cmd+Shift+P` on a Mac). The number on the button is how many
tasks need you: those that wait for you, and yours that are overdue.

| Column | What is in it |
|---|---|
| **Needs you** | Questions an AI app has asked, and tasks that are for you |
| **To do** | Free to take. Those that wait for another task come last |
| **Doing** | Taken, by an AI app or by you. Also those whose time is over |
| **Done** | Finished and cancelled in the last 14 days; *Show older* for the rest |

On a phone the four are tabs above one list.

**A new task**: **New task**, or `N` on the board. Only the title is needed. Write
in the description what somebody has to know who was not there: an AI app starts
with nothing but this note, and with the notes it links to. *For* says who should
do it: an AI app, you, or anyone.

**Let an AI app do it**: ask it, for example "Do the next task in SpaceLink", or
"Do the task about the website". It has to be
[connected to SpaceLink](DESKTOP.md#ai-memory). **SpaceLink does not start an AI
app by itself**: a task waits until you ask one.

**When it has a question** the task goes to **Needs you**, with the question on
the card. Type your answer and click **Send answer**. The task is then free
again, and the answer is in its log: ask an AI app to go on with it. It need not
be the one that asked.

**When it is done** the task goes to **Done**. Click its title: what came of it is
in the *Log* at the end of the note.

**The menu of a card** (`⋯`) also has:

| | |
|---|---|
| *Take it* | You do it yourself. AI apps then leave it alone until you finish it or hand it back |
| *Mark as done…* | Finish it, and say what the result is if you like |
| *Hand back* | You had taken it, and somebody else may have it now |
| *Take back from Claude Code* | Ends what an AI app holds. It is told so the next time it reports, and what it reports after that is not saved in the task |
| *Reopen* | A finished or cancelled task is to be done after all |
| *Edit…*, *Cancel task*, *Delete…* | A cancelled task keeps its note; a deleted one can be brought back from the [history](SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it) |

**No AI app can keep you out**: whatever it holds, you can take, change, finish or
cancel. What you have typed but not sent stays, also when the task changes
meanwhile or you reload the page.

**Checkboxes in notes**, below the columns, lists the open `- [ ]` lines of all
your other notes. Tick one there, or make a task of it with *Make a task*.

By keyboard: Tab goes to the board, the arrow keys move between cards and
columns, Enter opens the note, `N` makes a task, `D` marks one as done, `A` goes
to the answer, `.` opens the menu, and Escape leaves a field.

### Due dates and reminders

A task can have a due date, with or without a time. So can a checkbox in any
note: write `(due 2026-12-30)` in its line. The spellings of the Obsidian plugins
*Tasks* (a calendar sign and the date) and *Dataview* (`[due:: 2026-12-30]`) are
read too.

SpaceLink reminds you of tasks that are for you or for anyone, and of
checkboxes: once a day of what is overdue, and at the time something is due. Each
of them is told once on each device. Tasks meant for an AI app do not remind you.

*Settings → Tasks and review* turns this off, or adds the notifications of your
system. **Nothing is shown while SpaceLink is closed.**

### What to know first

- **An AI app needs to be allowed to write in the memory folder**, which it is
  unless you changed that, in the settings of the AI memory or in its
  [rules](RULES.md). Tasks are in `Memory/Tasks`. One that may only read them sees
  the tasks and cannot take any; it is told so, and nothing changes. The same goes for one
  that has to [ask first](RULES.md#ask-me-first) there: a promise that waits for you would keep
  no other AI app away. It can suggest a new task, which is on the board once you accept it.
- **An AI app holds a task for four hours**, or for as long as it asked, up to
  three days. Every report starts the time anew. When the time is over, another
  one may take the task, so one that crashed does not keep it for good.
- **Every AI app and every person that may see the memory folder reads all tasks**
  there, whoever they are for. Do not write passwords in them.
- **Two AI apps never get the same task**, as long as both reach the notes through
  the same SpaceLink. [Where that ends](#where-the-promise-ends).
- An AI app that opens the notes folder itself, without SpaceLink, can change
  tasks as it likes. That is in the history, as *Outside SpaceLink*.

---

## Panduan singkat (Bahasa Indonesia)

Anda dan aplikasi AI di PC bisa berbagi satu daftar tugas. Anda menulis apa yang
harus dikerjakan. Satu AI mengambil sebuah tugas, mengerjakannya, bertanya jika
ada yang harus Anda putuskan, lalu menulis hasilnya. AI lain melihat bahwa tugas
itu sudah diambil dan tidak mengerjakannya lagi.

Setiap tugas adalah satu catatan Markdown biasa di folder `Memory/Tasks`, jadi
ikut tersinkron dan ikut dicadangkan.

### Memakai papan tugas

Buka lewat tombol **Tasks** di deretan ikon kiri, atau *Open tasks* di daftar
perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`). Angka di tombol itu adalah jumlah
tugas yang menunggu Anda.

- **Needs you:** pertanyaan dari AI, dan tugas yang memang untuk Anda.
- **To do:** belum diambil siapa pun.
- **Doing:** sedang dikerjakan, oleh AI atau oleh Anda.
- **Done:** selesai atau dibatalkan dalam 14 hari terakhir.

Di HP, keempatnya menjadi tab di atas satu daftar.

1. **Membuat tugas:** klik **New task** (atau tekan `N` di papan). Cukup isi
   judulnya. Di *Description*, tulis semua yang perlu diketahui, karena AI hanya
   membaca catatan ini dan catatan yang ditautkan di dalamnya. Di *For*, pilih siapa
   yang mengerjakan: AI tertentu, Anda sendiri, atau siapa saja.
2. **Menyuruh AI mengerjakan:** di aplikasi AI yang sudah
   [tersambung](DESKTOP.md#memori-ai), katakan "Kerjakan tugas berikutnya di
   SpaceLink". **SpaceLink tidak menjalankan AI sendiri**; tugas menunggu sampai
   Anda memintanya.
3. **Menjawab pertanyaan:** tugasnya pindah ke **Needs you** beserta
   pertanyaannya. Tulis jawaban, klik **Send answer**, lalu minta AI melanjutkan.
   AI yang melanjutkan boleh berbeda dari yang bertanya.
4. **Melihat hasil:** tugas yang selesai ada di **Done**. Klik judulnya; hasilnya
   ada di bagian *Log* di akhir catatan.

Menu di tiap kartu (`⋯`) berisi pilihan lain, misalnya *Take it* (Anda kerjakan
sendiri), *Take back from …* (mengambil kembali dari AI), *Mark as done…*,
*Reopen*, dan *Cancel task*. Anda selalu boleh mengubah tugas apa pun, juga yang
sedang dipegang AI.

Di bawah papan ada daftar *Checkboxes in notes*: semua `- [ ]` yang belum
dicentang di catatan lain. Untuk memberi tenggat, tulis `(due 2026-12-30)` di
baris itu.

### Yang perlu diketahui

- AI memegang sebuah tugas selama 4 jam, atau lebih lama jika diminta (paling lama
  3 hari). Setiap laporan memulai lagi waktunya. Setelah habis, AI lain boleh
  mengambilnya.
- Satu tugas tidak pernah dipegang dua AI, selama semuanya memakai SpaceLink yang
  sama. Jika folder catatan disalin antar-PC oleh program lain (OneDrive,
  Syncthing, Dropbox) dan tiap PC menjalankan SpaceLink sendiri, dua AI **bisa**
  mengambil tugas yang sama. Karena itu, biarkan satu PC menyimpan catatan dan PC
  lain menyambung ke PC itu.
- Semua AI dan orang yang boleh melihat folder `Memory` bisa membaca semua tugas.
  Jangan tulis kata sandi di sana.
- AI yang hanya boleh membaca folder `Memory`, atau yang harus minta persetujuan dulu
  di sana (*Ask me first*), tidak bisa mengambil tugas. Ia akan mengatakannya, dan
  tidak ada yang berubah. Atur di
  [aturannya](RULES.md#mengatur-aplikasi-ai-di-pc-ini).
- Pengingat hanya muncul selama SpaceLink terbuka. Pengaturannya di *Settings →
  Tasks and review*.

---

## What an AI app does

It has four tools ([DESKTOP.md](DESKTOP.md#what-it-can-do)), and the same as
[commands](DESKTOP.md#without-mcp).

| Tool | What it does |
|---|---|
| `tasks` | Lists what is open, taken, waiting or done, or the open checkboxes |
| `create_task` | Leaves a task, for an AI app, for you or for anyone |
| `claim_task` | Takes one, or without a name the next that is free. Gives the text of the note and the id of the claim |
| `update_task` | Reports progress or a result, asks you something, or hands the task back |

An AI app cannot take a task that somebody else holds, that is for somebody else,
that waits for another task or for your answer, or that is finished. It is told
why. It cannot finish one whose parts are open, and it can cancel only what it
made itself. To the log of a task it does not hold it may add a remark.

Where it may only suggest changes, `claim_task` and `update_task` are refused before
anything is sent, and `create_task` answers that the task is not made before you approve it.

It cannot get round this with the tools for notes: `edit_note` and `write_note`
change the text of a task, and refuse to change its properties.

### Where the promise ends

Taking a task is one save that the server makes only when nobody has changed the
note since it was read. Of any number of AI apps, on any number of PCs, exactly
one gets it. That holds for **everyone who goes through the same SpaceLink
server**, so it does not hold where there are two:

- **A folder copied between PCs by another program** (OneDrive, Syncthing,
  Dropbox, iCloud), with SpaceLink on each of them. The other program carries a
  claim over after a while, and until then two AI apps can both have the task. Let
  one PC keep the notes and the others
  [connect to it](DESKTOP.md#connecting-five-or-more-pcs).
- **Two servers on one folder.** [Do not do that](SERVER.md#what-to-know-about-it)
  for any reason.
- **A program that writes the files itself.** The holder is not told before its
  next report.

With SpaceLink closed on the PC that keeps the notes it holds as well: the AI apps
there then open the notes one at a time.

`mcp/spacelink-mcp.mjs`, the small server for a SpaceLink started by hand, has no
tasks. For shared tasks, use the memory built into the SpaceLink desktop app.

---

## How a task is written

`Memory/Tasks/Move the website to the new server.md`:

```markdown
---
type: task
status: doing
owner: Claude
project: Website
priority: high
due: 2026-12-30
needs:
  - "[[Buy the domain]]"
part_of: "[[Website launch]]"
created: 2026-12-23
by: ChatGPT Codex
claimed_by: Claude Code
claimed_until: 2026-12-23T18:05:00Z
claim: c3fa21b9e
---
# Move the website to the new server

Keep the old one running for a week.

- [x] Copy the files
- [ ] Change the DNS

## Log

- 2026-12-23 14:05 (Claude Code): Claimed.
- 2026-12-23 14:40 (Claude Code): Files copied, 1.2 GB.
```

A task is **any note with `type: task`**, in whatever folder. Only new ones go to
`Tasks` in the memory folder. Three kinds of notes never are one: the copy a
conflict left (`… (conflict 2026-…).md`), what lies in a folder `Templates` at the
top, and anything in a folder whose name begins with a dot.

### Properties

Only `type` is needed. What is missing, or cannot be read, counts as the last
column says and is left as it is.

| Key | Value | Otherwise |
|---|---|---|
| `type` | `task` | not a task |
| `status` | `todo`, `doing`, `waiting`, `done`, `cancelled` | `todo` |
| `owner` | who it is meant for: the name of an AI app, or `user` for you | anyone |
| `project` | text, or the name of a note | none |
| `priority` | `high`, `normal`, `low` | `normal` |
| `due` | `2026-12-30`, or `2026-12-30T14:00`, in local time | none |
| `needs` | a list of `"[[Note]]"`, at most 20: tasks to be done first | nothing |
| `part_of` | `"[[Note]]"`: the task this is a part of | none |
| `created` | `2026-12-23` | not known |
| `by` | who made it | not known |
| `claimed_by` | who does it, or did it | you, while the status is `doing` |
| `claimed_until` | when the claim ends, in UTC: `2026-12-23T18:05:00Z` | the claim is over |
| `claim` | the id of the claim: `c` and eight digits of `0`–`9`, `a`–`f` | the person holds it |

- **`owner`** fits an AI app when its words stand next to each other in the name of
  that app, whatever their case: `Claude` is also `Claude Code`, and `Codex` is
  `ChatGPT Codex`. `me`, `human` and `the user` mean the same as `user`; `anyone`,
  `any AI`, `none` and the like mean the same as no owner.
- **`claim` and `claimed_until` count only while the status is `doing`.** Changing
  the status by hand is enough to take a task from an AI app; what is left of the
  claim is ignored, and goes at the next change. A task that is `doing` without a
  `claim` is done by a person, and that does not end by time.
- **A date without a time** passes when that day is over.
- **`needs`**: a task waits until each of them is `done`. One that was cancelled
  still stands in the way. A link that leads nowhere, or to a note that is no task,
  does not.
- **`part_of`**: a task cannot be marked as done while a part of it is neither done
  nor cancelled. Small steps need no notes of their own: `- [ ]` lines in the task
  will do.
- Tasks that wait for each other in a ring are refused by the board and the tools.
  Made by hand, they all count as waiting.
- Renaming a note in the app changes `needs` and `part_of` in the tasks that name
  it, when the links are in quotes, as they are above.

Other properties, comments between them and text of your own stay as they are. A
property SpaceLink cannot change without losing something is not changed, and you
are told.

The **title** is the first `# ` heading, or the name of the file without one. A
file name is cut at 80 characters, and a second task of the same name gets ` 2`.

### The log

The last `## Log` section of the note. Each entry is one line, in the local time of
whoever wrote it:

```
- 2026-12-23 14:40 (Claude Code): Files copied, 1.2 GB.
```

Further lines of it are indented by two spaces. A question begins with `Question:`,
its answer with `Answer:`. A task that is `waiting` shows its last question that no
answer follows. The section is made when it is not there.

### Statuses

| From | To | Who |
|---|---|---|
| `todo` | `doing` | an AI app with `claim_task`, or you with *Take it* |
| `doing`, time over | `doing` | another AI app, with `claim_task`. The log says whose claim ended |
| `doing` | `done`, `waiting`, `todo` | whoever holds it |
| `waiting` | `todo` | you, with your answer |
| any that is open | `cancelled` | you, or the AI app that made it when nobody else holds it |
| any | any | you, on the board or in the text |

An AI app counts the time by the clock of the PC that keeps the notes, so it does
not matter when its own is wrong.

### Limits

| | |
|---|---|
| Title | 200 characters |
| Description, or one report | 8,000 characters. Put more in a note and link it |
| `needs` | 20 |
| Time of a claim | 1 to 72 hours; 4 when nothing is said |
| Following `needs` and `part_of` | 50 tasks, one after the other |

### Older versions

- **An older app** shows tasks as the notes they are. Changing the properties of a
  task there while an AI app takes it can leave a conflict copy, as with any note;
  that copy is not a second task.
- **An older server** is no hindrance: nothing about tasks is in the server.
- **An AI app connected through an older SpaceLink** has none of the tools for
  tasks. It can change task notes like any others, claims included. Whoever held the
  task is told so at its next report.
