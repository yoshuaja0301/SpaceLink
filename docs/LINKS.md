# Links into SpaceLink, and saving from the web

A link in a mail, a calendar or another program can open one of your notes, or bring a text
that you want to keep. A bookmark in your browser saves the page you are reading, and on a
phone SpaceLink stands in the share sheet.

One rule holds for all of it: **a link can open something, but it cannot write.** Whatever would
be written is shown to you first, and nothing is saved until you press **Save**.

The first part of this page is for whoever uses it, [also in Bahasa
Indonesia](#panduan-singkat-bahasa-indonesia). [How a link is written](#how-a-link-is-written) is
for those who make links themselves.

---

## A link to a note

Right-click a note or its tab and choose **Copy link to this note**, or use the command of that
name in the command palette (`Ctrl+Shift+P`, `Cmd+Shift+P` on a Mac).

| Where your notes are | Whom the link helps |
|---|---|
| On a sync server | Everybody who can sign in there. It shows them no more than they may see anyway |
| In a folder, or in this browser | You, in this browser. The link says which vault it means |
| In the desktop app | It starts with `spacelink://` and opens SpaceLink on a computer |

The link holds the name and the folder of the note, so think of that before you send it. A note
that is renamed or moved is no longer found by an old link. A name that starts with a dot, or has
two dots in a row, cannot be put in a link.

## When a link brings a text

The dialog says where it comes from and which vault it goes to. You can change the name, the
folder and the text, add it to a note that is there, or put it in today's note.

- **Save cannot be pressed for the first moment**, and again for a moment when you come back to the
  window. Each click or key in that moment starts it anew, so take your finger off for a second. A
  page that opens the dialog under your finger gains nothing by it.
- **What you typed stays** when saving is refused, when the page is loaded again, and while you open
  another vault or sign in. It is kept until you close the window. Somebody else who signs in on the
  same browser does not see it. It is there again when you come back.
- **The note you add to** stays the one you were shown. When it is deleted or renamed meanwhile, the
  dialog says so, and you choose another one.
- **Without a connection** the note is saved on this device and goes to the server later.
- One more link can wait behind the one you are looking at. Any others are left out, and you are told.
- A link for a vault with another name asks before it goes on in this one.

## Saving a page

Open the settings, section **From the web**.

**With the bookmark.** Drag **Save to SpaceLink** to your bookmarks bar. Without such a bar, press
**Copy it instead**, make a bookmark and paste that as its address. On a page you want to keep,
select what matters and click the bookmark. With nothing selected it takes the whole article.

You get a new note with the text of the page, its address and the day:

```markdown
---
source: https://example.org/beds
clipped: 2026-12-24
---
```

- **Pictures** become links, so that reading your note tells that website nothing. Tick *Show the
  pictures of the page* to have them shown.
- **Folder for saved pages** in the settings says where such notes go.
- Nothing in a page means anything in your notes: its `[[brackets]]` make no links and its `#words`
  no tags.
- The page can see the address of your server when you use the bookmark on it, and that you did. It
  sees no key and no note.
- **Some websites forbid it.** Then copy the text, use **Save from the web** in the command palette
  and paste it there. Headings, lists and links are kept. `Ctrl+Shift+V` pastes the bare text.
- **In the desktop app** the bookmark hands over the selected text without its headings and lists. A
  longer text is put on the clipboard, and you paste it into the dialog.

**From a phone.** Install SpaceLink on the phone from the menu of the browser. It is then in the
share sheet of other apps, where the browser offers that: Chrome on Android does, Safari on an
iPhone does not. What you share stays on the phone until you have saved it or thrown it away. Up to 20
texts wait there and are shown one after the other, the newest first. One more is not taken, and you
are told: answer those that wait, then share it again. A text of more than 100,000 characters is cut,
and the dialog says so. On a phone that several people use, a text belongs to whoever is signed in
when it comes.

---

## How a link is written

The address of your SpaceLink, then `#/`, then what to do. In the desktop app `spacelink://` takes
the place of the address and of `#/`.

| Link | What it does |
|---|---|
| `https://notes.example/#/open?path=Work%2FPlan.md` | Opens the note. `&heading=Costs` or `&block=a1` goes to a place in it |
| `…#/search?q=tag%3Awork` | Fills in the search field. A search with a `/pattern/` is not followed |
| `…#/daily` | Opens today's note, and asks before it makes one |
| `…#/new?folder=Inbox&name=Call&text=…` | Shows a new note |
| `…#/add?path=Work%2FPlan.md&text=…` | Shows a text for the end of a note |
| `…#/add?daily=1&text=…` | The same for today's note |
| `…#/clip?title=…&url=…&text=…` | Shows a page to save. `html=` instead of `text=` keeps headings and lists |
| `…#/safe` | Opens the app without your own look, if that made it unusable |

- Every value has to be encoded, as `encodeURIComponent` does it: `/` is `%2F`, a space `%20`, a new
  line `%0A`.
- `&vault=Name` says which vault is meant, for all but `clip` and `safe`.
- Signs that nobody sees, and that could hide a text from you, are taken out before you see it.
- A text may have 100,000 characters, a page 200,000. More is cut, and the dialog says so. Many
  programs cut a link much earlier: on Windows, stay under 2,000 characters.
- A name may have 200 characters, a path 1,000. A path that leaves the vault, or leads to a hidden
  file, is not followed.
- `{{date}}` and the like stay as they are. A link starts no template.
- **There is no place for a key or a server in a link.** Neither is read, whoever wrote it.
- In a frame of another website a link does nothing.

What stands behind the `#` is sent to no server, and SpaceLink takes it out of the address bar at
once. The browser that opened the link, or the program it came from, may still have it in its
history. Do not put a secret in a link.

A link to something you may not see gets the same answer as one to something that is not there.

---

## Panduan singkat (Bahasa Indonesia)

**Tautan ke catatan.** Klik kanan catatan atau tabnya, lalu pilih **Copy link to this note**. Pada
server sinkronisasi, tautan itu berguna bagi siapa pun yang bisa masuk ke sana, dan hanya
memperlihatkan yang memang boleh mereka lihat. Untuk folder atau catatan di browser ini, tautannya
hanya berguna bagi Anda di browser ini. Nama dan folder catatan ikut tertulis di tautan.

**Tautan tidak bisa menulis.** Tautan boleh membuka catatan, tetapi teks yang dibawanya selalu
ditampilkan dahulu. Tidak ada yang disimpan sebelum Anda menekan **Save**. Tombol itu belum bisa
ditekan pada saat pertama, dan setiap klik pada saat itu memulainya lagi, supaya halaman nakal tidak
dapat memancing klik Anda. Yang sudah Anda
ketik tetap ada ketika penyimpanan ditolak, halaman dimuat ulang, atau Anda harus masuk dahulu,
sampai jendela ditutup.

**Menyimpan halaman web.** Buka pengaturan, bagian **From the web**, lalu seret **Save to
SpaceLink** ke bilah bookmark. Di halaman yang ingin disimpan, pilih bagian yang penting lalu klik
bookmark itu. Tanpa pilihan, seluruh artikel diambil. Gambar disimpan sebagai tautan, kecuali Anda
mencentang *Show the pictures of the page*. Halaman itu bisa melihat alamat server Anda, tetapi
tidak kunci atau catatan Anda.

**Kalau situsnya melarang.** Salin teksnya, buka palet perintah (`Ctrl+Shift+P`), pilih **Save from
the web**, lalu tempel.

**Dari ponsel.** Pasang SpaceLink lewat menu browser. Setelah itu SpaceLink muncul di menu Bagikan
aplikasi lain, bila browsernya mendukung: Chrome di Android bisa, Safari di iPhone tidak. Paling
banyak 20 teks menunggu di ponsel dan ditampilkan satu per satu, yang terbaru dahulu. Kalau sudah
penuh, teks berikutnya tidak diterima dan Anda diberi tahu: jawab dahulu yang menunggu, lalu bagikan
sekali lagi. Orang lain yang masuk di browser yang sama tidak melihat teks Anda.

**Jangan menaruh rahasia di tautan.** Riwayat browser atau program asalnya bisa menyimpannya.
