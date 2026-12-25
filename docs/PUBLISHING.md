# Publishing: a folder of notes as a website

You can make a website of one folder of your notes, or of all of them. SpaceLink
makes a zip with plain web pages in it. You put them where you like: on a web
host, on a shared drive, on a USB stick. SpaceLink itself sends nothing anywhere,
and the pages do not need SpaceLink to be read.

Before anything is written you see a list of the notes that your pages link to
and that are **not** published. Read it: the names of those notes can be read by
everybody who opens the website.

This page is [also in Bahasa Indonesia](#panduan-singkat-bahasa-indonesia).

---

## Making it

1. Right-click a folder in the file list and choose **Make a website of this
   folder…**. The same is in the command palette (`Ctrl`/`Cmd` `Shift` `P`), for
   the folder of the note in front. Use that where there is no right-click.
2. Look at the choices. They are kept on this device for each folder.

   | Choice | What it does |
   | --- | --- |
   | **Folder** | what to make the website of |
   | **Name of the website** | stands at the top of the list of pages and in the tab of the browser, and is the name of the zip |
   | **First page** | what is shown first: one of your notes, or a list of all pages |
   | **A list of all pages on every page** | a menu at the side. It has to be on every page, so with many notes it is most of what the website weighs |
   | **Take along files from outside this folder** | pictures and files that your pages show but that lie in another folder. Only there when you have some |
   | **More: Language of the text** | tells screen readers how to say the words: `en`, `id`, `de-AT` |

3. Read **Look at this first**.
4. Choose **Make the zip**. When there are notes that are linked but not
   published it says **Make the zip anyway**. The zip is saved where your browser
   puts what you download.
5. Unpack it and open `index.html` to see it as others will.
6. Copy the whole folder to your website, and **replace** what was there before.
   Pages of notes you deleted stay there otherwise.

You can press **Stop** or `Esc` while it is being made. There is no zip then, not
even half of one. The same goes when a file cannot be read, when a note you were
about to publish is withdrawn, or when another vault is opened meanwhile.

## Linked but not published

A page may link to a note that is not on the website, because it is in another
folder, says `publish: false`, or is not there. What is in that note never goes
along, and the link leads nowhere. But the **words** of the link are part of your
text. `[[Salaries 2026]]` shows everybody that there is, or could be, such a note.

The list shows each of them, and which pages link to it:

- **In your vault, but not on this website**: notes that you have and that stay
  private. Look at these first.
- **Not in your vault, or not yours to see**: notes that were never written, that
  were deleted, or that whoever keeps the notes has closed to you. SpaceLink cannot
  tell you which.
- **Files that are not in your vault, or not yours to see**: the same for pictures
  and other files.

SpaceLink does not only look at the links. When the pages are finished it looks
through all of them once more, with their titles, the words for pictures, the
diagrams and the names of files, for the **address** of a note that stays behind:
`Work/Plan.md`, `../Work/Plan`, `Work\Plan`, `Work%2FPlan.md` or `Plan.md`, also in
code, in a formula or in the address of another website. Such a note is on the list
too. A name alone is a word like others: a note called `Home` does not bring every
page with that word in it on the list.

Then choose what happens to the words:

- **Keep the words**: the text reads as you wrote it, but does not say in which
  folder the note lies. `Work/Plan.md` in a sentence becomes `Plan`.
- **Write "not published" instead**: each of these links, and each address, says
  "not published". A name that you typed without making a link of it stays.

Some addresses stay as you typed them, and the list says so with **stays as typed**
and the words themselves. With *Keep the words* these are the ones in code and in
formulas. With both choices they are the address of another website, also without
`https://` (`example.org/Work/Plan.md`), words that only may be an address
(`Work/Life` can be two words), what stands in a drawing of yours, and the path of a
note that is not in your vault. Change the note if you do not want them to be read.

If the notes change while you are looking, the button says **Look again**.

## What goes along and what does not

| Goes along | Stays out |
| --- | --- |
| the text of the notes in the folder, also what is not saved yet | properties, except `title`; tags among them stay out too |
| pictures, sounds, films and files that a page shows or links | files that no page shows or links |
| links to other websites | pictures from other websites: they become links, so that your pages ask nobody else for anything |
| formulas, diagrams as pictures, and code with its colours | [comments](COMMENTS.md) with their answers, `%%remarks like this%%` and `<!-- like this -->` |
| tables that you typed in a note | tables made of notes and their properties (`.base`), and canvases. A line in brackets says so in their place |
| | HTML pages, scripts, style sheets and drawings that would run something |
| | templates, the memory of the AIs and your bookmarks, unless you choose the folder they are in |

**To keep one note out**, add the property `publish: false` to it.

**Things SpaceLink cannot see for you:**

- What you typed goes along as it stands. The name of a private note that you wrote
  as plain words is not a link, so it is not on the list. Its address is.
- This is only so for notes. The path of another file that you typed as words, such
  as `Work/pay.pdf`, stays as it is and is not on the list. A link to it is taken
  care of.
- What is in a file goes along as it is. SpaceLink looks for addresses in drawings
  (`.svg`), but not in a PDF, a table or a text file. The name of the website is
  what you type there.
- A diagram becomes a picture without its text, so remarks in it (`%%`) stay out.
  One with a mistake in it is shown as its text, as in the app.
- Photos can hold the place where they were taken. The dialog names the photos
  that do, but does not take the place out of them. Do that in your photo app, or
  leave the photos out.
- Everyone who can open the website can read the pages. If others share notes with
  you, ask yourself whether they agree. A key that lets you read a folder also lets
  you publish it.

## How large it can get

At most 5,000 pages, 20,000 files and 500 MB in all, and 200 MB for one file.

The list of all pages is what counts. With 2,000 notes it makes a website of about
220 MB; without it the same notes are about 6 MB. With 5,000 notes the website is
too large with the list, and about 15 MB without it. Take the list off, or choose a
smaller folder. The links in your notes work without it.

## What the website is made of

- One page of plain HTML for each note, one style sheet, a folder `files`, and a
  folder `diagrams` when you have some: each is there twice, for light and for dark
  screens. There is no script in it.
- It works from any folder of a website, and from the disk.
- It is light or dark as the reader's device is, and fits a phone.
- The same notes and choices make the same zip, so you can tell what changed.

A website is a picture of your notes at one moment. When they change, make it
again.

## When something is wrong

| It says | What to do |
| --- | --- |
| `Could not read 2 files. Check the connection and try again.` | the files are named below it. They are on the server and you are offline, or they were just deleted |
| `The part that draws formulas could not be loaded.` | you are offline and never opened a note with a formula. Connect and try again |
| `The part that draws diagrams could not be loaded.` | the same for a note with a diagram |
| `The notes have changed…` | somebody changed them meanwhile. Look through them once more |
| `This is too large for one website…` | see [how large it can get](#how-large-it-can-get) |
| `There is no note in this folder that can be published.` | all of them say `publish: false`, or there are none |

---

## Panduan singkat (Bahasa Indonesia)

SpaceLink bisa mengubah satu folder catatan menjadi situs web. Hasilnya sebuah
berkas zip berisi halaman web biasa. Anda sendiri yang menaruhnya di mana pun.
SpaceLink tidak mengirim apa pun ke mana pun.

**Cara membuatnya**

1. Klik kanan sebuah folder, pilih **Make a website of this folder…**. Kalau tidak
   ada klik kanan, buka satu catatan di folder itu dan cari perintah yang sama di
   palet perintah.
2. Isi nama situs (**Name of the website**) dan pilih halaman pertama (**First
   page**).
3. Baca bagian **Look at this first**. Ini yang paling penting. Di sana ada daftar
   catatan yang ditautkan oleh halaman Anda tetapi **tidak** ikut diterbitkan. Isi
   catatan itu tetap rahasia, tetapi **namanya** bisa dibaca semua orang. Gambar dan
   berkas yang tidak ada, atau tidak boleh Anda lihat, ada di daftar yang sama.
   Alamat catatan yang tidak ikut, misalnya `Work/Plan.md`, juga dicari di seluruh
   halaman yang sudah jadi, termasuk di judul, kode, rumus, dan diagram.
   - **Keep the words**: nama itu tetap tampil, tetapi foldernya tidak.
   - **Write "not published" instead**: nama dan alamat itu diganti dengan "not
     published".
   - **stays as typed** berarti alamat itu tetap tampil persis seperti yang Anda
     ketik, misalnya di dalam kode atau di alamat situs lain. Kalau tidak mau,
     ubah catatannya dulu.
4. Tekan **Make the zip** (atau **Make the zip anyway**). Berkas zip masuk ke
   folder unduhan.
5. Buka zip itu, lalu buka `index.html` untuk melihat hasilnya.
6. Salin seluruh folder ke situs Anda dan **ganti** semua isi yang lama. Kalau
   tidak, halaman yang sudah Anda hapus masih ada di sana.

**Yang perlu diingat**

- Semua orang yang bisa membuka situs itu bisa membaca halamannya.
- Agar satu catatan tidak ikut, tambahkan properti `publish: false`.
- Komentar dan properti tidak ikut. Tabel, rumus, dan kode ikut seperti yang Anda
  ketik. Nama catatan rahasia yang Anda tulis sebagai kata biasa tidak ada di
  daftar.
- Hanya alamat catatan yang dicari. Alamat berkas lain yang Anda ketik sebagai kata
  biasa, misalnya `Work/pay.pdf`, tetap tampil dan tidak ada di daftar.
- Isi berkas seperti PDF tidak diperiksa.
- Diagram menjadi gambar. Kalau ada kesalahan di dalamnya, yang tampil adalah
  teksnya, sama seperti di aplikasi.
- Foto bisa menyimpan tempat foto itu diambil. SpaceLink memberi tahu, tetapi tidak
  menghapusnya.
- Paling banyak 5.000 halaman. Kalau catatannya banyak, matikan **A list of all
  pages on every page** supaya situsnya jauh lebih kecil.
- Tombol **Stop** menghentikan pembuatan. Tidak ada zip setengah jadi.
