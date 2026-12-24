# Canvases

A canvas is a sheet without edges. You put cards on it, notes, pictures and
loose thoughts, move them until the order makes sense, and draw arrows between
them.

A canvas is a small text file that ends in `.canvas`, in your notes folder, in the
open [JSON Canvas](https://jsoncanvas.org) format that other apps read too. A note
on a canvas is not a copy: the card shows the note itself.

The first part of this page is for whoever uses it, [also in Bahasa
Indonesia](#panduan-singkat-bahasa-indonesia). [The file](#the-file) is for those
who open it with another program.

---

## Using a canvas

### Make one

- Choose *New canvas* in the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P` on a
  Mac).
- Or right-click a folder in the file list and choose *New canvas here*.
- Or type `/canvas` on an empty line of a note. The canvas is made beside the note,
  and the note shows it.

It is called `Untitled.canvas`. Right-click it in the file list to give it another
name. Everything you do is saved by itself.

### Put something on it

| | |
|---|---|
| A card with text | Double-click an empty place, or **Card** in the bar below. The text is Markdown: lists, links and checkboxes work |
| A note | **Note**, and type its name. A name that is not there yet makes the note |
| A picture, PDF, sound or film | **File**, or drop it on the canvas. *From this computer* copies a file into your notes first |
| Anything in the file list | Drag it onto the canvas |
| A web page | Copy its address and paste it. The card shows the address and a button that opens it; SpaceLink never fetches the page itself |
| A frame around cards | **Group**. With cards chosen it goes around them, and moving it takes them along |

To change a card, double-click it and type. Escape ends it. Double-clicking a note
opens it in a tab.

### Arrange it

- **Move:** drag a card. It keeps to the other cards and to a grid; hold Ctrl for
  any place, and Shift for a straight line. Alt leaves a copy behind.
- **Size:** choose a card and drag a corner or a side.
- **Several at once:** Shift and click, or drag a rectangle around them from an
  empty place. *Align…* in their menu puts them in line.
- **Arrow:** rest the mouse on a card and drag one of its four dots to another card.
  Let go over nothing, and you are asked for a new card at the end of it.
  Double-click the arrow to write on it.
- **Look around:** the wheel moves the view, Ctrl and the wheel zooms, and Space and
  dragging moves it too. **Fit** shows everything.
- **Undo:** the button below, or `Ctrl+Z`.

Right-click a card, an arrow or an empty place for the rest: colors, arrowheads,
order, *Connect to*, *Duplicate* and more. Two of them are worth knowing:

- *Convert to a note* makes a note of a card with text, and the card then shows that
  note.
- *Narrow to a heading* makes the card of a note show only that part of it.

**Deleting a card never deletes a note or a file.**

### Ask something about a card

*Comment…* in the menu of a card puts a yellow card with your words beside it. Another
person or an AI app answers in that card, and so do you. All comments of the canvas are
in the right sidebar under **Comments**, where **Done** takes one away. A card with a
comment is shown as high as its text needs, as far as there is room below it.
[COMMENTS.md](COMMENTS.md) has the rest.

### On a phone

Drag with one finger to look around, and use two to zoom. Tap a card to choose it;
only then does it move with your finger. Tap it again to edit or open it. Hold a
finger on a card for its menu, which has everything the mouse can do: *Move…*,
*Size…*, *Connect to*. *Choose several by tapping* is behind **⋯**, under *The
canvas…* when a card is chosen.

### By keyboard

| Key | |
|---|---|
| `Tab`, `Shift+Tab` | The next and the previous card |
| `Enter` | Edit the card, or open what is in it |
| `N` | A new card |
| `C` | An arrow from this card: Tab to the other, then Enter |
| Arrow keys | Move the card, with Shift by one pixel |
| `Shift+F10` | The menu |
| `Escape`, then `Tab` | Leave the canvas |

`?` shows the others. A screen reader hears the name of each card and how many
arrows lead from and to it.

### In a note, as a picture, and locked

- `![[Plan.canvas]]` in a note shows a drawing of the canvas. Click it to open the
  canvas.
- *Save this canvas as a picture* in the command palette makes a PNG. Text is plain
  in it.
- **Lock** keeps a canvas from being moved by accident. It holds in this browser
  only: an AI app, or a person on another device, can still change the canvas. What an
  AI app may change is set in its key; see [RULES.md](RULES.md).

### Which canvases lead to a note

- **In the backlinks:** below the notes that link to it, *In canvases* lists every card
  that shows the note or links to it in its text. Click one, and the canvas opens with
  that card chosen. The number at the top counts these cards too.
- **In the graph:** switch on *Show canvases*. Each canvas is a square, with a line to
  every note its cards lead to. Click it to open the canvas.

SpaceLink reads up to 500 canvases for this, 50 MB in all, and says how many it left
out. A canvas you may not see is not in either list.

### What to know first

- **Two people can work on one canvas.** What each of them does shows on the other
  side, card by card. When both change the text of the same card before either has
  the change of the other, you get a second file, `… (conflict 2026-…).canvas`, with
  the other version. Nothing is thrown away.
- **Undo goes back to the last change somebody else made**, and not further. It
  never takes back what they did.
- **A card follows its note** when you rename or move the note in SpaceLink, and so do
  the links in the text of a card. When you do so with another program, the card says
  that the file is not in this vault. A canvas you may only read keeps the old name,
  and SpaceLink tells you how many do.
- **The search does not look into canvases.** It finds the notes on them, and not the
  text of the cards. A base does not count links in cards either.
- Nothing on a canvas asks a website for anything until you click. A picture of a
  website in a card is a button first.
- A canvas holds up to 5,000 cards, 10,000 arrows and 5 MB.

---

## Panduan singkat (Bahasa Indonesia)

Canvas adalah lembar kerja tanpa tepi. Anda menaruh kartu di atasnya (catatan,
gambar, atau ide lepas), menggesernya sampai urutannya jelas, lalu menghubungkannya
dengan panah.

Setiap canvas adalah satu file kecil berakhiran `.canvas` di folder catatan Anda,
jadi ikut tersinkron dan ikut dicadangkan. Kartu catatan bukan salinan: yang tampil
adalah catatan aslinya.

### Memakai canvas

1. **Membuat:** buka daftar perintah (`Ctrl+Shift+P`, di Mac `Cmd+Shift+P`) dan pilih
   *New canvas*. Atau klik kanan sebuah folder, lalu *New canvas here*. Semua yang
   Anda lakukan tersimpan sendiri.
2. **Menambah kartu:** klik dua kali di tempat kosong, lalu mengetik. Tekan Escape
   jika selesai. Tombol di bawah: **Card** untuk teks, **Note** untuk catatan (nama
   yang belum ada akan dibuatkan catatannya), **File** untuk gambar, PDF, suara, atau
   video.
3. **Menarik dari luar:** catatan dari daftar file, atau file dari komputer, bisa
   ditarik langsung ke canvas. Alamat web cukup disalin lalu ditempel.
4. **Menggeser:** tarik kartunya. Untuk memilih beberapa kartu, tahan Shift sambil
   mengeklik, atau tarik kotak dari tempat kosong. **Group** membuat bingkai di
   sekelilingnya; jika bingkai digeser, isinya ikut.
5. **Membuat panah:** arahkan mouse ke kartu, lalu tarik salah satu dari empat titik
   di tepinya ke kartu lain. Klik dua kali pada panah untuk menulis keterangan.
6. **Melihat semuanya:** klik **Fit**. Ctrl dan roda mouse untuk memperbesar atau
   memperkecil.

Pilihan lain ada di menu klik kanan: warna (*Color…*), *Duplicate*, *Align…*,
*Convert to a note* (kartu teks menjadi catatan), dan *Narrow to a heading* (kartu
hanya menampilkan satu bagian catatan). Salah langkah? Tekan `Ctrl+Z`.

**Menghapus kartu tidak pernah menghapus catatan atau filenya.**

**Bertanya tentang sebuah kartu:** pilih *Comment…* di menu kartu. Pertanyaan Anda muncul
di kartu kuning di sebelahnya, dan orang lain atau aplikasi AI menjawab di kartu itu.
Semuanya terkumpul di panel **Comments** di sebelah kanan. Lihat
[COMMENTS.md](COMMENTS.md#panduan-singkat-bahasa-indonesia).

**Di HP:** geser layar dengan satu jari, perbesar dengan dua jari. Ketuk kartu untuk
memilihnya; setelah itu barulah kartu bisa digeser. Ketuk sekali lagi untuk mengubah
isinya. Tahan jari di kartu untuk membuka menunya.

**Di dalam catatan:** tulis `![[Nama.canvas]]`, dan canvas tampil sebagai gambar.
Klik gambar itu untuk membukanya. Untuk menyimpannya sebagai gambar PNG, pilih *Save
this canvas as a picture* di daftar perintah.

### Yang perlu diketahui

- Dua orang boleh bekerja di canvas yang sama pada saat yang sama. Jika keduanya
  mengubah teks kartu yang sama persis bersamaan, muncul file kedua dengan kata
  `conflict` di namanya. Tidak ada tulisan yang hilang.
- Jika catatan diganti namanya **di SpaceLink**, kartunya ikut, begitu juga tautan di
  dalam teks kartu. Jika diganti dengan program lain, kartunya tidak menemukan catatan
  itu lagi.
- **Canvas mana yang memuat catatan ini?** Lihat *In canvases* di panel tautan balik
  (*Backlinks*). Klik salah satu kartunya, dan canvas terbuka dengan kartu itu terpilih.
- Di grafik, nyalakan *Show canvases*: setiap canvas tampil sebagai kotak, dengan garis
  ke catatan yang ada di kartunya.
- Pencarian tidak membaca teks di dalam kartu, hanya catatan biasa.
- **Lock** mencegah kartu tergeser tanpa sengaja, hanya di browser ini. Aplikasi AI atau
  orang di perangkat lain tetap bisa mengubah canvas itu. Batas untuk aplikasi AI diatur
  di kuncinya; lihat [RULES.md](RULES.md).
- Tidak ada yang diambil dari internet sebelum Anda mengekliknya.

---

## The file

`Plan.canvas`:

```json
{
	"nodes":[
		{"id":"a1","type":"text","text":"Decide the **format**","x":0,"y":0,"width":260,"height":100},
		{"id":"b2","type":"file","file":"Notes/Budget.md","subpath":"#Risks","x":340,"y":0,"width":400,"height":400,"color":"4"}
	],
	"edges":[
		{"id":"c3","fromNode":"a1","fromSide":"right","toNode":"b2","toSide":"left","label":"needs"}
	]
}
```

- `type` is `text`, `file`, `link` or `group`. `color` is `1` to `6` (red, orange,
  yellow, green, cyan, purple) or a hex color.
- `file` is the path from the top of the notes folder. A card is in a group when its
  middle is; the file says nothing else about it.
- **A change touches only what was changed.** Keys SpaceLink does not know, on a card,
  an arrow or the file, stay as they are, and so do the lines of all other cards. A
  card of a kind it does not know is shown by its name and can be moved.
- A file that cannot be read is not changed. SpaceLink says which line is wrong, where
  it can, and offers *Edit as text*. That is a command too, and works for every canvas;
  *Show the canvas* leads back.
- An empty file is an empty canvas.
