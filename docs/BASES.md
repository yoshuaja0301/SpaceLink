# Bases: your notes as tables, boards and calendars

A base shows notes side by side: as a table, a list, cards, a board or a
calendar. What it shows are the *properties* at the top of your notes, such as
`status`, `price` or `finish`. Change a value in the base and it is changed in the
note; change it in the note and the base follows.

A base is a small file whose name ends in `.base`. It says which notes to show and
how, and holds none of them. Delete a base and your notes stay as they are.

The first part of this page is for whoever uses it, [also in Bahasa
Indonesia](#panduan-singkat-bahasa-indonesia). [The reference](#reference) has all
filters, formulas and limits, and what is different from other programs.
[PDF, audio and video](#pdf-audio-video-and-other-files) are at the end.

---

## Using a base

### Make one

Three ways:

- Right-click a folder in the file list and choose *New base here*. It shows the
  notes of that folder and of the folders in it.
- Choose *New base* in the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P` on a
  Mac). It shows all your notes.
- Right-click a folder, choose *Open as a table*, then **Save as a base**. It
  starts with the columns you see there.

The file is called `Untitled.base`, or for the third way the name of the folder.
Right-click it in the file list to give it another name.

A new base has one column, the name. Click **Properties** and tick what you want
to see. Drag the ticked ones to put them in another order.

Your notes need properties for this. They look like this, at the very top of the
note, and the header above every note lets you fill them in without typing the
signs:

```yaml
---
status: Reading
price: 12.5
read: false
finish: 2026-12-30
author: "[[Frank Herbert]]"
genres: [science fiction, classic]
---
```

Write dates as `2026-12-30`. A date written as `30/12/2026` is only a text here.

### The buttons above it

| | |
|---|---|
| The name of the view | Other views of the same base, *Add view*, and **Edit as text** |
| **4 files** | How many are shown. *Limit results*, **Copy as a table** (for a note), **Save as CSV** (for a spreadsheet) |
| **Sort** | Puts them in order, *Ascending* or *Descending*, by one property or by several |
| **Group** | Puts notes with the same value together |
| **Filter** | Which notes are shown at all |
| **Properties** | Which columns there are, their order and names, and formulas |
| **Search** | Finds a word in what is shown. It is not saved |
| **New** | A new note that fits this view |

A dot on **Sort**, **Group** or **Filter** says that it is in use. On a phone, or
in a narrow pane, **Sort**, **Group**, **Properties** and the number of files are
together under **Display**.

**New** fills in what the view asks for. In a view with the filters *status is
open*, *has tag idea* and *is in folder Ideas*, the new note gets that status and
that tag and is made in that folder. Some filters cannot be filled in, such as
*price > 3*. Then SpaceLink says `"Untitled" was created, but this view does not
show it.`

### The five views

One base can have many views of the same notes. Click the name of the view, and
under *Add view* choose:

- **Table.** Click the head of a column to sort by it, again to turn the order
  around, and once more to stop. Drag the edge of a head to make the column wider.
  The last row counts: click under a column and choose *Sum*, *Average* or another
  [summary](#summaries).
- **List.** One line for each note: the first property, then the others after
  commas. Empty ones are left out.
- **Cards.** Under **Card settings**, *Picture* chooses the property that holds a
  picture: a link such as `"[[dune.png]]"`, an address on the web, or a colour such
  as `"#336699"`. *Fit*, *Shape* and *Size* are there too. A picture from the web is
  fetched by your browser each time, so that website can see it. One whose address
  a formula made is [fetched only after a click](#pictures-from-the-web).
- **Board.** Choose the property that makes the columns, for example `status`. Each
  value is a column. Drag a card to another column and its property is changed; on
  a phone hold it first, or use *Move to …* in the menu of the card (`⋯`). The menu
  of a column moves or hides it, and **Add column** makes one for a value that no
  note has yet.
- **Calendar.** Choose the property that holds the date. With the gear you can also
  choose an *End*, and a note then covers several days, and whether the week starts
  on Monday or Sunday. Drag a note to another day to change its date. Double-click
  an empty day to make a note on it. **1 file has no date** opens the list of those
  that are missing from the calendar.

Cards on a board stand in the order of **Sort**. You cannot put them in an order of
your own by hand.

### Change a value

In a table, click a cell and type. Enter keeps it, Escape gives up. A second click
on the cell changes what is already there. In a list of values put commas between
them. A box is ticked with one click.

`Ctrl+Z` (`Cmd+Z`) takes your last change back, in every view: also a card you moved
on the board, or a note you moved to another day. Click in the view first if the keys
are somewhere else. It does not take back a new name of a note, or a move to another
folder.

Click a name to open the note. To give the note another name, click beside the
name and type the new one. Typing in the column *Folder* moves the note.

Some cells cannot be changed: formulas, and what comes from the file, such as its
size. SpaceLink says so when you try.

### Filters

Click **Filter**. There are two parts: *All views* counts for the whole base, *This
view* only for the one you see. Click **Add filter**, then choose a property, a
comparison and a value: *status* – *is* – `Done`, or *price* – *>* – `10`.

Above the filters you choose whether *All of these are true*, *Any of these is
true* or *None of these is true*. **Add group** makes a part with a choice of its
own.

For a date you can write `2026-12-31`, but also `today()` or `today() + "7d"`,
which is a week from now. Such a filter is right again every day.

### Formulas

A formula is a column that works something out. Click **Properties**, then **Add
formula**, and give it a name. While you type, SpaceLink shows the result for the
first note. Some to start with:

- `price * 1.2` adds twenty percent.
- `if(read, "Read", "To read")` turns a box into words.
- `(finish - today()).days` counts the days that are left.

[More examples](#formulas-1), each with its result, are in the reference.

### A base inside a note

Write this on a line of its own in a note:

```
![[Library.base#Board]]
```

The base is drawn there when you read the note. After the `#` stands the name of the
view; without it you get the first one. What you change in it is changed in the base
and in the notes. While you edit the note, you see the line and not the base.

### More than one device

- **A changed value** is on your other devices within a second or two, as long as
  they are connected.
- **Two people change different properties of the same note** at the same time: both
  changes stay. If it is the same property, one of the two values stays, without a
  message.
- **Two people change the base itself** at the same moment, or one of them while
  offline, for example both add a column: nothing is merged. One version stays, and
  the other is kept beside it, as `Library (conflict 2026-12-23 21-44-04 abf6).base`.
  SpaceLink says so on the device it happened to. Look at both, and delete the one
  you do not want.
- **One after the other** is no problem. The second one gets the change of the first.
- Which view you have open and what you search for are only on your own screen.

With a sync server or the desktop app a base has a
[history](SERVER.md#history-what-was-changed-by-whom-and-how-to-undo-it) like a note:
right-click it and choose *Show history*.

If you [may only read](RULES.md) the notes, you can still sort, filter and group.
`Shown only to you.` then stands above the base, and nothing is saved.

---

## Panduan singkat (Bahasa Indonesia)

Base menampilkan catatan Anda sebagai tabel, daftar, kartu, papan, atau kalender.
Isinya diambil dari *properti* di bagian atas catatan, misalnya `status`, `price`,
atau `finish`. Nilai yang Anda ubah di base ikut berubah di catatannya, dan
sebaliknya.

Base adalah file kecil berakhiran `.base`. File itu hanya menyimpan catatan mana
yang ditampilkan dan bagaimana caranya. Jika base dihapus, catatan Anda tetap ada.

### Membuat base

- Klik kanan sebuah folder, lalu pilih *New base here*. Isinya catatan di folder itu
  dan di folder di dalamnya.
- Atau pilih *New base* di daftar perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`).
  Isinya semua catatan.
- Atau klik kanan folder, pilih *Open as a table*, lalu **Save as a base**.

Klik **Properties** dan centang kolom yang ingin Anda lihat. Tulis tanggal sebagai
`2026-12-30`. Tanggal seperti `30/12/2026` dianggap teks biasa.

### Tombol di atas base

| | |
|---|---|
| Nama tampilan | Pindah ke tampilan lain, atau tambah lewat *Add view* |
| **4 files** | Jumlah yang tampil, batas jumlah, **Copy as a table**, **Save as CSV** |
| **Sort** | Mengurutkan |
| **Group** | Mengelompokkan catatan yang nilainya sama |
| **Filter** | Memilih catatan mana yang tampil |
| **Properties** | Memilih kolom, urutannya, dan rumus |
| **Search** | Mencari kata di dalam yang tampil. Tidak disimpan |
| **New** | Membuat catatan baru yang cocok dengan tampilan ini |

Di ponsel, **Sort**, **Group**, dan **Properties** ada di dalam **Display**.

### Lima tampilan

- **Table**: tabel. Klik judul kolom untuk mengurutkan. Klik baris paling bawah untuk
  menghitung, misalnya *Sum* (jumlah) atau *Average* (rata-rata).
- **List**: daftar, satu baris untuk setiap catatan.
- **Cards**: kartu, bisa dengan gambar. Pilih gambarnya di **Card settings**.
- **Board**: papan. Pilih properti untuk kolomnya, misalnya `status`. Geser kartu ke
  kolom lain untuk mengubah nilainya. Di ponsel, tahan kartunya dulu.
- **Calendar**: kalender. Pilih properti yang berisi tanggal. Geser catatan ke hari
  lain untuk mengubah tanggalnya. Klik dua kali pada hari kosong untuk membuat
  catatan.

### Mengubah nilai

Di tabel, klik sel lalu ketik. Enter menyimpan, Escape membatalkan. `Ctrl+Z` (`Cmd+Z`)
mengembalikan perubahan terakhir di semua tampilan, juga kartu yang dipindahkan di
papan dan catatan yang dipindahkan ke hari lain di kalender.

### Rumus

Klik **Properties**, lalu **Add formula**. Contoh:

- `price * 1.2` menambah dua puluh persen.
- `if(read, "Sudah", "Belum")` mengubah centang menjadi kata.
- `(finish - today()).days` menghitung sisa hari.

### Base di dalam catatan

Tulis `![[Library.base#Board]]` pada baris tersendiri. Setelah `#` adalah nama
tampilannya. Base terlihat saat catatan dibaca, bukan saat diedit.

### Kalau catatan berganti nama atau folder

Ganti nama atau pindahkan catatan atau folder di SpaceLink, dan filter serta rumus
yang menyebutnya ikut berubah: `link("...")`, `file("...")`, `image("...")`,
`file.hasLink("...")`, dan `file.inFolder("...")`. Yang tidak ikut: folder yang
dibandingkan sebagai teks, seperti `file.folder == "Books"`, dan berkas yang diganti
namanya di luar SpaceLink.

### Jika dua perangkat dipakai bersamaan

Nilai yang diubah di satu perangkat muncul di perangkat lain dalam satu atau dua
detik. Jika dua orang mengubah *base yang sama* pada saat yang sama, tidak ada yang
digabung: satu versi tetap, dan versi lainnya disimpan di sebelahnya dengan kata
`conflict` di namanya. Periksa keduanya, lalu hapus yang tidak dipakai.

### Gambar dari internet

Gambar dari internet yang alamatnya dibuat oleh rumus tidak langsung diambil, karena
alamat itu bisa memuat isi catatan Anda. Di tempatnya ada tombol yang menyebut nama
situsnya, misalnya `Picture from example.com. Show`. Satu klik menampilkan semua gambar
seperti itu di base tersebut, juga yang dari situs lain, sampai aplikasi ditutup atau
rumusnya berubah.

### Aplikasi AI

Aplikasi AI yang terhubung ke SpaceLink bisa membaca base sebagai tabel, tetapi hanya
catatan yang boleh ia baca. Ada dua hal yang bisa berbeda dari tabel Anda: urutan teks
(browser Anda mengikuti aturan bahasa Anda, tabel untuk AI memakai satu urutan untuk
semua bahasa) dan zona waktu (`today()` mengikuti jam di PC tempat aplikasi AI berjalan).
Pencarian yang Anda simpan hanya ditemukan jika ada di catatan `Bookmarks.md`.

### PDF, suara, dan video

PDF, gambar, suara, dan video bisa dibuka di tab, atau ditampilkan di catatan dengan
`![[Laporan.pdf]]`. File HTML tidak ditampilkan karena alasan keamanan. Anda tetap
bisa mengunduhnya dengan tombol **Download**.

---

## Reference

### The file

A base is [YAML](https://yaml.org), and **Edit as text** shows it. This one has a
filter, two formulas, a summary of its own and two views:

```yaml
filters:
  and:
    - file.inFolder("Books")
    - file.ext == "md"
formulas:
  per page: (price / pages).toFixed(3)
  days left: (finish - today()).days
properties:
  price:
    displayName: Price in euros
summaries:
  Half: values.sum() / 2
views:
  - type: table
    name: To read
    filters: status != "Done"
    order: [file.name, price, formula.per page, formula.days left]
    sort:
      - property: finish
        direction: ASC
    limit: 50
    summaries:
      price: Half
  - type: kanban
    name: Board
    order: [file.name, author]
    groupBy:
      property: status
      direction: ASC
```

`type` is `table`, `list`, `cards`, `kanban` (the board) or `spacelink-calendar`.
SpaceLink writes only what you change. The rest of the file, with comments and with
keys it does not know, stays. If the text cannot be read, SpaceLink says in which
line, changes nothing, and offers **Edit as text**.

### Filters as text

Every filter is a small formula that says yes or no. *Edit as text* in the filter
window shows it and takes anything the list has no words for.

| Filter | Shows |
|---|---|
| `status == "Done"` | Notes with exactly this status, capitals included |
| `status != "Done"` | All others, also those without a status |
| `price > 10` | More than ten |
| `finish < today() + "7d"` | The date is less than a week away, or in the past |
| `file.hasTag("book")` | The tag `book`, and tags in it such as `book/novel` |
| `file.inFolder("Books")` | The folder `Books`, and folders in it |
| `file.hasLink("Frank Herbert")` | Notes that link to that note |
| `file.hasProperty("price")` | Notes that have the property |
| `genres.contains("classic")` | One of the values in a list |
| `file.ext == "md"` | Notes only. Without it, pictures and other files are shown too |

`&&` between two filters means *and*, a double `|` means *or*, `!` before one means
*not*. To compare, write `==`. For a single `=` you are told `Use "==" to compare two
values.`

### Formulas

A property is written by its name: `price`. If the name has a space in it, write
`note["Due date"]`. Another formula is `formula.per page` or, inside a formula,
`formula["per page"]`.

The results are for a note `Books/Dune.md` with `status: Reading`, `price: 12.5`,
`pages: 412`, `read: false`, `start: 2026-12-10`, `finish: 2026-12-30`,
`Due date: 2026-12-28`, `scores: [4, 5, 3]`, `genres: [science fiction, classic]`,
`author: "[[Frank Herbert]]"`, on 23 December 2026.

<!-- formulas:start -->
| Formula | Result |
|---|---|
| `price * 1.2` | 15 |
| `(price / pages).toFixed(3)` | 0.030 |
| `"Rp " + (price * 1000)` | Rp 12500 |
| `if(price > 10, "expensive", "cheap")` | expensive |
| `finish - start` | 20 days |
| `(finish - today()).days` | 7 |
| `today() + "7d"` | 2026-12-30 |
| `today() - "1 month"` | 2026-11-23 |
| `finish.format("D MMMM YYYY")` | 30 December 2026 |
| `finish.format("dddd")` | Wednesday |
| `finish.relative()` | in 7 days |
| `finish.year` | 2026 |
| `note["Due date"].format("DD/MM/YYYY")` | 28/12/2026 |
| `genres.length` | 2 |
| `genres.join(" / ")` | science fiction / classic |
| `genres.map(value.title())` | Science Fiction, Classic |
| `scores.filter(value > 3)` | 4, 5 |
| `scores.mean()` | 4 |
| `scores.reduce(acc + value, 0)` | 12 |
| `status.lower()` | reading |
| `status.startsWith("Re")` | true |
| `price.round()` | 13 |
| `max(1, 5, 3)` | 5 |
| `author.asFile().path` | People/Frank Herbert.md |
| `file.basename` | Dune |
| `file.folder` | Books |
| `file.links.length` | 1 |
<!-- formulas:end -->

What there is:

- **On their own:** `today()`, `now()`, `date()`, `duration()`, `number()`, `if()`,
  `min()`, `max()`, `random()`, `list()`, `link()`, `file()`, `image()`, `icon()`,
  `html()`, `escapeHTML()`
- **After a text:** `contains`, `containsAll`, `containsAny`, `startsWith`,
  `endsWith`, `lower`, `title`, `trim`, `replace`, `split`, `slice`, `reverse`,
  `repeat`, and `.length`
- **After a number:** `abs`, `ceil`, `floor`, `round`, `toFixed`
- **After a date:** `format`, `date`, `time`, `relative`, and `.year`, `.month`,
  `.day`, `.hour`, `.minute`, `.second`
- **After a list:** `filter`, `map`, `reduce`, `sort`, `unique`, `join`, `flat`,
  `slice`, `reverse`, `contains`, `containsAll`, `containsAny`, `sum`, `mean`, `min`,
  `max`, and `.length`
- **After a link or a file:** `asFile`, `linksTo`, `asLink`, `hasLink`, `hasTag`,
  `hasProperty`, `inFolder`
- **After anything:** `isEmpty`, `isTruthy`, `isType`, `toString`
- **Of the file:** `file.name`, `file.basename`, `file.path`, `file.folder`,
  `file.ext`, `file.size`, `file.mtime`, `file.ctime`, `file.tags`, `file.links`,
  `file.embeds`, `file.backlinks`, `file.properties`

What to know:

- **A missing value gives an empty cell**, not an error, and so does a division by
  zero. A cell with a mistake in its formula shows `Error`; point at it to read why.
- **`file.ctime`** is the property `created` of the note. Without that property it is
  empty: the date a file has on the disk changes when it is copied or synced.
- **`this`** is the note a base is drawn in, or the base itself in a tab of its own.
  With the filter `file.hasLink(this.file)` one base shows, in every note, what links
  to that note.
- **`html()`** draws simple things such as bold words and pictures. Programs in it are
  taken out and never run, and what it would fetch from the web
  [waits for a click](#pictures-from-the-web).

### Summaries

For the last row of a table; in groups, each group has its own as well.

| | |
|---|---|
| Numbers | *Average*, *Min*, *Max*, *Sum*, *Range* (highest minus lowest), *Median*, *Stddev* (how far they are apart, for all values and not a sample) |
| Dates | *Earliest*, *Latest*, *Range* (days between them) |
| Boxes | *Checked*, *Unchecked* |
| Anything | *Empty*, *Filled*, *Unique* (how many different ones) |

They count all notes that pass the filters, also those that *Limit results* leaves
out, and **Search** does not change them. One of your own is made in the text, as
`Half` above, and is then in the same menu.

### For AI apps

An AI app that is [connected to SpaceLink](DESKTOP.md#ai-memory) can read a base as
rows, and ask for rows by a filter of its own without a base. It gets only notes it
[may read](RULES.md), so its table can have fewer rows than yours. It can also write a
base, by the same rules as a note. The desktop app works its tables out in a program of
its own, by the rules on this page, with two differences:

- **The order of texts.** Your browser sorts by the rules of your language: in Swedish
  `ä` comes after `z`. The table for an AI app goes by one order for all languages, in
  which `ä` stands beside `a`.
- **The time zone.** `today()`, `now()` and times without a zone go by the clock of the
  PC the AI app runs on. For you they go by the clock of the device you look at. The two
  can be a day apart.

An AI app can also run a search you bookmarked, by its name. It looks for it in the
note `Bookmarks.md`. If your bookmarks are in a note of another name, it does
not find them.

### In a note

- `![[Library.base]]` shows the first view, `![[Library.base#Board]]` that one.
  `[[Library.base#Board]]` is a link that opens it.
- A code block with the word `base` holds a base of its own, which needs no file.
  Values changed in it are changed in the notes. Other changes to it, such as a sort,
  are not kept, and SpaceLink says so: edit the block instead.

  ````
  ```base
  filters: file.hasLink(this.file)
  views:
    - type: table
      name: Links here
      order: [file.name, status]
  ```
  ````
- Rename a base in SpaceLink and the notes that show it follow.

### When a note gets another name or folder

Rename or move a note or a folder in SpaceLink, and the filters and formulas that
name it follow, in `.base` files and in bases written in a note:

| Written in a base | Follows |
|---|---|
| `link("Books/Plan.md")`, `file("Books/Plan.md")`, `image("Books/cover.png")` | A new name or folder of that file |
| `file.hasLink("Books/Plan.md")`, `linksTo(...)` | The same |
| `file.inFolder("Books")` | A new name or place of the folder itself, not one note that leaves it |

Nothing else in the base changes. What does not follow: a name that a formula puts
together, a folder that is compared as text, such as `file.folder == "Books"`, and a
base that SpaceLink cannot read. Files that are renamed outside SpaceLink are not
followed.

### By keyboard

| | |
|---|---|
| Table | Arrow keys, Home, End, Page Up and Page Down move. Enter changes a cell, or opens the note on its name. Tab, while you change a cell, keeps it and goes to the next one. Space ticks a box. Delete empties. Shift with the arrows chooses several, and `Ctrl+C` copies them for a spreadsheet |
| Head of a column | Enter sorts. Alt with the left or right arrow changes the width |
| Board, cards | Arrow keys move between cards, Enter opens, `.` opens the menu. On a board Alt with the left or right arrow moves the card |
| Calendar | Arrow keys move between days, Enter on a day makes a note. Alt with an arrow moves a note to another day |

### Limits

| | |
|---|---|
| One base | 1 MB, 100 views, 200 formulas |
| One formula | 10,000 characters |
| One cell | A formula that works too long stops: `This formula takes too long.` |
| One view | 2 seconds, and half a second more for every 1,000 files. After that: `This view takes too long to work out, so it is not shown.` |

These are there so that a base from somebody else cannot make SpaceLink hang. A
formula reads only notes that you may see, and it cannot change one.

### Pictures from the web

A formula can put values from your notes into the address of a picture, so SpaceLink
does not fetch such a picture by itself. A button that names the website stands in its
place, for example `Picture from example.com. Show`: one click shows all of them in that
base, also those from other websites, until you close the app or a formula of the base
changes. A web address that is itself a property of a note is shown at once, like a
picture in a note.

What you copy from a formula column is text. Pasted in a note, it is no picture there
either.

### Not there

- **A map.** Map pictures come from somebody's server, which would then know the
  places in your notes. A base with a map view shows it as a table, says so, and
  leaves the map as it is in the file.
- **An order of your own** for the cards in a column.
- **Joining two versions** of a base that were changed at the same moment.
- **A base in the editor**: while you write, a base in a note is one line of text.

### Other programs

The file format is the one of the Bases in Obsidian, so a base made there can be
opened here, and the other way round. SpaceLink was written from the public help
pages of Obsidian, and **has not been compared with Obsidian itself**. What the help
pages say is tested here. They leave some things open, and there we chose. We have
marked 34 such cases in our tests as not verified. Look at your results if you use:

- comparing a number with a text (`1 < "2"` is true, `1 == "1"` is not), or two
  numbers that are both written as text (`"10" < "9"` is true);
- sorting a list with numbers, words and empty places in it;
- an empty list used as yes or no (it is *no*), or `max()` with a missing value (it is
  left out);
- rounding halves of negative numbers (`-2.5` becomes `-2`) and rounding to tens or
  hundreds;
- a date or a length of time joined to a text, and the words of `relative()`;
- a link compared with a plain text, `file.hasTag("#book")` with the `#`, and whether
  `file.tags` has the `#` in it (here it has not).

Three more differences you may meet:

- **The calendar** is our own (`type: spacelink-calendar`). We have not tried what
  another program shows for it.
- **The shape of cards** (`imageAspectRatio`) is read as height divided by width.
- **Summaries** also count what the limit leaves out.

---

## PDF, audio, video and other files

Click a file in the list and it opens in a tab, with **Download** and **Copy link**
above it. To show it in a note, write `![[` and its name:

| In a note | |
|---|---|
| `![[Report.pdf]]` | The whole PDF. `![[Report.pdf#page=3]]` starts at page 3 |
| `![[talk.mp3]]` | A player for the sound |
| `![[film.mp4]]` | The film. `![[film.mp4#t=90]]` starts after 90 seconds |
| `![[film.mp4\|300x200]]` | 300 wide and 200 high |

| Kind | Names that end in |
|---|---|
| Pictures | png, jpg, jpeg, gif, svg, webp, bmp, ico, avif |
| PDF | pdf |
| Sound | mp3, wav, m4a, ogg, flac, opus |
| Film | mp4, webm, mov, mkv, ogv |
| Text, only to read | txt, csv, json, log, css, js, xml, yaml, yml, up to 5 MB |

Of a text file, and of any other kind, a note shows a link.

**Your browser does the playing and the drawing.** Which sounds and films it can play
depends on the browser: the same `mov` may play on one device and not on another.
SpaceLink then says `This browser cannot play this file.` In a browser that has no PDF
viewer it says `This browser cannot show PDFs here.` You can download the file in both
cases.

**HTML files are not shown**, only offered for download. A web page can hold a
program. Opened inside SpaceLink, it would run at the same address as your notes and
could read them, together with your saved sign-in. For the same reason an SVG is shown
only as a picture, in which nothing can run, and a file that is called `.pdf` but is
something else is refused: `This file says it is a PDF, but it is not one.` Open a
downloaded HTML file only if you know who made it.
